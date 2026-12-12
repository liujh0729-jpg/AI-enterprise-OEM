/**
 * 供需社交核验：用户显式给出平台与账号 ID 时，读取该账号的公开作品做活跃度参考。
 *
 * 不按名称自动匹配身份、不猜账号；只读、按次计费；结果是公开内容的参考数据。
 */

import { strOf } from './narrow.ts'

export type SocialPlatform = 'xhs' | 'dy' | 'wx'

export interface MediaApiBridge {
  call(tool: string, platform: unknown, operation: unknown, args: Record<string, unknown>, billing: unknown,
    signal: AbortSignal): Promise<unknown>
}

export interface MediaReply {
  items?: Record<string, unknown>[]
  data?: unknown
  cost_note?: string
}

export interface SocialProfile {
  platform: SocialPlatform
  platformLabel: string
  accountId: string
  profileUrl: string
  posts: number
  totalLikes: number
  totalComments: number
  latestAt: string
  samples: string[]
  notice: string
  warning: string
  costNote: string
}

const LABELS: Record<SocialPlatform, string> = { xhs: '小红书', dy: '抖音', wx: '微信公众号' }
const ALIASES: Record<string, SocialPlatform> = {
  xhs: 'xhs', xiaohongshu: 'xhs', '小红书': 'xhs',
  dy: 'dy', douyin: 'dy', '抖音': 'dy',
  wx: 'wx', weixin: 'wx', wechat: 'wx', '公众号': 'wx', '微信公众号': 'wx',
}

const METRIC_KEYS = {
  likes: ['liked_count', 'like_count', 'digg_count', 'likes', 'attitudes_count', 'praise_count'],
  comments: ['comment_count', 'comments_count', 'comment_num'],
} as const

export function socialPlatformOf(value: unknown): SocialPlatform | null {
  return ALIASES[strOf(value).trim().toLowerCase()] ?? null
}

function profileUrl(code: SocialPlatform, accountId: string): string {
  if (!accountId) return ''
  if (code === 'xhs') return `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(accountId)}`
  if (code === 'dy') return `https://www.douyin.com/user/${encodeURIComponent(accountId)}`
  return ''
}

function parseCount(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.round(value) : 0
  if (typeof value !== 'string') return 0
  const clean = value.replace(/[,，\s+]/g, '')
  const match = clean.match(/^(\d+(?:\.\d+)?)\s*(万|w|W|k|K|亿)?/)
  if (!match) return 0
  const base = Number(match[1])
  if (!Number.isFinite(base)) return 0
  const unit = match[2]
  const multiplier = unit === '万' || unit === 'w' || unit === 'W' ? 10_000 : unit === '亿' ? 100_000_000 : unit === 'k' || unit === 'K' ? 1000 : 1
  return Math.round(base * multiplier)
}

function pickNumber(source: unknown, keys: readonly string[], depth = 3): number {
  if (!source || typeof source !== 'object' || Array.isArray(source) || depth < 0) return 0
  const record = source as Record<string, unknown>
  for (const key of keys) {
    const parsed = parseCount(record[key])
    if (parsed) return parsed
  }
  if (depth === 0) return 0
  for (const value of Object.values(record)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nested = pickNumber(value, keys, depth - 1)
      if (nested) return nested
    }
  }
  return 0
}

function flatten(item: Record<string, unknown>, depth = 2): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...item }
  if (depth <= 0) return merged
  for (const key of ['note_card', 'noteCard', 'aweme_detail', 'article', 'user', 'author', 'stats', 'statistics', 'interact_info']) {
    const value = item[key]
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    for (const [field, leaf] of Object.entries(flatten(value as Record<string, unknown>, depth - 1))) {
      if (merged[field] === undefined) merged[field] = leaf
    }
  }
  return merged
}

function text(record: Record<string, unknown>, keys: readonly string[], max: number): string {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, max)
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}

function itemsOf(reply: MediaReply): Record<string, unknown>[] {
  if (Array.isArray(reply.items)) return reply.items
  const data = reply.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []
  for (const key of ['items', 'notes', 'aweme_list', 'articles', 'list']) {
    if (Array.isArray((data as Record<string, unknown>)[key])) {
      return ((data as Record<string, unknown>)[key] as unknown[]).filter(row => row && typeof row === 'object') as Record<string, unknown>[]
    }
  }
  return []
}

function timestamp(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const millis = value > 1e12 ? value : value * 1000
    const date = new Date(millis)
    return Number.isFinite(date.getTime()) ? date.toISOString() : ''
  }
  if (typeof value === 'string' && value.trim()) {
    const raw = value.trim()
    const millis = /^\d{10,13}$/.test(raw) ? Number(raw.length === 13 ? raw : Number(raw) * 1000) : Date.parse(raw.includes('T') ? raw : raw.replace(' ', 'T'))
    return Number.isFinite(millis) ? new Date(millis).toISOString() : ''
  }
  return ''
}

/**
 * 读取账号近期作品并汇总活跃度。
 * @param bridge - awbotdshMediaApi 服务。
 * @param input - 平台与用户显式提供的账号 ID。
 * @returns 账号主页、作品数、互动合计与样本；不按名称匹配身份。
 */
export async function socialProfile(bridge: MediaApiBridge | undefined, input: {
  platform: unknown
  accountId: unknown
  signal?: AbortSignal
}): Promise<SocialProfile> {
  const code = socialPlatformOf(input.platform)
  if (!code) throw new Error('platform 只接受 xhs / dy / wx')
  const accountId = strOf(input.accountId).trim()
  if (!accountId) throw new Error('请提供平台账号 ID（小红书 user_id / 抖音 sec_user_id / 公众号 gh_ username）；本工具不按名称猜账号')
  if (!bridge) {
    throw new Error('媒体接口不可用：请安装并启用「接口能力」插件（awbotdsh-api-link），'
      + '并在「设置 → 接口能力」确认平台已配对、开关已打开')
  }
  const reply = await bridge.call(
    'media_account_posts',
    code,
    'account_list',
    { account_id: accountId },
    undefined,
    input.signal ?? AbortSignal.timeout(90_000),
  ) as MediaReply | null
  const rows = itemsOf(reply ?? {}).slice(0, 20)
  let totalLikes = 0
  let totalComments = 0
  let latestAt = ''
  const samples: string[] = []
  for (const row of rows) {
    const flat = flatten(row)
    totalLikes += pickNumber(flat, METRIC_KEYS.likes)
    totalComments += pickNumber(flat, METRIC_KEYS.comments)
    const at = timestamp(flat.publish_time ?? flat.create_time ?? flat.published_at ?? flat.date)
    if (at && at > latestAt) latestAt = at
    if (samples.length < 3) {
      const title = text(flat, ['title', 'display_title', 'desc', 'text', 'content', 'name'], 80)
      if (title) samples.push(title)
    }
  }
  return {
    platform: code,
    platformLabel: LABELS[code],
    accountId,
    profileUrl: profileUrl(code, accountId),
    posts: rows.length,
    totalLikes,
    totalComments,
    latestAt,
    samples,
    notice: '只核验用户提供的账号 ID；公开作品统计不等于商业信誉或交付能力，合作前仍需人工尽调。',
    warning: rows.length === 0 ? '账号作品为空或不可见，未编造活跃度数据' : '',
    costNote: typeof reply?.cost_note === 'string' ? reply.cost_note : '',
  }
}
