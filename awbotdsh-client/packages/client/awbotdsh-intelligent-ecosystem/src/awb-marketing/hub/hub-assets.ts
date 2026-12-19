/**
 * 媒体与素材：文件写入「数字资产本地仓库」，本地库只存索引（含 sha256 去重）。
 *
 * 移植自 AiToEarn 的 media.service.ts / storage-provider.ts，存储改为
 * HubDeps.saveAsset（awbotdsh-api-link 的资产服务）。
 */
import { createHash } from 'node:crypto'
import type { HubModule } from './hub.ts'
import type { HubMediaAsset } from './hub-store.ts'

/** 单文件大小上限（解码后字节）。 */
export const ASSET_MAX_BYTES = 50 * 1024 * 1024

export function kindOf (mime: string): HubMediaAsset['kind'] {
  if (/^video\//.test(mime)) return 'VIDEO'
  if (/^image\//.test(mime)) return 'IMAGE'
  if (/^audio\//.test(mime)) return 'AUDIO'
  return 'TEXT'
}

export function sha256Of (bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** 安全文件名：去掉路径分隔符与控制字符。 */
export function safeFileName (name: string): string {
  return String(name || 'asset').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').slice(0, 80) || 'asset'
}

export function createAssetsModule (): HubModule {
  return {
    name: 'assets',
    actions: ['assets'],
    read: async (deps, action, query) => {
      if (action !== 'assets') throw new Error('接口不存在')
      const db = deps.store.snapshot()
      const groupId = Number(query.get('groupId') || 0)
      const kind = query.get('kind') || ''
      const keyword = (query.get('keyword') || '').toLowerCase()
      return {
        items: db.mediaAssets.filter(item =>
          (!groupId || item.groupId === groupId)
          && (!kind || item.kind === kind)
          && (!keyword || item.name.toLowerCase().indexOf(keyword) >= 0)),
        groups: db.draftGroups,
      }
    },
    write: async (deps, action, body) => {
      if (action === 'assets/upload') {
        const base64 = String(body.base64 || '')
        if (!base64) throw new Error('没有收到文件内容：请重新选择文件')
        const bytes = new Uint8Array(Buffer.from(base64, 'base64'))
        if (bytes.length > ASSET_MAX_BYTES) throw new Error('文件超过 50MB 上限：请压缩后再上传')
        const mime = String(body.mime || 'application/octet-stream')
        const name = safeFileName(String(body.name || 'asset'))
        const sha256 = sha256Of(bytes)
        const existing = deps.store.snapshot().mediaAssets.find(item => item.sha256 === sha256)
        if (existing) return { asset: existing, deduped: true }
        if (!(await deps.assetRoot().catch(() => ''))) throw new Error('请先到数字资产设置里选择本地仓库目录，再上传素材')
        const path = await deps.saveAsset(name, bytes)
        return deps.store.mutate((db) => {
          const row: HubMediaAsset = {
            id: deps.store.nextId(db, 'mediaAssets'),
            name, path, mime, size: bytes.length, kind: kindOf(mime), sha256,
            groupId: Number(body.groupId || 0), createdAt: new Date().toISOString(),
          }
          db.mediaAssets.push(row)
          return { asset: row, deduped: false }
        })
      }
      if (action === 'assets/delete') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : [Number(body.id || 0)]
        return deps.store.mutate((db) => {
          const before = db.mediaAssets.length
          db.mediaAssets = db.mediaAssets.filter(item => !ids.includes(item.id))
          return { deleted: before - db.mediaAssets.length }
        })
      }
      if (action === 'assets/group/save') {
        const name = String(body.name || '').trim()
        if (!name) throw new Error('请填写分组名称')
        return deps.store.mutate((db) => {
          const existing = body.id ? db.draftGroups.find(item => item.id === Number(body.id)) : undefined
          if (existing) {
            existing.name = name
            existing.description = String(body.description || existing.description)
            return existing
          }
          const row = { id: deps.store.nextId(db, 'draftGroups'), name, description: String(body.description || ''), createdAt: new Date().toISOString() }
          db.draftGroups.push(row)
          return row
        })
      }
      if (action === 'assets/group/delete') {
        const id = Number(body.id || 0)
        return deps.store.mutate((db) => {
          if (db.mediaAssets.some(item => item.groupId === id)) throw new Error('该分组下还有素材：请先移动或删除')
          db.draftGroups = db.draftGroups.filter(item => item.id !== id)
          return { deleted: id }
        })
      }
      throw new Error('接口不存在')
    },
  }
}
