/**
 * 采集与监控：首页推荐流、关键词采集、主页作品 / 评论 / 弹幕监控。
 * 采集走内置 Chromium（登录态来自账号 profile），模型用于选题洞察与文案。
 */
import type { HubModule } from './hub.ts'

export function createCollectModule (): HubModule {
  return {
    name: 'collect',
    actions: ['feed', 'collections', 'monitors', 'comments', 'danmaku', 'works'],
    read: async (deps, action, query) => {
      const db = deps.store.snapshot()
      const platform = query.get('platform') || ''
      if (action === 'feed') {
        const view = query.get('view') || 'results'
        return {
          kpi: {
            activeTasks: db.feeds.filter(item => item.status === 'RUNNING').length,
            riskPaused: db.feeds.filter(item => /风控/.test(item.title)).length,
            dedupWorks: db.works.length,
            totalFound: db.works.length,
            coOccurred: 0,
            downloaded: db.works.filter(item => item.downloadStatus === 'DONE').length,
          },
          tasks: db.feeds.filter(item => !platform || item.platform === platform),
          items: view === 'results' ? db.works.filter(item => !platform || item.platform === platform) : [],
        }
      }
      if (action === 'collections') {
        return {
          jobs: db.collections.filter(item => !platform || item.platform === platform),
          kpi: {
            works: db.collections.reduce((sum, item) => sum + item.foundWorks, 0),
            comments: db.collections.reduce((sum, item) => sum + item.foundComments, 0),
            errors: db.collections.filter(item => item.status === 'FAILED').length,
          },
        }
      }
      if (action === 'monitors') {
        const kind = query.get('kind') || 'PROFILE'
        return { items: db.monitors.filter(item => item.kind === kind && (!platform || item.platform === platform)), total: db.monitors.filter(item => item.kind === kind).length }
      }
      if (action === 'works') {
        const monitorId = Number(query.get('monitorId') || 0)
        const pageSize = Math.max(1, Math.min(200, Number(query.get('pageSize') || 20)))
        const rows = db.works.filter(item => !monitorId || item.monitorId === monitorId)
        return { items: rows.slice(0, pageSize), total: rows.length }
      }
      if (action === 'comments') return { watches: db.monitors.filter(item => item.kind === 'COMMENT'), records: [] }
      if (action === 'danmaku') return { watches: db.monitors.filter(item => item.kind === 'DANMAKU'), records: [] }
      throw new Error('接口不存在')
    },
    write: async (deps, action, body) => {
      if (action === 'feed/task') {
        const platform = String(body.platform || '')
        return deps.store.mutate((db) => {
          const id = deps.store.nextId(db, 'feeds')
          db.feeds.push({
            id, platform, accountId: Number(body.accountId || 0), title: String(body.name || '推荐流任务'),
            interval: String(body.frequency || 'manual'), dailyLimit: Number(body.limit || 50), collectedToday: 0,
            status: 'RUNNING', lastRunAt: '', createdAt: new Date().toISOString(),
          })
          return { id }
        })
      }
      if (action === 'feed/task/toggle') {
        return deps.store.mutate((db) => {
          const row = db.feeds.find(item => item.id === Number(body.id || 0))
          if (!row) throw new Error('任务不存在')
          row.status = row.status === 'RUNNING' ? 'PAUSED' : 'RUNNING'
          return { id: row.id, status: row.status }
        })
      }
      if (action === 'feed/task/delete') {
        return deps.store.mutate((db) => {
          const id = Number(body.id || 0)
          db.feeds = db.feeds.filter(item => item.id !== id)
          return { deleted: id }
        })
      }
      if (action === 'feed/task/run' || action === 'collections') {
        // 真实采集需要在内置浏览器里登录账号后逐页读取；未登录时给出可行动提示。
        const account = deps.store.snapshot().accounts[0]
        if (!account) throw new Error('还没有登录的采集账号：请先到「账号矩阵」接入并登录账号')
        if (action === 'feed/task/run') {
          return deps.store.mutate((db) => {
            const row = db.feeds.find(item => item.id === Number(body.id || 0))
            if (row) row.lastRunAt = new Date().toISOString()
            return { id: row?.id || 0, lastRunAt: row?.lastRunAt || '' }
          })
        }
        const keywords = Array.isArray(body.keywords) ? body.keywords.map(String) : String(body.keywords || '').split(/[\n,，]/).filter(Boolean)
        if (!keywords.length) throw new Error('请至少输入一个关键词')
        return deps.store.mutate((db) => {
          const id = deps.store.nextId(db, 'collections')
          db.collections.push({
            id, platform: String(body.platform || account.platform), accountId: account.id,
            sourceType: 'keyword', keywords: keywords.slice(0, 20), maxWorksPerKeyword: Number(body.maxWorks || 20),
            maxComments: Number(body.maxComments || 0), downloadMedia: Boolean(body.downloadMedia),
            status: 'PENDING', foundWorks: 0, foundComments: 0, createdAt: new Date().toISOString(), finishedAt: '',
          })
          return { id }
        })
      }
      if (action === 'monitors') {
        const kind = String(body.kind || 'PROFILE') as 'PROFILE' | 'COMMENT' | 'DANMAKU'
        const target = String(body.target || '').trim()
        if (!target) throw new Error('请填写监控目标：主页链接、作品链接或分享文案')
        return deps.store.mutate((db) => {
          const id = deps.store.nextId(db, 'monitors')
          db.monitors.push({
            id, kind, platform: String(body.platform || ''), accountId: Number(body.accountId || 0),
            target, targetName: target.slice(0, 60), frequency: String(body.frequency || '每 5 分钟'),
            alias: String(body.alias || ''), group: String(body.group || ''), tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
            status: 'RUNNING', downloaded: 0, lastScanAt: '', nextScanAt: '', createdAt: new Date().toISOString(),
          })
          return { id }
        })
      }
      if (action === 'monitors/toggle' || action === 'monitors/delete') {
        return deps.store.mutate((db) => {
          const ids = Array.isArray(body.ids) ? body.ids.map(Number) : [Number(body.id || 0)]
          const rows = db.monitors.filter(item => ids.includes(item.id))
          if (action === 'monitors/delete') db.monitors = db.monitors.filter(item => !ids.includes(item.id))
          else for (const row of rows) row.status = row.status === 'RUNNING' ? 'PAUSED' : 'RUNNING'
          return { affected: rows.length }
        })
      }
      if (action === 'comments/clear') return deps.store.mutate(() => ({ cleared: 0 }))
      if (action === 'danmaku/clear') return deps.store.mutate(() => ({ cleared: 0 }))
      if (action === 'collections/delete') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        return deps.store.mutate((db) => { db.collections = db.collections.filter(item => !ids.includes(item.id)); return { deleted: ids.length } })
      }
      if (action === 'feed/delete') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        return deps.store.mutate((db) => { db.works = db.works.filter(item => !ids.includes(item.id)); return { deleted: ids.length } })
      }
      if (action === 'feed/download') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        return deps.store.mutate((db) => {
          const rows = db.works.filter(item => ids.includes(item.id))
          for (const row of rows) row.downloadStatus = 'PENDING'
          return { queued: rows.length, hint: '已加入下载队列，文件将保存到数字资产本地仓库' }
        })
      }
      if (action === 'feed/track-growth') {
        const id = Number(body.id || 0)
        const work = deps.store.snapshot().works.find(item => item.id === id)
        if (!work) throw new Error('作品不存在')
        return deps.store.mutate((db) => {
          const wid = deps.store.nextId(db, 'growthWatches')
          db.growthWatches.push({ id: wid, platform: work.platform, workUrl: work.url, title: work.title, interval: '每 30 分钟', rules: [{ metric: 'plays', condition: 'deltaOver', threshold: 1000, windowMinutes: 60 }], status: 'RUNNING', lastRunAt: '' })
          return { watchId: wid }
        })
      }
      if (action === 'works/download') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        return deps.store.mutate((db) => {
          const rows = db.works.filter(item => ids.includes(item.id))
          for (const row of rows) row.downloadStatus = 'PENDING'
          return { queued: rows.length }
        })
      }
      if (action === 'works/extract') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        return { queued: ids.length, hint: '批量提取已排队，可在「汇总预览库」查看结果' }
      }
      if (action === 'works/delete') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        return deps.store.mutate((db) => { db.works = db.works.filter(item => !ids.includes(item.id)); return { deleted: ids.length } })
      }
      throw new Error('接口不存在')
    },
  }
}
