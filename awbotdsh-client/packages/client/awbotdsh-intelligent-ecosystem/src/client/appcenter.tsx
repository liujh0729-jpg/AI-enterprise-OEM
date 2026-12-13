/* oxlint-disable react-perf/jsx-no-new-function-as-prop, typescript/no-confusing-void-expression -- 列表最多 20 行，行内回调按 appId 绑定 */
import { useCallback, useEffect, useState, type ChangeEvent } from 'react'
import { Button, Input, SegmentedControl, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS } from './locales.ts'
import styles from './appcenter.module.css'

const API = '/api/awbotdsh/ecosystem/appcenter'
const P2P_API = '/api/awbotdsh/ecosystem/reciprocity'
const MANIFEST_SAMPLE = `{
  "schema": 1,
  "apps": [{
    "appId": "app_demo",
    "version": "1.0.0",
    "runtime": "G1",
    "sha256": "sha256:…",
    "download": "https://github.com/<owner>/<repo>/releases/download/v1.0.0/demo.zip",
    "permissions": { "p2p.readAssets": true },
    "p2pContribution": "required"
  }]
}`

type Source = { owner: string; repo: string; ref?: string; refKind?: string }
type Entry = {
  appId: string
  name: string
  version: string
  runtime: string
  size: number
  description?: string
  download: string
}
type SourceApp = { source: string; app: Entry }
type Installed = { appId: string; version: string }
type CacheStats = { files: number; bytes: number }
type State = {
  sources: Source[]
  apps: SourceApp[]
  installed: Installed[]
  sourceErrors: string[]
  audit: AuditRow[]
  cache: CacheStats
}
const EMPTY_STATE: State = { sources: [], apps: [], installed: [], sourceErrors: [], audit: [], cache: { files: 0, bytes: 0 } }
type AuditRow = { action?: string; appId?: string; version?: string; at?: string }
type P2PStatus = {
  state: 'disabled' | 'enabling' | 'not-ready' | 'ready'
  enabled: boolean
  ready: boolean
  dimensions: { dimension: string; ok: boolean; probes?: Record<string, unknown> }[]
  issues: { message: string }[]
  fix: string | null
  quotas: { relayBytesPerSec: number; relayConcurrency: number }
}

async function request(action?: string, input: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const response = await fetch(API, action
    ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...input }) }
    : { cache: 'no-store' })
  const data = await response.json().catch(() => ({})) as Record<string, unknown>
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : 'request failed')
  return data
}

function sizeText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—'
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`
}

export function AppCenterPanel(props: PropsLocale<typeof NS>) {
  const { t } = props
  const [tab, setTab] = useState<'apps' | 'dev' | 'p2p'>('apps')
  const [state, setState] = useState<State>(EMPTY_STATE)
  const [repo, setRepo] = useState('')
  const [pubKey, setPubKey] = useState('')
  const [pendingUninstall, setPendingUninstall] = useState('')
  const [official, setOfficial] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [p2pStatus, setP2pStatus] = useState<P2PStatus | null>(null)
  const [p2pError, setP2pError] = useState('')

  const load = useCallback(async () => {
    try {
      setState(await request() as unknown as State)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const loadP2P = useCallback(async () => {
    try {
      const data = await fetch(P2P_API, { cache: 'no-store' }).then(async (response) => {
        const body = await response.json().catch(() => ({})) as { status?: unknown }
        if (!response.ok) throw new Error('p2p request failed')
        return body
      })
      setP2pStatus(data.status as P2PStatus)
      setP2pError('')
    } catch (cause) {
      setP2pError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => { void loadP2P() }, [loadP2P])

  const toggleP2P = () => {
    const action = p2pStatus?.enabled ? 'disable' : 'enable'
    setP2pError('')
    void fetch(P2P_API, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    }).then(async (response) => {
      const body = await response.json().catch(() => ({})) as { status?: unknown; error?: unknown }
      if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : 'p2p request failed')
      setP2pStatus(body.status as P2PStatus)
    }).catch((cause: unknown) => {
      setP2pError(cause instanceof Error ? cause.message : String(cause))
    })
  }

  const run = async (action: string, input: Record<string, unknown> = {}) => {
    setBusy(true); setError(''); setNotice('')
    try {
      await request(action, input)
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }

  const add = () => {
    if (!repo.trim()) return
    void run('add-source', { repo: repo.trim(), pubKey: pubKey.trim(), official }).then(() => {
      setRepo('')
      setPubKey('')
      setOfficial(false)
      void request('refresh', { repo: repo.trim() }).then(load).catch(() => {})
    })
  }

  const refresh = () => {
    setBusy(true); setError(''); setNotice('')
    void (async () => {
      try {
        const data = await request('refresh')
        const failed = Array.isArray(data.failed) ? data.failed as { source: string; error: string }[] : []
        setNotice(failed.length ? t('appcenter.refreshPartial') : t('appcenter.refreshed'))
        if (failed.length) setError(failed.map(item => `${item.source}：${item.error}`).join('\n'))
        await load()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      } finally { setBusy(false) }
    })()
  }

  const uninstall = (appId: string) => {
    setPendingUninstall('')
    setBusy(true); setError(''); setNotice('')
    void (async () => {
      try {
        await request('uninstall', { appId })
        setNotice(t('appcenter.uninstalledOk'))
        await load()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      } finally { setBusy(false) }
    })()
  }

  const dimMeta = (item: { probes?: Record<string, unknown> }): string => {
    const probes = item.probes ?? {}
    const parts: string[] = []
    if (typeof probes.seedingCount === 'number') parts.push(`${t('appcenter.p2pSeeding')} ${probes.seedingCount}`)
    if (typeof probes.dhtPeers === 'number') parts.push(`${t('appcenter.p2pPeers')} ${probes.dhtPeers}`)
    if (typeof probes.relayReady === 'boolean') parts.push(`${t('appcenter.p2pRelay')} ${probes.relayReady ? t('appcenter.p2pOk') : t('appcenter.p2pMissing')}`)
    return parts.join(' · ')
  }

  const quotaLine = p2pStatus
    ? `${t('appcenter.p2pQuota')}：${Math.round(p2pStatus.quotas.relayBytesPerSec / 1024)} KB/s · ${p2pStatus.quotas.relayConcurrency}`
    : ''
  const fixLine = p2pStatus?.fix ? `${t('appcenter.p2pFix')}：${p2pStatus.fix}` : ''

  const install = (appId: string) => {
    setBusy(true); setError(''); setNotice(t('appcenter.verifying'))
    void (async () => {
      try {
        await request('install', { appId })
        setNotice(t('appcenter.installedOk'))
        await load()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
        setNotice('')
      } finally { setBusy(false) }
    })()
  }

  return <div className={styles.panel}>
    <div className={styles.toolbar}>
      <SegmentedControl
        id="ec-appcenter-tabs"
        value={tab}
        label={t('appcenter.panel')}
        options={[
          { value: 'apps' as const, label: t('appcenter.tabApps') },
          { value: 'dev' as const, label: t('appcenter.tabDev') },
          { value: 'p2p' as const, label: t('appcenter.tabP2P') },
        ]}
        onChange={(value: string) => { setTab(value === 'dev' ? 'dev' : value === 'p2p' ? 'p2p' : 'apps') }}
      />
      {tab === 'apps' && <Button size="sm" variant="ghost" disabled={busy} onClick={refresh}>{t('appcenter.refresh')}</Button>}
    </div>

    {error && <div className={styles.error} role="alert">{error}</div>}
    {state.sourceErrors.length > 0 && <div className={styles.notice} role="status">{state.sourceErrors.join('；')}</div>}
    {notice && <div className={styles.notice} role="status">{notice}</div>}

    {tab === 'apps'
      ? <div className={styles.stack}>
        <section className={styles.card}>
          <div className={styles.cardHead}><h2>{t('appcenter.sources')}</h2><Tag tone="neutral">{state.sources.length}</Tag></div>
          {state.sources.length
            ? <div className={styles.list}>{state.sources.map((source) => {
              const label = `${source.owner}/${source.repo}${source.ref ? `@${source.ref}` : ''}`
              return <div className={styles.row} key={label}>
                <div className={styles.rowMain}>
                  <strong>{label}</strong>
                  <span>{source.refKind === 'latest' || !source.ref ? t('appcenter.latestRelease') : t('appcenter.pinnedRef')}</span>
                </div>
                <div className={styles.rowActions}>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run('refresh', { repo: `${source.owner}/${source.repo}`, ref: source.ref })}>{t('appcenter.refreshSource')}</Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void run('remove-source', { repo: `${source.owner}/${source.repo}`, ref: source.ref })}>{t('appcenter.remove')}</Button>
                </div>
              </div>
            })}</div>
            : <p className={styles.hint}>{t('appcenter.noSources')}</p>}
          <div className={styles.form}>
            <Input value={repo} placeholder={t('appcenter.repoPlaceholder')} aria-label={t('appcenter.repoPlaceholder')} onChange={(event: ChangeEvent<HTMLInputElement>) => { setRepo(event.target.value) }} />
            <Input value={pubKey} placeholder={t('appcenter.pubKeyPlaceholder')} aria-label={t('appcenter.pubKeyPlaceholder')} onChange={(event: ChangeEvent<HTMLInputElement>) => { setPubKey(event.target.value) }} />
            <label className={styles.checkbox}>
              <input type="checkbox" checked={official} onChange={(event: ChangeEvent<HTMLInputElement>) => { setOfficial(event.target.checked) }} />
              <span>{t('appcenter.officialSource')}</span>
            </label>
            <Button size="sm" disabled={busy || !repo.trim() || (official && !pubKey.trim())} onClick={add}>{t('appcenter.addSource')}</Button>
          </div>
        </section>

        <section className={styles.card}>
          <div className={styles.cardHead}><h2>{t('appcenter.apps')}</h2><Tag tone="neutral">{state.apps.length}</Tag></div>
          {state.apps.length
            ? <div className={styles.list}>{state.apps.map(({ source, app }) => {
              const meta = [`v${app.version}`, sizeText(app.size), source].join(' · ')
              return <div className={styles.row} key={app.appId}>
                <div className={styles.rowMain}>
                  <strong>{app.name} <Tag tone="neutral">{app.runtime}</Tag></strong>
                  <span>{app.description || '—'}</span>
                  <span>{meta}</span>
                </div>
                <div className={styles.rowActions}>
                  {(() => {
                    const current = state.installed.find(item => item.appId === app.appId)
                    if (!current) return null
                    return <Tag tone={current.version === app.version ? 'neutral' : 'success'}>
                      {current.version === app.version ? t('appcenter.installed') : t('appcenter.newVersion')}
                    </Tag>
                  })()}
                  {state.installed.some(item => item.appId === app.appId) && (pendingUninstall === app.appId
                    ? <>
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => { setPendingUninstall('') }}>{t('cancel')}</Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => uninstall(app.appId)}>{t('appcenter.uninstallConfirmShort')}</Button>
                    </>
                    : <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setPendingUninstall(app.appId) }}>{t('appcenter.uninstall')}</Button>)}
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => install(app.appId)}>{t('appcenter.update')}</Button>
                </div>
              </div>
            })}</div>
            : <p className={styles.hint}>{t('appcenter.emptyApps')}</p>}
        </section>
        <section className={styles.card}>
          <div className={styles.cardHead}>
            <h2>{t('appcenter.cacheTitle')}</h2>
            <Tag tone="neutral">{`${state.cache.files} · ${sizeText(state.cache.bytes)}`}</Tag>
          </div>
          <p className={styles.hint}>{t('appcenter.cacheHint')}</p>
          <div className={styles.form}>
            <Button size="sm" variant="ghost" disabled={busy || state.cache.files === 0} onClick={() => void run('clear-cache')}>{t('appcenter.clearCache')}</Button>
          </div>
        </section>
      </div>
      : tab === 'p2p'
        ? <div className={styles.stack}>
          <section className={styles.card}>
            <div className={styles.cardHead}>
              <h2>{t('appcenter.p2pTitle')}</h2>
              <Tag tone={p2pStatus?.ready ? 'success' : 'neutral'}>{p2pStatus ? t(`appcenter.p2pState.${p2pStatus.state}` as never) : '—'}</Tag>
            </div>
            <p className={styles.hint}>{t('appcenter.p2pHint')}</p>
            {p2pError && <div className={styles.error} role="alert">{p2pError}</div>}
            {p2pStatus && <div className={styles.list}>
              {p2pStatus.dimensions.map(item => <div className={styles.row} key={item.dimension}>
                <div className={styles.rowMain}>
                  <strong>{t(`appcenter.p2pDim.${item.dimension}` as never)}</strong>
                  {dimMeta(item) && <span>{dimMeta(item)}</span>}
                </div>
                <Tag tone={item.ok ? 'success' : 'neutral'}>{item.ok ? t('appcenter.p2pOk') : t('appcenter.p2pMissing')}</Tag>
              </div>)}
            </div>}
            {p2pStatus && p2pStatus.issues.length > 0 && <p className={styles.hint}>{p2pStatus.issues.map(item => item.message).join('；')}</p>}
            {fixLine && <p className={styles.hint}>{fixLine}</p>}
            {quotaLine && <p className={styles.hint}>{quotaLine}</p>}
            <div className={styles.form}>
              <Button size="sm" variant={p2pStatus?.enabled ? 'ghost' : 'primary'} onClick={toggleP2P}>{p2pStatus?.enabled ? t('appcenter.p2pDisable') : t('appcenter.p2pEnable')}</Button>
            </div>
          </section>
        </div>
        : <div className={styles.stack}>
          <section className={styles.card}>
            <h2>{t('appcenter.devTitle')}</h2>
            <ol className={styles.steps}>
              {[1, 2, 3, 4, 5, 6, 7].map(index => <li key={index}>
                <strong>{t(`appcenter.devStep${index}` as never)}</strong>
                <span>{t(`appcenter.devStep${index}Body` as never)}</span>
              </li>)}
            </ol>
          </section>
          <section className={styles.card}>
            <h2>{t('appcenter.devPublish')}</h2>
            <p className={styles.hint}>{t('appcenter.devPublishBody')}</p>
            <pre className={styles.pre}>{MANIFEST_SAMPLE}</pre>
          </section>
          <section className={styles.card}>
            <div className={styles.cardHead}><h2>{t('appcenter.auditTitle')}</h2><Tag tone="neutral">{state.audit.length}</Tag></div>
            {state.audit.length
              ? <div className={styles.list}>{state.audit.map((row, index) => <div className={styles.row} key={`${row.at ?? ''}-${index}`}>
                <div className={styles.rowMain}>
                  <strong>{row.action ?? '—'}</strong>
                  <span>{[row.appId, row.version].filter(Boolean).join(' · ')}</span>
                  <span>{row.at ?? ''}</span>
                </div>
              </div>)}</div>
              : <p className={styles.hint}>{t('appcenter.auditEmpty')}</p>}
          </section>
        </div>}
  </div>
}
