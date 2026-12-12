/**
 * 营销插件与媒体接口的桥：把分发平台编码映射到接口平台，并从上游原始结果里取互动数与账号候选。
 *
 * 上游字节未做跨平台统一，这里只按常见字段名取值：取不到就返回 null，不猜、不补造。
 */

export type MarketingMediaCode = 'xhs' | 'dy' | 'wx'

/** awbotdsh-api-link 通过 Cordis 服务暴露的调用面（只列本插件使用的部分）。 */
export interface MediaApiBridge {
  call(
    tool: string,
    platform: unknown,
    operation: unknown,
    args: Record<string, unknown>,
    billing: unknown,
    signal: AbortSignal,
  ): Promise<unknown>
  /** 文生图；接口能力插件未提供时可能缺失。 */
  imageGenerate?(
    input: { prompt: string; model?: string; size?: string; count?: number },
    signal: AbortSignal,
  ): Promise<{ model: string; images: Array<{ url?: string; path?: string }>; taskId?: string }>
  /** 图生图 / 局部重绘；接口能力插件未提供时可能缺失。 */
  imageEdit?(
    input: { images: string[]; prompt: string; maskPath?: string; model?: string; size?: string; count?: number },
    signal: AbortSignal,
  ): Promise<{ model: string; images: Array<{ url?: string; path?: string }>; taskId?: string }>
}

/** 媒体接口返回里本插件读取的字段。 */
export interface MediaReply {
  items?: Record<string, unknown>[]
  data?: unknown
  cost_note?: string
  empty_result?: boolean
}

/** 分发平台编码 → 媒体接口平台；只有这三家被接口覆盖。 */
const DISTRIBUTION_CODES: Record<string, MarketingMediaCode> = {
  xiaohongshu: 'xhs',
  douyin: 'dy',
  weixin: 'wx',
}

const NESTED_KEYS = ['note_card', 'noteCard', 'aweme_detail', 'article', 'user', 'author', 'stats', 'statistics', 'interact_info'] as const

const METRIC_KEYS = {
  views: ['view_count', 'play_count', 'read_count', 'read_num', 'views', 'play'],
  likes: ['liked_count', 'like_count', 'digg_count', 'likes', 'attitudes_count', 'praise_count'],
  comments: ['comment_count', 'comments_count', 'comment_num', 'comments'],
  shares: ['share_count', 'shared_count', 'forward_count', 'shares'],
} as const

/** 互动指标；缺失项为 null，调用方只覆盖拿到的字段。 */
export interface MediaMetrics {
  views: number | null
  likes: number | null
  comments: number | null
  shares: number | null
}

/** 达人候选。 */
export interface MediaAccountCandidate {
  platform: string
  platformLabel: string
  accountId: string
  name: string
  profileUrl: string
  sampleTitle: string
  /** verify=true 时由账号作品列表补齐；取不到的保持缺省。 */
  verification?: MediaAccountVerification
}

/** 账号作品核验：近期作品数、互动合计与样本标题。 */
export interface MediaAccountVerification {
  posts: number
  totalLikes: number
  totalComments: number
  latestAt: string
  samples: string[]
  warning: string
  costNote: string
}

export const MEDIA_PLATFORM_LABELS: Record<MarketingMediaCode, string> = {
  xhs: '小红书',
  dy: '抖音',
  wx: '微信公众号',
}

/** 分发平台编码是否被媒体接口覆盖；覆盖时返回接口平台代码。 */
export function mediaCodeOf(platformCode: string): MarketingMediaCode | null {
  return DISTRIBUTION_CODES[platformCode.trim().toLowerCase()] ?? null
}

/** 覆盖的分发平台编码列表，供面板与元信息使用。 */
export function mediaDistributionCodes(): string[] {
  return Object.keys(DISTRIBUTION_CODES)
}

function parseCount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value) : null
  if (typeof value !== 'string') return null
  const clean = value.replace(/[,，\s+]/g, '')
  const match = clean.match(/^(\d+(?:\.\d+)?)\s*(万|w|W|k|K|亿)?/)
  if (!match) return null
  const base = Number(match[1])
  if (!Number.isFinite(base)) return null
  const unit = match[2]
  const multiplier = unit === '万' || unit === 'w' || unit === 'W'
    ? 10_000
    : unit === '亿'
      ? 100_000_000
      : unit === 'k' || unit === 'K'
        ? 1000
        : 1
  return Math.round(base * multiplier)
}

/** 在对象里按字段名找第一个可解析数字；先查当前层，再查嵌套对象，最多 3 层。 */
export function pickNumber(source: unknown, keys: readonly string[], depth = 3): number | null {
  if (!source || typeof source !== 'object' || Array.isArray(source) || depth < 0) return null
  const record = source as Record<string, unknown>
  for (const key of keys) {
    const parsed = parseCount(record[key])
    if (parsed !== null) return parsed
  }
  if (depth === 0) return null
  for (const value of Object.values(record)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nested = pickNumber(value, keys, depth - 1)
      if (nested !== null) return nested
    }
  }
  return null
}

/** 从详情原始数据提取互动指标；取不到的保持 null。 */
export function extractMetrics(payload: unknown): MediaMetrics {
  const data = payload && typeof payload === 'object' && !Array.isArray(payload) && 'data' in payload
    ? (payload as { data?: unknown }).data
    : payload
  return {
    views: pickNumber(data, METRIC_KEYS.views),
    likes: pickNumber(data, METRIC_KEYS.likes),
    comments: pickNumber(data, METRIC_KEYS.comments),
    shares: pickNumber(data, METRIC_KEYS.shares),
  }
}

function flattenAccount(item: Record<string, unknown>, depth = 2): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...item }
  if (depth <= 0) return merged
  for (const key of NESTED_KEYS) {
    const value = item[key]
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const nested = flattenAccount(value as Record<string, unknown>, depth - 1)
    for (const [field, leaf] of Object.entries(nested)) {
      if (merged[field] === undefined) merged[field] = leaf
    }
  }
  return merged
}

function firstText(record: Record<string, unknown>, keys: readonly string[], max: number): string {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, max)
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}

/** 账号主页链接；公众号没有稳定的公开主页，留空而不是编造。 */
export function accountProfileUrl(code: MarketingMediaCode, accountId: string): string {
  if (!accountId) return ''
  if (code === 'xhs') return `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(accountId)}`
  if (code === 'dy') return `https://www.douyin.com/user/${encodeURIComponent(accountId)}`
  return ''
}

function itemsOf(reply: MediaReply): Record<string, unknown>[] {
  if (Array.isArray(reply.items)) return reply.items
  const data = reply.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []
  const bag = data as Record<string, unknown>
  for (const key of ['items', 'notes', 'aweme_list', 'articles', 'list']) {
    const value = bag[key]
    if (Array.isArray(value)) return value.filter(item => item !== null && typeof item === 'object') as Record<string, unknown>[]
  }
  return []
}

function normalizeTimestamp(value: unknown): string {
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
 * 从账号作品列表统计近期活跃度与互动合计；取不到的字段计 0，不猜。
 * @param reply - `media_account_posts` 的返回。
 * @param limit - 最多统计的作品数。
 * @returns 作品数、互动合计、最新发布时间、样本标题与成本说明。
 */
export function accountActivity(reply: MediaReply, limit = 10): MediaAccountVerification {
  const rows = itemsOf(reply).slice(0, Math.max(1, limit))
  let totalLikes = 0
  let totalComments = 0
  let latest = ''
  const samples: string[] = []
  for (const row of rows) {
    totalLikes += pickNumber(row, METRIC_KEYS.likes) ?? 0
    totalComments += pickNumber(row, METRIC_KEYS.comments) ?? 0
    const at = normalizeTimestamp(row.publish_time ?? row.create_time ?? row.published_at ?? row.date)
    if (at && at > latest) latest = at
    if (samples.length < 3) {
      const title = firstText(flattenAccount(row), ['title', 'display_title', 'desc', 'text', 'content', 'name'], 80)
      if (title) samples.push(title)
    }
  }
  return {
    posts: rows.length,
    totalLikes,
    totalComments,
    latestAt: latest,
    samples,
    warning: rows.length === 0 ? '账号作品列表为空，无法核验活跃度；未编造数据' : '',
    costNote: typeof reply.cost_note === 'string' ? reply.cost_note : '',
  }
}

/** 平台声量汇总：发帖数与互动合计，附高互动样本。 */
export interface VoiceSummary {
  posts: number
  totalLikes: number
  totalComments: number
  totalViews: number
  top: Array<{ title: string; url: string; likes: number; comments: number }>
}

/**
 * 汇总一次搜索结果作为平台声量；取不到的互动计 0，不猜。
 * @param reply - `media_search` 的返回。
 * @param code - 接口平台代码，用于补全缺失的内容链接。
 * @param limit - 高互动样本数。
 * @returns 发帖数、互动合计与按点赞排序的样本。
 */
export function voiceSummary(reply: MediaReply, code: MarketingMediaCode, limit = 5): VoiceSummary {
  const rows = itemsOf(reply).slice(0, 50)
  let totalLikes = 0
  let totalComments = 0
  let totalViews = 0
  const top: VoiceSummary['top'] = []
  for (const row of rows) {
    const flat = flattenAccount(row)
    const likes = pickNumber(flat, METRIC_KEYS.likes) ?? 0
    const comments = pickNumber(flat, METRIC_KEYS.comments) ?? 0
    totalLikes += likes
    totalComments += comments
    totalViews += pickNumber(flat, METRIC_KEYS.views) ?? 0
    const title = firstText(flat, ['title', 'display_title', 'desc', 'text', 'content', 'name'], 120)
    const id = firstText(flat, ['content_id', 'note_id', 'aweme_id', 'id'], 120)
    const url = firstText(flat, ['url', 'share_url', 'link'], 500) || (id && code === 'xhs'
      ? `https://www.xiaohongshu.com/explore/${encodeURIComponent(id)}`
      : id && code === 'dy'
        ? `https://www.douyin.com/video/${encodeURIComponent(id)}`
        : '')
    if (!title && !url) continue
    top.push({ title: title || url, url, likes, comments })
  }
  top.sort((left, right) => right.likes - left.likes)
  return { posts: rows.length, totalLikes, totalComments, totalViews, top: top.slice(0, limit) }
}

/**
 * 从搜索结果里取达人账号候选（按账号去重，保留首次出现）。
 * @param reply - `media_search` 的返回。
 * @param code - 接口平台代码。
 * @param limit - 最多返回的账号数。
 * @returns 账号候选；无账号 ID 的条目被跳过。
 */
export function accountCandidates(reply: MediaReply, code: MarketingMediaCode, limit: number): MediaAccountCandidate[] {
  const output: MediaAccountCandidate[] = []
  const seen = new Set<string>()
  for (const item of itemsOf(reply)) {
    if (output.length >= limit) break
    const flat = flattenAccount(item)
    const accountId = firstText(flat, ['account_id', 'user_id', 'sec_uid', 'sec_user_id', 'username', 'gh_id', 'gh_username'], 120)
    if (!accountId || seen.has(accountId)) continue
    seen.add(accountId)
    output.push({
      platform: code,
      platformLabel: MEDIA_PLATFORM_LABELS[code],
      accountId,
      name: firstText(flat, ['nickname', 'name', 'user_name', 'title'], 120) || accountId,
      profileUrl: firstText(flat, ['profile_url', 'homepage'], 500) || accountProfileUrl(code, accountId),
      sampleTitle: firstText(flat, ['title', 'display_title', 'desc', 'text', 'content'], 120),
    })
  }
  return output
}
