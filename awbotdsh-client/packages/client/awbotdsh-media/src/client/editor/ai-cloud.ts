/**
 * 发布 AI 生成结果到项目资产库（浏览器侧）。
 *
 * - 绑定判定复用宿主状态（`/api/drama/state` 里的 `assetChannel`），不另立身份体系；
 * - 上传复用 `api/assets.ts#saveProjectAsset`（浏览器侧唯一的 fetch 出口在 `http.ts`），
 *   本模块不直接发请求，也不保存任何签名 URL；
 * - 资产名由内容哈希派生，重复发布同一份内容时先查资产库，命中即复用，保证幂等。
 *
 * 本模块只返回结果、不抛异常：不可用或失败都通过 `reason` 交还给界面。
 */
import { assetMediaUrl, fetchProjectAssetImages, saveProjectAsset } from '../api/assets.js'
import { isApiError } from '../api/errors.js'
import { fetchProjectOptions } from '../api/project.js'
import { fetchState } from '../api/state.js'
import { isRecord } from '../http.js'

/** 云端资产通道是否可用于发布。 */
export interface CloudAssetAvailability {
  available: boolean
  channel?: string
  detail?: string
}

/** 一次 AI 结果发布请求。 */
export interface AiCloudSaveInput {
  projectId?: string
  name: string
  mime: string
  blob: Blob
  tool: string
  prompt: string
  model?: string
}

/** 一次 AI 结果发布的结果；失败时 `reason` 可直接展示。 */
export interface AiCloudSaveResult {
  saved: boolean
  url?: string
  assetId?: string
  reason?: string
}

/** MIME → 扩展名；未列出的类型回退到原文件名的扩展名。 */
const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/ogg': '.ogg',
  'application/pdf': '.pdf',
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 失败原因：统一错误保留契约错误码，其余异常取 message。 */
function reasonOf(error: unknown): string {
  if (isApiError(error)) return `${error.code}: ${error.message}`
  return error instanceof Error ? error.message : String(error)
}

/** FNV-1a 32 位；仅在缺少 Web Crypto 的非安全上下文里作为稳定哈希兜底。 */
function fnvHex(bytes: Uint8Array, seed: number): string {
  let hash = seed >>> 0
  for (const byte of bytes) {
    hash ^= byte
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** 内容哈希（十六进制）：优先 SHA-256，无 Web Crypto 时用两路 FNV-1a 拼接。 */
async function contentHash(bytes: ArrayBuffer): Promise<string> {
  // 非安全上下文（http）里 crypto.subtle 实际为 undefined，类型声明却不可选：运行时探测后回退到 FNV-1a。
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- lib.dom 声明 subtle 必填，但非安全上下文运行时缺失
  const subtle = globalThis.crypto?.subtle
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- 同上：这里是运行时兜底而非类型收窄
  if (subtle !== undefined) {
    const digest = await subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  }
  const view = new Uint8Array(bytes)
  return fnvHex(view, 0x811c9dc5) + fnvHex(view, 0x9e3779b9)
}

/** 扩展名：MIME 表优先，其次原文件名的后缀。 */
function extensionOf(mime: string, fallbackName: string): string {
  const known = MIME_EXTENSIONS[mime.toLowerCase()]
  if (known !== undefined) return known
  const match = /\.[A-Za-z0-9]+$/.exec(fallbackName)
  return match === null ? '' : match[0].toLowerCase()
}

/** 内容哈希派生的资产名：同一份内容始终得到同一个名字。 */
async function assetNameOf(blob: Blob, mime: string, fallbackName: string): Promise<string> {
  return `ai-${await contentHash(await blob.arrayBuffer())}${extensionOf(mime, fallbackName)}`
}

/** 从宿主状态里读资产通道；字段缺失按未就绪处理。 */
function channelOf(state: unknown): { channel: string; ready: boolean; detail: string } {
  const assetChannel = isRecord(state) && isRecord(state.assetChannel) ? state.assetChannel : {}
  return {
    channel: textOf(assetChannel.channel),
    ready: assetChannel.ready === true,
    detail: textOf(assetChannel.detail),
  }
}

/**
 * 判断云端资产通道是否可用于发布。
 *
 * 与宿主同一规则：数字资产管理是唯一去向，只有它报告就绪才算可用；
 * 对象存储字段不再作为备选（它们的配置不改变这里的结论）。
 * 复用宿主状态接口，不新建身份体系；读取失败或字段不确定时返回
 * `available: false` 和可操作的 `detail`，不抛异常。
 */
export async function cloudAssetAvailability(): Promise<CloudAssetAvailability> {
  try {
    const { channel, ready, detail } = channelOf(await fetchState())
    const named = channel === '' ? {} : { channel }
    if (channel === 'platform' && ready) return { available: true, ...named }
    if (channel === 'platform') {
      return {
        available: false,
        ...named,
        detail: detail || '数字资产管理存储未就绪：请到「设置 → 应用设置 → 数字资产」检查配置，或在平台绑定后使用',
      }
    }
    return {
      available: false,
      ...named,
      detail: detail || '数字资产服务不可用：请在插件管理中启用 awbotdsh-api-link',
    }
  } catch (error) {
    return {
      available: false,
      detail: `无法读取云端资产状态（${reasonOf(error)}）：请确认 AWBotDSH 后端正在运行后重试`,
    }
  }
}

/**
 * 发布一次 AI 结果到项目资产库。
 *
 * 名称来自内容哈希，因此同一份内容重复发布会命中已有资产而不再上传；
 * 返回的 `url` 是同源项目内地址，签名 URL 既不返回也不保存。
 * 失败（含服务端错误码）通过 `reason` 返回，不抛异常。
 * @param input - 结果内容、展示名与来源信息。
 */
export async function publishAiResult(input: AiCloudSaveInput): Promise<AiCloudSaveResult> {
  try {
    const name = input.name.trim()
    if (!name) return { saved: false, reason: '缺少结果文件名，无法发布' }
    if (input.blob.size === 0) return { saved: false, reason: '结果内容为空，无法发布' }

    const availability = await cloudAssetAvailability()
    if (!availability.available) {
      return { saved: false, reason: availability.detail || '云端资产通道不可用' }
    }

    const projectId = input.projectId?.trim() || (await fetchProjectOptions())[0]?.id || ''
    if (!projectId) return { saved: false, reason: '请先创建或选择一个创作项目' }

    const assetName = await assetNameOf(input.blob, input.mime, name)
    const existing = (await fetchProjectAssetImages(projectId)).find(row => row.name === assetName)
    if (existing !== undefined) {
      return { saved: true, assetId: existing.id, url: assetMediaUrl(projectId, existing.relative) }
    }
    const saved = await saveProjectAsset(input.blob, assetName, projectId)
    return { saved: true, assetId: saved.id, url: assetMediaUrl(projectId, saved.relative) }
  } catch (error) {
    return { saved: false, reason: reasonOf(error) }
  }
}
