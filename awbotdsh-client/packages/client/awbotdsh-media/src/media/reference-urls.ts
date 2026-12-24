/**
 * 参考素材地址解析：本机地址（`/drama-media/<项目>/<相对路径>`、`/drama-asset/<令牌>`、
 * 项目内相对路径）能直接读到本机文件；外部模型接口需要公网地址时，
 * 已有公网地址（台账 externalUrl 或 http(s) 地址）直接使用，
 * 本地素材才按通道自动上传换取公网地址。
 */
import { realpath, stat } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { createAssetToken, localAssetReachable, localAssetUrl, verifyAssetToken, LOCAL_PUBLIC_URL_REQUIRED } from '../assets/link.js'
import { attachExternal, listLibrary } from '../assets/library.js'
import { projectDir } from '../store.js'
import type { DramaSettings } from '../types.js'
import { platformAssetsReady, uploadAssetExternal } from './asset-oss.js'
import { uploadTosFile } from './tos.js'

export interface LocalReferenceFile {
  readonly projectId: string
  readonly relative: string
  readonly filePath: string
}

/** 外部模型可读取的地址：http(s) 或平台锁定的外部地址。 */
export function isPublicReferenceUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return ''
  }
}

function stripQuery(url: string): string {
  return url.split(/[?#]/)[0] || ''
}

/** 把参考地址解析到项目内相对路径；不是本机地址时返回 null。 */
export async function localReferenceTarget(
  url: string,
  defaultProjectId: string,
): Promise<{ projectId: string; relative: string } | null> {
  const raw = stripQuery((url || '').trim())
  if (!raw) return null
  if (isPublicReferenceUrl(raw)) return null
  if (raw.startsWith('/drama-asset/')) {
    const token = safeDecode(raw.slice('/drama-asset/'.length))
    if (!token) return null
    try {
      const link = await verifyAssetToken(token)
      return { projectId: link.projectId, relative: link.relative }
    } catch {
      return null
    }
  }
  if (raw.startsWith('/drama-media/')) {
    const parts = raw.slice('/drama-media/'.length).split('/').filter(Boolean).map(safeDecode)
    const projectId = parts.shift() || ''
    const relative = parts.join('/')
    if (!projectId || !relative) return null
    return { projectId, relative }
  }
  if (raw.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return null
  const relative = raw.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!relative || relative.split('/').some(part => part === '..')) return null
  return { projectId: defaultProjectId, relative }
}

/** 解析本机参考素材的绝对文件路径；文件不存在或越出项目目录时返回 null。 */
export async function localReferenceFile(
  workspaceDir: string,
  url: string,
  defaultProjectId: string,
): Promise<LocalReferenceFile | null> {
  const target = await localReferenceTarget(url, defaultProjectId)
  if (!target) return null
  try {
    const root = await realpath(projectDir(workspaceDir, target.projectId))
    const abs = await realpath(resolve(root, target.relative))
    if (abs !== root && !abs.startsWith(root + sep)) return null
    const info = await stat(abs)
    if (!info.isFile()) return null
    return { projectId: target.projectId, relative: target.relative, filePath: abs }
  } catch {
    return null
  }
}

/**
 * 解析一个参考地址为模型可读的公网地址。
 *
 * - `http(s)` 地址：直接返回；
 * - 本机素材且台账已有稳定公网地址（`externalUrl`）：直接返回该地址；
 * - 本机素材没有公网地址：平台数字资产就绪时自动上传，否则走 TOS 或本机公开地址直连；
 *   都没有时抛出可操作的缺地址错误。
 * @param ctx - 宿主上下文。
 * @param settings - 创作设置（通道与公开地址）。
 * @param workspaceDir - 工作区目录。
 * @param url - 参考地址（`/drama-media/...`、`/drama-asset/...` 或项目内相对路径）。
 * @param defaultProjectId - 相对路径所属项目。
 */
export async function resolvePublicReferenceUrl(
  ctx: Context,
  settings: DramaSettings,
  workspaceDir: string,
  url: string,
  defaultProjectId: string,
): Promise<string> {
  if (isPublicReferenceUrl(url)) return url
  const file = await localReferenceFile(workspaceDir, url, defaultProjectId)
  if (!file) throw new Error(`参考素材不存在或不是本机地址：${url.slice(0, 120)}`)
  const entry = (await listLibrary(workspaceDir, file.projectId)).entries.find(item => item.relative === file.relative)
  if (entry?.externalUrl && isPublicReferenceUrl(entry.externalUrl)) return entry.externalUrl
  if (await platformAssetsReady(ctx)) {
    const uploaded = await uploadAssetExternal(ctx, {
      filePath: file.filePath,
      projectId: file.projectId,
      relative: file.relative,
    })
    // 上传成功后写回台账：后续引用或「资产外链」直接复用稳定地址，不重复上传。
    if (entry) {
      await attachExternal(workspaceDir, file.projectId, file.relative, {
        url: uploaded.url,
        key: uploaded.key,
        channel: uploaded.channel,
        ttl: uploaded.ttl,
      }).catch(() => undefined)
    }
    return uploaded.url
  }
  if (settings.assetChannel === 'tos') {
    const uploaded = await uploadTosFile(ctx, settings, {
      filePath: file.filePath,
      projectId: file.projectId,
      relative: file.relative,
    })
    return uploaded.publicUrl || uploaded.url
  }
  if (localAssetReachable(settings.assetPublicBaseUrl)) {
    const link = await createAssetToken(file.projectId, file.relative)
    return localAssetUrl(settings.assetPublicBaseUrl, link.token)
  }
  throw new Error(LOCAL_PUBLIC_URL_REQUIRED)
}

/** 批量解析参考地址为公网地址（保持顺序、去重）。 */
export async function resolvePublicReferenceUrls(
  ctx: Context,
  settings: DramaSettings,
  workspaceDir: string,
  urls: readonly string[] | undefined,
  defaultProjectId: string,
): Promise<string[]> {
  const out: string[] = []
  for (const url of urls ?? []) {
    const resolved = await resolvePublicReferenceUrl(ctx, settings, workspaceDir, url, defaultProjectId)
    if (resolved && !out.includes(resolved)) out.push(resolved)
  }
  return out
}


