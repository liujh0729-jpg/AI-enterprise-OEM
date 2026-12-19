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

/** 平台授权凭证：token 只存本地库，从不回显到面板。 */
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

const ZERO_COUNTERS: Record<HubCounterKey, number> = {
  accounts: 0, groups: 0, works: 0, monitors: 0, commentWatches: 0, danmakuWatches: 0,
  collections: 0, feeds: 0, dmThreads: 0, dmMessages: 0, publishes: 0, queueTasks: 0,
  growthWatches: 0, growthSnapshots: 0, growthAlerts: 0, notifications: 0, webhooks: 0,
  riskEvents: 0, transcripts: 0, shares: 0, comments: 0, danmaku: 0,
  credentials: 0, mediaAssets: 0, draftGroups: 0, drafts: 0, analyticsSnapshots: 0,
  engagementTasks: 0, engagementRecords: 0, matrixPlans: 0, sniffed: 0, downloadTasks: 0,
}

function emptyHub (): HubDatabase {
  return {
    version: 1,
    counters: { ...ZERO_COUNTERS },
    accounts: [], monitors: [], works: [], collections: [], feeds: [], dmThreads: [],
    publishes: [], queueTasks: [], growthWatches: [], growthSnapshots: [], growthAlerts: [],
    notifications: [], webhooks: [], riskEvents: [], transcripts: [],
    credentials: [], mediaAssets: [], draftGroups: [], drafts: [], analyticsSnapshots: [],
    engagementTasks: [], engagementRecords: [], matrixPlans: [], sniffed: [], downloadTasks: [],
  }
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
    accounts: list('accounts'), monitors: list('monitors'), works: list('works'),
    collections: list('collections'), feeds: list('feeds'), dmThreads: list('dmThreads'),
    publishes: list('publishes'), queueTasks: list('queueTasks'),
    growthWatches: list('growthWatches'), growthSnapshots: list('growthSnapshots'),
    growthAlerts: list('growthAlerts'), notifications: list('notifications'),
    webhooks: list('webhooks'), riskEvents: list('riskEvents'), transcripts: list('transcripts'),
    credentials: list('credentials'), mediaAssets: list('mediaAssets'), draftGroups: list('draftGroups'),
    drafts: list('drafts'), analyticsSnapshots: list('analyticsSnapshots'),
    engagementTasks: list('engagementTasks'), engagementRecords: list('engagementRecords'),
    matrixPlans: list('matrixPlans'), sniffed: list('sniffed'), downloadTasks: list('downloadTasks'),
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
