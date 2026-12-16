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

/** ComfyUI 后台安装状态。 */
interface ComfyInstallState {
  phase: string; status?: string; received?: number; total?: number | null
  percent?: number | null; error?: string; comfyRoot?: string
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
  if (!response.ok || body === null || 'error' in (body as object)) {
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

/** ComfyUI 安装状态文案。 */
function comfyInstallText(state: ComfyInstallState, t: TranslateLocal): string {
  switch (state.phase) {
    case 'downloading':
      return state.percent == null
        ? t('lc.runtime.comfyDownloadingUnknown')
        : t('lc.runtime.comfyDownloading', { pct: String(Math.round(state.percent)) })
    case 'extracting': return t('lc.runtime.comfyExtracting')
    case 'verifying': return t('lc.runtime.comfyVerifying')
    case 'done': return t('lc.runtime.comfyDone')
    case 'cancelled': return t('lc.runtime.comfyCancelled')
    case 'failed': return t('lc.runtime.comfyFailed', { reason: state.error || state.status || '' })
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
export function LocalComputeCard({ t, aiToggle }: { t: TranslateLocal; aiToggle?: ReactElement }): ReactElement {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  /** 托管运行时的可执行文件路径：用户输入，按运行时分别保存。 */
  const [executables, setExecutables] = useState<Record<string, string>>({})
  /** 已安装模型与待安装模型名。 */
  const [models, setModels] = useState<Array<{ name: string; sizeBytes?: number }>>([])
  const [modelName, setModelName] = useState('')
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
  /** ComfyUI 一键安装状态。 */
  const [comfyInstall, setComfyInstall] = useState<ComfyInstallState | null>(null)
  const comfyInstallRef = useRef<ComfyInstallState | null>(null)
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

      const comfyResult = await control('comfyuiInstallStatus')
      const nextComfy = typeof comfyResult.phase === 'string' ? comfyResult as unknown as ComfyInstallState : null
      const previousComfy = comfyInstallRef.current
      comfyInstallRef.current = nextComfy
      setComfyInstall(nextComfy)
      if (nextComfy && previousComfy && nextComfy.phase !== previousComfy.phase
        && ['done', 'failed', 'cancelled'].includes(nextComfy.phase)) {
        setTimeout(() => {
          void load(true)
          void control('comfyuiDir')
            .then((comfyDir) => { setComfyuiDir(typeof comfyDir.dir === 'string' ? comfyDir.dir : '') })
            .catch(() => undefined)
        }, 0)
      }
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
        storage: storage && typeof storage.bytes === 'number' ? storage as unknown as Diagnostics['storage'] : null,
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
    void control('comfyuiDir')
      .then((result) => { setComfyuiDir(typeof result.dir === 'string' ? result.dir : '') })
      .catch(() => { setComfyuiDir('') })
    // 面板打开期间定时刷新；卸载时清除，避免离开页面后继续请求。
    const timer = setInterval(() => { void load() }, AUTO_REFRESH_MS)
    // 进度与任务更新更快，单独用短间隔轮询。
    const progressTimer = setInterval(() => { void loadProgress() }, 1_000)
    return () => { clearInterval(timer); clearInterval(progressTimer) }
  }, [load, loadModels, loadDiagnostics, loadProgress])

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

  /** 启动 ComfyUI 后台安装并立即显示初始进度。 */
  const startComfyInstall = async (): Promise<void> => {
    if (busy) return
    setBusy('comfyuiInstall')
    setMessage('')
    try {
      const result = await control('comfyuiInstall')
      if (typeof result.phase === 'string') {
        const next = result as unknown as ComfyInstallState
        comfyInstallRef.current = next
        setComfyInstall(next)
      }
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
    const comfyActive = isComfy && comfyInstall !== null
      && ['downloading', 'extracting', 'verifying'].includes(comfyInstall.phase)
    return (
      <div style={{ ...card, gap: 6 }} key={rowItem.runtime}>
        <div style={row}>
          <strong style={{ fontSize: 14 }}>{label}</strong>
          {badge(rowItem.probe.online, t('lc.runtime.online'), t('lc.runtime.offline'))}
          {rowItem.managed ? badge(true, t('lc.runtime.managed'), '') : null}
        </div>
        <div style={muted}>{t('lc.runtime.url')}：{rowItem.probe.url}</div>
        {rowItem.probe.detail ? <div style={muted}>{t('lc.runtime.detail')}：{rowItem.probe.detail}</div> : null}
        {!rowItem.probe.online ? <div style={muted}>{t('lc.runtime.missing')}</div> : null}
        <div style={row}>
          <input
            style={inputStyle}
            value={executables[rowItem.runtime] ?? ''}
            placeholder={t('lc.runtime.executable')}
            onChange={(event) => {
              const value = event.target.value
              setExecutables((prev) => ({ ...prev, [rowItem.runtime]: value }))
            }}
          />
          {rowItem.managed ? (
            <button type="button" style={button} disabled={busy !== ''} onClick={() => { void run('stopRuntime', { runtime: rowItem.runtime }) }}>
              {busy === 'stopRuntime' ? t('lc.runtime.stopping') : t('lc.runtime.stop')}
            </button>
          ) : (
            <button
              type="button" style={button} disabled={busy !== '' || !(executables[rowItem.runtime] ?? '').trim()}
              onClick={() => { void run('startRuntime', { runtime: rowItem.runtime, executable: (executables[rowItem.runtime] ?? '').trim() }) }}
            >{busy === 'startRuntime' ? t('lc.runtime.starting') : t('lc.runtime.start')}</button>
          )}
        </div>
        {!rowItem.probe.online ? <div style={muted}>{t('lc.runtime.installHint')}</div> : null}
        {!rowItem.probe.online && isComfy && rowItem.installed !== true ? (
          <div style={row}>
            <button
              type="button" style={button} disabled={busy !== '' || comfyActive}
              onClick={() => { void startComfyInstall() }}
            >{comfyActive || busy === 'comfyuiInstall' ? t('lc.runtime.installing') : t('lc.runtime.install')}</button>
          </div>
        ) : null}
        {isComfy && comfyInstall && comfyInstall.phase !== 'idle' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-comfy-install={comfyInstall.phase}>
            <ProgressBar
              percent={comfyInstall.phase === 'downloading' ? (comfyInstall.percent ?? null)
                : comfyInstall.phase === 'done' ? 100 : null}
              label={`${label} ${t('lc.runtime.installProgress')}`}
            />
            <div style={comfyInstall.phase === 'failed' ? errorText : muted}>
              {comfyInstallText(comfyInstall, t)}
            </div>
          </div>
        ) : null}
        {!rowItem.probe.online && !isComfy && INSTALLABLE[rowItem.runtime] ? (
          <div style={row}>
            <button
              type="button" style={button} disabled={busy !== ''}
              onClick={() => {
                if (!window.confirm(t('lc.runtime.installConfirm', { name: label }))) return
                void run('installComponent', { id: INSTALLABLE[rowItem.runtime] })
              }}
            >{busy === 'installComponent' ? t('lc.runtime.installing') : t('lc.runtime.install')}</button>
          </div>
        ) : null}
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

      <div style={card}>
        <div style={row}>
          <strong style={title}>{t('lc.key.title')}</strong>
          {badge(Boolean(snapshot?.key.configured), t('lc.key.configured'), t('lc.key.missing'))}
        </div>
        {snapshot?.key.masked ? <div style={muted}>{t('lc.key.current')}：{snapshot.key.masked}</div> : null}
        <div style={muted}>{t('lc.key.share')}</div>
        <div style={row}>
          <button type="button" style={button} onClick={() => { window.location.hash = '#/settings/awbotdsh-api-link' }}>{t('lc.key.goSettings')}</button>
          <button type="button" style={button} onClick={() => { void load(true) }} disabled={busy !== ''}>{t('lc.refresh')}</button>
        </div>
      </div>

      <div style={card}>
        <div style={row}>
          <strong style={title}>{t('lc.sidecar.title')}</strong>
          {badge(Boolean(snapshot?.sidecar.configured), t('lc.sidecar.installed'), t('lc.sidecar.notInstalled'), 'danger')}
          {snapshot?.sidecar.configured ? badge(Boolean(snapshot.sidecar.running), t('lc.sidecar.running'), t('lc.sidecar.stopped')) : null}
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

      {/* 接单面板：设备名 / 心跳 / 会话 / 接单总闸 / 设备分与信誉分，复刻能力中心顶部面板。 */}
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

      <div style={card}>
        <strong style={title}>{t('lc.models.title')}</strong>
        {!snapshot?.runtimes.find(item => item.runtime === 'ollama')?.probe.online
          ? <div style={muted}>{t('lc.models.offline')}</div>
          : models.length === 0
            ? <div style={muted}>{t('lc.models.empty')}</div>
            : models.map(model => (
              <div style={row} key={model.name}>
                <span style={{ flex: 1 }}>{model.name}</span>
                {model.sizeBytes ? <span style={muted}>{t('lc.models.size')}：{formatSize(model.sizeBytes)}</span> : null}
                <button
                  type="button" style={button} disabled={busy !== ''}
                  onClick={() => {
                    if (!window.confirm(t('lc.models.removeConfirm', { model: model.name }))) return
                    void run('removeModel', { model: model.name }).then(loadModels)
                  }}
                >{t('lc.models.remove')}</button>
              </div>
            ))}
        <div style={row}>
          <input
            style={inputStyle} value={modelName} placeholder={t('lc.models.placeholder')}
            onChange={(event) => { setModelName(event.target.value) }}
          />
          <button
            type="button" style={button} disabled={busy !== '' || !modelName.trim()}
            onClick={() => {
              void run('pullModel', { model: modelName.trim() }).then(() => { setModelName(''); return loadModels() })
            }}
          >{busy === 'pullModel' ? t('lc.models.pulling') : t('lc.models.pull')}</button>
        </div>
        {pull ? (
          <div style={muted}>
            {pull.model} · {pull.status}
            {pull.total > 0 ? ` · ${t('lc.models.progress', { pct: Math.floor((pull.completed / pull.total) * 100) })}` : ''}
          </div>
        ) : null}
      </div>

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

      {message ? <div style={errorText}>{t('lc.error')}：{message}</div> : null}
        </div>
      </div>
    </div>
  )
}
