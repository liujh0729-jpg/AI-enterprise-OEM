import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import type { Context } from '@deepseek-ai/cordis'
import { OutboundHttpError, fetchJson } from '../net.ts'

/** 与供需插件共用同一把 AIPDD Key：达人建联资源由 AIworkin 平台按用户身份返回。 */
export const AIPDD_KEY_REF = 'AIPDD_API_KEY'
export const AIWORKIN_DEFAULT_BASE_URL = 'https://api.aiworkin.com'

export type ConnectionCategory = 'marketing' | 'community' | 'individual' | 'company'
export type ConnectionSourceType = 'talent' | 'association' | 'profile'

const CATEGORIES: readonly ConnectionCategory[] = ['marketing', 'community', 'individual', 'company']
const SOURCE_TYPES: readonly ConnectionSourceType[] = ['talent', 'association', 'profile']

export const CONNECTION_CATEGORIES: readonly { value: ConnectionCategory; label: string }[] = [
  { value: 'marketing', label: '营销达人' },
  { value: 'community', label: '社群' },
  { value: 'individual', label: '个人' },
  { value: 'company', label: '企业 / 法人' },
]

export const CONNECTION_DICTIONARY_CODES = {
  channels: 'operation_platforms',
  talentCategories: 'talent_categories',
  talentTypes: 'talent_types',
  serviceScenarios: 'talent_service_scenarios',
  identityTypes: 'talent_identity_types',
  associationTypes: 'association_types',
  marketCategories: 'market_categories',
} as const

export type ConnectionDictionaryKey = keyof typeof CONNECTION_DICTIONARY_CODES

/** AIworkin 通道错误：缺 Key、上游失败都给可行动指引。 */
export class ConnectionsError extends Error {
  constructor(readonly code: string, message: string, readonly guidance: string) {
    super(message)
    this.name = 'ConnectionsError'
  }
}

/** 平台地址可私有部署；非法值直接报错，避免把 Key 发到意外主机。 */
export function platformBaseUrl(): string {
  const raw = (process.env.AIWORKIN_BASE_URL || AIWORKIN_DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new ConnectionsError('AIWORKIN_BASE_URL_INVALID', 'AIWORKIN_BASE_URL 不是合法地址', '检查环境变量 AIWORKIN_BASE_URL（默认 https://api.aiworkin.com）。')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConnectionsError('AIWORKIN_BASE_URL_INVALID', 'AIWORKIN_BASE_URL 只支持 http/https', '检查环境变量 AIWORKIN_BASE_URL。')
  }
  return raw
}

export interface ConnectionResource {
  id: string
  sourceType: ConnectionSourceType
  category: ConnectionCategory
  name: string
  headline: string
  description: string
  province: string
  city: string
  tags: string[]
  channel: string
  followers: number
  memberCount: number
  avgScore: number
  favorited: boolean
}

export interface ConnectionPage {
  list: ConnectionResource[]
  total: number
  page: number
  pageSize: number
}

export interface ConnectionDictionaryItem {
  key: string
  label: string
}

export interface ConnectionDictionaryResult {
  options: Partial<Record<ConnectionDictionaryKey, ConnectionDictionaryItem[]>>
  issues: Array<{ key: ConnectionDictionaryKey; message: string }>
}

export interface ConnectionLocation {
  label: string
  value: string
  children: Array<{ label: string; value: string }>
}

export interface ConnectionsClientOptions {
  baseUrl?: () => string
  resolveKey?: () => Promise<string>
  fetchImpl?: typeof fetch | undefined
  timeoutMs?: number
}

const MAX_LIST_PAGE_SIZE = 50

const LIST_PARAMS = [
  'category',
  'keyword',
  'province',
  'city',
  'channel',
  'talentCategory',
  'talentType',
  'serviceScenario',
  'identityType',
  'associationType',
  'categoryKey',
  'locationMode',
  'minFollowers',
  'maxFollowers',
  'minScore',
  'minMembers',
  'maxMembers',
  'sort',
  'page',
  'pageSize',
] as const

const DEFAULT_DICTIONARY_LABELS: Record<ConnectionDictionaryKey, string> = {
  channels: '运营平台',
  talentCategories: '达人类目',
  talentTypes: '达人类型',
  serviceScenarios: '合作场景',
  identityTypes: '身份层级',
  associationTypes: '社群类型',
  marketCategories: '业务类目',
}

function text (value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function numberValue (value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function valuesOf (value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim()] : [])
  const single = text(value)
  return single ? [single] : []
}

function categoryOf (value: unknown): ConnectionCategory {
  return CATEGORIES.includes(value as ConnectionCategory) ? value as ConnectionCategory : 'marketing'
}

function sourceTypeOf (value: unknown): ConnectionSourceType {
  return SOURCE_TYPES.includes(value as ConnectionSourceType) ? value as ConnectionSourceType : 'profile'
}

function normalizeResource (raw: unknown): ConnectionResource | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const id = text(row.id)
  const name = text(row.name)
  if (!id || !name) return null
  return {
    id,
    sourceType: sourceTypeOf(row.sourceType),
    category: categoryOf(row.category),
    name,
    headline: text(row.headline),
    description: text(row.description),
    province: text(row.province),
    city: text(row.city),
    tags: Array.isArray(row.tags) ? row.tags.flatMap(tag => typeof tag === 'string' && tag.trim() ? [tag.trim()] : []) : [],
    channel: text(row.channel),
    followers: numberValue(row.followers),
    memberCount: numberValue(row.memberCount),
    avgScore: numberValue(row.avgScore),
    favorited: row.favorited === true,
  }
}

function normalizePage (raw: unknown, page: number, pageSize: number): ConnectionPage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw invalidResponse()
  }
  const input = raw as Record<string, unknown>
  if (!Array.isArray(input.list) || !Number.isFinite(Number(input.total))) throw invalidResponse()
  return {
    list: input.list.flatMap((item) => {
      const normalized = normalizeResource(item)
      return normalized ? [normalized] : []
    }),
    total: Math.max(0, Math.floor(Number(input.total))),
    page,
    pageSize,
  }
}

function invalidResponse (): ConnectionsError {
  return new ConnectionsError('AIWORKIN_INVALID_RESPONSE', 'AIworkin 达人接口返回数据异常', '稍后重试；若持续失败请检查 AIworkin 平台状态。')
}

export class ConnectionsClient {
  /** 注入的 fetch；不传时交给统一出站出口在调用时取全局 fetch。 */
  private readonly fetchImpl: typeof fetch | undefined

  constructor (private readonly options: ConnectionsClientOptions = {}) {
    this.fetchImpl = options.fetchImpl
  }

  static fromContext (ctx: Context, options: ConnectionsClientOptions = {}): ConnectionsClient {
    return new ConnectionsClient({
      ...options,
      resolveKey: options.resolveKey ?? (async () => ((await resolveCredentialRef(ctx, credentialRef(AIPDD_KEY_REF)).catch(() => undefined)) ?? '').trim()),
    })
  }

  private baseUrl (): string {
    return (this.options.baseUrl?.() ?? platformBaseUrl()).replace(/\/+$/, '')
  }

  private async key (): Promise<string> {
    const key = ((await this.options.resolveKey?.()) ?? '').trim()
    if (!key) {
      throw new ConnectionsError('AIPDD_KEY_REQUIRED', '未配置 AIPDD API Key', '请到「应用基础设置 → API 聚合设置」绑定 AIPDD API Key（与供需服务共用同一凭据）后重试。')
    }
    return key
  }

  private async request (path: string): Promise<unknown> {
    const key = await this.key()
    let payload: unknown
    try {
      payload = await fetchJson(`${this.baseUrl()}${path}`, {
        headers: { accept: 'application/json', authorization: `Bearer ${key}` },
        timeoutMs: this.options.timeoutMs ?? 20_000,
        fetchImpl: this.fetchImpl,
      })
    } catch (error) {
      throw this.mapOutbound(error)
    }
    if (!payload || typeof payload !== 'object') throw invalidResponse()
    const envelope = payload as { code?: unknown; message?: unknown; data?: unknown }
    if (typeof envelope.code === 'number' && envelope.code !== 0) {
      throw new ConnectionsError(`AIWORKIN_${envelope.code}`, typeof envelope.message === 'string' ? envelope.message : 'AIworkin 平台返回业务错误', '检查筛选条件与账号权限后重试。')
    }
    return 'data' in envelope ? envelope.data : payload
  }

  /** 统一出口的错误 → 原有 AIWORKIN_* 错误码：地址策略、状态码与不可达各自归类。 */
  private mapOutbound (error: unknown): ConnectionsError {
    if (error instanceof OutboundHttpError) {
      if (error.kind === 'url') {
        return new ConnectionsError('AIWORKIN_BASE_URL_INVALID', `AIworkin 地址被拒绝：${error.message}`, '检查 AIWORKIN_BASE_URL：出站请求只允许公开可访问的 https 地址。')
      }
      if (error.kind === 'status') {
        const status = error.detail.status ?? 0
        const body = error.detail.payload
        const message = body && typeof body === 'object' && typeof (body as { message?: unknown }).message === 'string'
          ? (body as { message: string }).message
          : `HTTP ${status}`
        const guidance = status === 401 || status === 403
          ? '请到「应用基础设置 → API 聚合设置」重新填写并验证 AIPDD API Key；Key 需与平台账号一致且未过期。'
          : 'AIworkin 平台返回错误：请稍后重试。'
        if (status === 401 || status === 403) {
          return new ConnectionsError(`AIWORKIN_${status}`, `AIworkin 拒绝访问（HTTP ${status}）：AIPDD API Key 无效、已过期或未开通达人建联权限。`, guidance)
        }
        return new ConnectionsError(`AIWORKIN_${status}`, message, guidance)
      }
      if (error.kind === 'payload') return invalidResponse()
      return new ConnectionsError('AIWORKIN_UNREACHABLE', `AIworkin 平台不可达：${error.message}`, '检查网络与 AIWORKIN_BASE_URL 后重试。')
    }
    return new ConnectionsError('AIWORKIN_UNREACHABLE', `AIworkin 平台不可达：${error instanceof Error ? error.message : String(error)}`, '检查网络与 AIWORKIN_BASE_URL 后重试。')
  }

  async resources (query: Record<string, unknown>): Promise<ConnectionPage> {
    const page = Math.max(1, Math.floor(numberValue(query.page) || 1))
    const pageSize = Math.min(MAX_LIST_PAGE_SIZE, Math.max(1, Math.floor(numberValue(query.pageSize) || 9)))
    const params = new URLSearchParams()
    for (const key of LIST_PARAMS) {
      const values = valuesOf(query[key])
      for (const value of values) params.append(key, value)
    }
    params.set('category', categoryOf(query.category))
    params.set('page', String(page))
    params.set('pageSize', String(pageSize))
    return normalizePage(await this.request(`/connections/resources?${params.toString()}`), page, pageSize)
  }

  async contact (sourceType: string, id: string): Promise<Record<string, string>> {
    const type = sourceTypeOf(sourceType)
    const resourceId = text(id)
    if (!resourceId) throw new ConnectionsError('PARAM_INVALID', '缺少达人资源 id', '刷新列表后重新选择。')
    const raw = await this.request(`/connections/resources/${encodeURIComponent(type)}/${encodeURIComponent(resourceId)}/contact`)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalidResponse()
    const row = raw as Record<string, unknown>
    const fields = ['wechat', 'phone', 'email', 'name', 'company'] as const
    const contact: Record<string, string> = {}
    for (const field of fields) {
      const value = text(row[field])
      if (value) contact[field] = value
    }
    return contact
  }

  async dictionaries (): Promise<ConnectionDictionaryResult> {
    const entries = Object.entries(CONNECTION_DICTIONARY_CODES) as Array<[ConnectionDictionaryKey, string]>
    const options: Partial<Record<ConnectionDictionaryKey, ConnectionDictionaryItem[]>> = {}
    const issues: Array<{ key: ConnectionDictionaryKey; message: string }> = []
    const results = await Promise.allSettled(entries.map(async ([key, code]) => {
      const raw = await this.request(`/dictionaries/${encodeURIComponent(code)}/items`)
      if (!Array.isArray(raw)) throw invalidResponse()
      const items = raw.flatMap((item) => {
        if (!item || typeof item !== 'object') return []
        const row = item as Record<string, unknown>
        const value = text(row.key) || text(row.value)
        const label = text(row.label) || value
        return value ? [{ key: value, label }] : []
      })
      return [key, items] as const
    }))
    results.forEach((result, index) => {
      const entry = entries[index]
      if (!entry) return
      const key = entry[0]
      if (result.status === 'fulfilled') options[result.value[0]] = result.value[1]
      else issues.push({ key, message: `${DEFAULT_DICTIONARY_LABELS[key]}加载失败：${result.reason instanceof Error ? result.reason.message : String(result.reason)}` })
    })
    return { options, issues }
  }

  async locations (): Promise<ConnectionLocation[]> {
    const raw = await this.request('/connections/resources/locations')
    if (!Array.isArray(raw)) throw invalidResponse()
    return raw.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const row = item as Record<string, unknown>
      const value = text(row.value) || text(row.label)
      if (!value) return []
      const children = Array.isArray(row.children)
        ? row.children.flatMap((child) => {
          if (!child || typeof child !== 'object') return []
          const entry = child as Record<string, unknown>
          const childValue = text(entry.value) || text(entry.label)
          return childValue ? [{ value: childValue, label: text(entry.label) || childValue }] : []
        })
        : []
      return [{ value, label: text(row.label) || value, children }]
    })
  }
}
