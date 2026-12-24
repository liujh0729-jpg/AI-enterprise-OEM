/**
 * 本地算力服务：插件对外（其他插件、面板、工具）的唯一门面。
 *
 * 它持有运行时探测与托管、随包 AIPDD CLI 的状态/登录/接单转发，并把
 * 「ComfyUI 运行地址」暴露给创作插件，使创作里的 ComfyUI 调用落在
 * 本插件管理的本机服务上。共享算力状态与执行由 CLI 负责；积分由平台计算，
 * 本服务不计算、不展示。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { arch, cpus, homedir, hostname, platform as osPlatform, totalmem } from 'node:os'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { LocalComputeConfig } from './config.js'
import { assertLoopbackUrl, probeComfyUI, probeFunasr, probeLightx2v, probeOllama, probeAipddCut, type ProbeResult } from './environment/probe.js'
import { type RuntimeKind } from './executor/catalog.js'
import { createOllamaExecutor } from './executor/ollama.js'
import { createComfyExecutor } from './executor/comfyui.js'
import { createFunasrExecutor } from './executor/funasr.js'
import { createLightX2vExecutor } from './executor/lightx2v.js'
import { createAipddCutExecutor } from './executor/aipddcut.js'
import { createUnsupportedExecutor } from './executor/fallback.js'
import type { TaskExecutor } from './executor/types.js'
import { RuntimeManager, type ManagedState } from './runtime/manage.js'
import { OllamaRuntime } from './runtime/ollama-runtime.js'
import { dataRoot } from './runtime/diagnose.js'
import { listOllamaModels, pullOllamaModel, removeOllamaModel, type OllamaModel } from './runtime/models.js'
import { installCustomNode, removeCustomNode } from './runtime/custom-nodes.js'
import { maskKey, readAipddKey, AIPDD_KEY_REF } from './session/key.js'
import { downloadCapabilityModel, findCapabilityModel, type ModelDownloadProgress } from './runtime/model-install.js'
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
  aipddEvents,
  currentAipddCliPlatform,
  hideAipddWorkerWindows,
  parseAipddCliJson,
  resolveAipddCli,
  type AipddCliCapability,
  type AipddCliEvent,
  type AipddCliJson,
  type AipddCliPlatform,
  type AipddCliResolution,
} from './runtime/aipdd-cli.js'
import { createModelP2PManager, type LocalModelP2PStatus, type ModelP2PManager } from './runtime/model-p2p.js'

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
    readonly source: 'configured' | 'media-config' | 'auto-detected'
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
  /** 当前 CLI 登录账号（掩码，来自 CLI 能力目录）。 */
  readonly account: string
  /** CLI 已注册的设备 ID（来自 CLI 配置；未注册时为空串）。 */
  readonly deviceId: string
  /** CLI 当前正在接单或最近一次接单的能力代码。 */
  readonly capability: string
  /** CLI 报告的接单阶段（如 等待任务 / 收尾中 / 已停止）。 */
  readonly phase: string
  /** 接单进程是否在运行（以 CLI status + last_contact 新鲜度为准）。 */
  readonly running: boolean
  /** CLI 最近一次心跳联系时间（ISO 8601；未知时为空串）。 */
  readonly lastContact: string
  /** 接单进程最近一行状态。 */
  readonly processStatus: string
  /** 最近一次失败原因。 */
  readonly error: string
  /** CLI 报告的最近一次接单错误（如 HUB_UNAVAILABLE）。 */
  readonly lastError: string
  /** 能力目录（已登录时来自 list，否则来自 doctor）。 */
  readonly capabilities: AipddCliCapability[]
  /** CLI 最近的任务/状态事件（来自 aipdd logs --json）。 */
  readonly events: readonly AipddCliEvent[]
  /** 收益等原始 CLI JSON（只读展示，不本地计价）。 */
  readonly earnings: AipddCliJson | null
  /** CLI 实际使用的本地数据目录。 */
  readonly dataDir: string
  /** 本地模型 P2P 做种/下载状态。 */
  readonly modelP2P: LocalModelP2PStatus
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

/** 面板与工具读取的一次快照（共享算力状态一律来自 CLI）。 */
export interface LocalComputeSnapshot {
  /** Key 是否已配置与掩码。 */
  readonly key: { configured: boolean; masked: string }
  readonly runtimes: RuntimeStatus[]
  /** 本机基础信息与 CLI 设备身份。 */
  readonly device: {
    readonly name: string
    readonly account: string
    readonly hostname: string
    readonly platform: string
    readonly arch: string
    readonly cpus: number
    readonly memoryGB: number
    readonly registeredId: string
  }
  /** 默认模型名。 */
  readonly defaultModel: string
  /** 本机 ComfyUI 源码安装与版本状态。 */
  readonly comfyui: ComfySourceStatus
  /** ComfyUI 来源（内置/已有）与探测到的已有安装。 */
  readonly comfyuiSettings: ComfyUISettingsView
  /** 随包 AIPDD CLI 的唯一真源状态。 */
  readonly cli: AipddCliStatus
}

/** 对外服务接口（`ctx.awbotdshLocalCompute`）。 */
export interface LocalComputeService {
  snapshot(force?: boolean): Promise<LocalComputeSnapshot>
  /** 创作插件等消费方使用的 ComfyUI 运行地址。 */
  comfyuiUrl(): string
  /** 本机推理地址。 */
  ollamaUrl(): string
  startRuntime(runtime: 'ollama' | 'comfyui', request: { executable: string; args?: readonly string[] }): Promise<ManagedState>
  stopRuntime(runtime: 'ollama' | 'comfyui'): Promise<ManagedState>
  /** 按任务类别取执行器（供本机推理工具使用）；未知类别返回说明原因的兜底执行器。 */
  executorFor(kind: string): TaskExecutor
  /** 已安装的 Ollama 模型。 */
  models(): Promise<OllamaModel[]>
  /** 拉取（安装）一个模型；进度只在完成时返回。 */
  pullModel(name: string, signal?: AbortSignal): Promise<string>
  /** 删除一个模型。 */
  removeModel(name: string): Promise<void>
  /** 当前下载进度（没有下载时为空）。 */
  pullProgress(): PullState | null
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
  /** 自动检测本机已有 ComfyUI，检测到后自动保存为已有模式并返回配置。 */
  autoDetectComfyUI(): Promise<ComfyUISettingsView>
  /** AIPDD 共享算力 CLI 的当前状态（版本、登录、接单、能力、收益）。 */
  aipddCliStatus(force?: boolean): Promise<AipddCliStatus>
  /** 用已配置或新填写的 AIPDD API Key 登录 CLI；新 Key 会写入统一凭据。 */
  aipddCliLogin(input?: { key?: string }): Promise<AipddCliStatus>
  /** 对一项能力提交免费试单。 */
  aipddCliTest(capability: string): Promise<AipddCliJson>
  /** 准备一项能力的本地环境（调用 CLI `setup`）。 */
  aipddCliSetup(capability: string): Promise<AipddCliJson>
  /** 开始接单（后台运行，退出后由插件释放）。 */
  aipddCliStart(capability: string): Promise<AipddCliStatus>
  /** 停止接单并等待当前任务结束。 */
  aipddCliStop(): Promise<AipddCliStatus>
  /** 查询收益（原始 CLI JSON，不本地计价）。 */
  aipddCliEarnings(): Promise<AipddCliJson | null>
  /** 读取 CLI 日志（可按订单 id 过滤）。 */
  aipddCliLogs(orderId?: string): Promise<AipddCliJson | null>
  /** 本地模型 P2P 当前状态（做种文件等）。 */
  modelP2PStatus(): LocalModelP2PStatus
  /** 匿名分片做种路由处理器（/api/local-compute/models/serve/<sha>/<piece>）。 */
  serveModelPiece(req: IncomingMessage, res: ServerResponse): Promise<void>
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

/** 一次探测的全部运行时结果。 */
type Probes = Record<RuntimeKind, ProbeResult>

export class LocalCompute implements LocalComputeService {
  private readonly runtimes: RuntimeManager
  /** Ollama 的安装/启动状态与可执行文件定位。 */
  private readonly ollamaRuntime: OllamaRuntime
  private ollamaInstalled = false
  private cached: { at: number; probe: Probes } | null = null
  /** 正在进行的一次模型下载进度。 */
  private pullState: PullState | null = null
  /** 能力模型下载进度（按模型 id 保存最近状态）。 */
  private readonly modelDownloads = new Map<string, ModelDownloadProgress>()
  /** ComfyUI 源码默认安装与更新管理器。 */
  private readonly comfySources = new ComfySourceManager()
  /** AIPDD 共享算力 CLI：解析结果缓存与最近状态。 */
  private cliResolved: AipddCliResolution | null = null
  private cliStatusCache: { at: number; status: AipddCliStatus } | null = null
  private cliProcessStatus = ''
  private cliError = ''
  private cliCapability = ''
  private cliWindowHiddenKey = ''
  private cliEarnings: AipddCliJson | null = null
  /** 当前 CLI 登录对应的共享 Key 哈希：共享凭据变化时强制重新登录。 */
  private cliLoginKeyHash = ''
  /** 自动登录单飞与失败冷却：避免并发/轮询反复拉起 CLI。 */
  private cliLoginPending: Promise<boolean> | null = null
  private cliLoginAttempt: { keyHash: string; at: number; ok: boolean } | null = null
  /** 本地模型 P2P：接单时自动做种，缺失时优先从 P2P 下载。 */
  private readonly modelP2P: ModelP2PManager

  private readonly hideCliWindows: (executable: string) => Promise<void>

  constructor(
    private readonly ctx: Context,
    private readonly config: LocalComputeConfig,
    options: { hideCliWindows?: (executable: string) => Promise<void> } = {},
  ) {
    this.hideCliWindows = options.hideCliWindows ?? hideAipddWorkerWindows
    this.modelP2P = createModelP2PManager(ctx)
    this.runtimes = new RuntimeManager(ctx)
    this.ollamaRuntime = new OllamaRuntime({
      subprocess: ctx.get('subprocess') as never,
    })
  }

  private async probe(force: boolean): Promise<Probes> {
    if (!force && this.cached && Date.now() - this.cached.at < PROBE_CACHE_MS) return this.cached.probe
    const [ollama, comfyui, funasr, lightx2v, aipddcut] = await Promise.all([
      probeOllama(this.config.ollamaUrl.get()),
      probeComfyUI(this.config.comfyuiUrl.get()),
      probeFunasr(this.config.funasrUrl.get()),
      probeLightx2v(this.config.lightx2vUrl.get()),
      probeAipddCut(this.config.aipddcutUrl.get()),
    ])
    this.cached = { at: Date.now(), probe: { ollama, comfyui, funasr, lightx2v, aipddcut } }
    return this.cached.probe
  }

  async snapshot(force = false): Promise<LocalComputeSnapshot> {
    const key = await readAipddKey(this.ctx)
    const probe = await this.probe(force)
    const managed = this.runtimes.snapshot()
    const comfyui = await this.comfySources.sourceStatus()
    const comfyuiSettings = await this.comfyuiSettings()
    const ollama = await this.ollamaRuntime.status().catch(() => null)
    this.ollamaInstalled = ollama !== null && ollama.state !== 'not_installed'
    const external = comfyuiSettings.mode === 'external'
    const externalInstalled = Boolean(comfyuiSettings.detected?.dir && comfyuiSettings.detected.launchable)
    const externalVersion = comfyuiSettings.detected?.version ?? ''
    const cli = await this.aipddCliStatus(false)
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
      device: {
        name: hostname(),
        account: cli.account,
        hostname: hostname(),
        platform: osPlatform(),
        arch: arch(),
        cpus: cpus().length,
        memoryGB: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
        registeredId: cli.deviceId,
      },
      defaultModel: this.config.defaultModel.get(),
      comfyui,
      comfyuiSettings,
      cli,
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
    await settings.mutate('awbotdsh-api-link', [
      { op: 'set', path: ['comfyuiMode'], value: input.mode },
      { op: 'set', path: ['comfyuiUrl'], value: url },
      { op: 'set', path: ['comfyuiDir'], value: dir },
    ])
    this.cached = null
    return this.comfyuiSettings()
  }

  /**
   * 自动检测本机已有 ComfyUI：依次检查本插件已保存目录、创作插件配置、
   * 家目录与常见磁盘目录；找到后自动保存为已有模式，无需用户填写地址和目录。
   */
  async autoDetectComfyUI(): Promise<ComfyUISettingsView> {
    const configured = this.config.comfyuiDir.get().trim()
    const detection = detectExternalComfyUI(configured, undefined, { search: true })
    const detected = detection.detected
    if (detected === null) {
      throw new Error(detection.configuredError || '未检测到本机已安装的 ComfyUI（需要包含 main.py、comfy 与内置 Python）')
    }
    let url = this.config.comfyuiUrl.get()
    if (detected.url) {
      try { url = assertLoopbackUrl(detected.url) } catch {
        // 创作插件保存的地址不是回环地址时，沿用本插件配置的本地回环地址。
      }
    }
    try {
      url = assertLoopbackUrl(url)
    } catch {
      url = 'http://127.0.0.1:8188'
    }
    return this.saveComfyUISettings({ mode: 'external', url, dir: detected.dir })
  }

  comfyuiUrl(): string {
    return this.config.comfyuiUrl.get()
  }

  ollamaUrl(): string {
    return this.config.ollamaUrl.get()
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
      case 'aipddcut': return createAipddCutExecutor(this.config.aipddcutUrl.get())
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
    // 有 NVIDIA GPU 但虚拟环境是 CPU 版 PyTorch 时，用 --cpu 启动，避免 ComfyUI 调 CUDA 直接崩溃。
    const launchMode = await this.comfySources.resolveComfyLaunchMode().catch(() => 'cpu' as const)
    if (launchMode === 'cpu') {
      this.ctx.logger.warn('本地算力：ComfyUI 使用 CPU 模式启动（未检测到可用 CUDA 版 PyTorch）；如需 GPU 加速请在「算力配置」重新安装 ComfyUI 环境')
    }
    const started = await this.runtimes.start({
      runtime: 'comfyui',
      executable: status.environment.python,
      args: [
        join(cwd, 'main.py'),
        '--listen', host, '--port', port,
        ...(launchMode === 'cpu' ? ['--cpu'] : []),
      ],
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

  /** CLI 数据目录（配置、状态与日志所在目录）。 */
  private cliHome(): string {
    const home = (process.env.AIPDD_HOME || '').trim()
    return home || join(homedir(), '.aipdd')
  }

  /** CLI 本地模型/虚拟环境数据目录：优先 storage.json 记录，其次 AIPDD_DATA_DIR，最后回退 CLI 主页。 */
  private cliDataDir(capabilityDataDir = ''): string {
    try {
      const raw = JSON.parse(readFileSync(join(this.cliHome(), 'storage.json'), 'utf8')) as Record<string, unknown>
      if (typeof raw.data_dir === 'string' && raw.data_dir.trim()) return raw.data_dir.trim()
    } catch {
      // 尚未初始化或文件不可读：按环境变量与能力目录回退。
    }
    const explicit = (process.env.AIPDD_DATA_DIR || '').trim()
    if (explicit) return explicit
    if (capabilityDataDir.trim()) return capabilityDataDir.trim()
    return this.cliHome()
  }

  /** 读取 CLI 记住的设备 ID 与 Key（只用于状态展示与共享凭据一致性校验，不外露）。 */
  private readCliConfig(): { deviceId: string; key: string } {
    try {
      const raw = JSON.parse(readFileSync(join(this.cliHome(), 'config.json'), 'utf8')) as Record<string, unknown>
      return {
        deviceId: typeof raw.Device === 'string' ? raw.Device.trim() : '',
        key: typeof raw.Key === 'string' ? raw.Key.trim() : '',
      }
    } catch {
      return { deviceId: '', key: '' }
    }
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
    // CLI 以配置目录作为工作目录：首次使用时先创建，避免 spawn 因目录不存在失败。
    mkdirSync(this.cliHome(), { recursive: true })
    const handle = subprocess.spawn({
      argv: [resolved.executable, ...args],
      cwd: this.cliHome(),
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
    const cliConfig = this.readCliConfig()
    if (!resolved.ok) {
      const status: AipddCliStatus = {
        available: false, reason: resolved.reason, version: '', platform: platform ?? '',
        loggedIn: false, account: '', deviceId: cliConfig.deviceId, capability: this.cliCapability, phase: '', running: false,
        lastContact: '', processStatus: this.cliProcessStatus, error: this.cliError, lastError: '',
        capabilities: [], events: [], earnings: this.cliEarnings, dataDir: this.cliDataDir(),
        modelP2P: this.modelP2P.getStatus(),
      }
      this.cliStatusCache = { at: Date.now(), status }
      return status
    }
    const sharedKey = await readAipddKey(this.ctx)
    const sharedHash = sharedKey ? createHash('sha256').update(sharedKey).digest('hex') : ''
    let loggedIn = false
    let account = ''
    let capabilities: AipddCliCapability[] = []
    let error = ''
    let processPhase = ''
    let capability = this.cliCapability
    let lastError = ''
    let lastContact = ''
    let events: AipddCliEvent[] = []
    const readList = async (): Promise<AipddCliJson | null> => {
      const list = await this.runAipddCli(['list', '--json'], { timeoutMs: 30_000 })
      const json = parseAipddCliJson(list.stdout)
      if (json === null && list.code !== 0) error = (list.stderr || list.stdout).trim().slice(-300)
      if (json?.ok === false) error = json.message || json.code || error
      return json
    }
    try {
      let json = await readList()
      // CLI 未登录，或共享凭据与 CLI 记录的 Key 不一致时自动登录一次：确保共享凭据是唯一 Key 来源。
      const configKeyDiffers = sharedKey !== '' && cliConfig.key !== '' && cliConfig.key !== sharedKey
      const trackedKeyDiffers = sharedHash !== '' && this.cliLoginKeyHash !== '' && this.cliLoginKeyHash !== sharedHash
      if ((json?.logged_in !== true || sharedHash === '' || configKeyDiffers || trackedKeyDiffers) && sharedKey !== '') {
        if (await this.ensureCliLogin()) json = await readList()
      }
      if (json?.logged_in !== true && this.cliError) error = this.cliError
      loggedIn = json?.logged_in === true
      capabilities = aipddCapabilities(json)
      const catalog = json?.catalog && typeof json.catalog === 'object' ? json.catalog as Record<string, unknown> : null
      if (typeof catalog?.account === 'string') account = catalog.account
      // 已登录且 CLI 配置的 Key 与共享凭据一致（或配置不可读）时，记为当前进程已对齐的登录。
      if (loggedIn && sharedHash !== '' && (cliConfig.key === '' || cliConfig.key === sharedKey)
        && (this.cliLoginKeyHash === '' || this.cliLoginKeyHash === sharedHash)) {
        this.cliLoginKeyHash = sharedHash
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
    }
    // 读取 CLI 自己的接单状态；它是接单是否运行的唯一真源。
    try {
      const current = await this.runAipddCli(['status', '--json'], { timeoutMs: 30_000 })
      const json = parseAipddCliJson(current.stdout)
      const statusValue = json?.status && typeof json.status === 'object' ? json.status as Record<string, unknown> : null
      processPhase = typeof statusValue?.phase === 'string' ? statusValue.phase : ''
      if (typeof statusValue?.capability === 'string' && statusValue.capability) capability = statusValue.capability
      if (typeof statusValue?.last_error === 'string') lastError = statusValue.last_error
      if (typeof statusValue?.last_contact === 'string') lastContact = statusValue.last_contact
      if (processPhase) this.cliProcessStatus = processPhase
      if (capability) this.cliCapability = capability
    } catch {
      // status 失败不影响登录与能力信息。
    }
    if (!loggedIn) {
      try {
        const doctor = await this.runAipddCli(['doctor', '--json'], { timeoutMs: 30_000 })
        const json = parseAipddCliJson(doctor.stdout)
        capabilities = aipddCapabilities(json)
        if (json?.logged_in === true) loggedIn = true
        const catalog = json?.catalog && typeof json.catalog === 'object' ? json.catalog as Record<string, unknown> : null
        if (typeof catalog?.account === 'string') account = catalog.account
      } catch (cause) {
        error = error || (cause instanceof Error ? cause.message : String(cause))
      }
    }
    // 共享凭据是唯一 Key 来源：凭据被清除时不再信任 CLI 内残留的旧登录。
    if (loggedIn && sharedKey === '') {
      loggedIn = false
      error = error || '共享凭据未配置 AIPDD API Key；请重新填写并登录'
    }
    try {
      const logs = await this.runAipddCli(['logs', '--json'], { timeoutMs: 30_000 })
      events = aipddEvents(parseAipddCliJson(logs.stdout))
    } catch {
      // 日志读取失败不影响主状态。
    }
    const lastContactMs = Date.parse(lastContact)
    const contactFresh = Number.isNaN(lastContactMs) || Date.now() - lastContactMs < 180_000
    const active = processPhase !== '' && !/已停止|stopped|失败|failed/i.test(processPhase) && contactFresh
    if (active) this.scheduleCliWindowHide(resolved.executable, `${capability}:${processPhase}`)
    // 只有当前正在接单的模型才做种；每次状态同步都会检查（每 6h 续期或文件变化时重发）。
    const modelP2P = await this.modelP2P.sync({ running: active, capability, capabilities })
    const dataDir = this.cliDataDir(capabilities.find(item => item.localDataDir)?.localDataDir ?? '')
    const status: AipddCliStatus = {
      available: true,
      reason: '',
      version: resolved.version,
      platform: resolved.platform,
      loggedIn,
      account,
      deviceId: cliConfig.deviceId,
      capability,
      phase: processPhase,
      running: active,
      lastContact,
      processStatus: this.cliProcessStatus,
      error: loggedIn ? '' : error,
      lastError,
      capabilities,
      events,
      earnings: this.cliEarnings,
      dataDir,
      modelP2P,
    }
    // 登录与状态读取成功即清掉之前一次动作留下的旧错误，避免界面永久显示过期失败。
    if (loggedIn && status.error === '') this.cliError = ''
    this.cliStatusCache = { at: Date.now(), status }
    return status
  }

  /** 用已配置的 AIPDD API Key 登录 CLI；Key 只经标准输入传递。 */
  async aipddCliLogin(input?: { key?: string }): Promise<AipddCliStatus> {
    const provided = input?.key?.trim() ?? ''
    if (provided && /\s/u.test(provided)) throw new Error('AIPDD API Key 不能包含空白字符')
    const key = provided || await readAipddKey(this.ctx)
    if (!key) throw new Error('请填写 AIPDD API Key')
    const credentials = this.ctx.get('credentials')
    if (provided && (!credentials || typeof credentials.set !== 'function')) throw new Error('凭据服务不可用，无法保存 AIPDD API Key')
    // 先验证 CLI 登录，成功后再写入共享凭据，避免失败的新 Key 覆盖其它消费方正在使用的凭据。
    const ok = await this.loginWithKey(key)
    if (!ok) throw new Error(`AIPDD CLI 登录失败：${this.cliError || '未知错误'}`)
    if (provided && credentials && typeof credentials.set === 'function') {
      await credentials.set(credentialRef(AIPDD_KEY_REF), key)
    }
    this.cliLoginAttempt = null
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
    this.cliLoginKeyHash = createHash('sha256').update(key).digest('hex')
    return true
  }

  /**
   * 确保 CLI 已登录：Key 已配置且未登录时自动登录一次。
   * 单飞避免并发重复执行；同一 Key 失败后冷却一分钟，Key 变化会立即重试。
   */
  private async ensureCliLogin(): Promise<boolean> {
    const key = await readAipddKey(this.ctx)
    if (!key) return false
    const keyHash = createHash('sha256').update(key).digest('hex')
    // CLI 配置里记录的就是当前共享 Key，说明已登录：直接复用，避免在 worker 运行时重复 login。
    const current = this.readCliConfig()
    if (current.key === key) {
      this.cliLoginKeyHash = keyHash
      return true
    }
    // 当前进程已用同一 Key 登录成功，且 CLI 配置未被外部替换时，不再重复拉起 login。
    if (this.cliLoginKeyHash === keyHash && current.key === '') return true
    if (this.cliLoginPending !== null) return this.cliLoginPending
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

  /** 要求共享凭据存在且 CLI 已完成登录；失败时抛出可读原因，不静默继续。 */
  private async requireCliLogin(): Promise<void> {
    const key = await readAipddKey(this.ctx)
    if (!key) throw new Error('未配置 AIPDD API Key，请先登录')
    const ok = await this.ensureCliLogin()
    if (!ok) throw new Error(`AIPDD CLI 登录失败：${this.cliError || '请稍后重试'}`)
  }

  /** 对一项能力提交免费试单。 */
  async aipddCliTest(capability: string): Promise<AipddCliJson> {
    const name = capability.trim()
    if (!name) throw new Error('请指定要试单的能力')
    await this.requireCliLogin()
    const result = await this.runAipddCliJson(['test', name], { timeoutMs: 20 * 60_000 })
    this.cliStatusCache = null
    return result
  }

  /** 准备一项能力的本地环境：优先从 P2P 接单节点下载模型，未命中时回退 CLI `setup`。 */
  async aipddCliSetup(capability: string): Promise<AipddCliJson> {
    const name = capability.trim()
    if (!name) throw new Error('请指定要准备的能力')
    await this.requireCliLogin()
    const status = await this.aipddCliStatus(false)
    const cap = status.capabilities.find(item => item.capability === name)
    if (cap) {
      const fromP2P = await this.modelP2P.downloadCapability(cap, status.dataDir)
      if (fromP2P.ok) {
        this.cliStatusCache = null
        const refreshed = await this.aipddCliStatus(true)
        if (refreshed.capabilities.find(item => item.capability === name)?.localReady === true) {
          return { ok: true, source: 'p2p', capability: name, files: fromP2P.files }
        }
        this.ctx.logger.info(`本地模型 P2P 文件已下载（${name}），但本地环境仍未就绪；回退 CLI setup`)
      } else {
        this.ctx.logger.info(`本地模型 P2P 未命中（${name}）：${fromP2P.error}；回退 CLI setup`)
      }
    }
    const result = await this.runAipddCliJson(['setup', name], { timeoutMs: 40 * 60_000 })
    this.cliStatusCache = null
    return result
  }

  /**
   * 开始接单：调用 CLI `start <能力>`（它会派生后台 worker 并立即返回 JSON），
   * 解析 JSON 判断成功与否；运行状态以随后的 `status --json` 为准。
   */
  async aipddCliStart(capability: string): Promise<AipddCliStatus> {
    const name = capability.trim()
    if (!name) throw new Error('请指定要接单的能力')
    const resolved = this.aipddCli()
    if (!resolved.ok) throw new Error(resolved.reason)
    await this.requireCliLogin()
    mkdirSync(this.cliHome(), { recursive: true })
    this.cliError = ''
    const result = await this.runAipddCli(['start', name, '--json'], { timeoutMs: 120_000 })
    const json = parseAipddCliJson(result.stdout) ?? parseAipddCliJson(result.stderr)
    if (json === null || json.ok === false || result.code !== 0) {
      const message = json?.message || json?.code
        || (result.stderr || result.stdout).trim().slice(-400)
        || `退出码 ${result.code}`
      this.cliError = message
      this.cliStatusCache = null
      throw new Error(`开始接单失败：${message}`)
    }
    this.cliCapability = name
    const statusValue = json.status && typeof json.status === 'object' ? json.status as Record<string, unknown> : null
    if (typeof statusValue?.phase === 'string') this.cliProcessStatus = statusValue.phase
    // CLI 的 worker 在 Windows 上会带出控制台窗口：启动后立即并延迟隐藏本次进程树的后台窗口。
    this.scheduleCliWindowHide(resolved.executable, `${name}:${String(statusValue?.phase ?? '')}`, true)
    this.cliStatusCache = null
    return this.aipddCliStatus(true)
  }

  /** 隐藏 CLI 后台 worker 的 Windows 控制台窗口：启动后立即执行并延迟重试，避免窗口晚出现。 */
  private scheduleCliWindowHide(executable: string, key: string, force = false): void {
    if (!force && this.cliWindowHiddenKey === key) return
    this.cliWindowHiddenKey = key
    void this.hideCliWindows(executable).catch(() => undefined)
    for (const delay of [2_500, 6_000]) {
      const timer = setTimeout(() => { void this.hideCliWindows(executable).catch(() => undefined) }, delay)
      timer.unref?.()
    }
  }

  /** 停止接单：由 CLI 的 `stop` 命令负责，CLI 会等待当前任务结束。 */
  async aipddCliStop(): Promise<AipddCliStatus> {
    const resolved = this.aipddCli()
    if (resolved.ok) {
      const result = await this.runAipddCli(['stop', '--json'], { timeoutMs: 60_000 })
      const json = parseAipddCliJson(result.stdout)
      if (json?.ok === false) throw new Error(`停止接单失败：${json.message || json.code || '未知错误'}`)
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

  /** 本地模型 P2P 当前状态（做种文件等）。 */
  modelP2PStatus(): LocalModelP2PStatus {
    return this.modelP2P.getStatus()
  }

  /** 匿名分片做种路由处理器。 */
  serveModelPiece(req: IncomingMessage, res: ServerResponse): Promise<void> {
    return this.modelP2P.serve(req, res)
  }

  /** 插件释放：取消 ComfyUI 更新并停止全部受管运行时。 */
  async dispose(): Promise<void> {
    this.comfySources.cancel()
    await this.runtimes.dispose()
  }
}
