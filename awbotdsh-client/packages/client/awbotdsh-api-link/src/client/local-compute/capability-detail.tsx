/**
 * 能力详情抽屉：AIPDD 桌面端 `CapabilityDetailPanel.vue` + 560px 右侧抽屉的 React 复刻。
 *
 * 只依赖 react；视觉全部用内联样式（DSH 主题变量 + AIPDD 兜底色），
 * 深浅色由宿主负责。文案放在本文件的 DETAIL_ZH / DETAIL_EN 字典里，不改 locales.ts。
 */
import type { CSSProperties, ReactElement, ReactNode } from 'react'
import { ProgressBar } from './progress-bar.js'

/** 模型依赖项：详情抽屉里「模型依赖」列表的一行。 */
export interface DetailModel {
  /** 稳定键，用于列表 key。 */
  key: string
  /** 模型名称；缺省回退到模型 id 由调用方拼接好。 */
  name: string
  /** 模型类型（如 checkpoint / vae）。 */
  type: string
  /** 模型格式（如 safetensors / pth）。 */
  format: string
  /** 模型状态码：satisfied | missing | present_unverified | downloading | failed | unknown。 */
  status: string
  /** 本地是否缺失：缺失时显示下载按钮。 */
  missing: boolean
  /** 下载是否进行中：进行中时按钮禁用并显示状态文案。 */
  downloading?: boolean
  /** 下载百分比 0-100；null 表示进度未知。 */
  progress?: number | null
  /** 下载阶段说明/文件名。 */
  progressText?: string
  /** 下载失败原因。 */
  error?: string
}

/** FunASR 分组成员：一个聚合能力下的单个转写脚本。 */
export interface DetailGroupMember {
  /** 脚本编码，用作列表 key。 */
  code: string
  /** 脚本名称。 */
  name: string
  /** 安装状态文案（已安装 / 未安装 …）。 */
  installStatus: string
  /** 安装状态的语气。 */
  installTone: 'success' | 'danger' | 'warning' | 'default'
  /** 接单状态文案。 */
  acceptanceStatus: string
  /** 接单状态的语气。 */
  acceptanceTone: 'success' | 'danger' | 'warning' | 'default'
  /** 价格 / 收益文本。 */
  earnings: string
  /** 安装或接单不通过的原因；空串不显示。 */
  reason?: string
}

/** 自定义节点明细：ComfyUI 已解析的 custom_nodes 包。 */
export interface DetailCustomNode {
  /** 包名或仓库地址。 */
  name: string
  /** 来源：bundled / git / manual …。 */
  source: string
  /** 安装状态码。 */
  status: string
  /** 该包提供的节点类型。 */
  classTypes: readonly string[]
}

/** Docker 运行时镜像：Docker 模式下「Docker 镜像」小节的一项。 */export interface DetailDockerImage {
  /** 镜像 id，用作列表 key。 */
  imageId: string
  /** 展示名；缺省回退到镜像 id。 */
  displayName?: string
  /** 镜像版本。 */
  version?: string
  /** 最低显存（GB）。 */
  minVramGb?: number | null
  /** 可用状态：available | update_required | repair_required。 */
  availability: string
}

/** 详情抽屉底部的操作按钮。 */
export interface DetailAction {
  /** 动作键，回调时原样带回。 */
  key: string
  /** 已翻译的按钮文案。 */
  label: string
  /** 语气：default | primary | success | warning | danger。 */
  theme?: 'default' | 'primary' | 'success' | 'warning' | 'danger'
  /** 是否禁用。 */
  disabled?: boolean
  /** 是否进行中：显示加载文案并禁用。 */
  loading?: boolean
}

/**
 * 详情抽屉的数据行：从 AIPDD `AbilityRow` 提炼出的最小字段集，
 * 只保留详情面板展示所需的只读事实；可选字段缺省即「未知」。
 */
export interface DetailRow {
  /** 行键，作为抽屉内容的稳定标识。 */
  key: string
  /** 适配器编码：comfyui | aipddcutapi | funasr | lightx2v | ollama。 */
  adapterCode: string
  /** 能力名称（标题与摘要卡主标题）。 */
  name: string
  /** 能力描述；摘要卡中等宽小字展示。 */
  description?: string | null
  /** 能力编码。 */
  code?: string | null
  /** 能力状态码（ready / accepting / blocked …）。 */
  status: string
  /** 状态文案；缺省时直接显示状态码。 */
  statusText?: string
  /** 机器校验状态文案（已通过 / 待校验 …）；缺省不显示徽标。 */
  verificationText?: string
  /** 是否待更新：显示警告徽标。 */
  outdated?: boolean

  /** 本地服务名。 */
  serviceLabel?: string | null
  /** 服务地址：优先运行时地址，其次服务地址。 */
  serviceAddress?: string | null
  /** Runtime 状态文案。 */
  runtimeStatus?: string | null
  /** 运行方式：portable 便携包 / docker；仅 ComfyUI 展示。 */
  runtimeKind?: string | null
  /** 能力包版本。 */
  packageVersion?: string | null
  /** 任务类型。 */
  taskKind?: string | null
  /** 输出类型：数组或单值，未知时显示「-」。 */
  outputModalities?: unknown
  /** 接单适配器状态。 */
  runtimeAdapterStatus?: string | null
  /** 空闲槽位。 */
  freeSlots?: number | null
  /** 是否上报了接单运行态：决定「接单运行态」相关字段与健康徽标是否展示。 */
  hasRuntimeView?: boolean
  /** 服务健康；null 表示未知。 */
  serviceHealthy?: boolean | null
  /** 能力健康；null 表示未知。 */
  capabilitiesHealthy?: boolean | null

  /** 最大重试次数。 */
  maxRetries?: number | null
  /** 租约秒数。 */
  leaseSeconds?: number | null
  /** 执行超时秒数。 */
  executionTimeoutSecs?: number | null

  /** Workflow 目录。 */
  workflowDir?: string | null
  /** Workflow 文件。 */
  workflowFile?: string | null
  /** 最近校验时间（已格式化）。 */
  lastVerifiedAt?: string | null
  /** 测试状态码：not_tested | pending | passed | failed。 */
  testStatus?: string | null
  /** 最近测试时间（已格式化）。 */
  lastTestedAt?: string | null
  /** Custom Node 状态。 */
  customNodeStatus?: string | null
  /** 节点状态。 */
  nodeStatus?: string | null

  /** 模型大小（已格式化）。 */
  modelSize?: string | null
  /** 定价（已格式化）。 */
  price?: string | null

  /** 阻断原因（已翻译的短句）。 */
  blockers?: readonly string[]
  /** 模型依赖列表。 */
  models?: readonly DetailModel[]
  /** FunASR 分组成员：一个能力聚合多种转写脚本时逐个展示。 */
  groupMembers?: readonly DetailGroupMember[]
  /** 最低设备要求状态码：none | satisfied | blocked | unknown | failed；缺省为 none。 */
  installRequirementStatus?: string | null
  /** 最低设备要求摘要。 */
  installRequirementSummary?: string | null
  /** 最低设备要求不满足的原因。 */
  installRequirementReasons?: readonly string[]
  /** 检测到的本机参数。 */
  installRequirementDetected?: readonly string[]
  /** ComfyUI 节点类型（classTypes）。 */
  classTypes?: readonly string[]
  /** 缺失的节点类型：展示为红色徽标。 */
  missingClassTypes?: readonly string[]
  /** 自定义节点明细：包名 / 状态 / 节点类型。 */
  customNodes?: readonly DetailCustomNode[]
  /** Docker 镜像列表；仅 Docker 模式有意义。 */
  dockerImages?: readonly DetailDockerImage[]
  /** 参数占位符键列表。 */
  paramKeys?: readonly string[]
  /** 底部操作按钮。 */
  actions?: readonly DetailAction[]
}

/** 抽屉属性。 */
export interface CapabilityDetailDrawerProps {
  /** 是否打开；false 时不渲染。 */
  open: boolean
  /** 关闭回调：点遮罩、关闭按钮时调用。 */
  onClose: () => void
  /** 当前行的数据；null 时显示空抽屉（只有标题）。 */
  row: DetailRow | null
  /** 宿主的翻译函数；不认识的键回退到本文件的中文字典。 */
  t: (key: string) => string
  /** 点击模型「下载」时回调模型键；不传则不显示下载按钮。 */
  onDownloadModel?: (modelKey: string) => void
  /** 点击操作按钮时回调动作键。 */
  onAction?: (actionKey: string) => void
}

/** 中文文案：键与 AIPDD 的 `capability.detail.*` 对齐，正文照抄。 */
export const DETAIL_ZH: Record<string, string> = {
  title: '能力详情',
  close: '关闭',
  code: '能力编码',
  adapter: '类型',
  service: '本地服务',
  serviceAddress: '服务地址',
  runtimeStatus: 'Runtime 状态',
  runtimeKind: '运行方式',
  runtimeKindPortable: '便携包 runtime',
  runtimeKindDocker: 'Docker Runtime',
  packageVersion: '版本',
  taskKind: '任务类型',
  outputModalities: '输出类型',
  runtimeAdapterStatus: '接单适配器状态',
  freeSlots: '空闲槽位',
  runtimeView: '接单运行态',
  serviceHealth: '服务健康',
  capabilityHealth: '能力健康',
  ok: '正常',
  bad: '异常',
  unknown: '未知',
  runPolicy: '运行策略',
  maxRetries: '最大重试次数',
  leaseSeconds: '租约秒数',
  executionTimeoutSecs: '执行超时秒数',
  workflow: 'Workflow',
  workflowDir: 'Workflow 目录',
  workflowFile: 'Workflow 文件',
  lastVerifiedAt: '最近校验',
  testStatus: '测试状态',
  lastTestedAt: '最近测试',
  customNodes: 'Custom Nodes',
  customNodeStatus: 'Custom Node 状态',
  nodeStatus: '节点状态',
  modelName: '模型名称',
  modelSize: '模型大小',
  price: '定价',
  description: '说明',
  blockers: '阻断原因',
  noBlockers: '无阻断，可开启接单',
  runtimeImages: 'Docker 镜像',
  runtimeImageVersion: '版本',
  runtimeImageVram: '最低显存',
  runtimeImageUnavailable: '当前能力没有匹配的 Docker 镜像',
  nodes: 'ComfyUI 节点',
  models: '模型依赖',
  modelsNone: '无模型依赖',
  funasrGroup: '转写类型',
  funasrGroupPrice: '定价',
  minimumRequirements: '最低设备要求',
  requirementNone: '未设置',
  requirementSatisfied: '满足',
  requirementBlocked: '不满足',
  requirementUnknown: '待检测',
  requirementFailed: '检测失败',
  params: '参数占位符',
  downloadModel: '下载模型',
  downloadProgress: '下载进度',
  modelDownloadFailed: '下载失败',
  adapterComfyui: 'ComfyUI',
  adapterAipddCut: 'AIPDDCutAPI',
  adapterFunasr: 'FunASR',
  adapterLightx2v: 'LightX2V',
  adapterLlm: 'LLM 推理',
  'testStatusMap.not_tested': '未测试',
  'testStatusMap.pending': '测试中',
  'testStatusMap.passed': '已通过',
  'testStatusMap.failed': '未通过',
  'modelStatus.unknown': '未声明',
  'modelStatus.satisfied': '已满足',
  'modelStatus.missing': '缺少模型',
  'modelStatus.present_unverified': '本地已存在，待校验',
  'modelStatus.downloading': '下载中',
  'modelStatus.failed': '校验失败',
  'imageStatus.available': '已安装，可用',
  'imageStatus.update_required': '需要更新',
  'imageStatus.repair_required': '需要修复',
}

/** 英文文案：与 DETAIL_ZH 一一对应。 */
export const DETAIL_EN: Record<string, string> = {
  title: 'Capability Details',
  close: 'Close',
  code: 'Capability Code',
  adapter: 'Type',
  service: 'Local Service',
  serviceAddress: 'Service Address',
  runtimeStatus: 'Runtime Status',
  runtimeKind: 'Runtime Mode',
  runtimeKindPortable: 'Portable runtime',
  runtimeKindDocker: 'Docker runtime',
  packageVersion: 'Version',
  taskKind: 'Task Type',
  outputModalities: 'Output Types',
  runtimeAdapterStatus: 'Acceptance Adapter Status',
  freeSlots: 'Free Slots',
  runtimeView: 'Acceptance Runtime State',
  serviceHealth: 'Service Health',
  capabilityHealth: 'Capability Health',
  ok: 'OK',
  bad: 'Error',
  unknown: 'Unknown',
  runPolicy: 'Run Policy',
  maxRetries: 'Max Retries',
  leaseSeconds: 'Lease Seconds',
  executionTimeoutSecs: 'Execution Timeout (s)',
  workflow: 'Workflow',
  workflowDir: 'Workflow Directory',
  workflowFile: 'Workflow File',
  lastVerifiedAt: 'Last Verified',
  testStatus: 'Test Status',
  lastTestedAt: 'Last Tested',
  customNodes: 'Custom Nodes',
  customNodeStatus: 'Custom Node Status',
  nodeStatus: 'Node Status',
  modelName: 'Model Name',
  modelSize: 'Model Size',
  price: 'Pricing',
  description: 'Description',
  blockers: 'Blockers',
  noBlockers: 'No blockers, ready to accept orders',
  runtimeImages: 'Docker Images',
  runtimeImageVersion: 'Version',
  runtimeImageVram: 'Min VRAM',
  runtimeImageUnavailable: 'No matching Docker image for this capability',
  nodes: 'ComfyUI Nodes',
  models: 'Model Dependencies',
  modelsNone: 'No model dependencies',
  funasrGroup: 'Transcription types',
  funasrGroupPrice: 'Pricing',
  minimumRequirements: 'Minimum device requirements',
  requirementNone: 'Not set',
  requirementSatisfied: 'Satisfied',
  requirementBlocked: 'Unsatisfied',
  requirementUnknown: 'Pending check',
  requirementFailed: 'Check failed',
  params: 'Parameter Placeholders',
  downloadModel: 'Download Model',
  downloadProgress: 'Download progress',
  modelDownloadFailed: 'Download failed',
  adapterComfyui: 'ComfyUI',
  adapterAipddCut: 'AIPDDCutAPI',
  adapterFunasr: 'FunASR',
  adapterLightx2v: 'LightX2V',
  adapterLlm: 'LLM Inference',
  'testStatusMap.not_tested': 'Not tested',
  'testStatusMap.pending': 'Testing',
  'testStatusMap.passed': 'Passed',
  'testStatusMap.failed': 'Failed',
  'modelStatus.unknown': 'Not declared',
  'modelStatus.satisfied': 'Satisfied',
  'modelStatus.missing': 'Missing model',
  'modelStatus.present_unverified': 'Present locally, unverified',
  'modelStatus.downloading': 'Downloading',
  'modelStatus.failed': 'Verification failed',
  'imageStatus.available': 'Installed and available',
  'imageStatus.update_required': 'Update required',
  'imageStatus.repair_required': 'Repair required',
}

/** 徽标语气：对应 AIPDD 的 t-tag theme。 */
type Tone = 'success' | 'danger' | 'warning' | 'default' | 'primary'

const TONE_STYLE: Record<Tone, CSSProperties> = {
  success: { color: 'var(--dsw-alias-state-success-primary,#15803d)', background: 'var(--dsw-alias-state-success-bg,#ecfdf5)', border: '1px solid var(--dsw-alias-state-success-border,#bbf7d0)' },
  danger: { color: 'var(--dsw-alias-state-error-primary,#b42318)', background: 'var(--dsw-alias-state-error-bg,#fff6f5)', border: '1px solid var(--dsw-alias-state-error-border,#fecdca)' },
  warning: { color: 'var(--dsw-alias-state-warn-primary,#92400e)', background: 'var(--dsw-alias-state-warn-bg,#fffbeb)', border: '1px solid var(--dsw-alias-state-warn-border,#fde68a)' },
  primary: { color: 'var(--dsw-alias-button-primary-fill,#1d4ed8)', background: 'var(--dsw-alias-bg-layer-3,#eff6ff)', border: '1px solid var(--dsw-alias-border-l2,#bfdbfe)' },
  default: { color: 'var(--dsw-alias-label-secondary,#475467)', background: 'var(--dsw-alias-bg-layer-3,#f2f4f7)', border: '1px solid var(--dsw-alias-border-l1,#eef1f5)' },
}

const tagBase: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%', padding: '1px 8px',
  borderRadius: 4, fontSize: 12, lineHeight: '20px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
}

const overlayStyle: CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,.35)',
}

const drawerStyle: CSSProperties = {
  position: 'fixed', top: 0, right: 0, bottom: 0, zIndex: 1001, display: 'flex', flexDirection: 'column',
  width: 560, maxWidth: '100vw', background: 'var(--dsw-alias-bg-layer-2,#fff)',
  borderLeft: '1px solid var(--dsw-alias-border-l1,#eef1f5)', boxShadow: '-12px 0 30px rgba(20,30,50,.12)',
  color: 'var(--dsw-alias-label-primary,#18202f)', fontSize: 13,
}

const headerStyle: CSSProperties = {
  position: 'sticky', top: 0, zIndex: 2, display: 'flex', alignItems: 'center', gap: 8,
  padding: '14px 16px', borderBottom: '1px solid var(--dsw-alias-border-l1,#eef1f5)',
  background: 'var(--dsw-alias-bg-layer-2,#fff)',
}

const bodyStyle: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 16, padding: 16, overflowY: 'auto', minHeight: 0,
}

const summaryStyle: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 8, padding: 14,
  background: 'var(--dsw-alias-bg-layer-3,#f8fafc)', border: '1px solid var(--dsw-alias-border-l1,#e6ebf2)', borderRadius: 8,
}

const kickerStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8 }

const summaryTitle: CSSProperties = {
  margin: 0, overflow: 'hidden', fontSize: 20, lineHeight: '26px', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
}

const summaryDescription: CSSProperties = {
  margin: 0, overflow: 'hidden', color: 'var(--dsw-alias-label-tertiary,#667085)',
  fontFamily: '"Cascadia Mono", Consolas, monospace', fontSize: 12, textOverflow: 'ellipsis', whiteSpace: 'nowrap',
}

const blockerStyle: CSSProperties = {
  minWidth: 0, padding: '8px 10px', overflow: 'hidden', color: 'var(--dsw-alias-state-warn-primary,#92400e)',
  background: 'var(--dsw-alias-state-warn-bg,#fffbeb)', border: '1px solid var(--dsw-alias-state-warn-border,#fde68a)',
  borderRadius: 8, fontSize: 12, lineHeight: '18px', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
}

const sectionStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }

const sectionTitle: CSSProperties = { margin: 0, fontSize: 15 }

const listStyle: CSSProperties = { display: 'grid', gap: 10, margin: 0 }

const listItemStyle: CSSProperties = {
  minWidth: 0, padding: '10px 12px', background: 'var(--dsw-alias-bg-layer-3,#f8fafc)',
  border: '1px solid var(--dsw-alias-border-l1,#eef1f5)', borderRadius: 8,
}

const dtStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary,#667085)', fontSize: 12 }

const ddStyle: CSSProperties = {
  margin: '5px 0 0', overflow: 'hidden', fontSize: 13, overflowWrap: 'anywhere',
}

const chipsStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8 }

const chipStyle: CSSProperties = {
  padding: '5px 8px', color: 'var(--dsw-alias-label-secondary,#475467)', background: 'var(--dsw-alias-bg-layer-3,#f2f4f7)',
  borderRadius: 6, fontFamily: '"Cascadia Mono", Consolas, monospace', fontSize: 12,
}

const modelItemStyle: CSSProperties = {
  display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto auto', alignItems: 'center', gap: 8,
  padding: '9px 10px', background: 'var(--dsw-alias-bg-layer-3,#f8fafc)',
  border: '1px solid var(--dsw-alias-border-l1,#eef1f5)', borderRadius: 8,
}

const ellipsis: CSSProperties = { display: 'block', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }

const actionsStyle: CSSProperties = {
  display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6, borderTop: '1px solid var(--dsw-alias-border-l1,#eef1f5)',
}

const buttonStyle: CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-2,#fff)',
  color: 'inherit', borderRadius: 8, padding: '6px 12px', font: 'inherit', fontSize: 13, cursor: 'pointer',
}

const smallButtonStyle: CSSProperties = { ...buttonStyle, padding: '2px 8px', fontSize: 12 }

const iconButtonStyle: CSSProperties = {
  ...buttonStyle, marginLeft: 'auto', padding: '2px 8px', border: 0, background: 'transparent',
}

/** 按语言取本地文案：宿主 t 有结果就用它，否则回退到中文再回退到键名。 */
function text(t: (key: string) => string, key: string): string {
  const host = t(key)
  if (host && host !== key) return host
  return DETAIL_ZH[key] ?? key
}

/** 带语气的徽标。 */
function Tag({ tone = 'default', children }: { tone?: Tone; children: ReactNode }): ReactElement {
  return <span style={{ ...tagBase, ...TONE_STYLE[tone] }}>{children}</span>
}

/** 一个「标签 + 值」的详情格；缺失值统一显示占位。 */
function Field({ label, value, mono = false }: { label: string; value: string; mono?: boolean }): ReactElement {
  return (
    <div style={listItemStyle}>
      <dt style={dtStyle}>{label}</dt>
      <dd style={{ ...ddStyle, ...(mono ? { fontFamily: 'Consolas, monospace' } : {}) }}>{value || '-'}</dd>
    </div>
  )
}

/** 小节：标题 + 内容，对应 AIPDD 的 `.detail-section`。 */
function Section({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section style={sectionStyle}>
      <h3 style={sectionTitle}>{title}</h3>
      {children}
    </section>
  )
}

/** 任意值转展示文本：数组用逗号连接，空值显示「-」。 */
function formatUnknown(value: unknown): string {
  if (Array.isArray(value)) return value.length ? value.map(String).join(', ') : '-'
  if (value == null || value === '') return '-'
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    // 循环引用等无法序列化的值：详情里不值得中断整个抽屉，按未知展示。
    return '-'
  }
}

/** 适配器编码对应的文案键。 */
function adapterKey(adapterCode: string): string {
  switch (adapterCode) {
    case 'comfyui': return 'adapterComfyui'
    case 'aipddcutapi': return 'adapterAipddCut'
    case 'funasr': return 'adapterFunasr'
    case 'lightx2v': return 'adapterLightx2v'
    case 'ollama': return 'adapterLlm'
    default: return 'unknown'
  }
}

/** 能力状态码的语气：可接单/接单中用成功色，失败/不可接单用危险色，其余中性。 */
function statusTone(status: string): Tone {
  if (status === 'ready' || status === 'accepting') return 'success'
  if (status === 'failed' || status === 'blocked' || status === 'error') return 'danger'
  if (status === 'needs_install' || status === 'outdated' || status === 'preparing' || status === 'preview') return 'warning'
  return 'default'
}

/** 模型状态码的语气。 */
function modelTone(status: string): Tone {
  if (status === 'satisfied') return 'success'
  if (status === 'missing' || status === 'failed') return 'danger'
  if (status === 'downloading') return 'primary'
  if (status === 'present_unverified') return 'warning'
  return 'default'
}

/** Docker 镜像可用状态对应的语气。 */
function imageTone(availability: string): Tone {
  if (availability === 'available') return 'success'
  if (availability === 'update_required') return 'warning'
  return 'danger'
}

/** 健康值 → 文案键；null 表示未知。 */
function healthKey(value: boolean | null | undefined): string {
  if (value == null) return 'unknown'
  return value ? 'ok' : 'bad'
}

/** 健康值 → 语气。 */
function healthTone(value: boolean | null | undefined): Tone {
  if (value == null) return 'default'
  return value ? 'success' : 'danger'
}

/** 操作按钮语气 → 样式覆盖。 */
function actionStyle(theme: DetailAction['theme']): CSSProperties {
  if (theme === 'primary') return { borderColor: 'var(--dsw-alias-button-primary-fill,#1d4ed8)', color: 'var(--dsw-alias-button-primary-fill,#1d4ed8)' }
  if (theme === 'success') return { borderColor: 'var(--dsw-alias-state-success-primary,#15803d)', color: 'var(--dsw-alias-state-success-primary,#15803d)' }
  if (theme === 'warning') return { borderColor: 'var(--dsw-alias-state-warn-primary,#b45309)', color: 'var(--dsw-alias-state-warn-primary,#b45309)' }
  if (theme === 'danger') return { borderColor: 'var(--dsw-alias-state-error-primary,#b42318)', color: 'var(--dsw-alias-state-error-primary,#b42318)' }
  return {}
}

/** 是否 ComfyUI 能力。 */
function isComfyui(row: DetailRow): boolean {
  return row.adapterCode === 'comfyui'
}

/** 是否 AIPDDCutAPI 能力：剪辑类不展示最低设备要求。 */
function isAipddCut(row: DetailRow): boolean {
  return row.adapterCode === 'aipddcutapi'
}

/** 最低设备要求状态 → 语气。 */
function requirementTone(status: string): Tone {
  if (status === 'satisfied') return 'success'
  if (status === 'blocked' || status === 'failed') return 'danger'
  if (status === 'unknown') return 'warning'
  return 'default'
}

/** 是否 Docker 模式的 ComfyUI：只有这种模式展示镜像列表，其余展示 Workflow / 节点。 */
function isDockerComfyui(row: DetailRow): boolean {
  return isComfyui(row) && row.runtimeKind === 'docker'
}

/** 是否展示模型依赖：ComfyUI 与 FunASR / LightX2V 这类运行时模型能力。 */
function showsModels(row: DetailRow): boolean {
  return isComfyui(row) || row.adapterCode === 'funasr' || row.adapterCode === 'lightx2v'
}

/**
 * 能力详情抽屉：560px 右侧滑出 + 半透明遮罩，sticky 头部、无 footer，标题为能力名。
 *
 * @param props - 开关状态、关闭回调、当前行数据、翻译函数与可选的动作回调。
 * @returns 打开时的抽屉元素；关闭时返回空片段。
 */
export function CapabilityDetailDrawer(props: CapabilityDetailDrawerProps): ReactElement {
  const { open, onClose, row, t, onDownloadModel, onAction } = props
  if (!open || row === null) return <></>

  const title = row.name || text(t, 'title')
  const primaryBlocker = row.blockers?.[0] ?? ''
  const runPolicy = [
    { key: 'maxRetries', label: text(t, 'maxRetries'), value: row.maxRetries },
    { key: 'leaseSeconds', label: text(t, 'leaseSeconds'), value: row.leaseSeconds },
    { key: 'executionTimeoutSecs', label: text(t, 'executionTimeoutSecs'), value: row.executionTimeoutSecs },
  ].filter((item): item is { key: string; label: string; value: number } =>
    typeof item.value === 'number' && Number.isFinite(item.value))

  const dockerImages = row.dockerImages ?? []
  const models = row.models ?? []
  const groupMembers = row.groupMembers ?? []
  const paramKeys = row.paramKeys ?? []
  const actions = row.actions ?? []
  const blockers = row.blockers ?? []
  const testStatusKey = `testStatusMap.${row.testStatus || 'not_tested'}`

  return (
    <>
      <div style={overlayStyle} onClick={onClose} aria-hidden="true" />
      <aside role="dialog" aria-modal="true" aria-label={title} style={drawerStyle}>
        <header style={headerStyle}>
          <strong style={{ fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={title}>{title}</strong>
          <button type="button" style={iconButtonStyle} onClick={onClose} aria-label={text(t, 'close')}>✕</button>
        </header>
        <div style={bodyStyle}>
          <section style={summaryStyle}>
            <div style={kickerStyle}>
              <Tag tone="primary">{text(t, adapterKey(row.adapterCode))}</Tag>
              <Tag tone={statusTone(row.status)}>{row.statusText || row.status}</Tag>
            </div>
            <h2 style={summaryTitle} title={title}>{title}</h2>
            <p style={summaryDescription} title={row.description ?? row.code ?? ''}>{row.description || row.code || '-'}</p>
            <div style={kickerStyle}>
              {row.verificationText ? <Tag tone={row.verificationText === text(t, 'ok') ? 'success' : 'warning'}>{row.verificationText}</Tag> : null}
              {row.outdated ? <Tag tone="warning">{text(t, 'outdated')}</Tag> : null}
            </div>
            {primaryBlocker ? <div style={blockerStyle} title={primaryBlocker}>{primaryBlocker}</div> : null}
          </section>

          <Section title={text(t, 'blockers')}>
            {blockers.length ? (
              <div style={chipsStyle}>
                {blockers.map((blocker) => <Tag key={blocker} tone="warning">{blocker}</Tag>)}
              </div>
            ) : <Tag tone="success">{text(t, 'noBlockers')}</Tag>}
          </Section>

          {groupMembers.length ? (
            <Section title={text(t, 'funasrGroup')}>
              <div style={listStyle}>
                {groupMembers.map((member) => (
                  <article key={member.code} style={{ ...listItemStyle, display: 'grid', gap: 6 }}>
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ ...ellipsis, fontSize: 13 }}>{member.name}</strong>
                      <span style={{ ...ellipsis, marginTop: 3, color: 'var(--dsw-alias-label-tertiary,#667085)', fontSize: 12, fontFamily: 'Consolas, monospace' }}>{member.code}</span>
                    </div>
                    <div style={chipsStyle}>
                      <Tag tone={member.installTone}>{member.installStatus}</Tag>
                      <Tag tone={member.acceptanceTone}>{member.acceptanceStatus}</Tag>
                    </div>
                    <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#667085)' }}>{text(t, 'funasrGroupPrice')}：{member.earnings}</span>
                    {member.reason ? <p style={{ margin: 0, fontSize: 12, color: 'var(--dsw-alias-state-warn-primary,#b45309)' }}>{member.reason}</p> : null}
                  </article>
                ))}
              </div>
            </Section>
          ) : null}

          <Section title={text(t, 'runtimeView')}>
            <dl style={listStyle}>
              <Field label={text(t, 'service')} value={row.serviceLabel ?? '-'} />
              <Field label={text(t, 'serviceAddress')} value={row.serviceAddress ?? '-'} mono />
              <Field label={text(t, 'runtimeStatus')} value={row.runtimeStatus ?? '-'} />
              {isComfyui(row) ? (
                <Field
                  label={text(t, 'runtimeKind')}
                  value={row.runtimeKind === 'docker' ? text(t, 'runtimeKindDocker') : row.runtimeKind ? text(t, 'runtimeKindPortable') : '-'}
                />
              ) : null}
              <Field label={text(t, 'packageVersion')} value={row.packageVersion ?? '-'} />
              {row.hasRuntimeView ? (
                <>
                  <Field label={text(t, 'runtimeAdapterStatus')} value={row.runtimeAdapterStatus ?? '-'} />
                  <Field label={text(t, 'freeSlots')} value={row.freeSlots == null ? '-' : String(row.freeSlots)} />
                </>
              ) : null}
            </dl>
            {row.hasRuntimeView ? (
              <div style={kickerStyle}>
                <Tag tone={healthTone(row.serviceHealthy)}>{text(t, 'serviceHealth')}：{text(t, healthKey(row.serviceHealthy))}</Tag>
                <Tag tone={healthTone(row.capabilitiesHealthy)}>{text(t, 'capabilityHealth')}：{text(t, healthKey(row.capabilitiesHealthy))}</Tag>
              </div>
            ) : null}
          </Section>

          {isDockerComfyui(row) ? (
            <Section title={text(t, 'runtimeImages')}>
              {dockerImages.length ? (
                <div style={listStyle}>
                  {dockerImages.map((image) => (
                    <article key={image.imageId} style={{ ...listItemStyle, display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(150px,auto) auto', alignItems: 'center', gap: 12 }}>
                      <div>
                        <strong style={{ ...ellipsis, fontSize: 13 }}>{image.displayName || image.imageId}</strong>
                        <span style={{ ...ellipsis, marginTop: 3, color: 'var(--dsw-alias-label-tertiary,#667085)', fontSize: 12 }}>{image.imageId}</span>
                      </div>
                      <div>
                        <span style={{ ...ellipsis, color: 'var(--dsw-alias-label-tertiary,#667085)', fontSize: 12 }}>{text(t, 'runtimeImageVersion')}: {image.version || '-'}</span>
                        <span style={{ ...ellipsis, marginTop: 3, color: 'var(--dsw-alias-label-tertiary,#667085)', fontSize: 12 }}>
                          {text(t, 'runtimeImageVram')}: {image.minVramGb == null ? '-' : `${image.minVramGb} GB`}
                        </span>
                      </div>
                      <Tag tone={imageTone(image.availability)}>{text(t, `imageStatus.${image.availability}`)}</Tag>
                    </article>
                  ))}
                </div>
              ) : <Tag>{text(t, 'runtimeImageUnavailable')}</Tag>}
            </Section>
          ) : null}

          {row.installRequirementStatus && row.installRequirementStatus !== 'none' && !isAipddCut(row) ? (
            <Section title={text(t, 'minimumRequirements')}>
              <div style={kickerStyle}>
                <Tag tone={requirementTone(row.installRequirementStatus)}>
                  {text(t, `requirement${row.installRequirementStatus.charAt(0).toUpperCase()}${row.installRequirementStatus.slice(1)}`)}
                </Tag>
                <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#667085)' }}>{row.installRequirementSummary || text(t, 'requirementNone')}</span>
              </div>
              {row.installRequirementReasons?.length ? (
                <div style={chipsStyle}>{row.installRequirementReasons.map((reason) => <Tag key={reason} tone="danger">{reason}</Tag>)}</div>
              ) : null}
              {row.installRequirementDetected?.length ? (
                <div style={{ ...chipsStyle, fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#667085)' }}>
                  {row.installRequirementDetected.map((item) => <span key={item}>{item}</span>)}
                </div>
              ) : null}
            </Section>
          ) : null}

          {runPolicy.length ? (
            <Section title={text(t, 'runPolicy')}>
              <dl style={listStyle}>
                {runPolicy.map((item) => <Field key={item.key} label={item.label} value={String(item.value)} />)}
              </dl>
            </Section>
          ) : null}

          {isComfyui(row) && !isDockerComfyui(row) ? (
            <Section title={text(t, 'workflow')}>
              <dl style={listStyle}>
                <Field label={text(t, 'workflowDir')} value={row.workflowDir ?? '-'} mono />
                <Field label={text(t, 'workflowFile')} value={row.workflowFile ?? '-'} mono />
                <Field label={text(t, 'lastVerifiedAt')} value={row.lastVerifiedAt ?? '-'} />
                <Field label={text(t, 'testStatus')} value={text(t, testStatusKey)} />
                <Field label={text(t, 'lastTestedAt')} value={row.lastTestedAt ?? '-'} />
              </dl>
            </Section>
          ) : null}

          {isComfyui(row) && !isDockerComfyui(row) ? (
            <Section title={text(t, 'nodes')}>
              <div style={chipsStyle}>
                {(row.classTypes ?? []).length
                  ? (row.classTypes ?? []).map((classType) => (
                    <Tag key={classType} tone={(row.missingClassTypes ?? []).includes(classType) ? 'danger' : 'success'}>{classType}</Tag>
                  ))
                  : <span style={dtStyle}>-</span>}
              </div>
            </Section>
          ) : null}

          {isComfyui(row) && !isDockerComfyui(row) ? (
            <Section title={text(t, 'customNodes')}>
              <div style={kickerStyle}>
                <Tag>{text(t, 'customNodeStatus')}：{row.customNodeStatus || '-'}</Tag>
                <Tag>{text(t, 'nodeStatus')}：{row.nodeStatus || '-'}</Tag>
              </div>
              {(row.customNodes ?? []).length ? (
                <div style={listStyle}>
                  {(row.customNodes ?? []).map((node) => (
                    <article key={`${node.source}-${node.name}`} style={{ ...listItemStyle, display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', alignItems: 'center', gap: 12 }}>
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ ...ellipsis, fontSize: 13 }}>{node.name}</strong>
                        <span style={{ ...ellipsis, marginTop: 3, display: 'block', color: 'var(--dsw-alias-label-tertiary,#667085)', fontSize: 12 }}>{node.status} / {node.classTypes.join(', ') || '-'}</span>
                      </div>
                      <Tag tone={node.status === 'failed' ? 'danger' : 'success'}>{node.source}</Tag>
                    </article>
                  ))}
                </div>
              ) : null}
            </Section>
          ) : null}

          {showsModels(row) ? (
            <Section title={text(t, 'models')}>
              {models.length ? (
                <div style={listStyle}>
                  {models.map((model) => (
                    <article key={model.key} style={modelItemStyle}>
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ ...ellipsis, fontSize: 13 }}>{model.name}</strong>
                        <span style={{ ...ellipsis, marginTop: 3, color: 'var(--dsw-alias-label-tertiary,#667085)', fontSize: 12 }}>{model.type} / {model.format}</span>
                      </div>
                      <Tag tone={modelTone(model.status)}>{text(t, `modelStatus.${model.status}`)}</Tag>
                      {model.missing && onDownloadModel ? (
                        <button
                          type="button" style={smallButtonStyle} disabled={model.downloading === true}
                          onClick={() => { onDownloadModel(model.key) }}
                        >{model.downloading
                          ? `${text(t, 'modelStatus.downloading')}${typeof model.progress === 'number' ? ` ${String(Math.round(model.progress))}%` : '…'}`
                          : text(t, 'downloadModel')}</button>
                      ) : null}
                      {model.downloading || typeof model.progress === 'number' ? (
                        <div style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                          <ProgressBar
                            compact
                            percent={typeof model.progress === 'number' ? model.progress : null}
                            label={`${model.name} ${text(t, 'downloadProgress')}`}
                          />
                          {model.progressText
                            ? <span style={{ ...ellipsis, color: 'var(--dsw-alias-label-tertiary,#667085)', fontSize: 11 }} title={model.progressText}>{model.progressText}</span>
                            : null}
                        </div>
                      ) : null}
                      {model.error && !model.downloading ? (
                        <span style={{ gridColumn: '1 / -1', color: 'var(--dsw-alias-state-error-primary,#b42318)', fontSize: 12 }}>
                          {text(t, 'modelDownloadFailed')}：{model.error}
                        </span>
                      ) : null}
                    </article>
                  ))}
                </div>
              ) : <Tag>{text(t, 'modelsNone')}</Tag>}
            </Section>
          ) : null}

          <Section title={text(t, 'params')}>
            <dl style={listStyle}>
              <Field label={text(t, 'taskKind')} value={row.taskKind ?? '-'} />
              {row.adapterCode === 'aipddcutapi' ? <Field label={text(t, 'outputModalities')} value={formatUnknown(row.outputModalities)} /> : null}
              <Field label={text(t, 'modelSize')} value={row.modelSize ?? '-'} />
              <Field label={text(t, 'price')} value={row.price ?? '-'} />
            </dl>
            <div style={chipsStyle}>
              {paramKeys.length ? paramKeys.map((key) => <span key={key} style={chipStyle}>{key}</span>) : <span style={dtStyle}>-</span>}
            </div>
          </Section>

          <Section title={text(t, 'description')}>
            <p style={{ margin: 0, lineHeight: '20px', overflowWrap: 'anywhere' }}>{row.description || '-'}</p>
          </Section>

          {actions.length ? (
            <section style={actionsStyle}>
              {actions.map((action) => (
                <button
                  key={action.key} type="button"
                  style={{ ...buttonStyle, ...actionStyle(action.theme) }}
                  disabled={action.disabled === true || action.loading === true}
                  onClick={() => { onAction?.(action.key) }}
                >{action.loading ? `${action.label}…` : action.label}</button>
              ))}
            </section>
          ) : null}
        </div>
      </aside>
    </>
  )
}
