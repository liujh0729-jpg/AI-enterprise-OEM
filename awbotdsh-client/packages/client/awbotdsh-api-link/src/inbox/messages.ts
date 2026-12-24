/**
 * 全局消息小铃铛（Host 半）：把多个来源的消息聚成一份快照。
 *
 * 来源与身份：
 *  - 平台（设备绑定后）：`/enterprise/notifications/unread`，用平台会话令牌；其中
 *    `source=sns` 的行来自 AIworkin 社交（私信/好友等），按 externalId 回写已读。
 *  - AIPDD（用户另外绑定了 AIPDD API Key 时）：`/api/v1/notifications`，用该 Key；
 *    与 AIworkin 通知后端同一套接口（见后台 AiSocialNotificationsService）。
 *
 * 一个来源失败只把它自己的状态写成不可用，不拖垮其它来源，也不抛给铃铛。
 * 已读回写按消息 id 的前缀路由回原来源。
 */
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import type { Context } from '@deepseek-ai/cordis'
import { createHash, randomUUID } from 'node:crypto'
import { dshHome } from '../core/fs.ts'
import { maskSecret, readLinkProfile, type LinkProfile } from '../media-api/plaza.ts'
import type {
  MessageCenterItem,
  MessageCenterSnapshot,
  MessageCenterSourceState,
} from './types.ts'

const AIPDD_KEY_REF = 'AIPDD_API_KEY'
const READ_TIMEOUT_MS = 8_000
const MAX_ITEMS = 30
const PAGE_SIZE = 20

type Envelope<T> = { code: number; message: string; data: T | null }
type Json = Record<string, unknown>

function object(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Json : {}
}

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function emptyState(configured: boolean): MessageCenterSourceState {
  return { configured, available: false, unread: 0, error: '' }
}

/** 通知后端根：与 DSH 社交插件同一口径，可用 AIPDD_NOTIFY_BASE_URL 覆盖。 */
function notifyBase(): string {
  const raw = (process.env.AIPDD_NOTIFY_BASE_URL || process.env.AIWORKIN_BASE_URL || 'https://api.aiworkin.com').trim()
  return raw.replace(/\/+$/, '')
}

async function aipddKey(ctx: Context): Promise<string> {
  const value = await resolveCredentialRef(ctx, credentialRef(AIPDD_KEY_REF)).catch(() => '')
  return (value || '').trim()
}

async function getJson(url: string, headers: Record<string, string>): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, {
    headers: { accept: 'application/json', ...headers },
    cache: 'no-store',
    redirect: 'manual',
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  })
  const body: unknown = await response.json().catch(() => null)
  return { status: response.status, body }
}

/**
 * 消息链接归一为「可以真正打开」的地址：
 *  - 绝对 http(s) 地址原样保留；
 *  - 相对路径按来源根地址补全；
 *  - 其它协议（`qoder://`、`mailto:` 等）窗口里打开不了，视为无链接；
 *  - 空值、无法解析或带凭据的地址一律返回空串，界面据此不渲染打开按钮。
 */
function openableLink(raw: unknown, base: string): string {
  const value = text(raw).trim()
  if (!value) return ''
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^https?:\/\//i.test(value)) return ''
  try {
    const url = new URL(value, base ? `${base.replace(/\/+$/, '')}/` : undefined)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    if (url.username || url.password) return ''
    return url.toString()
  } catch {
    return ''
  }
}

/** 平台站内通知（含 AIworkin 社交通知）→ 统一消息项。 */
function platformItem(row: Json, base: string): MessageCenterItem | null {
  const source = text(row.source) === 'sns' ? 'aiworkin' as const : 'platform' as const
  const external = text(row.externalId)
  const id = source === 'aiworkin'
    ? external ? `aiworkin:${external}` : ''
    : `platform:${text(row.id)}`
  if (!id) return null
  return {
    id,
    source,
    category: text(row.category),
    categoryLabel: text(row.categoryLabel) || (source === 'aiworkin' ? 'AIworkin' : '平台'),
    level: text(row.level) || 'info',
    title: text(row.title),
    body: text(row.body),
    link: openableLink(row.link, base),
    read: row.read === true,
    createdAt: text(row.createdAt) || new Date().toISOString(),
  }
}

/** AIPDD 消息中心的通知 → 统一消息项（字段口径与 AIworkin 通知一致）。 */
function aipddItem(row: Json, base: string): MessageCenterItem | null {
  const id = text(row.id).trim()
  if (!id) return null
  const payload = object(row.payload)
  return {
    id: `aipdd:${id}`,
    source: 'aipdd',
    category: text(row.category ?? row.eventType ?? row.sourceType),
    categoryLabel: text(row.categoryLabel) || 'AIPDD',
    level: text(row.level ?? payload.level) || 'info',
    title: (text(row.title) || 'AIPDD 消息').slice(0, 200),
    body: text(row.content ?? row.body ?? payload.message ?? payload.summary).slice(0, 500),
    link: openableLink(row.link ?? row.actionTarget ?? row.url ?? payload.link, base),
    read: row.readAt != null || row.read === true,
    createdAt: text(row.createdAt) || new Date().toISOString(),
  }
}

interface SourceRead {
  items: MessageCenterItem[]
  state: MessageCenterSourceState
}

async function readPlatform(link: LinkProfile): Promise<SourceRead> {
  const state = emptyState(link.loggedIn)
  if (!link.loggedIn) return { items: [], state }
  try {
    const { status, body } = await getJson(
      `${link.baseUrl}/enterprise/notifications?page=1&pageSize=${PAGE_SIZE}`,
      { authorization: `Bearer ${link.userToken}` },
    )
    const envelope = object(body) as unknown as Envelope<Json>
    if (status === 401) {
      state.error = '平台登录已失效：请重新完成设备绑定'
      return { items: [], state }
    }
    if (status >= 300 || envelope.code !== 0) {
      state.error = text(envelope.message) || `平台返回 HTTP ${status}`
      return { items: [], state }
    }
    const list = Array.isArray(object(envelope.data).list) ? object(envelope.data).list as Json[] : []
    const items = list.map(row => platformItem(row, link.baseUrl)).filter((item): item is MessageCenterItem => item !== null)
    const unread = items.filter(item => !item.read).length
    state.available = true
    state.unread = unread
    return { items, state }
  } catch (error) {
    state.error = error instanceof Error ? error.message : '平台消息读取失败'
    return { items: [], state }
  }
}

async function readAipdd(ctx: Context): Promise<SourceRead> {
  const key = await aipddKey(ctx)
  const state = emptyState(Boolean(key))
  if (!key) return { items: [], state }
  const base = notifyBase()
  try {
    const { status, body } = await getJson(
      `${base}/api/v1/notifications?page=1&pageSize=${PAGE_SIZE}`,
      { authorization: `Bearer ${key}` },
    )
    const envelope = object(body) as unknown as Envelope<Json>
    if (status === 401 || status === 403) {
      state.error = 'AIPDD API Key 无效或已过期：请到「API 聚合设置」重新填写'
      return { items: [], state }
    }
    if (status >= 300 || envelope.code !== 0) {
      state.error = text(envelope.message) || `AIPDD 返回 HTTP ${status}`
      return { items: [], state }
    }
    const list = Array.isArray(object(envelope.data).list) ? object(envelope.data).list as Json[] : []
    const items = list.map(row => aipddItem(row, base)).filter((item): item is MessageCenterItem => item !== null)
    let unread = items.filter(item => !item.read).length
    try {
      const count = await getJson(`${base}/api/v1/notifications/unread-count`, { authorization: `Bearer ${key}` })
      const value = Number(object(object(count.body).data).count)
      if (Number.isFinite(value)) unread = value
    } catch {
      // 未读数单独失败时用当前页结果兜底。
    }
    state.available = true
    state.unread = unread
    return { items, state }
  } catch (error) {
    state.error = error instanceof Error ? error.message : 'AIPDD 消息读取失败'
    return { items: [], state }
  }
}

/**
 * 聚合两个来源的消息快照。
 *
 * AIworkin 消息可能经两条通道到达（平台转发的 sns 行、AIPDD 消息中心直连），
 * 按上游通知编号去重，保留 AIPDD 直连那条（它带完整已读回写路径）。
 * @param ctx - Host context，用于读取本机 AIPDD 凭据。
 * @returns 按时间倒序的消息窗口、总未读数与每个来源的状态。
 */
export async function readMessageCenter(ctx: Context): Promise<MessageCenterSnapshot> {
  const link = await readLinkProfile()
  const [platform, aipdd] = await Promise.all([readPlatform(link), readAipdd(ctx)])
  const direct = new Set(aipdd.items.map(item => item.id.slice('aipdd:'.length)))
  const platformItems = platform.items.filter(item =>
    item.source !== 'aiworkin' || !direct.has(item.id.slice('aiworkin:'.length).split(':').slice(1).join(':')))
  const items = [...platformItems, ...aipdd.items]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, MAX_ITEMS)
  const unread = platformItems.filter(item => !item.read).length + aipdd.state.unread
  return {
    fetchedAt: new Date().toISOString(),
    unread,
    items,
    sources: { platform: platform.state, aipdd: aipdd.state },
  }
}

async function post(url: string, headers: Record<string, string>): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { accept: 'application/json', ...headers },
    redirect: 'manual',
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  })
  const body: unknown = await response.json().catch(() => null)
  const envelope = object(body)
  if (response.status >= 300 || (envelope.code !== undefined && envelope.code !== 0)) {
    throw new Error(text(envelope.message) || `返回 HTTP ${response.status}`)
  }
}

/**
 * 写请求的幂等键：上游要求 `^[A-Za-z0-9_-]{16,100}$`。
 * 同一动作派生同一把键（`read_<id>` 等），重试不会重复写入；`read-all` 每次是新的批量动作，用随机键。
 */
function idempotencyKey(action: string): string {
  const digest = createHash('sha256').update(action).digest('hex').slice(0, 32)
  return `msg_${digest}`
}

/**
 * 按消息 id 的前缀路由回原来源标记已读。
 * @param ctx - Host context（AIPDD 来源需要凭据）。
 * @param id - 铃铛里的统一消息 id（platform: / aiworkin: / aipdd: 前缀）。
 */
export async function markMessageRead(ctx: Context, id: string): Promise<void> {
  const raw = id
  const split = raw.indexOf(':')
  const source = split > 0 ? raw.slice(0, split) : ''
  const rest = split > 0 ? raw.slice(split + 1) : ''
  if (!source || !rest) throw new Error('消息编号无效')
  const readHeaders = (action: string): Record<string, string> => ({ 'Idempotency-Key': idempotencyKey(action) })
  if (source === 'platform' || source === 'aiworkin') {
    const link = await readLinkProfile()
    if (!link.loggedIn) throw new Error('请先完成设备绑定')
    const headers = { authorization: `Bearer ${link.userToken}`, ...readHeaders(`read:${source}:${rest}`) }
    if (source === 'platform') await post(`${link.baseUrl}/enterprise/notifications/${encodeURIComponent(rest)}/read`, headers)
    else await post(`${link.baseUrl}/enterprise/notifications/sns/${encodeURIComponent(rest)}/read`, headers)
    return
  }
  if (source === 'aipdd') {
    const key = await aipddKey(ctx)
    if (!key) throw new Error('尚未绑定 AIPDD API Key')
    await post(`${notifyBase()}/api/v1/notifications/${encodeURIComponent(rest)}/read`, { authorization: `Bearer ${key}`, ...readHeaders(`read:aipdd:${rest}`) })
    return
  }
  throw new Error('消息编号无效')
}

/**
 * 全部已读：平台站内消息与 AIPDD 消息各自尽力标记，单来源失败不影响另一来源。
 * @param ctx - Host context（AIPDD 来源需要凭据）。
 * @returns 每个来源是否成功。
 */
export async function markAllMessagesRead(ctx: Context): Promise<{ platform: boolean; aipdd: boolean }> {
  const result = { platform: false, aipdd: false }
  // 全部已读是可重复执行的批量动作：每次点击是新动作，用一次性键，不能与上次的键相同。
  const fresh = (): Record<string, string> => ({ 'Idempotency-Key': `msg_${randomUUID().replace(/-/g, '')}` })
  const link = await readLinkProfile()
  if (link.loggedIn) {
    try {
      await post(`${link.baseUrl}/enterprise/notifications/read-all`, { authorization: `Bearer ${link.userToken}`, ...fresh() })
      result.platform = true
    } catch {
      result.platform = false
    }
  }
  const key = await aipddKey(ctx)
  if (key) {
    try {
      await post(`${notifyBase()}/api/v1/notifications/read-all`, { authorization: `Bearer ${key}`, ...fresh() })
      result.aipdd = true
    } catch {
      result.aipdd = false
    }
  }
  return result
}

/** 铃铛来源状态里给界面的 Key 掩码（只读展示，不含明文）。 */
export async function aipddKeyMask(ctx: Context): Promise<string> {
  const key = await aipddKey(ctx)
  return key ? maskSecret(key) : ''
}

/** link.json 所在目录，供测试隔离 DSH_HOME 使用。 */
export function linkHome(): string {
  return dshHome()
}
