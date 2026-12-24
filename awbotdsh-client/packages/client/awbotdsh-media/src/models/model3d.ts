/**
 * 3D 生成（图片 → 3D 模型）：通过 DSH 模型网关调用「3D」分类的模型。
 *
 * 模型选择顺序（ARCHITECTURE.md §4.2）：
 *   调用显式 model → 创作设置 model3dModel → 设置 → 模型 的「3D 模型」分类默认
 *   → 平台默认 → 明确报错（不猜模型）。
 *
 * 调用方式：复用 DSH 模型网关 `ctx.llm.prepareCall({ provider, model })`，把上传图片经附件服务作为
 * user 消息的 image block 发送，收集模型的文本输出；从输出里解析 3D 模型（GLB 的 base64 /
 * JSON 字段 / 下载 URL），校验 GLB 魔数后写入项目 `stage/models/` 目录并返回产物。
 */
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {
  Generate3dInput,
  Generate3dResult,
  Model3dArtifact,
  Model3dCatalog,
  Model3dFormat,
  Model3dOption,
  Model3dRef,
} from '../contract/model3d.ts'
import {
  MODEL_3D_IMAGE_MIMES,
  MODEL_3D_MAX_IMAGE_BYTES,
} from '../contract/model3d.ts'
import type { DramaSettings } from '../types.js'
import { clientModelDefaultOf, creationDefaultOf, hostPlatformDefaults } from '../toolbox/models.js'
import { projectDir } from '../store.js'

/** 模型生成的 3D 文件所在的项目相对目录。 */
const MODEL3D_DIR = 'stage/models'

/** 引导模型返回 GLB 的系统提示。 */
const SYSTEM_PROMPT = [
  '你是 3D 模型生成器。根据用户提供的图片生成一个 3D 模型，并只返回 GLB（二进制 glTF）内容。',
  '返回格式（任选一种，务必包含完整数据，不要省略）：',
  '1) 一行 data URL：data:model/gltf-binary;base64,<GLB 的 base64>',
  '2) 一个 JSON 对象：{"glbBase64":"<GLB 的 base64>","format":"glb","prompt":"<可选描述>"}',
  '3) 如果模型结果在可下载的地址：{"url":"https://.../model.glb","format":"glb"}',
  '不要输出解释性文字，不要截断 base64。',
].join('\n')

/** 从 DSH 模型网关的 provider/model 解析结果。 */
interface ResolvedModel3d {
  readonly provider: string
  readonly model: string
  readonly source: 'explicit' | 'creation' | 'global' | 'platform'
}

/** 把 `provider|model` 或 `provider:model` 拆成引用；只有 model id 时 provider 为空。 */
function splitModelValue(value: string): { provider: string; model: string } {
  const trimmed = value.trim()
  const bar = trimmed.indexOf('|')
  if (bar > 0) return { provider: trimmed.slice(0, bar).trim(), model: trimmed.slice(bar + 1).trim() }
  const colon = trimmed.indexOf(':')
  if (colon > 0 && !/^[a-z]:/iu.test(trimmed)) return { provider: trimmed.slice(0, colon).trim(), model: trimmed.slice(colon + 1).trim() }
  return { provider: '', model: trimmed }
}

/**
 * 解析一次 3D 生成使用哪个模型。
 * @param ctx - 宿主上下文（提供 `awbotdshModelDefaults` 与 `awbotdshPlatformModel`）。
 * @param settings - 创作设置。
 * @param explicit - 调用方显式指定的模型（`provider|model` 或模型 id）。
 * @returns 模型引用与来源；都未配置时返回 undefined。
 */
export function resolveModel3d(
  ctx: Context,
  settings: DramaSettings | undefined,
  explicit?: string,
): ResolvedModel3d | undefined {
  const direct = (explicit ?? '').trim()
  if (direct) {
    const ref = splitModelValue(direct)
    if (ref.model) return { ...ref, source: 'explicit' }
  }
  const creation = settings === undefined ? '' : creationDefaultOf(settings, 'threeD').trim()
  if (creation) {
    const ref = splitModelValue(creation)
    if (ref.model) return { ...ref, source: 'creation' }
  }
  const own = clientModelDefaultOf(ctx, 'threeD')
  if (own) return { provider: own.provider, model: own.model, source: 'global' }
  const platform = (hostPlatformDefaults(ctx).threeD ?? '').trim()
  if (platform) {
    const ref = splitModelValue(platform)
    if (ref.model) return { ...ref, source: 'platform' }
  }
  return undefined
}

/** 3D 模型未配置时的统一可操作错误。 */
export function missingModel3dError(): string {
  return '还没有可用的 3D 模型：请到「设置 → 模型 → 各分类默认模型 → 3D 模型」选择一个模型（或先在「创作 → 设置 → 模型」选择 3D 模型）后重试'
}

/**
 * 读取 3D 生成的模型目录：DSH 模型网关里全部可选模型 + 当前默认。
 * @param ctx - 宿主上下文。
 * @param settings - 创作设置。
 */
export async function readModel3dCatalog(ctx: Context, settings?: DramaSettings): Promise<Model3dCatalog> {
  const resolved = resolveModel3d(ctx, settings)
  const options: Model3dOption[] = []
  let providers: readonly { readonly id: string; readonly name?: string }[] = []
  try {
    providers = ctx.llm.listProviders()
  } catch {
    providers = []
  }
  for (const provider of providers) {
    let listed: readonly { readonly id: string; readonly name?: string }[] = []
    try {
      listed = await ctx.llm.listModels(provider.id)
    } catch {
      listed = []
    }
    for (const item of listed) {
      options.push({
        id: `${provider.id}|${item.id}`,
        label: `${provider.name || provider.id} / ${item.name || item.id}`,
        provider: provider.id,
        isDefault: resolved !== undefined && resolved.provider === provider.id && resolved.model === item.id,
      })
    }
  }
  // 默认模型不在目录里时也放进选项，方便下拉显示当前默认。
  if (resolved && !options.some(option => option.provider === resolved.provider && option.id === `${resolved.provider}|${resolved.model}`)) {
    options.unshift({ id: `${resolved.provider}|${resolved.model}`, label: `${resolved.provider} / ${resolved.model}`, provider: resolved.provider, isDefault: true })
  }
  const defaultModel: Model3dRef | undefined = resolved
    ? { provider: resolved.provider, model: resolved.model }
    : undefined
  return { ...(defaultModel === undefined ? {} : { defaultModel }), options }
}

/** 解析上传图片的 base64 与 MIME；支持 data URL。 */
function parseImageInput(imageBase64: string, mime?: string): { data: Uint8Array; mediaType: string } {
  const raw = typeof imageBase64 === 'string' ? imageBase64.trim() : ''
  if (!raw) throw new Error('请先上传一张图片（PNG / JPEG / WebP），再生成 3D 模型')
  let base64 = raw
  let mediaType = (mime ?? '').trim().toLowerCase()
  const match = /^data:([^;,]+);base64,(.*)$/isu.exec(raw)
  if (match) {
    mediaType = (match[1] ?? '').toLowerCase()
    base64 = match[2] ?? ''
  }
  const allowed = MODEL_3D_IMAGE_MIMES.find(item => item === mediaType)
  if (!allowed) {
    throw new Error(`不支持的图片类型：${mediaType || '未知'}。请上传 PNG、JPEG 或 WebP 图片`)
  }
  const cleaned = base64.replace(/\s+/gu, '')
  if (!/^[A-Za-z0-9+/]+=*$/u.test(cleaned)) throw new Error('上传的图片不是合法 base64，请重新选择图片')
  const data = new Uint8Array(Buffer.from(cleaned, 'base64'))
  if (data.byteLength === 0) throw new Error('上传的图片内容为空，请重新选择图片')
  if (data.byteLength > MODEL_3D_MAX_IMAGE_BYTES) {
    throw new Error(`图片超过 ${Math.round(MODEL_3D_MAX_IMAGE_BYTES / 1024 / 1024)}MB 上限，请压缩后再上传`)
  }
  return { data, mediaType: allowed }
}

/** 识别模型输出里的模型格式（扩展名）。 */
function formatOf(bytes: Uint8Array, fallback: Model3dFormat = 'glb'): Model3dFormat {
  if (bytes.length >= 4 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46) return 'glb'
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return fallback === 'gltf' ? 'gltf' : 'glb'
  return fallback
}

/** 解析一个 JSON 对象候选：支持 glbBase64 / glb_base64 / base64 / data 与 url 字段。 */
function parseJsonCandidate(candidate: string): { bytes?: Uint8Array; url?: string; format: Model3dFormat } | null {
  const jsonText = candidate.trim()
  if (!jsonText.startsWith('{')) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  const rawFormat = typeof record.format === 'string' ? record.format.toLowerCase() : ''
  const format: Model3dFormat = rawFormat === 'gltf' || rawFormat === 'obj' || rawFormat === 'stl' || rawFormat === 'fbx' ? rawFormat : 'glb'
  const rawBase64 = record.glbBase64 ?? record.glb_base64 ?? record.base64 ?? record.data
  if (typeof rawBase64 === 'string' && rawBase64.trim()) {
    const bytes = new Uint8Array(Buffer.from(rawBase64.replace(/^data:[^,]+,/u, '').replace(/\s+/gu, ''), 'base64'))
    if (bytes.byteLength > 0) return { bytes, format: formatOf(bytes, format) }
  }
  if (typeof record.url === 'string' && /^https?:\/\//iu.test(record.url)) {
    return { url: record.url, format }
  }
  return null
}

/** 从模型文本里解析出模型字节或 URL。 */
export function parseModel3dReply(text: string): { bytes?: Uint8Array; url?: string; format: Model3dFormat } | null {
  const content = typeof text === 'string' ? text.trim() : ''
  if (!content) return null
  // 1) 直接是 data URL（允许出现在说明文字之间）。
  const dataUrl = /data:(?:model\/gltf-binary|model\/gltf\+json|application\/octet-stream);base64,([A-Za-z0-9+/=\s]+)/u.exec(content)
  if (dataUrl?.[1]) {
    const bytes = new Uint8Array(Buffer.from(dataUrl[1].replace(/\s+/gu, ''), 'base64'))
    if (bytes.byteLength > 0) return { bytes, format: formatOf(bytes) }
  }
  // 2) JSON 对象：整体内容、``` 代码块（可带说明文字）、以及正文里的第一个 {…} 片段。
  const candidates: string[] = [content.replace(/^```(?:json)?\s*/iu, '').replace(/```\s*$/u, '')]
  for (const match of content.matchAll(/```(?:json)?\s*([\s\S]*?)```/giu)) {
    if (match[1]) candidates.push(match[1])
  }
  const objectStart = content.indexOf('{')
  const objectEnd = content.lastIndexOf('}')
  if (objectStart >= 0 && objectEnd > objectStart) candidates.push(content.slice(objectStart, objectEnd + 1))
  for (const candidate of candidates) {
    const parsed = parseJsonCandidate(candidate)
    if (parsed !== null) return parsed
  }
  // 3) 文本中的下载地址。
  const url = /https?:\/\/[^\s"'<>]+/u.exec(content)?.[0]
  if (url) return { url, format: 'glb' }
  return null
}

/** 下载外部模型文件并限制大小。 */
async function downloadModel(url: string, signal: AbortSignal): Promise<{ bytes: Uint8Array; format: Model3dFormat }> {
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)]) })
  if (!response.ok) throw new Error(`下载 3D 模型失败（HTTP ${response.status}）：${url.slice(0, 160)}`)
  const buffer = new Uint8Array(await response.arrayBuffer())
  if (buffer.byteLength === 0) throw new Error('下载的 3D 模型为空')
  if (buffer.byteLength > 200 * 1024 * 1024) throw new Error('3D 模型超过 200MB 上限')
  const lower = url.toLowerCase()
  const fallback: Model3dFormat = lower.endsWith('.gltf') ? 'gltf' : lower.endsWith('.obj') ? 'obj' : lower.endsWith('.stl') ? 'stl' : lower.endsWith('.fbx') ? 'fbx' : 'glb'
  return { bytes: buffer, format: formatOf(buffer, fallback) }
}

/** 附件服务的最小面（与 `src/llm.ts` 一致）。 */
interface ImageStore {
  saveImage(input: { data: Uint8Array; mediaType: string }): Promise<{ id?: string } & Record<string, unknown>>
}

function imageStoreOf(ctx: Context): ImageStore | undefined {
  const store = ctx.get('attachments') as { saveImage?: ImageStore['saveImage'] } | undefined
  return store?.saveImage === undefined ? undefined : store as ImageStore
}

type CallConfig = Parameters<Context['llm']['prepareCall']>[0]
type StreamMessage = Parameters<Awaited<ReturnType<Context['llm']['prepareCall']>>['stream']>[0]['messages'][number]
type StreamMessageId = Extract<StreamMessage, { role: 'system' }>['id']

/** 构造 system 消息（与 `src/llm.ts` 的消息来源约定一致）。 */
function systemMessage(text: string): StreamMessage {
  return {
    id: randomUUID() as StreamMessageId,
    role: 'system',
    content: [{ type: 'text' as const, text }],
    source: { kind: 'system-prompt' as const },
  } as unknown as StreamMessage
}

/** 调用 DSH 模型网关，发送图片并收集模型文本输出。 */
async function callGateway(
  ctx: Context,
  picked: { provider: string; model: string },
  image: { data: Uint8Array; mediaType: string },
  prompt: string,
  signal: AbortSignal,
): Promise<string> {
  const store = imageStoreOf(ctx)
  if (store === undefined) {
    throw new Error('附件服务未就绪，无法把图片发送给 3D 模型：请确认 AWBotDSH 客户端已完整启动后重试')
  }
  const attachment = await store.saveImage({ data: image.data, mediaType: image.mediaType })
  const message = {
    id: randomUUID(),
    role: 'user' as const,
    content: [
      { type: 'text' as const, text: prompt || '请根据这张图片生成 3D 模型' },
      { type: 'image' as const, attachment },
    ],
    source: { kind: 'user' as const },
  } as unknown as StreamMessage
  const config: CallConfig = { provider: picked.provider, model: picked.model, maxTokens: 16000 }
  const call = await ctx.llm.prepareCall(config, signal)
  let output = ''
  let finish: { readonly kind: string; readonly message?: unknown } | null = null
  for await (const chunk of call.stream({ ...call.config, messages: [systemMessage(SYSTEM_PROMPT), message], tools: [], signal })) {
    signal.throwIfAborted()
    if (chunk.type === 'text-delta') output += chunk.text
    if (chunk.type === 'finish') finish = chunk.reason
  }
  if (finish?.kind !== 'stop') {
    const detail = finish === null
      ? '流中断'
      : typeof finish.message === 'string' && finish.message ? finish.message : finish.kind
    throw new Error(`3D 模型调用未正常完成：${detail}`)
  }
  return output.trim()
}

/**
 * 生成并落盘一个 3D 模型。
 *
 * @param ctx - 宿主上下文（DSH 模型网关 + 附件服务）。
 * @param settings - 创作设置。
 * @param input - 输入图片、提示词、显式模型。
 * @param workspaceDir - 工作区根目录。
 * @returns 生成结果（成功时含项目内文件路径与预览地址）。
 */
export async function generateModel3d(
  ctx: Context,
  settings: DramaSettings | undefined,
  input: Generate3dInput,
  workspaceDir: string,
): Promise<Generate3dResult> {
  const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : ''
  if (!projectId) throw new Error('请提供项目 id')
  const resolved = resolveModel3d(ctx, settings, input.model)
  if (resolved === undefined) {
    return { ok: false, model: { provider: '', model: '' }, error: missingModel3dError() }
  }
  const model: Model3dRef = { provider: resolved.provider, model: resolved.model }
  const image = parseImageInput(input.imageBase64, input.mime)
  const signal = new AbortController().signal
  let reply = ''
  try {
    reply = await callGateway(ctx, resolved, image, (input.prompt ?? '').trim(), signal)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { ok: false, model, error: `调用 3D 模型失败：${reason}` }
  }
  const parsed = parseModel3dReply(reply)
  if (parsed === null) {
    return {
      ok: false,
      model,
      text: reply.slice(0, 2000),
      error: '3D 模型返回的内容里没有可识别的 3D 模型（需要 GLB base64、JSON 或下载 URL）：请确认所选模型支持「图片 → 3D」，或换一个模型后重试',
    }
  }
  let bytes: Uint8Array
  let format: Model3dFormat
  try {
    if (parsed.bytes) {
      bytes = parsed.bytes
      format = parsed.format
    } else if (parsed.url) {
      const downloaded = await downloadModel(parsed.url, signal)
      bytes = downloaded.bytes
      format = downloaded.format
    } else {
      throw new Error('模型输出没有可用的数据')
    }
  } catch (error) {
    return { ok: false, model, text: reply.slice(0, 2000), error: error instanceof Error ? error.message : String(error) }
  }
  const root = projectDir(workspaceDir, projectId)
  const dir = join(root, MODEL3D_DIR)
  if (!dir.startsWith(root + sep)) throw new Error('3D 模型保存路径越界')
  await mkdir(dir, { recursive: true })
  const file = `${MODEL3D_DIR}/img3d-${Date.now().toString(36)}.${format}`
  const absolute = join(root, file)
  await writeFile(absolute, bytes)
  const artifact: Model3dArtifact = {
    file,
    url: `/drama-media/${encodeURIComponent(projectId)}/${file}`,
    format,
    bytes: bytes.byteLength,
  }
  return { ok: true, model, artifact }
}
