import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { LlmRunner } from '../llm.js'
import {
  biblePrompt,
  buildImagePrompt,
  buildVideoPrompt,
  charactersPrompt,
  chunkSummaryPrompt,
  episodesPrompt,
  optimizeStoryPrompt,
  propsPrompt,
  scenesPrompt,
  scriptPrompt,
  storyPrompt,
} from '../prompts.js'
import {
  defaultEpisodeStages,
  type Beat,
  type CharacterCard,
  type DramaSettings,
  type EpisodeState,
  type IngestBible,
  type ProjectState,
  type PropCard,
  type SceneCard,
} from '../types.js'
import { episodeDir, episodeMarkdown, readSource, writeJson, writeText } from '../store.js'

export interface PipelineContext {
  readonly workspaceDir: string
  readonly project: ProjectState
  readonly llm: LlmRunner
  readonly settings: DramaSettings
  readonly ctx: Context
  readonly signal: AbortSignal
  save(): Promise<void>
  progress(done: number, total: number, label: string): void
  log(line: string): void
}

const CHUNK_SIZE = 8000
const MAX_CHUNKS = 60
const MAX_DIGEST = 24000

export async function ingestSource(pipe: PipelineContext): Promise<Record<string, unknown>> {
  const { project } = pipe
  project.stages.ingest = 'running'
  await pipe.save()
  try {
    const source = await readSource(pipe.workspaceDir, project)
    if (!source.trim()) throw new Error('项目还没有小说正文：先在画布或项目页「从小说导入」，再解析小说')
    const chunks = chunkText(source, CHUNK_SIZE)
    const used = chunks.slice(0, MAX_CHUNKS)
    const summaries: string[] = []
    pipe.progress(0, used.length + 1, '解析小说片段')
    for (const [index, chunk] of used.entries()) {
      pipe.signal.throwIfAborted()
      const prompt = chunkSummaryPrompt(chunk, index, used.length)
      const summary = await pipe.llm.json<Record<string, unknown>>({ ...prompt, signal: pipe.signal, maxTokens: 6000 })
      summaries.push(JSON.stringify(summary))
      pipe.progress(index + 1, used.length + 1, `解析片段 ${index + 1}/${used.length}`)
    }
    pipe.signal.throwIfAborted()
    const bible = normalizeBible(
      await pipe.llm.json<Record<string, unknown>>({
        ...biblePrompt(summaries, project.title),
        signal: pipe.signal,
        maxTokens: 12000,
      }),
      project.title,
    )
    project.bible = bible
    project.style.genre = bible.genre || project.style.genre
    project.characters = mergeCharacters(deriveCharacters(bible), project.characters)
    if (!project.title || project.title === project.id) project.title = bible.title || project.title
    if (bible.chapters.length > 0 && project.chapters.length > 0) {
      project.chapters = project.chapters.map((chapter, index) => ({
        ...chapter,
        title: bible.chapters[index]?.title || chapter.title,
      }))
    }
    project.stages.ingest = 'done'
    await pipe.save()
    pipe.progress(1, 1, '小说解析完成')
    return {
      title: bible.title,
      characters: bible.characters.length,
      chapters: project.chapters.length,
      chunks: used.length,
      truncated: chunks.length > used.length,
    }
  } catch (error) {
    project.stages.ingest = 'failed'
    await pipe.save().catch(() => undefined)
    throw error
  }
}

export async function planEpisodes(pipe: PipelineContext, count: number): Promise<EpisodeState[]> {
  const { project } = pipe
  const bible = requireBible(project)
  project.stages.episodes = 'running'
  await pipe.save()
  try {
    pipe.progress(0, 1, '规划分集')
    const payload = await pipe.llm.json<{ episodes?: unknown[] }>({
      ...episodesPrompt(bible, count),
      signal: pipe.signal,
      maxTokens: 12000,
    })
    const rows = Array.isArray(payload.episodes) ? payload.episodes : []
    if (rows.length === 0) throw new Error('分集规划没有返回任何剧集，请重试或换用能力更强的文本模型')
    const now = new Date().toISOString()
    project.episodes = rows.map((raw, index) => normalizeEpisode(raw, index + 1, now))
    project.stages.episodes = 'done'
    project.stages.prompts = 'pending'
    await pipe.save()
    pipe.progress(1, 1, '分集完成')
    return project.episodes
  } catch (error) {
    project.stages.episodes = 'failed'
    await pipe.save().catch(() => undefined)
    throw error
  }
}

export async function generateStory(pipe: PipelineContext, episodeIndex: number): Promise<EpisodeState> {
  const { project } = pipe
  const episode = requireEpisode(project, episodeIndex)
  const previous = project.episodes.find(item => item.index === episodeIndex - 1)
  episode.stages = { ...defaultEpisodeStages(), ...episode.stages }
  episode.stages.story = 'running'
  await pipe.save()
  try {
    pipe.progress(0, 1, `第 ${episodeIndex} 集故事`)
    const payload = await pipe.llm.json<Record<string, unknown>>({
      ...storyPrompt(project, episode, previous?.hook || ''),
      signal: pipe.signal,
      maxTokens: 12000,
    })
    const story = normalizeName(payload.story)
    if (!story) throw new Error('故事生成没有返回正文')
    episode.story = story
    if (typeof payload.hook === 'string' && payload.hook.trim()) episode.hook = normalizeName(payload.hook)
    const dir = episodeDir(pipe.workspaceDir, project.id, episode.index)
    episode.storyFile = `ep${String(episode.index).padStart(3, '0')}/story.md`
    await writeText(join(dir, 'story.md'), `# 第 ${episode.index} 集 · ${episode.title}\n\n${story}\n`)
    resetDownstream(episode, 'story')
    episode.stages.story = 'done'
    episode.updatedAt = new Date().toISOString()
    project.stages.prompts = 'pending'
    await pipe.save()
    pipe.progress(1, 1, `第 ${episodeIndex} 集故事完成`)
    return episode
  } catch (error) {
    episode.stages.story = 'failed'
    await pipe.save().catch(() => undefined)
    throw error
  }
}

export async function saveStory(pipe: PipelineContext, episodeIndex: number, story: string): Promise<EpisodeState> {
  const { project } = pipe
  const episode = requireEpisode(project, episodeIndex)
  const clean = (story || '').replace(/\r\n/g, '\n').trim()
  if (!clean) throw new Error('故事正文为空')
  episode.story = clean
  const dir = episodeDir(pipe.workspaceDir, project.id, episode.index)
  episode.storyFile = `ep${String(episode.index).padStart(3, '0')}/story.md`
  await writeText(join(dir, 'story.md'), `# 第 ${episode.index} 集 · ${episode.title}\n\n${clean}\n`)
  resetDownstream(episode, 'story')
  episode.stages.story = 'done'
  episode.updatedAt = new Date().toISOString()
  project.stages.prompts = 'pending'
  await pipe.save()
  return episode
}

export async function optimizeStory(pipe: PipelineContext, episodeIndex: number, notes: string): Promise<EpisodeState> {
  const { project } = pipe
  const episode = requireEpisode(project, episodeIndex)
  if (!episode.story.trim()) throw new Error(`第 ${episodeIndex} 集还没有故事稿，先生成或保存故事`)
  pipe.progress(0, 1, `优化第 ${episodeIndex} 集故事`)
  const payload = await pipe.llm.json<Record<string, unknown>>({
    ...optimizeStoryPrompt(project, episode.title, episode.story, notes),
    signal: pipe.signal,
    maxTokens: 12000,
  })
  const story = normalizeName(payload.story)
  if (!story) throw new Error('故事优化没有返回正文')
  return saveStory(pipe, episodeIndex, story)
}

export async function generateScript(pipe: PipelineContext, episodeIndex: number, targetBeats: number): Promise<EpisodeState> {
  const { project } = pipe
  const bible = requireBible(project)
  const episode = requireEpisode(project, episodeIndex)
  const story = episode.story.trim() || episode.summary
  if (!story) throw new Error(`第 ${episodeIndex} 集没有故事或大纲，无法生成分镜`)
  episode.stages.script = 'running'
  await pipe.save()
  try {
    if (project.characters.length === 0) project.characters = deriveCharacters(bible)
    pipe.progress(0, 1, `第 ${episodeIndex} 集分镜`)
    const payload = await pipe.llm.json<{ beats?: unknown[] }>({
      ...scriptPrompt(project, { ...episode, story }, project.characters, project.scenes, targetBeats),
      signal: pipe.signal,
      maxTokens: 16000,
    })
    const rows = Array.isArray(payload.beats) ? payload.beats : []
    if (rows.length === 0) throw new Error('分镜没有返回任何镜头，请重试或换用能力更强的文本模型')
    episode.beats = rows.map((raw, index) => normalizeBeat(raw, index + 1))
    const dir = episodeDir(pipe.workspaceDir, project.id, episode.index)
    episode.scriptFile = `ep${String(episode.index).padStart(3, '0')}/script.json`
    episode.scriptMdFile = `ep${String(episode.index).padStart(3, '0')}/script.md`
    await writeJson(join(dir, 'script.json'), { episode: episode.index, title: episode.title, summary: episode.summary, beats: episode.beats })
    await writeText(join(dir, 'script.md'), episodeMarkdown(project, episode))
    episode.stages.media = 'pending'
    episode.stages.compose = 'pending'
    episode.stages.script = 'done'
    episode.updatedAt = new Date().toISOString()
    project.stages.prompts = 'pending'
    await pipe.save()
    pipe.progress(1, 1, `第 ${episodeIndex} 集分镜完成`)
    return episode
  } catch (error) {
    episode.stages.script = 'failed'
    await pipe.save().catch(() => undefined)
    throw error
  }
}

export async function planCharacters(pipe: PipelineContext): Promise<CharacterCard[]> {
  const { project } = pipe
  const bible = requireBible(project)
  if (project.characters.length === 0) project.characters = deriveCharacters(bible)
  pipe.progress(0, 1, '人物卡规划')
  const digest = scriptDigest(project)
  if (!digest.trim()) {
    await pipe.save()
    return project.characters
  }
  const payload = await pipe.llm.json<{ characters?: unknown[] }>({
    ...charactersPrompt(project, digest),
    signal: pipe.signal,
    maxTokens: 10000,
  })
  const rows = Array.isArray(payload.characters) ? payload.characters : []
  const next = rows.map(normalizeCharacter).filter(item => item.name)
  if (next.length > 0) project.characters = mergeCharacters(next, project.characters)
  project.stages.plan = 'done'
  await pipe.save()
  pipe.progress(1, 1, '人物卡完成')
  return project.characters
}

export async function planScenes(pipe: PipelineContext): Promise<SceneCard[]> {
  const { project } = pipe
  const digest = scriptDigest(project)
  if (!digest.trim()) throw new Error('还没有分镜，无法规划场景')
  pipe.progress(0, 1, '场景规划')
  const payload = await pipe.llm.json<{ scenes?: unknown[] }>({
    ...scenesPrompt(project, digest),
    signal: pipe.signal,
    maxTokens: 10000,
  })
  const rows = Array.isArray(payload.scenes) ? payload.scenes : []
  const next = rows.map(normalizeScene).filter(item => item.name)
  if (next.length === 0) throw new Error('场景规划没有返回任何场景')
  const existing = new Map(project.scenes.map(item => [item.name, item]))
  project.scenes = next.map(item => ({ ...item, imagePrompt: item.imagePrompt || existing.get(item.name)?.imagePrompt || '' }))
  project.stages.plan = 'done'
  await pipe.save()
  pipe.progress(1, 1, '场景完成')
  return project.scenes
}

export async function planProps(pipe: PipelineContext): Promise<PropCard[]> {
  const { project } = pipe
  const digest = scriptDigest(project)
  if (!digest.trim()) throw new Error('还没有分镜，无法规划道具')
  pipe.progress(0, 1, '道具规划')
  const payload = await pipe.llm.json<{ props?: unknown[] }>({
    ...propsPrompt(project, digest),
    signal: pipe.signal,
    maxTokens: 6000,
  })
  const rows = Array.isArray(payload.props) ? payload.props : []
  project.props = rows
    .map((raw) => {
      const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
      return { name: normalizeName(item.name), description: normalizeName(item.description) }
    })
    .filter(item => item.name)
  project.stages.plan = 'done'
  await pipe.save()
  pipe.progress(1, 1, '道具完成')
  return project.props
}

export async function generatePrompts(pipe: PipelineContext): Promise<Record<string, unknown>> {
  const { project } = pipe
  const episodes = project.episodes.filter(episode => episode.beats.length > 0)
  if (episodes.length === 0) throw new Error('还没有分镜，无法生成分镜提示词')
  let total = 0
  for (const episode of episodes) {
    pipe.signal.throwIfAborted()
    for (const beat of episode.beats) {
      const scene = project.scenes.find(item => item.name === beat.scene)
      beat.imagePrompt = beat.imagePrompt || buildImagePrompt(project, beat, scene, project.characters)
      beat.videoPrompt = buildVideoPrompt(project, beat)
      total += 1
    }
    const dir = episodeDir(pipe.workspaceDir, project.id, episode.index)
    await writeJson(join(dir, 'script.json'), {
      episode: episode.index,
      title: episode.title,
      summary: episode.summary,
      beats: episode.beats,
    })
    await writeText(join(dir, 'script.md'), episodeMarkdown(project, episode))
    episode.updatedAt = new Date().toISOString()
  }
  project.stages.prompts = 'done'
  await pipe.save()
  pipe.progress(1, 1, `已补齐 ${total} 个镜头提示词`)
  return { episodes: episodes.length, beats: total }
}

export function chunkText(text: string, size: number): string[] {
  const clean = (text || '').replace(/\r\n/g, '\n').trim()
  if (!clean) throw new Error('小说正文为空')
  if (clean.length <= size) return [clean]
  const chunks: string[] = []
  let cursor = 0
  while (cursor < clean.length) {
    let end = Math.min(clean.length, cursor + size)
    if (end < clean.length) {
      const paragraph = clean.lastIndexOf('\n\n', end)
      const sentence = clean.lastIndexOf('。', end)
      const boundary = Math.max(paragraph, sentence)
      if (boundary > cursor + Math.floor(size * 0.5)) end = boundary + 1
    }
    chunks.push(clean.slice(cursor, end).trim())
    cursor = end
  }
  return chunks.filter(Boolean)
}

export function requireBible(project: ProjectState): IngestBible {
  if (!project.bible) throw new Error('项目还没完成小说解析，请先解析小说')
  return project.bible
}

export function requireEpisode(project: ProjectState, index: number): EpisodeState {
  const episode = project.episodes.find(item => item.index === index)
  if (!episode) {
    const available = project.episodes.map(item => item.index).join('、') || '（无）'
    throw new Error(`第 ${index} 集不存在。当前已规划：${available}`)
  }
  return episode
}

function normalizeBible(raw: Record<string, unknown>, fallbackTitle: string): IngestBible {
  const characters = Array.isArray(raw.characters)
    ? raw.characters.map((item) => {
      const entry = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      return {
        name: normalizeName(entry.name),
        role: normalizeName(entry.role),
        age: normalizeName(entry.age),
        appearance: normalizeName(entry.appearance),
        personality: normalizeName(entry.personality),
      }
    }).filter(item => item.name)
    : []
  if (characters.length === 0) throw new Error('小说解析没有识别人物；请确认正文完整，或换用能力更强的文本模型')
  const chapters = Array.isArray(raw.chapters)
    ? raw.chapters.map((item) => {
      const entry = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      return { title: normalizeName(entry.title), summary: normalizeName(entry.summary) }
    }).filter(item => item.title || item.summary)
    : []
  return {
    title: normalizeName(raw.title) || fallbackTitle,
    logline: normalizeName(raw.logline),
    genre: normalizeName(raw.genre),
    setting: normalizeName(raw.setting),
    characters,
    chapters,
  }
}

function normalizeEpisode(raw: unknown, index: number, now: string): EpisodeState {
  const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    index,
    title: normalizeName(item.title) || `第 ${index} 集`,
    summary: normalizeName(item.summary),
    hook: normalizeName(item.hook),
    keyEvents: Array.isArray(item.keyEvents) ? item.keyEvents.map(normalizeName).filter(Boolean) : [],
    story: '',
    beats: [],
    stages: defaultEpisodeStages(),
    createdAt: now,
    updatedAt: now,
  }
}

export function normalizeBeat(raw: unknown, index: number): Beat {
  const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const dialogue = Array.isArray(item.dialogue)
    ? item.dialogue.map((line) => {
      const entry = (line && typeof line === 'object' ? line : {}) as Record<string, unknown>
      return { speaker: normalizeName(entry.speaker), text: normalizeName(entry.text) }
    }).filter(line => line.text)
    : []
  const characters = Array.isArray(item.characters) ? item.characters.map(normalizeName).filter(Boolean) : []
  const action = normalizeName(item.action)
  const duration = Number(item.durationSec)
  return {
    index,
    title: normalizeName(item.title) || `Beat ${index}`,
    scene: normalizeName(item.scene) || '主场景',
    characters,
    action,
    dialogue,
    narration: normalizeName(item.narration),
    imagePrompt: normalizeName(item.imagePrompt),
    videoPrompt: normalizeName(item.videoPrompt) || action,
    durationSec: Number.isFinite(duration) ? Math.min(8, Math.max(3, Math.round(duration))) : 5,
  }
}

function normalizeCharacter(raw: unknown): CharacterCard {
  const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const name = normalizeName(item.name)
  const aliases = Array.isArray(item.aliases) ? item.aliases.map(normalizeName).filter(Boolean) : []
  return {
    name,
    aliases,
    role: normalizeName(item.role),
    age: normalizeName(item.age),
    appearance: normalizeName(item.appearance),
    personality: normalizeName(item.personality),
    facePrompt: normalizeName(item.facePrompt),
    portraitPrompt: '',
    voiceHint: normalizeName(item.voiceHint),
  }
}

function normalizeScene(raw: unknown): SceneCard {
  const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    name: normalizeName(item.name),
    description: normalizeName(item.description),
    imagePrompt: normalizeName(item.imagePrompt),
    reversePrompt: normalizeName(item.reversePrompt),
  }
}

function deriveCharacters(bible: IngestBible): CharacterCard[] {
  const seen = new Map<string, CharacterCard>()
  for (const item of bible.characters) {
    const name = normalizeName(item.name)
    if (!name) continue
    const existing = seen.get(name)
    if (existing) {
      existing.appearance = existing.appearance || item.appearance
      existing.personality = existing.personality || item.personality
      existing.role = existing.role || item.role
      continue
    }
    seen.set(name, {
      name,
      aliases: [],
      role: item.role,
      age: item.age,
      appearance: item.appearance,
      personality: item.personality,
      facePrompt: '',
      portraitPrompt: '',
      voiceHint: '',
    })
  }
  return [...seen.values()]
}

function mergeCharacters(next: CharacterCard[], previous: CharacterCard[]): CharacterCard[] {
  const old = new Map(previous.map(item => [item.name, item]))
  return next.map((item) => {
    const before = old.get(item.name)
    return {
      ...item,
      facePrompt: item.facePrompt || before?.facePrompt || '',
      portraitPrompt: item.portraitPrompt || before?.portraitPrompt || '',
      voiceHint: item.voiceHint || before?.voiceHint || '',
    }
  })
}

function scriptDigest(project: ProjectState): string {
  const rows: string[] = []
  for (const episode of project.episodes) {
    if (episode.story) rows.push(`第 ${episode.index} 集 ${episode.title}：${episode.summary}\n${episode.story}`)
    for (const beat of episode.beats) {
      const dialogue = beat.dialogue.map(line => `${line.speaker}：${line.text}`).join('；')
      rows.push(
        `第 ${episode.index} 集 Beat ${beat.index}｜场景：${beat.scene}｜人物：${beat.characters.join('、')}｜` +
        `画面：${beat.action}${dialogue ? `｜台词：${dialogue}` : ''}`,
      )
    }
  }
  const text = rows.join('\n')
  return text.length > MAX_DIGEST ? text.slice(0, MAX_DIGEST) : text
}

function resetDownstream(episode: EpisodeState, from: 'story' | 'script'): void {
  episode.beats = []
  delete episode.scriptFile
  delete episode.scriptMdFile
  episode.stages.script = 'pending'
  episode.stages.media = 'pending'
  episode.stages.compose = 'pending'
  if (from === 'story') episode.stages.story = 'done'
}

/** 入参是 JSON 字段，可能是任意值；只把字符串与数字当作文本，其余一律视为空，避免 `[object Object]`。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function normalizeName(value: unknown): string {
  return asText(value || '').replace(/\s+/g, ' ').trim()
}
