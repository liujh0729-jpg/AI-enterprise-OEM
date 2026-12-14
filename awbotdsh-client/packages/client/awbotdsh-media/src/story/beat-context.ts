import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, resolve, sep } from 'node:path'
import {
  applyBeatBindings,
  beatBindingsOf,
  prepareBeatBindings,
  writeBeatBindings,
  type PreparedBeatBinding,
} from '../assets/artifact-bindings.js'
import { loadProject, projectDir, saveProject } from '../store.js'
import type { Beat, BeatContext, BeatContextDialogue, EpisodeState, ProjectState } from '../types.js'

/**
 * 通用节点接口：单个 Beat 的读写，以及批量写回与分镜重排。
 *
 * 文案字段与产物绑定分开维护：单 Beat 更新只改文案与 `bindings`（候选组 + 主选），
 * 不直接写产物路径；批量写回额外允许在「文件确实位于项目目录内」时写入旧的
 * `frameFile` / `videoFile` / `audioFile`，并允许写 `bindings`。
 *
 * 绑定是权威引用：写入 `bindings` 时按候选组主选解析产物，旧路径字段同步为主产物
 * 路径镜像（读旧写新）；旧项目只有路径字段时读模型照常可用。
 * 任一 patch 出错则整批拒绝，并在错误里带上 `patches[i]` 索引，绝不落半批数据。
 * 重排是危险操作：`order` 必须是本集 Beat 序号的完整排列（可省略 `removed` 里的项），
 * 删除后 `beat.index` 从 1 起连续重编号。
 *
 * 身份与顺序分离：每个 Beat 带稳定 `beatId`（加载时补齐、重排/删除/批量写回都不变），
 * `index` 只是集内顺序；对外接口仍按 `episode` + `beat` 序号定位，旧调用不受影响。
 *
 * `timeOfDay` / `props` 不属于既有 `Beat` 模型，作为附加键随 beat 一起持久化；
 * 管线重新生成剧本时这两个键会随新 beat 丢失，这是可接受的：它们只是节点的补充信息。
 */
type EditableBeat = Beat & { timeOfDay?: string; props?: string[] }

const MAX_TEXT = 2000
const MAX_NAME = 80
const MAX_LIST = 40
const MAX_DIALOGUE = 60
const MIN_DURATION = 1
const MAX_DURATION = 120

/** JSON 字段可能是任意值：只把字符串与数字当文本，其余为空，避免 `[object Object]`。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function clampText(value: unknown, limit: number): string {
  return asText(value).replace(/\r\n/g, '\n').trim().slice(0, limit)
}

/** 集合字段接受数组或逗号/顿号分隔的文本，统一成去重后的名称数组。 */
function listOf(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.map(asText) : asText(value).split(/[,，、;；\n]/)
  const seen = new Set<string>()
  const rows: string[] = []
  for (const item of raw) {
    const name = item.trim().slice(0, MAX_NAME)
    if (!name || seen.has(name)) continue
    seen.add(name)
    rows.push(name)
    if (rows.length >= MAX_LIST) break
  }
  return rows
}

/** 台词接受结构化数组或「角色：台词」逐行文本；空台词丢弃。 */
function dialogueOf(value: unknown): BeatContextDialogue[] {
  const rows: unknown[] = Array.isArray(value) ? value : asText(value).split('\n')
  const lines: BeatContextDialogue[] = []
  for (const row of rows) {
    if (row !== null && typeof row === 'object') {
      const entry = row as Record<string, unknown>
      const text = clampText(entry.text, MAX_TEXT)
      if (!text) continue
      lines.push({ speaker: clampText(entry.speaker, MAX_NAME), text })
    } else {
      const line = clampText(row, MAX_TEXT)
      if (!line) continue
      const split = /^([^：:]{1,80})[：:]([\s\S]+)$/.exec(line)
      lines.push(split ? { speaker: (split[1] ?? '').trim(), text: (split[2] ?? '').trim() } : { speaker: '', text: line })
    }
    if (lines.length >= MAX_DIALOGUE) break
  }
  return lines
}

function durationOf(value: unknown): number {
  const parsed = Number(asText(value).trim())
  if (!Number.isInteger(parsed) || parsed < MIN_DURATION || parsed > MAX_DURATION) {
    throw new Error(`durationSec 只能是 ${String(MIN_DURATION)}–${String(MAX_DURATION)} 的整数`)
  }
  return parsed
}

/** 分集 / Beat 序号：必须是正整数；空值报可操作的错误。 */
function indexOf(value: unknown, label: string): number {
  const parsed = Number(asText(value).trim())
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`${label} 必须是正整数`)
  return parsed
}

function episodeOf(project: ProjectState, index: number): EpisodeState {
  const episode = project.episodes.find(item => item.index === index)
  if (episode) return episode
  const available = project.episodes.map(item => String(item.index)).join('、') || '（无）'
  throw new Error(`第 ${index} 集不存在。当前已规划：${available}`)
}

function beatOf(episode: EpisodeState, index: number): Beat {
  const beat = episode.beats.find(item => item.index === index)
  if (beat) return beat
  const available = episode.beats.map(item => String(item.index)).join('、') || '（无）'
  throw new Error(`第 ${String(episode.index)} 集第 ${index} 个 Beat 不存在。当前已规划：${available}`)
}

/** 项目人物卡里匹配该 beat 出场人物的身份提示（姓名 · 角色 · 外形）。 */
function identityHintsOf(project: ProjectState, characters: string[]): string[] {
  return characters.map((name) => {
    const card = project.characters.find(item => item.name === name)
    if (!card) return name
    const parts = [card.role, card.age, card.appearance].map(part => part.trim()).filter(Boolean)
    return parts.length > 0 ? `${card.name} · ${parts.join(' · ')}` : card.name
  })
}

/** 读一个 beat 的节点上下文；分集或 beat 不存在时抛出可展示的错误。 */
export function beatContextOf(project: ProjectState, episode: unknown, beat: unknown): BeatContext {
  const episodeIndex = indexOf(episode, 'episode')
  const beatIndex = indexOf(beat, 'beat')
  const target = episodeOf(project, episodeIndex)
  const row = beatOf(target, beatIndex) as EditableBeat
  const characters = Array.isArray(row.characters) ? row.characters.map(item => asText(item)).filter(Boolean) : []
  return {
    projectId: project.id,
    episode: target.index,
    beat: row.index,
    beatId: asText(row.beatId),
    episodeTitle: target.title,
    title: row.title,
    scene: row.scene,
    timeOfDay: asText(row.timeOfDay),
    dialogue: (Array.isArray(row.dialogue) ? row.dialogue : []).map(line => ({ speaker: asText(line.speaker), text: asText(line.text) })),
    narration: row.narration,
    imagePrompt: row.imagePrompt,
    videoPrompt: row.videoPrompt,
    durationSec: row.durationSec,
    characters,
    props: Array.isArray(row.props) ? row.props.map(item => asText(item)).filter(Boolean) : [],
    bindings: beatBindingsOf(row),
    ...(row.frameFile ? { frameFile: row.frameFile } : {}),
    ...(row.videoFile ? { videoFile: row.videoFile } : {}),
    ...(row.audioFile ? { audioFile: row.audioFile } : {}),
    identityHints: identityHintsOf(project, characters),
    updatedAt: project.updatedAt,
  }
}

/**
 * 更新一个 beat 的允许字段后落盘，并返回最新上下文。
 *
 * 只改 `title / scene / timeOfDay / dialogue / narration / imagePrompt / videoPrompt /
 * durationSec / characters / props / bindings`；其它键（含旧产物路径）原样保留。
 * `bindings` 为 `null` 的槽位表示清除绑定，同时删除对应的路径镜像。
 */
export async function updateBeatContext(
  workspaceDir: string,
  projectId: string,
  input: Record<string, unknown>,
): Promise<BeatContext> {
  const project = await loadProject(workspaceDir, projectId)
  const episodeIndex = indexOf(input.episode, 'episode')
  const beatIndex = indexOf(input.beat, 'beat')
  const episode = episodeOf(project, episodeIndex)
  const beat = beatOf(episode, beatIndex) as EditableBeat

  if ('title' in input) {
    const title = clampText(input.title, MAX_NAME)
    if (title) beat.title = title
  }
  if ('scene' in input) {
    const scene = clampText(input.scene, MAX_NAME)
    if (scene) beat.scene = scene
  }
  if ('timeOfDay' in input) beat.timeOfDay = clampText(input.timeOfDay, MAX_NAME)
  if ('narration' in input) beat.narration = clampText(input.narration, MAX_TEXT)
  if ('imagePrompt' in input) beat.imagePrompt = clampText(input.imagePrompt, MAX_TEXT)
  if ('videoPrompt' in input) beat.videoPrompt = clampText(input.videoPrompt, MAX_TEXT)
  if ('durationSec' in input) beat.durationSec = durationOf(input.durationSec)
  if ('characters' in input) beat.characters = listOf(input.characters)
  if ('props' in input) beat.props = listOf(input.props)
  if ('dialogue' in input) beat.dialogue = dialogueOf(input.dialogue)
  if ('bindings' in input) {
    const prepared = await prepareBeatBindings({ workspaceDir, projectId: project.id, bindings: input.bindings })
    await writeBeatBindings({ workspaceDir, projectId: project.id, beatId: asText(beat.beatId), prepared })
    applyBeatBindings(beat, prepared)
  }

  episode.updatedAt = new Date().toISOString()
  await saveProject(workspaceDir, project)
  return beatContextOf(project, episodeIndex, beatIndex)
}

/* ── 批量写回 ─────────────────────────────────────────────── */

/** 一次批量写回最多多少条 patch：超出直接拒绝，不静默截断。 */
const MAX_PATCHES = 200

/** 批量写回额外允许的产物路径字段：只接受项目内相对路径，且文件必须真实存在。 */
const PATH_FIELDS = ['audioFile', 'frameFile', 'videoFile'] as const

const PATCH_FIELDS: ReadonlySet<string> = new Set([
  'title', 'scene', 'timeOfDay', 'narration', 'imagePrompt', 'videoPrompt',
  'durationSec', 'characters', 'props', 'dialogue', 'bindings',
  ...PATH_FIELDS,
])

/** 一个 Beat 的摘要：patch 响应只回这些字段，避免把整份项目塞回面板。 */
export interface BeatSummary {
  /** 稳定身份；重排后不变，节点据此跟随同一个 Beat。 */
  beatId: string
  index: number
  title: string
  scene: string
  durationSec: number
  /** 槽位绑定（候选组 + 主选）；旧项目为空对象。 */
  bindings: ReturnType<typeof beatBindingsOf>
  /** 主产物路径镜像：绑定写入时同步，旧项目里也可能是唯一事实。 */
  frameFile?: string
  videoFile?: string
  audioFile?: string
}

export interface EpisodeBeatsSummary {
  index: number
  title: string
  beats: BeatSummary[]
}

export interface BeatsPatchResult {
  projectId: string
  /** 实际写入的 patch 列表，顺序与请求一致。 */
  applied: Array<{ episode: number; beat: number }>
  /** 写回后所有分集的 Beat 摘要（未改动的集也返回，便于节点整体刷新）。 */
  episodes: EpisodeBeatsSummary[]
  updatedAt: string
}

function beatSummaryOf(beat: Beat): BeatSummary {
  return {
    beatId: asText(beat.beatId),
    index: beat.index,
    title: beat.title,
    scene: beat.scene,
    durationSec: beat.durationSec,
    bindings: beatBindingsOf(beat),
    ...(beat.frameFile ? { frameFile: beat.frameFile } : {}),
    ...(beat.videoFile ? { videoFile: beat.videoFile } : {}),
    ...(beat.audioFile ? { audioFile: beat.audioFile } : {}),
  }
}

function episodeSummaries(project: ProjectState): EpisodeBeatsSummary[] {
  return project.episodes.map(episode => ({
    index: episode.index,
    title: episode.title,
    beats: episode.beats.map(beatSummaryOf),
  }))
}

/**
 * 校验并归一化一个项目内相对路径。
 *
 * 先按 `realpath` 解析项目根与目标文件，再做前缀比对：符号链接指向项目外也一并拒绝；
 * 空串表示清空该字段（节点删除已写回产物时用）。
 * @returns 归一化后的相对路径（正斜杠）；空串表示清空。
 */
async function projectRelativeFile(root: string, value: unknown, label: string): Promise<string> {
  const raw = asText(value).trim().replace(/\\/g, '/')
  if (!raw) return ''
  if (isAbsolute(raw) || raw.startsWith('/') || /^[a-zA-Z]:\//.test(raw)) {
    throw new Error(`${label} 只接受项目内相对路径，不能是绝对路径：${raw}`)
  }
  if (raw.split('/').some(segment => segment === '..')) {
    throw new Error(`${label} 不能包含 ..：${raw}`)
  }
  const target = await realpath(resolve(root, raw)).catch(() => '')
  if (!target || (target !== root && !target.startsWith(root + sep))) {
    throw new Error(`${label} 不在项目目录内或文件不存在：${raw}`)
  }
  const info = await stat(target).catch(() => null)
  if (!info?.isFile()) throw new Error(`${label} 不是文件：${raw}`)
  return raw
}

/**
 * 校验并归一化一个 patch 的 fields：未知字段直接拒绝，数值越界在落盘前报错。
 * 归一化后的值可以直接赋给 beat（路径字段空串表示删除）；
 * `bindings` 单独返回已校验的绑定，由调用方先写绑定记录再应用到 beat。
 */
async function patchFieldsOf(
  workspaceDir: string,
  projectId: string,
  root: string,
  value: unknown,
): Promise<{ fields: Record<string, unknown>; bindings: PreparedBeatBinding[] }> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('fields 必须是对象')
  const input = value as Record<string, unknown>
  for (const key of Object.keys(input)) {
    if (!PATCH_FIELDS.has(key)) {
      throw new Error(`不支持的字段：${key}（可用：${[...PATCH_FIELDS].join(' / ')}）`)
    }
  }
  const fields: Record<string, unknown> = {}
  if ('title' in input) fields.title = clampText(input.title, MAX_NAME)
  if ('scene' in input) fields.scene = clampText(input.scene, MAX_NAME)
  if ('timeOfDay' in input) fields.timeOfDay = clampText(input.timeOfDay, MAX_NAME)
  if ('narration' in input) fields.narration = clampText(input.narration, MAX_TEXT)
  if ('imagePrompt' in input) fields.imagePrompt = clampText(input.imagePrompt, MAX_TEXT)
  if ('videoPrompt' in input) fields.videoPrompt = clampText(input.videoPrompt, MAX_TEXT)
  if ('durationSec' in input) fields.durationSec = durationOf(input.durationSec)
  if ('characters' in input) fields.characters = listOf(input.characters)
  if ('props' in input) fields.props = listOf(input.props)
  if ('dialogue' in input) fields.dialogue = dialogueOf(input.dialogue)
  for (const key of PATH_FIELDS) {
    if (key in input) fields[key] = await projectRelativeFile(root, input[key], key)
  }
  const bindings = 'bindings' in input
    ? await prepareBeatBindings({ workspaceDir, projectId, bindings: input.bindings })
    : []
  return { fields, bindings }
}

function applyPatchFields(beat: EditableBeat, fields: Record<string, unknown>): void {
  if ('title' in fields && fields.title) beat.title = fields.title as string
  if ('scene' in fields && fields.scene) beat.scene = fields.scene as string
  if ('timeOfDay' in fields) beat.timeOfDay = fields.timeOfDay as string
  if ('narration' in fields) beat.narration = fields.narration as string
  if ('imagePrompt' in fields) beat.imagePrompt = fields.imagePrompt as string
  if ('videoPrompt' in fields) beat.videoPrompt = fields.videoPrompt as string
  if ('durationSec' in fields) beat.durationSec = fields.durationSec as number
  if ('characters' in fields) beat.characters = fields.characters as string[]
  if ('props' in fields) beat.props = fields.props as string[]
  if ('dialogue' in fields) beat.dialogue = fields.dialogue as BeatContextDialogue[]
  for (const key of PATH_FIELDS) {
    if (!(key in fields)) continue
    const value = fields[key] as string
    if (value) beat[key] = value
    else Reflect.deleteProperty(beat, key)
  }
}

/**
 * 批量写回多个 Beat：先整批校验（存在性 / 字段白名单 / 绑定解析 / 产物路径），全部通过才落盘。
 * 同一 patch 同时给 `bindings` 与旧路径字段时，显式路径优先于绑定镜像。
 * 任一 patch 失败时整批拒绝，错误信息带 `patches[i]` 索引。
 * @param workspaceDir - 项目工作区根目录。
 * @param projectId - 项目 id。
 * @param input - 请求体：patches（最多 200 条，每条 {episode, beat, fields}）。
 */
export async function patchBeats(
  workspaceDir: string,
  projectId: string,
  input: Record<string, unknown>,
): Promise<BeatsPatchResult> {
  const project = await loadProject(workspaceDir, projectId)
  const rows = input.patches
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('patches 必须是非空数组')
  if (rows.length > MAX_PATCHES) {
    throw new Error(`一次最多写回 ${String(MAX_PATCHES)} 条 Beat，本次 ${String(rows.length)} 条`)
  }
  const root = await realpath(projectDir(workspaceDir, project.id)).catch(() => '')
  if (!root) throw new Error(`项目 ${project.id} 的目录不存在`)

  const prepared: Array<{
    episode: EpisodeState
    beat: EditableBeat
    fields: Record<string, unknown>
    bindings: PreparedBeatBinding[]
  }> = []
  for (let index = 0; index < rows.length; index += 1) {
    try {
      const entry: unknown = rows[index]
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('必须是 {episode, beat, fields} 对象')
      const row = entry as Record<string, unknown>
      const episode = episodeOf(project, indexOf(row.episode, 'episode'))
      const beat = beatOf(episode, indexOf(row.beat, 'beat')) as EditableBeat
      const parsed = await patchFieldsOf(workspaceDir, project.id, root, row.fields)
      prepared.push({ episode, beat, fields: parsed.fields, bindings: parsed.bindings })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`批量写回被拒绝（patches[${String(index)}]）：${detail}`)
    }
  }

  const touched = new Set<EpisodeState>()
  for (const row of prepared) {
    // 先落绑定记录：失败时本批不保存项目，Beat 上不会出现半写状态。
    if (row.bindings.length > 0) {
      await writeBeatBindings({
        workspaceDir,
        projectId: project.id,
        beatId: asText(row.beat.beatId),
        prepared: row.bindings,
      })
      applyBeatBindings(row.beat, row.bindings)
    }
    applyPatchFields(row.beat, row.fields)
    touched.add(row.episode)
  }
  const now = new Date().toISOString()
  for (const episode of touched) episode.updatedAt = now
  await saveProject(workspaceDir, project)
  return {
    projectId: project.id,
    applied: prepared.map(row => ({ episode: row.episode.index, beat: row.beat.index })),
    episodes: episodeSummaries(project),
    updatedAt: project.updatedAt,
  }
}

/* ── 分镜重排 / 删除 ───────────────────────────────────────── */

/** 单集 Beat 数量上限：与脚本生成的上限一致，防止异常数据撑爆重排。 */
const MAX_ORDER = 500

export interface BeatsReorderResult {
  projectId: string
  /** 重排后的整集（beat.index 已从 1 连续编号）。 */
  episode: EpisodeState
  /** 本次删除的原始 beat 序号。 */
  removed: number[]
}

/** 解析序号数组：必须是正整数、不能重复。 */
function orderOf(value: unknown, label: string): number[] {
  if (!Array.isArray(value)) throw new Error(`${label} 必须是 Beat 序号数组`)
  if (value.length > MAX_ORDER) throw new Error(`${label} 最多 ${String(MAX_ORDER)} 项`)
  const seen = new Set<number>()
  return value.map((item, index) => {
    const parsed = indexOf(item, `${label}[${String(index)}]`)
    if (seen.has(parsed)) throw new Error(`${label} 不能重复：${String(parsed)}`)
    seen.add(parsed)
    return parsed
  })
}

/**
 * 重排 / 删除一集的 Beat。
 *
 * 约束：`order` 必须是本集现有 beat.index 的完整排列；`removed` 可省略，
 * 其成员必须存在于本集且不重复，也不能同时出现在 `order` 里。
 * 成功后就地重编号并返回整集；失败不改动任何数据。重编号只改 `index`，
 * `beatId` 随 Beat 对象移动（删除只丢弃对应 Beat），所以外部引用不会因重排失效。
 * @param workspaceDir - 项目工作区根目录。
 * @param projectId - 项目 id。
 * @param input - 请求体：episode / order / removed?。
 */
export async function reorderBeats(
  workspaceDir: string,
  projectId: string,
  input: Record<string, unknown>,
): Promise<BeatsReorderResult> {
  const project = await loadProject(workspaceDir, projectId)
  const episode = episodeOf(project, indexOf(input.episode, 'episode'))
  const existing = episode.beats.map(beat => beat.index)
  if (existing.length === 0) throw new Error(`第 ${String(episode.index)} 集还没有 Beat，无法重排`)
  const known = new Set(existing)
  const order = orderOf(input.order, 'order')
  for (const index of order) {
    if (!known.has(index)) throw new Error(`order 里的 Beat 不在第 ${String(episode.index)} 集：${String(index)}`)
  }
  const removed = input.removed === undefined || input.removed === null ? [] : orderOf(input.removed, 'removed')
  for (const index of removed) {
    if (!known.has(index)) throw new Error(`removed 里的 Beat 不在第 ${String(episode.index)} 集：${String(index)}`)
  }
  const ordered = new Set(order)
  for (const index of removed) {
    if (ordered.has(index)) throw new Error(`Beat ${String(index)} 不能同时出现在 order 与 removed`)
  }
  const dropped = new Set(removed)
  const missing = existing.filter(index => !ordered.has(index) && !dropped.has(index))
  if (missing.length > 0) {
    throw new Error(`order 必须是本集 Beat 的完整排列；缺少：${missing.join('、')}`)
  }

  const byIndex = new Map(episode.beats.map(beat => [beat.index, beat]))
  episode.beats = order.map((sourceIndex, position) => {
    const beat = byIndex.get(sourceIndex) as Beat
    beat.index = position + 1
    return beat
  })
  episode.updatedAt = new Date().toISOString()
  await saveProject(workspaceDir, project)
  return { projectId: project.id, episode, removed }
}
