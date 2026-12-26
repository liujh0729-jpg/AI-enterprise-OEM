/**
 * 创作项目存储：项目目录在 `<creations>/projects/<id>/` 下，含 `project.json`、`source.txt`、
 * `canvas.json` 与 `node-configs.json`。旧创作插件（`$DSH_HOME/awbotdsh-media/projects`）只作只读来源，
 * 永不修改。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/projects
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { writeJsonFile } from '../shared/json-store.ts'
import { ASPECT_RATIOS, creationProjectsDir } from './settings.ts'

export const PROJECT_SCHEMA_VERSION = 1
export const CANVAS_SCHEMA_VERSION = 2
export const CONFIGS_SCHEMA_VERSION = 1
export const NODE_CONFIGS_FILE = 'node-configs.json'
export const CANVAS_EDGE_LIMIT = 200

export type StageStatus = 'pending' | 'running' | 'done' | 'failed' | 'blocked'

export interface ProjectStages {
  ingest: StageStatus
  episodes: StageStatus
  plan: StageStatus
  prompts: StageStatus
  media: StageStatus
  compose: StageStatus
  export: StageStatus
}

export interface CreationStyle {
  aspectRatio: string
  targetEpisodes: number
  targetBeats: number
  genre: string
  tone: string
}

/** 一个创作项目的完整文档（`project.json`）：版本、风格、阶段、原文统计、章节 / 实体 / 分集与提示词覆盖。 */
export interface CreationProject {
  version: 2
  schemaVersion: number
  revision?: number
  id: string
  title: string
  createdAt: string
  updatedAt: string
  sourceFile: string
  sourceChars: number
  style: CreationStyle
  stages: ProjectStages
  bible: unknown
  chapters: Array<Record<string, unknown>>
  characters: unknown[]
  scenes: unknown[]
  props: unknown[]
  episodes: unknown[]
  /** 每项目提示词预设覆盖；默认值在 prompts.ts。 */
  prompts?: Record<string, string>
  canvasLayoutVersion?: number
}

/** 分集里的一句台词；说话人可缺省（旁白/画外音）。 */
export interface CreationBeatDialogue {
  speaker?: string
  text: string
}

/** 分集里的一个分镜（beat）；字段对齐旧创作插件 `Beat` 的文本部分。 */
export interface CreationBeat {
  index: number
  title?: string
  scene?: string
  characters?: string[]
  action?: string
  dialogue?: CreationBeatDialogue[]
  narration?: string
  imagePrompt?: string
  videoPrompt?: string
  durationSec?: number
}

/** 一集：大纲、故事稿、剧本与分镜列表；`index` 为 1–200 的集数。 */
export interface CreationEpisode {
  index: number
  title: string
  summary?: string
  keyEvents?: string[]
  hook?: string
  story?: string
  script?: string
  stages?: Record<string, string>
  beats?: CreationBeat[]
}

/** 创作项目摘要：列表与对外契约使用的轻量字段（不含原文、实体正文与分集正文）。 */
export interface CreationProjectSummary {
  id: string
  title: string
  sourceChars: number
  hasSource: boolean
  createdAt: string
  updatedAt: string
  stages: ProjectStages
  aspectRatio: string
  targetEpisodes: number
  targetBeats: number
  chapters: number
  episodes: number
  /** 所有分集的 beat 总数。 */
  beats: number
  characters: number
  scenes: number
}

export interface CanvasPosition { x: number; y: number }
export type CanvasLayout = Record<string, CanvasPosition>
export type CanvasEdge = readonly [string, string]
export interface CanvasDocument { positions: CanvasLayout; edges: CanvasEdge[] | null }
export type NodeConfigs = Record<string, Record<string, Record<string, string | number | boolean>>>

/** 新建创作项目的入参：标题、可选 id、原文与风格默认值。 */
export interface CreateProjectInput {
  id?: string
  title?: string
  source?: string
  aspectRatio?: string
  targetEpisodes?: number
  targetBeats?: number
}

const STAGE_KEYS: ReadonlyArray<keyof ProjectStages> = ['ingest', 'episodes', 'plan', 'prompts', 'media', 'compose', 'export']
const STAGE_VALUES: readonly StageStatus[] = ['pending', 'running', 'done', 'failed', 'blocked']
const CANVAS_NODE_ID = /^[a-z][a-z0-9-]{0,39}$/
const SOURCE_FILE = 'source.txt'
const CANVAS_FILE = 'canvas.json'

function isRecord (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 项目目录里保留给内部使用的文件名：原文文件名不能占用它们，否则 saveSource 会覆盖项目文件。 */
const RESERVED_PROJECT_FILES = new Set(['project.json', 'canvas.json', 'node-configs.json', 'configs.json', 'export'])

/** 项目内原文文件名：只允许单个安全文件名，排除保留名，缺省或非法时回退 `source.txt`。 */
function safeProjectFile (value: unknown): string {
  const raw = textOf(value, 200)
  if (!raw) return SOURCE_FILE
  const name = basename(raw.replace(/\\/g, '/')).trim()
  if (!name || name === '.' || name === '..' || /[<>:"/\\|?*\u0000-\u001f]/.test(name)) return SOURCE_FILE
  if (RESERVED_PROJECT_FILES.has(name.toLowerCase())) return SOURCE_FILE
  return name
}

function textOf (value: unknown, max = 200): string {
  if (typeof value === 'string') return value.trim().slice(0, max)
  if (typeof value === 'number' && Number.isFinite(value)) return String(value).slice(0, max)
  return ''
}

/** 项目 id 清洗：去掉路径分隔与非法字符，拒绝空值。 */
export function sanitizeProjectId (raw: unknown): string {
  const value = textOf(raw, 400)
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

export function defaultProjectStages (): ProjectStages {
  return { ingest: 'pending', episodes: 'pending', plan: 'pending', prompts: 'pending', media: 'pending', compose: 'pending', export: 'pending' }
}

/** 从旧文档里读阶段状态；非法值回退 pending。 */
function stagesOf (value: unknown): ProjectStages {
  const raw = isRecord(value) ? value : {}
  const stages = defaultProjectStages()
  for (const key of STAGE_KEYS) {
    const status = raw[key]
    if (typeof status === 'string' && (STAGE_VALUES as readonly string[]).includes(status)) stages[key] = status as StageStatus
  }
  return stages
}

function styleOf (value: unknown, fallback: CreationStyle): CreationStyle {
  const raw = isRecord(value) ? value : {}
  const aspectRatio = textOf(raw.aspectRatio)
  const episodes = Math.round(Number(raw.targetEpisodes))
  const beats = Math.round(Number(raw.targetBeats))
  return {
    aspectRatio: ASPECT_RATIOS.includes(aspectRatio) ? aspectRatio : fallback.aspectRatio,
    targetEpisodes: Number.isFinite(episodes) ? Math.min(200, Math.max(1, episodes)) : fallback.targetEpisodes,
    targetBeats: Number.isFinite(beats) ? Math.min(80, Math.max(4, beats)) : fallback.targetBeats,
    genre: textOf(raw.genre, 40),
    tone: textOf(raw.tone, 40),
  }
}

/** 解析小说正文的分章：按「第 N 章 / Chapter N / 数字+标题」行切分。 */
export function parseChapters (source: string): Array<Record<string, unknown>> {
  const text = source.replace(/\r\n/g, '\n')
  const rows: Array<{ title: string; start: number }> = []
  const pattern = /^(?:#[ \t]*)?(?:第[ \t]*[0-9一二三四五六七八九十百千零〇两]+[ \t]*[章节回卷]|Chapter[ \t]+\d+|CHAPTER[ \t]+\d+|\d+[ \t]*[.、])[ \t]*(.*)$/gm
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) rows.push({ title: (match[0] || '').trim().slice(0, 120), start: match.index })
  return rows.map((row, index) => ({
    index: index + 1,
    title: row.title,
    start: row.start,
    end: rows[index + 1]?.start ?? text.length,
  }))
}

export function projectDir (id: string, root: string = creationProjectsDir()): string {
  return join(root, sanitizeProjectId(id))
}

export function projectFile (id: string, root: string = creationProjectsDir()): string {
  return join(projectDir(id, root), 'project.json')
}

export function canvasFile (id: string, root: string = creationProjectsDir()): string {
  return join(projectDir(id, root), CANVAS_FILE)
}

export function configsFile (id: string, root: string = creationProjectsDir()): string {
  return join(projectDir(id, root), NODE_CONFIGS_FILE)
}

async function exists (file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

/**
 * 校验项目文档声明的版本。
 * 旧文档没有 schemaVersion（只有兼容字段 `version: 2` 或更早期结构）一律按版本 0 读取；
 * 高于当前支持版本时拒绝，避免旧代码覆盖新数据。
 */
function declaredProjectVersion (doc: Record<string, unknown>, label: string): number {
  const raw = doc.schemaVersion
  if (raw === undefined) {
    // 旧文档没有 schemaVersion：`version: 1|2` 或有 episodes 的更早期文档按版本 0；
    // 其它形状（既无 version 也无 episodes）不是可识别的项目文件，拒绝读取以免误写回。
    if (doc.version === 1 || doc.version === 2) return 0
    if (doc.version === undefined && Array.isArray(doc.episodes)) return 0
    throw new Error(`${label} 缺少可识别的 schemaVersion 或 version，无法判断数据格式；请确认这是创作项目的项目文件`)
  }
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1) {
    throw new Error(`${label} 的 schemaVersion 非法（${JSON.stringify(raw)}），当前最高支持 ${String(PROJECT_SCHEMA_VERSION)}`)
  }
  if (raw > PROJECT_SCHEMA_VERSION) {
    throw new Error(`${label} 的 schemaVersion 为 ${String(raw)}，高于当前插件支持的 ${String(PROJECT_SCHEMA_VERSION)}，请升级插件后再打开`)
  }
  return raw
}

/** 规范化项目文档：校验版本、补齐缺省字段，未知字段丢弃。 */
export function normalizeProject (raw: unknown, id: string): CreationProject {
  const input = isRecord(raw) ? raw : {}
  declaredProjectVersion(input, `项目 ${id} 的 project.json`)
  const now = new Date().toISOString()
  const style = styleOf(input.style, { aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18, genre: '', tone: '' })
  const sourceChars = Math.max(0, Math.round(Number(input.sourceChars) || 0))
  return {
    version: 2,
    schemaVersion: PROJECT_SCHEMA_VERSION,
    ...(typeof input.revision === 'number' && Number.isFinite(input.revision) ? { revision: input.revision } : {}),
    id,
    title: textOf(input.title, 200) || '未命名项目',
    createdAt: textOf(input.createdAt, 40) || now,
    updatedAt: textOf(input.updatedAt, 40) || now,
    sourceFile: safeProjectFile(input.sourceFile),
    sourceChars,
    style,
    stages: stagesOf(input.stages),
    bible: input.bible ?? null,
    chapters: Array.isArray(input.chapters) ? input.chapters.filter(isRecord) : [],
    characters: Array.isArray(input.characters) ? input.characters : [],
    scenes: Array.isArray(input.scenes) ? input.scenes : [],
    props: Array.isArray(input.props) ? input.props : [],
    episodes: Array.isArray(input.episodes) ? input.episodes : [],
    ...(isRecord(input.prompts)
      ? {
        prompts: Object.fromEntries(
          Object.entries(input.prompts)
            .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
            .map(([key, value]) => [key.slice(0, 80), value.slice(0, 4000)]),
        ),
      }
      : {}),
    ...(typeof input.canvasLayoutVersion === 'number' && Number.isFinite(input.canvasLayoutVersion)
      ? { canvasLayoutVersion: input.canvasLayoutVersion }
      : {}),
  }
}

export function projectSummary (project: CreationProject): CreationProjectSummary {
  return {
    id: project.id,
    title: project.title,
    sourceChars: project.sourceChars,
    hasSource: project.sourceChars > 0,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    stages: { ...project.stages },
    aspectRatio: project.style.aspectRatio,
    targetEpisodes: project.style.targetEpisodes,
    targetBeats: project.style.targetBeats,
    chapters: project.chapters.length,
    episodes: project.episodes.length,
    beats: projectBeats(project),
    characters: project.characters.length,
    scenes: project.scenes.length,
  }
}

/* ------------------------------------------------ 分集与分镜 */

export const MAX_EPISODE_INDEX = 200
export const MAX_BEATS = 80
const MAX_EPISODE_TITLE = 200
const MAX_EPISODE_BODY = 20000
const MAX_EPISODE_HOOK = 2000
const MAX_KEY_EVENTS = 40
const MAX_KEY_EVENT = 500
const MAX_BEAT_TITLE = 200
const MAX_BEAT_SCENE = 200
const MAX_BEAT_ACTION = 4000
const MAX_BEAT_PROMPT = 4000
const MAX_BEAT_NARRATION = 4000
const MAX_BEAT_CHARACTERS = 40
const MAX_BEAT_CHARACTER = 80
const MAX_BEAT_DIALOGUE = 60
const MAX_BEAT_DIALOGUE_TEXT = 2000
const MAX_BEAT_DIALOGUE_SPEAKER = 80
const MAX_STAGE_TEXT = 40
const MAX_STAGES = 12
const MIN_BEAT_DURATION = 1
const MAX_BEAT_DURATION = 120

/** 集数校验：必须是 1–200 的整数，否则抛出可行动错误。 */
export function sanitizeEpisodeIndex (value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.trim()) : NaN
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_EPISODE_INDEX) {
    throw new Error('集数必须是 1-200 的整数')
  }
  return parsed
}

/** 读取分集条目的集数：新字段 `index` 优先，兼容旧字段 `episode` / `no`。 */
function episodeIndexField (item: unknown): number {
  if (!isRecord(item)) return NaN
  const raw = item.index ?? item.episode ?? item.no
  return Number(raw)
}

/**
 * 按 `index`（兼容旧字段 `episode` / `no`）从项目里取一集的原始条目；
 * 与 {@link episodesOf} 一致，缺少集数字段的旧条目按位置（1 起）回退。
 */
function findEpisodeRecord (project: CreationProject, index: number): Record<string, unknown> | undefined {
  const episodes = Array.isArray(project.episodes) ? project.episodes : []
  let position = 0
  for (const item of episodes) {
    if (!isRecord(item)) continue
    position += 1
    const raw = episodeIndexField(item)
    const effective = Number.isInteger(raw) && raw >= 1 && raw <= MAX_EPISODE_INDEX ? raw : position
    if (effective === index) return item
  }
  return undefined
}

/** 分集标题：压成单行并限制长度。 */
function episodeTitleOf (value: unknown, index: number): string {
  const title = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_EPISODE_TITLE) : ''
  return title || `第 ${index} 集`
}

function keyEventsOf (value: unknown): string[] {
  if (typeof value === 'string') {
    return value.split(/[,，、;；\n]/).map(item => item.trim().slice(0, MAX_KEY_EVENT)).filter(Boolean).slice(0, MAX_KEY_EVENTS)
  }
  if (!Array.isArray(value)) return []
  return value
    .map(item => (typeof item === 'string' ? item.trim().slice(0, MAX_KEY_EVENT) : ''))
    .filter(Boolean)
    .slice(0, MAX_KEY_EVENTS)
}

function charactersOf (value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const name = item.replace(/\s+/g, ' ').trim().slice(0, MAX_BEAT_CHARACTER)
    if (!name || seen.has(name)) continue
    seen.add(name)
    result.push(name)
    if (result.length >= MAX_BEAT_CHARACTERS) break
  }
  return result
}

function dialogueOf (value: unknown): CreationBeatDialogue[] {
  if (!Array.isArray(value)) return []
  const result: CreationBeatDialogue[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const text = typeof entry.text === 'string' ? entry.text.trim().slice(0, MAX_BEAT_DIALOGUE_TEXT) : ''
    if (!text) continue
    const speaker = typeof entry.speaker === 'string' ? entry.speaker.trim().slice(0, MAX_BEAT_DIALOGUE_SPEAKER) : ''
    result.push(speaker ? { speaker, text } : { text })
    if (result.length >= MAX_BEAT_DIALOGUE) break
  }
  return result
}

function durationOf (value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return undefined
  return Math.min(MAX_BEAT_DURATION, Math.max(MIN_BEAT_DURATION, Math.round(parsed)))
}

function beatText (value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function normalizeBeat (raw: unknown, index: number): CreationBeat {
  const input = isRecord(raw) ? raw : {}
  const title = beatText(input.title, MAX_BEAT_TITLE)
  const scene = beatText(input.scene, MAX_BEAT_SCENE)
  const action = beatText(input.action, MAX_BEAT_ACTION)
  const characters = charactersOf(input.characters)
  const dialogue = dialogueOf(input.dialogue)
  const narration = beatText(input.narration, MAX_BEAT_NARRATION)
  const imagePrompt = beatText(input.imagePrompt, MAX_BEAT_PROMPT)
  const videoPrompt = beatText(input.videoPrompt, MAX_BEAT_PROMPT)
  const durationSec = durationOf(input.durationSec)
  return {
    index,
    ...(title ? { title } : {}),
    ...(scene ? { scene } : {}),
    ...(characters.length ? { characters } : {}),
    ...(action ? { action } : {}),
    ...(dialogue.length ? { dialogue } : {}),
    ...(narration ? { narration } : {}),
    ...(imagePrompt ? { imagePrompt } : {}),
    ...(videoPrompt ? { videoPrompt } : {}),
    ...(durationSec === undefined ? {} : { durationSec }),
  }
}

/** 规范化分镜列表：最多 80 个，index 重排为 1..N。 */
export function normalizeBeats (raw: unknown): CreationBeat[] {
  if (!Array.isArray(raw)) return []
  const result: CreationBeat[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    result.push(normalizeBeat(entry, result.length + 1))
    if (result.length >= MAX_BEATS) break
  }
  return result
}

function stagesOfEpisode (value: unknown): Record<string, string> {
  if (!isRecord(value)) return {}
  const result: Record<string, string> = {}
  for (const [key, raw] of Object.entries(value)) {
    const name = key.trim().slice(0, MAX_STAGE_TEXT)
    if (!name) continue
    const status = typeof raw === 'string' ? raw.trim().slice(0, MAX_STAGE_TEXT) : ''
    if (!status) continue
    result[name] = status
    if (Object.keys(result).length >= MAX_STAGES) break
  }
  return result
}

/**
 * 规范化一集：补齐标题（缺省 `第 N 集`）、清洗关键事件 / 台词 / 分镜、限制长度，index 固定为传入值。
 * 未知字段丢弃；未设置的字段不写入对象。
 */
export function normalizeEpisode (raw: unknown, index: number): CreationEpisode {
  const epIndex = sanitizeEpisodeIndex(index)
  const input = isRecord(raw) ? raw : {}
  const title = episodeTitleOf(input.title, epIndex)
  const summary = typeof input.summary === 'string'
    ? input.summary.trim().slice(0, MAX_EPISODE_BODY)
    : typeof input.synopsis === 'string' ? input.synopsis.trim().slice(0, MAX_EPISODE_BODY) : ''
  const keyEvents = keyEventsOf(input.keyEvents)
  const hook = typeof input.hook === 'string' ? input.hook.trim().slice(0, MAX_EPISODE_HOOK) : ''
  const story = typeof input.story === 'string' ? input.story.replace(/\r\n/g, '\n').trim().slice(0, MAX_EPISODE_BODY) : ''
  const script = typeof input.script === 'string' ? input.script.replace(/\r\n/g, '\n').trim().slice(0, MAX_EPISODE_BODY) : ''
  const stages = stagesOfEpisode(input.stages)
  const beats = normalizeBeats(input.beats)
  return {
    index: epIndex,
    title,
    ...(summary ? { summary } : {}),
    ...(keyEvents.length ? { keyEvents } : {}),
    ...(hook ? { hook } : {}),
    ...(story ? { story } : {}),
    ...(script ? { script } : {}),
    ...(Object.keys(stages).length ? { stages } : {}),
    ...(beats.length ? { beats } : {}),
  }
}

/** 把项目里已存的分集（兼容旧结构）规范成 `CreationEpisode`。 */
export function episodesOf (project: CreationProject): CreationEpisode[] {
  const episodes = Array.isArray(project.episodes) ? project.episodes : []
  const result: CreationEpisode[] = []
  const seen = new Set<number>()
  for (const item of episodes) {
    if (!isRecord(item)) continue
    const rawIndex = episodeIndexField(item)
    const index = Number.isInteger(rawIndex) && rawIndex >= 1 && rawIndex <= MAX_EPISODE_INDEX ? rawIndex : result.length + 1
    if (seen.has(index)) continue
    seen.add(index)
    result.push(normalizeEpisode(item, index))
  }
  result.sort((left, right) => left.index - right.index)
  return result
}

/** 项目所有分集的 beat 总数（只统计对象条目里的数组）。 */
export function projectBeats (project: CreationProject): number {
  const episodes = Array.isArray(project.episodes) ? project.episodes : []
  let total = 0
  for (const item of episodes) {
    if (isRecord(item) && Array.isArray(item.beats)) total += item.beats.length
  }
  return total
}

/** 按 index 替换或插入一集，结果按 index 升序；其它分集原样保留。 */
export function upsertEpisode (project: CreationProject, episode: CreationEpisode): CreationProject {
  const next = normalizeEpisode(episode, episode.index)
  const episodes = Array.isArray(project.episodes) ? project.episodes.filter(isRecord) : []
  const kept = episodes.filter(item => episodeIndexField(item) !== next.index)
  const rows = [...kept, next].sort((left, right) => {
    const a = episodeIndexField(left)
    const b = episodeIndexField(right)
    return (Number.isFinite(a) ? a : MAX_EPISODE_INDEX + 1) - (Number.isFinite(b) ? b : MAX_EPISODE_INDEX + 1)
  })
  return { ...project, episodes: rows }
}

/** 按 index 读取一集（兼容旧字段），不存在时给可行动错误。 */
function requireEpisodeRecord (project: CreationProject, index: number): Record<string, unknown> {
  const row = findEpisodeRecord(project, index)
  if (!row) {
    const available = episodesOf(project).map(item => String(item.index)).join('、') || '（无）'
    throw new Error(`第 ${index} 集不存在。当前已规划：${available}`)
  }
  return row
}

/** 读取一集并规范化。 */
export async function getEpisode (rawId: unknown, index: unknown, root: string = creationProjectsDir()): Promise<CreationEpisode> {
  const epIndex = sanitizeEpisodeIndex(index)
  const project = await loadProject(rawId, root)
  return normalizeEpisode(requireEpisodeRecord(project, epIndex), epIndex)
}

/** 删除一集（保留其余分集的 index 不变）；集不存在时报错。 */
export async function removeEpisode (rawId: unknown, index: unknown, root: string = creationProjectsDir()): Promise<CreationProject> {
  const epIndex = sanitizeEpisodeIndex(index)
  const project = await loadProject(rawId, root)
  requireEpisodeRecord(project, epIndex)
  const current = Array.isArray(project.episodes) ? project.episodes : []
  const episodes = current.filter(item => !isRecord(item) || episodeIndexField(item) !== epIndex)
  return saveProject({ ...project, episodes }, root)
}

/** 同目录写入串行队列：同一个项目的并发保存按顺序落盘，不互相覆盖。 */
const writeQueues = new Map<string, Promise<void>>()

/** 当前异步调用链已经持有的写锁：嵌套调用（如 createProject → saveProject）直接复用，避免自我等待。 */
const heldLocks = new AsyncLocalStorage<Set<string>>()

function serializeWrite<T> (key: string, work: () => Promise<T>): Promise<T> {
  const held = heldLocks.getStore()
  if (held?.has(key)) return work()
  const previous = writeQueues.get(key) ?? Promise.resolve()
  const run = previous.then(() => {
    const nextHeld = new Set(heldLocks.getStore() ?? [])
    nextHeld.add(key)
    return heldLocks.run(nextHeld, work)
  }, () => {
    const nextHeld = new Set(heldLocks.getStore() ?? [])
    nextHeld.add(key)
    return heldLocks.run(nextHeld, work)
  })
  const tail = run.then(() => undefined, () => undefined)
  writeQueues.set(key, tail)
  void tail.then(() => {
    if (writeQueues.get(key) === tail) writeQueues.delete(key)
  })
  return run
}

/**
 * 原子写入项目文件并递增 revision。
 * 同目录写入串行执行；基于旧 revision 的保存会被拒绝，避免覆盖其他操作已写入的修改。
 */
export async function saveProject (project: CreationProject, root: string = creationProjectsDir()): Promise<CreationProject> {
  const dir = projectDir(project.id, root)
  return serializeWrite(dir, async () => {
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'project.json')
    let onDisk: number | undefined
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (isRecord(parsed) && typeof parsed.revision === 'number' && Number.isFinite(parsed.revision)) onDisk = parsed.revision
    } catch { /* 新项目或文件不可读：按首次写入处理。 */ }
    if (project.revision !== undefined && onDisk !== undefined && project.revision !== onDisk) {
      throw new Error(
        `项目 ${project.id} 已被其他操作更新（磁盘 revision ${String(onDisk)}，本次基于 ${String(project.revision)}）；`
        + '请重新加载项目后再保存，避免覆盖他人修改',
      )
    }
    const next: CreationProject = {
      ...project,
      version: 2,
      schemaVersion: PROJECT_SCHEMA_VERSION,
      revision: (onDisk ?? project.revision ?? 0) + 1,
      updatedAt: new Date().toISOString(),
    }
    await writeJsonFile(file, next)
    return next
  })
}

/** 读取项目；文件缺失时抛出可行动错误。 */
export async function loadProject (rawId: unknown, root: string = creationProjectsDir()): Promise<CreationProject> {
  const id = sanitizeProjectId(rawId)
  const file = projectFile(id, root)
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    // 不把本机绝对路径带进错误信息（面板会直接展示）。
    const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : ''
    throw new Error(code ? `项目 ${id} 不存在或无法读取（${code}）` : `项目 ${id} 不存在或无法读取`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`项目 ${id} 的 project.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(parsed)) throw new Error(`项目 ${id} 的 project.json 顶层必须是 JSON 对象`)
  return normalizeProject(parsed, id)
}

/** 列出全部项目，按更新时间倒序；损坏的项目单独跳过并汇总到 warnings。 */
export async function listProjects (root: string = creationProjectsDir()): Promise<{ projects: CreationProject[]; warnings: string[] }> {
  let rows
  try {
    rows = await readdir(root, { withFileTypes: true })
  } catch {
    return { projects: [], warnings: [] }
  }
  const projects: CreationProject[] = []
  const warnings: string[] = []
  for (const row of rows) {
    if (!row.isDirectory()) continue
    try {
      projects.push(await loadProject(row.name, root))
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : String(error))
    }
  }
  projects.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  return { projects, warnings }
}

export async function removeProject (rawId: unknown, root: string = creationProjectsDir()): Promise<{ removed: true; id: string }> {
  const id = sanitizeProjectId(rawId)
  const dir = projectDir(id, root)
  if (!(await exists(join(dir, 'project.json')))) throw new Error(`项目 ${id} 不存在`)
  await rm(dir, { recursive: true, force: true })
  return { removed: true, id }
}

/** 读取项目正文源码。 */
export async function readSource (rawId: unknown, root: string = creationProjectsDir()): Promise<string> {
  const project = await loadProject(rawId, root)
  const file = join(projectDir(project.id, root), project.sourceFile)
  try {
    return await readFile(file, 'utf8')
  } catch {
    return ''
  }
}

/**
 * 保存项目正文源码并刷新章节。正文没有变化时直接返回当前项目，不重置章节 / 分集 / 阶段；
 * 正文变化时才重新分章并清空已生成的分集与实体。
 */
export async function saveSource (rawId: unknown, source: string, root: string = creationProjectsDir()): Promise<CreationProject> {
  const clean = source.replace(/\r\n/g, '\n').trim()
  const id = sanitizeProjectId(rawId)
  const dir = projectDir(id, root)
  // 读取项目与旧正文、比对、写正文与保存项目都在同一串行区内：并发保存时后一个请求基于最新项目，
  // 正文与 sourceChars / chapters 始终一致，也不会因旧 revision 误报冲突。
  return serializeWrite(dir, async () => {
    const project = await loadProject(id, root)
    const current = await readSource(project.id, root)
    if (clean === current.replace(/\r\n/g, '\n').trim()) return project
    await mkdir(dir, { recursive: true })
    await writeSourceFile(join(dir, project.sourceFile), clean)
    const next: CreationProject = {
      ...project,
      sourceChars: clean.length,
      chapters: parseChapters(clean),
      stages: { ...project.stages, ingest: 'pending', episodes: 'pending', prompts: 'pending' },
      bible: null,
      episodes: [],
    }
    return saveProject(next, root)
  })
}

async function writeSourceFile (file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFileAtomic(file, content ? `${content}\n` : '', { mode: 0o600, dirMode: 0o700 })
}

/**
 * 新建项目：id 缺省时按标题生成，重复时抛错。
 * @param input - 标题、正文与风格默认值。
 * @returns 新项目文档。
 */
export async function createProject (
  input: CreateProjectInput,
  defaults: { aspectRatio: string; targetEpisodes: number; targetBeats: number },
  root: string = creationProjectsDir(),
): Promise<CreationProject> {
  const source = (input.source ?? '').replace(/\r\n/g, '\n').trim()
  const title = textOf(input.title, 200) || '未命名项目'
  const id = sanitizeProjectId(input.id ?? title)
  const dir = projectDir(id, root)
  // 存在性检查与首次写入必须在同一串行区内：否则并发创建同一 id 时两个请求都会通过检查并互相覆盖。
  return serializeWrite(dir, async () => {
    if (await exists(join(dir, 'project.json'))) throw new Error(`项目 ${id} 已存在`)
    await mkdir(dir, { recursive: true })
    if (source) await writeSourceFile(join(dir, SOURCE_FILE), source)
    const now = new Date().toISOString()
    const style = styleOf({
      aspectRatio: input.aspectRatio ?? defaults.aspectRatio,
      targetEpisodes: input.targetEpisodes ?? defaults.targetEpisodes,
      targetBeats: input.targetBeats ?? defaults.targetBeats,
    }, { aspectRatio: defaults.aspectRatio, targetEpisodes: defaults.targetEpisodes, targetBeats: defaults.targetBeats, genre: '', tone: '' })
    const project: CreationProject = {
      version: 2,
      schemaVersion: PROJECT_SCHEMA_VERSION,
      id,
      title,
      createdAt: now,
      updatedAt: now,
      sourceFile: SOURCE_FILE,
      sourceChars: source.length,
      style,
      stages: defaultProjectStages(),
      bible: null,
      chapters: source ? parseChapters(source) : [],
      characters: [],
      scenes: [],
      props: [],
      episodes: [],
      canvasLayoutVersion: 3,
    }
    return saveProject(project, root)
  })
}

/** 只更新项目标题。 */
export async function renameProject (rawId: unknown, titleInput: unknown, root: string = creationProjectsDir()): Promise<CreationProject> {
  const project = await loadProject(rawId, root)
  const title = textOf(titleInput, 200)
  if (!title) throw new Error('项目标题不能为空')
  return saveProject({ ...project, title }, root)
}

/** 更新项目风格（画幅 / 集数 / 分镜数 / 类型 / 基调）；缺省字段保持原值。 */
export async function saveStyle (
  rawId: unknown, input: Record<string, unknown>, root: string = creationProjectsDir(),
): Promise<CreationProject> {
  const project = await loadProject(rawId, root)
  const raw = isRecord(input) ? input : {}
  const style = styleOf({
    aspectRatio: textOf(raw.aspectRatio) || project.style.aspectRatio,
    targetEpisodes: raw.targetEpisodes === undefined || raw.targetEpisodes === '' ? project.style.targetEpisodes : raw.targetEpisodes,
    targetBeats: raw.targetBeats === undefined || raw.targetBeats === '' ? project.style.targetBeats : raw.targetBeats,
    genre: raw.genre === undefined ? project.style.genre : textOf(raw.genre, 40),
    tone: raw.tone === undefined ? project.style.tone : textOf(raw.tone, 40),
  }, project.style)
  return saveProject({ ...project, style }, root)
}

function sanitizeEdges (value: unknown): CanvasEdge[] | null {
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  const result: CanvasEdge[] = []
  for (const entry of value) {
    let from: unknown
    let to: unknown
    if (Array.isArray(entry)) {
      from = entry[0]
      to = entry[1]
    } else if (isRecord(entry)) {
      from = entry.from
      to = entry.to
    } else {
      continue
    }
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

function positionsFrom (value: unknown): CanvasLayout {
  const result: CanvasLayout = {}
  if (!isRecord(value)) return result
  for (const [key, raw] of Object.entries(value)) {
    if (!key) continue
    const point = isRecord(raw) ? raw : {}
    const x = Number(point.x)
    const y = Number(point.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    result[key.slice(0, 80)] = { x: Math.max(-20000, Math.min(20000, x)), y: Math.max(-20000, Math.min(20000, y)) }
  }
  return result
}

/** 读取画布文档（坐标 + 连线）；文件缺失视为空画布。 */
export async function loadCanvas (rawId: unknown, root: string = creationProjectsDir()): Promise<CanvasDocument> {
  const id = sanitizeProjectId(rawId)
  const file = canvasFile(id, root)
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return { positions: {}, edges: null }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`项目 ${id} 的 canvas.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(parsed)) throw new Error(`项目 ${id} 的 canvas.json 顶层必须是 JSON 对象`)
  if (parsed.schemaVersion === undefined) return { positions: positionsFrom(parsed), edges: null }
  checkDocumentVersion(parsed.schemaVersion, CANVAS_SCHEMA_VERSION, `项目 ${id} 的 canvas.json`)
  if (!isRecord(parsed.positions)) throw new Error(`项目 ${id} 的 canvas.json 缺少 positions 对象`)
  return { positions: positionsFrom(parsed.positions), edges: sanitizeEdges(parsed.edges) }
}

/** 校验 canvas / node-configs 等文档的 schemaVersion：非法或高于当前版本时给出可行动错误。 */
function checkDocumentVersion (raw: unknown, current: number, label: string): void {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1) {
    throw new Error(`${label} 的 schemaVersion 非法（${JSON.stringify(raw)}），当前最高支持 ${String(current)}`)
  }
  if (raw > current) {
    throw new Error(`${label} 的 schemaVersion 为 ${String(raw)}，高于当前插件支持的 ${String(current)}，请升级插件后再打开`)
  }
}

/** 保存画布文档。 */
export async function saveCanvas (
  rawId: unknown,
  positions: unknown,
  edges: unknown,
  layoutVersion?: unknown,
  root: string = creationProjectsDir(),
): Promise<{ projectId: string; positions: CanvasLayout; edges: CanvasEdge[] | null }> {
  const id = sanitizeProjectId(rawId)
  const dir = projectDir(id, root)
  // 同一项目的画布写入串行执行：并发保存时后写覆盖前写，不会出现 P1 的 canvas 配 P2 的 layoutVersion。
  return serializeWrite(dir, async () => {
    const project = await loadProject(id, root)
    const doc: CanvasDocument = {
      positions: positionsFrom(positions),
      edges: edges === undefined ? (await loadCanvas(project.id, root)).edges : sanitizeEdges(edges),
    }
    await mkdir(dir, { recursive: true })
    await writeJsonFile(canvasFile(project.id, root), { schemaVersion: CANVAS_SCHEMA_VERSION, ...doc })
    const version = Number(layoutVersion)
    if (Number.isFinite(version) && version >= 2 && project.canvasLayoutVersion !== version) {
      // 重新读最新项目再写 layout 版本，避免与其它操作并发时 revision 冲突；
      // 画布已成功落盘，layout 版本更新失败不应让整个保存报错（版本号只是布局迁移标记）。
      try {
        const latest = await loadProject(project.id, root)
        if (latest.canvasLayoutVersion !== version) {
          await saveProject({ ...latest, canvasLayoutVersion: version }, root)
        }
      } catch { /* 项目已被删除或并发更新时保留已写好的画布。 */ }
    }
    return { projectId: project.id, positions: doc.positions, edges: doc.edges }
  })
}

/** 只接受标量的节点配置；结构上限与旧插件一致。 */
export function sanitizeConfigs (value: unknown): NodeConfigs {
  const result: NodeConfigs = {}
  if (!isRecord(value)) return result
  for (const [nodeId, kinds] of Object.entries(value)) {
    if (Object.keys(result).length >= 200) break
    if (!isRecord(kinds)) continue
    const bag: Record<string, Record<string, string | number | boolean>> = {}
    for (const [kind, fields] of Object.entries(kinds)) {
      if (Object.keys(bag).length >= 8) break
      if (!isRecord(fields)) continue
      const inner: Record<string, string | number | boolean> = {}
      for (const [key, raw] of Object.entries(fields)) {
        if (Object.keys(inner).length >= 60) break
        if (typeof raw === 'boolean') inner[key.slice(0, 80)] = raw
        else if (typeof raw === 'number' && Number.isFinite(raw)) inner[key.slice(0, 80)] = raw
        else if (typeof raw === 'string') inner[key.slice(0, 80)] = raw.slice(0, 4000)
      }
      if (Object.keys(inner).length) bag[kind.slice(0, 40)] = inner
    }
    if (Object.keys(bag).length) result[nodeId.slice(0, 80)] = bag
  }
  return result
}

/** 旧创作插件的节点配置文件名（只读来源，不写也不删）。 */
export const LEGACY_NODE_CONFIGS_FILE = 'configs.json'

/** 读取节点配置；新文件缺失时只读回退旧 `configs.json`；两者都缺失视为空配置。 */
export async function loadConfigs (rawId: unknown, root: string = creationProjectsDir()): Promise<NodeConfigs> {
  const id = sanitizeProjectId(rawId)
  const dir = projectDir(id, root)
  let raw: string
  let label = 'node-configs.json'
  try {
    raw = await readFile(configsFile(id, root), 'utf8')
  } catch {
    try {
      raw = await readFile(join(dir, LEGACY_NODE_CONFIGS_FILE), 'utf8')
      label = LEGACY_NODE_CONFIGS_FILE
    } catch {
      return {}
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`项目 ${id} 的 ${label} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(parsed)) throw new Error(`项目 ${id} 的 ${label} 顶层必须是 JSON 对象`)
  if (parsed.schemaVersion === undefined) return sanitizeConfigs(parsed)
  checkDocumentVersion(parsed.schemaVersion, CONFIGS_SCHEMA_VERSION, `项目 ${id} 的 ${label}`)
  if (!isRecord(parsed.nodes)) throw new Error(`项目 ${id} 的 ${label} 缺少 nodes 对象`)
  return sanitizeConfigs(parsed.nodes)
}

/** 保存节点配置。 */
export async function saveConfigs (rawId: unknown, configs: unknown, root: string = creationProjectsDir()): Promise<NodeConfigs> {
  const project = await loadProject(rawId, root)
  const clean = sanitizeConfigs(configs)
  await mkdir(projectDir(project.id, root), { recursive: true })
  await writeJsonFile(configsFile(project.id, root), { schemaVersion: CONFIGS_SCHEMA_VERSION, nodes: clean })
  return clean
}

/** 分集导出文件名：`ep001.md` 起，三位补零。 */
export function episodeExportName (index: number): string {
  return `ep${String(index).padStart(3, '0')}.md`
}

/** 有内容的分集才导出：标题、大纲、钩子、故事稿、剧本或分镜任一非空。 */
function hasEpisodeContent (episode: CreationEpisode): boolean {
  return Boolean(
    (episode.summary ?? '').trim()
    || (episode.hook ?? '').trim()
    || (episode.story ?? '').trim()
    || (episode.script ?? '').trim()
    || (episode.keyEvents ?? []).length
    || (episode.beats ?? []).length,
  )
}

/** 单个 beat 的 Markdown 片段。 */
function beatMarkdown (beat: CreationBeat): string {
  const lines = [`### Beat ${beat.index}${beat.title ? ` · ${beat.title}` : ''}${beat.durationSec === undefined ? '' : `（${beat.durationSec}s）`}`]
  if (beat.scene) lines.push(`- 场景：${beat.scene}`)
  if (beat.characters?.length) lines.push(`- 人物：${beat.characters.join('、')}`)
  if (beat.action) lines.push(`- 画面：${beat.action}`)
  for (const line of beat.dialogue ?? []) lines.push(`- ${line.speaker ? `${line.speaker}：` : ''}${line.text}`)
  if (beat.narration) lines.push(`- 旁白：${beat.narration}`)
  if (beat.imagePrompt) lines.push(`- 首帧提示词：${beat.imagePrompt}`)
  if (beat.videoPrompt) lines.push(`- 视频提示词：${beat.videoPrompt}`)
  return lines.join('\n')
}

/** 一集的 Markdown 导出：标题、大纲、钩子、故事稿、剧本与分镜列表。 */
export function episodeMarkdown (episode: CreationEpisode): string {
  const lines: string[] = [`# 第 ${episode.index} 集 · ${episode.title}`, '']
  if (episode.summary) lines.push(episode.summary, '')
  if (episode.keyEvents?.length) {
    lines.push('## 关键事件', '', ...episode.keyEvents.map(item => `- ${item}`), '')
  }
  if (episode.hook) lines.push(`> 结尾钩子：${episode.hook}`, '')
  if (episode.story) lines.push('## 故事', '', episode.story, '')
  if (episode.script) lines.push('## 剧本', '', episode.script, '')
  if (episode.beats?.length) {
    lines.push('## 分镜', '')
    for (const beat of episode.beats) lines.push(beatMarkdown(beat), '')
  }
  return lines.join('\n')
}

/** 导出项目到一个 `export/` 子目录：README 概览 + 有内容的分集 `epNNN.md` + project.json 快照。 */
export async function exportProject (rawId: unknown, root: string = creationProjectsDir()): Promise<{ dir: string; files: string[] }> {
  const project = await loadProject(rawId, root)
  const dir = join(projectDir(project.id, root), 'export')
  await mkdir(dir, { recursive: true })
  const overview = [
    `# ${project.title}`,
    '',
    `- 项目 id：${project.id}`,
    `- 原文：${project.sourceChars} 字`,
    `- 画幅：${project.style.aspectRatio}`,
    `- 目标集数：${project.style.targetEpisodes}`,
    `- 目标分镜：${project.style.targetBeats}`,
    '',
  ].join('\n')
  await writeSourceFile(join(dir, 'README.md'), overview)
  const episodeFiles: string[] = []
  for (const episode of episodesOf(project)) {
    if (!hasEpisodeContent(episode)) continue
    const name = episodeExportName(episode.index)
    await writeSourceFile(join(dir, name), episodeMarkdown(episode))
    episodeFiles.push(name)
  }
  await writeJsonFile(join(dir, 'project.json'), project)
  // 标记导出完成；冲突或写入失败不影响已导出的文件。
  await saveProject({ ...project, stages: { ...project.stages, export: 'done' } }, root).catch(() => undefined)
  return { dir, files: ['README.md', ...episodeFiles, 'project.json'] }
}
