/** API 聚合设置：一处填写 AIPDD / AIworkin API Key，各消费方共享。 */
import { useEffect, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS } from '../locales.js'
import { ConfirmDialog } from '../support/confirm-dialog.tsx'

interface KeyStatus {
  configured: boolean
  masked: string
  source: string
  verifiedAt: string
  platformSites: string
  sharedWith: string
}

type KeyPanelProps = PropsLocale<typeof NS>

async function call (t: KeyPanelProps['t'], action: string, payload: Record<string, unknown> = {}): Promise<KeyStatus> {
  const response = await fetch('/api/platform/link/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: action, ...payload }),
  })
  const data = await response.json().catch(() => null) as KeyStatus & { error?: string } | null
  if (!data || data.error) throw new Error(data?.error || t('api.requestFailed'))
  return data
}

const card = {
  padding: '10px 12px',
  borderRadius: 'var(--dsw-radius-md,10px)',
  border: '1px solid var(--dsw-alias-border-l3,#e5e7eb)',
  background: 'var(--dsw-alias-bg-layer-2,#fff)',
}
const label = { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }
const value = { fontSize: 14, marginTop: 4, overflowWrap: 'anywhere' as const }
const input = {
  flex: 1, minWidth: 0, borderRadius: 8, padding: '7px 10px', font: 'inherit', fontSize: 13,
  border: '1px solid var(--dsw-alias-border-l2,#d1d5db)',
  background: 'var(--dsw-alias-bg-layer-3,#fff)', color: 'inherit',
}
const button = {
  border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)',
  color: 'inherit', borderRadius: 8, padding: '6px 12px', font: 'inherit', fontSize: 13, cursor: 'pointer',
}
const primary = {
  ...button, background: 'var(--dsw-alias-button-primary-fill,#111827)',
  color: 'var(--dsw-alias-label-primary-inverted,#fff)', borderColor: 'transparent',
}
const danger = { ...button, color: 'var(--dsw-alias-state-error-primary,#b91c1c)' }

export function KeyPanel (props: KeyPanelProps) {
  const t = props.t
  const [status, setStatus] = useState<KeyStatus | null>(null)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [failed, setFailed] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)

  const load = async (): Promise<void> => {
    try {
      setStatus(await call(t, 'key-status'))
    } catch (error) {
      setFailed(true)
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }
  useEffect(() => {
    void load()
  }, [])

  useEffect(() => {
    if (!message || failed) return
    // 成功提示限时显示，失败提示保留到用户关闭或下次操作。
    const timer = setTimeout(() => { setMessage('') }, 5000)
    return () => { clearTimeout(timer) }
  }, [message, failed])

  const run = async (action: string, payload: Record<string, unknown>, okText: string): Promise<void> => {
    setBusy(action)
    setFailed(false)
    setMessage('')
    try {
      setStatus(await call(t, action, payload))
      setMessage(okText)
      if (action === 'key-save') setKey('')
    } catch (error) {
      setFailed(true)
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy('')
    }
  }

  const sourceLabel = status?.source === 'file'
    ? t('api.source.file')
    : status?.source ? t('api.source.env') : t('api.none')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 16, borderRadius: 'var(--dsw-radius-lg,12px)', border: '1px solid var(--dsw-alias-border-l3,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-1,#fff)' }}>
      <div>
        <strong style={{ fontSize: 16 }}>{t('api.title')}</strong>
        <p style={{ ...label, marginTop: 6, lineHeight: 1.6 }}>{t('api.desc')}</p>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
        <div style={card}>
          <div style={label}>{t('api.masked')}</div>
          <div style={value}>{status?.configured ? status.masked : t('api.notConfigured')}</div>
        </div>
        <div style={card}>
          <div style={label}>{t('api.source')}</div>
          <div style={value}>{sourceLabel}</div>
        </div>
        <div style={card}>
          <div style={label}>{t('api.verified')}</div>
          <div style={value}>{status?.verifiedAt ? new Date(status.verifiedAt).toLocaleString() : t('api.none')}</div>
        </div>
        <div style={card}>
          <div style={label}>{t('api.platformSites')}</div>
          <div style={{ ...value, fontSize: 13 }}>{status?.platformSites || t('api.none')}</div>
        </div>
      </div>
      <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>
        {t('api.sharedLine', { value: status?.sharedWith || t('api.none') })}
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <input
          style={input}
          type="password"
          autoComplete="off"
          value={key}
          placeholder={t('api.placeholder')}
          aria-label={t('api.replace')}
          onChange={(event) => { setKey(event.target.value.trim()) }}
        />
        <button
          type="button"
          style={primary}
          disabled={!!busy || key.length === 0}
          onClick={() => void run('key-save', { key }, t('api.saved'))}
        >{busy === 'key-save' ? t('api.saving') : t('api.save')}</button>
        <button
          type="button"
          style={button}
          disabled={!!busy || status?.configured !== true}
          onClick={() => void run('key-test', {}, t('api.tested'))}
        >{busy === 'key-test' ? t('api.testing') : t('api.test')}</button>
        <button
          type="button"
          style={danger}
          disabled={!!busy || status?.configured !== true}
          onClick={() => {
            if (!busy) setConfirmClear(true)
          }}
        >{busy === 'key-clear' ? t('api.clearing') : t('api.clear')}</button>
      </div>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 12, lineHeight: 1.6 }}>
        <span style={{ flex: 1, color: failed ? 'var(--dsw-alias-state-error-primary,#b91c1c)' : 'var(--dsw-alias-state-success-primary,#047857)' }}>
          {message || t('api.hint')}
        </span>
        {message ? (
          <button
            type="button"
            aria-label={t('api.dismiss')}
            title={t('api.dismiss')}
            style={{ ...button, padding: '1px 7px', fontSize: 11, lineHeight: 1.4 }}
            onClick={() => { setMessage(''); setFailed(false) }}
          >×</button>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirmClear}
        title={t('api.clearConfirmTitle')}
        description={t('api.clearConfirm')}
        confirmLabel={t('api.clear')}
        cancelLabel={t('confirm.cancel')}
        closeLabel={t('confirm.close')}
        onConfirm={() => { setConfirmClear(false); void run('key-clear', {}, t('api.cleared')) }}
        onCancel={() => { setConfirmClear(false) }}
      />
    </div>
  )
}
