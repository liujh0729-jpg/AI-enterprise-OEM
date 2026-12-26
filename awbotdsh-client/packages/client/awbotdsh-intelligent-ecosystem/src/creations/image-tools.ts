/**
 * 创作域·图片创作：文生图并存入统一图片产物库（ImageStore），以及图片描述 / 问答。
 * 媒体与模型能力全部经注入的 `service.media()` / `service.llm()`，不直接接触任何密钥。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/image-tools
 */
import { readFile, stat } from 'node:fs/promises'
import { IMAGE_EXTENSIONS, MAX_IMAGE_BYTES, imageRecordSummary, imageStore, type ArtifactSummary } from '../daily/public.ts'
import type { LlmRunner } from '../llm.ts'
import { strOf } from '../shared/narrow.ts'
import { imageSizeFor } from './prompts.ts'
import type { CreationService } from './service.ts'

/** 图片生成接口的超时（毫秒）。 */
export const IMAGE_MEDIA_TIMEOUT_MS = 300_000
/** 图片下载的超时（毫秒）。 */
export const IMAGE_DOWNLOAD_TIMEOUT_MS = 120_000
/** 提示词最大长度（字符）。 */
export const MAX_IMAGE_PROMPT_CHARS = 4_000
/** 图片文件名最大长度（字符），与 ImageStore 的 `safeImageName` 上限一致。 */
export const MAX_IMAGE_NAME_CHARS = 160
/** 默认来源标记。 */
export const DEFAULT_IMAGE_SOURCE = 'generate'

export const IMAGE_EMPTY_PROMPT_MESSAGE = '请填写图片提示词'
export const IMAGE_MEDIA_UNAVAILABLE_MESSAGE =
  '图片生成不可用：请安装并启用「接口能力」插件（awbotdsh-api-link），并在「设置 → 接口能力」确认平台已配对、开关已打开'
export const IMAGE_EMPTY_RESULT_MESSAGE = '图片接口没有返回结果'
export const IMAGE_EMPTY_BYTES_MESSAGE = '图片内容为空'
export const LLM_UNAVAILABLE_MESSAGE = '尚未接入宿主模型网关：请在宿主设置里配置默认文本模型后重试'
export const IMAGE_VISION_UNSUPPORTED_MESSAGE =
  '当前宿主模型网关不支持图片输入：请改用「原型设计」的图片生成/描述入口，或把图片转成文字说明后再提问'
export const IMAGE_DESCRIPTION_REQUIRED_MESSAGE =
  '缺少图片的文字说明：当前宿主模型网关不支持图片输入，请把图片内容转成文字说明（description）后再提问'

/** 图片描述 / 问答的系统提示：明确说明模型看不到图片本身。 */
export const DESCRIBE_IMAGE_SYSTEM_PROMPT = [
  '你是视觉与图像分析专家，擅长拆解图片的主体、构图、光线、风格，并给出可直接用于文生图的提示词。',
  '重要限制：当前宿主模型网关只接受纯文本输入，你看不到图片本身，只能依据用户提供的文字说明作答。',
  '不要声称你看到了图片；信息不足时明确列出还需要用户补充哪些内容。',
  '用简体中文回答，分层列点，不要输出 Markdown 代码块。',
].join('\n')

/** 未给出问题时默认让模型概括图片。 */
export const DEFAULT_DESCRIBE_QUESTION = '请概括这张图片的内容、主体、风格与可用于文生图的要点。'

export interface GenerateImageInput {
  prompt?: unknown
  name?: unknown
  model?: unknown
  size?: unknown
  count?: unknown
  source?: unknown
}

export interface GeneratedImageResult {
  artifact: ArtifactSummary
  model: string
  prompt: string
}

export interface DescribeImageInput {
  name?: unknown
  base64?: unknown
  prompt?: unknown
  /** 图片的文字说明：当前文本模型网关无法直接看图时，用它代替图片内容。 */
  description?: unknown
}

export interface DescribeImageResult {
  answer: string
  model: string
  name: string
  question: string
  /** 恒为 `text`：回答只基于文字说明，模型没有看到图片。 */
  mode: 'text'
  note: string
}

/**
 * 按字节头判断图片类型：PNG 魔数（0x89 0x50）为 png，JPEG 魔数（0xff 0xd8）为 jpg。
 * @param bytes - 图片字节。
 * @returns `png` 或 `jpg`。
 */
export function imageExtOfBytes (bytes: Uint8Array): 'png' | 'jpg' {
  if (bytes.length >= 2 && bytes[0] === 0x89 && bytes[1] === 0x50) return 'png'
  return 'jpg'
}

/**
 * 确定入库扩展名：按字节头判断 png（0x89 0x50）；否则若是 http(s) URL，参考 URL 路径的扩展名
 * （仅接受图片库支持的扩展名）；仍无法识别或本地路径时按 jpg 处理。
 * @param source - 图片 URL 或本地路径。
 * @param bytes - 图片字节。
 * @returns 图片库支持的扩展名（不带点）。
 */
export function imageExtFor (source: string, bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0x89 && bytes[1] === 0x50) return 'png'
  if (/^https?:\/\//iu.test(source)) {
    const clean = source.split(/[?#]/)[0] ?? ''
    const dot = clean.lastIndexOf('.')
    const fromUrl = dot >= 0 ? clean.slice(dot + 1).toLowerCase() : ''
    if (fromUrl && IMAGE_EXTENSIONS.includes(fromUrl)) return fromUrl
  }
  return 'jpg'
}

/**
 * 生成入库文件名：缺省为 `生成图片-<时间戳>.<ext>`；用户传了 name 时补上缺失的扩展名，
 * 并把已有图片扩展名修正为与内容一致（jpeg 保留原样），同时保证不超过 ImageStore 的 160 字符上限。
 * @param rawName - 用户传入的名称。
 * @param ext - 按字节内容 / 来源判断出的扩展名。
 * @param now - 时间戳（测试可注入）。
 * @returns 最终写入图片库的文件名。
 */
export function imageNameFor (rawName: string, ext: string, now: number = Date.now()): string {
  const normalizedExt = IMAGE_EXTENSIONS.includes(ext) ? ext : 'jpg'
  const trimmed = rawName.trim().replace(/\.+$/, '')
  const dot = trimmed.lastIndexOf('.')
  const current = dot > 0 ? trimmed.slice(dot + 1).toLowerCase() : ''
  const knownExt = dot > 0 && IMAGE_EXTENSIONS.includes(current)
  const base = trimmed ? (knownExt ? trimmed.slice(0, dot) : trimmed) : `生成图片-${now}`
  const suffix = normalizedExt === 'jpg' && current === 'jpeg' ? '.jpeg' : `.${normalizedExt}`
  const room = Math.max(1, MAX_IMAGE_NAME_CHARS - suffix.length)
  return `${base.slice(0, room)}${suffix}`
}

/** 读取图片字节：http(s) 地址走 fetch，其它按本地文件路径读取；超过图片库上限（50MB）时直接拒绝。 */
async function readImageBytes (source: string): Promise<Uint8Array> {
  const tooLarge = (): Error => new Error(`图片超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB 上限`)
  if (/^https?:\/\//iu.test(source)) {
    const response = await fetch(source, { signal: AbortSignal.timeout(IMAGE_DOWNLOAD_TIMEOUT_MS) })
    if (!response.ok) throw new Error(`图片下载失败（HTTP ${response.status}）`)
    const declared = Number(response.headers.get('content-length') ?? '')
    if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) throw tooLarge()
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > MAX_IMAGE_BYTES) throw tooLarge()
    return bytes
  }
  const info = await stat(source).catch(() => null)
  if (info && info.size > MAX_IMAGE_BYTES) throw tooLarge()
  const bytes = new Uint8Array(await readFile(source))
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw tooLarge()
  return bytes
}

/**
 * 文生图并写入统一图片产物库：调用媒体桥生成一张图片，读取字节后按内容判断扩展名，
 * 以 `source`（默认 `generate`）登记到 ImageStore。
 * @param service - 创作域服务（提供媒体桥与创作设置）。
 * @param input - 提示词、可选名称、模型、尺寸与来源标记。
 * @returns 图片产物摘要、生成模型与规范化后的提示词。
 */
export async function generateImage (service: CreationService, input: GenerateImageInput): Promise<GeneratedImageResult> {
  const prompt = strOf(input.prompt).trim().slice(0, MAX_IMAGE_PROMPT_CHARS)
  if (!prompt) throw new Error(IMAGE_EMPTY_PROMPT_MESSAGE)
  const media = service.media()
  if (!media?.imageGenerate) throw new Error(IMAGE_MEDIA_UNAVAILABLE_MESSAGE)
  const settings = service.settings()
  const model = strOf(input.model).trim() || settings.imageModel.trim()
  const size = strOf(input.size).trim() || imageSizeFor(settings.aspectRatio)
  const result = await media.imageGenerate({
    prompt,
    count: 1,
    ...(model ? { model } : {}),
    ...(size ? { size } : {}),
  }, AbortSignal.timeout(IMAGE_MEDIA_TIMEOUT_MS))
  const first = result.images[0]
  const source = first?.url || first?.path || ''
  if (!source) throw new Error(IMAGE_EMPTY_RESULT_MESSAGE)
  const bytes = await readImageBytes(source)
  if (!bytes.byteLength) throw new Error(IMAGE_EMPTY_BYTES_MESSAGE)
  const ext = imageExtFor(source, bytes)
  const name = imageNameFor(strOf(input.name), ext)
  const store = await imageStore()
  const record = await store.save({
    name,
    bytes,
    source: strOf(input.source).trim() || DEFAULT_IMAGE_SOURCE,
  })
  return { artifact: imageRecordSummary(record), model: result.model, prompt }
}

/**
 * 列出统一图片产物库里的图片摘要，可按来源标记过滤（按更新时间倒序）。
 * @param source - 可选来源标记，如 `generate`；为空时列出全部图片。
 * @returns 图片产物摘要列表。
 */
export async function listImages (source?: unknown): Promise<ArtifactSummary[]> {
  const filter = strOf(source).trim()
  const store = await imageStore()
  return store.list()
    .filter(item => !filter || item.source === filter)
    .map(imageRecordSummary)
}

/**
 * 列出统一图片产物库里 `source === 'generate'` 的图片摘要。
 * @returns 生成图片的产物摘要列表。
 */
export async function listGenerated (): Promise<ArtifactSummary[]> {
  return listImages(DEFAULT_IMAGE_SOURCE)
}

/**
 * 构建图片描述 / 问答的纯文本提示词。
 * @param input - 图片文件名、文字说明与用户问题。
 * @returns 系统提示与用户消息。
 */
export function describeImagePrompt (input: { name?: string; prompt?: string; description?: string }): { system: string; user: string } {
  const name = (input.name ?? '').trim()
  const description = (input.description ?? '').trim()
  const question = (input.prompt ?? '').trim() || DEFAULT_DESCRIBE_QUESTION
  const user = [
    `图片文件名：${name || '（未提供）'}`,
    '说明：当前模型看不到图片本身，只能依据下面的文字说明作答。',
    `图片的文字说明：\n${description}`,
    `用户的问题：\n${question}`,
  ].join('\n\n')
  return { system: DESCRIBE_IMAGE_SYSTEM_PROMPT, user }
}

/** 读取当前选中的文本模型 id；模型目录/选择器不可用时返回空串，不阻断已完成的回答。 */
function selectedModelOf (llm: LlmRunner): string {
  try {
    return llm.selection().model
  } catch {
    return ''
  }
}

/**
 * 图片描述 / 问答：经宿主文本模型网关作答。
 * 当前 `LlmRunner` 只接受纯文本输入（见 `src/llm.ts`），无法把图片真正传给模型；
 * 因此提供了 base64 图片内容时直接抛可行动错误，不假装模型看到了图片；
 * 只有提供了图片的文字说明（`description`）时才调用模型作答。
 * @param service - 创作域服务（提供宿主模型网关）。
 * @param input - 图片名、可选 base64、可选问题与图片文字说明。
 * @returns 模型回答与如实说明。
 */
export async function describeImage (service: CreationService, input: DescribeImageInput): Promise<DescribeImageResult> {
  const llm = service.llm()
  if (!llm) throw new Error(LLM_UNAVAILABLE_MESSAGE)
  if (strOf(input.base64).trim()) throw new Error(IMAGE_VISION_UNSUPPORTED_MESSAGE)
  const description = strOf(input.description).trim()
  if (!description) throw new Error(IMAGE_DESCRIPTION_REQUIRED_MESSAGE)
  const name = strOf(input.name).trim()
  const question = strOf(input.prompt).trim()
  const prompt = describeImagePrompt({ name, prompt: question, description })
  const raw = await llm.complete({ system: prompt.system, user: prompt.user, maxTokens: 1200 })
  const answer = raw.trim()
  if (!answer) throw new Error('文本模型返回了空内容')
  return {
    answer,
    model: selectedModelOf(llm),
    name,
    question: question || DEFAULT_DESCRIBE_QUESTION,
    mode: 'text',
    note: '当前宿主模型网关只接受纯文本输入：回答基于用户提供的文字说明，模型没有看到图片本身。',
  }
}
