/**
 * 「本地算力」设置卡：Key 状态、本机运行时监测与托管、共享算力接单、可用能力。
 *
 * 沿用 AIPDD 桌面端的页面语言：分区卡片、状态徽标、灰底说明；
 * 视觉只使用 DSH 主题变量，深浅色由宿主负责。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { LocalComputeKey } from './locales.js'
import { AcceptancePanel } from './acceptance-panel.js'
import { AipddCliPanel, type AipddCliView } from './aipdd-cli-panel.js'
import { CapabilityDetailDrawer, type DetailModel, type DetailRow } from './capability-detail.js'
import { CapabilityFilterBar, CapabilityTable } from './capability-table.js'
import { CustomNodesCard, DiagnosticsCard } from './diagnostics-cards.js'
import { LlmDetailDrawer, LlmInstallDialog, LlmModelRow, type LlmLocalState, type LlmRowStatus } from './llm-panels.js'
import { ProgressBar } from './progress-bar.js'

/** 设置区传入的翻译函数。 */
export type TranslateLocal = Translate<LocalComputeKey>

/** 一类本机运行时的展示状态。 */
interface RuntimeRow {
  runtime: 'ollama' | 'comfyui'
  probe: { url: string; online: boolean; detail?: string }
  managed: boolean
  installed?: boolean
  version?: string
}
/** 能力模型依赖的一行（只声明面板读取的字段）。 */
interface SnapshotCapabilityModel {
  id: string; name: string; type: string; format: string
  status?: string; missing?: boolean; sizeBytes?: number
}

/** 模型下载进度。 */
interface ModelDownloadState {
  modelId: string; name: string; phase: string; status: string
  completed: number; total: number; percent?: number | null; error?: string
}

/** ComfyUI 更新进度。 */
interface ComfyUpdateState {
  phase: string; status?: string; received?: number; total?: number | null
  percent?: number | null; source?: string; version?: string; mode?: 'install' | 'update'; error?: string
}

/** GitHub 最新版本检查结果。 */
interface ComfyUpdateCheckState {
  sourceInstalled: boolean; localVersion: string; latestVersion: string | null
  latestTag?: string; sourcePath: string; updateAvailable: boolean; error?: string; checkedAt: string
}

/** 已有 ComfyUI 探测结果。 */
interface ComfyDetectedState {
  dir: string; version: string; python: string; launcherPath: string; url: string
  source: 'configured' | 'media-config'
  launchable: boolean
}

/** 「ComfyUI 配置」区读取的来源与探测结果。 */
interface ComfySettingsState {
  mode: 'bundled' | 'external'
  url: string
  dir: string
  detected: ComfyDetectedState | null
  error?: string
}

/** 把控制面返回的配置对象归一化成面板状态，避免旧替身缺字段时报错。 */
function parseComfySettings(raw: Record<string, unknown>): ComfySettingsState {
  const detectedRaw = raw.detected && typeof raw.detected === 'object' ? raw.detected as Record<string, unknown> : null
  const detected: ComfyDetectedState | null = detectedRaw === null ? null : {
    dir: typeof detectedRaw.dir === 'string' ? detectedRaw.dir : '',
    version: typeof detectedRaw.version === 'string' ? detectedRaw.version : '',
    python: typeof detectedRaw.python === 'string' ? detectedRaw.python : '',
    launcherPath: typeof detectedRaw.launcherPath === 'string' ? detectedRaw.launcherPath : '',
    url: typeof detectedRaw.url === 'string' ? detectedRaw.url : '',
    source: detectedRaw.source === 'configured' ? 'configured' : 'media-config',
    launchable: typeof detectedRaw.launchable === 'boolean'
      ? detectedRaw.launchable
      : typeof detectedRaw.python === 'string' && detectedRaw.python !== '',
  }
  return {
    mode: raw.mode === 'external' ? 'external' : 'bundled',
    url: typeof raw.url === 'string' && raw.url ? raw.url : 'http://127.0.0.1:8188',
    dir: typeof raw.dir === 'string' ? raw.dir : '',
    detected: detected && detected.dir ? detected : null,
    ...(typeof raw.error === 'string' && raw.error ? { error: raw.error } : {}),
  }
}

/** 控制面返回的能力项。 */
interface SnapshotCapability {
  key: string; label: string; description?: string; kinds?: readonly string[]
  models?: readonly SnapshotCapabilityModel[]
  retryPolicy?: { maxRetries?: number; leaseSeconds?: number; executionTimeoutSecs?: number }
}

/** 控制面返回的快照：只声明本面板读取的字段。 */
interface Snapshot {
  key: { configured: boolean; masked: string }
  runtimes: RuntimeRow[]
  session: { phase: string; accepting: boolean; reason: string }
  /** 证据签名 sidecar：共享算力的前置条件。 */
  sidecar: { configured: boolean; running: boolean; devicePubKeyPrefix: string; reason?: string }
  capabilities: Array<{ capability: SnapshotCapability; available: boolean; reason: string }>
  device: {
    name: string; nodeId: string; machineCode: string; hostname: string; platform: string
    arch: string; cpus: number; memoryGB: number; registeredId: string
  }
  /** 本地推理默认模型名：LLM 页签据此列出可安装的默认模型。 */
  defaultModel?: string
  /** 本机 ComfyUI 源码默认安装状态。 */
  comfyui?: {
    installed: boolean; version: string; path: string
    bundledPath?: string | null; source?: string
    environment?: { installed: boolean; python: string; venvDir: string; markerVersion?: string; error?: string }
  }
}

/** 诊断数据：端口、存储与日志尾部。 */
interface Diagnostics {
  ports: Array<{ port: number; pid: number | null; address: string }>
  storage: { path: string; bytes: number; files: number } | null
  logs: string[]
}

const CONTROL = '/api/local-compute'

/** 能力表的适配器页签：与参考实现的 adapterFilter 取值一致（默认隐藏的两个也列出，便于用户切换）。 */
const ADAPTER_TABS = ['comfyui', 'vectcutapi', 'funasr', 'lightx2v', 'llm'] as const
type AdapterTab = typeof ADAPTER_TABS[number]

/** 页签对应的文案键。 */
function tabKey(tab: AdapterTab): LocalComputeKey {
  switch (tab) {
    case 'comfyui': return 'lc.caps.tab.comfyui'
    case 'vectcutapi': return 'lc.caps.tab.vectcut'
    case 'funasr': return 'lc.caps.tab.funasr'
    case 'lightx2v': return 'lc.caps.tab.lightx2v'
    case 'llm': return 'lc.caps.tab.llm'
  }
}

/** 能力键所属页签。 */
function adapterOfKey(key: string): AdapterTab {
  if (key.includes('funasr')) return 'funasr'
  if (key.includes('lightx2v')) return 'lightx2v'
  if (key.includes('vectcut')) return 'vectcutapi'
  if (key.includes('comfy')) return 'comfyui'
  return 'llm'
}

/** 运行时对应可安装的组件 id（api-link 环境安装器认识的名字）；没有安装器的运行时留空。 */
const INSTALLABLE: Readonly<Record<string, string>> = { ollama: 'ollama' }
/** 面板打开时的自动刷新间隔：状态（在线、接单）会自己变化。 */
const AUTO_REFRESH_MS = 10_000

async function request(action?: string, payload: Record<string, unknown> = {}): Promise<Snapshot> {
  const response = action
    ? await fetch(CONTROL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...payload }) })
    : await fetch(CONTROL, { headers: { accept: 'application/json' } })
  const body = (await response.json().catch((): null => null)) as Snapshot | { error?: string } | null
  if (!response.ok || body === null || 'error' in (body)) {
    throw new Error((body as { error?: string } | null)?.error || `HTTP ${response.status}`)
  }
  return body as Snapshot
}

const card: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 10, padding: 16, borderRadius: 12,
  border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-2,#fff)',
}
const row: CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }
const muted: CSSProperties = { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }
const title: CSSProperties = { fontSize: 16, fontWeight: 600 }
const button: CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)',
  color: 'inherit', borderRadius: 8, padding: '6px 12px', font: 'inherit', fontSize: 13, cursor: 'pointer',
}
const inputStyle: CSSProperties = {
  flex: 1, minWidth: 160, borderRadius: 8, padding: '6px 10px', font: 'inherit', fontSize: 13,
  border: '1px solid var(--dsw-alias-border-l2,#d1d5db)',
  background: 'var(--dsw-alias-bg-layer-3,#fff)', color: 'inherit',
}

const errorText: CSSProperties = {
  fontSize: 12, color: 'var(--dsw-alias-state-error-primary,#b42318)',
  background: 'var(--dsw-alias-state-error-bg,#fff6f5)',
  border: '1px solid var(--dsw-alias-state-error-border,#fecdca)',
  borderRadius: 6, padding: '8px 10px',
}

const successText: CSSProperties = {
  fontSize: 12, color: 'var(--dsw-alias-state-success-primary,#15803d)',
  background: 'var(--dsw-alias-state-success-bg,#ecfdf5)',
  border: '1px solid var(--dsw-alias-state-success-border,#bbf7d0)',
  borderRadius: 6, padding: '8px 10px',
}

/** ComfyUI 更新进度文案。 */
function comfyUpdateText(state: ComfyUpdateState, t: TranslateLocal): string {
  switch (state.phase) {
    case 'preparing': return t('lc.runtime.comfyPreparing')
    case 'python': return t('lc.runtime.comfyPythonPhase')
    case 'venv': return t('lc.runtime.comfyVenv')
    case 'torch': return t('lc.runtime.comfyTorch')
    case 'requirements': return t('lc.runtime.comfyRequirements')
    case 'downloading':
      return state.percent == null
        ? t('lc.runtime.comfyDownloadingUnknown')
        : t('lc.runtime.comfyDownloading', { pct: String(Math.round(state.percent)) })
    case 'extracting': return t('lc.runtime.comfyExtracting')
    case 'installing': return t('lc.runtime.comfyInstallingSource')
    case 'verifying': return t('lc.runtime.comfyVerifying')
    case 'done':
      if (state.mode === 'install') return t('lc.runtime.comfyInstallDone')
      return state.version ? t('lc.runtime.comfyUpdated', { version: `v${state.version}` }) : t('lc.runtime.comfyDone')
    case 'cancelled': return t('lc.runtime.comfyCancelled')
    case 'failed':
      return state.mode === 'install'
        ? t('lc.runtime.comfyInstallFailed', { reason: state.error || state.status || '' })
        : t('lc.runtime.comfyFailed', { reason: state.error || state.status || '' })
    default: return state.status || ''
  }
}

/** 把 Ollama 拉取进度转成 LLM 面板通用的下载进度。 */
function pullProgressOf(pull: { model: string; status: string; completed: number; total: number } | null, model: string) {
  if (!pull || pull.model !== model) return null
  return {
    percent: pull.total > 0 ? Math.floor((pull.completed / pull.total) * 100) : null,
    status: pull.status,
  }
}

/** 能力对应的运行时中文名（能力键前缀固定，映射与服务端 RUNTIME_LABELS 一致）。 */
function runtimeLabelOf(capabilityKey: string): string {
  if (capabilityKey.includes('funasr')) return 'FunASR'
  if (capabilityKey.includes('lightx2v')) return 'LightX2V'
  if (capabilityKey.includes('vectcut')) return 'VectCutAPI'
  if (capabilityKey.includes('comfy')) return 'ComfyUI'
  return 'Ollama'
}

/** 键值对：名称灰字，值可取等宽字体（路径、标识）。 */
function KV({ label, value, mono = false }: { label: string; value: string; mono?: boolean }): ReactElement {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <span style={muted}>{label}</span>
      <span style={{ fontSize: 13, wordBreak: 'break-all', ...(mono ? { fontFamily: 'monospace' } : {}) }}>{value || '—'}</span>
    </div>
  )
}

/** 字节数转成带单位的人类可读文本。 */
function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** 徽标语气：成功、危险（异常）、中性（未运行/可选）。 */
type Tone = 'success' | 'danger' | 'neutral'

const TONE_STYLE: Record<Tone, CSSProperties> = {
  success: { color: 'var(--dsw-alias-state-success-primary,#15803d)', background: 'var(--dsw-alias-state-success-bg,#ecfdf5)' },
  danger: { color: 'var(--dsw-alias-state-error-primary,#b42318)', background: 'var(--dsw-alias-state-error-bg,#fff6f5)' },
  neutral: { color: 'var(--dsw-alias-label-tertiary,#6b7280)', background: 'var(--dsw-alias-bg-layer-3,#f3f4f6)' },
}

function badge(online: boolean, onText: string, offText: string, offTone: Tone = 'neutral'): ReactElement {
  const tone: Tone = online ? 'success' : offTone
  return (
    <span style={{ fontSize: 12, padding: '1px 8px', borderRadius: 999, ...TONE_STYLE[tone] }}>
      {online ? onText : offText}
    </span>
  )
}

/**
 * 渲染「本地算力」设置卡。
 * @param props - locale 面；`aiToggle` 是由基座注入面构造的「AI 处理」按钮（设置卡里不传）。
 * @returns 卡片内容。
 */
export function LocalComputeCard({ t, aiToggle, onOpenApiSettings }: {
  t: TranslateLocal
  aiToggle?: ReactElement
  /** 打开「应用与基础设置 → API 与平台连接」；未提供时退回旧路由。 */
  onOpenApiSettings?: () => void
}): ReactElement {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  /** 已安装模型与待安装模型名。 */
  const [models, setModels] = useState<Array<{ name: string; sizeBytes?: number }>>([])
  /** 本机诊断：端口、存储与日志，按需刷新。 */
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null)
  /** 自定义节点安装表单。 */
  const [nodeForm, setNodeForm] = useState({ repoUrl: '', name: '' })
  /** ComfyUI 安装目录：自定义节点安装需要它；空串表示未配置。 */
  const [comfyuiDir, setComfyuiDir] = useState('')
  /** 模型下载进度与最近任务。 */
  const [pull, setPull] = useState<{ model: string; status: string; completed: number; total: number } | null>(null)
  const [modelDownloads, setModelDownloads] = useState<Record<string, ModelDownloadState>>({})
  const modelDownloadsRef = useRef<Record<string, ModelDownloadState>>({})
  /** ComfyUI 更新进度与 GitHub 版本检查结果。 */
  const [comfyUpdate, setComfyUpdate] = useState<ComfyUpdateState | null>(null)
  const comfyUpdateRef = useRef<ComfyUpdateState | null>(null)
  const [comfyUpdateCheck, setComfyUpdateCheck] = useState<ComfyUpdateCheckState | null>(null)
  /** ComfyUI 来源配置（内置/已有）与探测结果；草稿与已保存状态分开放，便于用户先检测再保存。 */
  const [comfySettings, setComfySettings] = useState<ComfySettingsState>({
    mode: 'bundled', url: 'http://127.0.0.1:8188', dir: '', detected: null,
  })
  const [comfyDraft, setComfyDraft] = useState<{ mode: 'bundled' | 'external'; url: string; dir: string }>({
    mode: 'bundled', url: 'http://127.0.0.1:8188', dir: '',
  })
  const [comfySettingsBusy, setComfySettingsBusy] = useState('')
  const [comfySettingsNote, setComfySettingsNote] = useState('')
  const [comfySettingsFailed, setComfySettingsFailed] = useState(false)
  /** 共享算力 CLI：状态、选中能力、动作忙碌标记与收益/日志文本。 */
  const [cliStatus, setCliStatus] = useState<AipddCliView | null>(null)
  const [cliBusy, setCliBusy] = useState('')
  const [cliSelected, setCliSelected] = useState('funasr')
  /** 接单总闸：打开即启动所选能力接单，关闭即停止。 */
  const [cliAccepting, setCliAccepting] = useState(false)
  const [cliEarningsText, setCliEarningsText] = useState('')
  const [cliLogsText, setCliLogsText] = useState('')
  /** 唯一一处 AIPDD API Key 输入（外层合并卡片）。 */
  const [aipddKeyDraft, setAipddKeyDraft] = useState('')
  /** 能力表「检测」中的行与最近一次检测结果。 */
  const [checkingKey, setCheckingKey] = useState('')
  const [checkResult, setCheckResult] = useState<{ key: string; label: string; ok: boolean; detail: string } | null>(null)
  const [tasks, setTasks] = useState<Array<{ taskId: string; kind: string; phase: string; at: string; elapsedMs: number }>>([])

  /** 调一个控制面动作并返回任意 JSON 响应。 */
  const control = useCallback(async (action: string, payload: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const response = await fetch(CONTROL, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...payload }),
    })
    const body = (await response.json().catch((): null => null)) as Record<string, unknown> | null
    if (!response.ok) throw new Error(typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`)
    return body ?? {}
  }, [])

  /** 检查 GitHub 最新 ComfyUI 版本。 */
  const refreshComfyUpdateCheck = useCallback(async (force = false): Promise<void> => {
    try {
      const result = await control('comfyuiUpdateCheck', { force })
      setComfyUpdateCheck(result as unknown as ComfyUpdateCheckState)
    } catch (error) {
      // 版本检查失败不阻断面板；保留错误信息在控制台。
      void error
    }
  }, [control])

  /** 读取 ComfyUI 来源配置与已有安装探测结果；同时填充草稿。 */
  const loadComfySettings = useCallback(async (populateDraft = true): Promise<void> => {
    try {
      const result = await control('comfyuiSettings')
      const next = parseComfySettings(result)
      setComfySettings(next)
      if (populateDraft) setComfyDraft({ mode: next.mode, url: next.url, dir: next.dir })
    } catch (error) {
      // 配置读取失败不阻断其他卡片；界面保留内置默认值。
      void error
    }
  }, [control])

  /** 检测已有 ComfyUI：可传入当前草稿目录做预览检测，并回填找到的地址与目录。 */
  const detectComfySettings = useCallback(async (dirHint?: string): Promise<void> => {
    if (comfySettingsBusy !== '') return
    setComfySettingsBusy('detect')
    setComfySettingsNote('')
    setComfySettingsFailed(false)
    try {
      const payload = dirHint && dirHint.trim() ? { dir: dirHint.trim() } : {}
      const result = await control('comfyuiDetect', payload)
      const next = parseComfySettings(result)
      setComfySettings(next)
      setComfyDraft(previous => ({
        mode: previous.mode,
        url: next.detected?.url || next.url || previous.url,
        dir: next.detected?.dir || next.dir || previous.dir,
      }))
      setComfySettingsNote(next.detected
        ? t('lc.comfy.detectedNote', { dir: next.detected.dir })
        : next.error || t('lc.comfy.notDetectedNote'))
      setComfySettingsFailed(!next.detected && Boolean(next.error))
    } catch (error) {
      setComfySettingsNote(error instanceof Error ? error.message : String(error))
      setComfySettingsFailed(true)
    } finally {
      setComfySettingsBusy('')
    }
  }, [comfySettingsBusy, control, t])

  /** 保存 ComfyUI 来源配置并刷新快照。 */
  const saveComfySettings = useCallback(async (): Promise<void> => {
    if (comfySettingsBusy !== '') return
    setComfySettingsBusy('save')
    setComfySettingsNote('')
    setComfySettingsFailed(false)
    try {
      const result = await control('saveComfyuiSettings', comfyDraft)
      const next = parseComfySettings(result)
      setComfySettings(next)
      setComfyDraft({ mode: next.mode, url: next.url, dir: next.dir })
      setComfySettingsNote(next.error || t('lc.comfy.saved'))
      setComfySettingsFailed(Boolean(next.error))
      try {
        setSnapshot(await request('refresh'))
        setRefreshedAt(new Date().toLocaleTimeString())
      } catch (error) {
        setMessage(error instanceof Error ? error.message : String(error))
      }
      await loadComfySettings(true)
      await control('comfyuiDir')
        .then((comfyDir) => { setComfyuiDir(typeof comfyDir.dir === 'string' ? comfyDir.dir : '') })
        .catch(() => undefined)
      if (next.mode === 'bundled') await refreshComfyUpdateCheck(true)
    } catch (error) {
      setComfySettingsNote(error instanceof Error ? error.message : String(error))
      setComfySettingsFailed(true)
    } finally {
      setComfySettingsBusy('')
    }
  }, [comfySettingsBusy, comfyDraft, control, loadComfySettings, refreshComfyUpdateCheck, t])

  /** 读取 CLI 状态；失败时把原因写进面板而不是静默。 */
  const loadCliStatus = useCallback(async (force = false): Promise<void> => {
    try {
      const raw = await control('aipddCliStatus', force ? { force: true } : {})
      const capabilities = Array.isArray(raw.capabilities)
        ? (raw.capabilities as Array<Record<string, unknown>>).map(item => ({
            capability: typeof item.capability === 'string' ? item.capability : '',
            taskType: typeof item.taskType === 'string' ? item.taskType : '',
            executor: typeof item.executor === 'string' ? item.executor : '',
            localReady: item.localReady === true,
            localCode: typeof item.localCode === 'string' ? item.localCode : '',
            localMessage: typeof item.localMessage === 'string' ? item.localMessage : '',
            trialId: typeof item.trialId === 'string' ? item.trialId : null,
          })).filter(item => item.capability)
        : []
      setCliStatus({
        available: raw.available === true,
        reason: typeof raw.reason === 'string' ? raw.reason : '',
        version: typeof raw.version === 'string' ? raw.version : '',
        platform: typeof raw.platform === 'string' ? raw.platform : '',
        loggedIn: raw.loggedIn === true,
        running: raw.running === true,
        processStatus: typeof raw.processStatus === 'string' ? raw.processStatus : '',
        error: typeof raw.error === 'string' ? raw.error : '',
        capabilities,
        dataDir: typeof raw.dataDir === 'string' ? raw.dataDir : '',
      })
      if (capabilities.length > 0) {
        setCliSelected(previous => capabilities.some(item => item.capability === previous) ? previous : capabilities[0]?.capability ?? previous)
      }
    } catch (error) {
      setCliStatus(previous => previous ?? {
        available: false, reason: error instanceof Error ? error.message : String(error), version: '', platform: '',
        loggedIn: false, running: false, processStatus: '', error: '', capabilities: [], dataDir: '',
      })
    }
  }, [control])

  /** 执行一个 CLI 动作并刷新状态；失败会抛出，调用方决定是否吞掉。 */
  const runCli = useCallback(async (action: string, payload: Record<string, unknown> = {}): Promise<void> => {
    if (cliBusy !== '') return
    setCliBusy(action)
    setMessage('')
    try {
      const result = await control(action, payload)
      if (action === 'aipddCliEarnings') {
        const earnings = result.earnings && typeof result.earnings === 'object' ? result.earnings : null
        setCliEarningsText(earnings ? JSON.stringify(earnings, null, 2) : t('lc.cli.noEarnings'))
      }
      if (action === 'aipddCliLogs') {
        const logs = result.logs && typeof result.logs === 'object' ? result.logs : null
        setCliLogsText(logs ? JSON.stringify(logs, null, 2) : t('lc.cli.noLogs'))
      }
      await loadCliStatus(true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
      await loadCliStatus(true)
      throw error
    } finally {
      setCliBusy('')
    }
  }, [cliBusy, control, loadCliStatus, t])

  /** 触发 CLI 动作并吞掉错误：错误已写进卡片内的提示。 */
  const fireCli = useCallback((action: string, payload: Record<string, unknown> = {}): void => {
    void runCli(action, payload).catch(() => undefined)
  }, [runCli])

  /** 有下载时读取进度，完成后刷新模型列表。 */
  const loadProgress = useCallback(async (): Promise<void> => {
    try {
      const result = await control('pullProgress')
      const progress = result.progress && typeof result.progress === 'object' ? result.progress as { model: string; status: string; completed: number; total: number } : null
      setPull((previous) => {
        if (previous && !progress) setTimeout(() => { void loadModels() }, 0)
        return progress
      })
      const recent = await control('recentTasks')
      setTasks(Array.isArray(recent.tasks) ? recent.tasks as typeof tasks : [])

      const downloadsResult = await control('modelDownloadStatus')
      const downloads = downloadsResult.downloads && typeof downloadsResult.downloads === 'object'
        ? downloadsResult.downloads as Record<string, ModelDownloadState>
        : {}
      const previousDownloads = modelDownloadsRef.current
      const hadActive = Object.values(previousDownloads).some(item => item.phase === 'downloading')
      const hasActive = Object.values(downloads).some(item => item.phase === 'downloading')
      modelDownloadsRef.current = downloads
      setModelDownloads(downloads)
      if (hadActive && !hasActive) {
        setTimeout(() => { void load(true); void loadModels() }, 0)
      }

      const comfyResult = await control('comfyuiUpdateStatus')
      const nextComfy = typeof comfyResult.phase === 'string' ? comfyResult as unknown as ComfyUpdateState : null
      const previousComfy = comfyUpdateRef.current
      comfyUpdateRef.current = nextComfy
      setComfyUpdate(nextComfy)
      if (nextComfy && previousComfy && nextComfy.phase !== previousComfy.phase
        && ['done', 'failed', 'cancelled'].includes(nextComfy.phase)) {
        setTimeout(() => {
          void load(true)
          void control('comfyuiUpdateCheck', { force: true })
            .then((check) => { setComfyUpdateCheck(check as unknown as ComfyUpdateCheckState) })
            .catch(() => undefined)
          void control('comfyuiDir')
            .then((comfyDir) => { setComfyuiDir(typeof comfyDir.dir === 'string' ? comfyDir.dir : '') })
            .catch(() => undefined)
        }, 0)
      }
      // 接单进程运行期间持续同步 CLI 状态（阶段、能力、错误），界面不只刷新一次。
      const cli = await control('aipddCliStatus')
      const capabilities = Array.isArray(cli.capabilities)
        ? (cli.capabilities as Array<Record<string, unknown>>).map(item => ({
            capability: typeof item.capability === 'string' ? item.capability : '',
            taskType: typeof item.taskType === 'string' ? item.taskType : '',
            executor: typeof item.executor === 'string' ? item.executor : '',
            localReady: item.localReady === true,
            localCode: typeof item.localCode === 'string' ? item.localCode : '',
            localMessage: typeof item.localMessage === 'string' ? item.localMessage : '',
            trialId: typeof item.trialId === 'string' ? item.trialId : null,
          })).filter(item => item.capability)
        : []
      setCliStatus({
        available: cli.available === true,
        reason: typeof cli.reason === 'string' ? cli.reason : '',
        version: typeof cli.version === 'string' ? cli.version : '',
        platform: typeof cli.platform === 'string' ? cli.platform : '',
        loggedIn: cli.loggedIn === true,
        running: cli.running === true,
        processStatus: typeof cli.processStatus === 'string' ? cli.processStatus : '',
        error: typeof cli.error === 'string' ? cli.error : '',
        capabilities,
        dataDir: typeof cli.dataDir === 'string' ? cli.dataDir : '',
      })
    } catch (error) {
      // 进度与任务只是展示：读失败不打扰用户，但保留在控制台便于排查。
      void error
    }
  }, [control])

  const loadDiagnostics = useCallback(async (): Promise<void> => {
    try {
      const [ports, storage, logs] = await Promise.all([
        control('ports'), control('storage'), control('logs', { maxLines: 50 }),
      ])
      setDiagnostics({
        ports: Array.isArray(ports.ports) ? ports.ports as Diagnostics['ports'] : [],
        storage: storage as unknown as Diagnostics['storage'],
        logs: Array.isArray(logs.lines) ? logs.lines.map(String) : [],
      })
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }, [control])

  const loadModels = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch(CONTROL, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'listModels' }),
      })
      const body = (await response.json().catch((): null => null)) as { models?: Array<{ name: string; sizeBytes?: number }>; error?: string } | null
      if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`)
      setModels(body?.models ?? [])
    } catch (error) {
      // Ollama 未运行时列不出模型：清空列表并提示，不阻断其他卡片。
      setModels([])
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }, [])

  /** 能力表筛选：当前适配器页签、只显示达标、行级接单开关、展开的详情。 */
  const [activeAdapter, setActiveAdapter] = useState<AdapterTab>('comfyui')
  const [onlySatisfied, setOnlySatisfied] = useState(false)
  const [rowAccept, setRowAccept] = useState<Record<string, boolean>>({})
  const [detailKey, setDetailKey] = useState('')
  /** LLM 页签下的模型详情与安装对话框：与能力表共用 Ollama 模型列表。 */
  const [llmDetail, setLlmDetail] = useState('')
  const [llmServed, setLlmServed] = useState<Record<string, boolean>>({})
  const [llmInstall, setLlmInstall] = useState('')

  /** 展开的详情行。 */
  const detail = snapshot?.capabilities.find(item => item.capability.key === detailKey)

  /** 详情抽屉的数据：把快照里的能力行映射成抽屉契约，缺失字段交给抽屉显示占位。 */
  const detailRow: DetailRow | null = detail ? (() => {
    const adapter = adapterOfKey(detail.capability.key)
    const runtime = snapshot?.runtimes.find(item => runtimeLabelOf(detail.capability.key) === (item.runtime === 'ollama' ? 'Ollama' : 'ComfyUI'))
    // LLM 的模型依赖来自本机已安装的 Ollama 模型；其余能力来自目录里的静态依赖与实际检查状态。
    const detailModels: DetailModel[] = adapter === 'llm'
      ? models.map(model => ({
        key: `ollama:${model.name}`, name: model.name, type: 'llm', format: 'ollama',
        status: 'satisfied', missing: false,
      }))
      : (detail.capability.models ?? []).map((model) => {
        const download = modelDownloads[model.id]
        const downloading = download?.phase === 'downloading'
        const failed = download?.phase === 'failed'
        const baseStatus = model.status ?? 'missing'
        const status = downloading ? 'downloading' : failed ? 'failed' : baseStatus
        return {
          key: model.id, name: model.name, type: model.type, format: model.format,
          status,
          missing: baseStatus !== 'satisfied' && !downloading,
          ...(downloading ? {
            downloading: true,
            progress: download.percent ?? null,
            progressText: download.status,
          } : {}),
          ...(failed && download.error ? { error: download.error } : {}),
        }
      })
    const policy = detail.capability.retryPolicy
    return {
      key: detail.capability.key,
      adapterCode: adapter === 'comfyui' ? 'comfyui' : adapter,
      name: detail.capability.label,
      description: detail.capability.description || detail.reason || null,
      code: detail.capability.key,
      status: detail.available ? 'ready' : 'blocked',
      statusText: detail.available ? t('lc.caps.stateReady') : t('lc.caps.stateBlocked'),
      serviceLabel: runtimeLabelOf(detail.capability.key),
      serviceAddress: runtime?.probe.url ?? null,
      runtimeStatus: runtime ? (runtime.probe.online ? t('lc.runtime.online') : t('lc.runtime.offline')) : null,
      taskKind: (detail.capability.kinds ?? []).join('、'),
      hasRuntimeView: true,
      serviceHealthy: runtime ? runtime.probe.online : null,
      capabilitiesHealthy: detail.available,
      blockers: detail.available ? [] : (detail.reason ? [detail.reason] : [t('lc.caps.stateBlocked')]),
      models: detailModels,
      ...(policy?.maxRetries !== undefined ? { maxRetries: policy.maxRetries } : {}),
      ...(policy?.leaseSeconds !== undefined ? { leaseSeconds: policy.leaseSeconds } : {}),
      ...(policy?.executionTimeoutSecs !== undefined ? { executionTimeoutSecs: policy.executionTimeoutSecs } : {}),
    }
  })() : null

  /** 主面板分区页签：基础、算力配置、模型能力、接单日志。 */
  const [mainTab, setMainTab] = useState<'basics' | 'runtimes' | 'capabilities' | 'accepting'>('basics')
  /** 最近一次成功刷新的时间：让用户知道数据是否新鲜。 */
  const [refreshedAt, setRefreshedAt] = useState<string>('')

  const load = useCallback(async (force = false): Promise<void> => {
    try {
      setSnapshot(await request(force ? 'refresh' : undefined))
      setRefreshedAt(new Date().toLocaleTimeString())
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }, [])

  useEffect(() => {
    void load()
    void loadModels()
    void loadDiagnostics()
    void loadComfySettings(true)
    void loadCliStatus(false)
    void refreshComfyUpdateCheck(false)
    void control('comfyuiDir')
      .then((result) => { setComfyuiDir(typeof result.dir === 'string' ? result.dir : '') })
      .catch(() => { setComfyuiDir('') })
    // 面板打开期间定时刷新；卸载时清除，避免离开页面后继续请求。
    const timer = setInterval(() => { void load() }, AUTO_REFRESH_MS)
    // 进度与任务更新更快，单独用短间隔轮询。
    const progressTimer = setInterval(() => { void loadProgress() }, 1_000)
    return () => { clearInterval(timer); clearInterval(progressTimer) }
  }, [load, loadModels, loadDiagnostics, loadProgress, loadComfySettings, loadCliStatus, refreshComfyUpdateCheck])

  const run = async (action: string, payload: Record<string, unknown> = {}): Promise<void> => {
    if (busy) return
    setBusy(action)
    setMessage('')
    try {
      await request(action, payload)
      await load(true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy('')
    }
  }

  /** 启动 ComfyUI 环境首次安装。 */
  const startComfyInstall = async (): Promise<void> => {
    if (busy) return
    setBusy('comfyuiInstall')
    setMessage('')
    try {
      const result = await control('comfyuiInstall')
      if (typeof result.phase === 'string') {
        const next = result as unknown as ComfyUpdateState
        comfyUpdateRef.current = next
        setComfyUpdate(next)
      }
      await refreshComfyUpdateCheck(false)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy('')
    }
  }

  /** 启动 ComfyUI 源码后台更新并立即显示初始进度。 */
  const startComfyUpdate = async (): Promise<void> => {
    if (busy) return
    setBusy('comfyuiUpdate')
    setMessage('')
    try {
      const result = await control('comfyuiUpdate')
      if (typeof result.phase === 'string') {
        const next = result as unknown as ComfyUpdateState
        comfyUpdateRef.current = next
        setComfyUpdate(next)
      }
      await refreshComfyUpdateCheck(true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy('')
    }
  }

  /** 启动由共享算力托管的 ComfyUI 源码服务。 */
  const startManagedComfyUI = async (): Promise<void> => {
    if (busy) return
    setBusy('startComfyUI')
    setMessage('')
    try {
      await control('startComfyUI')
      await load(true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy('')
    }
  }

  /** 下载一个能力模型；进度由轮询更新到详情抽屉。 */
  const downloadModel = async (modelId: string): Promise<void> => {
    setMessage('')
    try {
      const result = await control('downloadModel', { modelId })
      const progress = result.progress && typeof result.progress === 'object'
        ? result.progress as unknown as ModelDownloadState
        : null
      if (progress && typeof progress.modelId === 'string') {
        const next = { ...modelDownloadsRef.current, [progress.modelId]: progress }
        modelDownloadsRef.current = next
        setModelDownloads(next)
      }
      await load(true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }

  /** 检测一项能力并显示结果。 */
  const checkCapability = async (key: string): Promise<void> => {
    if (busy) return
    const label = snapshot?.capabilities.find(item => item.capability.key === key)?.capability.label ?? key
    setBusy('checkCapability')
    setCheckingKey(key)
    setMessage('')
    try {
      const result = await control('checkCapability', { key })
      setCheckResult({
        key,
        label: typeof result.label === 'string' ? result.label : label,
        ok: result.ok === true,
        detail: typeof result.detail === 'string' ? result.detail : '',
      })
      await load(true)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      setCheckResult({ key, label, ok: false, detail })
      setMessage(detail)
    } finally {
      setCheckingKey('')
      setBusy('')
    }
  }

  /// LLM 行数据：已安装的 Ollama 模型 + 配置的默认模型（未安装时显示为可安装）。
  const ollamaOnline = snapshot?.runtimes.find(item => item.runtime === 'ollama')?.probe.online === true
  const llmCatalog: Array<{ name: string; sizeBytes?: number }> = [...models]
  const defaultModel = snapshot?.defaultModel?.trim() ?? ''
  if (defaultModel && !llmCatalog.some(model => model.name === defaultModel)) {
    llmCatalog.unshift({ name: defaultModel })
  }
  const llmModels = llmCatalog.map((model) => {
    const installed = models.some(item => item.name === model.name)
    const served = Boolean(llmServed[model.name]) && installed
    const status: LlmRowStatus = !ollamaOnline ? 'blocked' : !installed ? 'blocked' : served ? 'accepting' : 'ready'
    const localState: LlmLocalState = installed ? 'ready' : 'not_downloaded'
    const blockers: string[] = []
    if (!ollamaOnline) blockers.push('ollamaNotRunning')
    if (!installed) blockers.push('modelNotReady')
    return {
      model: { fullName: model.name, localState, totalSize: model.sizeBytes ?? null },
      served, status, blockers,
    }
  })
  /** 当前打开的 LLM 模型（详情抽屉 / 安装对话框共用）。 */
  const llmCurrent = llmModels.find(item => item.model.fullName === (llmDetail || llmInstall)) ?? null


  /** 汇总：在线运行时数、可用能力数，用于页头概览与状态条。 */
  const summary = useMemo(() => {
    const online = snapshot?.runtimes.filter(item => item.probe.online).length ?? 0
    const total = snapshot?.runtimes.length ?? 0
    const caps = snapshot?.capabilities.filter(item => item.available).length ?? 0
    return { online, total, caps }
  }, [snapshot])


  const runtimeCard = (rowItem: RuntimeRow): ReactElement => {
    const label = rowItem.runtime === 'ollama' ? t('lc.ollama') : t('lc.comfyui')
    const isComfy = rowItem.runtime === 'comfyui'
    const comfyActive = isComfy && comfyUpdate !== null && comfyUpdate.phase !== 'idle'
      && !['done', 'failed', 'cancelled'].includes(comfyUpdate.phase)
    const localVersion = snapshot?.comfyui?.version || rowItem.version || ''
    const latestVersion = comfyUpdateCheck?.latestVersion ?? ''
    const updateAvailable = comfyUpdateCheck?.updateAvailable === true
    const envInstalled = snapshot?.comfyui?.environment?.installed === true
    const externalMode = isComfy && comfySettings.mode === 'external'
    const externalDir = comfySettings.dir || comfySettings.detected?.dir || ''
    const externalVersion = comfySettings.detected?.version || rowItem.version || localVersion
    const comfyActionDisabled = comfyActive || busy !== ''
      || (envInstalled && !updateAvailable)
    const externalLaunchable = comfySettings.detected?.launchable === true
    const comfyStartDisabled = externalMode
      ? rowItem.probe.online || busy !== '' || comfyActive || !externalLaunchable
      : !envInstalled || rowItem.probe.online || busy !== '' || comfyActive
    return (
      <div style={{ ...card, gap: 6 }} key={rowItem.runtime}>
        <div style={row}>
          <strong style={{ fontSize: 14 }}>{label}</strong>
          {badge(rowItem.probe.online, t('lc.runtime.online'), t('lc.runtime.offline'))}
          {rowItem.managed ? badge(true, t('lc.runtime.managed'), '') : null}
          {externalMode ? badge(true, t('lc.comfy.modeExternal'), '') : null}
        </div>
        <div style={muted}>{t('lc.runtime.url')}：{rowItem.probe.url}</div>
        {isComfy ? (
          <div style={muted} data-role="comfyui-version">
            {externalMode ? (
              <>
                {t('lc.comfy.externalVersion', { version: externalVersion ? `v${externalVersion}` : t('lc.comfy.versionUnknown') })}
                {externalDir ? ` · ${externalDir}` : ''}
              </>
            ) : (
              <>
                {t('lc.runtime.comfyVersion')}：{localVersion ? `v${localVersion}` : t('lc.runtime.comfyNotInstalled')}
                {latestVersion ? ` · ${t('lc.runtime.comfyLatest')} v${latestVersion}` : ''}
                {comfyUpdateCheck?.error ? ` · ${t('lc.runtime.comfyUpdateFailed', { reason: comfyUpdateCheck.error })}` : null}
              </>
            )}
          </div>
        ) : null}
        {rowItem.probe.detail ? <div style={muted}>{t('lc.runtime.detail')}：{rowItem.probe.detail}</div> : null}
        {!rowItem.probe.online ? <div style={muted}>{t('lc.runtime.missing')}</div> : null}
        {isComfy ? (
          <>
            <div style={row}>
              {!externalMode ? (
                <button
                  type="button"
                  data-comfy-action={envInstalled ? 'update' : 'install'}
                  style={{
                    ...button,
                    ...(comfyActionDisabled ? { opacity: 0.55, cursor: 'not-allowed' } : {}),
                  }}
                  disabled={comfyActionDisabled}
                  title={!envInstalled
                    ? t('lc.runtime.comfyInstallHint')
                    : !comfyUpdateCheck
                      ? t('lc.runtime.comfyUpdateChecking')
                      : updateAvailable
                        ? t('lc.runtime.updateAvailable', { version: `v${latestVersion}` })
                        : comfyUpdateCheck.error || t('lc.runtime.upToDate')}
                  onClick={() => {
                    if (envInstalled) void startComfyUpdate()
                    else void startComfyInstall()
                  }}
                >{comfyActive
                    ? (comfyUpdate.mode === 'install' ? t('lc.runtime.installing') : t('lc.runtime.updating'))
                    : envInstalled ? t('lc.runtime.update') : t('lc.runtime.comfyInstall')}</button>
              ) : null}
              {rowItem.managed ? (
                <button type="button" style={button} disabled={busy !== '' || comfyActive} onClick={() => { void run('stopRuntime', { runtime: 'comfyui' }) }}>
                  {busy === 'stopRuntime' ? t('lc.runtime.stopping') : t('lc.runtime.stop')}
                </button>
              ) : (
                <button
                  type="button"
                  data-comfy-action="start"
                  style={{
                    ...button,
                    ...(comfyStartDisabled ? { opacity: 0.55, cursor: 'not-allowed' } : {}),
                  }}
                  disabled={comfyStartDisabled}
                  title={externalMode
                    ? (rowItem.probe.online
                      ? t('lc.runtime.online')
                      : !externalLaunchable ? t('lc.comfy.configureRequired') : t('lc.comfy.startExternalHint'))
                    : !envInstalled ? t('lc.runtime.comfyInstallHint') : undefined}
                  onClick={() => { void startManagedComfyUI() }}
                >{busy === 'startComfyUI' ? t('lc.runtime.starting') : t('lc.runtime.start')}</button>
              )}
            </div>
            {externalMode ? (
              !rowItem.probe.online
                ? <div style={muted}>{!externalLaunchable ? t('lc.comfy.configureRequired') : t('lc.comfy.startExternalHint')}</div>
                : null
            ) : !envInstalled ? <div style={muted}>{t('lc.runtime.comfyInstallHint')}</div> : null}
            {!externalMode && comfyUpdate && comfyUpdate.phase !== 'idle' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-comfy-setup={comfyUpdate.phase}>
                <ProgressBar
                  percent={comfyUpdate.phase === 'downloading' ? (comfyUpdate.percent ?? null)
                    : comfyUpdate.phase === 'done' ? 100
                      : typeof comfyUpdate.percent === 'number' ? comfyUpdate.percent : null}
                  label={`${label} ${comfyUpdate.mode === 'install' || !envInstalled ? t('lc.runtime.installProgress') : t('lc.runtime.updateProgress')}`}
                />
                <div style={comfyUpdate.phase === 'failed' ? errorText : muted}>
                  {comfyUpdateText(comfyUpdate, t)}
                </div>
                {comfyUpdate.source ? (
                  <div style={muted}>{t('lc.runtime.comfySource', { source: comfyUpdate.source })}</div>
                ) : null}
              </div>
            ) : null}
          </>
        ) : (
          <>
            <div style={row}>
              {rowItem.managed ? (
                <button type="button" style={button} disabled={busy !== ''} onClick={() => { void run('stopRuntime', { runtime: rowItem.runtime }) }}>
                  {busy === 'stopRuntime' ? t('lc.runtime.stopping') : t('lc.runtime.stop')}
                </button>
              ) : rowItem.probe.online ? null : !rowItem.installed && INSTALLABLE[rowItem.runtime] ? (
                <button
                  type="button" style={button} disabled={busy !== ''}
                  onClick={() => {
                    if (!window.confirm(t('lc.runtime.installConfirm', { name: label }))) return
                    void run('installComponent', { id: INSTALLABLE[rowItem.runtime] })
                  }}
                >{busy === 'installComponent' ? t('lc.runtime.installing') : t('lc.runtime.install')}</button>
              ) : (
                <button
                  type="button" style={button} disabled={busy !== ''}
                  onClick={() => { void run('startRuntime', { runtime: rowItem.runtime, executable: '' }) }}
                >{busy === 'startRuntime' ? t('lc.runtime.starting') : t('lc.runtime.start')}</button>
              )}
            </div>
            {!rowItem.probe.online ? (
              <div style={muted}>{rowItem.installed ? t('lc.runtime.installedStartHint') : t('lc.runtime.installHint')}</div>
            ) : null}
          </>
        )}
      </div>
    )
  }

  return (
    // 面板占满宿主给的主面板区域，自己负责滚动：外层固定高度并裁切，
    // 内层滚动容器承载全部卡片，最下方的卡片才能滚到。
    <div
      data-ai-surface="local-compute"
      style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0, overflow: 'hidden' }}
    >
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', scrollbarGutter: 'stable' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 920, padding: '16px 20px 32px', boxSizing: 'border-box' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: 17, fontWeight: 600, letterSpacing: '-.01em' }}>{t('nav.localCompute')}</h2>
              {aiToggle}
            </div>
            <p style={{ margin: '6px 0 0', fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#6b7280)' }}>{t('lc.hint')}</p>
            <div style={{ ...row, marginTop: 8 }}>
              <span style={{ ...muted, display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                <span style={{ width: 7, height: 7, borderRadius: 999, background: snapshot ? 'var(--dsw-alias-state-success-primary,#2ba471)' : 'var(--dsw-alias-state-warn-primary,#e6a23c)' }} />
                {refreshedAt ? t('lc.fresh', { time: refreshedAt }) : t('lc.skeleton')}
              </span>
            </div>
          </div>

          {/* 分区页签：按用户任务组织，而不是把所有卡片堆在一条长页面上。 */}
          <div role="tablist" aria-label={t('lc.tabs.label')} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', borderBottom: '1px solid var(--dsw-alias-border-l1,#eef1f5)', paddingBottom: 8 }}>
            {([
              ['basics', 'lc.tabs.basics'],
              ['runtimes', 'lc.tabs.runtimes'],
              ['capabilities', 'lc.tabs.capabilities'],
              ['accepting', 'lc.tabs.accepting'],
            ] as const).map(([value, key]) => {
              const active = mainTab === value
              return (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-main-tab={value}
                  style={{
                    ...button,
                    borderColor: active ? 'var(--dsw-alias-state-info-primary,#2563eb)' : undefined,
                    background: active ? 'var(--dsw-alias-state-info-bg,#eff6ff)' : button.background,
                    fontWeight: active ? 600 : 500,
                  }}
                  onClick={() => { setMainTab(value) }}
                >{t(key)}</button>
              )
            })}
          </div>

          {mainTab === 'basics' ? (
            <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
            {[
              { label: t('lc.summary.runtimes'), value: `${summary.online}/${summary.total}` },
              { label: t('lc.summary.caps'), value: String(summary.caps) },
              { label: t('lc.summary.accept'), value: snapshot?.session.accepting ? t('lc.accept.on') : t('lc.accept.off') },
            ].map(item => (
              <div key={item.label} style={{ ...card, gap: 2, padding: 12 }}>
                <span style={{ fontSize: 20, fontWeight: 760 }}>{item.value}</span>
                <span style={muted}>{item.label}</span>
              </div>
            ))}
          </div>

          <div style={card} data-role="aipdd-key-accepting">
            <div style={row}>
              <strong style={title}>{t('lc.key.title')} · {t('lc.cli.title')}</strong>
              {badge(Boolean(snapshot?.key.configured), t('lc.key.configured'), t('lc.key.missing'))}
            </div>
            {snapshot?.key.masked ? <div style={muted}>{t('lc.key.current')}：{snapshot.key.masked}</div> : null}
            <div style={muted}>{t('lc.key.share')}</div>
            {/* Key 只在这一处填写：登录成功后写入统一凭据，CLI 与设置-模型共用。 */}
            <div style={row}>
              <input
                aria-label={t('lc.cli.keyLabel')}
                style={{ ...inputStyle, flex: 1 }}
                type="password"
                autoComplete="off"
                value={aipddKeyDraft}
                placeholder={t('lc.cli.keyPlaceholder')}
                onChange={(event) => { setAipddKeyDraft(event.target.value) }}
              />
              <button
                type="button"
                style={button}
                disabled={busy !== '' || cliBusy !== ''}
                onClick={() => { fireCli('aipddCliLogin', aipddKeyDraft.trim() ? { key: aipddKeyDraft.trim() } : {}) }}
              >{cliBusy === 'aipddCliLogin' ? t('lc.cli.loggingIn') : cliStatus?.loggedIn ? t('lc.cli.relogin') : t('lc.cli.login')}</button>
            </div>
            <div style={row}>
              <button type="button" style={button} onClick={() => {
                if (onOpenApiSettings) onOpenApiSettings()
                else window.location.hash = '#/settings/awbotdsh-api-link'
              }}>{t('lc.key.goSettings')}</button>
              <button type="button" style={button} onClick={() => { void load(true) }} disabled={busy !== ''}>{t('lc.refresh')}</button>
            </div>

            {/* 共享算力接单：执行、试单、状态、日志与收益都由随包 AIPDD CLI 负责，这里只做统一入口。 */}
            <AipddCliPanel
              status={cliStatus}
              busy={cliBusy}
              selected={cliSelected}
              accepting={cliAccepting}
              onAccepting={(next) => {
                // 先提交后端，成功后再切换开关；失败时保持关闭并就地显示错误。
                if (next && cliSelected) void runCli('aipddCliStart', { capability: cliSelected }).then(() => { setCliAccepting(true) }).catch(() => undefined)
                if (!next) void runCli('aipddCliStop').then(() => { setCliAccepting(false) }).catch(() => undefined)
              }}
              onSelect={setCliSelected}
              onTest={(capability) => { setCliSelected(capability); fireCli('aipddCliTest', { capability }) }}
              onStart={(capability) => { setCliSelected(capability); fireCli('aipddCliStart', { capability }) }}
              onStop={() => { setCliAccepting(false); fireCli('aipddCliStop') }}
              onEarnings={() => { fireCli('aipddCliEarnings') }}
              onLogs={() => { fireCli('aipddCliLogs') }}
              onRefresh={() => { void loadCliStatus(true) }}
              earningsText={cliEarningsText}
              logsText={cliLogsText}
              errorText={message}
              t={t as (key: string) => string}
            />
          </div>

          <div style={card}>
            <div style={row}>
              <strong style={title}>{t('lc.sidecar.title')}</strong>
              {badge(Boolean(snapshot?.sidecar.configured), t('lc.sidecar.installed'), t('lc.sidecar.notInstalled'), 'danger')}
              {snapshot?.sidecar.configured ? badge(snapshot.sidecar.running, t('lc.sidecar.running'), t('lc.sidecar.stopped')) : null}
            </div>
            <div style={muted}>{t('lc.sidecar.hint')}</div>
            {snapshot && !snapshot.sidecar.configured
              ? <div style={muted}>{t('lc.sidecar.missing', { reason: snapshot.sidecar.reason || t('lc.sidecar.missingDefault') })}</div>
              : null}
            {snapshot?.sidecar.devicePubKeyPrefix
              ? <div style={muted}>{t('lc.sidecar.pubKey')}：{snapshot.sidecar.devicePubKeyPrefix}…</div>
              : null}
            <div style={row}>
              {snapshot?.sidecar.running
                ? <button type="button" style={button} disabled={busy !== ''} onClick={() => { void run('sidecarStop') }}>{t('lc.sidecar.stop')}</button>
                : <button type="button" style={button} disabled={busy !== '' || !snapshot?.sidecar.configured} onClick={() => { void run('sidecarStart') }}>{t('lc.sidecar.start')}</button>}
            </div>
          </div>

          <div style={card}>
            <div style={row}>
              <strong style={title}>{t('lc.device.title')}</strong>
              {snapshot?.device.registeredId ? badge(true, t('lc.device.registered'), t('lc.key.missing')) : badge(false, t('lc.device.registered'), t('lc.device.notRegistered'))}
            </div>
            {snapshot ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 6 }}>
                <KV label={t('lc.device.name')} value={snapshot.device.name} />
                <KV label={t('lc.device.host')} value={`${snapshot.device.hostname} · ${snapshot.device.platform}/${snapshot.device.arch}`} />
                <KV label={t('lc.device.cpus')} value={String(snapshot.device.cpus)} />
                <KV label={t('lc.device.memory')} value={`${snapshot.device.memoryGB} GB`} />
                <KV label={t('lc.device.nodeId')} value={snapshot.device.nodeId} mono />
                <KV label={t('lc.device.machineCode')} value={snapshot.device.machineCode} mono />
              </div>
            ) : <div style={muted}>{t('lc.loading')}</div>}
            <div style={muted}>{t('lc.device.hint')}</div>
          </div>

          {/* 调用方式：让用户和 Agent 一眼看到本机算力怎么被使用。 */}
          <div style={card} data-role="invocation">
            <strong style={title}>{t('lc.invoke.title')}</strong>
            <div style={muted}>{t('lc.invoke.hint')}</div>
            {(['ollama', 'comfyui'] as const).map((runtime) => {
              const item = snapshot?.runtimes.find(row => row.runtime === runtime)
              return (
                <div key={runtime} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
                  <span style={{ ...muted, minWidth: 96 }}>{runtime === 'ollama' ? t('lc.invoke.ollama') : t('lc.invoke.comfyui')}</span>
                  <code style={{ fontSize: 12, wordBreak: 'break-all', fontFamily: 'monospace' }}>{item?.probe.url ?? '—'}</code>
                  {item ? badge(item.probe.online, t('lc.invoke.online'), t('lc.invoke.offline')) : null}
                </div>
              )
            })}
            <div style={muted}>{t('lc.invoke.comfyHint')}</div>
          </div>
            </>
          ) : null}

          {mainTab === 'runtimes' ? (
            <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12 }}>
            {snapshot
              ? snapshot.runtimes.map(runtimeCard)
              : [0, 1].map(index => (
                <div style={{ ...card, gap: 6, minHeight: 120, justifyContent: 'center', opacity: 0.6 }} key={index}>
                  <div style={{ height: 14, width: '40%', borderRadius: 6, background: 'var(--dsw-alias-bg-layer-3,#f3f4f6)' }} />
                  <div style={{ ...muted }}>{t('lc.skeleton')}</div>
                </div>
              ))}
          </div>

          {/* ComfyUI 配置：内置随包 ComfyUI 与用户已有 ComfyUI 之间切换，自动探测创作插件已保存的配置。 */}
          <div style={card} data-role="comfyui-settings">
            <div style={row}>
              <strong style={title}>{t('lc.comfy.settingsTitle')}</strong>
              {badge(comfySettings.mode === 'external', t('lc.comfy.modeExternal'), t('lc.comfy.modeBundled'))}
              <span style={muted}>{t('lc.comfy.currentMode', {
                mode: comfySettings.mode === 'external' ? t('lc.comfy.modeExternal') : t('lc.comfy.modeBundled'),
              })}</span>
            </div>
            <div style={muted}>{t('lc.comfy.settingsHint')}</div>
            <div style={row} role="group" aria-label={t('lc.comfy.modeLabel')}>
              {(['bundled', 'external'] as const).map((mode) => {
                const selected = comfyDraft.mode === mode
                return (
                  <button
                    key={mode}
                    type="button"
                    data-comfy-mode={mode}
                    aria-pressed={selected}
                    style={{
                      ...button,
                      borderColor: selected ? 'var(--dsw-alias-state-info-primary,#2563eb)' : undefined,
                      background: selected ? 'var(--dsw-alias-state-info-bg,#eff6ff)' : button.background,
                      fontWeight: selected ? 600 : undefined,
                    }}
                    onClick={() => { setComfyDraft(previous => ({ ...previous, mode })) }}
                  >{mode === 'bundled' ? t('lc.comfy.modeBundled') : t('lc.comfy.modeExternal')}</button>
                )
              })}
            </div>
            <div style={muted}>
              {comfyDraft.mode === 'bundled' ? t('lc.comfy.bundledHint') : t('lc.comfy.externalHint')}
            </div>
            {comfyDraft.mode === 'external' ? (
              <>
                <div style={row}>
                  <span style={{ ...muted, minWidth: 92 }}>{t('lc.comfy.urlLabel')}</span>
                  <input
                    aria-label={t('lc.comfy.urlLabel')}
                    style={inputStyle}
                    value={comfyDraft.url}
                    placeholder="http://127.0.0.1:8188"
                    onChange={(event) => {
                      const value = event.target.value
                      setComfyDraft(previous => ({ ...previous, url: value }))
                    }}
                  />
                </div>
                <div style={row}>
                  <span style={{ ...muted, minWidth: 92 }}>{t('lc.comfy.dirLabel')}</span>
                  <input
                    aria-label={t('lc.comfy.dirLabel')}
                    style={inputStyle}
                    value={comfyDraft.dir}
                    placeholder={comfySettings.detected?.dir || t('lc.comfy.dirPlaceholder')}
                    onChange={(event) => {
                      const value = event.target.value
                      setComfyDraft(previous => ({ ...previous, dir: value }))
                    }}
                  />
                  <button
                    type="button"
                    data-comfy-settings-action="detect"
                    style={button}
                    disabled={comfySettingsBusy !== ''}
                    onClick={() => { void detectComfySettings(comfyDraft.dir) }}
                  >{comfySettingsBusy === 'detect' ? t('lc.comfy.detecting') : t('lc.comfy.detect')}</button>
                </div>
                {comfySettings.detected ? (
                  <div style={successText} data-role="comfyui-detected">
                    {t('lc.comfy.detectedSummary', {
                      dir: comfySettings.detected.dir,
                      version: comfySettings.detected.version ? `v${comfySettings.detected.version}` : t('lc.comfy.versionUnknown'),
                      python: comfySettings.detected.python ? t('lc.comfy.pythonReady') : t('lc.comfy.pythonMissing'),
                    })}
                    {' · '}
                    {comfySettings.detected.launchable ? t('lc.comfy.launchReady') : t('lc.comfy.launchMissing')}
                    {' · '}
                    {comfySettings.detected.source === 'configured' ? t('lc.comfy.sourceConfigured') : t('lc.comfy.sourceMedia')}
                  </div>
                ) : (
                  <div style={muted}>{t('lc.comfy.notDetectedHint')}</div>
                )}
                {comfySettings.error ? <div style={muted} data-role="comfyui-settings-warning">{comfySettings.error}</div> : null}
              </>
            ) : null}
            {comfySettings.mode === 'bundled' && comfySettings.detected ? (
              <div style={row} data-role="comfyui-existing-suggestion">
                <span style={{ ...muted, flex: 1 }}>{t('lc.comfy.foundExisting', { dir: comfySettings.detected.dir })}</span>
                <button
                  type="button"
                  data-comfy-settings-action="useDetected"
                  style={button}
                  disabled={comfySettingsBusy !== ''}
                  onClick={() => {
                    const detected = comfySettings.detected
                    if (!detected) return
                    setComfyDraft({
                      mode: 'external',
                      url: detected.url || comfySettings.url || 'http://127.0.0.1:8188',
                      dir: detected.dir,
                    })
                    setComfySettingsNote(t('lc.comfy.useDetectedNote'))
                  }}
                >{t('lc.comfy.useDetected')}</button>
              </div>
            ) : null}
            <div style={row}>
              <button
                type="button"
                data-comfy-settings-action="save"
                style={button}
                disabled={comfySettingsBusy !== ''}
                onClick={() => { void saveComfySettings() }}
              >{comfySettingsBusy === 'save' ? t('lc.comfy.saving') : t('lc.comfy.save')}</button>
              <span style={muted}>{t('lc.comfy.saveHint')}</span>
            </div>
            {comfySettingsNote ? (
              <div style={comfySettingsFailed ? errorText : muted} data-role="comfyui-settings-note">{comfySettingsNote}</div>
            ) : null}
          </div>
            </>
          ) : null}

          {mainTab === 'capabilities' ? (
            <>
          {/* 接单总开关说明：明确告知用户开启共享算力接单后可以用本地算力赚取佣金。 */}
          <div
            style={{
              ...card, gap: 4,
              borderColor: 'var(--dsw-alias-state-success-border,#bbf7d0)',
              background: 'var(--dsw-alias-state-success-bg,#ecfdf5)',
            }}
          >
            <strong style={{ fontSize: 14 }}>{t('lc.accept.noticeTitle')}</strong>
            <div style={{ ...muted, lineHeight: 1.6 }}>{t('lc.accept.earnNotice')}</div>
          </div>

          {/* 接单面板：设备名 / 心跳 / 会话 / 开启共享算力接单开关 / 设备分与信誉分，复刻能力中心顶部面板。 */}
          <AcceptancePanel
            t={t as never}
            deviceName={snapshot?.device.name ?? '-'}
            lastHeartbeat={refreshedAt || '-'}
            heartbeatState={message ? 'failed' : busy === 'refresh' ? 'confirming' : 'ok'}
            sessionPhase={snapshot?.session.phase ?? 'closed'}
            sessionReason={snapshot?.session.reason ?? ''}
            accepting={snapshot?.session.accepting ?? false}
            acceptingBusy={busy !== ''}
            deviceScore={null}
            reputationScore={null}
            onToggleAccepting={(next) => { void run('setAccepting', { accepting: next }) }}
            onRefresh={() => { void load(true) }}
            refreshBusy={busy === 'refresh'}
          />
          <div style={muted}>{t('lc.accept.points')}</div>
            </>
          ) : null}

          {mainTab === 'accepting' ? (
            <>
          <div style={card}>
            <strong style={title}>{t('lc.tasks.title')}</strong>
            {tasks.length === 0 ? <div style={muted}>{t('lc.tasks.empty')}</div> : null}
            {tasks.slice(-8).reverse().map((task, index) => (
              <div style={muted} key={`${task.taskId}-${task.phase}-${index}`}>
                {new Date(task.at).toLocaleTimeString()} · {task.kind} · {
                  task.phase === 'started' ? t('lc.tasks.started') : task.phase === 'finished' ? t('lc.tasks.finished') : t('lc.tasks.failed')
                }{task.elapsedMs ? ` · ${(task.elapsedMs / 1000).toFixed(1)}s` : ''}
              </div>
            ))}
          </div>
            </>
          ) : null}

          {mainTab === 'capabilities' ? (
            <>
          <CapabilityFilterBar
            tabs={ADAPTER_TABS.map(tab => ({ value: tab, label: t(tabKey(tab)) }))}
            activeTab={activeAdapter}
            onTab={(value) => { setActiveAdapter(value as AdapterTab) }}
            onlySatisfied={onlySatisfied}
            onOnlySatisfied={setOnlySatisfied}
            t={t as (key: string) => string}
          />

          <div style={card}>
            <strong style={title}>{t('lc.caps.title')}</strong>
            <CapabilityTable
              items={(snapshot?.capabilities ?? []).map(item => ({
                key: item.capability.key, label: item.capability.label, code: item.capability.key,
                ...(item.capability.description ? { description: item.capability.description } : {}),
                available: item.available, reason: item.reason, kinds: item.capability.kinds ?? [],
                adapter: adapterOfKey(item.capability.key),
              }))}
              adapter={activeAdapter}
              onlySatisfied={onlySatisfied}
              t={t as (key: string) => string}
              loading={!snapshot}
              busy={busy !== ''}
              checkingKey={checkingKey}
              rowAccept={rowAccept}
              onToggleAccept={(key, value) => { setRowAccept(prev => ({ ...prev, [key]: value })) }}
              onDetail={(key) => { setDetailKey(key) }}
              onCheck={(key) => { void checkCapability(key) }}
              llmEmpty={llmModels.length === 0}
              renderLlmRows={() => llmModels.map((item, index) => (
                <LlmModelRow
                  key={item.model.fullName}
                  model={item.model} served={item.served} status={item.status} blockers={item.blockers}
                  last={index === llmModels.length - 1}
                  t={t as (key: string) => string}
                  onToggle={(value) => { setLlmServed(prev => ({ ...prev, [item.model.fullName]: value })) }}
                  onDetail={() => { setLlmDetail(item.model.fullName) }}
                  onInstall={() => { setLlmInstall(item.model.fullName) }}
                />
              ))}
            />
            {checkResult ? (
              <div
                data-role="capability-check-result"
                style={checkResult.ok ? successText : errorText}
              >
                {t(checkResult.ok ? 'lc.caps.checkPassed' : 'lc.caps.checkFailed')}：{checkResult.label}
                {checkResult.detail ? ` · ${checkResult.detail}` : ''}
              </div>
            ) : null}
            <CapabilityDetailDrawer
              open={detail !== undefined}
              onClose={() => { setDetailKey('') }}
              row={detailRow}
              t={t as (key: string) => string}
              onDownloadModel={(modelKey) => { void downloadModel(modelKey) }}
            />
            {/* LLM 页签的模型详情与安装对话框：与行数据同源，开关只看 Ollama 在线与用户意图。 */}
            <LlmDetailDrawer
              open={llmDetail !== ''}
              onClose={() => { setLlmDetail('') }}
              model={llmCurrent ? llmCurrent.model : null}
              t={t as (key: string) => string}
              served={llmCurrent?.served ?? false}
              status={llmCurrent?.status ?? 'disabled'}
              blockers={llmCurrent?.blockers ?? []}
              ollamaService={{ healthy: ollamaOnline }}
              downloadProgress={pullProgressOf(pull, llmDetail)}
              onInstall={() => { if (llmDetail !== '') { const target = llmDetail; setLlmDetail(''); setLlmInstall(target) } }}
            />
            <LlmInstallDialog
              open={llmInstall !== ''}
              model={llmCurrent ? llmCurrent.model : null}
              downloading={busy === 'pullModel' || (pull !== null && pull.model === llmInstall)}
              progress={pullProgressOf(pull, llmInstall)}
              t={t as (key: string) => string}
              onConfirm={() => {
                const name = llmInstall
                void run('pullModel', { model: name }).then(loadModels)
              }}
              onCancel={() => { setLlmInstall('') }}
            />
          </div>
            </>
          ) : null}

          {mainTab === 'accepting' ? (
            <>
          <div style={card}>
            <DiagnosticsCard
              ports={diagnostics?.ports ?? []}
              storage={diagnostics?.storage ?? null}
              logs={diagnostics?.logs ?? []}
              busy={busy !== ''}
              onRefresh={() => { void loadDiagnostics() }}
              onClearCache={() => {
                if (busy) return
                setBusy('clearCache')
                void control('clearCache')
                  .then((result) => {
                    const dirs = Array.isArray(result.cleared) ? result.cleared.join('、') : ''
                    const freed = typeof result.freedBytes === 'number' ? formatSize(result.freedBytes) : ''
                    setMessage(dirs ? t('lc.diag.cleared', { dirs, size: freed }) : t('lc.diag.nothing'))
                    return loadDiagnostics()
                  })
                  .catch((error: unknown) => { setMessage(error instanceof Error ? error.message : String(error)) })
                  .finally(() => { setBusy('') })
              }}
              t={t as (key: string) => string}
            />
            <div style={row}>
              <button
                type="button" style={button}
                onClick={() => {
                  void control('openDataDir')
                    .catch((error: unknown) => { setMessage(error instanceof Error ? error.message : String(error)) })
                }}
              >{t('lc.diag.openDir')}</button>
            </div>
          </div>
            </>
          ) : null}

          {mainTab === 'runtimes' ? (
            <>
          <div style={card}>
            <CustomNodesCard
              comfyuiDir={comfyuiDir}
              form={nodeForm}
              busy={busy !== ''}
              onInstall={(value) => {
                void run('installNode', { repoUrl: value.repoUrl, name: value.name })
                  .then(() => { setNodeForm({ repoUrl: '', name: '' }) })
              }}
              onRemove={(name) => { void run('removeNode', { name }) }}
              t={t as (key: string) => string}
            />
          </div>
            </>
          ) : null}

          {message ? <div style={errorText}>{t('lc.error')}：{message}</div> : null}
        </div>
      </div>
    </div>
  )
}
