import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { LinkKey } from '../locales.ts'
import { ConfirmDialog } from '../support/confirm-dialog.tsx'
import type {
  EnvCapabilityReport, EnvCapabilityState, EnvCheckItem, EnvGroup, EnvReport, EnvStatus, OllamaState, PortReport,
} from './env-types.js'

/** 本面板的文案键类型：由设置区把绑定好的 t 传进来。 */
type TranslateLink = Translate<LinkKey>

/** 检测项名称：键位随 `id` 走，未登记的 id 原样显示。 */
const ITEM_LABEL_KEYS: Record<string, LinkKey> = {
  node: 'env.item.node',
  python: 'env.item.python',
  uv: 'env.item.uv',
  ffmpeg: 'env.item.ffmpeg',
  ffprobe: 'env.item.ffprobe',
  'ffmpeg-encoders': 'env.item.ffmpeg-encoders',
  'yt-dlp': 'env.item.yt-dlp',
  'drama-repo': 'env.item.drama-repo',
  'drama-venv': 'env.item.drama-venv',
  'drama-mcp': 'env.item.drama-mcp',
  'chrome-cdp': 'env.item.chrome-cdp',
  'chromium-render': 'env.item.chromium-render',
  'faceswap-engine': 'env.item.faceswap-engine',
  hyperframes: 'env.item.hyperframes',
  'hyperframes-service': 'env.item.hyperframes-service',
  'comfyui-source': 'env.item.comfyui-source',
  'comfyui-python': 'env.item.comfyui-python',
  'comfyui-torch': 'env.item.comfyui-torch',
  comfyui: 'env.item.comfyui',
  'comfyui-custom-nodes': 'env.item.comfyui-custom-nodes',
  blender: 'env.item.blender',
  aipddcut: 'env.item.aipddcut',
  'aipddcut-editor': 'env.item.aipddcut-editor',
  'aipddcut-editor-app': 'env.item.aipddcut-editor-app',
  'aipddcut-draft-writable': 'env.item.aipddcut-draft-writable',
  'key-aipdd': 'env.item.key-aipdd',
  'model-gateway': 'env.item.model-gateway',
  'media-api': 'env.item.media-api',
  'key-mediakit': 'env.item.key-mediakit',
  'key-tos': 'env.item.key-tos',
  'client-runtime': 'env.item.client-runtime',
  disk: 'env.item.disk',
  memory: 'env.item.memory',
  'client-update': 'env.item.client-update',
  ollama: 'env.item.ollama',
  'ipv6-stack': 'env.item.ipv6-stack',
  'ipv6-address': 'env.item.ipv6-address',
  'ipv6-route': 'env.item.ipv6-route',
  'ipv6-dns': 'env.item.ipv6-dns',
  'ipv6-outbound': 'env.item.ipv6-outbound',
  'code-git': 'env.item.code-git',
  'code-wechat-devtools': 'env.item.code-wechat-devtools',
  'code-android-jdk': 'env.item.code-android-jdk',
  'code-android-sdk': 'env.item.code-android-sdk',
  'code-android-emulator': 'env.item.code-android-emulator',
  'code-flutter': 'env.item.code-flutter',
}

/** 分组标题：键位随分组 id 走。 */
const GROUP_LABEL_KEYS: Record<EnvGroup, LinkKey> = {
  runtime: 'env.group.runtime',
  code: 'env.group.code',
  drama: 'env.group.drama',
  render: 'env.group.render',
  aipddcut: 'env.group.aipddcut',
  credentials: 'env.group.credentials',
  network: 'env.group.network',
}

const GROUPS: readonly EnvGroup[] = ['runtime', 'code', 'drama', 'render', 'aipddcut', 'credentials', 'network']

const STATUS_LABEL_KEYS: Record<EnvStatus, LinkKey> = {
  ok: 'env.status.ok',
  warn: 'env.status.warn',
  missing: 'env.status.missing',
  unsupported: 'env.status.unsupported',
  info: 'env.status.info',
}

const CAPABILITY_STATE_LABEL_KEYS: Record<EnvCapabilityState, LinkKey> = {
  ready: 'env.capability.ready',
  degraded: 'env.capability.degraded',
  blocked: 'env.capability.blocked',
}
const CAPABILITY_STATE_COLOR: Record<EnvCapabilityState, string> = { ready: '#16a34a', degraded: '#d97706', blocked: '#dc2626' }

const OVERALL_LABEL_KEYS: Record<EnvReport['overall'], LinkKey> = {
  ok: 'env.overall.ok',
  warn: 'env.overall.warn',
  missing: 'env.overall.missing',
}

/**
 * 只打开 https 外链：`noopener` 只断开 opener 引用，不阻止 `javascript:` 之类的 scheme 执行。
 * 地址来自上游检测数据，非 https 或无法解析时直接忽略。
 */
function openHttps(raw: string): void {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return
  }
  if (parsed.protocol !== 'https:') return
  window.open(raw, '_blank', 'noopener')
}

const STATUS_COLOR: Record<EnvStatus, string> = {
  ok: '#16a34a',
  warn: '#d97706',
  missing: '#dc2626',
  unsupported: '#6b7280',
  info: '#6b7280',
}

const rootStyle: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 14, padding: 16, maxWidth: 920,
  border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', borderRadius: 12,
  background: 'var(--dsw-alias-bg-layer-2,#fff)', color: 'inherit',
}
const headerStyle: CSSProperties = { display: 'flex', gap: 16, justifyContent: 'space-between', alignItems: 'flex-start' }
const titleStyle: CSSProperties = { margin: 0, fontSize: 18, fontWeight: 600 }
const captionStyle: CSSProperties = { margin: '6px 0 0', fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#6b7280)' }
const buttonStyle: CSSProperties = {
  flex: 'none', border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)',
  color: 'inherit', borderRadius: 8, padding: '7px 13px', font: 'inherit', fontSize: 13, cursor: 'pointer',
}
const summaryStyle: CSSProperties = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }
const chipStyle: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 999, padding: '4px 10px',
  border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', fontSize: 12,
}
const groupStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8 }
const groupTitleStyle: CSSProperties = { margin: '8px 0 0', fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-secondary,#4b5563)' }
const rowStyle: CSSProperties = {
  display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 12px', borderRadius: 10,
  border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-3,#f9fafb)',
}
const mainStyle: CSSProperties = { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }
const nameLineStyle: CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 13, fontWeight: 600 }
const detailStyle: CSSProperties = { fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#4b5563)' }
const monoStyle: CSSProperties = {
  fontSize: 11, lineHeight: 1.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)',
  wordBreak: 'break-all', fontFamily: 'ui-monospace,SFMono-Regular,Consolas,monospace',
}
const hintStyle: CSSProperties = { fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }
const inputStyle: CSSProperties = {
  flex: '1 1 220px', minWidth: 0, border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', borderRadius: 8,
  padding: '7px 10px', font: 'inherit', fontSize: 13, background: 'var(--dsw-alias-bg-layer-2,#fff)', color: 'inherit',
}
const tagStyle: CSSProperties = {
  fontSize: 10, fontWeight: 500, borderRadius: 4, padding: '1px 5px',
  background: 'var(--dsw-alias-bg-layer-1,#eef2f7)', color: 'var(--dsw-alias-label-tertiary,#6b7280)',
}
const statusStyle = (color: string): CSSProperties => ({ flex: 'none', marginTop: 5, width: 8, height: 8, borderRadius: 999, background: color })
const statusTextStyle = (color: string): CSSProperties => ({ flex: 'none', fontSize: 12, color })
const capabilityCardStyle: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 14px', borderRadius: 12,
  border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-3,#f9fafb)',
}
const capabilityHeadStyle: CSSProperties = { display: 'flex', gap: 12, justifyContent: 'space-between', alignItems: 'flex-start' }
const progressTrackStyle: CSSProperties = {
  height: 4, borderRadius: 999, background: 'var(--dsw-alias-bg-layer-1,#e5e7eb)', overflow: 'hidden',
}
const progressFillStyle: CSSProperties = { display: 'block', height: '100%', borderRadius: 999 }
const gapStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4 }
const gapLineStyle: CSSProperties = { display: 'flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap', fontSize: 12, lineHeight: 1.6 }
const detailsStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6 }
const summaryLinkStyle: CSSProperties = { cursor: 'pointer', fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-secondary,#4b5563)' }
const tabsStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6, padding: 4, borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1,#eef2f7)' }
const tabStyle = (active: boolean): CSSProperties => ({
  border: '1px solid transparent', borderRadius: 8, padding: '7px 14px', font: 'inherit', fontSize: 13, cursor: 'pointer',
  background: active ? 'var(--dsw-alias-bg-layer-2,#fff)' : 'transparent',
  color: 'inherit', fontWeight: active ? 600 : 400,
  boxShadow: active ? '0 1px 2px rgba(0,0,0,.08)' : 'none',
})
const portCardStyle: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 4, padding: '10px 12px', borderRadius: 10,
  border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-3,#f9fafb)',
}
const portGridStyle: CSSProperties = { display: 'grid', gridTemplateColumns: '72px minmax(120px,1fr) minmax(120px,1fr) 72px minmax(110px,.8fr)', gap: 8, alignItems: 'center' }
const portHeadStyle: CSSProperties = { ...portGridStyle, padding: '7px 12px', fontSize: 11, fontWeight: 600, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }
const portRowStyle: CSSProperties = { ...portGridStyle, padding: '9px 12px', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-3,#f9fafb)', fontSize: 12 }

function roleLabel(t: TranslateLink, role: string): string {
  if (role === 'hyperframes') return t('env.role.hyperframes')
  if (role === 'chrome-cdp') return t('env.role.chromeCdp')
  return t('env.role.other')
}

function isZh(): boolean {
  return typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh')
}

function pick(bilingual: { zh: string; en: string }): string {
  return isZh() ? bilingual.zh : bilingual.en
}

function itemLabel(t: TranslateLink, id: string): string {
  const key = ITEM_LABEL_KEYS[id]
  return key === undefined ? id : t(key)
}

function statusLabel(t: TranslateLink, status: EnvStatus): string {
  return t(STATUS_LABEL_KEYS[status])
}

/** 仅复制路径，不触发任何安装或写入。 */
function CopyPathButton({ path, t }: { path: string; t: TranslateLink }): ReactElement {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      style={buttonStyle}
      onClick={() => {
        // 非安全上下文里 navigator.clipboard 可能不存在，访问会同步抛错，这里兜住并保持未复制状态。
        try {
          void navigator.clipboard.writeText(path)
            .then(() => { setCopied(true) }, () => { setCopied(false) })
        } catch {
          setCopied(false)
        }
      }}
    >
      {copied ? t('env.action.copied') : t('env.action.copy')}
    </button>
  )
}

function PortsPanel({ t }: { t: TranslateLink }): ReactElement {
  const [report, setReport] = useState<PortReport | null>(null)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')

  const load = (): void => {
    setPhase('loading')
    setError('')
    void fetch('/api/platform/link/env/ports', { cache: 'no-store' }).then(async (response) => {
      const data = await response.json().catch(() => null) as (PortReport & { error?: string }) | null
      if (!response.ok || !data) throw new Error(data?.error || `HTTP ${response.status}`)
      setReport(data)
      setPhase('ready')
    }).catch((reason: unknown) => {
      setError(t('env.failed.portScan', { reason: reason instanceof Error ? reason.message : String(reason) }))
      setPhase('error')
    })
  }

  useEffect(load, [])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 16, justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <p style={captionStyle}>{t('env.ports.desc')}</p>
        <button type="button" style={buttonStyle} disabled={phase === 'loading'} onClick={load}>
          {phase === 'loading' ? t('env.ports.scanning') : t('env.ports.refresh')}
        </button>
      </div>
      {error ? <div style={{ ...detailStyle, color: STATUS_COLOR.missing }}>{error}</div> : null}
      {phase === 'loading' && !report ? <div style={detailStyle}>{t('env.ports.loading')}</div> : null}
      {report ? (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 8 }}>
            {report.preferred.map(entry => (
              <div key={entry.id} style={portCardStyle}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>{roleLabel(t, entry.id)}</span>
                <span style={monoStyle}>{entry.port} · {entry.inUse ? t('env.ports.inUse') : t('env.ports.free')}</span>
                {entry.inUse ? <span style={hintStyle}>{entry.process || t('env.role.other')}</span> : null}
              </div>
            ))}
            {report.runtime.map(state => (
              <div key={state.kind} style={portCardStyle}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>{t('env.ports.current', { kind: state.kind === 'backend' ? t('env.ports.backend') : t('env.ports.renderer') })}</span>
                <span style={monoStyle}>{state.port}</span>
                <span style={hintStyle}>{state.url}</span>
              </div>
            ))}
          </div>
          <div style={hintStyle}>{t('env.ports.note')}</div>
          <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>{t('env.ports.checkedAt', { time: new Date(report.checkedAt).toLocaleString() })}</div>
          {report.ports.length === 0 ? <div style={detailStyle}>{t('env.ports.empty')}</div> : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 460, overflow: 'auto' }}>
              <div style={portHeadStyle}>
                <span>{t('env.ports.col.port')}</span><span>{t('env.ports.col.address')}</span><span>{t('env.ports.col.process')}</span><span>{t('env.ports.col.pid')}</span><span>{t('env.ports.col.role')}</span>
              </div>
              {report.ports.map(row => (
                <div key={`${row.address}:${row.port}:${row.pid ?? 0}`} style={portRowStyle}>
                  <span style={monoStyle}>{row.port}</span>
                  <span style={monoStyle}>{row.address}</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.process || '—'}</span>
                  <span style={monoStyle}>{row.pid ?? '—'}</span>
                  <span>{roleLabel(t, row.role)}</span>
                </div>
              ))}
            </div>
          )}
        </>
      ) : null}
    </div>
  )
}

async function readReport(force: boolean, t: TranslateLink): Promise<EnvReport> {
  const response = await fetch('/api/platform/link/env/' + (force ? 'scan' : 'state'), {
    method: force ? 'POST' : 'GET',
    cache: 'no-store',
  })
  const data = await response.json().catch(() => null) as (EnvReport & { error?: string }) | null
  if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`)
  if (!data || !Array.isArray(data.items) || typeof data.overall !== 'string') throw new Error(t('env.invalidReport'))
  return data
}

type OllamaBusy = '' | 'start' | 'connect' | 'disconnect' | 'pull'

/** 各动作客户端等待上限：拉模型耗时较长，其余状态操作用短超时兜底。 */
const OLLAMA_TIMEOUT_MS: Record<Exclude<OllamaBusy, ''>, number> = {
  start: 60_000,
  connect: 60_000,
  disconnect: 60_000,
  pull: 30 * 60_000,
}
/** 服务端安装项自身的超时是 45 分钟；客户端略长一点，避免先于服务端放弃。 */
const INSTALL_TIMEOUT_MS = 45 * 60_000 + 30_000

/**
 * 长操作等待提示：接口只返回单次 JSON、没有流式进度，因此显示阶段文案与已等待秒数，
 * 并提供取消等待按钮；取消或超时后调用方恢复空闲，用户可重新发起。
 */
function OpProgress ({ t, phase, startedAt, onCancel }: { t: TranslateLink; phase: string; startedAt: number; onCancel: () => void }): ReactElement {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const tick = (): void => { setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000))) }
    tick()
    const timer = setInterval(tick, 1000)
    return () => { clearInterval(timer) }
  }, [startedAt])
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={hintStyle} role="status">{phase} · {t('env.waiting', { seconds })}</span>
      <button type="button" style={buttonStyle} onClick={onCancel}>{t('env.cancel')}</button>
    </div>
  )
}

/**
 * 本地大模型（Ollama）卡片：拉取模型，并把选中的模型接入 DSH 模型选择。
 * 接入写入 `llm-pi-ai` 的免密钥 OpenAI 兼容路由，模型选择里显示为「本地 · Ollama」。
 */
function OllamaCard({ refreshToken, t }: { refreshToken: string; t: TranslateLink }): ReactElement {
  const [state, setState] = useState<OllamaState | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState<OllamaBusy>('')
  const [pullName, setPullName] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [waiting, setWaiting] = useState<{ phase: string; startedAt: number } | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const apply = (next: OllamaState): void => {
    setState(next)
    setSelected((current) => {
      const keep = current.filter(model => next.models.includes(model))
      return keep.length ? keep : next.connected.filter(model => next.models.includes(model))
    })
  }

  const load = (): void => {
    setError('')
    void fetch('/api/platform/link/env/ollama', { cache: 'no-store' }).then(async (response) => {
      const data = await response.json().catch(() => null) as (OllamaState & { error?: string }) | null
      if (!response.ok || !data) throw new Error(data?.error || `HTTP ${response.status}`)
      apply(data)
    }).catch((reason: unknown) => {
      setError(t('env.failed.readOllama', { reason: reason instanceof Error ? reason.message : String(reason) }))
    })
  }

  useEffect(load, [refreshToken])
  useEffect(() => () => { abortRef.current?.abort() }, [])

  const post = (
    action: 'start' | 'pull' | 'connect' | 'disconnect',
    body: unknown,
    done: (data: { detail?: string }) => string,
  ): void => {
    if (busy !== '') return
    const controller = new AbortController()
    abortRef.current = controller
    let timedOut = false
    const timeoutMs = OLLAMA_TIMEOUT_MS[action]
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
    const phase = action === 'pull'
      ? t('env.phase.pull', { model: pullName.trim() || '…' })
      : action === 'start'
        ? t('env.phase.start')
        : action === 'connect'
          ? t('env.phase.connect')
          : t('env.phase.disconnect')
    setBusy(action)
    setWaiting({ phase, startedAt: Date.now() })
    setError('')
    setMessage('')
    const run = async (): Promise<void> => {
      try {
        const response = await fetch(`/api/platform/link/env/ollama/${action}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        })
        const data = await response.json().catch(() => null) as { state?: OllamaState; detail?: string; error?: string } | null
        if (!response.ok || !data) throw new Error(data?.error || `HTTP ${response.status}`)
        if (data.state) apply(data.state)
        setMessage(done(data))
      } catch (reason: unknown) {
        if (timedOut) {
          setError(t('env.failed.timeout', { seconds: Math.round(timeoutMs / 1000) }))
        } else if (controller.signal.aborted) {
          setMessage(t('env.cancelled'))
        } else {
          setError(t('env.failed.action', { reason: reason instanceof Error ? reason.message : String(reason) }))
        }
      } finally {
        clearTimeout(timer)
        if (abortRef.current === controller) abortRef.current = null
        setBusy('')
        setWaiting(null)
      }
    }
    void run()
  }

  const toggle = (model: string): void => {
    setSelected(current => current.includes(model) ? current.filter(item => item !== model) : [...current, model])
  }

  const installed = state?.installed === true
  const running = state?.running === true
  return (
    <section style={{ ...rowStyle, flexDirection: 'column', alignItems: 'stretch', gap: 10 }} data-env-item="ollama-local">
      <div style={{ display: 'flex', gap: 12, justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div style={mainStyle}>
          <div style={nameLineStyle}>
            <span>{t('env.ollama.title')}</span>
            {installed ? <span style={tagStyle}>{state.version}</span> : null}
          </div>
          <div style={detailStyle}>
            {state === null
              ? t('env.ollama.loading')
              : !installed
                ? t('env.ollama.missingApp')
                : running
                  ? t('env.ollama.running', { count: state.models.length })
                  : t('env.ollama.notRunning')}
          </div>
          {installed ? <div style={monoStyle}>{state.path}</div> : null}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {installed && !running ? (
            <button type="button" style={buttonStyle} disabled={busy !== ''} onClick={() => { post('start', {}, () => t('env.ollama.started')) }}>
              {busy === 'start' ? t('env.ollama.starting') : t('env.ollama.start')}
            </button>
          ) : null}
          <button type="button" style={buttonStyle} disabled={busy !== ''} onClick={load}>{t('env.ollama.refreshModels')}</button>
        </div>
      </div>
      {waiting ? (
        <OpProgress
          t={t}
          phase={waiting.phase}
          startedAt={waiting.startedAt}
          onCancel={() => { abortRef.current?.abort() }}
        />
      ) : null}
      {error ? <div style={{ ...detailStyle, color: STATUS_COLOR.missing }}>{error}</div> : null}
      {message ? <div style={{ ...detailStyle, color: STATUS_COLOR.ok }}>{message}</div> : null}
      {running ? (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {state.models.length === 0
              ? <span style={hintStyle}>{t('env.ollama.noModels')}</span>
              : state.models.map((model) => {
                const on = selected.includes(model)
                return (
                  <button
                    key={model}
                    type="button"
                    aria-pressed={on}
                    onClick={() => { toggle(model) }}
                    style={{ ...chipStyle, cursor: 'pointer', fontWeight: on ? 600 : 400, borderColor: on ? 'var(--dsw-alias-brand-primary,#2563eb)' : undefined }}
                  >
                    {model}
                  </button>
                )
              })}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              style={buttonStyle}
              disabled={busy !== '' || selected.length === 0}
              onClick={() => { post('connect', { models: selected }, () => t('env.ollama.connected', { count: selected.length })) }}
            >
              {busy === 'connect' ? t('env.ollama.connecting') : t('env.ollama.connect')}
            </button>
            {state.connected.length ? (
              <button type="button" style={buttonStyle} disabled={busy !== ''} onClick={() => { post('disconnect', {}, () => t('env.ollama.disconnected')) }}>
                {busy === 'disconnect' ? t('env.ollama.disconnecting') : t('env.ollama.disconnect')}
              </button>
            ) : null}
            <span style={hintStyle}>{t('env.ollama.connectedList', { list: state.connected.length ? state.connected.join('、') : t('env.ollama.none') })}</span>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              style={inputStyle}
              value={pullName}
              placeholder={t('env.ollama.pullPlaceholder')}
              onChange={(event) => { setPullName(event.target.value) }}
            />
            <button
              type="button"
              style={buttonStyle}
              disabled={busy !== '' || pullName.trim() === ''}
              onClick={() => { post('pull', { model: pullName.trim() }, data => t('env.ollama.pulled', {
                model: pullName.trim(),
                detail: data.detail ? t('env.ollama.detailSuffix', { detail: data.detail }) : '',
              })) }}
            >
              {busy === 'pull' ? t('env.ollama.pulling') : t('env.ollama.pull')}
            </button>
          </div>
          <div style={hintStyle}>{t('env.ollama.hint')}</div>
        </>
      ) : null}
    </section>
  )
}

function detailOf(item: EnvCheckItem): string {
  return pick(item.detail)
}

function hintOf(item: EnvCheckItem): string {
  return item.hint ? pick(item.hint) : ''
}

/** 某个能力要求未出现在报告里时的占位：只说明“未检测”，不推断为已安装。 */
function unreportedItem(t: TranslateLink, id: string): EnvCheckItem {
  return {
    id,
    group: 'runtime',
    status: 'info',
    required: false,
    detail: { zh: t('env.unreported'), en: t('env.unreported') },
  }
}

/** 环境监测页；AI 修复由宿主注入：点击后新建会话并把检测修复提示词交给 Agent。 */
export function EnvPanel({ onAiRepair, t }: { onAiRepair?: () => void; t: TranslateLink }): ReactElement {
  const [report, setReport] = useState<EnvReport | null>(null)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'scanning' | 'error'>('loading')
  const [installing, setInstalling] = useState('')
  const [installMode, setInstallMode] = useState<'install' | 'upgrade'>('install')
  const [installWaiting, setInstallWaiting] = useState<{ phase: string; startedAt: number } | null>(null)
  const [repairing, setRepairing] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [tab, setTab] = useState<'env' | 'ports'>('env')
  const [view, setView] = useState<'capability' | 'list'>('capability')
  const [confirmIpv6, setConfirmIpv6] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    let alive = true
    const run = (force: boolean): void => {
      setPhase(force ? 'scanning' : 'loading')
      setError('')
      void readReport(force, t).then((next) => {
        if (!alive) return
        setReport(next)
        setPhase('ready')
      }).catch((reason: unknown) => {
        if (!alive) return
        setError(t('env.failed.check', { reason: reason instanceof Error ? reason.message : String(reason) }))
        setPhase('error')
      })
    }
    run(false)
    return () => { alive = false }
  }, [])
  useEffect(() => () => { abortRef.current?.abort() }, [])

  const scan = (): void => {
    setPhase('scanning')
    setError('')
    setMessage('')
    void readReport(true, t).then((next) => {
      setReport(next)
      setPhase('ready')
    }).catch((reason: unknown) => {
      setError(t('env.failed.check', { reason: reason instanceof Error ? reason.message : String(reason) }))
      setPhase('error')
    })
  }

  const install = (item: EnvCheckItem, upgrade = false): void => {
    const id = upgrade ? item.upgradeable : item.installable
    if (!id || installing !== '') return
    const controller = new AbortController()
    abortRef.current = controller
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, INSTALL_TIMEOUT_MS)
    setInstalling(id)
    setInstallMode(upgrade ? 'upgrade' : 'install')
    setInstallWaiting({
      phase: t(upgrade ? 'env.phase.upgrade' : 'env.phase.install', { id: item.id }),
      startedAt: Date.now(),
    })
    setError('')
    setMessage('')
    const run = async (): Promise<void> => {
      try {
        const response = await fetch('/api/platform/link/env/install', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id }),
          signal: controller.signal,
        })
        const data = await response.json().catch(() => null) as { report?: EnvReport; error?: string } | null
        if (!response.ok || !data?.report) throw new Error(data?.error || `HTTP ${response.status}`)
        setReport(data.report)
        setPhase('ready')
        setMessage(upgrade ? t('env.upgraded', { id: item.id }) : t('env.installed', { id: item.id }))
      } catch (reason: unknown) {
        if (timedOut) {
          setError(t('env.failed.timeout', { seconds: Math.round(INSTALL_TIMEOUT_MS / 1000) }))
        } else if (controller.signal.aborted) {
          setMessage(t('env.cancelled'))
        } else {
          const reason2 = reason instanceof Error ? reason.message : String(reason)
          setError(upgrade ? t('env.failed.upgrade', { reason: reason2 }) : t('env.failed.install', { reason: reason2 }))
        }
      } finally {
        clearTimeout(timer)
        if (abortRef.current === controller) abortRef.current = null
        setInstalling('')
        setInstallWaiting(null)
      }
    }
    void run()
  }

  const busy = phase === 'loading' || phase === 'scanning' || installing !== '' || repairing

  const repairIpv6 = (): void => {
    setRepairing(true)
    setError('')
    setMessage('')
    void fetch('/api/platform/link/env/ipv6-enable', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }).then(async (response) => {
      const data = await response.json().catch(() => null) as {
        result?: { canceled?: boolean; message?: { zh?: string; en?: string } }
        report?: EnvReport
        error?: string
      } | null
      if (!response.ok || !data) throw new Error(data?.error || `HTTP ${response.status}`)
      if (data.report) setReport(data.report)
      setPhase('ready')
      const rawMessage = data.result?.message
      const localized = rawMessage
        ? (isZh() ? (rawMessage.zh || rawMessage.en) : (rawMessage.en || rawMessage.zh))
        : ''
      setMessage(localized || (data.result?.canceled ? t('env.ipv6.canceled') : t('env.ipv6.done')))
    }).catch((reason: unknown) => {
      setError(t('env.failed.enable', { reason: reason instanceof Error ? reason.message : String(reason) }))
    }).finally(() => {
      setRepairing(false)
    })
  }
  const overallColor = report ? STATUS_COLOR[report.overall === 'ok' ? 'ok' : report.overall === 'warn' ? 'warn' : 'missing'] : STATUS_COLOR.info
  const capabilities = report?.capabilities ?? []
  const itemsById = new Map((report?.items ?? []).map(item => [item.id, item]))
  const capabilityReady = capabilities.filter(capability => capability.state === 'ready').length

  /** 修复入口：只用已有 installable / downloadUrl / updateUrl，绝不在这里发起第三方安装。 */
  const actionsOf = (item: EnvCheckItem): ReactElement => (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center' }}>
      {item.repair === 'ipv6-enable' && item.status !== 'ok' ? (
        <button type="button" style={buttonStyle} disabled={busy} onClick={() => { if (!busy) setConfirmIpv6(true) }}>
          {repairing ? t('env.action.enablingIpv6') : t('env.action.enableIpv6')}
        </button>
      ) : null}
      {item.downloadUrl ? (
        <button type="button" style={buttonStyle} onClick={() => openHttps(item.downloadUrl ?? '')}>
          {t('env.action.download')}
        </button>
      ) : null}
      {item.updateUrl ? (
        <button type="button" style={buttonStyle} onClick={() => openHttps(item.updateUrl ?? '')}>
          {t('env.action.update')}
        </button>
      ) : null}
      {item.installable && item.status !== 'ok' ? (
        <button type="button" style={buttonStyle} disabled={busy} onClick={() => { install(item, false) }}>
          {installing === item.installable ? t('env.action.installing') : t('env.action.install')}
        </button>
      ) : item.upgradeable && item.status === 'ok' ? (
        <button type="button" style={buttonStyle} disabled={busy} onClick={() => { install(item, true) }}>
          {installing === item.upgradeable ? (installMode === 'upgrade' ? t('env.action.upgrading') : t('env.action.installing')) : t('env.action.upgrade')}
        </button>
      ) : null}
      {item.path ? <CopyPathButton path={item.path} t={t} /> : null}
    </div>
  )

  const renderItemRow = (item: EnvCheckItem): ReactElement => {
    const color = STATUS_COLOR[item.status]
    return (
      <div key={item.id} style={rowStyle} data-env-item={item.id} data-env-status={item.status}>
        <span style={statusStyle(color)} aria-hidden="true" />
        <div style={mainStyle}>
          <div style={nameLineStyle}>
            <span>{itemLabel(t, item.id)}</span>
            <span style={tagStyle}>{item.required ? t('env.required') : t('env.optional')}</span>
            {item.version ? <span style={monoStyle}>{item.version}</span> : null}
          </div>
          <div style={detailStyle}>{detailOf(item)}</div>
          {item.path ? <div style={monoStyle}>{item.path}</div> : null}
          {hintOf(item) ? <div style={hintStyle}>{hintOf(item)}</div> : null}
        </div>
        <span style={statusTextStyle(color)}>{statusLabel(t, item.status)}</span>
        {actionsOf(item)}
      </div>
    )
  }

  const renderCapability = (capability: EnvCapabilityReport): ReactElement => {
    const color = CAPABILITY_STATE_COLOR[capability.state]
    return (
      <section
        key={capability.id}
        style={capabilityCardStyle}
        data-env-capability={capability.id}
        data-env-capability-state={capability.state}
      >
        <div style={capabilityHeadStyle}>
          <div style={mainStyle}>
            <div style={nameLineStyle}>
              <span>{pick(capability.title)}</span>
              <span style={{ ...tagStyle, color, background: 'transparent', border: `1px solid ${color}` }}>
                {t(CAPABILITY_STATE_LABEL_KEYS[capability.state])}
              </span>
              <span style={tagStyle}>{t('env.capability.items', { ready: capability.ready, total: capability.total })}</span>
            </div>
            <div style={detailStyle}>{pick(capability.summary)}</div>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flex: 'none' }}>
            <span style={statusTextStyle(color)}>{capability.percent}%</span>
            <button type="button" style={buttonStyle} disabled={busy} onClick={scan}>{t('env.rescan')}</button>
          </div>
        </div>
        <div style={progressTrackStyle}>
          <span style={{ ...progressFillStyle, width: `${capability.percent}%`, background: color }} />
        </div>
        {capability.gaps.length > 0 ? (
          <div style={gapStyle}>
            <div style={summaryLinkStyle}>{t('env.capability.gaps')}</div>
            {capability.gaps.map((gap) => {
              const gapItem = itemsById.get(gap.check) ?? unreportedItem(t, gap.check)
              return (
                <div key={gap.check} style={gapLineStyle}>
                  <span style={{ color: STATUS_COLOR[gap.status], fontWeight: 600 }}>{itemLabel(t, gap.check)}</span>
                  <span style={hintStyle}>
                    {gap.level === 'required' ? t('env.required') : t('env.optional')} · {statusLabel(t, gap.status)} · {pick(gap.impact)}
                  </span>
                  {actionsOf(gapItem)}
                </div>
              )
            })}
          </div>
        ) : <div style={{ ...detailStyle, color: STATUS_COLOR.ok }}>{t('env.capability.allMet')}</div>}
        <details style={detailsStyle}>
          <summary style={summaryLinkStyle}>{t('env.capability.requirements', { count: capability.requirements.length })}</summary>
          {capability.requirements.map((requirement) => {
            const requirementItem = itemsById.get(requirement.check) ?? unreportedItem(t, requirement.check)
            return renderItemRow(requirementItem)
          })}
        </details>
      </section>
    )
  }

  return (
    <div style={rootStyle} data-awbotdsh-link-env>
      <div style={headerStyle}>
        <div>
          <h2 style={titleStyle}>{t('env.title')}</h2>
          <p style={captionStyle}>
            {t('env.desc')}
          </p>
        </div>
        <button type="button" style={{ ...buttonStyle, visibility: tab === 'env' ? 'visible' : 'hidden' }} disabled={busy} onClick={scan}>
          {busy ? t('env.scanning') : t('env.rescan')}
        </button>
      </div>
      <div style={tabsStyle} role="tablist" aria-label={t('env.title')}>
        <button type="button" role="tab" aria-selected={tab === 'env'} style={tabStyle(tab === 'env')} onClick={() => { setTab('env') }}>
          {t('env.tab.env')}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'ports'} style={tabStyle(tab === 'ports')} onClick={() => { setTab('ports') }}>
          {t('env.tab.ports')}
        </button>
      </div>
      {tab === 'ports' ? <PortsPanel t={t} /> : <>
        {installWaiting ? (
          <OpProgress
            t={t}
            phase={installWaiting.phase}
            startedAt={installWaiting.startedAt}
            onCancel={() => { abortRef.current?.abort() }}
          />
        ) : null}
        {error ? <div style={{ ...detailStyle, color: STATUS_COLOR.missing }}>{error}</div> : null}
        {message ? <div style={{ ...detailStyle, color: STATUS_COLOR.ok }}>{message}</div> : null}
        {!report && !error ? <div style={detailStyle}>{t('env.loading')}</div> : null}
        {report ? (
          <>
            <div style={summaryStyle}>
              <span style={{ ...chipStyle, color: overallColor, borderColor: overallColor }}>
                <span style={statusStyle(overallColor)} />
                {t(OVERALL_LABEL_KEYS[report.overall])}
              </span>
              {capabilities.length > 0 ? <span style={chipStyle}>{t('env.readyCount', { ready: capabilityReady, total: capabilities.length })}</span> : null}
              {onAiRepair ? (
                <button type="button" style={buttonStyle} disabled={busy} onClick={onAiRepair}>
                  {t('env.aiRepair')}
                </button>
              ) : null}
              <span style={chipStyle}>
                {t('env.summary', report.summary)}
              </span>
              <span style={detailStyle}>{t('env.checkedAt', { time: new Date(report.checkedAt).toLocaleString() })}</span>
            </div>
            <div style={tabsStyle} role="tablist" aria-label={t('env.viewLabel')}>
              <button type="button" role="tab" aria-selected={view === 'capability'} style={tabStyle(view === 'capability')} onClick={() => { setView('capability') }}>
                {t('env.view.capability')}
              </button>
              <button type="button" role="tab" aria-selected={view === 'list'} style={tabStyle(view === 'list')} onClick={() => { setView('list') }}>
                {t('env.view.list')}
              </button>
            </div>
            {view === 'capability' ? (
              capabilities.length > 0
                ? capabilities.map(renderCapability)
                : <div style={detailStyle}>{t('env.capability.none')}</div>
            ) : (
              GROUPS.map((group) => {
                const rows = report.items.filter(item => item.group === group)
                if (rows.length === 0) return null
                return (
                  <section key={group} style={groupStyle} data-env-group={group}>
                    <h3 style={groupTitleStyle}>{t(GROUP_LABEL_KEYS[group])}</h3>
                    {rows.map(renderItemRow)}
                  </section>
                )
              })
            )}
            <OllamaCard refreshToken={report.checkedAt} t={t} />
          </>
        ) : null}
      </>}
      <ConfirmDialog
        open={confirmIpv6}
        title={t('env.confirm.ipv6Title')}
        description={t('env.confirm.ipv6')}
        confirmLabel={t('env.action.enableIpv6')}
        cancelLabel={t('confirm.cancel')}
        closeLabel={t('confirm.close')}
        onConfirm={() => { setConfirmIpv6(false); repairIpv6() }}
        onCancel={() => { setConfirmIpv6(false) }}
      />
    </div>
  )
}
