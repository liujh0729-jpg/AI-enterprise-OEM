/**
 * 新媒体矩阵运营的本地状态库。
 *
 * 与营销主库（store.json）分开，落在 `<营销数据根>/hub/state.json`：
 * 账号、监控任务、作品、采集任务、私信会话、发布任务、增长快照、通知、风控事件等。
 * 写入串行化并原子落盘；读取旧文件时按默认结构补齐缺失集合。
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonFile } from '../../shared/json-store.ts'

export type HubCounterKey =
  | 'accounts' | 'groups' | 'works' | 'monitors' | 'commentWatches' | 'danmakuWatches'
  | 'collections' | 'feeds' | 'dmThreads' | 'dmMessages' | 'publishes' | 'queueTasks'
  | 'growthWatches' | 'growthSnapshots' | 'growthAlerts' | 'notifications' | 'webhooks'
  | 'riskEvents' | 'transcripts' | 'shares' | 'comments' | 'danmaku'
  | 'credentials' | 'mediaAssets' | 'draftGroups' | 'drafts' | 'analyticsSnapshots'
  | 'engagementTasks' | 'engagementRecords' | 'matrixPlans' | 'sniffed' | 'downloadTasks'
  | 'intelLeads' | 'intelFeedback'

export interface HubAccount {
  id: number
  platform: string
  name: string
  handle: string
  avatar: string
  profileDir: string
  proxy: string
  status: 'ACTIVE' | 'EXPIRED' | 'RISK' | 'LOGGED_OUT'
  role: string
  group: string
  followers: number
  prevFollowers: number
  lastSyncAt: string
  createdAt: string
  /** 多维标签与置顶（矩阵归类用，旧数据缺省按空 / false 处理）。 */
  tags?: string[]
  pinned?: boolean
  /** 登录态来源：内置浏览器扫码登录、导入的 Cookie / Token，或未标记。 */
  credentialKind?: 'qr' | 'cookie' | 'token' | ''
  /** 登录后的账号主页链接（用于打开主页与同步作品）。 */
  homeUrl?: string
}

/** 跨平台矩阵分组：账号通过 group 名称归属，组可以独立存在（还没有账号时也能先建）。 */
export interface HubAccountGroup {
  id: number
  name: string
  color: string
  region: string
  note: string
  createdAt: string
}

export interface HubMonitor {
  id: number
  kind: 'PROFILE' | 'COMMENT' | 'DANMAKU'
  platform: string
  accountId: number
  target: string
  targetName: string
  frequency: string
  alias: string
  group: string
  tags: string[]
  status: 'RUNNING' | 'PAUSED'
  downloaded: number
  lastScanAt: string
  nextScanAt: string
  createdAt: string
}

export interface HubWork {
  id: number
  platform: string
  accountId: number
  monitorId: number
  workId: string
  title: string
  author: string
  url: string
  cover: string
  kind: 'VIDEO' | 'GALLERY'
  likes: number
  comments: number
  plays: number
  publishedAt: string
  capturedAt: string
  downloadStatus: 'PENDING' | 'DOWNLOADING' | 'DONE' | 'FAILED' | 'RECORDED'
  localPath: string
}

export interface HubCollection {
  id: number
  platform: string
  accountId: number
  sourceType: 'keyword' | 'creator' | 'favorite_all' | 'favorite_board' | 'account_works'
  keywords: string[]
  maxWorksPerKeyword: number
  maxComments: number
  downloadMedia: boolean
  status: 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELLED'
  foundWorks: number
  foundComments: number
  createdAt: string
  finishedAt: string
}

export interface HubFeedWatch {
  id: number
  platform: string
  accountId: number
  title: string
  interval: string
  dailyLimit: number
  collectedToday: number
  status: 'RUNNING' | 'PAUSED'
  lastRunAt: string
  createdAt: string
}

export interface HubDmThread {
  id: number
  platform: string
  accountId: number
  peerName: string
  peerHandle: string
  lastMessage: string
  unread: number
  updatedAt: string
}

export interface HubPublishTask {
  id: number
  platform: string
  accountIds: number[]
  title: string
  body: string
  topics: string[]
  media: string[]
  cover: string
  mode: 'DIRECT' | 'PLATFORM_DRAFT' | 'LOCAL_DRAFT'
  status: 'DRAFT' | 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELLED' | 'UNKNOWN'
  scheduledAt: string
  error: string
  resultUrl: string
  createdAt: string
}

export interface HubQueueTask {
  id: number
  kind: string
  platform: string
  accountId: number
  label: string
  detail: string
  status: 'WAITING' | 'RUNNING' | 'RISK_DELAY' | 'FAILED' | 'DONE'
  progress: number
  createdAt: string
  updatedAt: string
}

export interface HubGrowthWatch {
  id: number
  platform: string
  workUrl: string
  title: string
  interval: string
  rules: Array<{ metric: string; condition: string; threshold: number; windowMinutes: number }>
  status: 'RUNNING' | 'PAUSED'
  lastRunAt: string
}

export interface HubGrowthSnapshot {
  id: number
  watchId: number
  at: string
  plays: number
  likes: number
  comments: number
}

export interface HubGrowthAlert {
  id: number
  watchId: number
  at: string
  metric: string
  detail: string
  pushed: string[]
}

export interface HubNotification {
  id: number
  channel: string
  event: string
  content: string
  ok: boolean
  elapsedMs: number
  at: string
}

export interface HubWebhook {
  id: number
  name: string
  url: string
  events: string[]
  secretRef: string
  enabled: boolean
  lastStatus: string
  lastAt: string
}

export interface HubRiskEvent {
  id: number
  accountId: number
  platform: string
  kind: string
  level: string
  detail: string
  at: string
}

export interface HubTranscript {
  id: number
  workUrl: string
  workTitle: string
  mode: 'SUBTITLE' | 'ASR' | 'OCR'
  text: string
  analysis: string
  status: 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED'
  createdAt: string
}

export interface HubDatabase {
  version: 1
  counters: Record<HubCounterKey, number>
  accounts: HubAccount[]
  /** 跨平台矩阵分组（账号通过 group 名称归属；组可独立存在）。 */
  accountGroups: HubAccountGroup[]
  monitors: HubMonitor[]
  works: HubWork[]
  collections: HubCollection[]
  feeds: HubFeedWatch[]
  dmThreads: HubDmThread[]
  publishes: HubPublishTask[]
  queueTasks: HubQueueTask[]
  growthWatches: HubGrowthWatch[]
  growthSnapshots: HubGrowthSnapshot[]
  growthAlerts: HubGrowthAlert[]
  notifications: HubNotification[]
  webhooks: HubWebhook[]
  riskEvents: HubRiskEvent[]
  transcripts: HubTranscript[]
  // ---- 以下集合对应 AiToEarn 移植过来的矩阵运营能力（凭证、媒体、草稿、数据快照、互动、矩阵计划）。----
  credentials: HubCredential[]
  mediaAssets: HubMediaAsset[]
  draftGroups: HubDraftGroup[]
  drafts: HubDraft[]
  analyticsSnapshots: HubAnalyticsSnapshot[]
  engagementTasks: HubEngagementTask[]
  engagementRecords: HubEngagementRecord[]
  matrixPlans: HubMatrixPlan[]
  // ---- 资源嗅探与下载任务（移植自 res-downloader / Videdown）。----
  sniffed: HubSniffedResource[]
  downloadTasks: HubDownloadTask[]
  intelLeads: HubIntelLead[]
  intelFeedback: HubIntelFeedback[]
}

/** 嗅探到的媒体资源：类型来自 MimeMap，下载状态与本地文件同下载任务关联。 */
export interface HubSniffedResource {
  id: number
  url: string
  domain: string
  mime: string
  type: 'video' | 'audio' | 'image' | 'm3u8' | 'live' | 'stream' | 'table' | 'doc' | 'pdf' | 'font' | 'other'
  suffix: string
  size: number
  description: string
  platform: string
  status: 'READY' | 'QUEUED' | 'RUNNING' | 'DONE' | 'ERROR'
  localPath: string
  taskId: number
  createdAt: string
}

/** 下载任务：分片并发下载、进度、速度、暂停与失败原因。 */
export interface HubDownloadTask {
  id: number
  resourceIds: number[]
  title: string
  url: string
  status: 'WAITING' | 'RUNNING' | 'PAUSED' | 'MERGING' | 'DONE' | 'FAILED' | 'CANCELLED'
  progress: number
  received: number
  total: number
  speed: number
  eta: number
  error: string
  localPath: string
  createdAt: string
  updatedAt: string
}

/**
 * 平台授权凭证：token 只存本地库，从不回显到面板。
 *
 * 存储边界：accessToken/refreshToken 以明文存在 hub/state.json，文件由 writeJsonFile 以 0600
 * 原子写入（目录 0700），只挡住同机其它用户；同用户的其它进程、备份与同步目录都能读到，
 * 因此这里不是密钥保险箱。宿主凭据服务（ctx.credentials）才是长期归属，迁移由
 * hub-credentials.ts 的读写方负责。
 */
export interface HubCredential {
  id: number
  platform: string
  accountId: number
  accessToken: string
  refreshToken: string
  expiresAt: string
  refreshExpiresAt: string
  scope: string
  status: 'ACTIVE' | 'EXPIRED' | 'REVOKED'
  updatedAt: string
}

/** 媒体资产：文件落在数字资产本地仓库，这里存索引。 */
export interface HubMediaAsset {
  id: number
  name: string
  path: string
  mime: string
  size: number
  kind: 'VIDEO' | 'IMAGE' | 'AUDIO' | 'TEXT'
  sha256: string
  groupId: number
  createdAt: string
}

/** 媒体资源组（素材分组）。 */
export interface HubDraftGroup {
  id: number
  name: string
  description: string
  createdAt: string
}

/** 草稿：可一次性分发到多个平台，平台差异参数存在 platformOptions。 */
export interface HubDraft {
  id: number
  groupId: number
  title: string
  desc: string
  topics: string[]
  mediaIds: number[]
  platformOptions: Record<string, Record<string, unknown>>
  status: 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'FAILED'
  publishAt: string
  createdAt: string
  updatedAt: string
}

/** 平台数据快照：账号或作品维度的指标。 */
export interface HubAnalyticsSnapshot {
  id: number
  scope: 'ACCOUNT' | 'WORK'
  platform: string
  refId: string
  at: string
  metrics: Record<string, number>
}

/** 互动任务：点赞、评论、回复、关注等写操作的待执行队列。 */
export interface HubEngagementTask {
  id: number
  kind: string
  platform: string
  accountId: number
  targetUrl: string
  content: string
  model: string
  status: 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELLED'
  createdAt: string
}

export interface HubEngagementRecord {
  id: number
  taskId: number
  platform: string
  action: string
  targetId: string
  content: string
  status: string
  at: string
}

/** 矩阵发布计划：一批账号 + 一批草稿的错峰分发。 */
export interface HubMatrixPlan {
  id: number
  name: string
  status: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'DONE'
  accountIds: number[]
  draftSupply: 'CONSUME' | 'REUSE'
  createdAt: string
}

/** 线索：采集到的一条潜在客户记录。事实（原话、来源、指标）与分析（评分、理由、话术）分开存放。 */
export interface HubIntelLead {
  id: number
  source: string
  platform: string
  name: string
  contact: string
  region: string
  industry: string
  quote: string
  intentWords: string[]
  intentLevel: 'HIGH' | 'MEDIUM' | 'LOW'
  needType: string
  score: number
  grade: 'A' | 'B' | 'C'
  scoreReasons: string[]
  angle: string
  stage: 'INTENT' | 'TENDER' | 'NEGOTIATION' | 'AWARDED' | 'CONTRACT' | ''
  amount: number
  dedupeKey: string
  status: 'NEW' | 'CONTACTED' | 'REPLIED' | 'QUALIFIED' | 'WON' | 'LOST' | 'DROPPED'
  notes: string
  createdAt: string
  updatedAt: string
}

/** 线索反馈：准/不准标注，用来修正后续评分权重。 */
export interface HubIntelFeedback {
  id: number
  leadId: number
  label: 'GOOD' | 'BAD' | 'MAYBE'
  reason: string
  at: string
}

const ZERO_COUNTERS: Record<HubCounterKey, number> = {
  accounts: 0, groups: 0, works: 0, monitors: 0, commentWatches: 0, danmakuWatches: 0,
  collections: 0, feeds: 0, dmThreads: 0, dmMessages: 0, publishes: 0, queueTasks: 0,
  growthWatches: 0, growthSnapshots: 0, growthAlerts: 0, notifications: 0, webhooks: 0,
  riskEvents: 0, transcripts: 0, shares: 0, comments: 0, danmaku: 0,
  credentials: 0, mediaAssets: 0, draftGroups: 0, drafts: 0, analyticsSnapshots: 0,
  engagementTasks: 0, engagementRecords: 0, matrixPlans: 0, sniffed: 0, downloadTasks: 0,
  intelLeads: 0, intelFeedback: 0,
}

function emptyHub (): HubDatabase {
  return {
    version: 1,
    counters: { ...ZERO_COUNTERS },
    accounts: [], accountGroups: [], monitors: [], works: [], collections: [], feeds: [], dmThreads: [],
    publishes: [], queueTasks: [], growthWatches: [], growthSnapshots: [], growthAlerts: [],
    notifications: [], webhooks: [], riskEvents: [], transcripts: [],
    credentials: [], mediaAssets: [], draftGroups: [], drafts: [], analyticsSnapshots: [],
    engagementTasks: [], engagementRecords: [], matrixPlans: [], sniffed: [], downloadTasks: [],
    intelLeads: [], intelFeedback: [],
  }
}

type HubRecord = Record<string, unknown>

const INTENT_LEVELS: ReadonlySet<string> = new Set(['HIGH', 'MEDIUM', 'LOW'])
const LEAD_GRADES: ReadonlySet<string> = new Set(['A', 'B', 'C'])
const LEAD_STAGES: ReadonlySet<string> = new Set(['INTENT', 'TENDER', 'NEGOTIATION', 'AWARDED', 'CONTRACT', ''])
const LEAD_STATUSES: ReadonlySet<string> = new Set(['NEW', 'CONTACTED', 'REPLIED', 'QUALIFIED', 'WON', 'LOST', 'DROPPED'])
const FEEDBACK_LABELS: ReadonlySet<string> = new Set(['GOOD', 'BAD', 'MAYBE'])

function asRecord (value: unknown): HubRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as HubRecord : null
}

function asText (value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return fallback
}

function asNumber (value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  return Number.isFinite(parsed) ? parsed : fallback
}

/** 只保留字符串元素：下游会直接遍历或 join，非数组/非字符串元素会让它抛错。 */
function asTextList (value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function asEnum<T extends string> (value: unknown, allowed: ReadonlySet<string>, fallback: T): T {
  return typeof value === 'string' && allowed.has(value) ? value as T : fallback
}

/**
 * 线索逐条归一化：state.json 是磁盘边界，可能是旧版本或手工改坏的内容。
 * 非对象条目与没有正整数 id 的条目丢弃；枚举非法时落到安全默认（最低意向、C 级、NEW）。
 */
function normalizeIntelLead (value: unknown): HubIntelLead | null {
  const row = asRecord(value)
  const id = asNumber(row?.id)
  if (!row || !Number.isInteger(id) || id <= 0) return null
  return {
    id,
    source: asText(row.source),
    platform: asText(row.platform),
    name: asText(row.name),
    contact: asText(row.contact),
    region: asText(row.region),
    industry: asText(row.industry),
    quote: asText(row.quote),
    intentWords: asTextList(row.intentWords),
    intentLevel: asEnum(row.intentLevel, INTENT_LEVELS, 'LOW'),
    needType: asText(row.needType),
    score: asNumber(row.score),
    grade: asEnum(row.grade, LEAD_GRADES, 'C'),
    scoreReasons: asTextList(row.scoreReasons),
    angle: asText(row.angle),
    stage: asEnum(row.stage, LEAD_STAGES, ''),
    amount: asNumber(row.amount),
    dedupeKey: asText(row.dedupeKey),
    status: asEnum(row.status, LEAD_STATUSES, 'NEW'),
    notes: asText(row.notes),
    createdAt: asText(row.createdAt),
    updatedAt: asText(row.updatedAt),
  }
}

/** 反馈逐条归一化：非法 label 落到 MAYBE，不丢有效 leadId 的标注。 */
function normalizeIntelFeedback (value: unknown): HubIntelFeedback | null {
  const row = asRecord(value)
  const id = asNumber(row?.id)
  if (!row || !Number.isInteger(id) || id <= 0) return null
  return {
    id,
    leadId: asNumber(row.leadId),
    label: asEnum(row.label, FEEDBACK_LABELS, 'MAYBE'),
    reason: asText(row.reason),
    at: asText(row.at),
  }
}

function normalizeRows<T> (value: unknown, normalize: (row: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return []
  const rows: T[] = []
  for (const row of value) {
    const normalized = normalize(row)
    if (normalized) rows.push(normalized)
  }
  return rows
}

function normalizeHub (raw: unknown): HubDatabase {
  const base = emptyHub()
  if (!raw || typeof raw !== 'object') return base
  const input = raw as Partial<HubDatabase>
  const list = <K extends keyof HubDatabase>(key: K): HubDatabase[K] =>
    (Array.isArray(input[key]) ? input[key] : base[key]) as HubDatabase[K]
  return {
    version: 1,
    counters: { ...base.counters, ...(input.counters || {}) },
    accounts: list('accounts'), accountGroups: list('accountGroups'), monitors: list('monitors'), works: list('works'),
    collections: list('collections'), feeds: list('feeds'), dmThreads: list('dmThreads'),
    publishes: list('publishes'), queueTasks: list('queueTasks'),
    growthWatches: list('growthWatches'), growthSnapshots: list('growthSnapshots'),
    growthAlerts: list('growthAlerts'), notifications: list('notifications'),
    webhooks: list('webhooks'), riskEvents: list('riskEvents'), transcripts: list('transcripts'),
    credentials: list('credentials'), mediaAssets: list('mediaAssets'), draftGroups: list('draftGroups'),
    drafts: list('drafts'), analyticsSnapshots: list('analyticsSnapshots'),
    engagementTasks: list('engagementTasks'), engagementRecords: list('engagementRecords'),
    matrixPlans: list('matrixPlans'), sniffed: list('sniffed'), downloadTasks: list('downloadTasks'),
    intelLeads: normalizeRows(input.intelLeads, normalizeIntelLead),
    intelFeedback: normalizeRows(input.intelFeedback, normalizeIntelFeedback),
  }
}

export class HubStore {
  private data: HubDatabase | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor (private readonly dir: string) {}

  private file (): string { return join(this.dir, 'state.json') }

  async init (): Promise<void> {
    try {
      this.data = normalizeHub(JSON.parse(await readFile(this.file(), 'utf8')))
    } catch {
      this.data = emptyHub()
      await writeJsonFile(this.file(), this.data)
    }
  }

  snapshot (): HubDatabase {
    if (!this.data) throw new Error('新媒体矩阵运营数据库尚未初始化')
    return structuredClone(this.data)
  }

  async mutate<T> (work: (db: HubDatabase) => T | Promise<T>): Promise<T> {
    const task = this.queue.then(async () => {
      if (!this.data) throw new Error('新媒体矩阵运营数据库尚未初始化')
      const draft = structuredClone(this.data)
      const result = await work(draft)
      await writeJsonFile(this.file(), draft)
      this.data = draft
      return result
    })
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  nextId (db: HubDatabase, key: HubCounterKey): number {
    const next = (db.counters[key] || 0) + 1
    db.counters[key] = next
    return next
  }
}
