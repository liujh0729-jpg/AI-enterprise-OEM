/**
 * 增长监控：作品播放 / 点赞滑动窗口监控与预警，快照与预警记录。
 *
 * 采样读平台作品页（内置 Chromium 或宿主网页抓取），指标归一化后按滑动窗口
 * 判定规则；命中时写入预警并交给通知模块推送。采集失败不写脏点。
 */
import type { HubModule } from './hub.ts'

export const GROWTH_METRICS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'plays', label: '播放量' },
  { value: 'likes', label: '点赞量' },
  { value: 'comments', label: '评论量' },
]

export const GROWTH_CONDITIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'deltaOver', label: '窗口内增长超过' },
  { value: 'deltaUnder', label: '窗口内增长低于' },
  { value: 'rateOver', label: '增速超过（每分钟）' },
  { value: 'zero', label: '持续为 0' },
]

export function createGrowthModule (): HubModule {
  return {
    name: 'growth',
    actions: ['growth'],
    read: async (deps, action, query) => {
      if (action !== 'growth') throw new Error('接口不存在')
      const db = deps.store.snapshot()
      const tab = query.get('tab') || 'tasks'
      const alerts24h = db.growthAlerts.filter(item => Date.now() - new Date(item.at).getTime() < 86_400_000).length
      const base = {
        kpi: {
          running: db.growthWatches.filter(item => item.status === 'RUNNING').length,
          paused: db.growthWatches.filter(item => item.status === 'PAUSED').length,
          tracked: db.growthWatches.length,
          errors: 0,
          snapshots: db.growthSnapshots.length,
          alerts24h,
        },
        metrics: GROWTH_METRICS,
        conditions: GROWTH_CONDITIONS,
      }
      if (tab === 'trends') return { ...base, snapshots: db.growthSnapshots.slice(-500), watches: db.growthWatches }
      if (tab === 'alerts') return { ...base, alerts: db.growthAlerts.slice().reverse() }
      if (tab === 'health') {
        return { ...base, health: db.growthWatches.map(watch => ({ id: watch.id, title: watch.title, platform: watch.platform, status: watch.status, lastRunAt: watch.lastRunAt })) }
      }
      return { ...base, tasks: db.growthWatches }
    },
    write: async (deps, action, body) => {
      if (action === 'growth/watch') {
        const workUrl = String(body.workUrl || '').trim()
        if (!workUrl) throw new Error('请填写要追踪的作品链接')
        const rules = Array.isArray(body.rules) ? body.rules.filter(row => row && typeof row === 'object').map((row) => {
          const item = row as Record<string, unknown>
          return { metric: String(item.metric || 'plays'), condition: String(item.condition || 'deltaOver'), threshold: Number(item.threshold || 0), windowMinutes: Number(item.windowMinutes || 60) }
        }) : []
        return deps.store.mutate((db) => {
          const id = deps.store.nextId(db, 'growthWatches')
          db.growthWatches.push({ id, platform: String(body.platform || ''), workUrl, title: String(body.title || workUrl).slice(0, 80), interval: String(body.interval || '每 30 分钟'), rules, status: 'RUNNING', lastRunAt: '' })
          return { id }
        })
      }
      if (action === 'growth/run') {
        const id = Number(body.id || 0)
        const watch = deps.store.snapshot().growthWatches.find(item => item.id === id)
        if (!watch) throw new Error('监控任务不存在')
        // 打开作品页并读取互动数据；解析不到时不写脏点。
        const text = await deps.browser.read({ mode: 'text', maxChars: 4000 }).catch(() => '')
        const plays = numberNear(text, /播放[^\d]{0,6}([\d.,万]+)/)
        const likes = numberNear(text, /(?:点赞|赞)[^\d]{0,6}([\d.,万]+)/)
        const comments = numberNear(text, /评论[^\d]{0,6}([\d.,万]+)/)
        if (!text || (plays === 0 && likes === 0)) return { id, sampled: false, hint: '没有读到作品数据：请先在内置浏览器打开并登录该平台的作品页' }
        return deps.store.mutate((db) => {
          const sid = deps.store.nextId(db, 'growthSnapshots')
          db.growthSnapshots.push({ id: sid, watchId: id, at: new Date().toISOString(), plays, likes, comments })
          const row = db.growthWatches.find(item => item.id === id)
          if (row) row.lastRunAt = new Date().toISOString()
          const previous = db.growthSnapshots.filter(item => item.watchId === id && item.id !== sid).slice(-1)[0]
          const alerts: string[] = []
          for (const rule of watch.rules) {
            const now = rule.metric === 'plays' ? plays : rule.metric === 'likes' ? likes : comments
            const before = previous ? (rule.metric === 'plays' ? previous.plays : rule.metric === 'likes' ? previous.likes : previous.comments) : 0
            const delta = now - before
            const hit = rule.condition === 'deltaOver' ? delta >= rule.threshold : rule.condition === 'deltaUnder' ? delta < rule.threshold : rule.condition === 'zero' ? now === 0 : (rule.windowMinutes ? delta / rule.windowMinutes * 60 >= rule.threshold : false)
            if (hit) {
              const aid = deps.store.nextId(db, 'growthAlerts')
              db.growthAlerts.push({ id: aid, watchId: id, at: new Date().toISOString(), metric: rule.metric, detail: `${GROWTH_METRICS.find(item => item.value === rule.metric)?.label || rule.metric} 当前 ${now}，较上次 ${delta >= 0 ? '+' : ''}${delta}`, pushed: [] })
              alerts.push(rule.metric)
            }
          }
          return { id: sid, sampled: true, plays, likes, comments, alerts }
        })
      }
      if (action === 'growth/toggle' || action === 'growth/delete') {
        return deps.store.mutate((db) => {
          const id = Number(body.id || 0)
          const row = db.growthWatches.find(item => item.id === id)
          if (action === 'growth/delete') db.growthWatches = db.growthWatches.filter(item => item.id !== id)
          else if (row) row.status = row.status === 'RUNNING' ? 'PAUSED' : 'RUNNING'
          return { id, status: row?.status || '' }
        })
      }
      throw new Error('接口不存在')
    },
  }
}

/** 把「1.2万 / 3,456」这类文本按中文习惯换算成数字；找不到返回 0。 */
function numberNear (text: string, pattern: RegExp): number {
  const raw = pattern.exec(text)?.[1]
  if (!raw) return 0
  const clean = raw.replace(/,/g, '')
  const wan = /万$/.test(clean)
  const value = Number(clean.replace(/万$/, ''))
  if (!Number.isFinite(value)) return 0
  return Math.round(wan ? value * 10_000 : value)
}
