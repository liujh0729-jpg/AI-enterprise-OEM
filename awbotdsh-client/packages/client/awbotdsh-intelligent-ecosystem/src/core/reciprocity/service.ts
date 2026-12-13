/**
 * P2P 互惠准入（设计 §15、§5.6）：一键开通过程、三维度就绪判定、降额与消费拦截。
 *
 * 用户侧只有一个开关：存储（做种 + 磁盘水位）、网络（监听 + DHT 邻居）、
 * 传输（中继就绪）三类贡献全部就绪才算「已开通」；任一维度不满足都返回
 * 逐项原因和唯一修复动作。开关状态落盘（0600 原子写），探测函数由宿主注入，
 * 计费网络 / 省电模式 / 低电量只降额度、不改变就绪判定。
 *
 * 消费入口在动作前调用 {@link ReciprocityService.require}；未开通时抛
 * `P2P_RECIPROCITY_REQUIRED`，调用方按 code 分支并展示修复入口。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/core/reciprocity/service
 */
import { readJsonFile, writeJsonFile } from '../../shared/json-store.ts'

/** 消费类型：仅在需要 P2P 消费时才做准入判定，本地能力不经过这里。 */
export type ReciprocityScope = 'download' | 'room' | 'live' | 'market' | 'app'

/** 全部合法消费类型。 */
export const RECIPROCITY_SCOPES: readonly ReciprocityScope[] = ['download', 'room', 'live', 'market', 'app']

/** 三类贡献维度。 */
export type ReciprocityDimension = 'storage' | 'network' | 'transport'

/** 唯一修复动作：界面只展示一个按钮，不暴露协议参数。 */
export type ReciprocityFix = 'enable-p2p' | 'network-repair' | 'free-disk-space' | 'seed-public-content' | 'retry-relay'

/** 逐项失败原因码。 */
export type ReciprocityIssueCode =
  | 'RECIPROCITY_DISABLED'
  | 'ACTIVATION_FAILED'
  | 'NETWORK_UNREACHABLE'
  | 'DHT_NO_PEERS'
  | 'PROBE_FAILED'
  | 'STORAGE_EMPTY'
  | 'STORAGE_DISK_FULL'
  | 'TRANSPORT_NOT_READY'
  | 'NODE_READ_ONLY'

/** 一条失败原因：维度、码、用户可读文案与修复动作。 */
export interface ReciprocityIssue {
  code: ReciprocityIssueCode
  /** 维度；`NODE_READ_ONLY` 等跨维度原因省略。 */
  dimension?: ReciprocityDimension
  message: string
  fix: ReciprocityFix
}

/** 单维度探测结果。 */
export interface DimensionCheck {
  dimension: ReciprocityDimension
  ok: boolean
  /** 该维度用到的探测值；探测抛错时省略。 */
  probes: ReciprocityProbesSnapshot
  issues: ReciprocityIssue[]
}

/** 探测快照：只保留本次成功读到的值，供诊断面板逐项展示。 */
export interface ReciprocityProbesSnapshot {
  listening?: boolean
  dhtPeers?: number
  relayReady?: boolean
  seedingCount?: number
  diskWatermark?: number
}

/** 降额原因。 */
export type ThrottleReason = 'metered-network' | 'power-saver' | 'low-battery'

/** 生效额度：任何原因都不能降到 0。 */
export interface ReciprocityQuotas {
  /** 中继上行字节/秒。 */
  relayBytesPerSec: number
  /** 并发中继会话数。 */
  relayConcurrency: number
  /** 可登记做种条数。 */
  seedingSlots: number
  /** 每日下载字节。 */
  downloadBytesPerDay: number
}

/** 对外状态。 */
export interface ReciprocityStatus {
  state: 'disabled' | 'enabling' | 'not-ready' | 'ready'
  enabled: boolean
  /** 三维贡献是否全部满足。 */
  ready: boolean
  /** 是否允许消费：就绪、已开通且未被公平性规则降为只读。 */
  consumptionAllowed: boolean
  dimensions: DimensionCheck[]
  issues: ReciprocityIssue[]
  /** 唯一修复动作；已就绪时为 null。 */
  fix: ReciprocityFix | null
  missing: ReciprocityIssueCode[]
  quotas: ReciprocityQuotas
  throttles: ThrottleReason[]
  /** 最近一次开通激活失败的原因；无失败为 null。 */
  activationError: string | null
  checkedAt: number
}

/** 未开通时抛出的错误；`code` 固定为 `P2P_RECIPROCITY_REQUIRED`。 */
export class ReciprocityRequiredError extends Error {
  readonly code = 'P2P_RECIPROCITY_REQUIRED'

  constructor(readonly scope: ReciprocityScope, readonly status: ReciprocityStatus) {
    const first = status.issues[0]
    super(`${first ? first.message : 'P2P 网络未开通'}（${status.fix ?? 'enable-p2p'}）`)
    this.name = 'ReciprocityRequiredError'
  }

  /** 逐项原因，供诊断面板与错误提示复用。 */
  get issues(): ReciprocityIssue[] {
    return this.status.issues
  }

  /** 唯一修复动作。 */
  get fix(): ReciprocityFix | null {
    return this.status.fix
  }
}

/** 同步或异步取值。 */
export type MaybePromise<T> = T | Promise<T>

/**
 * 就绪探测：由宿主注入，按设计 §15.1 判定三类贡献。
 * 探测抛错按该维度不达标处理，绝不把异常透给调用方。
 */
export interface ReciprocityProbes {
  /** 对外监听是否在线。 */
  listening(): MaybePromise<boolean>
  /** 路由表邻居数。 */
  dhtPeers(): MaybePromise<number>
  /** 中继是否就绪（开关开启、限速非零、探针通过）。 */
  relayReady(): MaybePromise<boolean>
  /** 有效做种条数（空做种不计）。 */
  seedingCount(): MaybePromise<number>
  /** 磁盘水位，0..1；≥0.95 视为不可做种。 */
  diskWatermark(): MaybePromise<number>
}

/** 运行环境探测：只影响额度，不影响就绪。 */
export interface ReciprocityEnvironment {
  meteredNetwork?(this: void): MaybePromise<boolean>
  powerSaver?(this: void): MaybePromise<boolean>
  /** 电量百分比，0..100；<20 视为低电量。 */
  batteryPercent?(this: void): MaybePromise<number>
}

/** 开通/关闭时宿主执行的副作用：入网、登记做种、启用中继、可达性探测。 */
export interface ReciprocityActivation {
  activate?(): Promise<void>
  deactivate?(): Promise<void>
}

/** 公平性来源：节点账本只读建议（来自 {@link ContributionLedger.nodeState}）。 */
export interface ReciprocityFairness {
  nodeState(): { readOnly: boolean }
}

/** 构造参数。 */
export interface ReciprocityServiceOptions {
  /** 状态文件；省略则只保存在内存里。 */
  file?: string
  probes: ReciprocityProbes
  environment?: ReciprocityEnvironment
  activation?: ReciprocityActivation
  fairness?: ReciprocityFairness
  now?: () => number
  /** 基础额度；降额后仍不为 0。 */
  quotas?: Partial<ReciprocityQuotas>
}

const DEFAULT_QUOTAS: ReciprocityQuotas = {
  relayBytesPerSec: 512 * 1024,
  relayConcurrency: 4,
  seedingSlots: 64,
  downloadBytesPerDay: 10 * 1024 * 1024 * 1024,
}

/** 磁盘水位上限：达到 95% 不再接受新的做种。 */
export const DISK_WATERMARK_LIMIT = 0.95
/** 低电量阈值（百分比）。 */
export const LOW_BATTERY_PERCENT = 20
/** 降额系数：计费网络最省，省电模式次之，低电量最严。 */
export const THROTTLE_FACTORS: Record<ThrottleReason, number> = {
  'metered-network': 0.25,
  'power-saver': 0.5,
  'low-battery': 0.1,
}
/** 唯一修复动作：按优先级从全部原因里挑一个。 */
const FIX_PRIORITY: readonly ReciprocityFix[] = ['network-repair', 'free-disk-space', 'seed-public-content', 'retry-relay']
/** 无原因时的兜底动作（只有中继可能单独失败）。 */
const DEFAULT_FIX: ReciprocityFix = 'retry-relay'
const STORE_VERSION = 1

interface StoredState {
  version: number
  enabled: boolean
  enabledAt: number | null
}

interface ProbeResult<T> {
  value: T | null
  failed: boolean
}

async function probe<T>(read: () => MaybePromise<T>): Promise<ProbeResult<T>> {
  try {
    return { value: await read(), failed: false }
  } catch (error) {
    // 探测实现故障等价于该维度不可用：记录失败，不把异常抛给消费入口
    void error
    return { value: null, failed: true }
  }
}

function clampQuotas(base: ReciprocityQuotas, factor: number): ReciprocityQuotas {
  return {
    relayBytesPerSec: Math.max(1, Math.round(base.relayBytesPerSec * factor)),
    relayConcurrency: Math.max(1, Math.floor(base.relayConcurrency * factor)),
    seedingSlots: Math.max(1, Math.floor(base.seedingSlots * factor)),
    downloadBytesPerDay: Math.max(1, Math.round(base.downloadBytesPerDay * factor)),
  }
}

function dedupe(issues: ReciprocityIssue[]): ReciprocityIssue[] {
  const seen = new Set<string>()
  return issues.filter((issue) => {
    if (seen.has(issue.code)) return false
    seen.add(issue.code)
    return true
  })
}

/**
 * 互惠准入状态机：`disabled → enabling → ready | not-ready`，`disable()` 回到 `disabled`。
 * 实例持有开关状态与落盘句柄；同一实例的所有方法可并发调用，状态读取不做缓存。
 */
export class ReciprocityService {
  private readonly file: string | null
  private readonly probes: ReciprocityProbes
  private readonly environment: ReciprocityEnvironment
  private readonly activation: ReciprocityActivation
  private readonly fairness: ReciprocityFairness | null
  private readonly clock: () => number
  private readonly baseQuotas: ReciprocityQuotas
  private enabled = false
  private enabledAt: number | null = null
  private enabling = false
  private activationError: string | null = null
  private loaded: Promise<void> | null = null
  private writeChain: Promise<void> = Promise.resolve()

  constructor(options: ReciprocityServiceOptions) {
    this.file = options.file ?? null
    this.probes = options.probes
    this.environment = options.environment ?? {}
    this.activation = options.activation ?? {}
    this.fairness = options.fairness ?? null
    this.clock = options.now ?? Date.now
    this.baseQuotas = { ...DEFAULT_QUOTAS, ...options.quotas }
  }

  /** 从文件恢复开关状态；重复调用只加载一次。 */
  load(): Promise<void> {
    this.loaded ??= this.restore()
    return this.loaded
  }

  private async restore(): Promise<void> {
    if (!this.file) return
    const raw = await readJsonFile(this.file)
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return
    const row = raw as Record<string, unknown>
    if (row.version !== STORE_VERSION || typeof row.enabled !== 'boolean') return
    this.enabled = row.enabled
    this.enabledAt = typeof row.enabledAt === 'number' && Number.isFinite(row.enabledAt) ? row.enabledAt : null
  }

  /**
   * 一键开通：先落盘开关，再执行宿主激活副作用，最后按三维探测给出状态。
   * 激活失败不抛异常，写入 `activationError` 并返回未就绪状态，界面只显示一个修复动作。
   * @returns 开通后的状态
   */
  async enable(): Promise<ReciprocityStatus> {
    await this.load()
    if (!this.enabled) {
      this.enabled = true
      this.enabledAt = this.clock()
      this.activationError = null
      await this.persist()
    }
    this.enabling = true
    try {
      await this.activation.activate?.()
    } catch (error) {
      // 激活副作用失败由探测器给出具体维度原因，这里只保留原始文案供诊断
      this.activationError = error instanceof Error ? error.message : String(error)
    } finally {
      this.enabling = false
    }
    return this.status()
  }

  /**
   * 关闭开关：停止做种、离网、停中继（由宿主 `deactivate` 执行），开关状态立即落盘。
   * @returns 关闭后的状态
   */
  async disable(): Promise<ReciprocityStatus> {
    await this.load()
    if (this.enabled) {
      try {
        await this.activation.deactivate?.()
      } catch (error) {
        // 退出网络的副作用失败不阻塞开关：开关已关，残留会话由宿主撤销钩子清理
        void error
      }
    }
    this.enabled = false
    this.enabledAt = null
    this.enabling = false
    this.activationError = null
    await this.persist()
    return this.status()
  }

  /**
   * 当前状态：关闭时不做探测（保持本地能力），开启时每次调用重新探测三维度。
   * @returns 状态快照
   */
  async status(): Promise<ReciprocityStatus> {
    await this.load()
    const throttles = await this.throttles()
    const factor = throttles.reduce((worst, reason) => Math.min(worst, THROTTLE_FACTORS[reason]), 1)
    const quotas = clampQuotas(this.baseQuotas, factor)
    if (!this.enabled) {
      const issue: ReciprocityIssue = {
        code: 'RECIPROCITY_DISABLED',
        message: 'P2P 网络未开通：打开开关后才能下载、入房与观看私域直播',
        fix: 'enable-p2p',
      }
      return {
        state: 'disabled',
        enabled: false,
        ready: false,
        consumptionAllowed: false,
        dimensions: [],
        issues: [issue],
        fix: 'enable-p2p',
        missing: ['RECIPROCITY_DISABLED'],
        quotas,
        throttles,
        activationError: null,
        checkedAt: this.clock(),
      }
    }
    const dimensions = await this.checkDimensions()
    const issues = dedupe(dimensions.flatMap(dimension => dimension.issues))
    const ready = dimensions.every(dimension => dimension.ok)
    const nodeReadOnly = this.fairness?.nodeState().readOnly === true
    if (nodeReadOnly) {
      issues.push({
        code: 'NODE_READ_ONLY',
        message: '近 7 天没有上传或中继，网络已降为只读；恢复任一项贡献即解除',
        fix: 'seed-public-content',
      })
    }
    if (this.activationError !== null) {
      issues.push({
        code: 'ACTIVATION_FAILED',
        message: `一键开通未完成：${this.activationError}`,
        fix: 'retry-relay',
      })
    }
    const fix = ready && !nodeReadOnly ? null : this.pickFix(issues)
    return {
      state: this.enabling ? 'enabling' : ready ? 'ready' : 'not-ready',
      enabled: true,
      ready,
      consumptionAllowed: ready && !nodeReadOnly,
      dimensions,
      issues,
      fix,
      missing: issues.map(issue => issue.code),
      quotas,
      throttles,
      activationError: this.activationError,
      checkedAt: this.clock(),
    }
  }

  /**
   * 消费前准入：未开通、未就绪或节点被公平性降为只读时抛
   * {@link ReciprocityRequiredError}（`code = P2P_RECIPROCITY_REQUIRED`）。
   * @param scope 消费类型
   * @returns 本次判定使用的状态
   */
  async require(scope: ReciprocityScope): Promise<ReciprocityStatus> {
    if (!RECIPROCITY_SCOPES.includes(scope)) throw new Error(`未知消费类型：${scope}`)
    const current = await this.status()
    if (!current.consumptionAllowed) throw new ReciprocityRequiredError(scope, current)
    return current
  }

  /**
   * 公网模式准入：存储与路由两维达标即可，传输维度允许仅缺中继。
   * 适用于全员公网 IPv6、无需中继的应用；其他缺失仍拒绝。
   * @param scope 消费类型
   * @returns 本次判定使用的状态
   */
  async requirePublic(scope: ReciprocityScope): Promise<ReciprocityStatus> {
    if (!RECIPROCITY_SCOPES.includes(scope)) throw new Error(`未知消费类型：${scope}`)
    const current = await this.status()
    if (current.consumptionAllowed) return current
    const storageOk = current.dimensions.some(item => item.dimension === 'storage' && item.ok)
    const networkOk = current.dimensions.some(item => item.dimension === 'network' && item.ok)
    const onlyTransport = current.issues.length > 0 && current.issues.every(issue => issue.code === 'TRANSPORT_NOT_READY')
    if (current.enabled && storageOk && networkOk && onlyTransport) return current
    throw new ReciprocityRequiredError(scope, current)
  }

  /** 唯一修复动作：按优先级从全部原因里挑一个。 */
  private pickFix(issues: ReciprocityIssue[]): ReciprocityFix {
    return issues.reduce<ReciprocityFix>(
      (best, issue) => (FIX_PRIORITY.indexOf(issue.fix) < FIX_PRIORITY.indexOf(best) ? issue.fix : best),
      DEFAULT_FIX,
    )
  }

  private async checkDimensions(): Promise<DimensionCheck[]> {
    const storage = await this.checkStorage()
    const network = await this.checkNetwork()
    const transport = await this.checkTransport()
    return [storage, network, transport]
  }

  private async checkStorage(): Promise<DimensionCheck> {
    const seeding = await probe(() => this.probes.seedingCount())
    const watermark = await probe(() => this.probes.diskWatermark())
    const probes: ReciprocityProbesSnapshot = {}
    const issues: ReciprocityIssue[] = []
    if (seeding.failed || typeof seeding.value !== 'number' || !Number.isFinite(seeding.value)) {
      issues.push({ code: 'PROBE_FAILED', dimension: 'storage', message: '做种状态探测失败，请重试', fix: 'seed-public-content' })
    } else {
      probes.seedingCount = seeding.value
      if (seeding.value < 1) {
        issues.push({ code: 'STORAGE_EMPTY', dimension: 'storage', message: '还没有公开内容在做种：发布一篇公开内容即可', fix: 'seed-public-content' })
      }
    }
    if (watermark.failed || typeof watermark.value !== 'number' || !Number.isFinite(watermark.value)) {
      issues.push({ code: 'PROBE_FAILED', dimension: 'storage', message: '磁盘水位探测失败，请重试', fix: 'free-disk-space' })
    } else {
      probes.diskWatermark = watermark.value
      if (watermark.value >= DISK_WATERMARK_LIMIT) {
        issues.push({ code: 'STORAGE_DISK_FULL', dimension: 'storage', message: '磁盘水位已满 95%，清理空间后才能继续做种', fix: 'free-disk-space' })
      }
    }
    return { dimension: 'storage', ok: issues.length === 0, probes, issues }
  }

  private async checkNetwork(): Promise<DimensionCheck> {
    const listening = await probe(() => this.probes.listening())
    const peers = await probe(() => this.probes.dhtPeers())
    const probes: ReciprocityProbesSnapshot = {}
    const issues: ReciprocityIssue[] = []
    if (listening.failed || listening.value !== true) {
      issues.push({ code: 'NETWORK_UNREACHABLE', dimension: 'network', message: '本机暂时不可被其他节点访问', fix: 'network-repair' })
    } else {
      probes.listening = true
    }
    if (peers.failed || typeof peers.value !== 'number' || !Number.isFinite(peers.value)) {
      issues.push({ code: 'PROBE_FAILED', dimension: 'network', message: 'DHT 邻居探测失败，请重试', fix: 'network-repair' })
    } else {
      probes.dhtPeers = peers.value
      if (peers.value < 1) {
        issues.push({ code: 'DHT_NO_PEERS', dimension: 'network', message: '还没有 DHT 邻居，先修复网络连通性', fix: 'network-repair' })
      }
    }
    return { dimension: 'network', ok: issues.length === 0, probes, issues }
  }

  private async checkTransport(): Promise<DimensionCheck> {
    const relay = await probe(() => this.probes.relayReady())
    const probes: ReciprocityProbesSnapshot = {}
    const issues: ReciprocityIssue[] = []
    if (relay.failed || relay.value !== true) {
      issues.push({ code: 'TRANSPORT_NOT_READY', dimension: 'transport', message: '中继尚未就绪或额度为 0', fix: 'retry-relay' })
    } else {
      probes.relayReady = true
    }
    return { dimension: 'transport', ok: issues.length === 0, probes, issues }
  }

  private async throttles(): Promise<ThrottleReason[]> {
    const reasons: ThrottleReason[] = []
    const meteredNetwork = this.environment.meteredNetwork
    if (meteredNetwork) {
      const metered = await probe(() => meteredNetwork())
      if (metered.value === true) reasons.push('metered-network')
    }
    const powerSaver = this.environment.powerSaver
    if (powerSaver) {
      const saver = await probe(() => powerSaver())
      if (saver.value === true) reasons.push('power-saver')
    }
    const batteryPercent = this.environment.batteryPercent
    if (batteryPercent) {
      const battery = await probe(() => batteryPercent())
      if (typeof battery.value === 'number' && battery.value < LOW_BATTERY_PERCENT) reasons.push('low-battery')
    }
    return reasons
  }

  private persist(): Promise<void> {
    if (!this.file) return Promise.resolve()
    const file = this.file
    const state: StoredState = { version: STORE_VERSION, enabled: this.enabled, enabledAt: this.enabledAt }
    this.writeChain = this.writeChain.then(() => writeJsonFile(file, state))
    return this.writeChain
  }
}

/** 便捷构造：与 `new ReciprocityService(options)` 等价。 */
export function createReciprocityService(options: ReciprocityServiceOptions): ReciprocityService {
  return new ReciprocityService(options)
}
