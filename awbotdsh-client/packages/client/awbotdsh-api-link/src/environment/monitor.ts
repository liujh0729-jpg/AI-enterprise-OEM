import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { enableIpv6, gateOfIpv6, scanIpv6 } from './ipv6.js'
import { installTool, type InstallResult } from './install.js'
import { listPorts, type PortReport } from './ports.js'
import { dshHome } from './probe.js'
import { scanEnvironment } from './scanner.js'
import { pullOllamaModel, scanOllama, startOllamaServer, type OllamaState } from '../models/ollama.js'
import { mediaKitProviderRef } from '../models/mediakit.js'
import type { EnvReport, Ipv6Check, Ipv6EnableOutcome, Ipv6Gate } from './types.js'

const CACHE_MS = 20_000

export class EnvironmentMonitor {
  private cached: { at: number; report: EnvReport } | null = null
  private pending: Promise<EnvReport> | null = null
  private ipv6Cached: { at: number; check: Ipv6Check } | null = null
  private ipv6Pending: Promise<Ipv6Check> | null = null

  constructor(private readonly ctx: Context) {}

  async scan(force: boolean = false): Promise<EnvReport> {
    if (!force && this.cached && Date.now() - this.cached.at < CACHE_MS) return this.cached.report
    if (this.pending) return this.pending
    this.pending = scanEnvironment({
      dshHome: dshHome(),
      ipv6: () => this.ipv6(force),
      mediakitRef: () => mediaKitProviderRef(this.ctx),
      hasCredential: async (ref) => {
        try {
          return (await this.ctx.credentials.describe(credentialRef(ref))).configured
        } catch {
          return false
        }
      },
      comfyuiSourceDir: () => {
        const service = this.ctx.get('awbotdshLocalCompute') as { comfyuiDir?: () => string } | undefined
        return typeof service?.comfyuiDir === 'function' ? service.comfyuiDir() : undefined
      },
      comfyuiMode: () => {
        const service = this.ctx.get('awbotdshLocalCompute') as { comfyuiMode?: () => string } | undefined
        return typeof service?.comfyuiMode === 'function' ? service.comfyuiMode() : undefined
      },
      modelAvailable: () => this.modelAvailable(),
      mediaApiStatus: () => this.mediaApiStatus(),
    }).then((report) => {
      this.cached = { at: Date.now(), report }
      return report
    }).finally(() => {
      this.pending = null
    })
    return this.pending
  }

  /** 宿主模型通道是否有可用模型：只检查有无，不读取密钥。 */
  async modelAvailable(): Promise<boolean> {
    try {
      const defaultModel = this.ctx.get('agentDefaultModel') as
        { currentSelection?: () => { provider?: string; model?: string } | null } | undefined
      const selection = defaultModel?.currentSelection?.()
      if (selection && selection.provider && selection.model) return true
    } catch {
      // 宿主未提供默认模型服务时继续检查其它来源。
    }
    try {
      const platform = this.ctx.get('awbotdshPlatformModel') as { defaults?: () => Record<string, string> } | undefined
      const defaults = platform?.defaults?.() ?? {}
      if (defaults.text && defaults.text.trim()) return true
    } catch {
      // 平台模型默认值不可读时继续检查模型目录。
    }
    for (const provider of this.ctx.llm.listProviders()) {
      try {
        const models = await this.ctx.llm.listModels(provider.id)
        if (models.length > 0) return true
      } catch {
        // 单个供应商目录不可用时跳过。
      }
    }
    return false
  }

  /** AIPDD 媒体接口是否可用（小红书/抖音/微信公众号）；未安装接口能力插件时返回 null。 */
  async mediaApiStatus(): Promise<{ available?: boolean; reason?: string }> {
    type MediaStatusView = {
      enabled?: boolean
      resolved?: string | null
      channels?: Array<{ available?: boolean; reason?: string }>
    }
    const api = this.ctx.get('awbotdshMediaApi') as {
      status?: (refresh?: boolean) => Promise<MediaStatusView>
    } | undefined
    if (typeof api?.status !== 'function') return { available: false, reason: '接口能力插件（awbotdsh-api-link）未启用' }
    try {
      const view = await api.status(false)
      const available = view.enabled === true && view.resolved !== null && view.resolved !== undefined
      if (available) return { available: true }
      const reason = (view.channels ?? []).find(channel => channel.available !== true)?.reason || ''
      return {
        available: false,
        ...(reason ? { reason } : {}),
      }
    } catch (error) {
      return { available: false, reason: error instanceof Error ? error.message : String(error) }
    }
  }

  async ipv6(force: boolean = false): Promise<Ipv6Check> {
    if (!force && this.ipv6Cached && Date.now() - this.ipv6Cached.at < CACHE_MS) return this.ipv6Cached.check
    if (this.ipv6Pending) return this.ipv6Pending
    this.ipv6Pending = scanIpv6().then((check) => {
      this.ipv6Cached = { at: Date.now(), check }
      return check
    }).finally(() => {
      this.ipv6Pending = null
    })
    return this.ipv6Pending
  }

  async ipv6Gate(force: boolean = false): Promise<Ipv6Gate> {
    return gateOfIpv6(await this.ipv6(force))
  }

  private cachedIpv6(): Ipv6Check | null {
    return this.ipv6Cached?.check ?? null
  }

  async enableIpv6(): Promise<{ result: Ipv6EnableOutcome; report: EnvReport; ipv6: Ipv6Check }> {
    const result = await enableIpv6()
    this.cached = null
    this.ipv6Cached = null
    const report = await this.scan(true)
    const ipv6 = this.cachedIpv6() ?? await this.ipv6(false)
    return { result, report, ipv6 }
  }

  async install(id: string, signal: AbortSignal): Promise<{ result: InstallResult; report: EnvReport }> {
    const result = await installTool(id, signal)
    this.cached = null
    return { result, report: await this.scan(true) }
  }

  /** 本机 Ollama 状态（安装、运行、模型、已接入模型）。 */
  async ollama(): Promise<OllamaState> {
    return scanOllama()
  }

  /** 拉起 Ollama 服务并返回最新状态。 */
  async startOllama(): Promise<OllamaState> {
    return startOllamaServer()
  }

  /** 拉取本地模型；返回命令行最后一行为进度说明。 */
  async pullOllama(model: string): Promise<{ model: string; detail: string; state: OllamaState }> {
    const detail = await pullOllamaModel(model)
    this.cached = null
    return { model, detail, state: await scanOllama() }
  }

  ports(): Promise<PortReport> {
    return listPorts(dshHome())
  }
}
