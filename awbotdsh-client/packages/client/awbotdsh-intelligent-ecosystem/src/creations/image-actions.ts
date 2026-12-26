/**
 * 创作域·图片创作的动作分发与 Agent 工具面：
 * GET `image/list`、GET `image/catalog`、POST `image/generate`，
 * 以及 `daily_creation_image_generate` / `daily_creation_image_list` 两个延迟加载工具。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/image-actions
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { CreationActionContext } from './actions.ts'
import { generateImage, listImages } from './image-tools.ts'
import { imageSizeFor } from './prompts.ts'
import type { CreationService } from './service.ts'

/** 图片创作目录：当前模型、画幅、推导尺寸与媒体桥是否可用。 */
export interface CreationImageCatalog {
  imageModel: string
  aspectRatio: string
  size: string
  mediaAvailable: boolean
}

function jsonValue (value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
}

function bodyOf (value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/**
 * 读取图片创作目录：图片模型、画幅、由画幅推导的尺寸，以及媒体接口桥是否可用。
 * @param service - 创作域服务。
 * @returns 图片创作目录。
 */
export function creationImageCatalog (service: CreationService): CreationImageCatalog {
  const settings = service.settings()
  const media = service.media()
  return {
    imageModel: settings.imageModel,
    aspectRatio: settings.aspectRatio,
    size: imageSizeFor(settings.aspectRatio),
    mediaAvailable: typeof media?.imageGenerate === 'function',
  }
}

/**
 * 分发图片创作动作：
 * - GET `image/list`（可选 `source` 过滤）：统一图片库中的图片摘要列表；
 * - GET `image/catalog`：图片模型 / 画幅 / 尺寸 / 媒体可用性；
 * - POST `image/generate`：文生图并写入统一图片产物库。
 * @returns 命中时返回结果；未命中返回 `undefined`。
 */
export function creationImageAction (ctx: CreationActionContext): Promise<unknown> | undefined {
  const { service, method, action, body, query } = ctx
  if (method === 'GET') {
    if (action === 'image/list') return listImages(query.get('source'))
    if (action === 'image/catalog') return Promise.resolve(creationImageCatalog(service))
    return undefined
  }
  if (action === 'image/generate') return generateImage(service, bodyOf(body))
  return undefined
}

/**
 * 创作域·图片创作的 Agent 工具面（全部延迟加载）。
 * @param service - 创作域服务。
 * @returns 工具定义列表。
 */
export function creationImageTools (service: CreationService): ToolDefinition[] {
  return [
    defineTool({
      name: 'daily_creation_image_generate',
      description: '按提示词生成一张图片并存入统一图片产物库（ImageStore），返回图片产物摘要、生成模型与提示词。' +
        ' 英文：Generate one image from a prompt and store it in the unified image artifact library, returning the artifact summary, model and prompt.',
      parameters: {
        prompt: { type: 'string' as const, required: true, description: '图片提示词（必填）。' },
        name: { type: 'string' as const, description: '可选图片文件名（含或不含扩展名；扩展名会按实际内容补齐或修正）。' },
        model: { type: 'string' as const, description: '可选图片模型；省略时使用创作设置里的图片模型。' },
        size: { type: 'string' as const, description: '可选图片尺寸，如 1024x1536；省略时按创作设置的画幅推导。' },
        source: { type: 'string' as const, description: '可选来源标记，默认 generate。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await generateImage(service, args)),
    }),
    defineTool({
      name: 'daily_creation_image_list',
      description: '列出统一图片产物库里的图片摘要，可按来源（如 generate）过滤。' +
        ' 英文：List image artifact summaries in the unified image library, optionally filtered by source.',
      parameters: {
        source: { type: 'string' as const, description: '可选来源标记，如 generate；省略时列出全部图片。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await listImages(args.source)),
    }),
  ]
}
