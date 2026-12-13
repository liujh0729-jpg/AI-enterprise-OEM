export type Direction = 'DEMAND' | 'SUPPLY'
export type MoneyMode = 'FIXED' | 'STARTING' | 'RANGE' | 'NEGOTIABLE'
export type DemandMode = 'STANDARD' | 'BOUNTY'
export type DeliveryMode = 'REMOTE' | 'ONSITE' | 'HYBRID'
export type GeoMatchMode = 'NONE' | 'REGION' | 'RADIUS'
export type ServiceAreaMode = 'REMOTE' | 'NATIONWIDE' | 'REGION' | 'RADIUS'
export type CommunicationMode = 'MANUAL' | 'AI_AGENT'

export interface MarketQuery {
  direction: Direction
  keyword?: string
  province?: string
  city?: string
  category?: string
  page?: number
  pageSize?: number
}

export interface MarketPage {
  list: Array<Record<string, unknown>>
  total: number
  page: number
  pageSize: number
}

export interface DemandRecord {
  listingId: string
  matchRunId: string
  title: string
  subcategoryId: string
  status: string
  createdAt: string
  updatedAt: string
}

export interface StoreData {
  version: 1
  demands: DemandRecord[]
  idempotency: Record<string, string>
}

export interface ContactInput {
  contactName?: string
  contactPhone?: string
  contactWechat?: string
  contactEmail?: string
}

export interface DemandDraftInput extends ContactInput {
  title?: unknown
  description?: unknown
  subcategoryId?: unknown
  demandMode?: unknown
  moneyMode?: unknown
  amountMin?: unknown
  amountMax?: unknown
  unitLabel?: unknown
  tags?: unknown
  expectedOutcome?: unknown
  mustHaves?: unknown
  startAt?: unknown
  deadline?: unknown
  deliverables?: unknown
  acceptanceCriteria?: unknown
  referenceLinks?: unknown
  attributes?: unknown
  replyEmailEnabled?: unknown
  replyEmail?: unknown
  expiresAt?: unknown
  communicationMode?: unknown
  targetSupplierCount?: unknown
  communicationGoal?: unknown
  geoMatchMode?: unknown
  province?: unknown
  city?: unknown
  addressDetail?: unknown
  longitude?: unknown
  latitude?: unknown
  radiusKm?: unknown
}

export interface SupplyDraftInput extends ContactInput {
  title?: unknown
  description?: unknown
  subcategoryId?: unknown
  moneyMode?: unknown
  amountMin?: unknown
  amountMax?: unknown
  unitLabel?: unknown
  tags?: unknown
  deliveryMode?: unknown
  responseTime?: unknown
  qualifications?: unknown
  priceDescription?: unknown
  highlights?: unknown
  cases?: unknown
  referenceLinks?: unknown
  attributes?: unknown
  expiresAt?: unknown
  serviceAreaMode?: unknown
  province?: unknown
  city?: unknown
  addressDetail?: unknown
  longitude?: unknown
  latitude?: unknown
  radiusKm?: unknown
}

export interface MarketListingSummary {
  id: string
  direction: string
  title: string
  description: string
  categoryKey: string
  subcategoryId: string
  province: string
  city: string
  status: string
  ownerUserId: string
  raw: Record<string, unknown>
}

export interface SupplierCandidate {
  serviceListingId: string
  title: string
  summary: string
  score: number | null
  reasons: string[]
  raw: Record<string, unknown>
}

export interface PluginStatus {
  configured: boolean
  maskedKey: string
  source: string
  baseUrl: string
  keySharedWith: 'AIPDD API Key'
  appearance: 'follow' | 'light' | 'dark'
}
