import type { ProjectState } from '../types.js'

export type PromptPresetGroup = 'text' | 'image' | 'video'

/** One editable prompt fragment appended to a pipeline prompt. */
export interface PromptPresetDefinition {
  key: string
  group: PromptPresetGroup
  default: string
}

/** Built-in fragments: storage holds only overrides that differ from these defaults. */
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

export interface PromptPresetItem extends PromptPresetDefinition {
  value: string
  isOverridden: boolean
}

export interface PromptPresetPayload {
  projectId: string
  items: PromptPresetItem[]
}

const MAX_PRESET_CHARS = 4000
const PRESET_MAP = new Map(PROMPT_PRESETS.map(item => [item.key, item]))

function overrideOf(project: ProjectState, key: string): string {
  const value = project.prompts?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

function definitionOf(key: unknown): PromptPresetDefinition {
  const name = typeof key === 'string' ? key.trim() : ''
  const definition = PRESET_MAP.get(name)
  if (definition === undefined) throw new Error(`未知提示词预设：${name}`)
  return definition
}

function withoutKey(source: Record<string, string>, key: string): Record<string, string> {
  return Object.fromEntries(Object.entries(source).filter(([name]) => name !== key))
}

/** Resolve the text a pipeline prompt should use for one preset key. */
export function promptPresetValue(project: ProjectState, key: string): string {
  const definition = PRESET_MAP.get(key)
  if (definition === undefined) return ''
  return overrideOf(project, key) || definition.default
}

/** The panel payload: every built-in preset with its effective value. */
export function promptPresetPayload(project: ProjectState): PromptPresetPayload {
  return {
    projectId: project.id,
    items: PROMPT_PRESETS.map((item) => {
      const override = overrideOf(project, item.key)
      return {
        ...item,
        value: override || item.default,
        isOverridden: Boolean(override && override !== item.default),
      }
    }),
  }
}

/** Save one preset; setting the default text removes the override. Returns whether project.json changed. */
export function savePromptPreset(project: ProjectState, key: unknown, value: unknown): boolean {
  const definition = definitionOf(key)
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw new Error('提示词预设不能为空')
  if (text.length > MAX_PRESET_CHARS) throw new Error(`提示词预设不能超过 ${MAX_PRESET_CHARS} 字`)
  const prompts = project.prompts ?? (project.prompts = {})
  if (text === definition.default) {
    if (prompts[definition.key] === undefined) return false
    project.prompts = withoutKey(prompts, definition.key)
    return true
  }
  if (prompts[definition.key] === text) return false
  prompts[definition.key] = text
  return true
}

/** Drop one override and fall back to the built-in text. */
export function resetPromptPreset(project: ProjectState, key: unknown): boolean {
  const definition = definitionOf(key)
  const prompts = project.prompts
  if (prompts?.[definition.key] === undefined) return false
  project.prompts = withoutKey(prompts, definition.key)
  return true
}
