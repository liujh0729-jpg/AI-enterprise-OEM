/**
 * 本地算力服务：插件对外（其他插件、面板、工具）的唯一门面。
 *
 * 它持有运行时探测、接单状态、平台客户端与接单循环，并把
 * 「ComfyUI 运行地址」暴露给创作插件，使创作里的 ComfyUI 调用落在
 * 本插件管理的本机服务上。积分由平台计算，本服务不计算、不展示。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { createHash } from 'node:crypto'
import { mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Config } from './config.js'
import { assertLoopbackUrl, probeComfyUI, probeFunasr, probeLightx2v, probeOllama, probeVectcut, type ProbeResult } from './environment/probe.js'
import { availability, CAPABILITIES, RUNTIME_LABELS, type Capability, type RuntimeKind } from './executor/catalog.js'
import { createOllamaExecutor } from './executor/ollama.js'
import { createComfyExecutor } from './executor/comfyui.js'
import { createFunasrExecutor } from './executor/funasr.js'
import { createLightX2vExecutor } from './executor/lightx2v.js'
import { createVectcutExecutor } from './executor/vectcut.js'
import { createUnsupportedExecutor } from './executor/fallback.js'
import type { ComputeTask, TaskExecutor } from './executor/types.js'
import { RuntimeManager, type ManagedState } from './runtime/manage.js'
import { OllamaRuntime } from './runtime/ollama-runtime.js'
import { dataRoot } from './runtime/diagnose.js'
import { listOllamaModels, pullOllamaModel, removeOllamaModel, type OllamaModel } from './runtime/models.js'
import { installCustomNode, removeCustomNode } from './runtime/custom-nodes.js'
import { maskKey, readAipddKey, AIPDD_KEY_REF } from './session/key.js'
import { baseInfo, ensureDeviceIdentity } from './session/identity.js'
import { Heartbeat, DEFAULT_HEARTBEAT_MS } from './session/heartbeat.js'
import { parseCredential } from './session/evidence.js'
import { AcceptanceLoop, evidenceFields, type TaskEvidence } from './session/loop.js'
import { parseTaskChannel, TaskChannel } from './session/task-channel.js'
import { createPlatformClient, type PlatformClient } from './session/platform.js'
import { appendRawLog, rawLogDir, safeAssignmentDir } from './session/raw-logs.js'
import { resolveBundledSidecar } from './sidecar/bundled.js'
import { startSidecar, type SidecarProxy, type SidecarSpawn } from './sidecar/client.js'
import { heartbeatAccepted, requestOpen, stateOf, type PhaseState } from './session/state.js'
import { checkCapabilityModel, downloadCapabilityModel, findCapabilityModel, type ModelDownloadProgress } from './runtime/model-install.js'
import {
  ComfySourceManager,
  type ComfySourceStatus,
  type ComfyUpdateCheck,
  type ComfyUpdateProgress,
} from './runtime/comfyui-source.js'
import {
  buildExternalComfyLaunch,
  detectExternalComfyUI,
  validateExternalComfyDir,
} from './runtime/comfyui-external.js'
import {
  aipddCapabilities,
  currentAipddCliPlatform,
  parseAipddCliJson,
  resolveAipddCli,
  type AipddCliCapability,
  type AipddCliJson,
  type AipddCliPlatform,
  type AipddCliResolution,
} from './runtime/aipdd-cli.js'

/** ComfyUI 来源：内置随包源码或使用用户已有 ComfyUI。 */
export type ComfyUIMode = 'bundled' | 'external'

/** 面板「ComfyUI 配置」区读取的探测结果。 */
export interface ComfyUISettingsView {
  readonly mode: ComfyUIMode
  readonly url: string
  readonly dir: string
  readonly detected: {
    readonly dir: string
    readonly version: string
    readonly python: string
    readonly launcherPath: string
    readonly url: string
    readonly source: 'configured' | 'media-config'
    readonly launchable: boolean
  } | null
  readonly error: string
}

/** AIPDD 共享算力 CLI 的对外状态。 */
export interface AipddCliStatus {
  /** 随包 CLI 是否可用。 */
  readonly available: boolean
  /** 不可用原因（可用时为空串）。 */
  readonly reason: string
  /** CLI 版本（清单）。 */
  readonly version: string
  /** 当前平台；不支持时为空串。 */
  readonly platform: AipddCliPlatform | ''
  /** 是否已登录 AIPDD 账号。 */
  readonly loggedIn: boolean
  /** 接单进程是否在运行。 */
  readonly running: boolean
  /** 接单进程最近一行状态。 */
  readonly processStatus: string
  /** 最近一次失败原因。 */
  readonly error: string
  /** 能力目录（已登录时来自 list，否则来自 doctor）。 */
  readonly capabilities: AipddCliCapability[]
  /** 收益等原始 CLI JSON（只读展示，不本地计价）。 */
  readonly earnings: AipddCliJson | null
  /** 数据目录（AIPDD_DATA_DIR / AIPDD_HOME 或 CLI 默认）。 */
  readonly dataDir: string
}

/** 本机运行时是否就绪时给面板的一句话说明。 */
export interface RuntimeStatus {
  readonly runtime: 'ollama' | 'comfyui'
  readonly probe: ProbeResult
  readonly managed: boolean
  /** 是否检测到已安装（当前仅 ComfyUI 提供该字段）。 */
  readonly installed?: boolean
  /** 已安装的 ComfyUI 源码版本。 */
  readonly version?: string
}

/** 面板与工具读取的一次快照。 */
export interface LocalComputeSnapshot {
  /** Key 是否已配置与掩码。 */
  readonly key: { configured: boolean; masked: string }
  readonly runtimes: RuntimeStatus[]
  /** 证据签名 sidecar：环境监测项，未安装/未运行则不能接单。 */
  readonly sidecar: SidecarStatus
  readonly session: PhaseState
  /** 当前可用能力。 */
  readonly capabilities: Array<{ capability: Capability; available: boolean; reason: string }>
  /** 上报给平台的设备身份（machineCodeHash 只显示前 12 位，nodeSecret 不出现）。 */
  readonly device: {
    readonly name: string
    readonly nodeId: string
    readonly machineCode: string
    readonly hostname: string
    readonly platform: string
    readonly arch: string
    readonly cpus: number
    readonly memoryGB: number
    readonly registeredId: string
  }
  /** 最近一次能力测试：接单前必须通过。 */
  readonly capabilityTest: CapabilityTestResult | null
  /** 默认模型名（LLM 页签据此列出可安装的默认模型）。 */
  readonly defaultModel: string
  /** 本机 ComfyUI 源码安装与版本状态。 */
  readonly comfyui: ComfySourceStatus
  /** ComfyUI 来源（内置/已有）与探测到的已有安装。 */
  readonly comfyuiSettings: ComfyUISettingsView
}

/** sidecar 的对外状态：只含布尔与公钥前缀，不暴露 token 或完整公钥之外的秘密。 */
export interface SidecarStatus {
  /** 是否配置了可执行文件与期望摘要（默认使用随包产物）。 */
  readonly configured: boolean
  /** 进程是否在运行且已握手。 */
  readonly running: boolean
  /** 设备公钥的前缀（未取到时为空串）。 */
  readonly devicePubKeyPrefix: string
  /** 未安装或配置不可用时的原因；就绪时为空串。 */
  readonly reason: string
}

/** 解析后的 sidecar 启动参数，或不可用原因。 */
type SidecarResolution =
  | { readonly ok: true; readonly executable: string; readonly sha256: string }
  | { readonly ok: false; readonly reason: string }

/** 对外服务接口（`ctx.awbotdshLocalCompute`）。 */
export interface LocalComputeService {
  snapshot(force?: boolean): Promise<LocalComputeSnapshot>
  /** 创作插件等消费方使用的 ComfyUI 运行地址。 */
  comfyuiUrl(): string
  /** 本机推理地址。 */
  ollamaUrl(): string
  setAccepting(accepting: boolean): Promise<PhaseState>
  startRuntime(runtime: 'ollama' | 'comfyui', request: { executable: string; args?: readonly string[] }): Promise<ManagedState>
  stopRuntime(runtime: 'ollama' | 'comfyui'): Promise<ManagedState>
  /** 按任务类别取执行器（供接单循环与工具使用）；未知类别返回说明原因的兜底执行器。 */
  executorFor(kind: string): TaskExecutor
  /** 已安装的 Ollama 模型。 */
  models(): Promise<OllamaModel[]>
  /** 拉取（安装）一个模型；进度只在完成时返回。 */
  pullModel(name: string, signal?: AbortSignal): Promise<string>
  /** 删除一个模型。 */
  removeModel(name: string): Promise<void>
  /** 当前下载进度（没有下载时为空）。 */
  pullProgress(): PullState | null
  /** 最近任务记录（只读）。 */
  readonly recentTasks: TaskRecord[]
  /** ComfyUI 安装目录（未配置为空串）。 */
  comfyuiDir(): string
  /**
   * 安装或升级一个本机组件（Ollama、Python、FFmpeg 等），复用 api-link 的官方安装器。
   * @param id - 组件 id。
   * @param signal - 中止信号。
   * @returns 安装结果与最新环境报告摘要。
   */
  installComponent(id: string, signal?: AbortSignal): Promise<{ installed: string; overall: string; remaining: string[] }>
  /** 安装一个 ComfyUI 自定义节点。 */
  installNode(repoUrl: string, name: string): Promise<{ path: string }>
  /** 移除一个 ComfyUI 自定义节点。 */
  removeNode(name: string): Promise<void>
  /** 证据签名 sidecar 的当前状态。 */
  sidecarStatus(): SidecarStatus
  /** 启动 sidecar（先校验二进制完整性），并取回设备公钥前缀。 */
  sidecarStart(): Promise<SidecarStatus>
  /** 停止 sidecar。 */
  sidecarStop(): Promise<SidecarStatus>
  /** 检查一项能力（运行时健康 + 模型依赖）。 */
  checkCapability(key: string): Promise<CapabilityCheckResult>
  /** 开始下载能力模型；返回初始进度。 */
  startModelDownload(modelId: string): ModelDownloadProgress
  /** 所有模型下载的当前进度。 */
  modelDownloadStatus(): Record<string, ModelDownloadProgress>
  /** 检查 GitHub 最新 ComfyUI 版本并判断是否可更新。 */
  comfyuiUpdateCheck(force?: boolean): Promise<ComfyUpdateCheck>
  /** 首次安装 ComfyUI Python 环境（基于已下载源码）。 */
  installComfyUI(): Promise<ComfyUpdateProgress>
  /** 开始后台更新 ComfyUI 源码到 GitHub 最新版本并更新依赖。 */
  updateComfyUI(): Promise<ComfyUpdateProgress>
  /** 当前 ComfyUI 安装/更新进度。 */
  comfyuiUpdateStatus(): ComfyUpdateProgress
  /** 启动由本插件托管的 ComfyUI 服务（内置源码或用户已有 ComfyUI）。 */
  startManagedComfyUI(): Promise<ManagedState>
  /** 当前 ComfyUI 来源模式：内置（bundled）或使用已有（external）。 */
  comfyuiMode(): ComfyUIMode
  /** 读取 ComfyUI 来源配置与已有安装探测结果（可传入未保存目录做预览检测）。 */
  comfyuiSettings(dirOverride?: string): Promise<ComfyUISettingsView>
  /** 保存 ComfyUI 来源、服务地址与已有安装目录。 */
  saveComfyUISettings(input: { mode: ComfyUIMode; url: string; dir: string }): Promise<ComfyUISettingsView>
  /** AIPDD 共享算力 CLI 的当前状态（版本、登录、接单、能力、收益）。 */
  aipddCliStatus(force?: boolean): Promise<AipddCliStatus>
  /** 用已配置或新填写的 AIPDD API Key 登录 CLI；新 Key 会写入统一凭据。 */
  aipddCliLogin(input?: { key?: string }): Promise<AipddCliStatus>
  /** 对一项能力提交免费试单。 */
  aipddCliTest(capability: string): Promise<AipddCliJson>
  /** 开始接单（后台运行，退出后由插件释放）。 */
  aipddCliStart(capability: string): Promise<AipddCliStatus>
  /** 停止接单并等待当前任务结束。 */
  aipddCliStop(): Promise<AipddCliStatus>
  /** 查询收益（原始 CLI JSON，不本地计价）。 */
  aipddCliEarnings(): Promise<AipddCliJson | null>
  /** 读取 CLI 日志（可按订单 id 过滤）。 */
  aipddCliLogs(orderId?: string): Promise<AipddCliJson | null>
}

/** 单次能力检测结果。 */
export interface CapabilityCheckResult {
  readonly key: string
  readonly label: string
  readonly ok: boolean
  readonly detail: string
  readonly at: string
}

/** 探测缓存：同一轮 UI 刷新内复用结果。 */
const PROBE_CACHE_MS = 10_000

/** 一次模型下载的进度。 */
export interface PullState {
  readonly model: string
  readonly status: string
  readonly completed: number
  readonly total: number
}

/** 一条任务记录：只有事实与状态，不含积分。 */
export interface TaskRecord {
  readonly taskId: string
  readonly kind: string
  readonly phase: 'started' | 'finished' | 'failed'
  readonly at: string
  readonly elapsedMs: number
}

/** 保留的任务记录上限。 */
const MAX_TASK_RECORDS = 50

/** 一次探测的全部运行时结果。 */
type Probes = Record<RuntimeKind, ProbeResult>

/** 接单前检查的一项：id、是否通过、说明。 */
export interface AcceptanceCheck {
  readonly id: 'key' | 'sidecar' | 'runtime' | 'capability-test'
  readonly passed: boolean
  readonly detail: string
}

/** 能力测试结果：健康探测 + 一次最小推理是否成功。 */
export interface CapabilityTestResult {
  readonly ok: boolean
  readonly detail: string
  readonly at?: string
}

/** 能力测试最小推理的提示词：只要求极短输出，成本最低。 */
const CAPABILITY_TEST_PROMPT = '回复一个字：好'

export class LocalCompute implements LocalComputeService {
  private readonly runtimes: RuntimeManager
  /** Ollama 的安装/启动状态与可执行文件定位。 */
  private readonly ollamaRuntime: OllamaRuntime
  private ollamaInstalled = false
  private cached: { at: number; probe: Probes } | null = null
  private phase: PhaseState = stateOf('closed')
  private deviceId = ''
  private platform: PlatformClient | null = null
  private readonly loop: AcceptanceLoop
  private readonly heartbeat: Heartbeat
  /** 正在进行的一次模型下载进度。 */
  private pullState: PullState | null = null
  /** 最近任务记录（只保留最近若干条，进程内）。 */
  readonly recentTasks: TaskRecord[] = []
  /** 闭源证据签名 sidecar；未配置或未启动时为 null。 */
  private sidecar: SidecarProxy | null = null
  /** 最近一次能力测试结果：接单前必须通过，界面据此显示。 */
  private capabilityTest: CapabilityTestResult | null = null
  /** 启动时取回的设备公钥（快照只展示前缀）。 */
  private sidecarPubKey = ''
  /** Redis 任务通道（取代双向流）；未接单时为 null。 */
  private channel: TaskChannel | null = null
  /** 能力模型下载进度（按模型 id 保存最近状态）。 */
  private readonly modelDownloads = new Map<string, ModelDownloadProgress>()
  /** ComfyUI 源码默认安装与更新管理器。 */
  private readonly comfySources = new ComfySourceManager()
  /** AIPDD 共享算力 CLI：解析结果缓存、接单进程与最近状态。 */
  private cliResolved: AipddCliResolution | null = null
  private cliProcess: SubprocessHandle | null = null
  private cliStatusCache: { at: number; status: AipddCliStatus } | null = null
  private cliProcessStatus = ''
  private cliError = ''
  private cliEarnings: AipddCliJson | null = null
  /** 自动登录单飞与失败冷却：避免并发/轮询反复拉起 CLI。 */
  private cliLoginPending: Promise<boolean> | null = null
  private cliLoginAttempt: { keyHash: string; at: number; ok: boolean } | null = null

  constructor(private readonly ctx: Context, private readonly config: Config) {
    this.runtimes = new RuntimeManager(ctx)
    this.ollamaRuntime = new OllamaRuntime({
      subprocess: ctx.get('subprocess') as never,
    })
    this.loop = new AcceptanceLoop({
      deviceId: () => this.deviceId,
      platform: () => this.platform,
      executorFor: kind => this.executorFor(kind),
      maxConcurrency: () => this.config.maxConcurrency.get(),
      onTask: (record) => { this.recordTask(record) },
      runHooks: task => this.rawHooks(task),
      evidenceFor: task => this.signTaskEvidence(task),
      channel: () => this.channel,
      onInvalidTask: (raw) => { this.ctx.logger.warn(`本地算力：丢弃非法的队列消息（${raw.slice(0, 120)}）`) },
    })
    this.heartbeat = new Heartbeat({
      intervalMs: DEFAULT_HEARTBEAT_MS,
      failureThreshold: 3,
      beat: async (signal) => {
        if (!this.deviceId || !this.platform) throw new Error('设备尚未注册')
        await this.platform.heartbeat(this.deviceId, this.phase.accepting, signal)
      },
      onLost: (reason) => {
        // 心跳连续失败：如实回落到不可接单，并停止派单循环。
        this.phase = stateOf('registered', `心跳中断：${reason}`)
        void this.loop.stop()
      },
    })
  }

  private async probe(force: boolean): Promise<Probes> {
    if (!force && this.cached && Date.now() - this.cached.at < PROBE_CACHE_MS) return this.cached.probe
    const [ollama, comfyui, funasr, lightx2v, vectcut] = await Promise.all([
      probeOllama(this.config.ollamaUrl.get()),
      probeComfyUI(this.config.comfyuiUrl.get()),
      probeFunasr(this.config.funasrUrl.get()),
      probeLightx2v(this.config.lightx2vUrl.get()),
      probeVectcut(this.config.vectcutUrl.get()),
    ])
    this.cached = { at: Date.now(), probe: { ollama, comfyui, funasr, lightx2v, vectcut } }
    return this.cached.probe
  }

  async snapshot(force = false): Promise<LocalComputeSnapshot> {
    const key = await readAipddKey(this.ctx)
    const probe = await this.probe(force)
    const managed = this.runtimes.snapshot()
    const identity = await ensureDeviceIdentity()
    const info = baseInfo()
    const comfyui = await this.comfySources.sourceStatus()
    const comfyuiSettings = await this.comfyuiSettings()
    const ollama = await this.ollamaRuntime.status().catch(() => null)
    this.ollamaInstalled = ollama !== null && ollama.state !== 'not_installed'
    const external = comfyuiSettings.mode === 'external'
    const externalInstalled = Boolean(comfyuiSettings.detected?.dir && comfyuiSettings.detected.launchable)
    const externalVersion = comfyuiSettings.detected?.version ?? ''
    const capabilities = await Promise.all(availability(probe).map(async (row) => {
      if (row.capability.models.length === 0) return row
      const models = await Promise.all(row.capability.models.map(async (model) => {
        const state = await checkCapabilityModel(model)
        const download = this.modelDownloads.get(model.id)
        if (download?.phase === 'downloading') {
          return { ...model, status: 'downloading' as const, missing: false }
        }
        if (download?.phase === 'failed') {
          return { ...model, status: 'failed' as const, missing: true }
        }
        return { ...model, status: state.status, missing: state.missing }
      }))
      const missing = models.filter(model =>  model.missing).map(model => model.name)
      const available = row.available && missing.length === 0
      const reason = row.available && missing.length > 0
        ? `缺少模型：${missing.join('、')}`
        : row.reason
      return { ...row, available, reason, capability: { ...row.capability, models } }
    }))
    return {
      key: { configured: Boolean(key), masked: key ? maskKey(key) : '' },
      runtimes: (['ollama', 'comfyui'] as const).map(runtime => ({
        runtime,
        probe: probe[runtime],
        managed: managed.find(row => row.runtime === runtime)?.running ?? false,
        ...(runtime === 'comfyui'
          ? {
            installed: external ? externalInstalled : comfyui.installed,
            version: external ? externalVersion : comfyui.version,
          }
          : { installed: this.ollamaInstalled }),
      })),
      sidecar: this.sidecarStatus(),
      session: this.phase,
      capabilities,
      device: {
        name: this.config.deviceName.get(),
        nodeId: identity.nodeId,
        // 摘要只展示前缀：完整值无展示价值，短前缀足够核对设备。
        machineCode: identity.machineCodeHash.slice(0, 12),
        hostname: info.hostname,
        platform: info.platform,
        arch: info.arch,
        cpus: info.cpus,
        memoryGB: Math.round((info.memoryBytes / 1024 ** 3) * 10) / 10,
        registeredId: this.deviceId,
      },
      capabilityTest: this.capabilityTest,
      defaultModel: this.config.defaultModel.get(),
      comfyui,
      comfyuiSettings,
    }
  }

  /** 当前 ComfyUI 来源模式（旧配置没有该字段时按内置处理）。 */
  comfyuiMode(): ComfyUIMode {
    return this.config.comfyuiMode.get() === 'external' ? 'external' : 'bundled'
  }

  /** 读取 ComfyUI 来源配置与已有安装探测结果（可传入未保存目录做预览检测）。 */
  comfyuiSettings(dirOverride?: string): Promise<ComfyUISettingsView> {
    const mode = this.comfyuiMode()
    const url = this.config.comfyuiUrl.get()
    const dir = (dirOverride ?? this.config.comfyuiDir.get()).trim()
    const detection = detectExternalComfyUI(dir)
    const detected = detection.detected === null
      ? null
      : {
        dir: detection.detected.dir,
        version: detection.detected.version,
        python: detection.detected.python,
        launcherPath: detection.detected.launcherPath,
        url: detection.detected.url,
        source: detection.detected.source,
        launchable: detection.detected.launchable,
      }
    const error = detection.configuredError
    return Promise.resolve({ mode, url, dir, detected, error })
  }

  /** 保存 ComfyUI 来源、服务地址与已有安装目录；已有模式要求目录可直接一键启动。 */
  async saveComfyUISettings(input: { mode: string; url: string; dir: string }): Promise<ComfyUISettingsView> {
    if (input.mode !== 'bundled' && input.mode !== 'external') throw new Error('ComfyUI 来源只能是内置或已有')
    const url = assertLoopbackUrl(input.url.trim())
    const rawDir = input.dir.trim()
    let dir = rawDir
    if (input.mode === 'external') {
      // 与内置 ComfyUI 配置对齐：必须提供可一键启动的安装目录；目录留空时仅接受自动探测到的有效目录。
      const effectiveDir = rawDir || detectExternalComfyUI('').detected?.dir || ''
      if (!effectiveDir) {
        throw new Error('请填写 ComfyUI 安装目录（需要包含 main.py、comfy 与内置 Python，可一键启动）')
      }
      dir = validateExternalComfyDir(effectiveDir)
    }
    const settings = this.ctx.get('settings')
    if (!settings || typeof settings.mutate !== 'function') throw new Error('当前宿主未提供设置服务，无法保存 ComfyUI 配置')
    await settings.mutate('awbotdsh-local-compute', [
      { op: 'set', path: ['comfyuiMode'], value: input.mode },
      { op: 'set', path: ['comfyuiUrl'], value: url },
      { op: 'set', path: ['comfyuiDir'], value: dir },
    ])
    this.cached = null
    return this.comfyuiSettings()
  }

  comfyuiUrl(): string {
    return this.config.comfyuiUrl.get()
  }

  ollamaUrl(): string {
    return this.config.ollamaUrl.get()
  }

  /**
   * 切换接单意图。只有 Key、会话与能力健康都就绪时才真正上报可接单，
   * 否则回落到不可接单并保留原因。
   */
  async setAccepting(accepting: boolean): Promise<PhaseState> {
    if (!accepting) {
      await this.heartbeat.stop()
      await this.loop.stop()
      this.channel?.close()
      this.channel = null
      this.phase = stateOf('closed')
      if (this.deviceId && this.platform) await this.platform.heartbeat(this.deviceId, false).catch(() => undefined)
      return this.phase
    }
    const key = await readAipddKey(this.ctx)
    const opened = requestOpen(Boolean(key), true)
    if (opened.phase !== 'key-ready') return (this.phase = opened)
    // 环境监测：证据签名 sidecar 未安装/未运行/校验失败时不能接入共享算力。
    // 插件可被篡改，没有 sidecar 签名证据的任务上报不被平台信任。
    if (!this.sidecar?.running) {
      const resolved = this.resolveSidecar()
      this.phase = stateOf('failed', resolved.ok
        ? '证据签名组件（sidecar）未启动，请先在「本地算力」中启动'
        : `证据签名组件（sidecar）未安装：${resolved.reason}`)
      return this.phase
    }
    const probe = await this.probe(true)
    const healthy = probe.ollama.online || probe.comfyui.online
    const caps = availability(probe).filter(row => row.available).map(row => row.capability.key)
    // 接单前必须完成能力测试：至少一类能力可用并真正跑通一次最小推理。
    const test = await this.runCapabilityTest(probe)
    this.capabilityTest = test
    if (!test.ok) {
      this.phase = stateOf('failed', `能力测试未通过：${test.detail}`)
      return this.phase
    }
    this.platform = createPlatformClient(key)
    try {
      const identity = await ensureDeviceIdentity()
      if (!this.deviceId) {
        // 设备注册必须带上 dev_pub：平台把 nodeId ↔ dev_pub 绑定，后续任务上报用它验签。
        const devPub = await this.sidecar.devicePublicKey()
        const device = await this.platform.register({
          name: this.config.deviceName.get(),
          machineCodeHash: identity.machineCodeHash,
          nodeId: identity.nodeId,
          nodeSecret: identity.nodeSecret,
          version: '0.1.0',
          capabilities: caps,
          baseInfo: { ...baseInfo() },
          runtimeInfo: {
            runtime: 'awbotdsh',
            services: this.runtimes.snapshot(),
            reportedAt: new Date().toISOString(),
          },
          resourceSlots: caps.map(key => ({
            slotType: 'ADAPTER', resourceKey: key, capacity: this.config.maxConcurrency.get(),
            usedCapacity: 0, status: 'available',
          })),
          devicePubKey: devPub,
        })
        this.deviceId = device.id
      } else {
        // 设备名可能在设置里改过：同步到平台，失败不影响接单。
        await this.platform.rename(this.deviceId, this.config.deviceName.get()).catch(() => undefined)
      }
      // 任务通道：Redis 连接信息由平台按 Key 下发，用户不填写；取代双向流。
      const channelConfig = parseTaskChannel(await this.platform.taskChannel(), this.deviceId)
      this.channel = new TaskChannel(channelConfig)
      await this.channel.connect()
      this.phase = heartbeatAccepted({ ...stateOf('registered'), phase: 'session-up' }, healthy)
      await this.platform.heartbeat(this.deviceId, this.phase.accepting)
      if (this.phase.accepting) {
        this.loop.start()
        this.heartbeat.start()
      }
    } catch (error) {
      this.phase = stateOf('failed', error instanceof Error ? error.message : String(error))
    }
    return this.phase
  }

  /**
   * 能力测试：对第一个可用运行时做一次最小调用。
   * Ollama 用极短提示词做一次 chat；ComfyUI 只做健康探测（提交工作流需要具体模板）。
   * @param probe - 本次探测结果。
   * @returns 测试结果与说明。
   */
  async runCapabilityTest(probe: Probes): Promise<CapabilityTestResult> {
    const at = new Date().toISOString()
    if (probe.ollama.online) {
      const executor = createOllamaExecutor(this.config.ollamaUrl.get(), this.config.defaultModel.get())
      const result = await executor.run(
        { id: `capability-test-${Date.now()}`, kind: 'llm', payload: { prompt: CAPABILITY_TEST_PROMPT } },
        AbortSignal.timeout(120_000),
      )
      return result.ok
        ? { ok: true, detail: `Ollama 推理通过（${this.config.defaultModel.get()}）`, at }
        : { ok: false, detail: result.error || 'Ollama 推理失败', at }
    }
    if (probe.comfyui.online) return { ok: true, detail: 'ComfyUI 服务健康', at }
    if (probe.funasr.online) return { ok: true, detail: 'FunASR 服务健康', at }
    if (probe.lightx2v.online) return { ok: true, detail: 'LightX2V 服务健康', at }
    if (probe.vectcut.online) return { ok: true, detail: 'VectCutAPI 服务健康', at }
    return { ok: false, detail: '没有任何本机运行时在线', at }
  }

  async startRuntime(runtime: 'ollama' | 'comfyui', request: { executable: string; args?: readonly string[] }): Promise<ManagedState> {
    if (runtime === 'ollama' && !request.executable.trim()) {
      // 用户不填路径：由插件定位已安装的 Ollama（托管安装优先，其次 PATH）。
      const status = await this.ollamaRuntime.status()
      const executable = status.executable ?? ''
      if (!executable) throw new Error('未找到 Ollama，请先点击「安装」')
      return this.runtimes.start({ runtime, executable, ...(request.args ? { args: request.args } : {}) })
    }
    return this.runtimes.start({ runtime, ...request })
  }

  stopRuntime(runtime: 'ollama' | 'comfyui'): Promise<ManagedState> {
    return this.runtimes.stop(runtime)
  }

  /**
   * 执行器按当前配置即时创建：地址或模型改了，下一次任务就用新值。
   * 未知类别不返回 undefined，而是给出兜底执行器：任务照常结算并上报可读的失败原因。
   * @param kind - 平台派发的任务类别。
   * @returns 对应的执行器；没有专门实现时是说明原因的兜底执行器。
   */
  executorFor(kind: string): TaskExecutor {
    switch (kind) {
      case 'llm': return createOllamaExecutor(this.config.ollamaUrl.get(), this.config.defaultModel.get())
      case 'comfyui-image': return createComfyExecutor(this.config.comfyuiUrl.get(), 'comfyui-image')
      case 'comfyui-video': return createComfyExecutor(this.config.comfyuiUrl.get(), 'comfyui-video')
      case 'funasr': return createFunasrExecutor(this.config.funasrUrl.get(), join(dataRoot(), 'output'))
      case 'lightx2v-video': return createLightX2vExecutor(this.config.lightx2vUrl.get(), 'comfyui-video')
      case 'lightx2v-image': return createLightX2vExecutor(this.config.lightx2vUrl.get(), 'comfyui-image')
      case 'vectcut': return createVectcutExecutor(this.config.vectcutUrl.get())
      default: return createUnsupportedExecutor(kind)
    }
  }

  models(): Promise<OllamaModel[]> {
    return listOllamaModels(this.config.ollamaUrl.get())
  }

  async pullModel(name: string, signal?: AbortSignal): Promise<string> {
    this.pullState = { model: name, status: '开始下载', completed: 0, total: 0 }
    try {
      return await pullOllamaModel(this.config.ollamaUrl.get(), name, (progress) => {
        this.pullState = { model: name, status: progress.status, completed: progress.completed ?? 0, total: progress.total ?? 0 }
      }, signal)
    } finally {
      this.pullState = null
    }
  }

  /** 当前下载进度（没有下载时为空）。 */
  pullProgress(): PullState | null {
    return this.pullState
  }

  removeModel(name: string): Promise<void> {
    return removeOllamaModel(this.config.ollamaUrl.get(), name)
  }

  comfyuiDir(): string {
    if (this.comfyuiMode() === 'external') {
      const configured = this.config.comfyuiDir.get().trim()
      const detection = detectExternalComfyUI(configured)
      return detection.detected?.dir ?? configured
    }
    return this.comfySources.sourceDirSync()
  }

  /** 检查一项能力：先探测运行时，再核对模型依赖与最小推理。 */
  async checkCapability(key: string): Promise<CapabilityCheckResult> {
    const capability = CAPABILITIES.find(item => item.key === key)
    if (!capability) throw new Error(`未知能力：${key}`)
    const at = new Date().toISOString()
    const probe = await this.probe(true)
    const runtimeProbe = probe[capability.runtime]
    if (!runtimeProbe.online) {
      const detail = `${RUNTIME_LABELS[capability.runtime]} 未运行`
      this.capabilityTest = { ok: false, detail, at }
      return { key, label: capability.label, ok: false, detail, at }
    }
    const missing: string[] = []
    for (const model of capability.models) {
      const state = await checkCapabilityModel(model)
      if (state.missing) missing.push(model.name)
    }
    if (missing.length > 0) {
      const detail = `缺少模型：${missing.join('、')}`
      this.capabilityTest = { ok: false, detail, at }
      return { key, label: capability.label, ok: false, detail, at }
    }
    let ok = true
    let detail = `${RUNTIME_LABELS[capability.runtime]} 服务健康`
    if (capability.runtime === 'ollama') {
      const executor = createOllamaExecutor(this.config.ollamaUrl.get(), this.config.defaultModel.get())
      const result = await executor.run(
        { id: `capability-check-${Date.now()}`, kind: 'llm', payload: { prompt: CAPABILITY_TEST_PROMPT } },
        AbortSignal.timeout(120_000),
      )
      ok = result.ok
      detail = result.ok
        ? `Ollama 推理通过（${this.config.defaultModel.get()}）`
        : result.error || 'Ollama 推理失败'
    }
    this.capabilityTest = { ok, detail, at }
    return { key, label: capability.label, ok, detail, at }
  }

  /** 开始下载能力模型；重复点击同一模型时返回当前进度。 */
  startModelDownload(modelId: string): ModelDownloadProgress {
    const model = findCapabilityModel(modelId)
    if (!model) throw new Error(`未知模型：${modelId}`)
    const existing = this.modelDownloads.get(modelId)
    if (existing?.phase === 'downloading') return existing
    if ((model.sources ?? []).every(source => source.url.trim() === '')) {
      throw new Error(`模型 ${model.name} 暂未配置下载源`)
    }
    const startedAt = new Date().toISOString()
    const initial: ModelDownloadProgress = {
      modelId: model.id,
      name: model.name,
      phase: 'downloading',
      status: '准备下载',
      completed: 0,
      total: model.sizeBytes ?? 0,
      percent: 0,
      startedAt,
      updatedAt: startedAt,
    }
    this.modelDownloads.set(modelId, initial)
    void downloadCapabilityModel(model, (progress) => {
      this.modelDownloads.set(model.id, progress)
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      const current = this.modelDownloads.get(model.id)
      if (!current || current.phase === 'downloading') {
        this.modelDownloads.set(model.id, {
          ...initial,
          phase: 'failed',
          status: `安装失败：${message}`,
          error: message,
          percent: null,
          updatedAt: new Date().toISOString(),
        })
      }
      this.ctx.logger.warn(`本地算力：模型 ${model.id} 下载失败（${message}）`)
    })
    return initial
  }

  /** 所有模型下载的当前进度（复制一份，避免调用方修改内部表）。 */
  modelDownloadStatus(): Record<string, ModelDownloadProgress> {
    return Object.fromEntries([...this.modelDownloads.entries()].map(([id, progress]) => [id, { ...progress }]))
  }

  /** 检查 GitHub 最新 ComfyUI 版本并判断是否可更新。 */
  comfyuiUpdateCheck(force = false): Promise<ComfyUpdateCheck> {
    return this.comfySources.checkUpdate(force)
  }

  /** 首次安装 ComfyUI Python 环境（基于已下载源码）。 */
  installComfyUI(): Promise<ComfyUpdateProgress> {
    if (this.comfyuiMode() === 'external') {
      return Promise.reject(new Error('当前使用已有 ComfyUI；如需安装内置 ComfyUI，请先切换为内置模式'))
    }
    return this.comfySources.startInstall()
  }

  /** 开始后台更新 ComfyUI 源码到 GitHub 最新版本并更新依赖。 */
  updateComfyUI(): Promise<ComfyUpdateProgress> {
    if (this.comfyuiMode() === 'external') {
      return Promise.reject(new Error('当前使用已有 ComfyUI；如需更新内置 ComfyUI，请先切换为内置模式'))
    }
    return this.comfySources.startUpdate()
  }

  /** 当前 ComfyUI 安装/更新进度。 */
  comfyuiUpdateStatus(): ComfyUpdateProgress {
    return this.comfySources.getProgress()
  }

  /** 启动由本插件托管的 ComfyUI 服务（内置源码或用户已有 ComfyUI）。 */
  async startManagedComfyUI(): Promise<ManagedState> {
    if (this.comfyuiMode() === 'external') return this.startExternalComfyUI()
    const status = await this.comfySources.sourceStatus()
    if (!status.installed) throw new Error('ComfyUI 源码尚未安装')
    if (!status.environment.installed) throw new Error('ComfyUI 环境尚未安装，请先点击「安装」')
    const base = assertLoopbackUrl(this.config.comfyuiUrl.get())
    const url = new URL(base)
    const host = url.hostname === 'localhost' ? '127.0.0.1' : url.hostname
    const port = url.port || '8188'
    const cwd = status.path
    const started = await this.runtimes.start({
      runtime: 'comfyui',
      executable: status.environment.python,
      args: [join(cwd, 'main.py'), '--listen', host, '--port', port],
      cwd,
    })
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      const probe = await probeComfyUI(this.config.comfyuiUrl.get())
      if (probe.online) {
        this.cached = null
        return started
      }
      if (!this.runtimes.snapshot().some(row => row.runtime === 'comfyui' && row.running)) {
        throw new Error('ComfyUI 启动失败：进程已退出，请检查依赖是否完整')
      }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    this.cached = null
    return started
  }

  /** 启动用户已有的 ComfyUI：优先其自带 Python + main.py，其次保存的启动器。 */
  private async startExternalComfyUI(): Promise<ManagedState> {
    const url = this.config.comfyuiUrl.get()
    const online = await probeComfyUI(url)
    if (online.online) {
      this.cached = null
      return { runtime: 'comfyui', running: false }
    }
    const detection = detectExternalComfyUI(this.config.comfyuiDir.get().trim())
    const detected = detection.detected
    if (detected === null) {
      throw new Error(detection.configuredError || '未检测到可用于一键启动的 ComfyUI，请填写包含 main.py、comfy 与内置 Python 的安装目录')
    }
    const launch = buildExternalComfyLaunch(detected, assertLoopbackUrl(url))
    if (launch === null) {
      throw new Error('已有 ComfyUI 缺少可用的内置 Python；请按内置 ComfyUI 配置要求选择包含 Python 的安装目录')
    }
    const started = await this.runtimes.start({
      runtime: 'comfyui',
      executable: launch.executable,
      args: launch.args,
      cwd: launch.cwd,
    })
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      const probe = await probeComfyUI(url)
      if (probe.online) {
        this.cached = null
        return started
      }
      if (!this.runtimes.snapshot().some(row => row.runtime === 'comfyui' && row.running)) {
        throw new Error('ComfyUI 启动失败：进程已退出，请检查已有 ComfyUI 的 Python 环境或启动器')
      }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    this.cached = null
    return started
  }

  /**
   * 定位随包 AIPDD CLI（缓存结果）。
   * @returns 可执行文件或不可用原因。
   */
  private aipddCli(): AipddCliResolution {
    if (this.cliResolved === null) this.cliResolved = resolveAipddCli()
    return this.cliResolved
  }

  /** CLI 的环境：数据目录沿用 AIPDD_HOME / AIPDD_DATA_DIR，不由插件另造。 */
  private cliEnv(): NodeJS.ProcessEnv {
    return { ...process.env, NO_COLOR: '1' }
  }

  /** CLI 的数据目录：优先 AIPDD_DATA_DIR，其次 AIPDD_HOME，默认用户目录下的 .aipdd。 */
  private cliDataDir(): string {
    const explicit = (process.env.AIPDD_DATA_DIR || '').trim()
    if (explicit) return explicit
    const home = (process.env.AIPDD_HOME || '').trim()
    if (home) return home
    return join(homedir(), '.aipdd')
  }

  /**
   * 运行一次 CLI 并收集输出。
   * @param args - 参数列表（不含可执行文件）。
   * @param options - stdin 文本、环境、超时与是否分离运行。
   */
  private async runAipddCli(
    args: readonly string[],
    options: { input?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {},
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    const resolved = this.aipddCli()
    if (!resolved.ok) throw new Error(resolved.reason)
    const subprocess = this.ctx.get('subprocess')
    if (!subprocess || typeof subprocess.spawn !== 'function') throw new Error('宿主未提供 subprocess 服务，无法运行 AIPDD CLI')
    // CLI 以数据目录作为工作目录：首次使用时先创建，避免 spawn 因目录不存在失败。
    mkdirSync(this.cliDataDir(), { recursive: true })
    const handle = subprocess.spawn({
      argv: [resolved.executable, ...args],
      cwd: this.cliDataDir(),
      stdio: {
        stdin: options.input === undefined ? 'ignore' : 'pipe',
        stdout: { maxBytes: 4 * 1024 * 1024 },
        stderr: { maxBytes: 1024 * 1024 },
      },
      graceMs: 5_000,
      ...(options.env ? { env: options.env } : { env: this.cliEnv() }),
      ...(options.signal ? { signal: options.signal } : {}),
    })
    if (options.input !== undefined && handle.stdin) {
      handle.stdin.end(options.input)
    }
    const timeoutMs = options.timeoutMs ?? 120_000
    const timer = setTimeout(() => { handle.terminate() }, timeoutMs)
    try {
      const outcome = await handle.done
      const stdout = handle.collected?.stdout?.readFrom(0).text ?? ''
      const stderr = handle.collected?.stderr?.readFrom(0).text ?? ''
      return { code: outcome.exitCode ?? -1, stdout, stderr }
    } finally {
      clearTimeout(timer)
    }
  }

  /** 运行 CLI 的 JSON 命令；非零退出时带上 CLI 的 message。 */
  private async runAipddCliJson(args: readonly string[], options: { input?: string; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<AipddCliJson> {
    const result = await this.runAipddCli([...args, '--json'], options)
    const json = parseAipddCliJson(result.stdout) ?? parseAipddCliJson(result.stderr)
    if (json === null) {
      const detail = (result.stderr || result.stdout).trim().slice(-500)
      throw new Error(`AIPDD CLI 输出无法解析${detail ? `：${detail}` : ''}`)
    }
    if (json.ok === false) throw new Error(json.message || json.code || 'AIPDD CLI 执行失败')
    return json
  }

  /** 读取 CLI 状态并缓存短时间，避免面板轮询反复拉起进程。 */
  async aipddCliStatus(force = false): Promise<AipddCliStatus> {
    if (!force && this.cliStatusCache && Date.now() - this.cliStatusCache.at < 5_000) return this.cliStatusCache.status
    const resolved = this.aipddCli()
    const platform = currentAipddCliPlatform()
    if (!resolved.ok) {
      const status: AipddCliStatus = {
        available: false, reason: resolved.reason, version: '', platform: platform ?? '',
        loggedIn: false, running: this.cliProcess !== null, processStatus: this.cliProcessStatus,
        error: this.cliError, capabilities: [], earnings: this.cliEarnings, dataDir: this.cliDataDir(),
      }
      this.cliStatusCache = { at: Date.now(), status }
      return status
    }
    let loggedIn = false
    let capabilities: AipddCliCapability[] = []
    let error = this.cliError
    let processPhase = ''
    const readList = async (): Promise<AipddCliJson | null> => {
      const list = await this.runAipddCli(['list', '--json'], { timeoutMs: 30_000 })
      const json = parseAipddCliJson(list.stdout)
      if (json === null && list.code !== 0) error = (list.stderr || list.stdout).trim().slice(-300) || error
      return json
    }
    try {
      let json = await readList()
      // 已配置 Key 但 CLI 未登录时自动登录，再读一次；用户无需手动点登录。
      if (json?.logged_in !== true && await this.ensureCliLogin()) json = await readList()
      loggedIn = json?.logged_in === true
      capabilities = aipddCapabilities(json)
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
    }
    // 读取 CLI 自己的接单状态；它比插件内存里的进程句柄更可靠（例如客户端重启后）。
    try {
      const current = await this.runAipddCli(['status', '--json'], { timeoutMs: 30_000 })
      const json = parseAipddCliJson(current.stdout)
      const statusValue = json?.status && typeof json.status === 'object' ? json.status as Record<string, unknown> : null
      processPhase = typeof statusValue?.phase === 'string' ? statusValue.phase : ''
      if (processPhase) this.cliProcessStatus = processPhase
    } catch {
      // status 只是展示，失败不影响登录与能力信息。
    }
    if (!loggedIn) {
      try {
        const doctor = await this.runAipddCli(['doctor', '--json'], { timeoutMs: 30_000 })
        const json = parseAipddCliJson(doctor.stdout)
        capabilities = aipddCapabilities(json)
        if (json?.logged_in === true) loggedIn = true
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause)
      }
    }
    const status: AipddCliStatus = {
      available: true,
      reason: '',
      version: resolved.version,
      platform: resolved.platform,
      loggedIn,
      running: this.cliProcess !== null || (processPhase !== '' && !/已停止|stopped/i.test(processPhase)),
      processStatus: this.cliProcessStatus,
      error,
      capabilities,
      earnings: this.cliEarnings,
      dataDir: this.cliDataDir(),
    }
    this.cliStatusCache = { at: Date.now(), status }
    return status
  }

  /** 用已配置的 AIPDD API Key 登录 CLI；Key 只经标准输入传递。 */
  async aipddCliLogin(input?: { key?: string }): Promise<AipddCliStatus> {
    const provided = input?.key?.trim() ?? ''
    let key = provided
    if (key) {
      if (/\s/u.test(key)) throw new Error('AIPDD API Key 不能包含空白字符')
      // 与「API 与平台连接」共用同一个凭据：写入后设置-模型等所有使用方立即读到新值。
      const credentials = this.ctx.get('credentials')
      if (!credentials || typeof credentials.set !== 'function') throw new Error('凭据服务不可用，无法保存 AIPDD API Key')
      await credentials.set(credentialRef(AIPDD_KEY_REF), key)
      this.cliLoginAttempt = null
    } else {
      key = await readAipddKey(this.ctx)
    }
    if (!key) throw new Error('请填写 AIPDD API Key')
    const ok = await this.loginWithKey(key)
    if (!ok) throw new Error(`AIPDD CLI 登录失败：${this.cliError || '未知错误'}`)
    return this.aipddCliStatus(true)
  }

  /** 用给定 Key 登录一次 CLI（不递归读取状态）。 */
  private async loginWithKey(key: string): Promise<boolean> {
    this.cliStatusCache = null
    const result = await this.runAipddCli(['login', '--json'], { input: `${key}\n`, timeoutMs: 60_000 })
    const json = parseAipddCliJson(result.stdout) ?? parseAipddCliJson(result.stderr)
    // CLI 的 login 即使失败也可能以退出码 0 结束：以 JSON 的 ok/code 为准。
    if (result.code !== 0 || json?.ok === false || json === null) {
      this.cliError = json?.message || json?.code
        || (result.stderr || result.stdout).trim().slice(-400)
        || `退出码 ${result.code}`
      return false
    }
    this.cliError = ''
    return true
  }

  /**
   * 确保 CLI 已登录：Key 已配置且未登录时自动登录一次。
   * 单飞避免并发重复执行；同一 Key 失败后冷却一分钟，Key 变化会立即重试。
   */
  private async ensureCliLogin(): Promise<boolean> {
    if (this.cliLoginPending !== null) return this.cliLoginPending
    const key = await readAipddKey(this.ctx)
    if (!key) return false
    const keyHash = createHash('sha256').update(key).digest('hex')
    const attempt = this.cliLoginAttempt
    if (attempt !== null && attempt.keyHash === keyHash && !attempt.ok && Date.now() - attempt.at < 60_000) return false
    this.cliLoginPending = this.loginWithKey(key)
      .then((ok) => {
        this.cliLoginAttempt = { keyHash, at: Date.now(), ok }
        if (!ok) this.ctx.logger.warn(`共享算力 CLI：自动登录失败（${this.cliError || '未知错误'}）`)
        return ok
      })
      .catch((cause: unknown) => {
        this.cliLoginAttempt = { keyHash, at: Date.now(), ok: false }
        this.cliError = cause instanceof Error ? cause.message : String(cause)
        return false
      })
      .finally(() => { this.cliLoginPending = null })
    return this.cliLoginPending
  }

  /** 对一项能力提交免费试单。 */
  async aipddCliTest(capability: string): Promise<AipddCliJson> {
    const name = capability.trim()
    if (!name) throw new Error('请指定要试单的能力')
    await this.ensureCliLogin()
    const result = await this.runAipddCliJson(['test', name], { timeoutMs: 20 * 60_000 })
    this.cliStatusCache = null
    return result
  }

  /** 开始接单：后台运行 CLI，输出写入插件日志；同一能力重复启动返回当前状态。 */
  async aipddCliStart(capability: string): Promise<AipddCliStatus> {
    const name = capability.trim()
    if (!name) throw new Error('请指定要接单的能力')
    if (this.cliProcess !== null) return this.aipddCliStatus(true)
    const resolved = this.aipddCli()
    if (!resolved.ok) throw new Error(resolved.reason)
    // 开始接单前同样自动登录；失败时由 CLI 自己给出可操作原因。
    await this.ensureCliLogin()
    const subprocess = this.ctx.get('subprocess')
    if (!subprocess || typeof subprocess.spawn !== 'function') throw new Error('宿主未提供 subprocess 服务，无法启动接单')
    mkdirSync(this.cliDataDir(), { recursive: true })
    this.cliError = ''
    this.cliProcessStatus = `正在启动 ${name} 接单…`
    const handle = subprocess.spawn({
      argv: [resolved.executable, 'start', name],
      cwd: this.cliDataDir(),
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      graceMs: 10_000,
      env: this.cliEnv(),
    })
    this.cliProcess = handle
    const consume = (stream: NodeJS.ReadableStream | null | undefined): void => {
      stream?.setEncoding?.('utf8')
      stream?.on('data', (chunk: unknown) => {
        const line = String(chunk).trim()
        if (!line) return
        this.cliProcessStatus = line.slice(-500)
        this.ctx.logger.info(`共享算力 CLI：${this.cliProcessStatus}`)
      })
    }
    consume(handle.stdout)
    consume(handle.stderr)
    const exited = handle.done.then((outcome) => {
      if (this.cliProcess === handle) this.cliProcess = null
      this.cliProcessStatus = outcome.exitCode === 0 ? '接单进程已退出' : `接单进程已退出（退出码 ${outcome.exitCode ?? 'signal'}）`
      this.cliStatusCache = null
      return outcome
    }).catch((cause: unknown) => {
      if (this.cliProcess === handle) this.cliProcess = null
      this.cliError = cause instanceof Error ? cause.message : String(cause)
      this.cliStatusCache = null
      throw cause
    })
    // 接单进程应在启动后继续运行；立即退出说明登录、权限或 Hub 不可达，必须让界面看到原因。
    const early = await Promise.race([
      exited.then(outcome => ({ exited: true as const, outcome })),
      new Promise<{ exited: false }>((resolve) => setTimeout(() => { resolve({ exited: false }) }, 1_500)),
    ])
    if (early.exited && early.outcome.exitCode !== 0) {
      throw new Error(this.cliProcessStatus || `接单进程启动失败（退出码 ${early.outcome.exitCode ?? 'signal'}）`)
    }
    this.cliStatusCache = null
    return this.aipddCliStatus(true)
  }

  /** 停止接单并等待 CLI 结束。 */
  async aipddCliStop(): Promise<AipddCliStatus> {
    const handle = this.cliProcess
    this.cliProcess = null
    if (handle) {
      handle.terminate()
      await handle.waitForExit(AbortSignal.timeout(30_000)).catch(() => false)
    }
    // 即使进程已丢失，也执行一次 stop 让 CLI 清理后台状态。
    const resolved = this.aipddCli()
    if (resolved.ok) {
      await this.runAipddCli(['stop'], { timeoutMs: 60_000 }).catch(() => undefined)
    }
    this.cliProcessStatus = '接单已停止'
    this.cliStatusCache = null
    return this.aipddCliStatus(true)
  }

  /** 查询收益：原始 JSON 交给平台页面解释，不在本地换算积分。 */
  async aipddCliEarnings(): Promise<AipddCliJson | null> {
    const result = await this.runAipddCli(['earnings', '--json'], { timeoutMs: 30_000 })
    const json = parseAipddCliJson(result.stdout)
    if (json === null) {
      const message = (result.stderr || result.stdout).trim().slice(-300)
      this.cliError = message || this.cliError
      return null
    }
    if (json.ok === false) {
      // 未登录等原因交给界面提示，不伪装成空数据。
      this.cliError = json.message || json.code || '收益查询失败'
      return json
    }
    this.cliError = ''
    this.cliEarnings = json
    return json
  }

  /** 读取 CLI 日志（可按订单 id 过滤）。 */
  async aipddCliLogs(orderId?: string): Promise<AipddCliJson | null> {
    const args = ['logs', ...(orderId?.trim() ? [orderId.trim()] : []), '--json']
    const result = await this.runAipddCli(args, { timeoutMs: 30_000 })
    const json = parseAipddCliJson(result.stdout)
    if (json?.ok === false) this.cliError = json.message || json.code || '日志读取失败'
    return json
  }

  async installComponent(id: string, signal?: AbortSignal): Promise<{ installed: string; overall: string; remaining: string[] }> {
    const env = this.ctx.get('awbotdshEnv') as {
      install?: (id: string, signal?: AbortSignal) => Promise<{
        result: { id: string; detail?: string }
        report: { overall: string; items: Array<{ id: string; status: string }> }
      }>
    } | undefined
    if (!env?.install) throw new Error('平台接入插件（awbotdsh-api-link）未启用，无法安装本机组件')
    const outcome = await env.install(id, signal ?? AbortSignal.timeout(40 * 60_000))
    return {
      installed: outcome.result.detail ?? outcome.result.id,
      overall: outcome.report.overall,
      remaining: outcome.report.items.filter(item => item.status !== 'ok').map(item => item.id),
    }
  }

  installNode(repoUrl: string, name: string): Promise<{ path: string }> {
    return installCustomNode(this.ctx, this.comfyuiDir(), repoUrl, name)
  }

  removeNode(name: string): Promise<void> {
    return removeCustomNode(this.comfyuiDir(), name)
  }

  /** 解析生效的 sidecar：显式配置优先；未配置时自动使用随包产物。 */
  private resolveSidecar(): SidecarResolution {
    const executable = this.config.sidecarExecutable.get().trim()
    const sha256 = this.config.sidecarSha256.get().trim()
    if (executable || sha256) {
      if (!executable || !sha256) return { ok: false, reason: 'sidecar 配置不完整：需同时填写可执行文件路径与 SHA-256' }
      if (!/^[0-9a-fA-F]{64}$/.test(sha256)) return { ok: false, reason: 'sidecar SHA-256 格式无效（需要 64 位十六进制）' }
      try {
        if (!statSync(executable).isFile()) return { ok: false, reason: `sidecar 路径不是普通文件：${executable}` }
      } catch (error) {
        // 文件不存在或不可访问：按未安装报告原因，不回退到随包产物。
        return { ok: false, reason: `sidecar 可执行文件不可用：${error instanceof Error ? error.message : String(error)}` }
      }
      return { ok: true, executable, sha256 }
    }
    const bundled = resolveBundledSidecar()
    if (!bundled.ok) return bundled
    return { ok: true, executable: bundled.executable, sha256: bundled.sha256 }
  }

  /** sidecar 的当前状态：只含布尔与公钥前缀。 */
  sidecarStatus(): SidecarStatus {
    const resolved = this.resolveSidecar()
    return {
      configured: resolved.ok,
      running: this.sidecar?.running ?? false,
      devicePubKeyPrefix: this.sidecarPubKey.slice(0, 12),
      reason: resolved.ok ? '' : resolved.reason,
    }
  }

  /**
   * 启动 sidecar：先校验产物完整性，再握手并取回设备公钥。
   * 默认使用随包产物；显式配置路径与摘要时以配置为准。
   */
  async sidecarStart(): Promise<SidecarStatus> {
    const resolved = this.resolveSidecar()
    if (!resolved.ok) throw new Error(resolved.reason)
    if (this.sidecar?.running) return this.sidecarStatus()
    await this.sidecar?.dispose()
    this.sidecar = null
    this.sidecarPubKey = ''
    const subprocess = this.ctx.get('subprocess')
    if (!subprocess || typeof subprocess.spawn !== 'function') throw new Error('宿主未提供 subprocess 服务，无法启动 sidecar')
    const spawn: SidecarSpawn = spec => subprocess.spawn(spec)
    const proxy = await startSidecar(
      { executable: resolved.executable, sha256: resolved.sha256, dataDir: join(dataRoot(), 'sidecar') },
      spawn,
    )
    try {
      this.sidecarPubKey = await proxy.devicePublicKey()
    } catch (error) {
      await proxy.dispose()
      throw error
    }
    this.sidecar = proxy
    return this.sidecarStatus()
  }

  /** 停止 sidecar 并清空公钥缓存。 */
  async sidecarStop(): Promise<SidecarStatus> {
    const proxy = this.sidecar
    this.sidecar = null
    this.sidecarPubKey = ''
    await proxy?.dispose()
    return this.sidecarStatus()
  }

  /**
   * 任务执行期间的原始往返落盘钩子：把完整请求与响应写进任务目录，
   * 供 sidecar 之后读盘提取指标。未产生任务号时不落盘。
   * @param task - 平台任务。
   * @returns 执行器钩子；没有任务号时为 undefined。
   */
  private rawHooks(task: ComputeTask): { onRaw: (entry: { request: unknown; response: unknown }) => void } | undefined {
    const assignmentId = task.id
    if (!assignmentId) return undefined
    const service = task.kind === 'llm' ? 'ollama'
      : task.kind === 'comfyui-image' || task.kind === 'comfyui-video' || task.kind === 'lightx2v-video' || task.kind === 'lightx2v-image' ? 'comfyui'
        : null
    if (!service) return undefined
    return {
      onRaw: (entry) => {
        // 落盘失败不打断任务：证据缺失由平台按无证据处理。
        void appendRawLog(assignmentId, service, entry).catch((error: unknown) => {
          this.ctx.logger.warn(`本地算力：原始日志落盘失败（${error instanceof Error ? error.message : String(error)}）`)
        })
      },
    }
  }

  /**
   * 任务收尾时请 sidecar 签名证据；没有 sidecar 时返回空对象。
   * @param task - 平台任务（id 即 assignmentId）。
   * @returns 凭证、证据与签名。
   */
  private async signTaskEvidence(task: ComputeTask): Promise<TaskEvidence> {
    const proxy = this.sidecar
    if (!proxy?.running) return {}
    const credential = parseCredential({
      assignmentId: task.id,
      taskNonce: typeof task.payload.taskNonce === 'string' ? task.payload.taskNonce : '',
      inputHash: typeof task.payload.inputHash === 'string' ? task.payload.inputHash : '',
    })
    if (!credential) return {}
    const signed = await proxy.signEvidence({
      credential,
      logDir: rawLogDir(safeAssignmentDir(task.id)),
      outputDir: join(dataRoot(), 'output', safeAssignmentDir(task.id)),
    })
    return evidenceFields(signed)
  }

  /** 插件释放：先停心跳与接单循环，再停 sidecar 与全部受管运行时。 */
  async dispose(): Promise<void> {
    this.comfySources.cancel()
    await this.heartbeat.stop()
    await this.loop.stop()
    this.channel?.close()
    this.channel = null
    await this.sidecarStop()
    await this.runtimes.dispose()
  }

  /**
   * 记录一条任务事实（由接单循环的回调调用）。
   * @param record - 任务 id、类别、阶段、耗时。
   */
  recordTask(record: Omit<TaskRecord, 'at'>): void {
    this.recentTasks.push({ ...record, at: new Date().toISOString() })
    if (this.recentTasks.length > MAX_TASK_RECORDS) this.recentTasks.splice(0, this.recentTasks.length - MAX_TASK_RECORDS)
  }
}
