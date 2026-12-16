/**
 * 图像能力的 Agent 工具：文生图、图生图、去水印、修复/放大、智能消除。
 *
 * 这 5 个能力就是图片编辑器「AI图像工具」与画布图片节点提交的那 5 个工具箱
 * kind。Agent 工具不自己实现图像能力，只把参数映射成工具箱输入并调用
 * `toolboxRunNow`，因此 Agent 与画布永远走同一条执行路径（ARCHITECTURE.md §5.2）。
 */

import type { ParameterPropertySpec, ToolDefinition } from '@deepseek-ai/dsh-tools'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { CreationService } from '../service.js'
import { toToolResult } from '../toolbox/result.js'
import { TOOLS_WORKSPACE_ID, type ToolKind } from '../toolbox/spec.js'

/** 图片编辑器面板与 Agent 工具共用的图像能力，顺序即面板顺序。 */
export type ImageAbilityKind =
  | 'image-generate'
  | 'image-edit'
  | 'image-watermark'
  | 'image-restore'
  | 'image-smart-erase'

export const IMAGE_ABILITY_KINDS: readonly ImageAbilityKind[] = [
  'image-generate',
  'image-edit',
  'image-watermark',
  'image-restore',
  'image-smart-erase',
]

const ABILITY_SET: ReadonlySet<string> = new Set(IMAGE_ABILITY_KINDS)

/** 是否是图像能力 kind；工具箱里其余工具仍走通用注册。 */
export function isImageAbilityKind(kind: ToolKind): kind is ImageAbilityKind {
  return ABILITY_SET.has(kind)
}

/** 能力 → Agent 工具名；命名规则同 `aipdd_drama_<kind>`。 */
export function imageAbilityToolName(kind: ImageAbilityKind): string {
  return `aipdd_drama_${kind.split('-').join('_')}`
}

interface ImageAbility {
  /** 何时用、输入是什么、输出是什么。 */
  readonly description: string
  /** 区域/蒙版语义；没有区域参数的能力为空串。 */
  readonly semantics: string
}

const ABILITIES: Readonly<Record<ImageAbilityKind, ImageAbility>> = {
  'image-generate': {
    description: '文生图：只有提示词、没有源图时用；生成图片并保存到项目素材，返回产物相对路径与像素尺寸。',
    semantics: '',
  },
  'image-edit': {
    description: '图生图：1–4 张参考图 + 编辑提示词，用于改风格、换背景或局部修改。',
    semantics: '蒙版是与源图同尺寸的黑白图：白色区域会被修改，黑色区域保留；不给蒙版即整图编辑。',
  },
  'image-watermark': {
    description: '图片去水印：批量擦除水印、台标、文字或图标。',
    semantics: '区域是归一化 x,y,width,height（0–1，相对整图），不是像素坐标；给区域时只处理该区域，框外保持原样。',
  },
  'image-restore': {
    description: '图片修复/放大：低清、压缩噪点或模糊的图片做超清与细节修复，保持原构图与内容。',
    semantics: '',
  },
  'image-smart-erase': {
    description: '图片智能消除：清理字幕、图标、角标、水印等叠加层。',
    semantics: '蒙版是与源图同尺寸的黑白图：白色区域会被清理，黑色区域保留；不给蒙版即整图清理。',
  },
}

const PROJECT_PARAMETER: ParameterPropertySpec = {
  type: 'string',
  required: true,
  description: `项目 id（必填）；没有画布项目时用工具空间 ${TOOLS_WORKSPACE_ID}。`,
}

const MODEL_PARAMETER: ParameterPropertySpec = {
  type: 'string',
  required: true,
  description: '图像模型 ModelRef：`provider|model` 或模型 id；没有默认模型，省略会报错。可用 creation_models(kind="image") 查看目录。',
}

const PROMPT_PARAMETER: ParameterPropertySpec = {
  type: 'string',
  required: true,
  description: '提示词：描述主体、场景、光线、构图与画风，或要保留与要改变的内容。',
}

const SIZE_PARAMETER: ParameterPropertySpec = {
  type: 'string',
  description: '输出尺寸，如 1024x1024 / 1024x1536 / 1536x1024 / auto；省略用模型默认。',
}

const SOURCE_PARAMETER: ParameterPropertySpec = {
  type: 'array',
  items: { type: 'string' },
  required: true,
  description: '源图：项目内相对路径（artifact id），1–4 张；可用 creation_library(action="assets") 列出。',
}

const MASK_PARAMETER: ParameterPropertySpec = {
  type: 'string',
  description: '蒙版：项目内相对路径的黑白图，白色区域被修改，黑色区域保留；尺寸与源图一致。',
}

const BOX_PARAMETER: ParameterPropertySpec = {
  type: 'string',
  description: '限定区域：归一化 x,y,width,height（0–1），例如 0.7,0.85,0.25,0.12；只处理该区域。',
}

function parametersOf(kind: ImageAbilityKind): Record<string, ParameterPropertySpec> {
  const parameters: Record<string, ParameterPropertySpec> = { projectId: PROJECT_PARAMETER }
  if (kind === 'image-generate') {
    parameters.prompt = { ...PROMPT_PARAMETER, required: true }
    parameters.model = MODEL_PARAMETER
    parameters.size = SIZE_PARAMETER
    return parameters
  }
  parameters.images = SOURCE_PARAMETER
  parameters.model = MODEL_PARAMETER
  if (kind === 'image-edit') {
    parameters.prompt = { ...PROMPT_PARAMETER, required: true }
    parameters.mask = MASK_PARAMETER
    parameters.size = SIZE_PARAMETER
    return parameters
  }
  if (kind === 'image-watermark') {
    parameters.target = {
      type: 'string',
      enum: ['watermark', 'text', 'icons', 'all', 'custom'],
      description: '去除内容：水印/台标、全部文字、图标/贴纸、全部叠加层或自定义（此时 prompt 必填）。',
    }
    parameters.box = BOX_PARAMETER
    parameters.prompt = { type: 'string', description: '补充指令；target="custom" 时必填。' }
    return parameters
  }
  if (kind === 'image-restore') {
    parameters.strength = {
      type: 'string',
      enum: ['standard', 'detail', 'face'],
      description: '修复侧重：通用、细节/纹理或人像。',
    }
    parameters.scale = { type: 'string', description: '输出尺寸；省略用模型默认，放大比例受模型能力限制。' }
    parameters.prompt = { type: 'string', description: '补充指令，例如「保留胶片颗粒」「文字要清晰可读」。' }
    return parameters
  }
  parameters.mask = MASK_PARAMETER
  parameters.scope = {
    type: 'string',
    enum: ['subtitle', 'overlay', 'all'],
    description: '清理范围：字幕/文字、图标/角标/水印或全部叠加层。',
  }
  parameters.prompt = { type: 'string', description: '补充指令，例如「保留底部台标」。' }
  return parameters
}

const output = {
  schema: { type: 'string' } as const,
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

function recordOf(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

/** 源图：接受字符串或字符串数组，统一成非空的项目内相对路径。 */
function sourcePaths(value: unknown): string[] {
  const rows = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]
  return rows.map(item => asText(item).trim().replace(/\\/g, '/').replace(/^\/+/, '')).filter(Boolean).slice(0, 4)
}

/** 归一化区域：省略即整图；给了就必须是 4 个数字且面积大于 0。 */
function regionOf(value: unknown): string | undefined {
  const raw = asText(value).trim()
  if (raw === '') return undefined
  const parts = raw.split(/[,，\s]+/).map(part => Number(part)).filter(Number.isFinite)
  const width = parts[2]
  const height = parts[3]
  if (parts.length !== 4 || width === undefined || height === undefined || width <= 0 || height <= 0) {
    throw new Error(`区域无效：「${raw}」不是归一化 x,y,width,height，或宽高为 0。请给出 0–1 的四个数字，例如 0.7,0.85,0.25,0.12；不确定时可省略该参数处理整图`)
  }
  return raw
}

/**
 * 一个图像能力的 Agent 工具：schema 与编辑器面板同源，执行只调工具箱服务。
 * @param kind - 图像能力（5 个之一）。
 * @param service - 创作服务：工具任务提交、项目与设置。
 * @returns 可直接注册的 ToolDefinition。
 */
export function imageAbilityTool(kind: ImageAbilityKind, service: CreationService): ToolDefinition {
  const ability = ABILITIES[kind]
  return defineTool({
    name: imageAbilityToolName(kind),
    description: `${ability.description}${ability.semantics === '' ? '' : ability.semantics} 与画布、AI图像创作编辑器同一实现（工具箱 ${kind}）。`,
    parameters: parametersOf(kind),
    output,
    async execute(rawArgs: unknown, exec): Promise<string> {
      const args = recordOf(rawArgs)
      const projectId = asText(args.projectId).trim()
      if (projectId === '') throw new Error('缺少 projectId：请传入项目 id；没有画布项目时用工具空间 __tools__')
      const model = asText(args.model).trim()
      if (model === '') {
        throw new Error('缺少图像模型：请传入 model（ModelRef，如 host|seedream-4.0），或先到「设置 → 模型」选择默认图像模型；本工具没有默认模型')
      }
      const input: Record<string, unknown> = { model }
      const prompt = asText(args.prompt).trim()
      if (prompt !== '') input.prompt = prompt
      const size = asText(args.size).trim()
      if (size !== '') input.size = size

      if (kind === 'image-generate') {
        if (prompt === '') throw new Error('缺少提示词：文生图需要 prompt')
        const value = await service.toolboxRunNow(projectId, kind, input, exec.signal, exec.agent?.id)
        return safeJson(toToolResult({ value }))
      }

      const sources = sourcePaths(args.images)
      if (sources.length === 0) throw new Error('缺少源图：请传入 images（项目内相对路径，1–4 张）')
      input.images = sources.map(relative => ({ relative, name: relative.split('/').pop() || relative }))
      const mask = asText(args.mask).trim().replace(/\\/g, '/').replace(/^\/+/, '')
      if (mask !== '') input.mask = { relative: mask, name: mask.split('/').pop() || mask }

      if (kind === 'image-edit') {
        if (prompt === '') throw new Error('缺少提示词：图生图需要 prompt 说明要保留与要改变的内容')
      } else if (kind === 'image-watermark') {
        const target = asText(args.target).trim()
        if (target !== '') input.target = target
        if (target === 'custom' && prompt === '') throw new Error('target="custom" 时需要 prompt：请描述要去除或保留的内容')
        const region = regionOf(args.box)
        if (region !== undefined) input.box = region
      } else if (kind === 'image-restore') {
        const strength = asText(args.strength).trim()
        if (strength !== '') input.strength = strength
        const scale = asText(args.scale).trim()
        if (scale !== '') input.scale = scale
      } else {
        const scope = asText(args.scope).trim()
        if (scope !== '') input.scope = scope
      }

      const value = await service.toolboxRunNow(projectId, kind, input, exec.signal, exec.agent?.id)
      return safeJson(toToolResult({ value }))
    },
  })
}
