/** 「设置 → 接口能力」面板：默认通道、总开关、成本说明、最近调用与平台目录入口。 */
import { useEffect, useRef, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS } from '../locales.ts'

interface ChannelRow {
  channel: 'points' | 'awcoin'
  label: string
  available: boolean
  reason: string
  baseUrl: string
  keyConfigured: boolean
  masked: string
  credentialRef: string
  balance: number | null
  balanceSource: string
}

/** 通道偏好：auto 按可用性自动选，points / awcoin 是用户显式设置。 */
type Preference = 'auto' | 'points' | 'awcoin'

/** `POST /api/platform/media-api/settings` 的回执：写盘后的三项设置，不含任何网络探测。 */
interface SettingsRow {
  billing: Preference
  enabled: boolean
  showCost: boolean
}

interface CallRow {
  at: string
  tool: string
  platform: string
  operation: string
  channel: string
  status: 'success' | 'failed'
  item_count: number
  empty_result: boolean
  paged: boolean
  request_id: string
  attempts: number
  note: string
}

interface DiscoveredRow {
  templateKey: string
  method: string
  platform: string
  operation: string
  path: string
  name: string
  billingUnit: string
  priceRmb: number
  unitPoints: number
}

interface StatusView extends SettingsRow {
  preference: Preference
  resolved: 'points' | 'awcoin' | null
  catalogUrl: string
  channels: ChannelRow[]
  calls: CallRow[]
  discovered: DiscoveredRow[]
}

type PanelProps = PropsLocale<typeof NS>

type SettingKey = keyof SettingsRow

async function call<T>(t: PanelProps['t'], action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const query = action === 'status' && payload.fresh === true ? '?fresh=1' : ''
  const response = await fetch(`/api/platform/media-api/${action}${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await response.json().catch(() => null) as T & { error?: string } | null
  if (!data || data.error) throw new Error(data?.error || t('panel.requestFailed'))
  return data
}

const card = {
  padding: '12px',
  borderRadius: 'var(--dsw-radius-md,10px)',
  border: '1px solid var(--dsw-alias-border-l3,#e5e7eb)',
  background: 'var(--dsw-alias-bg-layer-2,#fff)',
}
const label = { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }
const value = { fontSize: 14, marginTop: 4, overflowWrap: 'anywhere' as const }
const button = {
  border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)',
  color: 'inherit', borderRadius: 8, padding: '6px 12px', font: 'inherit', fontSize: 13, cursor: 'pointer',
}
const row = { display: 'flex', gap: 8, alignItems: 'center' as const, flexWrap: 'wrap' as const }

function money(balance: number | null): string {
  return balance === null ? '' : balance.toFixed(2)
}

export function MediaApiPanel(props: PanelProps) {
  const t = props.t
  const [status, setStatus] = useState<StatusView | null>(null)
  const [saving, setSaving] = useState<SettingKey | ''>('')
  const [refreshing, setRefreshing] = useState(false)
  const [message, setMessage] = useState('')
  const [failed, setFailed] = useState(false)
  /** 最近一次写盘成功的设置。状态刷新要探平台与上游余额，可能慢几十秒并带回写盘前的旧值，
   *  不能让它在后台把用户刚选定的通道退回去，所以三项设置只认写盘回执。 */
  const saved = useRef<SettingsRow | null>(null)

  const load = async (fresh = false): Promise<boolean> => {
    try {
      const view = await call<StatusView>(t, 'status', fresh ? { fresh: true } : {})
      setStatus(saved.current === null ? view : { ...view, ...saved.current })
      return true
    } catch (error) {
      setFailed(true)
      setMessage(error instanceof Error ? error.message : String(error))
      return false
    }
  }
  useEffect(() => {
    void load()
  }, [])

  /** 写一项设置：本地立即生效，控件只锁这一项自己的在途写，余额与可用性随后在后台刷新。 */
  const save = async (key: SettingKey, value: SettingsRow[SettingKey], okText: string): Promise<void> => {
    setSaving(key)
    setFailed(false)
    setMessage('')
    try {
      const next = await call<SettingsRow>(t, 'settings', { key, value })
      saved.current = next
      setStatus(current => (current === null ? current : { ...current, ...next }))
      setMessage(okText)
    } catch (error) {
      setFailed(true)
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving('')
    }
    void load()
  }

  /** 「重新读取平台配置」是显式网络同步，慢也值得等：只有这个按钮受在途状态影响。 */
  const sync = async (): Promise<void> => {
    setRefreshing(true)
    setFailed(false)
    setMessage('')
    if (await load(true)) setMessage(t('panel.refreshed'))
    setRefreshing(false)
  }

  const points = status?.channels.find(channel => channel.channel === 'points')
  const awcoin = status?.channels.find(channel => channel.channel === 'awcoin')
  const describe = (channel?: ChannelRow): string => channel === undefined
    ? ''
    : channel.available
      ? `${t('panel.available')}${channel.balance === null ? '' : ` · ${money(channel.balance)}`}${channel.masked ? ` · ${channel.masked}` : ''}`
      : channel.reason || t('panel.unavailable')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 16, borderRadius: 'var(--dsw-radius-lg,12px)', border: '1px solid var(--dsw-alias-border-l3,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-1,#fff)' }}>
      <div>
        <strong style={{ fontSize: 16 }}>{t('panel.title')}</strong>
        <p style={{ ...label, marginTop: 6, lineHeight: 1.6 }}>{t('panel.desc')}</p>
      </div>

      <div style={row}>
        <label style={{ ...label, display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type="checkbox"
            checked={status?.enabled !== false}
            disabled={saving === 'enabled'}
            onChange={event => void save('enabled', event.target.checked, t('panel.saved'))}
          />
          {t('panel.enabled')}
        </label>
        <label style={{ ...label, display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type="checkbox"
            checked={status?.showCost !== false}
            disabled={saving === 'showCost'}
            onChange={event => void save('showCost', event.target.checked, t('panel.saved'))}
          />
          {t('panel.showCost')}
        </label>
      </div>

      <div style={row}>
        <label style={{ ...label, display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type="radio"
            name="media-api-billing"
            checked={status?.billing === 'auto'}
            disabled={saving === 'billing'}
            onChange={() => void save('billing', 'auto', t('panel.saved'))}
          />
          {t('panel.autoLabel')}
          {status?.resolved
            ? <span style={{ color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>
                {`· ${t('panel.autoResolved')}: ${status.resolved === 'points' ? t('panel.pointsLabel') : t('panel.awcoinLabel')}`}
              </span>
            : null}
        </label>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10 }}>
        {(['points', 'awcoin'] as const).map((key) => {
          const channel = key === 'points' ? points : awcoin
          const selected = status !== null && status.billing === key
          // 未配置的通道灰显：不可选中，原因写在卡片里。
          const blocked = channel !== undefined && !channel.available
          return (
            <div key={key} style={{ ...card, opacity: blocked ? 0.6 : 1, ...(selected ? { borderColor: 'var(--dsw-alias-button-primary-fill,#111827)' } : {}) }}>
              <label style={{ ...row, cursor: blocked ? 'not-allowed' : 'pointer' }}>
                <input
                  type="radio"
                  name="media-api-billing"
                  checked={selected}
                  disabled={saving === 'billing' || blocked}
                  onChange={() => void save('billing', key, t('panel.saved'))}
                />
                <strong style={{ fontSize: 14 }}>{key === 'points' ? t('panel.pointsLabel') : t('panel.awcoinLabel')}</strong>
              </label>
              <div style={{ ...label, marginTop: 6, lineHeight: 1.6 }}>
                {key === 'points' ? t('panel.pointsDesc') : t('panel.awcoinDesc')}
              </div>
              <div style={value}>{describe(channel)}</div>
              <div style={{ ...label, marginTop: 4 }}>
                {t('panel.balance')}: {channel?.balance === null || channel?.balance === undefined ? t('panel.balanceUnavailable') : money(channel.balance)}
                {' · '}{t('panel.key')}: {channel?.keyConfigured ? (channel.masked || t('panel.available')) : t('panel.notConfigured')}
              </div>
              {!channel?.available && channel?.reason
                ? <div style={{ ...label, marginTop: 4, color: selected ? 'var(--dsw-alias-state-error-primary,#b91c1c)' : 'var(--dsw-alias-label-secondary,#6b7280)' }}>{channel.reason}</div>
                : null}
            </div>
          )
        })}
      </div>

      <div style={row}>
        <button
          type="button"
          style={button}
          disabled={refreshing}
          onClick={() => void sync()}
        >{refreshing ? t('panel.refreshing') : t('panel.refresh')}</button>
        {status?.catalogUrl
          ? <a style={{ ...button, textDecoration: 'none', display: 'inline-block' }} href={status.catalogUrl} target="_blank" rel="noreferrer">{t('panel.catalog')}</a>
          : <span style={label}>{t('panel.catalogMissing')}</span>}
      </div>

      <div>
        <div style={{ ...label, marginBottom: 6 }}>{t('panel.discovered')}</div>
        {status && status.discovered.length > 0
          ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {status.discovered.map(item => (
                <div key={item.templateKey} style={{ ...row, fontSize: 12, gap: 10 }}>
                  <span className="mono">{item.method}</span>
                  <span>{item.name || item.templateKey}</span>
                  <span style={{ ...label, flex: 1, minWidth: 0 }}>{item.path}</span>
                  <span>{`${item.unitPoints.toFixed(4)} ${t('panel.pointsUnit')}`}</span>
                </div>
              ))}
            </div>
          )
          : <div style={label}>{t('panel.discoveredNone')}</div>}
      </div>

      <div>
        <div style={{ ...label, marginBottom: 6 }}>{t('panel.calls')}</div>
        {status && status.calls.length > 0
          ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {status.calls.map((item, index) => (
                <div key={`${item.at}-${String(index)}`} style={{ ...row, fontSize: 12, gap: 10 }}>
                  <span style={{ color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>{new Date(item.at).toLocaleString()}</span>
                  <span>{`${item.platform}/${item.operation}`}</span>
                  <span>{item.channel === 'points' ? t('panel.pointsLabel') : t('panel.awcoinLabel')}</span>
                  <span>{`${t('panel.callItems')}: ${String(item.item_count)}`}</span>
                  {item.empty_result ? <span>{t('panel.callEmpty')}</span> : null}
                  {item.paged ? <span>{t('panel.callPaged')}</span> : null}
                  <span style={{ color: item.status === 'success' ? 'var(--dsw-alias-state-success-primary,#047857)' : 'var(--dsw-alias-state-error-primary,#b91c1c)' }}>
                    {item.status === 'success' ? t('panel.callSuccess') : t('panel.callFailed')}
                  </span>
                  {item.note ? <span style={{ ...label, flex: 1, minWidth: 0 }}>{item.note}</span> : null}
                </div>
              ))}
            </div>
          )
          : <div style={label}>{t('panel.noCalls')}</div>}
      </div>

      <div style={{ fontSize: 12, lineHeight: 1.6, color: failed ? 'var(--dsw-alias-state-error-primary,#b91c1c)' : 'var(--dsw-alias-label-tertiary,#6b7280)' }}>
        {message || t('panel.hint')}
      </div>
    </div>
  )
}
