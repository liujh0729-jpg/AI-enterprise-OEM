import { createElement as h, useCallback, useEffect, useMemo, useState, type CSSProperties, type ChangeEvent, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { IconLoadingOutlineMedium, Input, SegmentedControl, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from './button.js'
import { en, NS, zh } from './locales.js'
import { projectPalette, themeStyle, useDarkMode, type ThemePackage, type ThemeState } from './themes.js'
import styles from './index.module.css'
import { SocialPanel } from './social.js'
import { normalizeHome, type Home } from './home.js'
import { WorldGlyph } from './nav-icons.js'

const API = '/api/awbotdsh/small-world'
const VISIBILITY = [['PUBLIC', 'public'], ['FOLLOWERS', 'followers'], ['FRIENDS', 'friends']] as const

type Status = {
  open?: boolean
  state?: string
  paired?: boolean
  ipv6?: string
  port?: number
  baseUrl?: string | null
  dataDir?: string
  capabilities?: { media?: boolean; structuredRepair?: boolean; electron?: boolean }
  lastHeartbeat?: number | null
  lastError?: string
}

type Ipv6Gate = {
  ready: boolean
  reason?: string
  message?: { zh?: string; en?: string }
  steps?: Array<{ id: string; title?: { zh?: string; en?: string }; detail?: { zh?: string; en?: string } }>
  checkedAt?: string
  preferredAddress?: string | null
}

type ActionResult = { result?: unknown }

async function request(action?: string, input: Record<string, unknown> = {}): Promise<{ status?: Status; result?: unknown }> {
  const response = await fetch(API, action
    ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...input }) }
    : { cache: 'no-store' })
  const data = await response.json().catch(() => ({})) as { error?: string; status?: Status } & ActionResult
  if (!response.ok) throw new Error(data.error || 'request failed')
  return data
}

function Icon({ size = 18 }: { size?: number }) {
  return h(WorldGlyph, { size })
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return h('label', { className: styles.field }, h('span', null, label), children)
}

function Result({ value, title, empty }: { value: unknown; title: string; empty: string }) {
  if (value === undefined) return null
  const rows = value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.entries(value)
    : undefined
  return h('section', { className: styles.card },
    h('div', { className: styles.cardHead }, h('h2', null, title)),
    rows
      ? h('dl', { className: styles.resultRows }, rows.map(([key, item]) =>
        h('div', { key }, h('dt', null, key), h('dd', { className: styles.wrap },
          item !== null && typeof item === 'object' ? JSON.stringify(item) : String(item)))))
      : h('pre', { className: styles.result }, value === null ? empty : JSON.stringify(value, null, 2)))
}

function Empty({ children }: { children: ReactNode }) {
  return h('div', { className: styles.emptyState }, h('span', { className: styles.emptyMark, 'aria-hidden': true }, '—'), h('p', null, children))
}

type Translator = PropsLocale<typeof NS>['t']

function WorldView({ home, t }: { home: Home; t: Translator }) {
  return <div className={styles.worldList}>
    <section className={styles.worldSection} aria-label={t('contentOverview')}>
      <div className={styles.worldSectionHead}>
        <h3>{t('blog')}</h3><Tag tone="neutral">{home.contents.length}</Tag>
      </div>
      {home.contents.length
        ? <div className={styles.plainList}>{home.contents.map(item =>
          <article className={styles.plainRow} key={item.id}>
            <strong>{item.title}</strong>
            {item.body && <p>{item.body}</p>}
          </article>)}</div>
        : <Empty>{t('emptyBlog')}</Empty>}
    </section>
    <section className={styles.worldSection}>
      <div className={styles.worldSectionHead}>
        <h3>{t('gallery')}</h3><Tag tone="neutral">{home.gallery.length}</Tag>
      </div>
      {home.gallery.length
        ? <div className={styles.plainList}>{home.gallery.map(item =>
          <article className={styles.plainRow} key={item.id}>
            <strong>{item.title}</strong>
            <p>{item.kind === 'video' ? t('video') : t('galleryItem')}</p>
          </article>)}</div>
        : <Empty>{t('emptyGallery')}</Empty>}
    </section>
    <section className={styles.worldSection}>
      <div className={styles.worldSectionHead}>
        <h3>{t('channels')}</h3><Tag tone="neutral">{home.channels.length}</Tag>
      </div>
      {home.channels.length
        ? <div className={styles.plainList}>{home.channels.map(channel =>
          <article className={styles.plainRow} key={channel.id}>
            <strong>{channel.name}</strong>
            <p>{channel.custom ? t('customChannel') : t('channel')}</p>
          </article>)}</div>
        : <Empty>{t('emptyChannels')}</Empty>}
    </section>
    <section className={styles.worldSection}>
      <div className={styles.worldSectionHead}>
        <h3>{t('live')}</h3>
        <Tag tone={home.live.active ? 'success' : 'neutral'}>{home.live.active ? t('liveActive') : t('readOnly')}</Tag>
      </div>
      <div className={styles.plainRow}>
        <span className={styles.liveDot} data-active={home.live.active ? 'true' : 'false'} />
        <p>{home.live.active ? t('liveActive') : (home.live.message || t('liveHint'))}</p>
      </div>
    </section>
    <section className={styles.worldSection}>
      <div className={styles.worldSectionHead}>
        <h3>{t('chat')}</h3><Tag tone="neutral">{home.chats.length}</Tag>
      </div>
      {home.chats.length
        ? <div className={styles.plainList}>{home.chats.map(thread =>
          <article className={styles.plainRow} key={thread.id}>
            <strong>{thread.kind === 'group' ? t('groupChat') : t('directChat')}</strong>
            <p>{`${thread.message_count} ${t('messages')}`}</p>
          </article>)}</div>
        : <Empty>{t('emptyChat')}</Empty>}
    </section>
  </div>
}

type ObsSetup = {
  whipUrl?: string
  sdpUrl?: string
  signalUrl?: string
  viewerUrl?: string
  token?: string
  host?: string
  port?: number
  active?: { active: boolean; sessionId: string | null }
  hint?: string
}

function copyText(value: string) {
  // 非安全上下文里 navigator.clipboard 可能不存在，按可空处理再写入
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard as Clipboard | undefined
  if (!clipboard?.writeText) return
  void clipboard.writeText(value).catch(() => {})
}

function LivePanel({ t, onChanged }: { t: Translator; onChanged: () => Promise<void> }) {
  const [setup, setSetup] = useState<ObsSetup | null>(null)
  const [host, setHost] = useState('')
  const [ingest, setIngest] = useState<{ active: boolean; sessionId: string | null }>({ active: false, sessionId: null })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState('')

  const loadIngest = useCallback(async () => {
    try {
      const ingestState = await request('small-world:whip-state') as { result?: { active: boolean; sessionId: string | null } }
      if (ingestState.result) setIngest(ingestState.result)
    } catch {}
  }, [])

  useEffect(() => { void loadIngest() }, [loadIngest])

  const prepare = useCallback(async () => {
    setError(''); setBusy(true); setNotice('')
    try {
      const data = await request('small-world:live-obs', { host }) as { result?: ObsSetup }
      if (!data.result?.whipUrl) throw new Error(t('obsPrepareFailed'))
      setSetup(data.result)
      setIngest(data.result.active || { active: false, sessionId: null })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }, [host, t])

  const stop = useCallback(async () => {
    setError(''); setBusy(true)
    try {
      await request('small-world:whip-stop')
      setSetup(null); setNotice(t('obsStopped'))
      await loadIngest(); await onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }, [loadIngest, onChanged, t])

  const copy = (key: string, value: string | undefined) => {
    if (!value) return
    copyText(value)
    setCopied(key)
    window.setTimeout(() => { setCopied(current => current === key ? '' : current) }, 1500)
  }

  const step = (index: number, title: string, ...body: ReactNode[]) => h('li', { className: styles.obsStep },
    h('span', { className: styles.obsStepIndex }, String(index)),
    h('div', null, h('strong', null, title), body))

  return h('section', { className: styles.card },
    h('p', { className: styles.hint }, t('obsIntro')),
    h('div', { className: styles.obsStudio },
      h('ol', { className: styles.obsSteps },
        step(1, t('obsStep1'), h('p', null, t('obsStep1Body'))),
        step(2, t('obsStep2'),
          h('div', { className: styles.obsField },
            h('span', { className: styles.muted }, t('obsHostLabel')),
            h('div', { className: styles.actions },
              h(Input, { value: host, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setHost(event.target.value) }, placeholder: t('obsHostPlaceholder'), 'aria-label': t('obsHostLabel') }),
              h(Button, { size: 'sm', variant: 'outline', disabled: busy || !setup, onClick: () => void prepare() }, t('obsRegenerate')))),
          setup
            ? h('div', { className: styles.obsField },
              h('span', { className: styles.muted }, t('obsServer')),
              h('div', { className: styles.obsValue }, h('code', null, setup.whipUrl || ''),
                h(Button, { size: 'sm', variant: 'outline', onClick: () =>{  copy('server', setup.whipUrl) } }, copied === 'server' ? t('copied') : t('copy'))),
              h('span', { className: styles.muted }, t('obsStreamKey')),
              h('div', { className: styles.obsValue }, h('code', null, t('obsStreamKeyEmpty'))))
            : h('p', { className: styles.hint }, t('obsPrepareFirst'))),
        step(3, t('obsStep3'), h('p', null, t('obsStep3Body'))),
        setup
          ? step(4, t('obsStep4'), h('div', { className: styles.obsField },
            h('span', { className: styles.muted }, t('obsViewerUrl')),
            h('div', { className: styles.obsValue }, h('code', null, setup.viewerUrl || ''),
              h(Button, { size: 'sm', variant: 'outline', onClick: () =>{  copy('viewer', setup.viewerUrl) } }, copied === 'viewer' ? t('copied') : t('copy')))))
          : null),
      h('div', { className: styles.form },
        h('div', { className: styles.obsStatus, 'data-active': ingest.active ? 'true' : 'false' },
          h('span', { className: styles.liveDot, 'data-active': ingest.active ? 'true' : 'false' }),
          h('span', null, ingest.active ? t('obsLiveActive') : t('obsLiveIdle')),
          setup || ingest.active
            ? h(Button, { size: 'sm', variant: 'outline', disabled: busy, onClick: () => void stop() }, busy ? t('loading') : t('stopLive'))
            : h(Button, { size: 'sm', variant: 'primary', disabled: busy, onClick: () => void prepare() }, busy ? t('loading') : t('obsPrepare'))),
        h('p', { className: styles.hint }, t('obsEncoderHint')),
        h('p', { className: styles.hint }, t('obsNetworkHint')),
        notice && h('p', { className: styles.hint, role: 'status' }, notice),
        error && h('p', { className: styles.error, role: 'alert' }, error))))
}

const THEME_COPY: Record<string, { zh: string; en: string; dzh: string; den: string }> = {
  indigo: { zh: '统一深色', en: 'Unified Dark', dzh: '与音视频一致的深色蓝色工作台', den: 'Dark blue workspace matching Audio / video' },
  ocean: { zh: '海蓝深色', en: 'Deep Sea', dzh: '统一深色界面上的海蓝强调色', den: 'Ocean accent on the unified dark surface' },
  forest: { zh: '松林深色', en: 'Forest Dark', dzh: '统一深色界面上的青绿强调色', den: 'Teal accent on the unified dark surface' },
  sunset: { zh: '暖橙深色', en: 'Sunset Dark', dzh: '统一深色界面上的暖橙强调色', den: 'Warm orange accent on the unified dark surface' },
  rose: { zh: '玫瑰深色', en: 'Rose Dark', dzh: '统一深色界面上的玫瑰强调色', den: 'Rose accent on the unified dark surface' },
  graphite: { zh: '石墨深色', en: 'Graphite Dark', dzh: '统一深色界面上的中性灰强调色', den: 'Neutral accent on the unified dark surface' },
}

function themeName(theme: ThemePackage, english: boolean): string {
  const copy = THEME_COPY[theme.id]
  return english ? copy?.en ?? theme.name.en : copy?.zh ?? theme.name.zh
}

function themeDescription(theme: ThemePackage, english: boolean): string {
  const copy = THEME_COPY[theme.id]
  return english ? copy?.den ?? theme.description.en : copy?.dzh ?? theme.description.zh
}

function ThemeCard({ theme, active, busy, english, t, onApply }: {
  theme: ThemePackage
  active: boolean
  busy: boolean
  english: boolean
  t: Translator
  onApply: () => void
}) {
  const palette = projectPalette(theme)
  const preview = {
    '--preview-background': palette.background,
    '--preview-surface': palette.surface,
    '--preview-muted': palette.mutedSurface,
    '--preview-foreground': palette.foreground,
    '--preview-border': palette.border,
    '--preview-primary': palette.primary,
    '--preview-soft': palette.primarySoft,
  } as CSSProperties
  return h('button', {
    type: 'button',
    className: styles.themeCard,
    'aria-pressed': active,
    'aria-label': `${t('applyTheme')}: ${themeName(theme, english)}`,
    disabled: busy,
    onClick: onApply,
  },
  h('span', { className: styles.themePreview, style: preview, 'aria-hidden': true },
    h('span', { className: styles.previewSidebar }),
    h('span', { className: styles.previewBody },
      h('span', { className: styles.previewTitle }),
      h('span', { className: styles.previewLine }),
      h('span', { className: styles.previewCards },
        h('span', null, h('span', { className: styles.previewDot }), h('span', { className: styles.previewLine })),
        h('span', null, h('span', { className: styles.previewDot }), h('span', { className: styles.previewLine }))),
      h('span', { className: styles.previewButton }))),
  h('span', { className: styles.themeCardTitle },
    h('strong', null, themeName(theme, english)),
    active && h('span', { className: styles.themeCurrent }, t('currentTheme'))),
  h('span', { className: styles.themeDescription }, themeDescription(theme, english)),
  h('span', { className: styles.themeMeta }, `${t('themeAuthor')} · ${theme.author}`))
}

function SmallWorldSettings(props: PropsLocale<typeof NS>) {
  const { t } = props
  const [section, setSection] = useState<'manage' | 'appearance'>('manage')
  const [status, setStatus] = useState<Status>()
  const [home, setHome] = useState<Home>()
  const [appearance, setAppearance] = useState<ThemeState>()
  const [themeNotice, setThemeNotice] = useState('')
  const dark = useDarkMode()
  const english = typeof document !== 'undefined' && document.documentElement.lang.toLowerCase().startsWith('en')
  const [result, setResult] = useState<unknown>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [code, setCode] = useState('')
  const [name, setName] = useState('AWBotDSH')
  const [backupPath, setBackupPath] = useState('')
  const [backupPassword, setBackupPassword] = useState('')
  const [restorePassword, setRestorePassword] = useState('')
  const [restorePath, setRestorePath] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [exportPath, setExportPath] = useState('')
  const [ipv6Gate, setIpv6Gate] = useState<Ipv6Gate | null>(null)
  const [repairing, setRepairing] = useState(false)

  const loadStatus = async () => {
    const data = await request()
    setStatus(data.status)
  }

  const loadHome = async () => {
    const data = await request('small-world:home')
    setHome(normalizeHome(data.result))
  }

  const loadThemes = async () => {
    const data = await request('small-world:themes')
    setAppearance(data.result as ThemeState)
  }

  const loadIpv6 = async () => {
    try {
      const response = await fetch('/api/link/env/ipv6-gate', { cache: 'no-store' })
      setIpv6Gate(response.ok ? await response.json() as Ipv6Gate : null)
    } catch {
      setIpv6Gate(null)
    }
  }

  const refresh = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      await Promise.all([loadStatus(), loadHome(), loadThemes(), loadIpv6()])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  const enableIpv6 = async () => {
    if (!window.confirm(t('ipv6EnableConfirm'))) return
    setRepairing(true)
    setError('')
    try {
      const response = await fetch('/api/link/env/ipv6-enable', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      const data = await response.json().catch(() => null) as { error?: string } | null
      if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`)
      await Promise.all([loadIpv6(), loadStatus()])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setRepairing(false) }
  }

  const runTheme = async (action: string, input: Record<string, unknown> = {}) => {
    setBusy(true)
    setError('')
    setThemeNotice('')
    try {
      const data = await request(action, input)
      setAppearance(data.result as ThemeState)
      setThemeNotice(t('themeApplied'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }

  const downloadTemplate = async () => {
    setBusy(true)
    setError('')
    try {
      const data = await request('small-world:theme-template')
      const blob = new Blob([`${JSON.stringify(data.result, null, 2)}\n`], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'small-world-theme-template.json'
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => { URL.revokeObjectURL(url) }, 10000)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }

  const uploadTheme = async (file: File | undefined) => {
    if (!file) return
    if (file.size > 65536) {
      setError(t('themeTooLarge'))
      return
    }
    try {
      await runTheme('small-world:theme-import', { content: await file.text() })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const run = async (action: string, input: Record<string, unknown> = {}) => {
    setBusy(true)
    setError('')
    try {
      const data = await request(action, input)
      setResult(data.result)
      await Promise.all([loadStatus(), loadHome()])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }

  const action = (label: string, id: string, variant: 'primary' | 'outline' | 'ghost' = 'outline') =>
    h(Button, { variant, size: 'sm', disabled: busy, onClick: () => void run(id) }, label)

  // 交互回调在渲染函数体内建好，JSX 属性只引用已有标识符（react-perf 禁止就地新建函数）。
  const onEnableIpv6 = useCallback(() => { void enableIpv6() }, [enableIpv6])
  const onRecheckIpv6 = useCallback(() => { void loadIpv6() }, [loadIpv6])
  const onDownloadTemplate = useCallback(() => { void downloadTemplate() }, [downloadTemplate])
  const onResetTheme = useCallback(() => { void runTheme('small-world:theme-set', { id: 'indigo' }) }, [runTheme])
  const onCodeChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setCode(event.target.value) }, [])
  const onNameChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setName(event.target.value) }, [])
  const onPair = useCallback(() => { void run('small-world:pair', { code, name }) }, [run, code, name])
  const onBackupPathChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setBackupPath(event.target.value) }, [])
  const onBackupPasswordChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setBackupPassword(event.target.value) }, [])
  const onBackup = useCallback(() => { void run('small-world:backup', { destination: backupPath, password: backupPassword }) }, [run, backupPath, backupPassword])
  const onRestorePathChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setRestorePath(event.target.value) }, [])
  const onRestorePasswordChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setRestorePassword(event.target.value) }, [])
  const onConfirmationChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setConfirmation(event.target.value) }, [])
  const onRestoreInspect = useCallback(() => { void run('small-world:restore-inspect', { filename: restorePath, password: restorePassword }) }, [run, restorePath, restorePassword])
  const onRestore = useCallback(() => { void run('small-world:restore', { filename: restorePath, password: restorePassword, confirmation }) }, [run, restorePath, restorePassword, confirmation])
  const onExportPathChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setExportPath(event.target.value) }, [])
  const onExportSource = useCallback(() => { void run('small-world:source-export', { destination: exportPath }) }, [run, exportPath])
  const onOpenAdmin = useCallback(() => {
    if (!status?.open || !status.baseUrl) return
    try {
      const url = new URL(status.baseUrl)
      if (url.protocol !== 'http:') throw new Error('invalid admin URL')
      url.pathname = '/admin'
      window.open(url.href, '_blank', 'noopener,noreferrer')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [status])

  const ipv6Steps = (ipv6Gate?.steps ?? [])
    .map(step => english ? step.title?.en : step.title?.zh)
    .filter((value): value is string => Boolean(value))
  const ipv6Card = ipv6Gate ? (
    <section className={styles.card}>
      <div className={styles.cardHead}>
        <h2>{t('ipv6Title')}</h2>
        <Tag tone={ipv6Gate.ready ? 'success' : 'neutral'}>{ipv6Gate.ready ? t('ipv6ReadyTag') : t('ipv6BlockedTag')}</Tag>
      </div>
      <p className={styles.hint}>
        {ipv6Gate.ready
          ? t('ipv6Ready') + (ipv6Gate.preferredAddress ? ` · ${ipv6Gate.preferredAddress}` : '')
          : (english ? ipv6Gate.message?.en : ipv6Gate.message?.zh) || t('ipv6Required')}
      </p>
      {!ipv6Gate.ready && ipv6Steps.length > 0 ? (
        <ul className={styles.hint}>{ipv6Steps.slice(0, 5).map((step, index) => <li key={`${index}-${step}`}>{step}</li>)}</ul>
      ) : null}
      {!ipv6Gate.ready ? (
        <div className={styles.actions}>
          <Button variant="primary" size="sm" disabled={busy || repairing} onClick={onEnableIpv6}>{repairing ? t('ipv6Enabling') : t('ipv6Enable')}</Button>
          <Button variant="outline" size="sm" disabled={busy || repairing} onClick={onRecheckIpv6}>{t('ipv6Recheck')}</Button>
        </div>
      ) : null}
    </section>
  ) : null

  return <div className={styles.settingsPanel} style={themeStyle(appearance?.theme, dark)} aria-busy={busy}>
    {busy && <div className={styles.progress} role="status"><IconLoadingOutlineMedium size={14} />{t('loading')}</div>}
    {error && <div className={styles.error} role="alert">{`${t('failed')}：${error}`}</div>}
    <div className={styles.settingsTabs}>
      <SegmentedControl
        id="small-world-settings-tab"
        value={section}
        label={t('title')}
        options={[
          { value: 'manage', label: t('settingsRuntime') },
          { value: 'appearance', label: t('appearance') },
        ]}
        onChange={setSection}
      />
    </div>
    {section === 'appearance'
      ? <div role="tabpanel" id="small-world-settings-tab-appearance-panel" aria-labelledby="small-world-settings-tab-appearance" className={styles.appearance}>
        <div className={styles.card}>
          <div className={styles.cardHead}><h2>{t('presetThemes')}</h2>{appearance && <Tag tone="neutral">{themeName(appearance.theme, english)}</Tag>}</div>
          <p className={styles.hint}>{t('appearanceHint')}</p>
          {themeNotice && <p className={styles.themeNotice} role="status">{themeNotice}</p>}
          {appearance
            ? <div className={styles.themeGrid}>{appearance.themes.map(theme => h(ThemeCard, {
              key: theme.id,
              theme,
              active: appearance.activeId === theme.id,
              busy,
              english,
              t,
              onApply: () => void runTheme('small-world:theme-set', { id: theme.id }),
            }))}</div>
            : <div className={styles.loading}><IconLoadingOutlineMedium size={18} />{t('loading')}</div>}
        </div>
        <div className={styles.card}>
          <h2>{t('uploadTheme')}</h2>
          <p className={styles.hint}>{t('themeUploadHint')}</p>
          <div className={styles.themeUpload}>
            <Field label={t('uploadTheme')}>
              <input
                id="small-world-theme-file"
                className={styles.fileInput}
                type="file"
                accept=".json,application/json"
                disabled={busy}
                onChange={(event) => {
                  const input = event.currentTarget
                  const file = input.files?.[0]
                  void uploadTheme(file).finally(() => { input.value = '' })
                }}
              />
            </Field>
            <div className={styles.actions}>
              <Button variant="outline" size="sm" disabled={busy} onClick={onDownloadTemplate}>{t('downloadTemplate')}</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={onResetTheme}>{t('resetTheme')}</Button>
            </div>
          </div>
          <p className={styles.hint}>{t('templateHint')}</p>
        </div>
      </div>
      : <main role="tabpanel" id="small-world-settings-tab-manage-panel" aria-labelledby="small-world-settings-tab-manage" className={styles.grid}>
        {ipv6Card}
        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2>{t('status')}</h2>
            {status && <Tag tone={status.open ? 'success' : 'neutral'}>{status.open ? t('opened') : t('closed')}</Tag>}
          </div>
          <dl className={styles.facts}>
            <div><dt>{t('paired')}</dt><dd>{status?.paired ? t('paired') : t('unpaired')}</dd></div>
            <div><dt>{t('address')}</dt><dd className={styles.wrap}>{status?.baseUrl || '—'}</dd></div>
            <div><dt>{t('dataDir')}</dt><dd className={styles.wrap}>{status?.dataDir || '—'}</dd></div>
            {status?.lastError && <div><dt>{t('failed')}</dt><dd>{status.lastError}</dd></div>}
          </dl>
          <div className={styles.actions}>
            {action(t('diagnose'), 'small-world:ipv6')}
            {action(t('open'), 'small-world:open', 'primary')}
            {action(t('close'), 'small-world:close')}
            <Button variant="outline" size="sm" disabled={!status?.open || !status.baseUrl} onClick={onOpenAdmin}>{t('openAdmin')}</Button>
          </div>
          {!status?.open && <p className={styles.hint}>{t('openAdminHint')}</p>}
        </section>
        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2>{t('camera')}</h2>
            <Tag tone={status?.capabilities?.media ? 'success' : 'neutral'}>{status?.capabilities?.media ? t('supported') : t('unsupported')}</Tag>
          </div>
          <p className={styles.hint}>{t('cameraHint')}</p>
        </section>
        <section className={styles.card}>
          <h2>{t('capabilities')}</h2>
          <div className={styles.capabilities}>
            <div><span>{t('repair')}</span><Tag tone={status?.capabilities?.structuredRepair ? 'success' : 'neutral'}>{status?.capabilities?.structuredRepair ? t('supported') : t('unsupported')}</Tag></div>
          </div>
          <p className={styles.hint}>{t('pairHint')}</p>
          <div className={styles.form}>
            <Field label={t('code')}><Input value={code} inputMode="numeric" maxLength={6} placeholder="000000" onChange={onCodeChange} /></Field>
            <Field label={t('name')}><Input value={name} maxLength={80} onChange={onNameChange} /></Field>
            <Button variant="primary" size="sm" disabled={busy || !/^\d{6}$/.test(code)} onClick={onPair}>{t('submitPair')}</Button>
          </div>
          <div className={styles.formRow}>
            <Field label={t('visibilityLabel')}>
              <div className={styles.visibility}>
                {VISIBILITY.map(([value, label]) => h(Button, {
                  key: value,
                  variant: home?.visibility === value ? 'primary' : 'outline',
                  size: 'sm',
                  'aria-pressed': home?.visibility === value,
                  disabled: busy,
                  onClick: () => void run('small-world:visibility', { visibility: value }),
                }, t(label)))}
              </div>
            </Field>
          </div>
        </section>
        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2>{t('tasksTitle')}</h2>
            <Tag tone="neutral">{t('tasksLocal')}</Tag>
          </div>
          <p className={styles.hint}>{t('tasksHint')}</p>
          <div className={styles.actions}>
            {action(t('tasksSync'), 'small-world:tasks-sync')}
          </div>
        </section>
        <section className={styles.card}>
          <h2>{t('backup')}</h2><p className={styles.hint}>{t('backupHint')}</p>
          <div className={styles.form}>
            <Field label={t('destination')}><Input value={backupPath} onChange={onBackupPathChange} placeholder={t('backupPlaceholder')} /></Field>
            <Field label={t('backupPassword')}><Input type="password" value={backupPassword} autoComplete="new-password" onChange={onBackupPasswordChange} /></Field>
            <Button variant="primary" size="sm" disabled={busy || !backupPath || backupPassword.length < 10} onClick={onBackup}>{t('createBackup')}</Button>
          </div>
        </section>
        <section className={styles.card}>
          <h2>{t('restore')}</h2><p className={styles.hint}>{t('restoreHint')}</p>
          <div className={styles.form}>
            <Field label={t('filename')}><Input value={restorePath} onChange={onRestorePathChange} /></Field>
            <Field label={t('restorePassword')}><Input type="password" value={restorePassword} autoComplete="current-password" onChange={onRestorePasswordChange} /></Field>
            <Field label={t('confirmation')}><Input value={confirmation} onChange={onConfirmationChange} placeholder={t('restorePlaceholder')} /></Field>
            <div className={styles.actions}>
              <Button variant="outline" size="sm" disabled={busy || !restorePath || restorePassword.length < 10} onClick={onRestoreInspect}>{t('inspectRestore')}</Button>
              <Button variant="outline" size="sm" disabled={busy || !restorePath || restorePassword.length < 10 || !confirmation} onClick={onRestore}>{t('restore')}</Button>
            </div>
          </div>
        </section>
        <section className={styles.card}>
          <h2>{t('source')}</h2>
          <div className={styles.form}>
            <Field label={t('exportPath')}><Input value={exportPath} onChange={onExportPathChange} /></Field>
            <div className={styles.actions}>
              {action(t('sourceState'), 'small-world:source-state')}
              <Button variant="outline" size="sm" disabled={busy || !exportPath} onClick={onExportSource}>{t('exportSource')}</Button>
            </div>
          </div>
        </section>
      </main>}
    <Result value={result} title={t('resultTitle')} empty={t('empty')} />
  </div>
}

function SmallWorld(props: PropsLocale<typeof NS>) {
  const { t } = props
  const [status, setStatus] = useState<Status>()
  const [home, setHome] = useState<Home>()
  const [appearance, setAppearance] = useState<ThemeState>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const dark = useDarkMode()

  const loadStatus = async () => {
    const data = await request()
    setStatus(data.status)
  }

  const loadHome = async () => {
    const data = await request('small-world:home')
    setHome(normalizeHome(data.result))
  }

  const loadThemes = async () => {
    const data = await request('small-world:themes')
    setAppearance(data.result as ThemeState)
  }

  const refresh = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      await Promise.all([loadStatus(), loadHome(), loadThemes()])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  const run = async (action: string) => {
    setBusy(true)
    setError('')
    try {
      await request(action)
      await Promise.all([loadStatus(), loadHome()])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }

  const openVisitor = useCallback(() => {
    if (!status?.open || !status.baseUrl) return
    try {
      const url = new URL(status.baseUrl)
      if (url.protocol !== 'http:') throw new Error('invalid visitor URL')
      window.open(url.href, '_blank', 'noopener,noreferrer')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [status])
  const onRefresh = useCallback(() => { void refresh() }, [refresh])
  const onLiveChanged = useCallback(async () => { await Promise.all([loadStatus(), loadHome()]) }, [loadStatus, loadHome])
  const renderLive = useCallback(() => h(LivePanel, { t, onChanged: onLiveChanged }), [t, onLiveChanged])
  const renderWorld = useCallback(() => home
    ? h(WorldView, { home, t })
    : <div className={styles.loading}><IconLoadingOutlineMedium size={18} />{t('loadingHome')}</div>, [home, t])

  const themeStyleValues = useMemo(() => themeStyle(appearance?.theme, dark), [appearance, dark])

  return <div className={styles.page} style={themeStyleValues} aria-busy={busy}>
    <header className={styles.header}>
      <div className={styles.heading}>
        <span className={styles.mark}><Icon size={24} /></span>
        <div><h1>{t('title')}</h1></div>
      </div>
      <div className={styles.actions}>
        {status && <Tag tone={status.open ? 'success' : 'neutral'}>{status.open ? t('opened') : t('closed')}</Tag>}
        <Button size="sm" disabled={busy} onClick={onRefresh}>{t('refresh')}</Button>
        {status?.open
          ? h(Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => void run('small-world:close') }, t('close'))
          : h(Button, { variant: 'primary', size: 'sm', disabled: busy, onClick: () => void run('small-world:open') }, t('open'))}
        <Button variant="outline" size="sm" disabled={busy || !status?.open || !status.baseUrl} onClick={openVisitor}>{t('browseWorld')}</Button>
      </div>
    </header>
    {busy && <div className={styles.progress} role="status"><IconLoadingOutlineMedium size={14} />{t('loading')}</div>}
    {error && <div className={styles.error} role="alert">{`${t('failed')}：${error}`}</div>}
    {!status && !busy && !error && <div className={styles.loading} role="status"><IconLoadingOutlineMedium size={18} />{t('loading')}</div>}
    <div className={styles.warning} role="note">{t('warningShort')}</div>
    <SocialPanel request={request} t={t} renderWorld={renderWorld} renderLive={renderLive} />
  </div>
}

export const inject = ['slots', 'locale']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'small-world: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'small-world', locale: NS }, SmallWorld))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'small-world', order: 43, locale: NS, label: () => t('title') }, Icon))
  ctx.slots.inject('settings.app.application', () => ctx.slots.register({ name: 'settings.app.application', id: 'small-world', order: 5, locale: NS, label: () => t('title') }, SmallWorldSettings))
}
