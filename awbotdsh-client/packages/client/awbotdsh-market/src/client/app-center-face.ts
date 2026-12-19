/**
 * 应用中心的数据面：经本插件的 Host 路由 `/awbotdsh-market` 读 `apps.list` / `apps.detail`。
 *
 * 目录来自外部公开站点 https://app.chandler.work，它不回 CORS 头，浏览器页面无法直连，
 * 因此由 Host 进程代取（读法与 OEM 平台 AppDirectoryService 一致），这里只做请求与收窄。
 * 组件不接触 ctx：apply 构造本能力面，经槽位 inject 传入。
 */

/** 目录里的一个应用（字段已由 Host 归一成驼峰）。 */
export interface AppCenterItem {
  readonly clientId: string
  readonly name: string
  readonly description: string
  readonly category: string
  readonly scopes: readonly string[]
  readonly homepageUrl: string
}

/** 应用详情：目录条目再加发布时间。 */
export interface AppCenterDetail extends AppCenterItem {
  readonly publishedAt: string | null
}

/** 一页应用中心列表。 */
export interface AppCenterPage {
  readonly items: readonly AppCenterItem[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
  /** 当前目录里出现过的分类（供筛选下拉）。 */
  readonly categories: readonly string[]
}

/** 列表查询：关键词与分类可由平台目录收窄，分页在 Host 本地完成。 */
export interface AppCenterQuery {
  readonly q?: string
  readonly category?: string
  readonly page?: number
  readonly pageSize?: number
}

/** 应用中心需要的全部能力。 */
export interface AppCenterFace {
  /** 读一页应用（默认按推荐排序）。 */
  readonly list: (query?: AppCenterQuery) => Promise<AppCenterPage>
  /** 读一个应用的详情。 */
  readonly detail: (clientId: string) => Promise<AppCenterDetail>
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function itemOf(value: unknown): AppCenterItem {
  const item = isObject(value) ? value : {}
  return {
    clientId: textOf(item.clientId),
    name: textOf(item.name),
    description: textOf(item.description),
    category: textOf(item.category),
    scopes: Array.isArray(item.scopes) ? item.scopes.filter((scope): scope is string => typeof scope === 'string') : [],
    homepageUrl: textOf(item.homepageUrl),
  }
}

async function callHost(method: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const res = await fetch('/awbotdsh-market?method=' + encodeURIComponent(method), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method, ...body }),
  })
  const data: unknown = await res.json().catch(() => ({ ok: false, error: '返回不是 JSON' }))
  const payload = isObject(data) ? data : {}
  if (payload.ok !== true) throw new Error(textOf(payload.error) || '应用中心读取失败')
  return payload
}

/**
 * 构造应用中心能力面。
 * @returns 列表与详情两个读取方法。
 */
export function createAppCenterFace(): AppCenterFace {
  return {
    list: async (query = {}) => {
      const payload = await callHost('apps.list', { ...query })
      const items = Array.isArray(payload.items) ? payload.items.map(itemOf) : []
      return {
        items,
        total: typeof payload.total === 'number' ? payload.total : items.length,
        page: typeof payload.page === 'number' ? payload.page : 1,
        pageSize: typeof payload.pageSize === 'number' ? payload.pageSize : 12,
        categories: Array.isArray(payload.categories) ? payload.categories.filter((row): row is string => typeof row === 'string') : [],
      }
    },
    detail: async (clientId: string) => {
      const payload = await callHost('apps.detail', { clientId })
      const item = itemOf(payload.item)
      const publishedAt = isObject(payload.item) && typeof payload.item.publishedAt === 'string' ? payload.item.publishedAt : null
      return { ...item, publishedAt }
    },
  }
}
