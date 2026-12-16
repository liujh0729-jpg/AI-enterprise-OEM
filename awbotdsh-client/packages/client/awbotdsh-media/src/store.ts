import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { TOOLS_WORKSPACE_ID } from './toolbox/spec.js'
import {
  CANVAS_EDGE_LIMIT,
  CANVAS_SCHEMA_VERSION,
  CONFIGS_SCHEMA_VERSION,
  PROJECT_SCHEMA_VERSION,
  defaultEpisodeStages,
  defaultProjectStages,
  type Beat,
  type CanvasEdge,
  type CanvasLayout,
  type ChapterMeta,
  type EpisodeState,
  type ProjectState,
  type WhiteModelAsset,
} from './types.js'

const SOURCE_FILE = 'source.txt'

/** JSON 文档的一层：非空、非数组的对象。 */
type JsonObject = Record<string, unknown>

function isJsonObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 入参是 JSON 字段，可能是任意值；只把字符串与数字当作文本，其余一律视为空，避免 `[object Object]`。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** 磁盘 JSON 的一层：只认非空对象（数组也按对象处理，保持旧数据可读）。 */
function objectEntries(value: unknown): Array<[string, unknown]> {
  if (!value || typeof value !== 'object') return []
  return Object.entries(value as Record<string, unknown>)
}

/* ── schemaVersion 读取与迁移 ─────────────────────────────── */

/**
 * 校验文档声明的 `schemaVersion`。
 *
 * 未来版本直接拒绝：用旧插件读新文档，随后一次保存就会把新字段洗掉。
 * @param label - 出现在错误里的人类可读文件描述（已含项目 id）。
 * @returns 文档版本号（1..current）。
 */
function declaredSchemaVersion(doc: JsonObject, label: string, current: number): number {
  const raw = doc.schemaVersion
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1) {
    throw new Error(
      `${label} 的 schemaVersion 非法（${String(raw)}），当前最高支持 ${String(current)}；`
      + '请修复该字段，或删除文件后从备份恢复',
    )
  }
  if (raw > current) {
    throw new Error(
      `${label} 的 schemaVersion 为 ${String(raw)}，高于当前插件支持的 ${String(current)}；`
      + '请升级创作插件后再打开，避免旧版本覆盖新数据',
    )
  }
  return raw
}

/**
 * 旧项目没有 `schemaVersion`：`version: 1|2` 的文档、以及没有 `version` 但已有 `episodes`
 * 的更早期文档，都按 schemaVersion 0（还没有版本字段的时代）处理。
 */
function legacyProjectVersion(doc: JsonObject, label: string): number {
  if (doc.version === 1 || doc.version === 2) return 0
  if (doc.version === undefined && Array.isArray(doc.episodes)) return 0
  throw new Error(
    `${label} 缺少可识别的 schemaVersion 或 version，无法判断数据格式；`
    + '请确认这是创作插件的项目文件，或从备份恢复',
  )
}

/** 文档版本：新文档看 `schemaVersion`，旧项目回退到 `version`。 */
function projectVersionOf(doc: JsonObject, label: string): number {
  return doc.schemaVersion === undefined
    ? legacyProjectVersion(doc, label)
    : declaredSchemaVersion(doc, label, PROJECT_SCHEMA_VERSION)
}

/** 文档里的乐观版本号；缺失或非法时返回 undefined（旧文档没有这个字段）。 */
function readRevision(doc: unknown): number | undefined {
  const raw = isJsonObject(doc) ? doc.revision : undefined
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined
}

/**
 * 为每个 Beat 补齐稳定身份：缺 `beatId` 或项目内重复时生成新值，`index` 不是正整数时按位置补 1..n。
 * 重排 / 删除不会调用这里，所以已有 beatId 保持不变。
 * @returns 是否改动了任何 Beat（决定加载后是否要回写磁盘）。
 */
function ensureBeatIds(project: ProjectState): boolean {
  const seen = new Set<string>()
  let changed = false
  for (const episode of project.episodes) {
    for (let position = 0; position < episode.beats.length; position += 1) {
      const beat = episode.beats[position] as Beat
      const stored = typeof beat.beatId === 'string' ? beat.beatId.trim() : ''
      if (!stored || seen.has(stored)) {
        beat.beatId = randomUUID()
        changed = true
      }
      seen.add(beat.beatId as string)
      if (!Number.isInteger(beat.index) || beat.index < 1) {
        beat.index = position + 1
        changed = true
      }
    }
  }
  return changed
}

/**
 * project.json 增量迁移（就地改写，保留未知键）。
 *
 * 0 → 1：补齐 Beat 稳定身份与 `revision`；同时把缺省数组/阶段补成当前结构。
 * @param label - 错误信息里的文件描述。
 */
function migrateProjectDocument(doc: JsonObject, label: string): { project: ProjectState; migrated: boolean } {
  const from = projectVersionOf(doc, label)
  if (!Array.isArray(doc.episodes)) throw new Error(`${label} 缺少 episodes 数组，无法读取分集与 Beat`)
  const project = doc as unknown as ProjectState
  project.version = 2
  project.stages = { ...defaultProjectStages(), ...(isJsonObject(project.stages) ? project.stages : {}) }
  project.chapters = Array.isArray(project.chapters) ? project.chapters : []
  project.characters = Array.isArray(project.characters) ? project.characters : []
  project.scenes = Array.isArray(project.scenes) ? project.scenes : []
  project.props = Array.isArray(project.props) ? project.props : []
  // whiteModels 来自 JSON 文件：非对象或缺 id/file 的条目直接丢弃。
  project.whiteModels = Array.isArray(project.whiteModels)
    ? (project.whiteModels as unknown[]).filter((entry): entry is WhiteModelAsset =>
      entry !== null && typeof entry === 'object'
      && typeof (entry as { id?: unknown }).id === 'string'
      && typeof (entry as { file?: unknown }).file === 'string')
    : []
  project.prompts = isJsonObject(project.prompts) ? project.prompts : {}
  project.episodes = project.episodes.map((episode, position) => {
    if (!isJsonObject(episode)) throw new Error(`${label} 的 episodes[${String(position)}] 不是对象，无法读取`)
    const row = episode as unknown as EpisodeState
    row.stages = { ...defaultEpisodeStages(), ...(isJsonObject(row.stages) ? row.stages : {}) }
    row.beats = Array.isArray(row.beats) ? row.beats.filter(isJsonObject) : []
    return row
  })
  const addedIds = ensureBeatIds(project)
  project.schemaVersion = PROJECT_SCHEMA_VERSION
  const revision = readRevision(doc)
  if (revision === undefined) delete project.revision
  else project.revision = revision
  return { project, migrated: from < PROJECT_SCHEMA_VERSION || addedIds }
}

/* ── 同进程单写者 ─────────────────────────────────────────── */

/** 按项目目录串行化的写入队列：同一进程内的读改写不会交叉落盘。 */
const writeQueues = new Map<string, Promise<void>>()

/**
 * 把一次写入排到该项目目录的队尾；前一次失败不影响后一次。
 * @param key - 队列键（项目目录）。
 * @param work - 实际写入动作。
 */
function serializeWrite<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(key) ?? Promise.resolve()
  const run = previous.then(work, work)
  const tail = run.then(() => undefined, () => undefined)
  writeQueues.set(key, tail)
  void tail.then(() => {
    if (writeQueues.get(key) === tail) writeQueues.delete(key)
  })
  return run
}

export function sanitizeProjectId(raw: unknown): string {
  const value = asText(raw).trim()
  if (!value) throw new Error('请填写项目 id')
  const cleaned = value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80)
  if (!cleaned) throw new Error(`项目 id 不合法：${value}`)
  return cleaned
}

export function projectDir(workspaceDir: string, id: string): string {
  return join(workspaceDir, sanitizeProjectId(id))
}

export function episodeDir(workspaceDir: string, id: string, episode: number): string {
  return join(projectDir(workspaceDir, id), `ep${String(episode).padStart(3, '0')}`)
}

export async function writeText(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`
  await writeFile(temp, content, 'utf8')
  try {
    await rename(temp, path)
  } catch {
    await rm(path, { force: true })
    await rename(temp, path)
  }
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await writeText(path, JSON.stringify(value, null, 2) + '\n')
}

export async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export async function createProject(
  workspaceDir: string,
  raw: { id?: string; title?: string; source: string; aspectRatio: string; targetEpisodes: number; targetBeats: number },
): Promise<ProjectState> {
  const source = raw.source.replace(/\r\n/g, '\n').trim()
  const title = raw.title?.trim() || '未命名项目'
  const id = sanitizeProjectId(raw.id || title)
  const dir = projectDir(workspaceDir, id)
  if (await exists(join(dir, 'project.json'))) throw new Error(`项目 ${id} 已存在`)

  await mkdir(dir, { recursive: true })
  await writeText(join(dir, SOURCE_FILE), source ? source + '\n' : '')
  const now = new Date().toISOString()
  const project: ProjectState = {
    version: 2,
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id,
    title,
    createdAt: now,
    updatedAt: now,
    sourceFile: SOURCE_FILE,
    sourceChars: source.length,
    style: {
      aspectRatio: raw.aspectRatio,
      targetEpisodes: raw.targetEpisodes,
      targetBeats: raw.targetBeats,
      genre: '',
      tone: '',
    },
    stages: defaultProjectStages(),
    bible: null,
    chapters: source ? parseChapters(source) : [],
    characters: [],
    scenes: [],
    props: [],
    episodes: [],
    prompts: {},
    canvasLayoutVersion: 3,
  }
  await saveProject(workspaceDir, project)
  return project
}

/**
 * 读取项目并做增量迁移：旧版本按 0 → 1 升级，缺 Beat 身份的补齐后立即回写。
 *
 * 迁移写回失败不影响读取（下一次保存会再次补齐），但仍把当前文档返回给调用方。
 */
export async function loadProject(workspaceDir: string, rawId: string): Promise<ProjectState> {
  const id = sanitizeProjectId(rawId)
  const file = join(projectDir(workspaceDir, id), 'project.json')
  const label = `项目 ${id} 的 project.json`
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(await exists(file)
      ? `${label} 无法读取：${detail}`
      : `项目 ${id} 不存在：${detail}`)
  }
  if (!isJsonObject(parsed)) throw new Error(`${label} 顶层必须是 JSON 对象`)
  const { project, migrated } = migrateProjectDocument(parsed, label)
  if (migrated) await saveProject(workspaceDir, project).catch(() => undefined)
  return project
}

/**
 * 原子写入项目并递增 `revision`。
 *
 * 同一进程内按项目目录串行；`revision` 落后于磁盘时拒绝写入并提示重新加载，避免
 * load→改→save 覆盖并发修改（例如面板编辑与长任务同时写同一项目）。
 */
export async function saveProject(workspaceDir: string, project: ProjectState): Promise<void> {
  const dir = projectDir(workspaceDir, project.id)
  await serializeWrite(dir, async () => {
    const file = join(dir, 'project.json')
    const onDisk = readRevision(await readJson<unknown>(file).catch(() => undefined))
    if (project.revision !== undefined && onDisk !== undefined && project.revision !== onDisk) {
      throw new Error(
        `项目 ${project.id} 已被其他操作更新（磁盘 revision ${String(onDisk)}，本次基于 ${String(project.revision)}）；`
        + '请重新加载项目后再保存，避免覆盖他人修改',
      )
    }
    ensureBeatIds(project)
    project.version = 2
    project.schemaVersion = PROJECT_SCHEMA_VERSION
    project.revision = (onDisk ?? project.revision ?? 0) + 1
    project.updatedAt = new Date().toISOString()
    await writeJson(file, project)
  })
}

export async function listProjects(workspaceDir: string): Promise<ProjectState[]> {
  let rows
  try {
    rows = await readdir(workspaceDir, { withFileTypes: true })
  } catch {
    return []
  }
  const projects: ProjectState[] = []
  for (const row of rows) {
    if (!row.isDirectory() || row.name === TOOLS_WORKSPACE_ID) continue
    try {
      projects.push(await loadProject(workspaceDir, row.name))
    } catch {
      // 忽略不是项目的目录
    }
  }
  return projects.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

export async function removeProject(workspaceDir: string, rawId: string): Promise<void> {
  const id = sanitizeProjectId(rawId)
  await rm(projectDir(workspaceDir, id), { recursive: true, force: true })
}

export async function readSource(workspaceDir: string, project: ProjectState): Promise<string> {
  return readFile(join(projectDir(workspaceDir, project.id), project.sourceFile), 'utf8')
}

export async function writeSource(workspaceDir: string, project: ProjectState, source: string): Promise<void> {
  const clean = source.replace(/\r\n/g, '\n').trim()
  if (!clean) throw new Error('小说正文为空')
  await writeText(join(projectDir(workspaceDir, project.id), project.sourceFile), clean + '\n')
  project.sourceChars = clean.length
  project.chapters = parseChapters(clean)
}

export function parseChapters(source: string): ChapterMeta[] {
  const text = source.replace(/\r\n/g, '\n')
  const pattern = /^[ \t]*(第[0-9零一二三四五六七八九十百千万两]+[章节回卷集][^\n]{0,40})[ \t]*$/gm
  const rows: Array<{ title: string; start: number }> = []
  for (const match of text.matchAll(pattern)) {
    rows.push({ title: (match[1] ?? '').trim(), start: match.index })
  }
  if (rows.length === 0) {
    const paragraphs: ChapterMeta[] = []
    let cursor = 0
    let index = 1
    while (cursor < text.length) {
      const end = Math.min(text.length, cursor + 3000)
      paragraphs.push({ index, title: `片段 ${index}`, start: cursor, end })
      cursor = end
      index += 1
    }
    return paragraphs
  }
  return rows.map((row, index) => ({
    index: index + 1,
    title: row.title,
    start: row.start,
    end: rows[index + 1]?.start ?? text.length,
  }))
}

export function projectSummary(project: ProjectState): Record<string, unknown> {
  return {
    id: project.id,
    title: project.title,
    sourceChars: project.sourceChars,
    hasSource: project.sourceChars > 0,
    updatedAt: project.updatedAt,
    createdAt: project.createdAt,
    stages: project.stages,
    canvasLayoutVersion: project.canvasLayoutVersion ?? 0,
    episodes: project.episodes.map(episode => ({
      index: episode.index,
      title: episode.title,
      beats: episode.beats.length,
      stages: episode.stages,
    })),
    characters: project.characters.length,
    scenes: project.scenes.length,
    props: project.props.length,
    beats: project.episodes.reduce((total, episode) => total + episode.beats.length, 0),
    media: {
      portraits: project.characters.filter(item => Boolean(item.portraitFile)).length,
      sceneImages: project.scenes.filter(item => Boolean(item.imageFile)).length,
      frames: project.episodes.reduce((total, episode) => total + episode.beats.filter(beat => Boolean(beat.frameFile)).length, 0),
      videos: project.episodes.reduce((total, episode) => total + episode.beats.filter(beat => Boolean(beat.videoFile)).length, 0),
      audios: project.episodes.reduce((total, episode) => total + episode.beats.filter(beat => Boolean(beat.audioFile)).length, 0),
      finals: project.episodes.filter(episode => Boolean(episode.finalFile)).length,
    },
  }
}

function canvasFile(workspaceDir: string, id: string): string {
  return join(projectDir(workspaceDir, id), 'canvas.json')
}

/**
 * 画布文档：坐标 + 用户连线。
 *
 * `edges: null` 表示「用户从未编辑过连线」——旧文档没有该字段，或用户撤销回默认；
 * 面板据此沿用内置主链默认边。空数组 `[]` 表示用户明确删光了连线。
 */
export interface CanvasDocument {
  readonly positions: CanvasLayout
  readonly edges: CanvasEdge[] | null
}

const CANVAS_NODE_ID = /^[a-z][a-z0-9-]{0,39}$/

/**
 * 连线清洗：只收两个合法节点 id，去自环、去重、截断到上限。
 *
 * 节点是否存在由面板按当前节点注册表校验；存储层只保证文档结构安全可读。
 * @param value - 磁盘或请求里的 `edges` 字段（`[[from, to], ...]` 或 `[{from, to}, ...]`）。
 * @returns 清洗后的边；字段不是数组时返回 `null`（视为未编辑）。
 */
function sanitizeCanvasEdges(value: unknown): CanvasEdge[] | null {
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  const result: CanvasEdge[] = []
  for (const entry of value) {
    let from: unknown
    let to: unknown
    if (Array.isArray(entry)) {
      from = entry[0]
      to = entry[1]
    } else if (isJsonObject(entry)) {
      from = entry.from
      to = entry.to
    } else continue
    if (typeof from !== 'string' || typeof to !== 'string') continue
    const left = from.trim()
    const right = to.trim()
    if (!CANVAS_NODE_ID.test(left) || !CANVAS_NODE_ID.test(right)) continue
    if (left === right) continue
    const key = `${left}\u0000${right}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push([left, right])
    if (result.length >= CANVAS_EDGE_LIMIT) break
  }
  return result
}

function positionsFrom(source: unknown): CanvasLayout {
  const result: CanvasLayout = {}
  for (const [key, value] of objectEntries(source)) {
    const point = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const x = Number(point.x)
    const y = Number(point.y)
    if (!key || !Number.isFinite(x) || !Number.isFinite(y)) continue
    result[key.slice(0, 80)] = { x: Math.max(-20000, Math.min(20000, x)), y: Math.max(-20000, Math.min(20000, y)) }
  }
  return result
}

/**
 * 读取画布文档（坐标 + 连线）。
 *
 * 旧文件是「节点 id → {x,y}」的裸表（schemaVersion 0）；带 `schemaVersion` 的文档把坐标放在
 * `positions` 下，schemaVersion ≥ 2 时还可带 `edges`。文件缺失视为空画布；损坏或版本非法给出
 * 可操作错误——静默回空会在下次保存时把整张画布冲掉。
 */
export async function loadCanvasDocument(workspaceDir: string, id: string): Promise<CanvasDocument> {
  const projectId = sanitizeProjectId(id)
  const file = canvasFile(workspaceDir, projectId)
  const label = `项目 ${projectId} 的 canvas.json`
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (!(await exists(file))) return { positions: {}, edges: null }
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`${label} 无法读取：${detail}；请修复或删除该文件后重新保存画布`)
  }
  if (!isJsonObject(parsed)) throw new Error(`${label} 顶层必须是 JSON 对象`)
  let source: unknown = parsed
  let edges: CanvasEdge[] | null = null
  if (parsed.schemaVersion !== undefined) {
    declaredSchemaVersion(parsed, label, CANVAS_SCHEMA_VERSION)
    source = parsed.positions
    if (!isJsonObject(source)) throw new Error(`${label} 的 positions 必须是对象`)
    edges = sanitizeCanvasEdges(parsed.edges)
  }
  return { positions: positionsFrom(source), edges }
}

/** 读取画布坐标（旧调用方只关心位置；连线用 {@link loadCanvasDocument}）。 */
export async function loadCanvas(workspaceDir: string, id: string): Promise<CanvasLayout> {
  return (await loadCanvasDocument(workspaceDir, id)).positions
}

/** 节点参数配置：与坐标分开存，canvas.json 的结构只认 {x,y}，混写会让旧数据读成非法值。 */
export type NodeConfigs = Record<string, Record<string, Record<string, string | number | boolean>>>

const CONFIG_NODES = 200
const CONFIG_KINDS = 8
const CONFIG_KEYS = 60
const CONFIG_TEXT = 4000

/** 节点配置的当前文件名（架构 §5.4）。写入只写这个名字。 */
export const NODE_CONFIGS_FILE = 'node-configs.json'
/** 旧文件名：只作为迁移来源读取，迁移成功后改名为 {@link LEGACY_NODE_CONFIGS_BACKUP}。 */
export const LEGACY_NODE_CONFIGS_FILE = 'configs.json'
/** 旧文件迁移后的只读备份名：内容原样保留，插件不再读也不再写。 */
export const LEGACY_NODE_CONFIGS_BACKUP = 'configs.json.bak'

function configsFile(workspaceDir: string, id: string): string {
  return join(projectDir(workspaceDir, id), NODE_CONFIGS_FILE)
}

/**
 * 只收标量与有限长度：配置层写什么不由前端说了算，越界值直接丢。
 *
 * 未知节点 id / kind / 字段名一律保留（不做白名单），只要值是标量；对象与数组值丢弃，
 * 因为它们无法无损 JSON 往返到节点参数。
 */
export function sanitizeConfigs(value: unknown): NodeConfigs {
  const result: NodeConfigs = {}
  if (!value || typeof value !== 'object') return result
  for (const [nodeId, kinds] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(result).length >= CONFIG_NODES) break
    if (!kinds || typeof kinds !== 'object') continue
    const bag: Record<string, Record<string, string | number | boolean>> = {}
    for (const [kind, fields] of Object.entries(kinds as Record<string, unknown>)) {
      if (Object.keys(bag).length >= CONFIG_KINDS) break
      if (!fields || typeof fields !== 'object') continue
      const inner: Record<string, string | number | boolean> = {}
      for (const [key, raw] of Object.entries(fields as Record<string, unknown>)) {
        if (Object.keys(inner).length >= CONFIG_KEYS) break
        if (typeof raw === 'boolean') inner[key.slice(0, 80)] = raw
        else if (typeof raw === 'number' && Number.isFinite(raw)) inner[key.slice(0, 80)] = raw
        else if (typeof raw === 'string') inner[key.slice(0, 80)] = raw.slice(0, CONFIG_TEXT)
      }
      if (Object.keys(inner).length) bag[kind.slice(0, 40)] = inner
    }
    if (Object.keys(bag).length) result[nodeId.slice(0, 80)] = bag
  }
  return result
}

/** 读取失败的统一可操作文案：校验前提是该文件确实存在，避免把「刚被删」误报成损坏。 */
function configsReadError(label: string, error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error)
  return new Error(`${label} 无法读取：${detail}；请修复或删除该文件后重新保存节点配置`)
}

/**
 * 读取一个节点配置文档（新名或旧名）。
 *
 * 旧文档是裸的三层表（schemaVersion 0）；带 `schemaVersion` 的文档把配置放在 `nodes` 下。
 * 文件不存在返回 undefined，由调用方决定是否回退旧文件名；损坏或版本非法必须报错，
 * 静默回空会让下一次保存把用户整份节点配置覆盖掉。
 */
async function readConfigsFile(file: string, label: string): Promise<NodeConfigs | undefined> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (!(await exists(file))) return undefined
    throw configsReadError(label, error)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw configsReadError(label, error)
  }
  if (!isJsonObject(parsed)) throw new Error(`${label} 顶层必须是 JSON 对象；请修复或删除该文件后重新保存节点配置`)
  if (parsed.schemaVersion === undefined) return sanitizeConfigs(parsed)
  declaredSchemaVersion(parsed, label, CONFIGS_SCHEMA_VERSION)
  if (!isJsonObject(parsed.nodes)) {
    throw new Error(`${label} 缺少 nodes 对象；请修复或删除该文件后重新保存节点配置`)
  }
  return sanitizeConfigs(parsed.nodes)
}

/**
 * 旧 `configs.json` 转只读备份：改名而不是删除，数据不丢；已有备份时先清掉再改名。
 *
 * 只在本进程的写入队列里调用（迁移与普通保存同一把锁），避免并发加载同时改名。
 * 旧文件不在时无事发生；改名失败由调用方吞掉，旧文件原地保留同样是安全状态。
 */
async function retireLegacyConfigs(dir: string): Promise<void> {
  const legacy = join(dir, LEGACY_NODE_CONFIGS_FILE)
  if (!(await exists(legacy))) return
  const backup = join(dir, LEGACY_NODE_CONFIGS_BACKUP)
  await rm(backup, { force: true })
  await rename(legacy, backup)
}

/**
 * 旧文件迁移：把读到的配置写成新文件，再把旧文件转成备份。
 *
 * 写入失败不阻断本次读取（内容已在内存里，下一次保存仍写新文件）；并发加载时只有排在队首的
 * 一次真正落盘，后来者看到新文件即跳过写入，只做备份收尾。
 */
async function migrateLegacyConfigs(dir: string, configs: NodeConfigs): Promise<void> {
  await serializeWrite(dir, async () => {
    const target = join(dir, NODE_CONFIGS_FILE)
    if (!(await exists(target))) await writeJson(target, { schemaVersion: CONFIGS_SCHEMA_VERSION, nodes: configs })
    await retireLegacyConfigs(dir)
  })
}

/**
 * 读取节点配置。
 *
 * 优先读 `node-configs.json`；只在它缺失时才读旧 `configs.json`，读成功后迁移写入新名并
 * 把旧文件改名为只读备份。新文件损坏直接报错、不回退旧文件，避免用旧数据覆盖较新的配置。
 * 两个文件都不存在视为空配置。
 */
export async function loadConfigs(workspaceDir: string, id: string): Promise<NodeConfigs> {
  const projectId = sanitizeProjectId(id)
  const dir = projectDir(workspaceDir, projectId)
  const current = await readConfigsFile(join(dir, NODE_CONFIGS_FILE), `项目 ${projectId} 的 ${NODE_CONFIGS_FILE}`)
  if (current) {
    await serializeWrite(dir, () => retireLegacyConfigs(dir)).catch(() => undefined)
    return current
  }
  const legacy = await readConfigsFile(
    join(dir, LEGACY_NODE_CONFIGS_FILE),
    `项目 ${projectId} 的 ${LEGACY_NODE_CONFIGS_FILE}（旧文件名）`,
  )
  if (!legacy) return {}
  await migrateLegacyConfigs(dir, legacy).catch(() => undefined)
  return legacy
}

export async function saveConfigs(workspaceDir: string, id: string, value: unknown): Promise<NodeConfigs> {
  const projectId = sanitizeProjectId(id)
  const result = sanitizeConfigs(value)
  await serializeWrite(projectDir(workspaceDir, projectId), () => writeJson(configsFile(workspaceDir, projectId), {
    schemaVersion: CONFIGS_SCHEMA_VERSION,
    nodes: result,
  }))
  return result
}

/**
 * 原子写入画布文档。
 *
 * `edges` 三态：`undefined` 保留磁盘上的连线（只移动节点的保存不会清掉用户连线）；
 * `null` 明确回到「未编辑」默认态；数组则清洗后整体覆盖。返回值是实际落盘的文档。
 * @param edges - 请求里的 `edges` 字段，见上。
 */
export async function saveCanvasDocument(
  workspaceDir: string,
  id: string,
  layout: unknown,
  edges?: unknown,
): Promise<CanvasDocument> {
  const projectId = sanitizeProjectId(id)
  const positions: CanvasLayout = {}
  for (const [key, value] of Object.entries(layout && typeof layout === 'object' ? layout as Record<string, unknown> : {})) {
    const point = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const x = Number(point.x)
    const y = Number(point.y)
    if (!key || !Number.isFinite(x) || !Number.isFinite(y)) continue
    positions[key.slice(0, 80)] = { x: Math.round(x), y: Math.round(y) }
  }
  const dir = projectDir(workspaceDir, projectId)
  return serializeWrite(dir, async () => {
    // 只在请求没带 edges 时读旧文档：读失败不阻断位置保存，按未编辑处理。
    const previous = edges === undefined
      ? await loadCanvasDocument(workspaceDir, projectId).catch(() => ({ positions: {}, edges: null }))
      : null
    const nextEdges = edges === undefined ? previous?.edges ?? null : sanitizeCanvasEdges(edges)
    const document: Record<string, unknown> = { schemaVersion: CANVAS_SCHEMA_VERSION, positions }
    // 从未编辑过连线时保持旧信封形状（无 edges 字段），新代码读出来同样是默认主链。
    if (nextEdges !== null || edges !== undefined) document.edges = nextEdges
    await writeJson(canvasFile(workspaceDir, projectId), document)
    return { positions, edges: nextEdges }
  })
}

/** 兼容入口：只关心坐标的调用方拿到位置部分。 */
export async function saveCanvas(
  workspaceDir: string,
  id: string,
  layout: unknown,
  edges?: unknown,
): Promise<CanvasLayout> {
  return (await saveCanvasDocument(workspaceDir, id, layout, edges)).positions
}

export function episodeMarkdown(_project: ProjectState, episode: EpisodeState): string {
  const lines: string[] = [`# 第 ${episode.index} 集 · ${episode.title}`, '', episode.summary, '']
  if (episode.hook) lines.push(`> 结尾钩子：${episode.hook}`, '')
  if (episode.story) lines.push('## 故事', '', episode.story, '')
  if (episode.beats.length > 0) {
    lines.push('## 分镜', '')
    for (const beat of episode.beats) lines.push(beatMarkdown(beat), '')
  }
  return lines.join('\n')
}

export function beatMarkdown(beat: Beat): string {
  const lines = [
    `### Beat ${beat.index} · ${beat.title}（${beat.durationSec}s）`,
    `- 场景：${beat.scene}`,
    ...(beat.characters.length > 0 ? [`- 人物：${beat.characters.join('、')}`] : []),
    `- 画面：${beat.action}`,
  ]
  for (const line of beat.dialogue) {
    lines.push(`- ${line.speaker ? `${line.speaker}：` : ''}${line.text}`)
  }
  if (beat.narration) lines.push(`- 旁白：${beat.narration}`)
  if (beat.imagePrompt) lines.push(`- 首帧提示词：${beat.imagePrompt}`)
  if (beat.videoPrompt) lines.push(`- 视频提示词：${beat.videoPrompt}`)
  return lines.join('\n')
}

export async function exportProject(workspaceDir: string, project: ProjectState): Promise<Record<string, unknown>> {
  const dir = join(projectDir(workspaceDir, project.id), 'export')
  await mkdir(dir, { recursive: true })
  const overview = [
    `# ${project.title}`,
    '',
    `- 项目 id：${project.id}`,
    `- 原文：${project.sourceChars} 字`,
    `- 画幅：${project.style.aspectRatio}`,
    `- 人物：${project.characters.map(item => item.name).join('、') || '（未规划）'}`,
    `- 场景：${project.scenes.map(item => item.name).join('、') || '（未规划）'}`,
    '',
    '## 分集',
    '',
    ...project.episodes.map(episode => `${episode.index}. ${episode.title}：${episode.summary}`),
    '',
  ].join('\n')
  await writeText(join(dir, 'README.md'), overview + '\n')
  const episodeFiles: string[] = []
  for (const episode of project.episodes) {
    const name = `ep${String(episode.index).padStart(3, '0')}.md`
    await writeText(join(dir, name), episodeMarkdown(project, episode))
    episodeFiles.push(name)
  }
  await writeJson(join(dir, 'project.json'), project)
  return {
    dir,
    relativeDir: relative(projectDir(workspaceDir, project.id), dir).replace(/\\/g, '/'),
    files: ['README.md', ...episodeFiles, 'project.json'],
  }
}

export function resolveWorkspace(raw: string): string {
  const value = asText(raw).trim()
  return value ? resolve(value) : ''
}
