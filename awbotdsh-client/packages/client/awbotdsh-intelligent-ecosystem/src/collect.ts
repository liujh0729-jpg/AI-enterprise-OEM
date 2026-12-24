import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { COLLECTION_LIMITS } from './constants.ts'
import type { LlmRunner } from './llm.ts'
import { assertFetchableUrl } from './shared/url-policy.ts'
import type { InsightPurpose } from './types.ts'

export interface CollectedContent {
  kind: 'content'
  title: string
  url: string
  platform: string
  author: string
  summary: string
  keywords: string[]
  tags: string[]
  sentiment: string
  likes: number
  comments: number
  shares: number
  views: number
  publishedAt: string
}

export interface CollectedProduct {
  kind: 'product'
  title: string
  url: string
  platform: string
  shop: string
  price: number | null
  sales: number | null
  reviews: number | null
  imageUrl: string
  elementTags: string[]
  colors: string[]
  listedAt: string
  category?: string
  brand?: string
  style?: string
  fabric?: string
  silhouette?: string
  pattern?: string
  craft?: string
  length?: string
  sizes?: string[]
  salesAmount?: number | null
  favorites?: number | null
  rating?: number | null
}

export type CollectedRow = CollectedContent | CollectedProduct

export interface CollectDeps {
  web: {
    fetch(request: { url: string }, signal?: AbortSignal): Promise<{
      statusCode: number
      body: { kind: 'html' | 'text'; content: string }
      truncated: boolean
    }>
    search(request: { query: string; maxResults?: number }, signal?: AbortSignal): Promise<{
      sources: ReadonlyArray<{ url: string; title?: string; snippet?: string; summary?: string; publishedAt?: string }>
    }>
  }
  llm: LlmRunner
  signal?: AbortSignal | undefined
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
}

/** 只保留可见文本；采集只取摘要与展示值，不保存页面原文件。 */
export function htmlToText(html: string, limit: number = COLLECTION_LIMITS.fetchBytes): string {
  const withoutNoise = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
  const stripped = withoutNoise.replace(/<[^>]+>/g, ' ')
  const decoded = stripped.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, entity => ENTITIES[entity] ?? ' ')
  return decoded.replace(/\s+/g, ' ').trim().slice(0, limit)
}

/** 解析“1.2万”“3k”“1,234”等页面展示值；无数字时返回 null，不猜。 */
export function parseCount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null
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

export function parsePrice(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : null
  if (typeof value !== 'string') return null
  const clean = value.replace(/[￥¥$€£,，\s+]/g, '')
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
  return Math.round(base * multiplier * 100) / 100
}

/** 评分常见 4.8 / 4.8分 / 98%；只取数字，缺失或非数字返回 null，不猜。 */
export function parseRate(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : null
  if (typeof value !== 'string') return null
  const match = value.replace(/[,，\s]/g, '').match(/^(\d+(?:\.\d+)?)/)
  if (!match) return null
  const parsed = Number(match[1])
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : null
}

/** 统一成 ISO 时间；无法识别时留空，让分析按采集时间兜底。 */
export function normalizeDate(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const millis = value > 1e12 ? value : value * 1000
    const date = new Date(millis)
    return Number.isFinite(date.getTime()) ? date.toISOString() : ''
  }
  if (typeof value !== 'string') return ''
  const clean = value.trim()
  if (!clean) return ''
  if (/^\d{10,13}$/.test(clean)) {
    const millis = clean.length === 13 ? Number(clean) : Number(clean) * 1000
    const date = new Date(millis)
    return Number.isFinite(date.getTime()) ? date.toISOString() : ''
  }
  const parsed = Date.parse(clean.includes('T') ? clean : clean.replace(' ', 'T'))
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : ''
}

export function splitList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return [...new Set(value.map(item => String(item).trim()).filter(Boolean))].slice(0, 20)
  }
  if (typeof value !== 'string') return []
  return [...new Set(value.split(/[,，、|/#;；]+/).map(item => item.trim()).filter(Boolean))].slice(0, 20)
}

/** 幂等锚：去掉追踪参数与锚点，同一内容重复采集只保留一行。 */
export function dedupeUrl(value: string): string {
  const raw = value.trim()
  if (!raw) return ''
  try {
    const url = new URL(raw)
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|spm|share_|from_|_source)/i.test(key)) url.searchParams.delete(key)
    }
    url.hostname = url.hostname.toLowerCase()
    return url.toString()
  } catch {
    return raw
  }
}

export function rowKey(row: CollectedRow): string {
  const url = dedupeUrl(row.url)
  if (url) return `url:${url}`
  return `${row.kind}:${row.platform}:${row.title.trim().toLowerCase()}`
}

const HEADER_ALIASES: Record<string, string> = {
  '标题': 'title',
  '内容': 'title',
  '链接': 'url',
  '网址': 'url',
  '地址': 'url',
  '平台': 'platform',
  '来源平台': 'platform',
  '作者': 'author',
  '博主': 'author',
  '摘要': 'summary',
  '正文摘要': 'summary',
  '描述': 'summary',
  '关键词': 'keywords',
  '关联词': 'keywords',
  '标签': 'tags',
  '话题': 'tags',
  '情感': 'sentiment',
  '情感倾向': 'sentiment',
  '点赞': 'likes',
  '点赞数': 'likes',
  '评论': 'comments',
  '评论数': 'comments',
  '转发': 'shares',
  '分享': 'shares',
  '播放': 'views',
  '播放量': 'views',
  '浏览': 'views',
  '浏览量': 'views',
  '发布时间': 'publishedAt',
  '采集时间': 'collectedAt',
  '店铺': 'shop',
  '店铺名': 'shop',
  '价格': 'price',
  '售价': 'price',
  '销量': 'sales',
  '评价数': 'reviews',
  '图片': 'imageUrl',
  '主图': 'imageUrl',
  '元素标签': 'elementTags',
  '颜色': 'colors',
  '色彩': 'colors',
  '上新时间': 'listedAt',
  '品类': 'category',
  '类目': 'category',
  '品牌': 'brand',
  '风格': 'style',
  '面料': 'fabric',
  '材质': 'fabric',
  '廓形': 'silhouette',
  '版型': 'silhouette',
  '图案': 'pattern',
  '花型': 'pattern',
  '工艺': 'craft',
  '细节': 'craft',
  '长度': 'length',
  '衣长': 'length',
  '尺码': 'sizes',
  '销售额': 'salesAmount',
  '成交额': 'salesAmount',
  '收藏': 'favorites',
  '收藏数': 'favorites',
  '评分': 'rating',
}

function normalizeHeader(value: string): string {
  const clean = value.trim().replace(/^\uFEFF/, '')
  return HEADER_ALIASES[clean] ?? clean
}

/** 支持逗号/制表符/分号分隔，带引号转义；不依赖第三方 CSV 库。 */
export function parseDelimited(text: string): Array<Record<string, string>> {
  const source = text.replace(/^\uFEFF/, '')
  const firstLine = source.split(/\r?\n/, 1)[0] ?? ''
  const delimiter = firstLine.includes('\t') ? '\t' : firstLine.includes(';') ? ';' : ','
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? ''
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"'
        index += 1
      } else if (char === '"') {
        quoted = false
      } else {
        field += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
    } else if (char === delimiter) {
      row.push(field)
      field = ''
    } else if (char === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (char !== '\r') {
      field += char
    }
  }
  if (field.length || row.length) {
    row.push(field)
    rows.push(row)
  }
  const nonEmpty = rows.filter(cells => cells.some(cell => cell.trim() !== ''))
  if (nonEmpty.length < 2) return []
  const headers = (nonEmpty[0] ?? []).map(normalizeHeader)
  return nonEmpty.slice(1).map((cells) => {
    const record: Record<string, string> = {}
    headers.forEach((header, index) => {
      if (!header) return
      record[header] = (cells[index] ?? '').trim()
    })
    return record
  })
}

export function parseImportPayload(text: string, format = 'auto'): Array<Record<string, unknown>> {
  const raw = text.trim()
  if (!raw) return []
  const looksJson = format === 'json' || /^[[{]/.test(raw)
  if (looksJson) {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as JsonValue
    } catch {
      throw new Error('JSON 解析失败：请检查数组或对象格式')
    }
    if (Array.isArray(parsed)) return parsed.filter(item => item && typeof item === 'object') as Array<Record<string, unknown>>
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>
      for (const key of ['items', 'rows', 'data', 'contents', 'products']) {
        if (Array.isArray(record[key])) {
          return (record[key] as unknown[]).filter(item => item && typeof item === 'object') as Array<Record<string, unknown>>
        }
      }
    }
    throw new Error('JSON 需要是记录数组，或包含 items/rows/data 字段')
  }
  return parseDelimited(raw)
}

function pick(row: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== null && row[key] !== '') return row[key]
  }
  return undefined
}

function textOf(value: unknown, max = 2000): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : typeof value === 'number' ? String(value) : ''
}

function platformOf(value: unknown, fallback: string): string {
  const clean = textOf(value, 40)
  return clean || fallback || 'unknown'
}

export function normalizeContentRow(
  row: Record<string, unknown>,
  fallback: { platform?: string | undefined; url?: string | undefined } = {},
): CollectedContent | null {
  const title = textOf(pick(row, ['title', '标题', 'name']), 300)
  const url = textOf(pick(row, ['url', 'link', '链接', '网址']), 2000) || fallback.url || ''
  if (!title && !url) return null
  return {
    kind: 'content',
    title: title || url,
    url,
    platform: platformOf(pick(row, ['platform', '平台']), fallback.platform ?? 'unknown'),
    author: textOf(pick(row, ['author', '博主', '作者']), 120),
    summary: textOf(pick(row, ['summary', '摘要', 'description', '描述', 'content']), 1200),
    keywords: splitList(pick(row, ['keywords', '关键词', '关联词'])),
    tags: splitList(pick(row, ['tags', '标签', '话题'])),
    sentiment: textOf(pick(row, ['sentiment', '情感', '情感倾向']), 20),
    likes: parseCount(pick(row, ['likes', '点赞', '点赞数'])) ?? 0,
    comments: parseCount(pick(row, ['comments', '评论', '评论数'])) ?? 0,
    shares: parseCount(pick(row, ['shares', '转发', '分享'])) ?? 0,
    views: parseCount(pick(row, ['views', '播放', '播放量', '浏览', '浏览量'])) ?? 0,
    publishedAt: normalizeDate(pick(row, ['publishedAt', '发布时间', 'date', 'publishTime'])),
  }
}

export function normalizeProductRow(
  row: Record<string, unknown>,
  fallback: { platform?: string | undefined; url?: string | undefined } = {},
): CollectedProduct | null {
  const title = textOf(pick(row, ['title', '标题', 'name']), 300)
  const url = textOf(pick(row, ['url', 'link', '链接', '网址']), 2000) || fallback.url || ''
  if (!title && !url) return null
  return {
    kind: 'product',
    title: title || url,
    url,
    platform: platformOf(pick(row, ['platform', '平台']), fallback.platform ?? 'unknown'),
    shop: textOf(pick(row, ['shop', '店铺', '店铺名']), 160),
    price: parsePrice(pick(row, ['price', '价格', '售价'])),
    sales: parseCount(pick(row, ['sales', '销量'])),
    reviews: parseCount(pick(row, ['reviews', '评价数', 'comments'])),
    imageUrl: textOf(pick(row, ['imageUrl', 'image', '图片', '主图']), 2000),
    elementTags: splitList(pick(row, ['elementTags', 'elements', '元素标签', 'tags', '标签'])),
    colors: splitList(pick(row, ['colors', '颜色', '色彩'])),
    listedAt: normalizeDate(pick(row, ['listedAt', '上新时间', 'publishedAt'])),
    category: textOf(pick(row, ['category', '品类', '类目']), 120),
    brand: textOf(pick(row, ['brand', '品牌']), 120),
    style: textOf(pick(row, ['style', '风格']), 120),
    fabric: textOf(pick(row, ['fabric', '面料', '材质', 'material']), 120),
    silhouette: textOf(pick(row, ['silhouette', '廓形', '版型', 'fit']), 120),
    pattern: textOf(pick(row, ['pattern', '图案', '花型']), 120),
    craft: textOf(pick(row, ['craft', '工艺', '细节', 'details']), 120),
    length: textOf(pick(row, ['length', '长度', '衣长']), 120),
    sizes: splitList(pick(row, ['sizes', '尺码', 'size'])),
    salesAmount: parsePrice(pick(row, ['salesAmount', '销售额', '成交额'])),
    favorites: parseCount(pick(row, ['favorites', '收藏', '收藏数'])),
    rating: parseRate(pick(row, ['rating', '评分', 'score'])),
  }
}

export function normalizeRows(
  rows: Array<Record<string, unknown>>,
  purpose: InsightPurpose,
  fallback: { platform?: string | undefined; url?: string | undefined } = {},
): CollectedRow[] {
  const kind = purpose === 'hotspot' ? 'content' : 'product'
  const output: CollectedRow[] = []
  for (const row of rows) {
    const normalized = kind === 'content'
      ? normalizeContentRow(row, fallback)
      : normalizeProductRow(row, fallback)
    if (normalized) output.push(normalized)
  }
  return output
}

function extractionPrompt(purpose: InsightPurpose, limit: number): { system: string; user: (input: string) => string } {
  if (purpose === 'hotspot') {
    return {
      system: [
        '你负责从公开页面文本中抽取内容热点条目。只输出 JSON 数组，不要解释。',
        '每条字段：title, url, platform, author, summary, keywords, tags, sentiment, likes, comments, shares, views, publishedAt。',
        '规则：只写页面里明确出现的信息；没有的数字不要猜，省略该字段；keywords 2-6 个；sentiment 只能是 positive/negative/neutral，判断不了就省略；',
        '不抽取联系方式、私信或登录后才能看到的内容；url 优先使用页面内可见的原文链接，缺失时省略。',
        `最多 ${limit} 条。`,
      ].join('\n'),
      user: input => input,
    }
  }
  return {
    system: [
      '你负责从公开电商页面文本中抽取商品观测条目。只输出 JSON 数组，不要解释。',
      '每条字段：title, url, platform, shop, price, sales, reviews, imageUrl, elementTags, colors, listedAt, category, brand, style, fabric, silhouette, pattern, craft, length, sizes, salesAmount, favorites, rating。',
      '规则：只写页面里明确出现的信息；价格、销量、评价数保留页面展示值（可含“万”等单位）；没有的字段省略，不要猜；',
      'elementTags 是品类/风格/材质等 2-6 个标签；colors 只写 #RRGGBB 或页面明确写出的颜色名；listedAt 用页面可见日期；',
      'category 为品类/类目，brand 为品牌，style 为风格，fabric 为面料/材质，silhouette 为廓形/版型，pattern 为图案/花型，craft 为工艺/细节，length 为衣长/长度，sizes 为尺码数组，salesAmount 为销售额，favorites 为收藏数，rating 为评分；这些字段只在页面明示时填写，缺失就省略，不要推测。',
      `最多 ${limit} 条。`,
    ].join('\n'),
    user: input => input,
  }
}

async function extractWithLlm(
  deps: CollectDeps,
  text: string,
  purpose: InsightPurpose,
  limit: number,
  fallback: { platform?: string | undefined; url?: string | undefined },
): Promise<CollectedRow[]> {
  const prompt = extractionPrompt(purpose, limit)
  const reply = await deps.llm.json({
    system: prompt.system,
    user: prompt.user(text.slice(0, COLLECTION_LIMITS.fetchBytes)),
    maxTokens: 3000,
    signal: deps.signal,
  })
  const rows = Array.isArray(reply)
    ? reply
    : reply && typeof reply === 'object'
      ? (() => {
        const record = reply as Record<string, unknown>
        for (const key of ['items', 'rows', 'data']) {
          if (Array.isArray(record[key])) return record[key] as unknown[]
        }
        return []
      })()
      : []
  return normalizeRows(
    rows.filter(item => item && typeof item === 'object') as Array<Record<string, unknown>>,
    purpose,
    fallback,
  ).slice(0, limit)
}

/** 抓取单个公开页面并用模型抽取；页面打不开或抽取为空时如实抛错/返回空。 */
export async function collectFromUrl(
  deps: CollectDeps,
  input: { url: string; purpose: InsightPurpose; platform?: string; limit?: number },
): Promise<CollectedRow[]> {
  const limit = Math.min(input.limit ?? COLLECTION_LIMITS.maxItemsPerRun, COLLECTION_LIMITS.maxItemsPerRunLimit)
  // 抓取前先做地址策略：回环、私网、链路本地与内部域名一律不发请求，也不交给模型。
  const url = assertFetchableUrl(input.url)
  const fetched = await deps.web.fetch({ url }, deps.signal)
  if (fetched.statusCode >= 400) {
    throw new Error(`页面返回 HTTP ${fetched.statusCode}，无法采集`)
  }
  const text = fetched.body.kind === 'html' ? htmlToText(fetched.body.content) : fetched.body.content.slice(0, COLLECTION_LIMITS.fetchBytes)
  if (text.length < 40) return []
  return extractWithLlm(deps, text, input.purpose, limit, { platform: input.platform, url })
}

/** 关键词搜索后把结果作为候选内容；再用模型补关键词/摘要/情感，数字缺失就留空。 */
export async function collectFromSearch(
  deps: CollectDeps,
  input: { query: string; platform?: string; purpose: InsightPurpose; limit?: number },
): Promise<CollectedRow[]> {
  const limit = Math.min(input.limit ?? COLLECTION_LIMITS.maxItemsPerRun, COLLECTION_LIMITS.maxItemsPerRunLimit)
  const result = await deps.web.search({
    query: input.query,
    maxResults: Math.min(COLLECTION_LIMITS.searchMaxResults, limit),
  }, deps.signal)
  const sources = result.sources.slice(0, limit)
  if (!sources.length) return []
  const base = sources.map(source => ({
    kind: 'content' as const,
    title: source.title?.trim() || source.url,
    url: source.url,
    platform: input.platform ?? 'unknown',
    author: '',
    summary: (source.summary || source.snippet || '').slice(0, 1200),
    keywords: [],
    tags: [],
    sentiment: '',
    likes: 0,
    comments: 0,
    shares: 0,
    views: 0,
    publishedAt: normalizeDate(source.publishedAt),
  }))
  if (input.purpose !== 'hotspot') return []
  try {
    const listing = base
      .map((row, index) => `${index + 1}. ${row.title}\n${row.url}\n${row.summary}`)
      .join('\n\n')
    const enriched = await deps.llm.json({
      system: [
        '你在整理搜索结果，只基于给定标题与摘要补充字段。输出 JSON 数组，按输入顺序一一对应。',
        '字段：url, keywords（2-6 个）, tags, sentiment（positive/negative/neutral，判断不了留空）, summary（不超过 120 字）, likes, comments, shares, views。',
        '互动数字只在标题或摘要明确写出时填写（如“1.2万赞”），否则省略；不要编造互动数字、作者或发布时间。',
      ].join('\n'),
      user: listing.slice(0, 12_000),
      maxTokens: 2500,
      signal: deps.signal,
    })
    const rows: unknown[] = Array.isArray(enriched) ? enriched : []
    return base.map((row, index) => {
      const extra = rows[index]
      if (!extra || typeof extra !== 'object') return row
      const record = extra as Record<string, unknown>
      return {
        ...row,
        keywords: splitList(record.keywords).length ? splitList(record.keywords) : row.keywords,
        tags: splitList(record.tags),
        sentiment: textOf(record.sentiment, 20),
        summary: textOf(record.summary, 1200) || row.summary,
        likes: parseCount(record.likes) ?? row.likes,
        comments: parseCount(record.comments) ?? row.comments,
        shares: parseCount(record.shares) ?? row.shares,
        views: parseCount(record.views) ?? row.views,
      }
    })
  } catch {
    return base
  }
}

export { fetchUrlIssue, assertFetchableUrl } from './shared/url-policy.ts'
