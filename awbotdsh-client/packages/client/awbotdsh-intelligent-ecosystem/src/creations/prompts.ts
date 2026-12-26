/**
 * 创作提示词：内置提示词预设（项目可逐项覆盖）与故事 / 分镜 / 首帧 / 视频提示词构建。
 * 纯本地确定性文本；生成正文走宿主模型网关（由调用方提供 llm）。
 * 业务来源与旧创作插件 `src/prompts.ts` 一致，字段名对齐 `CreationProject`。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/prompts
 */
import { text } from '../shared/narrow.ts'
import type { CreationProject } from './projects.ts'

export type PromptPresetGroup = 'text' | 'image' | 'video'

export interface PromptPresetDefinition {
  key: string
  group: PromptPresetGroup
  default: string
}

export interface PromptPresetItem extends PromptPresetDefinition {
  value: string
  isOverridden: boolean
}

export interface PromptPresetPayload {
  projectId: string
  items: PromptPresetItem[]
}

export interface PromptPair {
  system: string
  user: string
}

export const MAX_PRESET_CHARS = 4000
export const JSON_RULE = '只输出一个合法 JSON 对象，不要 Markdown 代码块，不要解释。'

/** 内置提示词片段：项目里只保存与默认值不同的覆盖项。 */
export const PROMPT_PRESETS: readonly PromptPresetDefinition[] = [
  {
    key: 'story.style',
    group: 'text',
    default: '竖屏影视节奏：开场三秒抓人，对白短促口语化，结尾落在钩子上。',
  },
  {
    key: 'script.style',
    group: 'text',
    default: '分镜只写镜头能拍出来的动作与对白，画面承接上一镜头，避免抽象描述。',
  },
  {
    key: 'firstFrame.style',
    group: 'image',
    default: '电影感首帧，电影级光线，构图干净，无文字、无字幕、无水印。',
  },
  {
    key: 'portrait.style',
    group: 'image',
    default: '正面半身，干净纯色背景，柔和电影打光，写实风格，五官清晰，服装质感真实，无文字、无水印、无夸张道具。',
  },
  {
    key: 'scene.style',
    group: 'image',
    default: '无人物特写，空间结构清晰，光线氛围统一，写实电影风格，无文字、无水印。',
  },
  {
    key: 'video.style',
    group: 'video',
    default: '单镜头连续运动，人物外观一致，光线自然，无字幕、无水印。',
  },
]

const PRESET_MAP = new Map(PROMPT_PRESETS.map(item => [item.key, item]))

function definitionOf (key: unknown): PromptPresetDefinition {
  const name = typeof key === 'string' ? key.trim() : ''
  const definition = PRESET_MAP.get(name)
  if (definition === undefined) throw new Error(`未知提示词预设：${name}`)
  return definition
}

/** 读取一个预设的生效值：项目覆盖优先，否则用内置默认。 */
export function promptPresetValue (project: Pick<CreationProject, 'prompts'>, key: string): string {
  const definition = PRESET_MAP.get(key)
  if (definition === undefined) return ''
  const override = project.prompts?.[key]
  return typeof override === 'string' && override.trim() ? override.trim() : definition.default
}

/** 面板/工具使用的预设清单：列出每个内置预设的生效值与是否被覆盖。 */
export function promptPresetPayload (project: Pick<CreationProject, 'id' | 'prompts'>): PromptPresetPayload {
  return {
    projectId: project.id,
    items: PROMPT_PRESETS.map((item) => {
      const override = project.prompts?.[item.key]
      const value = typeof override === 'string' && override.trim() ? override.trim() : item.default
      return { ...item, value, isOverridden: Boolean(override && override.trim() && override.trim() !== item.default) }
    }),
  }
}

/**
 * 保存一个预设：与默认值相同则删除覆盖项。
 * @returns 修改后的 prompts 映射（不修改入参）。
 */
export function withPromptPreset (
  current: Record<string, string> | undefined, key: unknown, value: unknown,
): Record<string, string> | undefined {
  const definition = definitionOf(key)
  const valueText = typeof value === 'string' ? value.trim() : ''
  if (!valueText) throw new Error('提示词预设不能为空')
  if (valueText.length > MAX_PRESET_CHARS) throw new Error(`提示词预设不能超过 ${MAX_PRESET_CHARS} 字`)
  const entries = Object.entries(current ?? {}).filter(([key]) => key !== definition.key)
  if (valueText !== definition.default) entries.push([definition.key, valueText])
  return entries.length ? Object.fromEntries(entries) : undefined
}

/** 重置一个预设（丢掉覆盖项）。 */
export function withoutPromptPreset (current: Record<string, string> | undefined, key: unknown): Record<string, string> | undefined {
  const definition = definitionOf(key)
  if (current === undefined || current[definition.key] === undefined) return current
  const next = Object.fromEntries(Object.entries(current).filter(([key]) => key !== definition.key))
  return Object.keys(next).length ? next : undefined
}

function styleClause (project: CreationProject, key: string): string {
  const value = promptPresetValue(project, key).trim()
  return value ? ` 风格要求：${value}` : ''
}

/** 首帧 / 场景 / 人像提示词使用的方向描述。 */
export function orientationOf (aspectRatio: string): string {
  const value = (aspectRatio || '9:16').trim()
  if (value === '16:9') return '横屏 16:9'
  if (value === '1:1') return '方形 1:1'
  if (value === '4:3') return '横屏 4:3'
  if (value === '3:4') return '竖屏 3:4'
  if (value === '4:5') return '竖屏 4:5'
  if (value === '21:9') return '宽银幕 21:9'
  return '竖屏 9:16'
}

/** 该画幅对应的图像生成尺寸。 */
export function imageSizeFor (aspectRatio: string): string {
  const value = aspectRatio || '9:16'
  if (value === '16:9') return '1536x1024'
  if (value === '1:1') return '1024x1024'
  if (value === '4:3') return '1365x1024'
  if (value === '3:4') return '1024x1365'
  if (value === '4:5') return '1024x1280'
  if (value === '21:9') return '1792x768'
  return '1024x1536'
}

/** 把小说片段提炼成客观事实摘要（人物 / 地点 / 事件）。 */
export function chunkSummaryPrompt (chunk: string, index: number, total: number): PromptPair {
  return {
    system:
      '你是资深影视编剧与小说编辑。阅读小说片段，提取对改编有用的客观事实：人物（姓名、外貌、性格）、地点、关键事件。' +
      '保持原文人名与事实，不要编造。' + JSON_RULE,
    user:
      `这是第 ${index + 1}/${total} 段小说。\n\n${chunk}\n\n` +
      '输出 JSON：{"summary":"本段摘要","characters":[{"name":"","appearance":"","personality":""}],"events":["关键事件"]}',
  }
}

/** 把片段摘要合并成设定集。 */
export function biblePrompt (summaries: string[], sourceTitle: string): PromptPair {
  return {
    system:
      '你是影视总编剧。把小说片段摘要合并成一份可用于改编的设定集。' +
      '人物必须同名合并，外貌与性格取最一致的信息；不要新增原文没有的核心人物。' + JSON_RULE,
    user:
      `作品名：${sourceTitle}\n\n片段摘要：\n${summaries.join('\n---\n')}\n\n` +
      '输出 JSON：{"title":"","logline":"一句话故事","genre":"","setting":"时代与世界观",' +
      '"characters":[{"name":"","role":"主角/反派/配角","age":"","appearance":"","personality":""}],' +
      '"chapters":[{"title":"","summary":""}]}',
  }
}

/** 把设定集拆成 N 集大纲。 */
export function episodesPrompt (bible: Record<string, unknown>, count: number): PromptPair {
  const characters = Array.isArray(bible.characters) ? bible.characters as Array<Record<string, unknown>> : []
  const cast = characters
    .map(item => `${text(item.name)}（${text(item.role)}）：${text(item.personality)}`).join('\n')
  return {
    system:
      '你是竖屏影视主编。把故事拆成有强钩子的连续影视集：每集 60-90 秒，3-5 个关键事件，开场 3 秒抓人，结尾留悬念。' +
      '不得新增设定集之外的核心人物。' + JSON_RULE,
    user:
      `设定集：\n${JSON.stringify(bible, null, 2)}\n\n人物速览：\n${cast}\n\n` +
      `请拆成恰好 ${count} 集。输出 JSON：{"episodes":[{"title":"","summary":"本集剧情","keyEvents":[""],"hook":"结尾悬念"}]}`,
  }
}

/** 把一集大纲扩写成故事稿。 */
export function storyPrompt (
  project: CreationProject,
  episode: { index: number; title: string; summary: string; keyEvents: string[]; hook: string },
  previousHook: string,
): PromptPair {
  return {
    system:
      '你是影视总编剧。把一集大纲扩写成可直接改写成分镜的故事稿：' +
      '只写镜头能拍出来的动作、对白与场景；对白短促口语化；结尾必须落在给出的钩子上。' +
      '不要写心理活动以外无法拍摄的内容，不要新增设定集之外的核心人物。' +
      styleClause(project, 'story.style') + JSON_RULE,
    user:
      `作品：${project.title}（${project.style.genre || '未定类型'}）；画幅：${orientationOf(project.style.aspectRatio)}\n` +
      `上一集钩子：${previousHook || '（第一集）'}\n\n` +
      `本集：第 ${episode.index} 集 · ${episode.title}\n大纲：${episode.summary}\n关键事件：${episode.keyEvents.join('；')}\n结尾钩子：${episode.hook}\n\n` +
      '输出 JSON：{"story":"600-1200 字故事稿","hook":"结尾钩子确认","notes":"改编注意点"}',
  }
}

/** 优化一集故事稿：强化冲突、节奏与画面感。 */
export function optimizeStoryPrompt (project: CreationProject, episodeTitle: string, story: string, notes: string): PromptPair {
  return {
    system:
      '你是影视总编剧兼导演。在不改变剧情事实与人物的前提下，强化冲突、节奏与画面感：' +
      '开场三秒抓人，删除重复解释，对白更短，结尾钩子更明确。' +
      styleClause(project, 'story.style') + JSON_RULE,
    user:
      `作品：${project.title}\n本集：${episodeTitle}\n\n原故事：\n${story}\n\n` +
      `优化要求：${notes || '节奏更紧、冲突更强、画面更具体'}\n\n` +
      '输出 JSON：{"story":"优化后的故事稿","changes":["主要改动"]}',
  }
}

/** 把故事稿写成 N 个分镜（beat）。 */
export function scriptPrompt (
  project: CreationProject,
  episode: { title: string; summary: string; story: string; keyEvents: string[] },
  targetBeats: number,
): PromptPair {
  return {
    system:
      '你是影视分镜编剧。把一集故事写成可直接生产的连续镜头（beat）。要求：' +
      '1) 只使用给定人物与场景，台词口语化、短促；' +
      '2) 每个 beat 是一个连续镜头，时长 3-8 秒；' +
      '3) imagePrompt 写给首帧文生图：主体、动作、景别、场景、光线、画风、人物外观一致性，不写字幕/文字/水印；' +
      '4) videoPrompt 写给图生视频：主体动作、镜头运动、光线、景别、画风、人物外观一致性，不写字幕/文字/水印；' +
      '5) 画面必须能承接上一镜头，避免无法拍摄的抽象描述。' +
      styleClause(project, 'script.style') + JSON_RULE,
    user:
      `作品：${project.title}；画幅：${orientationOf(project.style.aspectRatio)}\n` +
      `本集：${episode.title}\n大纲：${episode.summary}\n关键事件：${episode.keyEvents.join('；')}\n\n` +
      `故事稿：\n${episode.story}\n\n` +
      `请写 ${targetBeats} 个 beat。输出 JSON：` +
      '{"beats":[{"title":"","scene":"场景名","characters":["人物名"],"action":"画面动作",' +
      '"dialogue":[{"speaker":"","text":""}],"narration":"可选旁白","imagePrompt":"","videoPrompt":"","durationSec":5}]}',
  }
}

/** 首帧文生图提示词：人物外观 + 场景 + 动作 + 画幅 + 风格预设。 */
export function buildImagePrompt (
  project: CreationProject,
  beat: { scene?: string; action?: string; characters?: string[]; imagePrompt?: string },
  sceneDescription = '',
): string {
  const style = promptPresetValue(project, 'firstFrame.style')
  const base = `${orientationOf(project.style.aspectRatio)}首帧。` +
    `场景：${sceneDescription || beat.scene || ''}。` +
    `画面动作：${beat.action || ''}。` +
    `出场人物：${(beat.characters ?? []).join('、') || '无'}。` +
    '要求：人物长相、服装与设定一致，场景结构统一，构图适合该画幅。'
  return style.trim() ? `${base} ${style.trim()}` : base
}

/** 图生视频提示词：动作 + 画幅 + 视频风格预设。 */
export function buildVideoPrompt (
  project: CreationProject,
  beat: { action?: string; videoPrompt?: string },
): string {
  const style = promptPresetValue(project, 'video.style')
  const base = `${beat.videoPrompt || beat.action || ''}。${orientationOf(project.style.aspectRatio)}。`
  return style.trim() ? `${base} ${style.trim()}` : base
}

/** 角色定妆照提示词。 */
export function portraitImagePrompt (
  project: CreationProject, character: { name?: string; appearance?: string; personality?: string },
): string {
  const style = promptPresetValue(project, 'portrait.style')
  const base = `${orientationOf(project.style.aspectRatio)}角色定妆照，${character.name || '角色'}，` +
    `${character.appearance || '外貌按剧情设定'}，${character.personality || ''}。`
  return style.trim() ? `${base} ${style.trim()}` : base
}

/** 场景参考图提示词。 */
export function sceneImagePrompt (project: CreationProject, scene: { name?: string; description?: string }): string {
  const style = promptPresetValue(project, 'scene.style')
  const base = `${orientationOf(project.style.aspectRatio)}场景参考图，${scene.name || '场景'}，${scene.description || ''}。`
  return style.trim() ? `${base} ${style.trim()}` : base
}

/** 从分镜里提取可朗读的台词 / 旁白文本。 */
export function beatSpeechText (beat: { narration?: string; dialogue?: Array<{ speaker?: string; text?: string }> }): string {
  const parts: string[] = []
  if (beat.narration) parts.push(beat.narration)
  for (const line of beat.dialogue ?? []) {
    if (line.text) parts.push(line.speaker ? `${line.speaker}：${line.text}` : line.text)
  }
  return parts.join('\n').trim()
}
