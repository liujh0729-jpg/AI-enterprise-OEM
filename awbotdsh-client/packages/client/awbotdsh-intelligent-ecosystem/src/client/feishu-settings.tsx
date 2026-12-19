/**
 * 「应用基础设置 → 应用 → 飞书设置」卡片：应用凭证、飞书 CLI、授权登录、
 * 默认身份与安全设置以及最近调用审计。全部读写走 `/api/intelligent-work/feishu/*`；
 * App Secret 只写不读：输入后只提交一次，不回显、不落状态、不进错误信息。
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { InsightKey, NS as InsightNS } from './locales.ts'

const IW = '/api/intelligent-work/feishu'
const POLL_INTERVAL_MS = 2500

type Translate = PropsLocale<typeof InsightNS>['t']

type Brand = 'feishu' | 'lark'
type Identity = 'user' | 'bot'

interface CliStatus {
  available: boolean
  version: string
  expectedVersion: string
  path: string
  source: string
  bundled: boolean
  updateAvailable?: boolean | string
  latestVersion?: string
  lastError?: string
}

interface AuthStatus {
  loggedIn: boolean
  identity: Identity | ''
  userName?: string
  openId?: string
  scopes?: string[]
  missingScopes?: string[]
}

interface FeishuSettings {
  defaultIdentity: Identity
  enabledDomains: string[]
  writeConfirm: boolean
  auditRetentionDays: number
  autoUpgrade: boolean
}

interface PendingAuth {
  deviceCode: string
  verificationUrl: string
  qrDataUrl?: string
  expiresAt?: number | string
}

interface FeishuStatus {
  configured: boolean
  appId: string
  brand: Brand
  appSecretSaved: boolean
  cli: CliStatus
  auth: AuthStatus
  settings: FeishuSettings
  pendingAuth: PendingAuth | null
  auditCount: number
}

interface AuditItem {
  at?: string
  iso?: string
  ts?: number
  action: string
  domain?: string
  identity?: string
  ok: boolean
  code?: string
  error?: string
  durationMs?: number
}

/** 授权相关接口可能返回整份状态、`{ status, pendingAuth }`、或直接的 pending / 轮询结果。 */
type StatusResponse = Partial<FeishuStatus> & {
  status?: FeishuStatus | string
  ok?: boolean
  error?: string
  hint?: string
  code?: string
  /** `auth/start` 直接返回 pendingAuth 字段。 */
  deviceCode?: string
  verificationUrl?: string
  qrDataUrl?: string
  expiresAt?: number | string
}

interface UpgradeResponse {
  ok?: boolean
  available?: boolean
  updated?: boolean
  currentVersion?: string
  latestVersion?: string
  version?: string
  error?: string
  hint?: string
  cli?: CliStatus
}

const DEFAULT_SETTINGS: FeishuSettings = {
  defaultIdentity: 'user',
  enabledDomains: [],
  writeConfirm: false,
  auditRetentionDays: 30,
  autoUpgrade: true,
}

const DOMAINS: ReadonlyArray<{ id: string; labelKey: InsightKey }> = [
  { id: 'im', labelKey: 'feishu.domain.im' },
  { id: 'docs', labelKey: 'feishu.domain.doc' },
  { id: 'drive', labelKey: 'feishu.domain.drive' },
  { id: 'base', labelKey: 'feishu.domain.base' },
  { id: 'calendar', labelKey: 'feishu.domain.calendar' },
  { id: 'meeting', labelKey: 'feishu.domain.meeting' },
  { id: 'mail', labelKey: 'feishu.domain.mail' },
  { id: 'task', labelKey: 'feishu.domain.task' },
  { id: 'whiteboard', labelKey: 'feishu.domain.whiteboard' },
]
const ALL_DOMAIN_IDS: string[] = DOMAINS.map(domain => domain.id)

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const data = await response.json().catch(() => null) as (Record<string, unknown> & { error?: string; error_message?: string }) | null
  if (!response.ok || (data !== null && typeof data.error === 'string' && data.error !== '')) {
    const detail = (data !== null ? (data.error_message || data.error) : undefined) || String(response.status)
    throw new Error(detail)
  }
  return data as T
}

const get = <T,>(url: string): Promise<T> => request<T>(url)
const post = <T,>(url: string, body: Record<string, unknown> = {}): Promise<T> =>
  request<T>(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

const getStatus = (): Promise<FeishuStatus> => get<FeishuStatus>(`${IW}/status`)

async function getAudit(): Promise<AuditItem[]> {
  const raw = await get<{ items?: AuditItem[]; entries?: AuditItem[] } | AuditItem[]>(`${IW}/audit?limit=20`)
  return Array.isArray(raw) ? raw : (raw.items ?? raw.entries ?? [])
}

function auditTime(item: AuditItem): string {
  if (typeof item.at === 'string' && item.at !== '') return item.at
  if (typeof item.iso === 'string' && item.iso !== '') return item.iso
  if (typeof item.ts === 'number' && Number.isFinite(item.ts)) return new Date(item.ts).toISOString()
  return '-'
}

function expiresDeadline(value: number | string | undefined): number | null {
  if (value === undefined || value === '') return null
  const ms = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function expiresLabel(value: number | string): string {
  const ms = expiresDeadline(value)
  return ms === null ? String(value) : new Date(ms).toLocaleString()
}

function describeError(error: unknown, t: Translate): string {
  const detail = error instanceof Error ? error.message : ''
  return detail === '' ? t('feishu.requestFailed') : t('feishu.requestFailedDetail', { detail })
}

function identityText(value: string, t: Translate): string {
  if (value === 'user') return t('feishu.identityUser')
  if (value === 'bot') return t('feishu.identityBot')
  if (value === '' || value === 'none') return '-'
  return value
}

/** 从授权接口响应中取完整状态：只接受对象形态的 status，字符串 status 属于轮询结果。 */
function fullStatusOf(result: StatusResponse): FeishuStatus | null {
  if (typeof result.status === 'object') return result.status
  if (
    result.configured !== undefined
    && result.appId !== undefined
    && result.brand !== undefined
    && result.cli !== undefined
    && result.auth !== undefined
    && result.settings !== undefined
    && result.auditCount !== undefined
  ) return result as FeishuStatus
  return null
}

/** 响应里显式携带 pendingAuth 时以它为准，否则回落到完整状态里的 pendingAuth。 */
function pendingOf(result: StatusResponse, full: FeishuStatus | null): PendingAuth | null | undefined {
  if (result.pendingAuth !== undefined) return result.pendingAuth
  if (full === null) return undefined
  return full.pendingAuth
}

/** `auth/start` 在真实后端里直接返回 pendingAuth 对象（deviceCode + verificationUrl）。 */
function directPendingOf(result: StatusResponse): PendingAuth | null {
  if (typeof result.deviceCode !== 'string' || result.deviceCode === '') return null
  if (typeof result.verificationUrl !== 'string' || result.verificationUrl === '') return null
  const pending: PendingAuth = { deviceCode: result.deviceCode, verificationUrl: result.verificationUrl }
  if (typeof result.qrDataUrl === 'string' && result.qrDataUrl !== '') pending.qrDataUrl = result.qrDataUrl
  if (result.expiresAt !== undefined) pending.expiresAt = result.expiresAt
  return pending
}

function normalizeDomains(value: string[]): string[] {
  const list = value.length > 0 ? value : ALL_DOMAIN_IDS
  const out: string[] = []
  for (const item of list) {
    const id = item === 'doc' ? 'docs' : item
    if (ALL_DOMAIN_IDS.includes(id) && !out.includes(id)) out.push(id)
  }
  return out
}

const cardStyle = {
  border: '1px solid var(--dsw-alias-border-l3,#e5e7eb)',
  borderRadius: 12,
  padding: 14,
  display: 'flex',
  flexDirection: 'column' as const,
  gap: 10,
  background: 'var(--dsw-alias-bg-layer-2,#fff)',
}
const rowStyle = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' as const }
const fieldStyle = { display: 'flex', flexDirection: 'column' as const, gap: 4 }
const inputStyle = {
  height: 30,
  padding: '0 8px',
  borderRadius: 8,
  border: '1px solid var(--dsw-alias-border-l3,#e5e7eb)',
  background: 'transparent',
  color: 'inherit',
  fontSize: 13,
  minWidth: 200,
}
const hintStyle = { margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }
const errorStyle = { ...hintStyle, color: 'var(--dsw-alias-state-error-primary,#b91c1c)' }
const okStyle = { ...hintStyle, color: 'var(--dsw-alias-state-success-primary,#047857)' }
const warnStyle = { ...hintStyle, color: 'var(--dsw-alias-state-warning-primary,#b45309)' }
const titleStyle = { fontSize: 14 }
const pendingStyle = {
  border: '1px dashed var(--dsw-alias-border-l3,#e5e7eb)',
  borderRadius: 10,
  padding: 10,
  display: 'flex',
  flexDirection: 'column' as const,
  gap: 8,
}
const linkStyle = { fontSize: 13, color: 'var(--dsw-alias-label-link-primary,#2563eb)' }
const auditListStyle = { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' as const, gap: 4 }
const auditRowStyle = { display: 'flex', gap: 8, flexWrap: 'wrap' as const, alignItems: 'center', fontSize: 12 }

/**
 * 应用基础设置里的飞书设置卡片。
 * @param props - 插槽注入的语言命名空间座位（`t`）与运行时属性。
 * @returns 飞书设置卡片元素树。
 */
export function FeishuSettingsCard({ t }: PropsLocale<typeof InsightNS>): ReactNode {
  const [status, setStatus] = useState<FeishuStatus | null>(null)
  const [audit, setAudit] = useState<AuditItem[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<{ text: string; good: boolean } | null>(null)
  const [appId, setAppId] = useState('')
  const [appSecret, setAppSecret] = useState('')
  const [brand, setBrand] = useState<Brand>('feishu')
  const [pendingAuth, setPendingAuth] = useState<PendingAuth | null>(null)
  const [settingsForm, setSettingsForm] = useState<FeishuSettings>(DEFAULT_SETTINGS)

  const loggedIn = status?.auth.loggedIn === true

  const applyStatus = useCallback((next: FeishuStatus): void => {
    setStatus(next)
    setAppId(next.appId)
    setBrand(next.brand === 'lark' ? 'lark' : 'feishu')
    const nextSettings = next.settings
    setSettingsForm({
      defaultIdentity: nextSettings.defaultIdentity === 'bot' ? 'bot' : 'user',
      enabledDomains: normalizeDomains(nextSettings.enabledDomains),
      writeConfirm: nextSettings.writeConfirm,
      auditRetentionDays: nextSettings.auditRetentionDays,
      autoUpgrade: nextSettings.autoUpgrade,
    })
    setPendingAuth(next.pendingAuth)
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    const [next, items] = await Promise.all([getStatus(), getAudit().catch((_error: unknown) => null)])
    applyStatus(next)
    if (items !== null) setAudit(items)
  }, [applyStatus])

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      await refresh()
    } catch (error) {
      setNotice({ text: describeError(error, t), good: false })
    } finally {
      setLoading(false)
    }
  }, [refresh])

  useEffect(() => { void load() }, [load])

  const run = useCallback(async (key: string, action: () => Promise<string>, after?: () => Promise<void>): Promise<void> => {
    setBusy(key)
    setNotice(null)
    try {
      const done = await action()
      if (after !== undefined) await after()
      setNotice({ text: done, good: true })
    } catch (error) {
      setNotice({ text: describeError(error, t), good: false })
    } finally {
      setBusy('')
    }
  }, [])

  const pollAuth = useCallback(async (deviceCode: string, cancelled: () => boolean): Promise<'continue' | 'stop'> => {
    let result: StatusResponse
    try {
      result = await post<StatusResponse>(`${IW}/auth/poll`, { deviceCode })
    } catch (error) {
      if (!cancelled()) setNotice({ text: describeError(error, t), good: false })
      return 'stop'
    }
    if (cancelled()) return 'stop'
    const full = fullStatusOf(result)
    const nextAuth = full !== null ? full.auth : result.auth
    const nextPending = pendingOf(result, full)
    if (full !== null) setStatus(full)
    else if (result.auth !== undefined) {
      const auth = result.auth
      setStatus(prev => (prev === null ? prev : { ...prev, auth }))
    }
    if (nextAuth?.loggedIn === true || result.status === 'authorized') {
      setPendingAuth(null)
      setNotice({ text: t('feishu.authSuccess'), good: true })
      if (full === null) {
        const refreshed = await getStatus().catch((_error: unknown) => null)
        if (!cancelled() && refreshed !== null) applyStatus(refreshed)
      }
      return 'stop'
    }
    if (result.status === 'pending') {
      if (nextPending !== undefined && nextPending !== null) setPendingAuth(nextPending)
      return 'continue'
    }
    if (result.status === 'failed' || result.ok === false) {
      if (nextPending === null) setPendingAuth(null)
      else if (nextPending !== undefined) setPendingAuth(nextPending)
      const detail = result.error || result.hint || ''
      setNotice({ text: detail === '' ? t('feishu.authFailed') : t('feishu.requestFailedDetail', { detail }), good: false })
      return 'stop'
    }
    if (nextPending === null) {
      setPendingAuth(null)
      setNotice({ text: t('feishu.authExpired'), good: false })
      return 'stop'
    }
    if (nextPending !== undefined) setPendingAuth(nextPending)
    return 'continue'
  }, [applyStatus, t])

  const pendingDeviceCode = pendingAuth?.deviceCode
  const pendingExpiresAt = pendingAuth?.expiresAt
  const reload = useCallback((): void => { void load() }, [load])

  useEffect(() => {
    if (pendingDeviceCode === undefined || pendingDeviceCode === '' || loggedIn) return
    let cancelled = false
    const isCancelled = (): boolean => cancelled
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async (): Promise<void> => {
      if (isCancelled()) return
      const deadline = expiresDeadline(pendingExpiresAt)
      if (deadline !== null && deadline <= Date.now()) {
        setPendingAuth(null)
        setNotice({ text: t('feishu.authExpired'), good: false })
        return
      }
      const outcome = await pollAuth(pendingDeviceCode, isCancelled)
      if (!isCancelled() && outcome === 'continue') {
        timer = setTimeout(() => { void tick() }, POLL_INTERVAL_MS)
      }
    }
    timer = setTimeout(() => { void tick() }, POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [pendingDeviceCode, pendingExpiresAt, loggedIn, pollAuth])

  const saveConfig = useCallback((): void => {
    const id = appId.trim()
    const secret = appSecret.trim()
    if (id === '') {
      setNotice({ text: t('feishu.appIdRequired'), good: false })
      return
    }
    void run('config', async () => {
      await post(`${IW}/config`, secret === '' ? { appId: id, brand } : { appId: id, appSecret: secret, brand })
      setAppSecret('')
      return t('feishu.configSaved')
    }, refresh)
  }, [appId, appSecret, brand, refresh, run])

  const clearConfig = useCallback((): void => {
    if (!window.confirm(t('feishu.clearConfigConfirm'))) return
    void run('clearConfig', async () => {
      await post(`${IW}/config/clear`)
      setAppSecret('')
      return t('feishu.configCleared')
    }, refresh)
  }, [refresh, run])

  const installCli = useCallback((): void => {
    void run('cliInstall', async () => {
      await post(`${IW}/cli/install`)
      return t('feishu.cliInstalled')
    }, refresh)
  }, [refresh, run])

  const checkCliUpdate = useCallback((): void => {
    void run('cliCheck', async () => {
      const result = await post<UpgradeResponse>(`${IW}/cli/upgrade`, { checkOnly: true })
      if (result.ok === false) throw new Error(result.error || result.hint || t('feishu.requestFailed'))
      const version = result.latestVersion || result.cli?.latestVersion || (typeof result.cli?.updateAvailable === 'string' ? result.cli.updateAvailable : '')
      const available = result.available === true || result.cli?.updateAvailable === true || version !== ''
      return available
        ? t('feishu.cliUpdateAvailable', { version: version || '-' })
        : t('feishu.cliUpToDate')
    }, refresh)
  }, [refresh, run, t])

  const upgradeCli = useCallback((): void => {
    void run('cliUpgrade', async () => {
      const result = await post<UpgradeResponse>(`${IW}/cli/upgrade`, {})
      if (result.ok === false) throw new Error(result.error || result.hint || t('feishu.requestFailed'))
      if (result.updated === false && result.available === false) return t('feishu.cliUpToDate')
      return result.version !== undefined && result.version !== ''
        ? t('feishu.cliUpgraded') + ' ' + result.version
        : t('feishu.cliUpgraded')
    }, refresh)
  }, [refresh, run, t])

  const startAuth = useCallback((): void => {
    void (async () => {
      setBusy('authStart')
      setNotice(null)
      try {
        const domains = [...settingsForm.enabledDomains]
        const body: Record<string, unknown> = domains.length > 0 ? { domains } : { recommend: true }
        const result = await post<StatusResponse>(`${IW}/auth/start`, body)
        const full = fullStatusOf(result)
        if (full !== null) setStatus(full)
        else if (result.auth !== undefined) {
          const nextAuth = result.auth
          setStatus(prev => (prev === null ? prev : { ...prev, auth: nextAuth }))
        }
        const nextAuth = full !== null ? full.auth : result.auth
        const nextPending = pendingOf(result, full) ?? directPendingOf(result)
        if (nextPending !== null) {
          setPendingAuth(nextPending)
          return
        }
        if (nextAuth?.loggedIn === true) {
          setPendingAuth(null)
          setNotice({ text: t('feishu.authSuccess'), good: true })
          return
        }
        setPendingAuth(null)
        setNotice({ text: t('feishu.authFailed'), good: false })
      } catch (error) {
        setNotice({ text: describeError(error, t), good: false })
      } finally {
        setBusy('')
      }
    })()
  }, [settingsForm.enabledDomains])

  const logout = useCallback((): void => {
    if (!window.confirm(t('feishu.logoutConfirm'))) return
    void run('logout', async () => {
      await post(`${IW}/auth/logout`)
      setPendingAuth(null)
      return t('feishu.loggedOut')
    }, refresh)
  }, [refresh, run])

  const toggleDomain = useCallback((id: string, checked: boolean): void => {
    setSettingsForm(prev => ({
      ...prev,
      enabledDomains: checked
        ? (prev.enabledDomains.includes(id) ? prev.enabledDomains : [...prev.enabledDomains, id])
        : prev.enabledDomains.filter(item => item !== id),
    }))
  }, [])

  const saveSettings = useCallback((): void => {
    void run('settings', async () => {
      await post(`${IW}/settings`, {
        defaultIdentity: settingsForm.defaultIdentity,
        enabledDomains: settingsForm.enabledDomains,
        writeConfirm: settingsForm.writeConfirm,
        auditRetentionDays: settingsForm.auditRetentionDays,
        autoUpgrade: settingsForm.autoUpgrade,
      })
      return t('feishu.settingsSaved')
    }, refresh)
  }, [refresh, run, settingsForm])

  const clearAudit = useCallback((): void => {
    if (!window.confirm(t('feishu.clearAuditConfirm'))) return
    void run('clearAudit', async () => {
      await post(`${IW}/audit/clear`)
      return t('feishu.auditCleared')
    }, refresh)
  }, [refresh, run])

  if (loading && status === null) return <p style={hintStyle}>{t('feishu.loading')}</p>
  if (status === null) {
    return <section style={cardStyle}>
      <p style={errorStyle}>{notice === null ? t('feishu.loadFailed') : notice.text}</p>
      <div style={rowStyle}>
        <Button size="sm" variant="outline" disabled={loading} onClick={reload}>
          {loading ? t('feishu.working') : t('feishu.refresh')}
        </Button>
      </div>
    </section>
  }

  const cli = status.cli
  const auth = status.auth
  const busyAny = busy !== ''
  const updateVersion = cli.updateAvailable === true
    ? (cli.latestVersion ?? '')
    : (typeof cli.updateAvailable === 'string' ? cli.updateAvailable : null)

  return <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <section style={cardStyle}>
      <div style={rowStyle}>
        <strong style={{ fontSize: 14, flex: 1 }}>{t('feishu.settingsTitle')}</strong>
        <Button size="sm" variant="outline" disabled={busyAny || loading} onClick={reload}>
          {loading ? t('feishu.working') : t('feishu.refresh')}
        </Button>
      </div>
      <div style={rowStyle}>
        <span style={status.configured ? okStyle : hintStyle}>{status.configured ? t('feishu.configured') : t('feishu.notConfigured')}</span>
        <span style={hintStyle}>{status.appId === '' ? '-' : status.appId}</span>
        <span style={hintStyle}>{status.brand === 'lark' ? t('feishu.brandLark') : t('feishu.brandFeishu')}</span>
        <span style={status.appSecretSaved ? okStyle : hintStyle}>{status.appSecretSaved ? t('feishu.secretSaved') : t('feishu.secretNotSaved')}</span>
        <span style={hintStyle}>{t('feishu.auditCount', { count: status.auditCount })}</span>
      </div>
    </section>

    <section style={cardStyle}>
      <strong style={titleStyle}>{t('feishu.credentials')}</strong>
      <p style={hintStyle}>{t('feishu.credentialsHint')}</p>
      <div style={rowStyle}>
        <label style={fieldStyle}>
          <span style={hintStyle}>{t('feishu.appId')}</span>
          <input
            style={inputStyle}
            value={appId}
            placeholder={t('feishu.appIdPlaceholder')}
            autoComplete="off"
            disabled={busyAny}
            onChange={(event) => { setAppId(event.target.value) }}
          />
        </label>
        <label style={fieldStyle}>
          <span style={hintStyle}>{t('feishu.appSecret')}</span>
          <input
            style={inputStyle}
            type="password"
            value={appSecret}
            autoComplete="new-password"
            placeholder={status.appSecretSaved ? t('feishu.appSecretSavedPlaceholder') : t('feishu.appSecretPlaceholder')}
            disabled={busyAny}
            onChange={(event) => { setAppSecret(event.target.value) }}
          />
        </label>
        <label style={fieldStyle}>
          <span style={hintStyle}>{t('feishu.brand')}</span>
          <select
            style={inputStyle}
            value={brand}
            disabled={busyAny}
            onChange={(event) => { setBrand(event.target.value === 'lark' ? 'lark' : 'feishu') }}
          >
            <option value="feishu">{t('feishu.brandFeishu')}</option>
            <option value="lark">{t('feishu.brandLark')}</option>
          </select>
        </label>
      </div>
      <div style={rowStyle}>
        <Button size="sm" variant="primary" disabled={busyAny} onClick={saveConfig}>
          {busy === 'config' ? t('feishu.working') : t('feishu.saveConfig')}
        </Button>
        <Button size="sm" variant="outline" disabled={busyAny} onClick={clearConfig}>
          {busy === 'clearConfig' ? t('feishu.working') : t('feishu.clearConfig')}
        </Button>
      </div>
    </section>

    <section style={cardStyle}>
      <strong style={titleStyle}>{t('feishu.cli')}</strong>
      <div style={rowStyle}>
        <span style={cli.available ? okStyle : errorStyle}>{cli.available ? t('feishu.cliAvailable') : t('feishu.cliUnavailable')}</span>
        {cli.available
          ? (updateVersion !== null
            ? <span style={warnStyle}>{t('feishu.cliUpdateAvailable', { version: updateVersion })}</span>
            : <span style={okStyle}>{t('feishu.cliReady')}</span>)
          : null}
        <span style={hintStyle}>{t('feishu.cliVersion')} {cli.version === '' ? '-' : cli.version}</span>
        <span style={hintStyle}>{t('feishu.cliExpected')} {cli.expectedVersion === '' ? '-' : cli.expectedVersion}</span>
        {cli.path !== ''
          ? <span style={hintStyle}>{t('feishu.cliPath')} {cli.path}</span>
          : null}
        <span style={hintStyle}>{t('feishu.cliSource')} {cli.source === '' ? '-' : cli.source}</span>
        {cli.bundled ? <span style={hintStyle}>{t('feishu.cliBundled')}</span> : null}
      </div>
      {cli.lastError !== undefined && cli.lastError !== ''
        ? <p style={errorStyle}>{t('feishu.cliError', { detail: cli.lastError })}</p>
        : null}
      <div style={rowStyle}>
        <Button size="sm" variant="outline" disabled={busyAny} onClick={installCli}>
          {busy === 'cliInstall' ? t('feishu.working') : t('feishu.cliInstall')}
        </Button>
        <Button size="sm" variant="outline" disabled={busyAny} onClick={checkCliUpdate}>
          {busy === 'cliCheck' ? t('feishu.working') : t('feishu.cliCheckUpdate')}
        </Button>
        <Button size="sm" variant="outline" disabled={busyAny} onClick={upgradeCli}>
          {busy === 'cliUpgrade' ? t('feishu.working') : t('feishu.cliUpgrade')}
        </Button>
      </div>
    </section>

    <section style={cardStyle}>
      <strong style={titleStyle}>{t('feishu.auth')}</strong>
      <p style={hintStyle}>{t('feishu.authHint')}</p>
      <div style={rowStyle}>
        <span style={auth.loggedIn ? okStyle : hintStyle}>{auth.loggedIn ? t('feishu.authLoggedIn') : t('feishu.authLoggedOut')}</span>
        {auth.loggedIn
          ? <>
            <span style={hintStyle}>{t('feishu.authIdentity')} {identityText(auth.identity, t)}</span>
            {auth.userName !== undefined && auth.userName !== ''
              ? <span style={hintStyle}>{t('feishu.authUser')} {auth.userName}</span>
              : null}
            <span style={hintStyle}>{t('feishu.authScopeCount', { count: auth.scopes?.length ?? 0 })}</span>
          </>
          : null}
      </div>
      {auth.missingScopes !== undefined && auth.missingScopes.length > 0
        ? <>
          <p style={warnStyle}>{t('feishu.authMissingScopes', { scopes: auth.missingScopes.join(', ') })}</p>
          <p style={hintStyle}>{t('feishu.authMissingScopesHint')}</p>
        </>
        : null}
      {!status.configured ? <p style={hintStyle}>{t('feishu.authRequiresConfig')}</p> : null}
      <div style={rowStyle}>
        <Button size="sm" variant="primary" disabled={busyAny || !status.configured} onClick={startAuth}>
          {busy === 'authStart' ? t('feishu.working') : auth.loggedIn ? t('feishu.authReauthorize') : t('feishu.authStart')}
        </Button>
        {auth.loggedIn
          ? <Button size="sm" variant="outline" disabled={busyAny} onClick={logout}>
            {busy === 'logout' ? t('feishu.working') : t('feishu.logout')}
          </Button>
          : null}
      </div>
      {pendingAuth !== null
        ? <div style={pendingStyle}>
          <strong style={{ fontSize: 13 }}>{t('feishu.authPending')}</strong>
          <p style={hintStyle}>{t('feishu.authPendingHint')}</p>
          <div style={rowStyle}>
            <a href={pendingAuth.verificationUrl} target="_blank" rel="noreferrer" style={linkStyle}>{t('feishu.authOpenLink')}</a>
            <span style={hintStyle}>{pendingAuth.verificationUrl}</span>
          </div>
          {pendingAuth.qrDataUrl !== undefined && pendingAuth.qrDataUrl !== ''
            ? <img
              src={pendingAuth.qrDataUrl}
              alt={t('feishu.authQrAlt')}
              width={180}
              height={180}
              style={{ borderRadius: 8, background: '#fff', padding: 8 }}
            />
            : null}
          {pendingAuth.expiresAt !== undefined && pendingAuth.expiresAt !== ''
            ? <span style={hintStyle}>{t('feishu.authExpiresAt', { time: expiresLabel(pendingAuth.expiresAt) })}</span>
            : null}
        </div>
        : null}
    </section>

    <section style={cardStyle}>
      <strong style={titleStyle}>{t('feishu.preferences')}</strong>
      <div style={rowStyle}>
        <label style={fieldStyle}>
          <span style={hintStyle}>{t('feishu.defaultIdentity')}</span>
          <select
            style={inputStyle}
            value={settingsForm.defaultIdentity}
            disabled={busyAny}
            onChange={(event) => {
              const value: Identity = event.target.value === 'bot' ? 'bot' : 'user'
              setSettingsForm(prev => ({ ...prev, defaultIdentity: value }))
            }}
          >
            <option value="user">{t('feishu.identityUser')}</option>
            <option value="bot">{t('feishu.identityBot')}</option>
          </select>
        </label>
        <label style={{ ...rowStyle, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={settingsForm.writeConfirm}
            disabled={busyAny}
            onChange={(event) => {
              const checked = event.target.checked
              setSettingsForm(prev => ({ ...prev, writeConfirm: checked }))
            }}
          />
          <span style={{ fontSize: 13 }}>{t('feishu.writeConfirm')}</span>
        </label>
        <label style={{ ...rowStyle, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={settingsForm.autoUpgrade}
            disabled={busyAny}
            onChange={(event) => {
              const checked = event.target.checked
              setSettingsForm(prev => ({ ...prev, autoUpgrade: checked }))
            }}
          />
          <span style={{ fontSize: 13 }}>{t('feishu.autoUpgrade')}</span>
        </label>
      </div>
      <p style={hintStyle}>{t('feishu.defaultIdentityHint')}</p>
      <p style={hintStyle}>{t('feishu.writeConfirmHint')}</p>
      <p style={hintStyle}>{t('feishu.autoUpgradeHint')}</p>
      <span style={hintStyle}>{t('feishu.enabledDomains')}</span>
      <div style={rowStyle}>
        {DOMAINS.map(domain =>
          <label key={domain.id} style={{ ...rowStyle, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={settingsForm.enabledDomains.includes(domain.id)}
              disabled={busyAny}
              onChange={(event) => { toggleDomain(domain.id, event.target.checked) }}
            />
            <span style={{ fontSize: 13 }}>{t(domain.labelKey)}</span>
          </label>)}
      </div>
      <p style={hintStyle}>{t('feishu.enabledDomainsHint')}</p>
      <div style={rowStyle}>
        <Button size="sm" variant="primary" disabled={busyAny} onClick={saveSettings}>
          {busy === 'settings' ? t('feishu.working') : t('feishu.saveSettings')}
        </Button>
      </div>
    </section>

    <section style={cardStyle}>
      <strong style={titleStyle}>{t('feishu.audit')}</strong>
      <p style={hintStyle}>{t('feishu.auditHint')}</p>
      <div style={rowStyle}>
        <span style={hintStyle}>{t('feishu.auditCount', { count: status.auditCount })}</span>
        <Button size="sm" variant="outline" disabled={busyAny} onClick={clearAudit}>
          {busy === 'clearAudit' ? t('feishu.working') : t('feishu.clearAudit')}
        </Button>
      </div>
      {audit.length === 0
        ? <p style={hintStyle}>{t('feishu.auditEmpty')}</p>
        : <ul style={auditListStyle}>
          {audit.map((item, index) =>
            <li key={`${auditTime(item)}-${item.action}-${index}`} style={auditRowStyle}>
              <span style={hintStyle}>{auditTime(item)}</span>
              <span>{item.action}</span>
              {item.domain !== undefined && item.domain !== '' ? <span style={hintStyle}>{item.domain}</span> : null}
              {item.identity !== undefined && item.identity !== '' ? <span style={hintStyle}>{identityText(item.identity, t)}</span> : null}
              <span style={item.ok ? okStyle : errorStyle}>{item.ok ? t('feishu.auditOk') : t('feishu.auditFailed')}</span>
              {!item.ok && item.code !== undefined && item.code !== '' ? <span style={errorStyle}>{item.code}</span> : null}
              {!item.ok && item.error !== undefined && item.error !== '' ? <span style={errorStyle}>{item.error}</span> : null}
              {item.durationMs !== undefined ? <span style={hintStyle}>{t('feishu.auditDuration', { ms: item.durationMs })}</span> : null}
            </li>)}
        </ul>}
    </section>

    {notice !== null ? <p style={notice.good ? okStyle : errorStyle}>{notice.text}</p> : null}
  </div>
}
