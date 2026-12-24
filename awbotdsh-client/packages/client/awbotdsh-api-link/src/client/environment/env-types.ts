/** `unsupported`：当前平台没有该软件（例如 Linux 上的剪映/CapCut）；`info`：可选项，仅作提示。 */
export type EnvStatus = 'ok' | 'warn' | 'missing' | 'unsupported' | 'info'

export type EnvGroup = 'runtime' | 'drama' | 'render' | 'aipddcut' | 'credentials' | 'network' | 'code'

export interface EnvCheckItem {
  id: string
  group: EnvGroup
  status: EnvStatus
  required: boolean
  version?: string
  path?: string
  detail: { zh: string; en: string }
  hint?: { zh: string; en: string }
  installable?: 'node' | 'ffmpeg' | 'uv' | 'python' | 'hyperframes' | 'yt-dlp' | 'ollama' | 'git' | 'android-jdk' | 'android-sdk' | 'android-emulator' | 'flutter' | 'wechat-devtools'
  upgradeable?: 'node' | 'ffmpeg' | 'uv' | 'python' | 'ollama'
  updateUrl?: string
  /** 第三方软件的官方下载/安装页；插件只提供链接，不代为下载或安装。 */
  downloadUrl?: string
  repair?: 'ipv6-enable'
}

/** 本机 Ollama 状态；`connected` 是本页接入模型选择后记录的模型名。 */
export interface OllamaState {
  installed: boolean
  version: string
  path: string
  running: boolean
  baseUrl: string
  models: string[]
  connected: string[]
}

export interface EnvCapabilityGap {
  check: string
  level: 'required' | 'optional'
  status: EnvStatus
  impact: { zh: string; en: string }
}

export interface EnvCapabilityRequirementView {
  check: string
  level: 'required' | 'optional'
  purpose: { zh: string; en: string }
}

export type EnvCapabilityState = 'ready' | 'degraded' | 'blocked'

/** 按创作功能聚合的就绪度：功能 → 环境要求 → 缺失影响。 */
export interface EnvCapabilityReport {
  id: string
  title: { zh: string; en: string }
  summary: { zh: string; en: string }
  state: EnvCapabilityState
  ready: number
  total: number
  percent: number
  gaps: EnvCapabilityGap[]
  requirements: EnvCapabilityRequirementView[]
}

export interface EnvReport {
  checkedAt: string
  overall: 'ok' | 'warn' | 'missing'
  items: EnvCheckItem[]
  summary: { ok: number; warn: number; missing: number; unsupported: number; info: number }
  /** 按创作功能聚合的就绪度；宿主版本较旧时可能缺省。 */
  capabilities?: EnvCapabilityReport[]
}

export type PortRole = 'hyperframes' | 'chrome-cdp' | 'other'

export interface PortUsage {
  port: number
  address: string
  pid: number | null
  process: string
  /** 端口用途；已知取值见 PortRole，实际来自本机探测数据，可能是其它字符串。 */
  role: string
}

export interface PortRuntimeState {
  kind: 'backend' | 'renderer'
  port: number
  url: string
  pid: number | null
  updatedAt: string
}

export interface PreferredPort {
  id: 'hyperframes' | 'chrome-cdp'
  port: number
  inUse: boolean
  process?: string
  role?: string
}

export interface PortReport {
  checkedAt: string
  ports: PortUsage[]
  preferred: PreferredPort[]
  runtime: PortRuntimeState[]
}
