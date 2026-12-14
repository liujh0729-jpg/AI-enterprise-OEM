/**
 * 项目资产库（Library 上下文）。
 *
 * 保存复用宿主既有的原始二进制上传（`/api/drama/asset-upload`，不收 multipart），
 * 列出复用 `/api/drama/assets` 并只保留图片行；编辑器不自己存文件。
 */
import { getJson, isRecord, postBinary } from '../http.js'
import { toApiError } from './errors.js'
import { API_PATHS, mediaPath } from './paths.js'
import type { AssetUploadRequest, ProjectAssetImage, SavedProjectAsset } from './dto.js'

const IMAGE_EXTENSION = /\.(png|jpe?g|webp|gif|avif|bmp|tiff?)$/i

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function basename(value: string): string {
  return value.split('/').pop() || value
}

/** 去掉前置 `/` 并统一分隔符，保证路径在各处读起来一致。 */
function normalizeRelative(value: unknown): string {
  return text(value).replace(/\\/g, '/').replace(/^\/+/, '')
}

/**
 * 构造一次原始二进制上传请求。
 *
 * 宿主读取 `x-file-name` 并流式写入，存储名由宿主自己派生，所以重复保存不会覆盖已有资产。
 * @param blob - 编码后的文档。
 * @param name - 展示文件名（含扩展名）。
 * @param projectId - 目标创作项目。
 * @param folderId - 项目内的可选资产目录。
 * @throws Error 缺少项目或文件名时（调用方输入问题，不是传输错误）。
 */
export function assetUploadRequest(
  blob: Blob,
  name: string,
  projectId: string,
  folderId = '',
): AssetUploadRequest {
  const id = projectId.trim()
  if (!id) throw new Error('请先选择项目')
  const fileName = name.trim()
  if (!fileName) throw new Error('请提供资产文件名')
  return {
    url: API_PATHS.assetUpload(id, folderId),
    init: {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/octet-stream',
        'x-file-name': encodeURIComponent(fileName),
      },
      body: blob,
    },
  }
}

/**
 * 保留 `/api/drama/assets` 里的图片行，按路径去重。
 * @param payload - 资产视图的响应体。
 * @returns 图片资产，保持宿主顺序。
 */
export function parseProjectAssetImages(payload: unknown): ProjectAssetImage[] {
  if (!isRecord(payload)) return []
  const seen = new Set<string>()
  const images: ProjectAssetImage[] = []
  const push = (raw: unknown, fallbackKind: string): void => {
    if (!isRecord(raw)) return
    const relative = normalizeRelative(raw.relative)
    if (!relative || seen.has(relative) || !IMAGE_EXTENSION.test(relative)) return
    seen.add(relative)
    images.push({
      id: text(raw.id) || relative,
      name: text(raw.name) || basename(relative),
      relative,
      kind: text(raw.kind) || fallbackKind,
    })
  }
  const library = isRecord(payload.library) ? payload.library : {}
  for (const entry of Array.isArray(library.entries) ? library.entries : []) push(entry, 'uploads')
  const media = isRecord(payload.media) ? payload.media : {}
  for (const key of ['portraits', 'scenes', 'frames'] as const) {
    const rows = Array.isArray(media[key]) ? media[key] : []
    for (const row of rows) push(row, key)
  }
  return images
}

/**
 * 读取一个项目里已有的图片资产。
 * @param projectId - 项目 ID；空 ID 直接返回空列表。
 * @throws ApiError 资产视图不可用时。
 */
export async function fetchProjectAssetImages(projectId: string): Promise<ProjectAssetImage[]> {
  const id = projectId.trim()
  if (!id) return []
  try {
    return parseProjectAssetImages(await getJson<unknown>(API_PATHS.assets(id)))
  } catch (error) {
    throw toApiError(error)
  }
}

/**
 * 把一个导出的文档保存进项目资产库。
 * @returns 已保存的资产，包含可展示的项目内相对路径。
 * @throws ApiError 上传失败或宿主返回缺少路径时。
 */
export async function saveProjectAsset(
  blob: Blob,
  name: string,
  projectId: string,
  folderId = '',
): Promise<SavedProjectAsset> {
  const request = assetUploadRequest(blob, name, projectId, folderId)
  let payload: unknown
  try {
    payload = await postBinary<unknown>(request.url, blob, request.init.headers as Record<string, string>)
  } catch (error) {
    throw toApiError(error)
  }
  const raw = isRecord(payload) ? payload : {}
  const entry = isRecord(raw.entry) ? raw.entry : {}
  const relative = normalizeRelative(entry.relative)
  if (!relative) throw new Error('资产保存失败：返回结果缺少资产路径')
  return {
    id: text(entry.id) || relative,
    name: text(entry.name) || name.trim(),
    relative,
    bytes: typeof raw.bytes === 'number' ? raw.bytes : 0,
    channel: text(raw.channel) || 'local',
  }
}

/** 项目内媒体的同源 URL。 */
export function assetMediaUrl(projectId: string, relative: string): string {
  return mediaPath(projectId, relative)
}

/**
 * 把一个媒体行解析成可直接加载的地址。
 *
 * 优先用绝对 URL（http/data/blob），其次用项目内相对路径拼同源媒体地址，
 * 最后原样返回宿主给的 URL；都没有时返回空串。
 * @param projectId - 相对路径所属项目。
 * @param item - 形如 `{ url?, relative? }` 的媒体行。
 */
export function mediaUrlOf(projectId: string, item: unknown): string {
  if (!isRecord(item)) return ''
  const url = typeof item.url === 'string' ? item.url : ''
  if (/^(https?:|data:|blob:)/i.test(url)) return url
  const relative = normalizeRelative(item.relative)
  if (relative) return mediaPath(projectId, relative)
  return url
}
