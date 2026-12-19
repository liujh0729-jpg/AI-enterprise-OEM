/**
 * 通知渠道：飞书 / 钉钉 / Bark / Telegram / 通用 Webhook 推送与投递记录。
 *
 * Webhook 地址与密钥只存宿主凭据服务（这里只留引用名）；推送走统一出站出口
 * （全局 fetch，经网络策略）。投递结果写本地库 notifications。
 */
import type { HubDeps, HubModule } from './hub.ts'

export interface NotifyChannel {
  id: number
  kind: 'feishu' | 'dingtalk' | 'bark' | 'telegram' | 'webhook'
  note: string
  events: string[]
  status: string
  lastAt: string
  lastResult: string
}

export const NOTIFY_KINDS: ReadonlyArray<{ key: NotifyChannel['kind']; label: string; fields: string[] }> = [
  { key: 'feishu', label: '飞书机器人（交互卡片 / 签名 / Lark）', fields: ['webhook', 'secret', 'lark'] },
  { key: 'dingtalk', label: '钉钉机器人（Markdown / 加签 / @人）', fields: ['webhook', 'secret', 'at'] },
  { key: 'bark', label: 'Bark（iOS / macOS 即时推送）', fields: ['server', 'deviceKey'] },
  { key: 'telegram', label: 'Telegram（Bot / 群组话题 / 代理）', fields: ['token', 'chatId', 'threadId'] },
  { key: 'webhook', label: '通用 Webhook', fields: ['url', 'secret'] },
]

export const NOTIFY_EVENTS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'monitor.new_work', label: '主页新作品' },
  { key: 'monitor.new_comment', label: '新评论提醒' },
  { key: 'monitor.new_danmaku', label: '新弹幕提醒' },
  { key: 'publish.completed', label: '发布成功·存草稿' },
  { key: 'publish.failed', label: '发布失败·待确认' },
  { key: 'account.invalid', label: '账号登录失效' },
  { key: 'work.health_alert', label: '作品异常·0播告警' },
  { key: 'test', label: '测试通知' },
]

export interface NotifyBridge {
  deliver: (channel: Record<string, unknown>, event: string, content: string) => Promise<{ ok: boolean; elapsedMs: number; error?: string }>
}

export function createNotifyModule (bridge: NotifyBridge): HubModule {
  return {
    name: 'notify',
    actions: ['notify'],
    read: async (deps, action) => {
      if (action === 'notify') {
        const db = deps.store.snapshot()
        return { kinds: NOTIFY_KINDS, events: NOTIFY_EVENTS, records: db.notifications.slice(-50).reverse(), webhooks: db.webhooks }
      }
      throw new Error('接口不存在')
    },
    write: async (deps, action, body) => {
      const channel = (body.channel ?? {}) as Record<string, unknown>
      if (action === 'notify/test') {
        const event = String(body.event || 'test')
        const outcome = await bridge.deliver(channel, event, String(body.content || 'AWBotDSH 测试通知'))
        await record(deps, String(channel.kind || 'webhook'), event, String(body.content || '测试通知'), outcome)
        if (!outcome.ok) throw new Error(outcome.error || '推送失败：请检查渠道配置')
        return outcome
      }
      if (action === 'notify/send') {
        const event = String(body.event || '')
        const outcome = await bridge.deliver(channel, event, String(body.content || ''))
        return record(deps, String(channel.kind || 'webhook'), event, String(body.content || ''), outcome)
      }
      if (action === 'notify/clear') {
        return deps.store.mutate((db) => { const count = db.notifications.length; db.notifications = []; return { cleared: count } })
      }
      if (action === 'notify/webhook/save') {
        const name = String(body.name || '').trim()
        const url = String(body.url || '').trim()
        if (!name || !url) throw new Error('请填写订阅名称与接收地址')
        return deps.store.mutate((db) => {
          const existing = body.id ? db.webhooks.find(item => item.id === Number(body.id)) : undefined
          const events = Array.isArray(body.events) ? body.events.map(String) : []
          if (existing) {
            existing.name = name
            existing.url = url
            existing.events = events
            existing.enabled = body.enabled !== false
            return existing
          }
          const row = {
            id: deps.store.nextId(db, 'webhooks'), name, url, events,
            secretRef: String(body.secretRef || ''), enabled: body.enabled !== false, lastStatus: '', lastAt: '',
          }
          db.webhooks.push(row)
          return row
        })
      }
      if (action === 'notify/webhook/delete') {
        const id = Number(body.id || 0)
        return deps.store.mutate((db) => { db.webhooks = db.webhooks.filter(item => item.id !== id); return { deleted: id } })
      }
      if (action === 'notify/webhook/test') {
        const row = deps.store.snapshot().webhooks.find(item => item.id === Number(body.id || 0))
        if (!row) throw new Error('订阅不存在')
        const outcome = await bridge.deliver({ kind: 'webhook', url: row.url, secret: row.secretRef }, 'test', 'Webhook 测试投递')
        return deps.store.mutate((db) => {
          const target = db.webhooks.find(item => item.id === row.id)
          if (target) {
            target.lastStatus = outcome.ok ? '已投递' : '投递失败'
            target.lastAt = new Date().toISOString()
          }
          return outcome
        })
      }
      throw new Error('接口不存在')
    },
  }
}

async function record (deps: HubDeps, channel: string, event: string, content: string, outcome: { ok: boolean; elapsedMs: number; error?: string }): Promise<unknown> {
  return deps.store.mutate((db) => {
    const id = deps.store.nextId(db, 'notifications')
    db.notifications.push({ id, channel, event, content: content.slice(0, 500), ok: outcome.ok, elapsedMs: outcome.elapsedMs, at: new Date().toISOString() })
    return { id, ...outcome }
  })
}
