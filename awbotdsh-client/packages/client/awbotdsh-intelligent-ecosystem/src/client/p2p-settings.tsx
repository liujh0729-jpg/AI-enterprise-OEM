/**
 * 「应用基础设置 → P2P 设置」：智慧工作插件下所有 P2P 能力的唯一开关与参数入口。
 *
 * 数据底座由大数据模块的 DHT 节点提供；开启后，大数据分片、知识包发布/导入、
 * 数字资产做种与搜索共用同一张网。关闭时一并停用，本地功能不受影响。
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS as InsightNS } from './locales.ts'

const IW = '/api/intelligent-work/bigdata'
const LINK = '/api/platform/link'

interface BigdataState {
  enabled?: boolean
  node?: { peer_id?: string }
  dht?: { nodes?: number }
  listen?: { ok?: boolean; port?: number }
  ipv6?: {
    ready?: boolean
    preferredAddress?: string
    message?: { zh?: string; en?: string }
    steps?: Array<{ title?: string | { zh?: string; en?: string }; detail?: string | { zh?: string; en?: string } }>
  }
  contribute_back?: boolean
  registry_version?: number
  last_sync?: { at?: string; registered?: boolean; error?: string; dht_nodes?: number; registry_version?: number }
}

interface AssetsStatus {
  p2p?: { enabled?: boolean; online?: boolean; peers?: number }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const data = await response.json().catch(() => null) as (Record<string, unknown> & { error?: string; error_message?: string }) | null
  if (!response.ok || (data && typeof data.error === 'string' && data.error)) {
    const message = (data && (data.error_message || data.error)) || `请求失败（HTTP ${response.status}）`
    throw new Error(message)
  }
  return data as T
}

const get = <T,>(url: string): Promise<T> => request<T>(url)
const post = <T,>(url: string, body: Record<string, unknown> = {}): Promise<T> =>
  request<T>(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

const card = { border: '1px solid var(--dsw-alias-border-l3,#e5e7eb)', borderRadius: 12, padding: 14, display: 'flex', flexDirection: 'column' as const, gap: 10, background: 'var(--dsw-alias-bg-layer-2,#fff)' }
const row = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' as const }
const hint = { margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }
const errorText = { ...hint, color: 'var(--dsw-alias-state-error-primary,#b91c1c)' }
const okText = { ...hint, color: 'var(--dsw-alias-state-success-primary,#047857)' }

function pickText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') {
    const record = value as { zh?: unknown; en?: unknown }
    if (typeof record.zh === 'string') return record.zh
    if (typeof record.en === 'string') return record.en
  }
  return ''
}

export function P2PSettingsCard({ t }: PropsLocale<typeof InsightNS>): ReactNode {
  const [bd, setBd] = useState<BigdataState | null>(null)
  const [assets, setAssets] = useState<AssetsStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState<{ text: string; good: boolean } | null>(null)
  const [contribute, setContribute] = useState(false)
  const [datasets, setDatasets] = useState(0)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const [state, assetsState, datasetsState] = await Promise.all([
        get<BigdataState>(`${IW}/state`),
        post<AssetsStatus>(`${LINK}/assets/status`).catch(() => null),
        get<{ datasets?: unknown[] }>(`${IW}/datasets`).catch(() => null),
      ])
      setBd(state)
      setAssets(assetsState)
      setDatasets(datasetsState?.datasets?.length ?? 0)
      setContribute(state.contribute_back === true)
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : String(error), good: false })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const run = useCallback(async (key: string, action: () => Promise<unknown>, success: string): Promise<void> => {
    setBusy(key)
    setMessage(null)
    try {
      await action()
      setMessage({ text: success, good: true })
      await load()
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : String(error), good: false })
    } finally {
      setBusy('')
    }
  }, [load])

  const enabled = bd?.enabled === true
  const ipv6 = bd?.ipv6 ?? null
  const assetsEnabled = assets?.p2p?.enabled === true
  const peers = (bd?.dht?.nodes ?? 0)
  const peerId = (bd?.node?.peer_id ?? '')

  const toggle = useCallback((): void => {
    if (enabled) {
      void run('toggle', async () => {
        await post(`${LINK}/assets/p2p`, { enabled: false })
        await post(`${IW}/leave`, { mode: 'keep' })
      }, t('p2p.disabledMsg'))
      return
    }
    void run('toggle', async () => {
      await post(`${IW}/join`)
      await post(`${LINK}/assets/p2p`, { enabled: true })
    }, t('p2p.enabledMsg'))
  }, [enabled, run, t])

  const saveContribute = useCallback((next: boolean): void => {
    setContribute(next)
    void run('contribute', () => post(`${IW}/settings`, { contributeBack: next }), t('p2p.saved'))
  }, [run, t])

  const enableIpv6 = useCallback((): void => {
    if (!window.confirm(t('p2p.ipv6EnableConfirm'))) return
    void run('ipv6', () => post(`${LINK}/env/ipv6-enable`), t('p2p.saved'))
  }, [run, t])

  const syncNow = useCallback((): void => {
    void run('sync', () => post(`${IW}/sync`), t('p2p.syncDone'))
  }, [run, t])

  const reload = useCallback((): void => { void load() }, [load])

  if (loading && !bd) return <p style={hint}>{t('p2p.loading')}</p>

  return <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <section style={card}>
      <div style={row}>
        <strong style={{ fontSize: 14, flex: 1 }}>{t('p2p.title')}</strong>
        <Button size="sm" variant={enabled ? 'primary' : 'outline'} disabled={!!busy} onClick={toggle}>
          {busy === 'toggle' ? t('p2p.working') : enabled ? t('p2p.disable') : t('p2p.enable')}
        </Button>
        {enabled
          ? <Button size="sm" variant="outline" disabled={!!busy} onClick={syncNow}>{busy === 'sync' ? t('p2p.working') : t('p2p.sync')}</Button>
          : null}
      </div>
      <p style={hint}>{t('p2p.desc')}</p>
      {bd === null
        ? <p style={errorText}>{t('p2p.unavailable')}</p>
        : <div style={row}>
          <span style={enabled ? okText : hint}>{enabled ? t('p2p.enabled') : t('p2p.disabled')}</span>
          {peerId ? <span style={hint}>{t('p2p.node')} {peerId.slice(0, 12)}</span> : null}
          <span style={hint}>{t('p2p.peers')} {peers}</span>
          <span style={bd.listen?.ok ? okText : hint}>{t('p2p.listen')} {bd.listen?.ok ? '✓' : '✗'}{bd.listen?.port ? ' :' + String(bd.listen.port) : ''}</span>
          <span style={ipv6?.ready ? okText : hint}>{t('p2p.ipv6')} {ipv6?.ready ? '✓' : '✗'}</span>
          <span style={assetsEnabled ? okText : hint}>{t('p2p.assets')} {assetsEnabled ? t('p2p.assetsOn') : t('p2p.assetsOff')}</span>
          <span style={datasets > 0 ? okText : hint}>{t('p2p.datasets')} {datasets}</span>
        </div>}
      {bd?.last_sync?.error ? <p style={errorText}>{t('p2p.syncError')} {bd.last_sync.error}</p> : null}
      {bd && bd.last_sync?.registered === false && !bd.last_sync.error ? <p style={hint}>{t('p2p.notRegistered')}</p> : null}
      {enabled && peers === 0 ? <p style={hint}>{t('p2p.noPeers')}</p> : null}
      {enabled && peers > 0 && datasets === 0 ? <p style={hint}>{t('p2p.noDatasets')}</p> : null}
      <p style={hint}>{t('p2p.scope')}</p>
      <p style={hint}>{t('p2p.bindHint')}</p>
      {!enabled && assetsEnabled ? <p style={hint}>{t('p2p.assetsStale')}</p> : null}
    </section>

    {ipv6 && !ipv6.ready
      ? <section style={card}>
        <strong style={{ fontSize: 14 }}>{t('p2p.ipv6')}</strong>
        <p style={hint}>{t('p2p.ipv6Blocked')} {pickText(ipv6.message)}</p>
        <div style={row}>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={enableIpv6}>{busy === 'ipv6' ? t('p2p.working') : t('p2p.ipv6Enable')}</Button>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={reload}>{t('p2p.refresh')}</Button>
        </div>
      </section>
      : null}

    <section style={card}>
      <strong style={{ fontSize: 14 }}>{t('p2p.sharing')}</strong>
      <label style={{ ...row, cursor: 'pointer' }}>
        <input type="checkbox" checked={contribute} disabled={!!busy} onChange={(event) => { saveContribute(event.target.checked) }} />
        <span style={{ fontSize: 13 }}>{t('p2p.contribute')}</span>
      </label>
      <p style={hint}>{t('p2p.contributeHint')}</p>
    </section>

    {message ? <p style={message.good ? okText : errorText}>{message.text}</p> : null}
  </div>
}
