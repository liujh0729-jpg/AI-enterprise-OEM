import { SupplyError } from './errors.ts'
import type {
  DemandDraftInput,
  MarketListingSummary,
  MarketPage,
  MoneyMode,
  StoreData,
  SupplierCandidate,
  SupplyDraftInput,
} from './types.ts'

export function text (value: unknown, max = 2000): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

export function record (value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

export function texts (value: unknown, maxItems = 30, maxLength = 500): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map(item => text(item, maxLength)).filter(Boolean))].slice(0, maxItems)
}

function positive (value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function coordinate (value: unknown, min: number, max: number): number | undefined {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : undefined
}

function required (value: unknown, label: string, max: number): string {
  const clean = text(value, max)
  if (!clean) throw new SupplyError(`请填写${label}`, 'VALIDATION', 400)
  return clean
}

function moneyModeOf (value: unknown): MoneyMode {
  return value === 'FIXED' || value === 'STARTING' || value === 'RANGE' || value === 'NEGOTIABLE'
    ? value
    : 'NEGOTIABLE'
}

function prune (source: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || value === null) continue
    if (typeof value === 'string' && !value.trim()) continue
    if (Array.isArray(value) && !value.length) continue
    out[key] = value
  }
  return out
}

function contactOf (input: DemandDraftInput | SupplyDraftInput): Record<string, unknown> {
  const contact = prune({
    contactName: text(input.contactName, 100),
    contactPhone: text(input.contactPhone, 40),
    contactWechat: text(input.contactWechat, 100),
    contactEmail: text(input.contactEmail, 254),
  })
  if (!contact.contactPhone && !contact.contactWechat && !contact.contactEmail) {
    throw new SupplyError('请至少填写一种联系方式（手机、微信或邮箱），平台发起匹配前必须提供', 'VALIDATION', 400)
  }
  return contact
}

function moneyOf (input: DemandDraftInput | SupplyDraftInput): Record<string, unknown> {
  const moneyMode = moneyModeOf(input.moneyMode)
  const amountMin = positive(input.amountMin)
  const amountMax = positive(input.amountMax)
  if (moneyMode !== 'NEGOTIABLE' && amountMin === undefined && amountMax === undefined) {
    throw new SupplyError('请填写报价金额，或把计价方式改为「面议」', 'VALIDATION', 400)
  }
  if (amountMin !== undefined && amountMax !== undefined && amountMin > amountMax) {
    throw new SupplyError('最低价不能高于最高价', 'VALIDATION', 400)
  }
  return prune({
    moneyMode,
    currency: 'AWCOIN',
    amountMin,
    amountMax,
    unitLabel: text(input.unitLabel, 80),
  })
}

/** 需求草稿：严格的字段名与平台 MCP schema 对齐，避免 additionalProperties=false 被拒。 */
export function normalizeDemandDraft (input: DemandDraftInput): { draft: Record<string, unknown>; title: string; subcategoryId: string } {
  const title = required(input.title, '需求标题', 200)
  const description = required(input.description, '需求描述', 20_000)
  const subcategoryId = required(input.subcategoryId, '需求类目', 100)
  const demandMode = input.demandMode === 'BOUNTY' ? 'BOUNTY' : 'STANDARD'
  const communicationMode = input.communicationMode === 'AI_AGENT' ? 'AI_AGENT' : 'MANUAL'
  const geoMatchMode = input.geoMatchMode === 'REGION' || input.geoMatchMode === 'RADIUS' ? input.geoMatchMode : 'NONE'
  const target = Number(input.targetSupplierCount)
  const targetSupplierCount = target === 3 || target === 10 ? target : 5
  const communicationGoal = text(input.communicationGoal, 2000) || text(input.expectedOutcome, 2000) || `就「${title}」与承接方沟通需求细节、报价与交付`
  const a2aConfig = prune({
    discoveryMode: 'AI_SEARCH',
    communicationMode,
    communicationGoal,
    targetSupplierCount,
    geoMatchMode,
    province: text(input.province, 80),
    city: text(input.city, 80),
    addressDetail: text(input.addressDetail, 500),
    longitude: coordinate(input.longitude, -180, 180),
    latitude: coordinate(input.latitude, -90, 90),
    radiusKm: positive(input.radiusKm),
  })
  if (geoMatchMode === 'REGION' && (!a2aConfig.province || !a2aConfig.city)) {
    throw new SupplyError('区域匹配需要同时填写省份和城市', 'VALIDATION', 400)
  }
  if (geoMatchMode === 'RADIUS' && (a2aConfig.longitude === undefined || a2aConfig.latitude === undefined || a2aConfig.radiusKm === undefined)) {
    throw new SupplyError('半径匹配需要经度、纬度与半径', 'VALIDATION', 400)
  }
  const draft = prune({
    title,
    description,
    demandMode,
    subcategoryId,
    ...moneyOf(input),
    tags: texts(input.tags, 30, 80),
    expectedOutcome: text(input.expectedOutcome, 20_000),
    mustHaves: texts(input.mustHaves, 50, 500),
    startAt: text(input.startAt, 80),
    deadline: text(input.deadline, 80),
    deliverables: text(input.deliverables, 20_000),
    acceptanceCriteria: text(input.acceptanceCriteria, 20_000),
    referenceLinks: texts(input.referenceLinks, 30, 2048).filter(link => /^https?:\/\//i.test(link)),
    attributes: record(input.attributes),
    replyEmailEnabled: input.replyEmailEnabled === true,
    replyEmail: text(input.replyEmail, 254),
    expiresAt: text(input.expiresAt, 80),
    ...contactOf(input),
    a2aConfig,
  })
  return { draft, title, subcategoryId }
}

/** 服务草稿：报价说明与服务区域是平台发布前的必填项。 */
export function normalizeSupplyDraft (input: SupplyDraftInput): { draft: Record<string, unknown>; title: string; subcategoryId: string } {
  const title = required(input.title, '服务标题', 200)
  const description = required(input.description, '服务描述', 20_000)
  const subcategoryId = required(input.subcategoryId, '服务类目', 100)
  const priceDescription = required(input.priceDescription, '报价说明', 20_000)
  const mode = input.serviceAreaMode === 'NATIONWIDE' || input.serviceAreaMode === 'REGION' || input.serviceAreaMode === 'RADIUS'
    ? input.serviceAreaMode
    : 'REMOTE'
  const serviceArea = prune({
    mode,
    province: text(input.province, 80),
    city: text(input.city, 80),
    addressDetail: text(input.addressDetail, 500),
    longitude: coordinate(input.longitude, -180, 180),
    latitude: coordinate(input.latitude, -90, 90),
    radiusKm: positive(input.radiusKm),
  })
  if (mode === 'REGION' && (!serviceArea.province || !serviceArea.city)) {
    throw new SupplyError('区域服务需要同时填写省份和城市', 'VALIDATION', 400)
  }
  if (mode === 'RADIUS' && (serviceArea.longitude === undefined || serviceArea.latitude === undefined || serviceArea.radiusKm === undefined)) {
    throw new SupplyError('半径服务需要经度、纬度与半径', 'VALIDATION', 400)
  }
  const deliveryMode = input.deliveryMode === 'REMOTE' || input.deliveryMode === 'ONSITE' || input.deliveryMode === 'HYBRID'
    ? input.deliveryMode
    : undefined
  const draft = prune({
    title,
    description,
    subcategoryId,
    ...moneyOf(input),
    tags: texts(input.tags, 30, 80),
    deliveryMode,
    responseTime: text(input.responseTime, 200),
    qualifications: text(input.qualifications, 20_000),
    priceDescription,
    highlights: texts(input.highlights, 50, 500),
    cases: text(input.cases, 20_000),
    referenceLinks: texts(input.referenceLinks, 30, 2048).filter(link => /^https?:\/\//i.test(link)),
    attributes: record(input.attributes),
    expiresAt: text(input.expiresAt, 80),
    ...contactOf(input),
    serviceArea,
  })
  return { draft, title, subcategoryId }
}

export function listingIdOf (payload: Record<string, unknown>): string {
  const data = record(payload.data)
  const listing = record(data.listing)
  const id = text(payload.listingId, 120) || text(data.listingId, 120) || text(listing.id, 120) || text(payload.id, 120)
  if (!id) throw new SupplyError('平台未返回挂单标识', 'AIWORKIN_REJECTED', 502)
  return id
}

export function matchRunIdOf (payload: Record<string, unknown>): string {
  const data = record(payload.data)
  return text(payload.matchRunId, 160) || text(data.matchRunId, 160) || text(record(data.matchRun).id, 160)
}

export function statusOf (payload: Record<string, unknown>, fallback = 'DRAFT'): string {
  const data = record(payload.data)
  return text(payload.status, 40) || text(data.status, 40) || text(record(data.listing).status, 40) || fallback
}

export function listingOf (value: unknown): MarketListingSummary {
  const row = record(value)
  return {
    id: text(row.id, 160),
    direction: text(row.direction, 20),
    title: text(row.title, 200),
    description: text(row.description, 4000),
    categoryKey: text(row.categoryKey, 120),
    subcategoryId: text(row.subcategoryId, 120) || text(record(row.subcategory).id, 120),
    province: text(row.province, 80),
    city: text(row.city, 80),
    status: text(row.status, 40),
    ownerUserId: text(row.ownerUserId, 160),
    raw: row,
  }
}

export function pageOf (value: unknown): MarketPage {
  const row = record(value)
  const list = Array.isArray(row.list) ? row.list : Array.isArray(row.items) ? row.items : []
  return {
    list: list.slice(0, 200).flatMap((item) => {
      const summary = listingOf(item)
      return summary.id ? [summary.raw] : []
    }),
    total: Number(row.total) || list.length,
    page: Number(row.page) || 1,
    pageSize: Number(row.pageSize) || list.length,
  }
}

export function candidateOf (value: unknown): SupplierCandidate | null {
  const row = record(value)
  const id = text(row.serviceListingId, 160) || text(row.listingId, 160) || text(row.id, 160)
  if (!id) return null
  const reasons = Array.isArray(row.reasons) ? row.reasons.map(item => text(item, 300)).filter(Boolean) : []
  const score = Number(row.score ?? row.matchScore)
  return {
    serviceListingId: id,
    title: text(row.title, 200) || text(record(row.listing).title, 200),
    summary: text(row.summary, 2000) || text(row.description, 2000) || text(record(row.listing).description, 2000),
    score: Number.isFinite(score) ? score : null,
    reasons,
    raw: row,
  }
}

export function candidatesOf (payload: Record<string, unknown>): SupplierCandidate[] {
  const data = record(payload.data)
  const source = Array.isArray(data.candidates) ? data.candidates
    : Array.isArray(payload.candidates) ? payload.candidates
      : Array.isArray(data.list) ? data.list
        : []
  return source.flatMap((item) => {
    const candidate = candidateOf(item)
    return candidate ? [candidate] : []
  })
}

export function itemsOf (payload: Record<string, unknown>): { items: Array<Record<string, unknown>>; nextCursor: string; total: number } {
  const data = record(payload.data)
  const source = Array.isArray(data.list) ? data.list
    : Array.isArray(data.items) ? data.items
      : Array.isArray(data.conversations) ? data.conversations
        : Array.isArray(payload.list) ? payload.list
          : []
  return {
    items: source.slice(0, 200).map(record),
    nextCursor: text(data.nextCursor, 512) || text(data.cursor, 512),
    total: Number(data.total) || source.length,
  }
}

export function storeDemand (store: StoreData, listingId: string): StoreData['demands'][number] | undefined {
  return store.demands.find(item => item.listingId === listingId)
}
