/**
 * Platform digital-asset operations: list, delete, probe storage and upload a
 * local file to get a public URL the model can read. Local/OSS/P2P sources
 * live in the sibling modules; this file owns the platform-backed source.
 */
import { openAsBlob } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { AccountStore } from '../account/store.ts'
import { recordOf, stringOf } from '../core/json.ts'
import { apiRoot } from '../core/platform-url.ts'

/**
 * 数字资产云资产能力，暴露给其它 Host 插件。
 *
 * - `upload` / `status`：平台数字资产台账（需要平台返回的资产 id 时用）；
 * - `uploadCloud` / `cloudStatus`：当前生效的云端资产来源（平台云资产或用户绑定的 OSS）。
 *   官方模型接口需要公网 URL 时，素材必须经这里上传换取公网地址。
 */
export interface PlatformAssetService {
  upload(input: { path: string; filename?: string; name?: string; type?: string }): Promise<{ id: number; url: string }>
  status(): Promise<{ storageReady: boolean; detail: string }>
  uploadCloud?(input: { path: string; filename?: string; name?: string; type?: string }): Promise<{
    source: string
    url: string
    id?: number
    key?: string
  }>
  cloudStatus?(): Promise<{ ready: boolean; detail: string; source: string }>
}

function assetKindOf(filename: string): 'image' | 'video' | 'audio' | 'file' {
  const ext = extname(filename).toLowerCase()
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(ext)) return 'image'
  if (['.mp4', '.mov', '.webm', '.mkv', '.avi'].includes(ext)) return 'video'
  if (['.mp3', '.wav', '.m4a', '.aac', '.flac', '.opus', '.ogg'].includes(ext)) return 'audio'
  return 'file'
}

export class PlatformAssetStore {
  constructor(private readonly account: AccountStore) {}

  /** Read one page of the platform digital-asset ledger. */
  async list(
    query: { page: number; pageSize: number; type?: string; keyword?: string },
  ): Promise<{ list: Array<Record<string, unknown>>; total: number }> {
    const search = new URLSearchParams({ page: String(query.page), pageSize: String(query.pageSize) })
    if (query.type) search.set('type', query.type)
    if (query.keyword) search.set('keyword', query.keyword)
    const payload = await this.account.call(`/enterprise/content/digital-assets?${search.toString()}`, { method: 'GET' })
    const data = recordOf(payload.data)
    const rows: unknown[] = Array.isArray(data.list) ? data.list : []
    return { list: rows.map(row => recordOf(row)), total: Number(data.total) || rows.length }
  }

  /** Delete one platform ledger row; the platform best-effort removes the OSS object. */
  async remove(id: number): Promise<void> {
    await this.account.call(`/enterprise/content/digital-assets/${String(id)}`, { method: 'DELETE' })
  }

  /** Probe whether cloud asset storage is ready without uploading anything. */
  async status(): Promise<{ storageReady: boolean; detail: string }> {
    const session = this.account.session()
    if (!session.baseUrl) return { storageReady: false, detail: '还没有绑定平台：请先在「设置 → 账号与余额」完成设备绑定' }
    if (!session.userToken) return { storageReady: false, detail: '平台登录已失效：请重新登录或完成设备绑定' }
    // Some deployments do not expose the status route; 404 means "assume usable".
    const payload = await this.account.call('/enterprise/content/digital-assets/status').catch((error: unknown): Record<string, unknown> | never => {
      const message = error instanceof Error ? error.message : String(error)
      if (/404|不存在/u.test(message)) return { data: { storageReady: true, detail: '该平台部署未提供存储状态接口，按可用处理' } }
      throw error
    })
    const data = recordOf(payload.data)
    return { storageReady: data.storageReady === true, detail: stringOf(data.detail) }
  }

  /** Upload a local file and return the public URL handed to the model. */
  async upload(input: { path: string; filename?: string; name?: string; type?: string }): Promise<{ id: number; url: string }> {
    const session = this.account.session()
    if (!session.baseUrl) throw new Error('还没有绑定平台：请先在「设置 → 账号与余额」完成设备绑定')
    if (!session.userToken) throw new Error('平台登录已失效：请重新登录或完成设备绑定后再上传素材')
    const filePath = stringOf(input.path).trim()
    if (!filePath) throw new Error('缺少要上传的本机文件')
    const filename = stringOf(input.filename) || basename(filePath)
    // 大文件（上限 1GB）用文件 Blob 流式发送，避免整份读进内存；旧环境不支持时退回 readFile。
    const blob = await openAsBlob(filePath).catch(async () => new Blob([new Uint8Array(await readFile(filePath))]))
    const form = new FormData()
    form.append('file', blob, filename)
    form.append('type', input.type || assetKindOf(filename))
    if (input.name) form.append('name', input.name)
    const response = await fetch(`${apiRoot(session.baseUrl)}/enterprise/content/digital-assets/upload`, {
      method: 'POST',
      headers: { authorization: `Bearer ${session.userToken}`, accept: 'application/json' },
      body: form,
      // 大文件（上限 1GB）上传耗时长，给 30 分钟超时。
      signal: AbortSignal.timeout(1_800_000),
    })
    const payload = recordOf(await response.json().catch((): null => null))
    const assetData = recordOf(payload.data)
    const assetUrl = stringOf(assetData.url)
    if (response.status === 401) {
      await this.account.invalidateProfile()
      throw new Error('平台配对已失效：请在「设置 → 账号与余额」重新完成设备绑定后再上传')
    }
    if (response.status === 413) {
      const platformMessage = stringOf(payload.message).trim()
      throw new Error(platformMessage
        ? `数字资产上传失败（HTTP 413）：${platformMessage}。文件超过平台上传上限（后端上限 1GB；若经 Nginx 反代，请管理员为 /api/backend/enterprise/content/digital-assets/upload 配置 client_max_body_size 1g）`
        : '数字资产上传失败（HTTP 413）：文件超过平台上传上限（后端上限 1GB；Nginx 默认只有 16m，请管理员为 /api/backend/enterprise/content/digital-assets/upload 配置 client_max_body_size 1g，或压缩文件后重试）')
    }
    if (!response.ok || payload.code !== 0 || !assetUrl) {
      throw new Error(stringOf(payload.message) || `数字资产上传失败（HTTP ${response.status}）：请确认平台数字资产存储已启用，或在「设置 → 账号与余额」重新配对`)
    }
    return { id: Number(assetData.id) || 0, url: assetUrl }
  }
}
