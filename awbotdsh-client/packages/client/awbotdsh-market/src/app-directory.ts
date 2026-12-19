/**
 * 应用中心目录（外部公开目录，与 OEM 平台 AppDirectoryService 同一读法）：
 * 服务端直接请求 `APP_DIRECTORY_URL/v1/directory/apps`，不带任何令牌；
 * 字段归一成驼峰、按 clientId 去重、过滤没有 http(s) 首页的条目，再本地分页。
 * 页面在浏览器里读不到它（上游不回 CORS 头），所以只能由 Host 进程代取。
 */

/** 目录里的一个应用（字段已归一成驼峰并截断）。 */
export type AppCenterItem = {
  clientId: string
  name: string
  description: string
  category: string
  scopes: string[]
  homepageUrl: string
}

/** 无类型边界（HTTP 报文）的收窄工具。 */
type JsonObject = Record<string, unknown>

function record(value: unknown): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : {}
}

function strOf(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

const APP_DIRECTORY_PATH = '/v1/directory/apps'
const APP_DIRECTORY_FETCH_LIMIT = 100
const APP_DIRECTORY_MAX_PAGES = 20
const APP_DIRECTORY_CACHE_MS = 60_000
let appDirectoryCache: { at: number; key: string; value: AppCenterItem[] } | undefined

/** 目录数据来自外部：只接受 http(s) 作为跳转地址。 */
function httpUrlOf(value: string): string {
  if (!value) return ''
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : ''
  } catch {
    return ''
  }
}

/** 上游原文 → 统一条目：字段驼峰化并截断，缺值给空串（与 OEM 的 toItem 一致）。 */
function appCenterItemOf(raw: unknown): AppCenterItem {
  const value = record(raw)
  return {
    clientId: strOf(value.client_id ?? value.clientId),
    name: strOf(value.name).slice(0, 120),
    description: strOf(value.description).slice(0, 2000),
    category: strOf(value.category).slice(0, 60),
    scopes: strOf(value.scopes).split(/[\s,]+/).filter(Boolean).slice(0, 20),
    homepageUrl: httpUrlOf(strOf(value.homepage_url ?? value.homepageUrl)),
  }
}

async function appDirectoryUrl(path: string, timeoutMs: number): Promise<unknown> {
  const base = (process.env.APP_DIRECTORY_URL || 'https://app.chandler.work').replace(/\/+$/u, '')
  const response = await fetch(`${base}${path}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  })
  const payload = record(await response.json().catch(() => null))
  if (response.status === 404) throw new Error('应用不存在')
  if (!response.ok || payload.data == null) throw new Error(`应用目录返回 ${String(response.status)}`)
  return payload.data
}

/**
 * 应用中心列表：整目录取回后本地分页，结果缓存 60 秒。
 * @param query - 关键词、分类与分页参数。
 * @param timeoutMs - 单次上游请求超时。
 * @returns 当前页条目、总数、页码与分类清单。
 */
export type AppCenterPageResult = {
  items: AppCenterItem[]
  total: number
  page: number
  pageSize: number
  categories: string[]
}

export async function listAppCenter(query: JsonObject, timeoutMs: number): Promise<AppCenterPageResult> {
  const page = Math.max(1, Math.floor(Number(query.page)) || 1)
  const pageSize = Math.min(100, Math.max(1, Math.floor(Number(query.pageSize)) || 12))
  const category = strOf(query.category).slice(0, 60)
  const q = strOf(query.q).slice(0, 100)
  const cacheKey = `${category}\u0000${q}`
  let all: AppCenterItem[]
  const cached = appDirectoryCache
  if (cached !== undefined && cached.key === cacheKey && Date.now() - cached.at < APP_DIRECTORY_CACHE_MS) {
    all = cached.value
  } else {
    const items: AppCenterItem[] = []
    const seen = new Set<string>()
    let total = Number.POSITIVE_INFINITY
    for (let p = 1; p <= APP_DIRECTORY_MAX_PAGES && items.length < total; p += 1) {
      const search = new URLSearchParams({ page: String(p), limit: String(APP_DIRECTORY_FETCH_LIMIT) })
      if (category) search.set('category', category)
      if (q) search.set('q', q)
      const data = record(await appDirectoryUrl(`${APP_DIRECTORY_PATH}?${search.toString()}`, timeoutMs))
      const rows = Array.isArray(data.items) ? data.items : []
      if (!rows.length) break
      for (const row of rows) {
        const item = appCenterItemOf(row)
        if (item.clientId === '' || seen.has(item.clientId)) continue
        seen.add(item.clientId)
        items.push(item)
      }
      total = Number(strOf(record(data.meta).total)) || items.length
    }
    all = items
    appDirectoryCache = { at: Date.now(), key: cacheKey, value: all }
  }
  const visible = all.filter(item => item.homepageUrl !== '')
  const start = (page - 1) * pageSize
  return {
    items: visible.slice(start, start + pageSize),
    total: visible.length,
    page,
    pageSize,
    categories: [...new Set(all.map(item => item.category).filter(Boolean))].sort(),
  }
}

/**
 * 应用详情：同一个目录的单项读取。
 * @param clientId 应用标识。
 * @param timeoutMs 上游请求超时。
 * @returns 条目详情与发布时间。
 */
export async function appCenterDetail(clientId: string, timeoutMs: number): Promise<AppCenterItem & { publishedAt: string | null }> {
  const id = strOf(clientId).slice(0, 128)
  if (!id) throw new Error('应用标识不正确')
  const data = record(await appDirectoryUrl(`${APP_DIRECTORY_PATH}/${encodeURIComponent(id)}`, timeoutMs))
  return { ...appCenterItemOf(data), publishedAt: strOf(data.published_at) || null }
}
