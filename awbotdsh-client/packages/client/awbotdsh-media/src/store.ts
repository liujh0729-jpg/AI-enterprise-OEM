import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { TOOLS_WORKSPACE_ID } from './toolbox/spec.js'
import {
  defaultEpisodeStages,
  defaultProjectStages,
  type Beat,
  type CanvasLayout,
  type ChapterMeta,
  type EpisodeState,
  type ProjectState,
} from './types.js'

const SOURCE_FILE = 'source.txt'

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

/** project.json 来自磁盘：版本与分集数组必须可读，否则按损坏处理。 */
function assertCompatibleProject(value: unknown): asserts value is ProjectState {
  const stored = value as Partial<Record<keyof ProjectState, unknown>>
  if (stored.version !== 2 || !Array.isArray(stored.episodes)) throw new Error('project.json 结构不兼容')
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

export async function loadProject(workspaceDir: string, rawId: string): Promise<ProjectState> {
  const id = sanitizeProjectId(rawId)
  const file = join(projectDir(workspaceDir, id), 'project.json')
  try {
    const project = await readJson<unknown>(file)
    assertCompatibleProject(project)
    project.stages = { ...defaultProjectStages(), ...project.stages }
    project.chapters = Array.isArray(project.chapters) ? project.chapters : []
    project.characters = Array.isArray(project.characters) ? project.characters : []
    project.scenes = Array.isArray(project.scenes) ? project.scenes : []
    project.props = Array.isArray(project.props) ? project.props : []
    project.prompts = project.prompts && typeof project.prompts === 'object' && !Array.isArray(project.prompts)
      ? project.prompts
      : {}
    for (const episode of project.episodes) episode.stages = { ...defaultEpisodeStages(), ...episode.stages }
    return project
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`项目 ${id} 不存在或已损坏：${detail}`)
  }
}

export async function saveProject(workspaceDir: string, project: ProjectState): Promise<void> {
  project.updatedAt = new Date().toISOString()
  await writeJson(join(projectDir(workspaceDir, project.id), 'project.json'), project)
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

export async function loadCanvas(workspaceDir: string, id: string): Promise<CanvasLayout> {
  try {
    const raw: unknown = JSON.parse(await readFile(canvasFile(workspaceDir, id), 'utf8'))
    const result: CanvasLayout = {}
    for (const [key, value] of objectEntries(raw)) {
      const point = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
      const x = Number(point.x)
      const y = Number(point.y)
      if (!key || !Number.isFinite(x) || !Number.isFinite(y)) continue
      result[key.slice(0, 80)] = { x: Math.max(-20000, Math.min(20000, x)), y: Math.max(-20000, Math.min(20000, y)) }
    }
    return result
  } catch {
    return {}
  }
}

/** 节点参数配置：与坐标分开存，canvas.json 的结构只认 {x,y}，混写会让旧数据读成非法值。 */
export type NodeConfigs = Record<string, Record<string, Record<string, string | number | boolean>>>

const CONFIG_NODES = 200
const CONFIG_KINDS = 8
const CONFIG_KEYS = 60
const CONFIG_TEXT = 4000

function configsFile(workspaceDir: string, id: string): string {
  return join(projectDir(workspaceDir, id), 'configs.json')
}

/** 只收标量与有限长度：配置层写什么不由前端说了算，越界值直接丢。 */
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

export async function loadConfigs(workspaceDir: string, id: string): Promise<NodeConfigs> {
  const raw = await readFile(configsFile(workspaceDir, sanitizeProjectId(id)), 'utf8').catch(() => '')
  if (!raw) return {}
  try {
    return sanitizeConfigs(JSON.parse(raw))
  } catch {
    return {}
  }
}

export async function saveConfigs(workspaceDir: string, id: string, value: unknown): Promise<NodeConfigs> {
  const result = sanitizeConfigs(value)
  await writeJson(configsFile(workspaceDir, sanitizeProjectId(id)), result)
  return result
}

export async function saveCanvas(workspaceDir: string, id: string, layout: unknown): Promise<CanvasLayout> {
  const result: CanvasLayout = {}
  for (const [key, value] of Object.entries(layout && typeof layout === 'object' ? layout as Record<string, unknown> : {})) {
    const point = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const x = Number(point.x)
    const y = Number(point.y)
    if (!key || !Number.isFinite(x) || !Number.isFinite(y)) continue
    result[key.slice(0, 80)] = { x: Math.round(x), y: Math.round(y) }
  }
  await writeJson(canvasFile(workspaceDir, sanitizeProjectId(id)), result)
  return result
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
