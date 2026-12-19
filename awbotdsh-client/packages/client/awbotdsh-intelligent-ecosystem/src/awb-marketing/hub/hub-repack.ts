/**
 * 重打包 / 再发布：把已发布的作品重新打包成新草稿（改标题、换账号、换平台）
 * 并重新入队，或跨平台转发。
 *
 * 移植自 CreatorHub 的「跨平台转发」与 AiToEarn 的「已发布内容再编辑」：
 * 只做数据搬运与入队，真正发送仍由发布引擎在内置浏览器里执行。
 */
import type { HubModule } from './hub.ts'
import type { HubDraft, HubPublishTask } from './hub-store.ts'

export interface RepackInput { sourceId: number; accountIds?: number[]; title?: string; platform?: string }

export function createRepackModule (): HubModule {
  return {
    name: 'repack',
    actions: ['repack'],
    read: async (deps, action) => {
      if (action !== 'repack') throw new Error('接口不存在')
      const db = deps.store.snapshot()
      return {
        candidates: db.publishes.filter(item => item.status === 'DONE').slice(-100).reverse(),
        drafts: db.drafts.slice(-100).reverse(),
      }
    },
    write: async (deps, action, body) => {
      if (action === 'repack/from-publish' || action === 'repack/from-draft') {
        const sourceId = Number(body.sourceId || 0)
        const db = deps.store.snapshot()
        const source: HubPublishTask | HubDraft | undefined = action === 'repack/from-publish'
          ? db.publishes.find(item => item.id === sourceId)
          : db.drafts.find(item => item.id === sourceId)
        if (!source) throw new Error('来源不存在：请选择已发布的作品或草稿')
        const title = String(body.title || ('title' in source ? source.title : '')).slice(0, 200)
        const platform = String(body.platform || ('platform' in source ? source.platform : ''))
        const accountIds = Array.isArray(body.accountIds) && body.accountIds.length
          ? body.accountIds.map(Number)
          : ('accountIds' in source ? source.accountIds : [])
        return deps.store.mutate((state) => {
          const id = deps.store.nextId(state, 'publishes')
          state.publishes.push({
            id, platform, accountIds, title, body: 'body' in source ? source.body : (source.desc || ''),
            topics: 'topics' in source ? source.topics : [], media: 'media' in source ? source.media : (source.mediaIds || []).map(String),
            cover: 'cover' in source ? source.cover : '', mode: 'LOCAL_DRAFT', status: 'DRAFT', scheduledAt: '', error: '', resultUrl: '',
            createdAt: new Date().toISOString(),
          })
          return { id, status: 'DRAFT' }
        })
      }
      if (action === 'repack/requeue') {
        const id = Number(body.id || 0)
        return deps.store.mutate((db) => {
          const row = db.publishes.find(item => item.id === id)
          if (!row) throw new Error('草稿不存在')
          row.status = 'QUEUED'
          const qid = deps.store.nextId(db, 'queueTasks')
          db.queueTasks.push({ id: qid, kind: '内容发布', platform: row.platform, accountId: row.accountIds[0] || 0, label: row.title.slice(0, 40), detail: '重打包发布', status: 'WAITING', progress: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
          return { id, queueId: qid }
        })
      }
      throw new Error('接口不存在')
    },
  }
}
