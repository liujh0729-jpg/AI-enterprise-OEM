/**
 * 社媒搜索源的媒体接口通道：把 awbotdsh-api-link 的 `media_search` 结果归一成本机采集行。
 *
 * 只在用户显式开启后使用；接口按次计费，空结果与翻页各计一次。上游条目字段未做跨平台统一，
 * 这里只按常见字段名取值，取不到就留空，不猜数字。接口不可用时由调用方回落到网页搜索。
 */
import { COLLECTION_LIMITS } from './constants.ts'
import { normalizeContentRow, parseCount, type CollectedContent } from './collect.ts'

export type MediaPlatformCode = 'xhs' | 'dy' | 'wx'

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
}

/** `media_search` 返回里本插件读取的字段。 */
export interface MediaSearchReply {
  items?: Record<string, unknown>[]
  cost_note?: string
  empty_result?: boolean
}

const PLATFORM_CODES: Record<string, MediaPlatformCode> = {
  xiaohongshu: 'xhs',
  xhs: 'xhs',
  '小红书': 'xhs',
  douyin: 'dy',
  dy: 'dy',
  '抖音': 'dy',
  weixin: 'wx',
  wx: 'wx',
  wechat: 'wx',
  '微信公众号': 'wx',
  '公众号': 'wx',
}

const METRIC_KEYS = {
  likes: ['liked_count', 'like_count', 'digg_count', 'likes', 'attitudes_count', 'praise_count'],
  comments: ['comment_count', 'comments_count', 'comments'],
  shares: ['share_count', 'shared_count', 'forward_count', 'shares'],
  views: ['view_count', 'play_count', 'read_count', 'read_num', 'views', 'play'],
} as const

const NESTED_KEYS = ['note_card', 'noteCard', 'aweme_detail', 'article', 'user', 'author', 'stats', 'statistics', 'interact_info'] as const

/** 平台键或中文名 → 媒体接口平台代码；非三平台返回 null。 */
export function mediaPlatformOf(platform: string): MediaPlatformCode | null {
  return PLATFORM_CODES[platform.trim().toLowerCase()] ?? null
}

/** 平台代码 → 内容详情链接；公众号文章本身带 url，不在这里拼。 */
export function mediaContentUrl(code: MediaPlatformCode, id: string): string {
  if (!id) return ''
  if (code === 'xhs') return `https://www.xiaohongshu.com/explore/${encodeURIComponent(id)}`
  if (code === 'dy') return `https://www.douyin.com/video/${encodeURIComponent(id)}`
  return ''
}

/** 在对象里按字段名找第一个可解析数字；先查当前层，再查嵌套对象，最多 3 层。 */
export function pickMetric(source: unknown, keys: readonly string[], depth = 3): number | null {
  if (!source || typeof source !== 'object' || Array.isArray(source) || depth < 0) return null
  const record = source as Record<string, unknown>
  for (const key of keys) {
    const parsed = parseMetric(record[key])
    if (parsed !== null) return parsed
  }
  if (depth === 0) return null
  for (const value of Object.values(record)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nested = pickMetric(value, keys, depth - 1)
      if (nested !== null) return nested
    }
  }
  return null
}

function parseMetric(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value) : null
  return typeof value === 'string' ? parseCount(value) : null
}

function flattenItem(item: Record<string, unknown>, depth = 2): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...item }
  if (depth <= 0) return merged
  for (const key of NESTED_KEYS) {
    const value = item[key]
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const nested = flattenItem(value as Record<string, unknown>, depth - 1)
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

/** 上游条目 → 本机内容行；标题与链接都取不到时返回 null，不落空行。 */
export function mediaItemToContent(
  item: Record<string, unknown>,
  code: MediaPlatformCode,
  platformKey: string,
): CollectedContent | null {
  const flat = flattenItem(item)
  const contentId = firstText(flat, ['content_id', 'note_id', 'aweme_id', 'id'], 120)
  return normalizeContentRow({
    title: firstText(flat, ['title', 'display_title', 'desc', 'text', 'content', 'name'], 300),
    url: firstText(flat, ['url', 'share_url', 'link'], 2000) || mediaContentUrl(code, contentId),
    platform: platformKey,
    author: firstText(flat, ['nickname', 'author_name', 'user_name', 'name'], 120),
    summary: firstText(flat, ['desc', 'text', 'content', 'summary'], 1200),
    likes: pickMetric(flat, METRIC_KEYS.likes) ?? 0,
    comments: pickMetric(flat, METRIC_KEYS.comments) ?? 0,
    shares: pickMetric(flat, METRIC_KEYS.shares) ?? 0,
    views: pickMetric(flat, METRIC_KEYS.views) ?? 0,
    publishedAt: firstText(flat, ['publish_time', 'create_time', 'published_at', 'date'], 32),
  }, { platform: platformKey })
}

/**
 * 用媒体接口搜索一个社媒源。
 * @param api - awbotdsh-api-link 的 `awbotdshMediaApi` 服务。
 * @param input - 平台键、关键词、条数上限与取消信号。
 * @returns 归一后的内容行；平台不在三平台内或关键词为空时返回空数组。
 */
export async function collectFromMedia(
  api: MediaApiBridge,
  input: { platform: string; keyword: string; limit?: number; signal?: AbortSignal | undefined },
): Promise<CollectedContent[]> {
  const code = mediaPlatformOf(input.platform)
  const keyword = input.keyword.trim()
  if (!code || !keyword) return []
  const limit = Math.min(input.limit ?? COLLECTION_LIMITS.maxItemsPerRun, COLLECTION_LIMITS.maxItemsPerRunLimit)
  const signal = input.signal ?? new AbortController().signal
  const reply = await api.call('media_search', code, 'search', { keyword }, undefined, signal) as MediaSearchReply | null
  const items = Array.isArray(reply?.items) ? reply.items : []
  return items
    .slice(0, limit)
    .map(item => mediaItemToContent(item, code, input.platform))
    .filter((row): row is CollectedContent => row !== null)
}
