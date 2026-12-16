/**
 * AIPDD 能力中心 LLM 三件套的 DSH 复刻：模型行、详情抽屉（520px）与安装对话框（520px）。
 *
 * 参照 AIPDD 桌面端（Tauri + Vue3 + TDesign）的 LlmModelRow / LlmCapabilityDetailPanel
 * 以及能力中心里挂载 LLM 安装 dialog 的片段；只依赖 react，视觉全部用内联样式
 * （DSH 主题变量 + AIPDD 兜底色），深浅色由宿主主题变量负责。
 */
import type { CSSProperties, ReactElement } from 'react'
import { ProgressBar } from './progress-bar.js'

/** 模型下载进度（LLM 安装确认框与详情抽屉共用）。 */
export interface LlmDownloadProgress {
  /** 百分比 0-100；null 表示未知。 */
  readonly percent: number | null
  /** 阶段文案（Ollama 返回的 status）。 */
  readonly status?: string
}

/** 本地模型状态：与 AIPDD ModelDistEntry.localState 一致。 */
export type LlmLocalState = 'not_downloaded' | 'downloading' | 'paused' | 'ready' | 'failed'

/** 一行的接单状态：AcceptancePhase 的展示子集加上 ready。 */
export type LlmRowStatus =
  | 'accepting'
  | 'blocked'
  | 'ready'
  | 'disabled'
  | 'preparing'
  | 'connecting'
  | 'reconnecting'
  | 'error'

/** 最低设备要求检测状态。 */
export type LlmInstallRequirementStatus = 'none' | 'satisfied' | 'blocked' | 'unknown' | 'failed'

/** 推理通道（inference agent）状态；字段只取详情需要的部分。 */
export interface LlmAgentStatus {
  /** 进程是否在运行。 */
  running: boolean
  /** 是否已与平台建立通道。 */
  connected: boolean
  /** 正在处理的请求数。 */
  activeRequests: number
  /** 并发槽位上限；缺省显示 '-'。 */
  maxSlots?: number | null
  /** 最近一次错误。 */
  lastError?: string | null
}

/** 本地 Ollama 服务概况；只取详情展示的健康状态。 */
export interface LlmOllamaService {
  /** 服务名，缺省显示 Ollama。 */
  name?: string | null
  /** 健康检查是否通过。 */
  healthy: boolean
}

/** LLM 模型的展示数据：ModelDistEntry 的子集。 */
export interface LlmModel {
  /** 模型全名（含 tag），如 qwen2.5:0.5b。 */
  fullName: string
  /** 本地状态。 */
  localState: LlmLocalState
  /** 每百万 token 输入价（AWcoin）；null 表示未定价。 */
  promptPricePerMillion?: number | null
  /** 每百万 token 输出价（AWcoin）；null 表示未定价。 */
  completionPricePerMillion?: number | null
  /** 模型总大小（字节）。 */
  totalSize?: number | null
}

const zhText = {
  llmBadge: 'LLM',
  rowKind: 'LLM 在线推理',
  unknown: '未知',
  empty: '-',
  servedEnabled: '已加入接单',
  servedDisabled: '未加入接单',
  localStateNotDownloaded: '未下载',
  localStateDownloading: '下载中',
  localStatePaused: '已暂停',
  localStateReady: '已就绪',
  localStateFailed: '失败',
  statusAccepting: '接单中',
  statusBlocked: '不可接单',
  statusReady: '可接单',
  statusDisabled: '未开启',
  statusPreparing: '正在准备',
  statusConnecting: '正在连接',
  statusReconnecting: '正在重连',
  statusError: '启动失败',
  installRequirementNone: '未设置',
  installRequirementSatisfied: '满足',
  installRequirementBlocked: '不满足',
  installRequirementUnknown: '待检测',
  installRequirementFailed: '检测失败',
  blockerOllamaNotRunning: 'Ollama 未运行，请到本地服务启动',
  blockerModelNotReady: '模型未下载就绪',
  blockerAgentDisconnected: '推理通道未连接，等待重连',
  blockerGlobalAcceptancePaused: '接单总闸已关闭',
  blockerSummaryOllamaNotRunning: 'Ollama 未运行',
  blockerSummaryModelNotReady: '模型未下载就绪',
  blockerSummaryAgentDisconnected: '推理通道未连接',
  blockerSummaryGlobalAcceptancePaused: '接单总闸已关闭',
  noPricing: '暂无定价',
  pricePerMillion: '入 {prompt} / 出 {completion} · 1M token',
  pricePromptLine: '入 {prompt} AWcoin',
  priceCompletionLine: '出 {completion} AWcoin',
  priceUnit: '1M token',
  detail: '详情',
  install: '安装',
  resumeInstall: '继续下载',
  enableAcceptance: '启用接单',
  rowBlocked: '无法开启接单：{reason}',
  drawerTitle: '能力详情',
  close: '关闭',
  sectionDescription: '说明',
  sectionBlockers: '阻断原因',
  noBlockers: '无阻断，可开启接单',
  sectionRequirements: '最低设备要求',
  sectionRuntime: '接单运行态',
  sectionModels: '模型依赖',
  runtimeService: '本地服务',
  ollama: 'Ollama',
  ok: '正常',
  bad: '异常',
  agentTitle: '推理通道',
  agentConnected: '已连接',
  agentDisconnected: '未连接',
  agentStopped: '未启动',
  agentSlots: '并发槽位',
  modelSize: '模型大小',
  pricing: '定价',
  installTitle: '安装 LLM 模型',
  startInstall: '开始下载',
  cancelInstall: '取消',
  downloading: '下载中…',
  downloadProgress: '下载进度',
} as const

/** 本地字典的键集合：中英文案一一对应。 */
type LlmKey = keyof typeof zhText

const enText: Record<LlmKey, string> = {
  llmBadge: 'LLM',
  rowKind: 'LLM online inference',
  unknown: 'Unknown',
  empty: '-',
  servedEnabled: 'Serving',
  servedDisabled: 'Not serving',
  localStateNotDownloaded: 'Not downloaded',
  localStateDownloading: 'Downloading',
  localStatePaused: 'Paused',
  localStateReady: 'Ready',
  localStateFailed: 'Failed',
  statusAccepting: 'Accepting',
  statusBlocked: 'Blocked',
  statusReady: 'Ready',
  statusDisabled: 'Disabled',
  statusPreparing: 'Preparing',
  statusConnecting: 'Connecting',
  statusReconnecting: 'Reconnecting',
  statusError: 'Start failed',
  installRequirementNone: 'Not set',
  installRequirementSatisfied: 'Satisfied',
  installRequirementBlocked: 'Unsatisfied',
  installRequirementUnknown: 'Pending check',
  installRequirementFailed: 'Check failed',
  blockerOllamaNotRunning: 'Ollama is not running; start it under Local services',
  blockerModelNotReady: 'Model is not downloaded yet',
  blockerAgentDisconnected: 'Inference channel disconnected; waiting to reconnect',
  blockerGlobalAcceptancePaused: 'Global acceptance gate is off',
  blockerSummaryOllamaNotRunning: 'Ollama not running',
  blockerSummaryModelNotReady: 'Model not ready',
  blockerSummaryAgentDisconnected: 'Inference channel disconnected',
  blockerSummaryGlobalAcceptancePaused: 'Acceptance gate off',
  noPricing: 'No pricing',
  pricePerMillion: 'In {prompt} / Out {completion} · 1M tokens',
  pricePromptLine: 'In {prompt} AWcoin',
  priceCompletionLine: 'Out {completion} AWcoin',
  priceUnit: '1M tokens',
  detail: 'Details',
  install: 'Install',
  resumeInstall: 'Resume download',
  enableAcceptance: 'Enable acceptance',
  rowBlocked: 'Cannot enable acceptance: {reason}',
  drawerTitle: 'Capability details',
  close: 'Close',
  sectionDescription: 'Description',
  sectionBlockers: 'Blockers',
  noBlockers: 'No blockers; acceptance can be enabled',
  sectionRequirements: 'Minimum device requirements',
  sectionRuntime: 'Acceptance runtime',
  sectionModels: 'Model dependencies',
  runtimeService: 'Local service',
  ollama: 'Ollama',
  ok: 'Healthy',
  bad: 'Unhealthy',
  agentTitle: 'Inference channel',
  agentConnected: 'Connected',
  agentDisconnected: 'Disconnected',
  agentStopped: 'Not started',
  agentSlots: 'Concurrency slots',
  modelSize: 'Model size',
  pricing: 'Pricing',
  installTitle: 'Install LLM model',
  startInstall: 'Start download',
  cancelInstall: 'Cancel',
  downloading: 'Downloading…',
  downloadProgress: 'Download progress',
}

/** 三件套共用的中英文字典；不改宿主的 locales 文件。 */
export const llmPanelsLocale: { zh: Record<LlmKey, string>; en: Record<LlmKey, string> } = {
  zh: zhText,
  en: enText,
}

/**
 * 按语言取本地文案，并替换 `{name}` 占位符。
 * @param lang - 语言：`zh` 或 `en`。
 * @param key - 字典键。
 * @param params - 占位符取值。
 * @returns 已替换占位符的文案；未知键原样返回。
 */
export function llmPanelsText(lang: 'zh' | 'en', key: string, params?: Record<string, unknown>): string {
  const table: Record<string, string> = llmPanelsLocale[lang]
  const template = table[key] ?? key
  if (!params) return template
  return Object.entries(params).reduce(
    (acc, [name, value]) => acc.split(`{${name}}`).join(String(value)),
    template,
  )
}

/** 标签语气：对应 TDesign 的 success / danger / warning / default / primary。 */
export type LlmTone = 'success' | 'danger' | 'warning' | 'default' | 'primary'

/** 语气色对应的文字色、底色与边框（DSH 变量 + AIPDD 兜底色）。 */
const TONE_COLORS: Record<LlmTone, { fg: string; bg: string; border: string }> = {
  success: { fg: 'var(--dsw-alias-state-success-primary,#067647)', bg: '#ecfdf3', border: '#abefc6' },
  danger: { fg: 'var(--dsw-alias-state-error-primary,#b42318)', bg: '#fff1f3', border: '#fecdca' },
  warning: { fg: 'var(--dsw-alias-state-warning-primary,#b54708)', bg: '#fffaeb', border: '#fedf89' },
  primary: { fg: 'var(--dsw-alias-button-primary-fill,#1d4ed8)', bg: '#eff4ff', border: '#c7d7fe' },
  default: { fg: 'var(--dsw-alias-label-tertiary,#667085)', bg: '#f2f4f7', border: '#e4e7ec' },
}

/** 本地状态到文案键与语气色的映射。 */
const LOCAL_STATE_META: Record<LlmLocalState, { label: LlmKey; tone: LlmTone }> = {
  not_downloaded: { label: 'localStateNotDownloaded', tone: 'default' },
  downloading: { label: 'localStateDownloading', tone: 'primary' },
  paused: { label: 'localStatePaused', tone: 'warning' },
  ready: { label: 'localStateReady', tone: 'success' },
  failed: { label: 'localStateFailed', tone: 'danger' },
}

/** 接单状态到文案键与语气色的映射。 */
const STATUS_META: Record<LlmRowStatus, { label: LlmKey; tone: LlmTone }> = {
  accepting: { label: 'statusAccepting', tone: 'success' },
  blocked: { label: 'statusBlocked', tone: 'danger' },
  ready: { label: 'statusReady', tone: 'primary' },
  disabled: { label: 'statusDisabled', tone: 'default' },
  preparing: { label: 'statusPreparing', tone: 'warning' },
  connecting: { label: 'statusConnecting', tone: 'warning' },
  reconnecting: { label: 'statusReconnecting', tone: 'warning' },
  error: { label: 'statusError', tone: 'danger' },
}

/** 最低要求状态到文案键与语气色的映射。 */
const REQUIREMENT_META: Record<LlmInstallRequirementStatus, { label: LlmKey; tone: LlmTone }> = {
  none: { label: 'installRequirementNone', tone: 'default' },
  satisfied: { label: 'installRequirementSatisfied', tone: 'success' },
  blocked: { label: 'installRequirementBlocked', tone: 'danger' },
  unknown: { label: 'installRequirementUnknown', tone: 'warning' },
  failed: { label: 'installRequirementFailed', tone: 'danger' },
}

/** blocker 键 → 完整文案键。 */
const BLOCKER_KEYS: Record<string, LlmKey> = {
  ollamaNotRunning: 'blockerOllamaNotRunning',
  modelNotReady: 'blockerModelNotReady',
  agentDisconnected: 'blockerAgentDisconnected',
  globalAcceptancePaused: 'blockerGlobalAcceptancePaused',
}

/** blocker 键 → 行内摘要文案键。 */
const BLOCKER_SUMMARY_KEYS: Record<string, LlmKey> = {
  ollamaNotRunning: 'blockerSummaryOllamaNotRunning',
  modelNotReady: 'blockerSummaryModelNotReady',
  agentDisconnected: 'blockerSummaryAgentDisconnected',
  globalAcceptancePaused: 'blockerSummaryGlobalAcceptancePaused',
}

/** 可用安装的状态：未下载、失败、暂停。 */
const INSTALLABLE_STATES: readonly LlmLocalState[] = ['not_downloaded', 'failed', 'paused']

// ---- 通用样式 ----

const muted: CSSProperties = { color: 'var(--dsw-alias-label-tertiary,#98a2b3)', fontSize: 12, lineHeight: '16px' }
const monoText: CSSProperties = { ...muted, fontFamily: 'Consolas, monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const strongName: CSSProperties = {
  display: 'block', width: '100%', overflow: 'hidden', color: 'var(--dsw-alias-label-primary,#18202f)',
  fontSize: 14, fontWeight: 720, textOverflow: 'ellipsis', whiteSpace: 'nowrap',
}
const button: CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)',
  color: 'inherit', borderRadius: 8, padding: '4px 10px', font: 'inherit', fontSize: 12, cursor: 'pointer',
}
const primaryButton: CSSProperties = {
  ...button, borderColor: 'var(--dsw-alias-button-primary-fill,#1d4ed8)',
  background: 'var(--dsw-alias-button-primary-fill,#1d4ed8)', color: '#fff', fontWeight: 600,
}
const disabledButton: CSSProperties = { ...primaryButton, opacity: 0.55, cursor: 'not-allowed' }

/** 覆盖层：抽屉靠右滑入，对话框居中。 */
const overlay: CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', background: 'rgba(15,23,42,.45)',
}

const drawerPanel: CSSProperties = {
  display: 'flex', flexDirection: 'column', width: 'min(520px, 100%)', height: '100%',
  background: 'var(--dsw-alias-bg-layer-2,#fff)', boxShadow: '-12px 0 30px rgba(20,30,50,.18)',
}

const drawerHeader: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, padding: '14px 16px',
  borderBottom: '1px solid var(--dsw-alias-border-l1,#eef1f5)',
}

const drawerBody: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 16, padding: 16, overflowY: 'auto', minHeight: 0,
}

const summaryCard: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 8, padding: 14,
  background: 'var(--dsw-alias-bg-layer-3,#f8fafc)',
  border: '1px solid var(--dsw-alias-border-l2,#e6ebf2)', borderRadius: 8,
}

const tagRow: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }

const summaryTitle: CSSProperties = {
  margin: 0, overflow: 'hidden', color: 'var(--dsw-alias-label-primary,#18202f)',
  fontSize: 20, lineHeight: '26px', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
}

const summaryBlocker: CSSProperties = {
  minWidth: 0, padding: '8px 10px', overflow: 'hidden', color: '#92400e', background: '#fffbeb',
  border: '1px solid #fde68a', borderRadius: 8, fontSize: 12, lineHeight: '18px',
  textOverflow: 'ellipsis', whiteSpace: 'nowrap',
}

const section: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }

const sectionTitle: CSSProperties = { margin: 0, color: 'var(--dsw-alias-label-primary,#18202f)', fontSize: 15, fontWeight: 650 }

const descriptionText: CSSProperties = {
  margin: 0, color: 'var(--dsw-alias-label-secondary,#344054)', fontSize: 13, lineHeight: '20px', overflowWrap: 'anywhere',
}

const fieldCard: CSSProperties = {
  minWidth: 0, padding: '10px 12px', background: 'var(--dsw-alias-bg-layer-3,#f8fafc)',
  border: '1px solid var(--dsw-alias-border-l1,#eef1f5)', borderRadius: 8,
}

const fieldLabel: CSSProperties = { color: 'var(--dsw-alias-label-tertiary,#667085)', fontSize: 12 }

const fieldValue: CSSProperties = {
  marginTop: 5, overflow: 'hidden', color: 'var(--dsw-alias-label-primary,#1f2937)', fontSize: 13,
  overflowWrap: 'anywhere',
}

// ---- 基础元素 ----

/**
 * 轻量标签：TDesign `t-tag variant="light"` 的等价物。
 * @param props - 文案与语气。
 * @returns 标签元素。
 */
function Tag({ text, tone }: { text: string; tone: LlmTone }): ReactElement {
  const colors = TONE_COLORS[tone]
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', maxWidth: '100%', padding: '1px 8px',
      color: colors.fg, background: colors.bg, border: `1px solid ${colors.border}`,
      borderRadius: 4, fontSize: 12, lineHeight: '18px', whiteSpace: 'nowrap',
      overflow: 'hidden', textOverflow: 'ellipsis',
    }}>{text}</span>
  )
}

/**
 * 明细项：上方灰字标签，下方取值。
 * @param props - 标签与取值。
 * @returns 明细元素。
 */
function Field({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div style={fieldCard}>
      <div style={fieldLabel}>{label}</div>
      <div style={fieldValue}>{value}</div>
    </div>
  )
}

/** 按语言取文案的本地兜底：宿主不认识键时使用内置中文。 */
type Text = (key: string, params?: Record<string, unknown>) => string

/**
 * 先问宿主，宿主不认识这个键时回退本地中文文案。
 * @param t - 宿主翻译函数。
 * @returns 文案函数。
 */
function bindText(t: (key: string) => string): Text {
  return (key, params) => {
    const fromHost = t(key)
    return fromHost && fromHost !== key ? fromHost : llmPanelsText('zh', key, params)
  }
}

/**
 * 字节数转成带单位的人类可读文本。
 * @param bytes - 字节数；缺失或非法时返回 '-'。
 * @returns 展示文本。
 */
function formatModelBytes(bytes?: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return '-'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/**
 * 价格摘要：两个价格都缺失时显示「暂无定价」，否则「入 x / 出 y · 1M token」。
 * @param model - 模型数据。
 * @param text - 文案函数。
 * @returns 展示文本。
 */
function priceTextOf(model: LlmModel, text: Text): string {
  const prompt = model.promptPricePerMillion
  const completion = model.completionPricePerMillion
  if (prompt == null && completion == null) return text('noPricing')
  return text('pricePerMillion', { prompt: prompt ?? 0, completion: completion ?? 0 })
}

/**
 * 推理通道状态文案：未知、未启动、已连接、未连接。
 * @param agent - 通道状态；null 表示未取到。
 * @param text - 文案函数。
 * @returns 展示文本。
 */
function agentTextOf(agent: LlmAgentStatus | null, text: Text): string {
  if (!agent) return text('unknown')
  if (!agent.running) return text('agentStopped')
  return agent.connected ? text('agentConnected') : text('agentDisconnected')
}

// ---- LLM 模型行 ----

/** 模型行的对外属性：由参考实现的 LlmModelRow props 提炼。 */
export interface LlmModelRowProps {
  /** 模型数据（名称、本地状态、价格、大小）。 */
  model: LlmModel
  /** 能力详情里的描述；空值不渲染。 */
  description?: string | null
  /** 该模型是否已在接单集合中（行开关当前值）。 */
  served: boolean
  /** 行接单状态。 */
  status: LlmRowStatus
  /** blocker 键列表（全局 + 模型级）。 */
  blockers: string[]
  /** 最低要求检测状态，缺省为 none。 */
  installRequirementStatus?: LlmInstallRequirementStatus
  /** 最低要求摘要。 */
  installRequirementSummary?: string
  /** 最低要求不满足的原因。 */
  installRequirementReasons?: string[]
  /** 检测到的本机参数。 */
  installRequirementDetected?: string[]
  /** 开关是否正在提交；进行中时禁用。 */
  switchLoading?: boolean
  /** 是否表格最后一行（去掉底部横线）。 */
  last?: boolean
  /** 宿主的翻译函数；不认识本文件的键时回退到本地字典。 */
  t: (key: string) => string
  /** 用户拨动行开关时回调目标值。 */
  onToggle: (value: boolean) => void
  /** 点击「详情」。 */
  onDetail: () => void
  /** 点击「安装 / 继续下载」。 */
  onInstall: () => void
}

/**
 * LLM 模型行：名称、描述、本地状态、最低要求、接单状态、行开关、价格与操作。
 * @param props - 行数据与回调。
 * @returns 行元素。
 */
export function LlmModelRow(props: LlmModelRowProps): ReactElement {
  const {
    model, description, served, status, blockers, installRequirementStatus = 'none',
    installRequirementSummary, switchLoading = false, last = false, t, onToggle, onDetail, onInstall,
  } = props
  const text = bindText(t)

  const localMeta = LOCAL_STATE_META[model.localState] ?? { label: 'unknown', tone: 'default' as LlmTone }
  const statusMeta = STATUS_META[status] ?? { label: 'unknown', tone: 'default' as LlmTone }
  const requirementMeta = REQUIREMENT_META[installRequirementStatus]

  /** 行内摘要：只显示首个 blocker，完整原因放在 title 里。 */
  const blockerTexts = blockers.map(blocker => text(BLOCKER_SUMMARY_KEYS[blocker] ?? BLOCKER_KEYS[blocker] ?? blocker))
  const requirementSummary = installRequirementSummary || text('installRequirementNone')

  /** 开关禁用原因：未开启且存在阻断时禁止开启；已开启时永远可关闭。 */
  const switchReasons: string[] = served
    ? []
    : blockers.filter(blocker => blocker !== 'globalAcceptancePaused').map(blocker => text(BLOCKER_KEYS[blocker] ?? blocker))
  if (!served && (installRequirementStatus === 'blocked' || installRequirementStatus === 'failed')) {
    switchReasons.push(...(props.installRequirementReasons?.length ? props.installRequirementReasons : [requirementSummary]))
  }
  const uniqueReasons = [...new Set(switchReasons.filter(Boolean))]
  const switchDisabledReason = uniqueReasons.length ? text('rowBlocked', { reason: uniqueReasons.join('；') }) : ''

  const installAvailable = INSTALLABLE_STATES.includes(model.localState)
  const hasPricing = model.promptPricePerMillion != null || model.completionPricePerMillion != null

  return (
    <article style={{
      display: 'grid',
      gridTemplateColumns: 'minmax(160px,1.15fr) minmax(112px,.72fr) minmax(128px,.82fr) minmax(96px,.58fr) 86px 98px minmax(150px,.82fr)',
      alignItems: 'center', gap: 6, minHeight: 88, padding: '10px 12px', overflow: 'hidden',
      color: 'var(--dsw-alias-label-secondary,#344054)', fontSize: 13, textAlign: 'center',
      borderBottom: last ? 0 : '1px solid var(--dsw-alias-border-l1,#eef1f5)',
    }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0 }}>
        <strong title={model.fullName || text('empty')} style={strongName}>{model.fullName || text('empty')}</strong>
        {description
          ? <span title={description} style={{ ...muted, width: '100%', marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{description}</span>
          : null}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0 }}>
        <Tag text={text(localMeta.label)} tone={localMeta.tone} />
      </div>
      <div
        title={[requirementMeta ? text(requirementMeta.label) : '', ...(props.installRequirementReasons ?? []), ...(props.installRequirementDetected ?? [])].filter(Boolean).join('；')}
        style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0 }}
      >
        {requirementMeta ? <Tag text={text(requirementMeta.label)} tone={requirementMeta.tone} /> : null}
        {installRequirementStatus !== 'none'
          ? <span title={requirementSummary} style={{ ...muted, maxWidth: '100%', marginTop: 5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{requirementSummary}</span>
          : null}
      </div>
      <div
        title={status === 'blocked' ? [...blockerTexts].join('；') : ''}
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: 0 }}
      >
        <Tag text={text(statusMeta.label)} tone={statusMeta.tone} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: 0 }}>
        {blockerTexts.length
          ? <span title={blockerTexts.join('；')} style={{ ...muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{blockerTexts[0]}</span>
          : null}
      </div>
      <div title={switchDisabledReason} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: 0 }}>
        <span style={{ position: 'relative', display: 'inline-flex', width: 34, height: 18, flex: '0 0 auto' }}>
          <input
            type="checkbox"
            role="switch"
            aria-checked={served}
            aria-label={`${text('enableAcceptance')} - ${model.fullName}`}
            checked={served}
            disabled={Boolean(switchDisabledReason) || switchLoading}
            onChange={(event) => { onToggle(event.target.checked) }}
            style={{
              position: 'absolute', inset: 0, width: '100%', height: '100%', margin: 0, opacity: 0,
              cursor: switchDisabledReason || switchLoading ? 'not-allowed' : 'pointer',
            }}
          />
          <span aria-hidden="true" style={{
            position: 'absolute', inset: 0, borderRadius: 9,
            background: served ? 'var(--dsw-alias-state-success-primary,#22c55e)' : 'var(--dsw-alias-border-l2,#d1d5db)',
            opacity: switchDisabledReason || switchLoading ? 0.5 : 1,
          }}>
            <span style={{
              position: 'absolute', top: 2, left: served ? 18 : 2, width: 14, height: 14,
              borderRadius: '50%', background: '#fff', boxShadow: '0 1px 2px rgba(16,24,40,.2)',
            }} />
          </span>
        </span>
      </div>
      <div
        title={priceTextOf(model, text)}
        style={{
          display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0,
          color: hasPricing ? 'var(--dsw-alias-state-success-primary,#2ba471)' : 'var(--dsw-alias-label-tertiary,#98a2b3)',
          fontWeight: hasPricing ? 700 : 600, lineHeight: '16px',
        }}
      >
        {hasPricing ? (
          <>
            <span style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{text('pricePromptLine', { prompt: model.promptPricePerMillion ?? 0 })}</span>
            <span style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{text('priceCompletionLine', { completion: model.completionPricePerMillion ?? 0 })}</span>
            <small style={{ color: 'var(--dsw-alias-label-tertiary,#667085)', fontSize: 11, fontWeight: 600 }}>{text('priceUnit')}</small>
          </>
        ) : <span>{text('noPricing')}</span>}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 4, minWidth: 0 }}>
        <button type="button" style={button} onClick={onDetail}>{text('detail')}</button>
        {installAvailable
          ? (
            <button type="button" style={primaryButton} onClick={onInstall}>
              {model.localState === 'paused' ? text('resumeInstall') : text('install')}
            </button>
          )
          : model.localState === 'downloading'
            ? <Tag text={text('localStateDownloading')} tone="primary" />
            : null}
      </div>
    </article>
  )
}

// ---- LLM 详情抽屉 ----

/** 详情抽屉的对外属性。 */
export interface LlmDetailDrawerProps {
  /** 是否打开；关闭时不渲染。 */
  open: boolean
  /** 点击遮罩、关闭按钮或 Esc 时回调。 */
  onClose: () => void
  /** 当前模型；null 时不渲染内容。 */
  model: LlmModel | null
  /** 宿主的翻译函数；不认识本文件的键时回退到本地字典。 */
  t: (key: string) => string
  /** 模型描述。 */
  description?: string | null
  /** 该模型是否已加入接单。 */
  served?: boolean
  /** 接单状态，缺省 disabled。 */
  status?: LlmRowStatus
  /** blocker 键列表。 */
  blockers?: string[]
  /** 最低要求检测状态。 */
  installRequirementStatus?: LlmInstallRequirementStatus
  /** 最低要求摘要。 */
  installRequirementSummary?: string
  /** 最低要求不满足原因。 */
  installRequirementReasons?: string[]
  /** 检测到的本机参数。 */
  installRequirementDetected?: string[]
  /** 推理通道状态；null 表示未知。 */
  agentStatus?: LlmAgentStatus | null
  /** 本地 Ollama 服务概况。 */
  ollamaService?: LlmOllamaService | null
  /** 当前下载进度；存在时展示进度条。 */
  downloadProgress?: LlmDownloadProgress | null
  /** 有安装动作时显示底部按钮。 */
  onInstall?: () => void
}

/**
 * LLM 详情抽屉（520px）：模型全名、接单状态、推理通道、并发槽位、价格、本地状态与模型大小。
 * @param props - 模型数据与回调。
 * @returns 抽屉元素；未打开时为 null。
 */
export function LlmDetailDrawer(props: LlmDetailDrawerProps): ReactElement | null {
  if (!props.open || !props.model) return null
  const {
    model, onClose, t, description, served = false, status = 'disabled', blockers = [],
    installRequirementStatus = 'none', installRequirementSummary, installRequirementReasons,
    installRequirementDetected, agentStatus = null, ollamaService = null, downloadProgress = null, onInstall,
  } = props
  const text = bindText(t)

  const localMeta = LOCAL_STATE_META[model.localState] ?? { label: 'unknown', tone: 'default' as LlmTone }
  const statusMeta = STATUS_META[status] ?? { label: 'unknown', tone: 'default' as LlmTone }
  const requirementMeta = REQUIREMENT_META[installRequirementStatus]
  const blockerTexts = blockers.map(blocker => text(BLOCKER_KEYS[blocker] ?? blocker))
  const agentText = agentTextOf(agentStatus, text)
  const agentTone: LlmTone = agentStatus && agentStatus.running && agentStatus.connected ? 'success' : agentStatus ? 'warning' : 'default'
  const ollamaHealthy = ollamaService?.healthy === true
  const installAvailable = INSTALLABLE_STATES.includes(model.localState)

  return (
    <div style={{ ...overlay, justifyContent: 'flex-end' }} role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={model.fullName || text('drawerTitle')}
        onClick={(event) => { event.stopPropagation() }}
        style={drawerPanel}
      >
        <div style={drawerHeader}>
          <strong style={{ flex: 1, minWidth: 0, fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {model.fullName || text('drawerTitle')}
          </strong>
          <button type="button" style={button} onClick={onClose}>{text('close')}</button>
        </div>
        <div style={drawerBody}>
          <section style={summaryCard}>
            <div style={tagRow}>
              <Tag text={text('llmBadge')} tone="primary" />
              <Tag text={text(statusMeta.label)} tone={statusMeta.tone} />
            </div>
            <h2 title={model.fullName || text('empty')} style={summaryTitle}>{model.fullName || text('empty')}</h2>
            <p style={monoText}>{text('rowKind')}</p>
            <div style={tagRow}>
              <Tag text={text(localMeta.label)} tone={localMeta.tone} />
              <Tag text={served ? text('servedEnabled') : text('servedDisabled')} tone={served ? 'success' : 'default'} />
            </div>
            {blockerTexts.length ? <div title={blockerTexts.join('；')} style={summaryBlocker}>{blockerTexts[0]}</div> : null}
          </section>

          {description
            ? (
              <section style={section}>
                <h3 style={sectionTitle}>{text('sectionDescription')}</h3>
                <p style={descriptionText}>{description}</p>
              </section>
            )
            : null}

          <section style={section}>
            <h3 style={sectionTitle}>{text('sectionBlockers')}</h3>
            <div style={tagRow}>
              {blockerTexts.length
                ? blockerTexts.map(blockerText => <Tag key={blockerText} text={blockerText} tone="warning" />)
                : <Tag text={text('noBlockers')} tone="success" />}
            </div>
          </section>

          <section style={section}>
            <h3 style={sectionTitle}>{text('sectionRequirements')}</h3>
            <div style={tagRow}>
              {requirementMeta ? <Tag text={text(requirementMeta.label)} tone={requirementMeta.tone} /> : null}
              {installRequirementStatus !== 'none'
                ? <span style={muted}>{installRequirementSummary || text('installRequirementNone')}</span>
                : null}
            </div>
            {installRequirementReasons?.length
              ? <div style={tagRow}>{installRequirementReasons.map(reason => <Tag key={reason} text={reason} tone="danger" />)}</div>
              : null}
            {installRequirementDetected?.length
              ? (
                <div style={{ ...tagRow, ...muted }}>
                  {installRequirementDetected.map(item => <span key={item}>{item}</span>)}
                </div>
              )
              : null}
          </section>

          <section style={section}>
            <h3 style={sectionTitle}>{text('sectionRuntime')}</h3>
            <Field label={text('runtimeService')} value={ollamaService?.name || text('ollama')} />
            <Field label={text('ollama')} value={ollamaHealthy ? text('ok') : text('bad')} />
            <Field label={text('agentTitle')} value={agentText} />
            <Field
              label={text('agentSlots')}
              value={`${agentStatus?.activeRequests ?? 0}/${agentStatus?.maxSlots ?? '-'}`}
            />
            <div style={tagRow}>
              <Tag text={`${text('ollama')}：${ollamaHealthy ? text('ok') : text('bad')}`} tone={ollamaHealthy ? 'success' : 'warning'} />
              <Tag text={`${text('agentTitle')}：${agentText}`} tone={agentTone} />
            </div>
            {agentStatus?.lastError ? <p style={descriptionText}>{agentStatus.lastError}</p> : null}
          </section>

          <section style={section}>
            <h3 style={sectionTitle}>{text('sectionModels')}</h3>
            <Field label={text('modelSize')} value={formatModelBytes(model.totalSize)} />
            <Field label={text('pricing')} value={priceTextOf(model, text)} />
          </section>

          {downloadProgress || model.localState === 'downloading'
            ? (
              <section style={section}>
                <h3 style={sectionTitle}>{text('downloadProgress')}</h3>
                <ProgressBar percent={downloadProgress?.percent ?? null} label={`${model.fullName || text('empty')} ${text('downloadProgress')}`} />
                {downloadProgress?.status ? <span style={muted}>{downloadProgress.status}</span> : null}
              </section>
            )
            : null}

          {installAvailable && onInstall
            ? (
              <section style={{ ...tagRow, paddingTop: 6, borderTop: '1px solid var(--dsw-alias-border-l1,#eef1f5)' }}>
                <button type="button" style={primaryButton} onClick={onInstall}>
                  {model.localState === 'paused' ? text('resumeInstall') : text('install')}
                </button>
              </section>
            )
            : null}
        </div>
      </div>
    </div>
  )
}

// ---- LLM 安装对话框 ----

/** 安装对话框的对外属性。 */
export interface LlmInstallDialogProps {
  /** 是否打开；关闭时不渲染。 */
  open: boolean
  /** 待安装模型；null 时不渲染内容。 */
  model: LlmModel | null
  /** 下载是否进行中：确认按钮显示 loading 并禁用。 */
  downloading: boolean
  /** 当前下载进度；下载中时展示进度条。 */
  progress?: LlmDownloadProgress | null
  /** 点击确认（开始 / 继续下载）。 */
  onConfirm: () => void
  /** 点击取消或遮罩。 */
  onCancel: () => void
  /** 宿主的翻译函数；不认识本文件的键时回退到本地字典。 */
  t: (key: string) => string
}

/**
 * LLM 安装对话框（520px）：摘要卡、模型全名、类型说明、模型大小行与确认/取消按钮。
 * @param props - 模型数据与回调。
 * @returns 对话框元素；未打开时为 null。
 */
export function LlmInstallDialog(props: LlmInstallDialogProps): ReactElement | null {
  if (!props.open || !props.model) return null
  const { model, downloading, progress = null, onConfirm, onCancel, t } = props
  const text = bindText(t)
  const localMeta = LOCAL_STATE_META[model.localState] ?? { label: 'unknown', tone: 'default' as LlmTone }
  /** 已就绪的模型不再允许下载。 */
  const confirmDisabled = downloading || model.localState === 'ready'

  return (
    <div style={{ ...overlay, alignItems: 'center', justifyContent: 'center' }} role="presentation" onClick={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={model.fullName || text('installTitle')}
        onClick={(event) => { event.stopPropagation() }}
        style={{
          display: 'flex', flexDirection: 'column', gap: 16, width: 'min(520px, calc(100% - 32px))',
          maxHeight: 'calc(100% - 32px)', overflowY: 'auto', padding: 20,
          background: 'var(--dsw-alias-bg-layer-2,#fff)', borderRadius: 8,
          boxShadow: '0 12px 30px rgba(20,30,50,.18)',
        }}
      >
        <strong style={{ fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {model.fullName || text('installTitle')}
        </strong>
        <section style={summaryCard}>
          <div style={tagRow}>
            <Tag text={text('llmBadge')} tone="primary" />
            <Tag text={text(localMeta.label)} tone={localMeta.tone} />
          </div>
          <h2 title={model.fullName || text('empty')} style={summaryTitle}>{model.fullName || text('empty')}</h2>
          <p style={monoText}>{text('rowKind')}</p>
        </section>
        <div style={fieldCard}>
          <div style={fieldLabel}>{text('modelSize')}</div>
          <div style={fieldValue}>{formatModelBytes(model.totalSize)}</div>
        </div>
        {downloading || progress
          ? (
            <div style={fieldCard}>
              <div style={fieldLabel}>{text('downloadProgress')}</div>
              <div style={{ marginTop: 8 }}>
                <ProgressBar percent={progress?.percent ?? null} label={`${model.fullName || text('empty')} ${text('downloadProgress')}`} />
              </div>
              {progress?.status ? <div style={{ ...muted, marginTop: 6 }}>{progress.status}</div> : null}
            </div>
          )
          : null}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" style={button} onClick={onCancel}>{text('cancelInstall')}</button>
          <button
            type="button"
            style={confirmDisabled ? disabledButton : primaryButton}
            disabled={confirmDisabled}
            aria-busy={downloading}
            onClick={onConfirm}
          >
            {downloading
              ? text('downloading')
              : model.localState === 'paused' ? text('resumeInstall') : text('startInstall')}
          </button>
        </div>
      </div>
    </div>
  )
}
