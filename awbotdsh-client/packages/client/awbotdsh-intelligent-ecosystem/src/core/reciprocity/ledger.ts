/**
 * 贡献账本（设计 §14.6、§15.3）：节点与应用双层，四个计量口径
 * `consumedBytes` / `servedBytes` / `relayBytes` / `liveRelayBytes`。
 *
 * 应用维度按 30 天滚动窗口判定「只消费不贡献」：窗口内贡献为零、消费非零，
 * 且距首次记账或最近一次贡献已满 30 天，该应用降为只读（可浏览、不可下载与入房），
 * 恢复任一贡献立即解除。节点维度对 7 天内零上传且消费超过 1GiB 的节点给出只读建议，
 * 由互惠准入服务决定是否拒绝消费。
 *
 * 记账按 UTC 日分桶以便窗口计算；落盘走共享原子写（0600），文件只保存聚合值。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/core/reciprocity/ledger
 */
import { readJsonFile, writeJsonFile } from '../../shared/json-store.ts'

/** 可记账的计量口径。 */
export type LedgerKind = 'consumed' | 'served' | 'relay' | 'liveRelay'

/** 全部合法口径；未知口径一律拒绝，避免账本里出现无法解释的键。 */
export const LEDGER_KINDS: readonly LedgerKind[] = ['consumed', 'served', 'relay', 'liveRelay']

/** 四个口径的字节合计。 */
export interface LedgerTotals {
  consumedBytes: number
  servedBytes: number
  relayBytes: number
  liveRelayBytes: number
}

/** 应用账本对外状态。 */
export interface AppLedgerState {
  appId: string
  /** 全生命周期累计值。 */
  totals: LedgerTotals
  /** 最近 {@link ContributionLedgerOptions.windowDays} 天的累计值。 */
  window: LedgerTotals
  /** 首次记账时间（毫秒）；从未记账为 null。 */
  firstSeenAt: number | null
  /** 最近一次贡献（served/relay/liveRelay）时间（毫秒）；从未贡献为 null。 */
  lastContributionAt: number | null
  /** 是否已降为只读（30 天零贡献且有消费）。 */
  readOnly: boolean
}

/** 节点账本对外状态。 */
export interface NodeLedgerState {
  totals: LedgerTotals
  /** 最近 7 天的累计值。 */
  window: LedgerTotals
  /** 最近 7 天零上传且消费超过阈值。 */
  readOnly: boolean
}

/** 账本快照：节点总账、各应用账与只读应用清单。 */
export interface LedgerSummary {
  node: NodeLedgerState
  apps: Record<string, AppLedgerState>
  readOnlyApps: string[]
  /** 应用只读窗口天数。 */
  windowDays: number
}

/** 账本参数错误；调用方按 code 分支，不解析文案。 */
export type LedgerErrorCode = 'LEDGER_INVALID_KIND' | 'LEDGER_INVALID_BYTES' | 'LEDGER_INVALID_APP'

export class LedgerError extends Error {
  constructor(readonly code: LedgerErrorCode, message: string) {
    super(message)
    this.name = 'LedgerError'
  }
}

/** 构造参数：`file` 省略时纯内存，`now` 可注入时钟。 */
export interface ContributionLedgerOptions {
  /** 持久化文件；省略则只保存在内存里。 */
  file?: string
  /** 注入时钟（毫秒），默认 `Date.now`。 */
  now?: () => number
  /** 应用只读窗口，默认 30 天。 */
  windowDays?: number
  /** 日分桶保留天数，默认窗口 + 1 天；跨重启后仍能判定窗口。 */
  retentionDays?: number
  /** 节点只读的消费阈值，默认 1GiB。 */
  nodeReadOnlyConsumedBytes?: number
}

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_WINDOW_DAYS = 30
const DEFAULT_NODE_READ_ONLY_CONSUMED = 1024 * 1024 * 1024
const NODE_FAIRNESS_DAYS = 7
const APP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const STORE_VERSION = 1

type DayBucket = { consumed: number; served: number; relay: number; liveRelay: number }

interface AppEntry {
  firstSeenAt: number
  lastContributionAt: number | null
  totals: LedgerTotals
  days: Record<string, DayBucket>
}

interface LedgerFile {
  version: number
  node: { totals: LedgerTotals; days: Record<string, DayBucket> }
  apps: Record<string, AppEntry>
}

function emptyTotals(): LedgerTotals {
  return { consumedBytes: 0, servedBytes: 0, relayBytes: 0, liveRelayBytes: 0 }
}

function emptyBucket(): DayBucket {
  return { consumed: 0, served: 0, relay: 0, liveRelay: 0 }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteBytes(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null
}

/** 从落盘 JSON 恢复四个口径；缺字段按 0，非法字段整段丢弃。 */
function readTotals(value: unknown): LedgerTotals {
  const row = isRecord(value) ? value : {}
  return {
    consumedBytes: finiteBytes(row.consumedBytes) ?? 0,
    servedBytes: finiteBytes(row.servedBytes) ?? 0,
    relayBytes: finiteBytes(row.relayBytes) ?? 0,
    liveRelayBytes: finiteBytes(row.liveRelayBytes) ?? 0,
  }
}

function readDays(value: unknown): Record<string, DayBucket> {
  const days: Record<string, DayBucket> = {}
  if (!isRecord(value)) return days
  for (const [key, raw] of Object.entries(value)) {
    if (!/^\d+$/.test(key) || !isRecord(raw)) continue
    days[key] = {
      consumed: finiteBytes(raw.consumed) ?? 0,
      served: finiteBytes(raw.served) ?? 0,
      relay: finiteBytes(raw.relay) ?? 0,
      liveRelay: finiteBytes(raw.liveRelay) ?? 0,
    }
  }
  return days
}

function addTotals(into: LedgerTotals, kind: LedgerKind, bytes: number): void {
  switch (kind) {
    case 'consumed': into.consumedBytes += bytes; return
    case 'served': into.servedBytes += bytes; return
    case 'relay': into.relayBytes += bytes; return
    case 'liveRelay': into.liveRelayBytes += bytes; return
  }
}

function addBucket(into: DayBucket, kind: LedgerKind, bytes: number): void {
  switch (kind) {
    case 'consumed': into.consumed += bytes; return
    case 'served': into.served += bytes; return
    case 'relay': into.relay += bytes; return
    case 'liveRelay': into.liveRelay += bytes; return
  }
}

function isContribution(kind: LedgerKind): boolean {
  return kind !== 'consumed'
}

function windowTotals(days: Record<string, DayBucket>, fromDay: number, toDay: number): LedgerTotals {
  const totals = emptyTotals()
  for (const [key, bucket] of Object.entries(days)) {
    const day = Number(key)
    if (day < fromDay || day > toDay) continue
    totals.consumedBytes += bucket.consumed
    totals.servedBytes += bucket.served
    totals.relayBytes += bucket.relay
    totals.liveRelayBytes += bucket.liveRelay
  }
  return totals
}

function contributed(totals: LedgerTotals): number {
  return totals.servedBytes + totals.relayBytes + totals.liveRelayBytes
}

/**
 * 节点与应用双层账本。实例即账本所有者：并发 `record` 串行落盘，
 * 落盘失败向调用方抛出，不吞掉（账本丢失即失去准入依据）。
 */
export class ContributionLedger {
  private readonly file: string | null
  private readonly clock: () => number
  private readonly windowDays: number
  private readonly retentionDays: number
  private readonly nodeReadOnlyConsumedBytes: number
  private node: { totals: LedgerTotals; days: Record<string, DayBucket> } = { totals: emptyTotals(), days: {} }
  private readonly apps = new Map<string, AppEntry>()
  private loaded: Promise<void> | null = null
  private writeChain: Promise<void> = Promise.resolve()

  constructor(options: ContributionLedgerOptions = {}) {
    this.file = options.file ?? null
    this.clock = options.now ?? Date.now
    this.windowDays = Math.max(1, Math.floor(options.windowDays ?? DEFAULT_WINDOW_DAYS))
    this.retentionDays = Math.max(this.windowDays + 1, Math.floor(options.retentionDays ?? this.windowDays + 1))
    this.nodeReadOnlyConsumedBytes = Math.max(0, Math.floor(options.nodeReadOnlyConsumedBytes ?? DEFAULT_NODE_READ_ONLY_CONSUMED))
  }

  /** 从文件恢复账本；无文件或文件损坏时保持空账本。重复调用只加载一次。 */
  load(): Promise<void> {
    this.loaded ??= this.restore()
    return this.loaded
  }

  private async restore(): Promise<void> {
    if (!this.file) return
    const raw = await readJsonFile(this.file)
    if (!isRecord(raw) || raw.version !== STORE_VERSION || !isRecord(raw.node) || !isRecord(raw.apps)) return
    this.node = { totals: readTotals(raw.node.totals), days: readDays(raw.node.days) }
    for (const [appId, entry] of Object.entries(raw.apps)) {
      if (!APP_ID.test(appId) || !isRecord(entry)) continue
      const firstSeenAt = finiteBytes(entry.firstSeenAt)
      const lastContributionAt = entry.lastContributionAt === null ? null : finiteBytes(entry.lastContributionAt)
      if (firstSeenAt === null) continue
      this.apps.set(appId, {
        firstSeenAt,
        lastContributionAt,
        totals: readTotals(entry.totals),
        days: readDays(entry.days),
      })
    }
    this.prune()
  }

  /**
   * 记一笔账：`kind` 决定口径，`bytes` 必须是非负有限数（四舍五入到整字节）。
   * `appId` 给出时同时记入应用账；`served` / `relay` / `liveRelay` 会刷新最近贡献时间。
   * @param kind 计量口径
   * @param bytes 字节数
   * @param appId 应用标识；节点级记账省略
   * @returns 落盘完成后的 promise
   */
  async record(kind: LedgerKind, bytes: number, appId?: string): Promise<void> {
    if (!LEDGER_KINDS.includes(kind)) throw new LedgerError('LEDGER_INVALID_KIND', `未知计量口径：${kind}`)
    const amount = finiteBytes(bytes)
    if (amount === null) throw new LedgerError('LEDGER_INVALID_BYTES', `字节数必须是非负有限数：${bytes}`)
    if (appId !== undefined && !APP_ID.test(appId)) throw new LedgerError('LEDGER_INVALID_APP', `应用标识非法：${appId}`)
    await this.load()
    const now = this.clock()
    const day = String(Math.floor(now / DAY_MS))
    const bucket = this.node.days[day] ?? emptyBucket()
    addBucket(bucket, kind, amount)
    this.node.days[day] = bucket
    addTotals(this.node.totals, kind, amount)
    if (appId !== undefined) {
      const entry = this.apps.get(appId) ?? { firstSeenAt: now, lastContributionAt: null, totals: emptyTotals(), days: {} }
      const appBucket = entry.days[day] ?? emptyBucket()
      addBucket(appBucket, kind, amount)
      entry.days[day] = appBucket
      addTotals(entry.totals, kind, amount)
      if (isContribution(kind)) entry.lastContributionAt = now
      this.apps.set(appId, entry)
    }
    this.prune()
    await this.persist()
  }

  /**
   * 账本快照：供诊断面板与应用权限页展示；只读判定基于注入时钟的当前时刻。
   * @returns 节点与应用账本快照
   */
  summary(): LedgerSummary {
    const now = this.clock()
    const fromDay = Math.floor((now - this.windowDays * DAY_MS) / DAY_MS)
    const toDay = Math.floor(now / DAY_MS)
    const apps: Record<string, AppLedgerState> = {}
    const readOnlyApps: string[] = []
    for (const [appId, entry] of this.apps) {
      const window = windowTotals(entry.days, fromDay, toDay)
      const readOnly = this.isReadOnly(entry, window, now)
      apps[appId] = {
        appId,
        totals: { ...entry.totals },
        window,
        firstSeenAt: entry.firstSeenAt,
        lastContributionAt: entry.lastContributionAt,
        readOnly,
      }
      if (readOnly) readOnlyApps.push(appId)
    }
    return {
      node: this.nodeState(),
      apps,
      readOnlyApps: readOnlyApps.sort(),
      windowDays: this.windowDays,
    }
  }

  /**
   * 单个应用状态；未记账的应用返回零值与 `readOnly: false`。
   * @param appId 应用标识
   * @returns 该应用的账本状态
   */
  appState(appId: string): AppLedgerState {
    const now = this.clock()
    const entry = this.apps.get(appId)
    if (!entry) {
      return {
        appId,
        totals: emptyTotals(),
        window: emptyTotals(),
        firstSeenAt: null,
        lastContributionAt: null,
        readOnly: false,
      }
    }
    const fromDay = Math.floor((now - this.windowDays * DAY_MS) / DAY_MS)
    const toDay = Math.floor(now / DAY_MS)
    const window = windowTotals(entry.days, fromDay, toDay)
    return {
      appId,
      totals: { ...entry.totals },
      window,
      firstSeenAt: entry.firstSeenAt,
      lastContributionAt: entry.lastContributionAt,
      readOnly: this.isReadOnly(entry, window, now),
    }
  }

  /**
   * 节点公平性状态：最近 7 天零上传且消费超过阈值即建议只读。
   * @returns 节点账本状态
   */
  nodeState(): NodeLedgerState {
    const now = this.clock()
    const fromDay = Math.floor((now - NODE_FAIRNESS_DAYS * DAY_MS) / DAY_MS)
    const toDay = Math.floor(now / DAY_MS)
    const window = windowTotals(this.node.days, fromDay, toDay)
    const readOnly = contributed(window) === 0 && window.consumedBytes > this.nodeReadOnlyConsumedBytes
    return { totals: { ...this.node.totals }, window, readOnly }
  }

  private isReadOnly(entry: AppEntry, window: LedgerTotals, now: number): boolean {
    if (contributed(window) > 0) return false
    if (window.consumedBytes === 0) return false
    const zeroSince = entry.lastContributionAt ?? entry.firstSeenAt
    return now - zeroSince >= this.windowDays * DAY_MS
  }

  private prune(): void {
    const oldest = Math.floor(this.clock() / DAY_MS) - this.retentionDays
    const keep = (days: Record<string, DayBucket>): Record<string, DayBucket> =>
      Object.fromEntries(Object.entries(days).filter(([key]) => Number(key) >= oldest))
    this.node.days = keep(this.node.days)
    for (const entry of this.apps.values()) entry.days = keep(entry.days)
  }

  private persist(): Promise<void> {
    if (!this.file) return Promise.resolve()
    const file = this.file
    const snapshot: LedgerFile = {
      version: STORE_VERSION,
      node: { totals: { ...this.node.totals }, days: { ...this.node.days } },
      apps: {},
    }
    for (const [appId, entry] of this.apps) {
      snapshot.apps[appId] = {
        firstSeenAt: entry.firstSeenAt,
        lastContributionAt: entry.lastContributionAt,
        totals: { ...entry.totals },
        days: { ...entry.days },
      }
    }
    this.writeChain = this.writeChain.then(() => writeJsonFile(file, snapshot))
    return this.writeChain
  }
}

/** 便捷构造：与 `new ContributionLedger(options)` 等价。 */
export function createContributionLedger(options: ContributionLedgerOptions = {}): ContributionLedger {
  return new ContributionLedger(options)
}
