import React, { useCallback, useEffect, useSyncExternalStore, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { de, en, es, fr, ja, pt, ru, zh, type KnowledgeKey } from './locales.js'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'

type Translate = (key: KnowledgeKey) => string
interface CommandNotice {
  sessionId: string
  command: string
  kind: 'success' | 'error'
  text: string
  at: number
}

/** 宿主命令的一次执行结果。 */
interface CommandResult {
  kind: 'success' | 'error'
  text: string
}

/** 主区当前会话的 React 绑定；只声明本面板读取的成员。 */
interface SessionBinding {
  key?: string | null
  props?: { sessionId?: string }
}

/** 线上知识库状态（宿主 /api/kb-online 返回的 JSON）。 */
interface OnlineState {
  enabled?: boolean
  baseUrl?: string
  username?: string
  connected?: boolean
  spaceId?: number
  spaceName?: string
  syncedAt?: string
  syncStats?: { pages?: number; memories?: number; entities?: number; written?: number }
  serviceSyncedAt?: string
  serviceDir?: string
  serviceStats?: { topics?: number; systems?: number; items?: number; bytes?: number }
  spaces?: Array<{ id: string | number; name?: string }>
  error?: string
}

/** 宿主 ui-session 插件注入的上下文面；本包类型面未引用该插件，只声明用到的成员。 */
interface InsightContext extends Omit<Context, 'uiSession'> {
  uiSession: { current: {
    subscribe: (listener: () => void) => () => void
    getSnapshot: () => SessionBinding | undefined
  } }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    awbotdshKnowledge: KnowledgeKey
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * 浏览器侧执行完一条宿主命令（声明方为 ui-commands 插件，本包类型面未引用它，故在此合并所需重载）。
     * @param sessionId - 提交命令的会话标识。
     * @param name - 不含前导斜杠的命令名。
     * @param result - 宿主返回的命令结果。
     * @mode emit
     */
    'command/executed'(sessionId: string, name: string, result: CommandResult): void
  }
}

/** 把未知异常转成可展示的文案，兜底用当前语言的请求失败提示。 */
function errorText (error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : fallback
}

export function apply(ctx: Context): void {
  let commandNotice: CommandNotice | null = null
  const commandListeners = new Set<() => void>()
  ctx.on('command/executed', (sessionId: string, name: string, result: CommandResult) => {
    if (!['kb', 'kb-study'].includes(name)) return
    commandNotice = { sessionId, command: name, ...result, at: Date.now() }
    for (const listener of commandListeners) listener()
  })
  const subscribeCommand = (listener: () => void) => {
    commandListeners.add(listener)
    return () => { commandListeners.delete(listener) }
  }
  const Icon = ({ size = 18 }: { size?: number }) => React.createElement(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7 },
    React.createElement('path', { d: 'M5 3h14v18H5zM9 7h6M9 11h6M9 15h4' }),
  )
  const themeQuery = () => {
    const names = [
      '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2', '--dsw-alias-bg-layer-3', '--dsw-alias-border-l2',
      '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-label-tertiary',
      '--dsw-alias-bg-module-platform', '--dsw-alias-button-primary-fill', '--dsw-alias-label-primary-inverted',
      '--dsw-radius-xs', '--dsw-radius-sm', '--dsw-radius-md', '--dsw-radius-lg', '--dsw-radius-xl', '--dsw-radius-panel',
    ]
    try {
      const styles = getComputedStyle(document.body)
      const values: Record<string, string> = {}
      for (const name of names) {
        const value = styles.getPropertyValue(name).trim()
        if (value) values[name] = value
      }
      return '&theme=' + encodeURIComponent(JSON.stringify(values))
    } catch {
      return ''
    }
  }
  const interpolate = (t: Translate, key: KnowledgeKey, params: Record<string, string>) =>
    Object.entries(params).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), t(key))

  // 宿主把同一份 token 内嵌在知识库页面；React 侧首次调用 GET /api/kb/token 取得并缓存，之后所有 /api/kb-online 请求都带上。
  let kbTokenPromise: Promise<string> | null = null
  const kbToken = (t: Translate): Promise<string> => {
    if (kbTokenPromise) return kbTokenPromise
    const pending = (async () => {
      const response = await fetch('/api/kb/token', { headers: { accept: 'application/json' }, credentials: 'same-origin' })
      const body = (await response.json().catch(() => null)) as { token?: unknown; error?: unknown } | null
      if (!response.ok) {
        const reason = typeof body?.error === 'string' && body.error ? body.error : `HTTP ${response.status}`
        throw new Error(`${t('error.request')}：${reason}。请确认当前登录的是宿主所有者，并刷新页面后重试；必要时重启宿主`)
      }
      const token = typeof body?.token === 'string' ? body.token : ''
      if (!token) throw new Error(`${t('error.request')}：宿主未返回知识库访问令牌，请重启宿主后重试`)
      return token
    })().catch((error: unknown) => {
      // 失败不缓存：下一次操作重新申请，避免把临时故障固定成永久失败。
      kbTokenPromise = null
      throw error
    })
    kbTokenPromise = pending
    return pending
  }

  function Frame({ t, compact = false, close }: { t: Translate; compact?: boolean; close?: () => void }) {
    const session = (ctx as unknown as InsightContext).uiSession.current
    const binding = useSyncExternalStore(session.subscribe, session.getSnapshot)
    const sessionId = binding?.props?.sessionId || binding?.key || ''
    return <div style={{ height: compact ? 'min(780px,85vh)' : '100%', width: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {compact && <div style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-2,#fff)' }}>
        <strong>{t('frame.session')}</strong>
        <button type="button" onClick={close} style={{ border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)', color: 'inherit', padding: '4px 10px', borderRadius: 'var(--dsw-radius-sm)', cursor: 'pointer', fontSize: 12 }}>{t('close')}</button>
      </div>}
      <iframe
        title={t(compact ? 'frame.quick' : 'frame.workbench')}
        key={`${sessionId}-${compact}`}
        src={`/kb?sessionId=${encodeURIComponent(sessionId)}${themeQuery()}${compact ? '&compact=1&showImports=1' : ''}`}
        style={{ border: 0, width: '100%', flex: 1, minHeight: 0, background: 'var(--dsw-alias-bg-layer-1,#f7f8fa)' }}
      />
    </div>
  }

  function Quick({ t }: { t: Translate }) {
    const [open, setOpen] = useState(false)
    const closeStudy = useCallback(() => { setOpen(false) }, [])
    const notice = useSyncExternalStore(subscribeCommand, () => commandNotice)
    useEffect(() => { if (notice?.command === 'kb-study' && notice.kind === 'success') setOpen(true) }, [notice])
    return <>
      {notice && <div role="status" style={{ position: 'absolute', right: 20, top: 45, zIndex: 79, maxWidth: 460, padding: 14, borderRadius: 'var(--dsw-radius-md)', background: notice.kind === 'error' ? 'var(--dsw-alias-state-error-tertiary,#fff1f0)' : 'var(--dsw-alias-bg-layer-2,#eff6ff)', border: '1px solid var(--dsw-alias-border-l2,#b8c9e9)', color: 'var(--dsw-alias-label-primary,#172554)' }}>
        {notice.text}
        <button type="button" onClick={() =>{  setOpen(true) }}>{t('quick.progress')}</button>
        <button type="button" aria-label={t('quick.dismiss')} onClick={() => {
          commandNotice = null
          for (const listener of commandListeners) listener()
        }}>×</button>
      </div>}
      {open && <div onClick={() =>{  setOpen(false) }} style={{ position: 'absolute', inset: 0, zIndex: 80, background: 'var(--dsw-alias-bg-mask-3,rgba(15,23,42,.48))', display: 'grid', placeItems: 'center', padding: 25 }}>
        <div onClick={(event) =>{  event.stopPropagation() }} style={{ width: 'min(1080px,95%)', borderRadius: 'var(--dsw-radius-md)', overflow: 'hidden', boxShadow: 'var(--dsw-shadow-lv3,0 15px 60px rgba(15,23,42,.25))' }}>
          <Frame t={t} compact close={closeStudy} />
        </div>
      </div>}
    </>
  }

  function OnlineSettings({ t }: { t: Translate }) {
    const [state, setState] = useState<OnlineState | null>(null)
    const [busy, setBusy] = useState('')
    const [message, setMessage] = useState<{ text: string; good: boolean } | null>(null)
    const call = async (action: string, payload: Record<string, unknown> = {}): Promise<OnlineState> => {
      const token = await kbToken(t)
      const response = await fetch('/api/kb-online/' + action, { method: 'POST', headers: { 'x-kb-token': token, 'content-type': 'application/json' }, body: JSON.stringify(payload) })
      const data = (await response.json().catch(() => null)) as OnlineState | null
      if (response.status === 403) kbTokenPromise = null
      if (!data || data.error) throw new Error(data?.error || t('error.request'))
      return data
    }
    const load = async () => {
      try {
        const data = await call('status')
        setState(data)
      } catch (error) {
        setMessage({ text: errorText(error, t('error.request')), good: false })
      }
    }
    useEffect(() => { void load() }, [])
    const run = async (action: string, payload: Record<string, unknown>, success: string) => {
      setBusy(action)
      setMessage(null)
      try {
        const data = await call(action, payload)
        setState(data)
        setMessage({ text: success, good: true })
      } catch (error) {
        setMessage({ text: errorText(error, t('error.request')), good: false })
      } finally {
        setBusy('')
      }
    }
    const disconnect = async () => {
      setBusy('logout')
      setMessage(null)
      try {
        const response = await fetch('/api/link/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
        if (!response.ok) {
          const data = (await response.json().catch(() => null)) as { error?: string } | null
          throw new Error(data?.error || t('error.request'))
        }
        setState(await call('status'))
        setMessage({ text: t('online.disconnectSuccess'), good: true })
      } catch (error) {
        setMessage({ text: errorText(error, t('error.request')), good: false })
      } finally {
        setBusy('')
      }
    }
    const box = { display: 'flex', flexDirection: 'column' as const, gap: 16, maxWidth: 780, padding: 20, borderRadius: 'var(--dsw-radius-lg)', border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-2,#fff)' }
    const caption = { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)', lineHeight: 1.6 }
    const row = { display: 'flex', gap: 10, alignItems: 'center' as const, flexWrap: 'wrap' as const }
    const input = { width: '100%', boxSizing: 'border-box' as const, borderRadius: 'var(--dsw-radius-sm)', padding: '8px 10px', font: 'inherit', fontSize: 13, border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)', color: 'inherit' }
    const button = { border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)', color: 'inherit', borderRadius: 'var(--dsw-radius-sm)', padding: '7px 12px', font: 'inherit', fontSize: 13, cursor: 'pointer' }
    const primary = { ...button, background: 'var(--dsw-alias-button-primary-fill,#111827)', color: 'var(--dsw-alias-label-primary-inverted,#fff)', borderColor: 'transparent', fontWeight: 600 }
    const toggleRow = { ...row, justifyContent: 'space-between', border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', borderRadius: 'var(--dsw-radius-md)', padding: '12px 14px', background: 'var(--dsw-alias-bg-layer-3,#fff)' }
    const pill = (good: boolean) => ({ fontSize: 11, padding: '2px 8px', borderRadius: 999, background: good ? 'var(--dsw-alias-state-success-tertiary,#ecfdf5)' : 'var(--dsw-alias-bg-module-platform,#f3f4f6)', color: good ? 'var(--dsw-alias-state-success-primary,#047857)' : 'var(--dsw-alias-label-tertiary,#6b7280)' })
    const connected = !!state?.connected
    const syncedAt = state?.syncedAt
    const synced = !!syncedAt
    const stats = state?.syncStats
    const serviceStats = state?.serviceStats
    const serviceSynced = !!state?.serviceSyncedAt
    const spaceName = state?.spaceName || interpolate(t, 'online.spaceNamed', { id: String(state?.spaceId ?? '') })
    return <div style={box}>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <div>
          <div style={{ fontSize: 16, fontWeight: 650 }}>{t('online.title')}</div>
          <div style={{ ...caption, marginTop: 4 }}>{t('online.description')}</div>
        </div>
        <span style={pill(connected)}>{t(connected ? 'online.connected' : 'online.disconnected')}</span>
      </div>
      <div style={toggleRow}>
        <div>
          <strong style={{ fontSize: 13 }}>{t('online.enable')}</strong>
          <div style={{ ...caption, marginTop: 3 }}>{t('online.disabledHint')}</div>
        </div>
        <input type="checkbox" aria-label={t('online.enable')} checked={!!state?.enabled} disabled={!!busy} onChange={event => void run('save', { enabled: event.target.checked }, t('online.saved'))} />
      </div>
      {!connected ? <div style={{ padding: '12px 14px', borderRadius: 'var(--dsw-radius-md)', border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-module-platform,#f3f4f6)' }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-state-warning-primary,#b45309)', marginBottom: 6 }}>{t('online.pairRequired')}</div>
        {<div style={caption}>{t('online.privacy')}</div>}
      </div> : <>
        <div style={{ ...row, justifyContent: 'space-between', border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', borderRadius: 'var(--dsw-radius-md)', padding: '12px 14px', background: 'var(--dsw-alias-bg-layer-3,#fff)' }}>
          <div>
            <strong style={{ fontSize: 13 }}>{state.username || t('online.platformAccount')}</strong>
            <div style={{ ...caption, marginTop: 3 }}>{state.spaceName || t('online.noSpace')} · {syncedAt ? interpolate(t, 'online.synced', { date: syncedAt.slice(0, 10) }) : t('online.notSynced')}</div>
          </div>
          <div style={row}>
            <button type="button" style={primary} disabled={!!busy} onClick={() => void run('sync', {}, interpolate(t, 'online.syncComplete', { pages: String(stats?.pages || 0), memories: String(stats?.memories || 0) }))}>{t(busy === 'sync' ? 'online.syncing' : 'online.sync')}</button>
            <button type="button" style={button} disabled={!!busy} onClick={() => void disconnect()}>{t('online.disconnect')}</button>
          </div>
        </div>
        {synced ? <div style={caption}>{interpolate(t, 'online.spaceSummary', { name: spaceName, pages: String(stats?.pages || 0), memories: String(stats?.memories || 0), written: String(stats?.written || 0) })}</div> : null}
        {Array.isArray(state.spaces) && state.spaces.length ? <div style={row}>
          <span style={{ ...caption, minWidth: 52 }}>{t('online.space')}</span>
          <select style={input} value={state.spaceId || ''} onChange={event => void run('save', { spaceId: Number(event.target.value) }, t('online.spaceChanged'))}>
            {state.spaces.map(space => <option key={space.id} value={space.id}>{space.name || interpolate(t, 'online.spaceNamed', { id: String(space.id) })}</option>)}
          </select>
        </div> : null}
        <div style={{ ...row, justifyContent: 'space-between', border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', borderRadius: 'var(--dsw-radius-md)', padding: '12px 14px', background: 'var(--dsw-alias-bg-layer-3,#fff)' }}>
          <div>
            <strong style={{ fontSize: 13 }}>{t('online.serviceTitle')}</strong>
            <div style={{ ...caption, marginTop: 3 }}>
              {serviceSynced
                ? interpolate(t, 'online.serviceSummary', {
                  topics: String(serviceStats?.topics || 0),
                  systems: String(serviceStats?.systems || 0),
                  items: String(serviceStats?.items || 0),
                  dir: state.serviceDir || '',
                })
                : t('online.serviceHint')}
            </div>
          </div>
          <button type="button" style={button} disabled={!!busy} onClick={() => void run('service-download', {}, t('online.serviceDownloaded'))}>
            {t(busy === 'service-download' ? 'online.serviceDownloading' : 'online.serviceDownload')}
          </button>
        </div>
      </>}
      {message ? <div style={{ fontSize: 12, color: message.good ? 'var(--dsw-alias-state-success-primary,#047857)' : 'var(--dsw-alias-state-error-primary,#b91c1c)' }}>{message.text}</div> : null}
      <div style={caption}>{t('online.privacy')}</div>
    </div>
  }

  ctx.effect(() => ctx.locale.register('awbotdshKnowledge', { zh, en, ja, es, fr, de, ru, pt }), 'awbotdsh-knowledge: dictionaries')
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'awbotdsh-kb', locale: 'awbotdshKnowledge' }, ({ t }: { t: Translate }) => <Frame t={t} />))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'awbotdsh-kb', order: 45, label: () => ctx.locale.bind('awbotdshKnowledge')('panel') }, Icon))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'kb-quick', order: 65, locale: 'awbotdshKnowledge' }, Quick))
  ctx.slots.inject('settings.app.general', () => ctx.slots.register({ name: 'settings.app.general', id: 'awbotdsh-knowledge', order: 4, label: () => ctx.locale.bind('awbotdshKnowledge')('panel'), locale: 'awbotdshKnowledge' }, OnlineSettings))
}
