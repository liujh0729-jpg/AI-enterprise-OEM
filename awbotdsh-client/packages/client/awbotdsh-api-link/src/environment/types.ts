import type { InstallResult } from './install.ts'
import type { PortReport } from './ports.ts'

/** `unsupported`：当前平台没有该软件（例如 Linux 上的剪映/CapCut）；`info`：可选项，仅作提示。 */
export type EnvStatus = 'ok' | 'warn' | 'missing' | 'unsupported' | 'info'

export type EnvGroup = 'runtime' | 'drama' | 'render' | 'aipddcut' | 'credentials' | 'network' | 'code'

export interface BilingualText {
  zh: string
  en: string
}

export interface EnvCheckItem {
  id: string
  group: EnvGroup
  status: EnvStatus
  required: boolean
  version?: string
  path?: string
  detail: BilingualText
  hint?: BilingualText
  /** Install action shown as a button in the settings page. */
  installable?: 'node' | 'ffmpeg' | 'uv' | 'python' | 'hyperframes' | 'yt-dlp' | 'ollama' | 'git' | 'android-jdk' | 'android-sdk' | 'android-emulator' | 'flutter' | 'wechat-devtools'
  /** Upgrade action for an already working item; the user chooses when to apply it. */
  upgradeable?: 'node' | 'ffmpeg' | 'uv' | 'python' | 'ollama'
  /** Release page for a client/plugin update; the user chooses whether to open it. */
  updateUrl?: string
  /** Official download/install page for a third-party app the user installs themselves; the plugin only links to it. */
  downloadUrl?: string
  /** Repair action shown as a button in the settings page. */
  repair?: 'ipv6-enable'
}

export interface Ipv6InterfaceReport {
  name: string
  address: string
  cidr: string
  scopeid?: number
  internal: boolean
  global: boolean
}

export interface Ipv6Step {
  id: string
  title: BilingualText
  detail: BilingualText
  command?: string
  requiresAdmin?: boolean
}

export interface Ipv6Check {
  checkedAt: string
  platform: NodeJS.Platform
  stackEnabled: boolean | null
  disabledComponents: string
  interfaces: Ipv6InterfaceReport[]
  globalAddresses: string[]
  preferredAddress: string | null
  defaultRoute: boolean | null
  dns: { ok: boolean | null; addresses: string[]; error: string }
  outbound: { ok: boolean | null; address: string; error: string }
  overall: EnvStatus
  summary: BilingualText
  steps: Ipv6Step[]
  canAutoEnable: boolean
}

export interface Ipv6EnableOutcome {
  ok: boolean
  platform: NodeJS.Platform
  elevated: boolean
  canceled: boolean
  applied: boolean
  message: BilingualText
  steps: Ipv6Step[]
}

export type Ipv6GateReason = 'ready' | 'stack-disabled' | 'no-global-address' | 'no-default-route' | 'unknown'

/** Readiness contract shared with plugins that need IPv6 before doing network business. */
export interface Ipv6Gate {
  ready: boolean
  reason: Ipv6GateReason
  message: BilingualText
  steps: Ipv6Step[]
  checkedAt: string
  preferredAddress: string | null
  globalAddresses: string[]
  canAutoEnable: boolean
}

/** 创作功能：要求矩阵按它把检测项聚合成“功能 → 环境要求 → 缺失影响”。 */
export type EnvCapabilityId =
  | 'drama-compose'
  | 'jianying-automation'
  | 'video-editor'
  | 'image-editor'
  | 'media-gen'
  | 'comfyui-workflow'
  | 'blockout-3d'
  | 'capture-360'
  | 'garment-design'
  | 'fashion-trend-ai'

export type EnvRequirementLevel = 'required' | 'optional'

/** 一条功能要求：指向一个检测项 id，并说明为什么需要它、缺失时哪个功能降级或不可用。 */
export interface EnvRequirement {
  check: string
  level: EnvRequirementLevel
  purpose: BilingualText
  impact: BilingualText
}

export interface EnvCapability {
  id: EnvCapabilityId
  title: BilingualText
  summary: BilingualText
  requirements: readonly EnvRequirement[]
}

/** `ready` 全部满足；`degraded` 有缺失但核心可用；`blocked` 缺少必需项，功能不可用。 */
export type EnvCapabilityState = 'ready' | 'degraded' | 'blocked'

export interface EnvCapabilityGap {
  check: string
  level: EnvRequirementLevel
  status: EnvStatus
  impact: BilingualText
}

export interface EnvCapabilityRequirementView {
  check: string
  level: EnvRequirementLevel
  purpose: BilingualText
}

export interface EnvCapabilityReport {
  id: EnvCapabilityId
  title: BilingualText
  summary: BilingualText
  state: EnvCapabilityState
  ready: number
  total: number
  percent: number
  gaps: EnvCapabilityGap[]
  /** 该功能依赖的全部检测项（含已满足的），供面板逐项展示状态、版本与路径。 */
  requirements: EnvCapabilityRequirementView[]
}

export interface EnvCapabilitySummary {
  total: number
  ready: number
  degraded: number
  blocked: number
  requirements: number
  gaps: number
}

export interface EnvReport {
  checkedAt: string
  overall: 'ok' | 'warn' | 'missing'
  items: EnvCheckItem[]
  summary: { ok: number; warn: number; missing: number; unsupported: number; info: number }
  /** 按创作功能聚合的就绪度；检测项列表仍在 `items`。 */
  capabilities: EnvCapabilityReport[]
}

export interface DramaRuntimeSettings {
  ffmpegPath: string
  chromeCdpUrl: string
  chromePath: string
  backendAutoStart: boolean
}

/** Read-only environment capability exposed to other Host plugins. */
export interface AWBotDSHEnvironmentService {
  scan(force?: boolean): Promise<EnvReport>
  ipv6(force?: boolean): Promise<Ipv6Check>
  ipv6Gate(force?: boolean): Promise<Ipv6Gate>
  ports(): Promise<PortReport>
  /** Install or upgrade one local toolchain item after the user consented. */
  install(id: string, signal?: AbortSignal): Promise<{ result: InstallResult; report: EnvReport }>
}
