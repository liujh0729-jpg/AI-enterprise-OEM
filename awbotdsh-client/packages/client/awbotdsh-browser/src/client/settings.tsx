import React, { useEffect, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SegmentedTabs, type SegmentedTab } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { BROWSER_ERROR_KEYS, NS, en, zh, type BrowserKey } from './locales.ts'
import css from './settings.module.css'
import {
  BrowserSettingsController, browserSettingsRequest,
  type BrowserProfile, type BrowserSettingsSnapshot,
} from './settings-store.ts'

type Tab = 'windows' | 'extensions' | 'webchat' | 'rpa' | 'runtime'

export interface BrowserSettingsInjected {
  hooks: { browserSettings: SnapshotStore<BrowserSettingsSnapshot> }
  load: () => Promise<void>
  execute: (action: string, payload: Record<string, unknown> | undefined, success: string) => Promise<boolean>
  notify: (message: string) => void
}

export type BrowserSettingsProps =
  PropsRuntime<'settings.app.general'>
  & PropsLocale<typeof NS>
  & InjectFace<BrowserSettingsInjected>


function BrowserSettings({
  t, useBrowserSettings, load, execute, notify,
}: BrowserSettingsProps): React.ReactElement {
  const snapshot = useBrowserSettings(value => value)
  const state = snapshot.data
  const busy = snapshot.busy
  const [tab, setTab] = useState<Tab>('windows')
  const [seed, setSeed] = useState(() => String(Math.floor(Math.random() * 900000) + 100000))
  const [name, setName] = useState('')
  const [proxyEnabled, setProxyEnabled] = useState(false)
  const [proxyHost, setProxyHost] = useState('')
  const [proxyPort, setProxyPort] = useState('7890')
  const [proxyUser, setProxyUser] = useState('')
  const [proxyPassword, setProxyPassword] = useState('')
  const [canvas, setCanvas] = useState<'off' | 'light' | 'strict'>('off')
  const [audio, setAudio] = useState<'off' | 'light' | 'strict'>('off')
  const [navUrls, setNavUrls] = useState<Record<string, string>>({})
  const [kernelPath, setKernelPath] = useState<string | null>(null)
  const [kernelDir, setKernelDir] = useState<string | null>(null)
  const [editing, setEditing] = useState<BrowserProfile | null>(null)
  const [editName, setEditName] = useState('')
  const [editProxyEnabled, setEditProxyEnabled] = useState(false)
  const [editProxyHost, setEditProxyHost] = useState('')
  const [editProxyPort, setEditProxyPort] = useState('')
  const [editProxyUser, setEditProxyUser] = useState('')
  const [editPassword, setEditPassword] = useState('')
  const [editCanvas, setEditCanvas] = useState<'off' | 'light' | 'strict'>('off')
  const [editAudio, setEditAudio] = useState<'off' | 'light' | 'strict'>('off')

  useEffect(() => { void load() }, [load])

  const run = async (key: BrowserKey, action: string, payload?: Record<string, unknown>): Promise<boolean> =>
    execute(action, payload, t(key))

  const copy = async (key: BrowserKey, value: string, failedKey: BrowserKey): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value)
      notify(t(key))
    } catch {
      notify(t(failedKey))
    }
  }

  const create = async (): Promise<void> => {
    const parsed = Number(seed)
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 2147483647) {
      notify(t('window.seedInvalid'))
      return
    }
    await run('window.created', 'profiles', {
      seed: parsed,
      name: name.trim() || t('window.defaultName', { seed: parsed }),
      proxy: proxyEnabled ? {
        mode: 'proxy',
        host: proxyHost,
        port: Number(proxyPort),
        user: proxyUser,
        password: proxyPassword,
      } : { mode: 'direct' },
      canvasNoise: canvas,
      audioNoise: audio,
    })
  }

  const openProfile = async (id: string): Promise<void> => {
    await run('window.opened', 'open', { profileId: id })
  }

  const saveEdit = async (): Promise<void> => {
    if (!editing) return
    if (await run('window.saved', 'profiles/' + editing.id, {
      name: editName,
      proxy: {
        mode: editProxyEnabled ? 'proxy' : 'direct',
        host: editProxyHost,
        port: Number(editProxyPort),
        user: editProxyUser,
        password: editPassword || undefined,
      },
      canvasNoise: editCanvas,
      audioNoise: editAudio,
    })) setEditing(null)
  }

  const openCount = state?.open.length || 0
  const currentKernelPath = kernelPath ?? state?.currentKernel ?? ''
  const currentKernelDir = kernelDir ?? state?.kernelRoot ?? ''
  const gateway = state?.webchat?.gateway
  const bridge = state?.webchat?.bridge
  const failures = (state?.webchat?.init?.reports || []).filter(item => !item.ok)
  const sessions = Object.entries(state?.webchat?.sessions || {}).filter(([, value]) => value.error)
  const catalog = gateway?.catalog || []
  const models = gateway?.models || []
  const verified = models.length
  const ready = catalog.length
  const errorKey = snapshot.errorCode ? BROWSER_ERROR_KEYS[snapshot.errorCode] : undefined

  const tabs: Array<{ id: Tab; key: BrowserKey }> = [
    { id: 'windows', key: 'tab.windows' },
    { id: 'extensions', key: 'tab.extensions' },
    { id: 'webchat', key: 'tab.webchat' },
    { id: 'rpa', key: 'tab.rpa' },
    { id: 'runtime', key: 'tab.runtime' },
  ]

  return (
    <div className={css.root} data-awbotdsh-settings>
      <div className={css.header}>
        <div>
          <h2 className={css.title}>{t('settings.title')}</h2>
          <p className={css.subtitle}>{t('header.manage')}</p>
        </div>
        <div className={`${css.status}${openCount ? '' : ` ${css.off}`}`}>{t('header.running', { count: openCount })}</div>
      </div>

      <SegmentedTabs
        items={tabs.map(item => ({
          value: item.id,
          label: t(item.key),
          id: `browser-settings-tab-${item.id}`,
          panelId: `browser-settings-panel-${item.id}`,
        })) as [SegmentedTab<Tab>, ...SegmentedTab<Tab>[]]}
        value={tab}
        onChange={setTab}
        label={t('settings.title')}
        size="sm"
        className={css.segmented}
      />

      {snapshot.error && <div className={css.toast} role="alert">{errorKey ? t(errorKey) : snapshot.error}</div>}
      {!snapshot.error && snapshot.message && <div className={css.toast} role="status">{snapshot.message}</div>}

      <div role="tabpanel" id={`browser-settings-panel-${tab}`} aria-labelledby={`browser-settings-tab-${tab}`}>
        {tab === 'windows' && <>
          <section className={css.card} data-browser-layout>
            <div className={css.cardHead}>
              <div>
                <h3 className={css.cardTitle}>{t('window.create')}</h3>
                <p className={css.cardDesc}>{t('noise.hint')}</p>
              </div>
            </div>
            <div className={css.grid}>
              <div className={css.field}>
                <span className={css.label}>{t('window.name')}</span>
                <input className={css.input} value={name} onChange={(event) =>{  setName(event.target.value) }} placeholder={t('window.name')} />
              </div>
              <div className={css.field}>
                <span className={css.label}>{t('window.seed')}</span>
                <input className={css.input} value={seed} onChange={(event) =>{  setSeed(event.target.value) }} placeholder={t('window.seed')} inputMode="numeric" />
              </div>
              <div className={css.field}>
                <span className={css.label}>{t('edit.network')}</span>
                <select className={css.select} value={proxyEnabled ? 'proxy' : 'direct'} onChange={(event) =>{  setProxyEnabled(event.target.value === 'proxy') }}>
                  <option value="direct">{t('proxy.direct')}</option>
                  <option value="proxy">{t('proxy.proxy')}</option>
                </select>
              </div>
              <div className={css.field}>
                <span className={css.label}>{t('edit.canvas')}</span>
                <select className={css.select} value={canvas} onChange={(event) =>{  setCanvas(event.target.value as 'off' | 'light' | 'strict') }} aria-label={t('edit.canvas')}>
                  <option value="off">{t('noise.canvasOff')}</option>
                  <option value="light">{t('noise.canvasLight')}</option>
                  <option value="strict">{t('noise.canvasStrict')}</option>
                </select>
              </div>
              <div className={css.field}>
                <span className={css.label}>{t('edit.audio')}</span>
                <select className={css.select} value={audio} onChange={(event) =>{  setAudio(event.target.value as 'off' | 'light' | 'strict') }} aria-label={t('edit.audio')}>
                  <option value="off">{t('noise.audioOff')}</option>
                  <option value="light">{t('noise.audioLight')}</option>
                  <option value="strict">{t('noise.audioStrict')}</option>
                </select>
              </div>
            </div>
            {proxyEnabled && <div className={css.grid} style={{ marginTop: 12 }}>
              <div className={css.field}>
                <span className={css.label}>{t('edit.proxyHost')}</span>
                <input className={css.input} value={proxyHost} onChange={(event) =>{  setProxyHost(event.target.value) }} placeholder={t('proxy.host')} />
              </div>
              <div className={css.field}>
                <span className={css.label}>{t('proxy.port')}</span>
                <input className={css.input} value={proxyPort} onChange={(event) =>{  setProxyPort(event.target.value) }} placeholder={t('proxy.port')} inputMode="numeric" />
              </div>
              <div className={css.field}>
                <span className={css.label}>{t('proxy.username')}</span>
                <input className={css.input} value={proxyUser} onChange={(event) =>{  setProxyUser(event.target.value) }} placeholder={t('proxy.username')} />
              </div>
              <div className={css.field}>
                <span className={css.label}>{t('proxy.password')}</span>
                <input className={css.input} type="password" value={proxyPassword} onChange={(event) =>{  setProxyPassword(event.target.value) }} placeholder={t('proxy.password')} />
              </div>
            </div>}
            <div className={css.actions} style={{ marginTop: 14, justifyContent: 'flex-end' }}>
              <button className={`${css.btn} ${css.primary}`} disabled={busy === 'window.created'} onClick={() => void create()}>{t('window.create')}</button>
            </div>
          </section>
          <section className={css.card} data-browser-layout>
            {(state?.profiles || []).length === 0 && <div className={css.empty}>{t('window.empty')}</div>}
            {(state?.profiles || []).map((profile) => {
              const opened = openCount > 0 && state?.open.some(item => item.profileId === profile.id)
              return <div className={css.window} data-browser-layout key={profile.id}>
                <div className={css.windowMain}>
                  <div className={css.windowName}>
                    {profile.name}
                    {state?.defaultProfileId === profile.id && <span className={css.tag}>{t('window.defaultBadge')}</span>}
                    <span className={`${css.tag}${opened ? ` ${css.ok}` : ''}`}>{opened ? t('window.running') : t('window.closed')}</span>
                  </div>
                  <div className={css.windowMeta}>{t('window.meta', {
                    seed: profile.seed,
                    platform: profile.platform || state?.platform || '',
                    proxy: profile.proxyEnabled ? ' · ' + t('proxy.proxy') : '',
                  })}</div>
                  <div className={css.nav}>
                    <input
                      className={css.input}
                      value={navUrls[profile.id] || ''}
                      onChange={(event) =>{  setNavUrls(current => ({ ...current, [profile.id]: event.target.value })) }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && navUrls[profile.id]?.trim()) {
                          void run('window.navigated', 'navigate', { profileId: profile.id, url: navUrls[profile.id]?.trim() })
                        }
                      }}
                      placeholder={t('window.navigate')}
                    />
                  </div>
                </div>
                <div className={css.actions}>
                  <button className={`${css.btn}`} onClick={() => void openProfile(profile.id)} disabled={busy === 'window.opened'}>{t('common.open')}</button>
                  <button className={`${css.btn}`} onClick={() => {
                    setEditing(profile)
                    setEditName(profile.name)
                    setEditProxyEnabled(Boolean(profile.proxyEnabled))
                    setEditProxyHost(profile.proxy?.host || '')
                    setEditProxyPort(String(profile.proxy?.port || ''))
                    setEditProxyUser(profile.proxy?.username || '')
                    setEditPassword('')
                    setEditCanvas(profile.canvasNoise || 'off')
                    setEditAudio(profile.audioNoise || 'off')
                  }}>{t('common.edit')}</button>
                  {state?.defaultProfileId !== profile.id && <button className={`${css.btn}`} onClick={() => void run('window.defaultSet', 'default', { profileId: profile.id })}>{t('window.defaultSetAction')}</button>}
                  <button className={`${css.btn} ${css.danger}`} onClick={() => void run('window.deleted', 'profiles/' + profile.id, { remove: true })}>{t('common.delete')}</button>
                </div>
              </div>
            })}
          </section>
        </>}

        {tab === 'extensions' && <section className={css.card} data-browser-layout>
          <div className={css.cardHead}>
            <div>
              <h3 className={css.cardTitle}>{t('tab.extensions')}</h3>
              <p className={css.cardDesc}>{t('extensions.caption')}</p>
            </div>
            <button className={css.btn} onClick={() => void load()}>{t('common.refresh')}</button>
          </div>
          {(state?.extensions || []).map(extension => <div className={css.extRow} data-browser-layout key={extension.id}>
            <div className={css.extIcon}>{extension.name.slice(0, 2).toUpperCase()}</div>
            <div className={css.extMain}>
              <div className={css.extName}>{extension.name}</div>
              <div className={css.extMeta}>{t('extensions.version', { version: extension.version })}{extension.builtin ? ' · ' + t('extensions.builtin') : ' · ' + t('runtime.localImported')}</div>
            </div>
            <span className={`${css.tag}${extension.disabled ? '' : ` ${css.ok}`}`}>{extension.disabled ? t('extensions.disabled') : t('extensions.enabled')}</span>
            <button className={`${css.btn}`} disabled={busy === 'extensions'} onClick={() => void run(extension.disabled ? 'extensions.enabled' : 'extensions.disabled', 'extensions/' + extension.id, { enabled: Boolean(extension.disabled) })}>
              {extension.disabled ? t('common.enable') : t('common.disable')}
            </button>
          </div>)}
          {(state?.extensions || []).length === 0 && <div className={css.empty}>{t('extensions.empty')}</div>}
        </section>}

        {tab === 'webchat' && <>
          <section className={css.card} data-browser-layout>
            <div className={css.cardHead}>
              <div>
                <h3 className={css.cardTitle}>{t('webchat.gateway')}</h3>
                <p className={css.cardDesc}>{t('webchat.gatewayCaption')}</p>
              </div>
              <span className={`${css.tag}${gateway?.running ? ` ${css.ok}` : ''}`}>{gateway?.running ? t('webchat.gatewayRunning', { port: gateway.port || 0 }) : t('webchat.gatewayStopped')}</span>
            </div>
            {models.length > 0 && <div className={css.grid}>
              <div className={`${css.field} ${css.fieldFull}`}>
                <span className={css.label}>{t('webchat.baseUrl')}</span>
                <div className={css.linkRow}>
                  <input className={css.input} readOnly value={gateway?.baseUrl || ''} placeholder={t('webchat.noAddress')} />
                  {gateway?.baseUrl && <button className={css.btn} onClick={() => void copy('webchat.copiedBase', gateway.baseUrl || '', 'common.copyFailed')}>{t('webchat.copyBase')}</button>}
                </div>
              </div>
              <div className={css.field}>
                <span className={css.label}>{t('webchat.apiKey')}</span>
                <div className={css.linkRow}>
                  <input className={css.input} type="password" readOnly value={gateway?.token || ''} />
                  {gateway?.token && <button className={css.btn} onClick={() => void copy('webchat.copiedKey', gateway.token || '', 'common.copyFailed')}>{t('webchat.copyKey')}</button>}
                </div>
              </div>
            </div>}
            {models.length === 0 && <div className={css.empty}>{t('webchat.empty')}</div>}
            <p className={css.hint} style={{ marginTop: 10 }}>{t('webchat.autoProvider')}</p>
            {verified > 0 && ready > 0 && <div className={css.progress}><span style={{ width: `${Math.round(verified / ready * 100)}%` }} /></div>}
          </section>

          {failures.length > 0 && <section className={css.card} data-browser-layout>
            <div className={css.cardHead}><h3 className={css.cardTitle}>{t('webchat.degraded')}</h3><span className={`${css.tag} ${css.warn}`}>{failures.length}</span></div>
            {failures.map((item, index) => <div className={css.report} key={index}>
              <span className={css.reportDot} />
              <div className={css.reportMain}>{item.label || t('webchat.initLabel')}<div className={css.reportError}>{item.error}</div></div>
            </div>)}
          </section>}

          {sessions.length > 0 && <section className={css.card} data-browser-layout>
            <div className={css.cardHead}><h3 className={css.cardTitle}>{t('webchat.lastFailed')}</h3><span className={`${css.tag} ${css.warn}`}>{sessions.length}</span></div>
            {sessions.map(([site, value]) => <div className={css.report} key={site}>
              <span className={css.reportDot} />
              <div className={css.reportMain}>{value.model || site}<div className={css.reportError}>{value.error}</div></div>
            </div>)}
          </section>}

          <section className={css.card} data-browser-layout>
            <div className={css.cardHead}>
              <div>
                <h3 className={css.cardTitle}>{t('bridge.title')}</h3>
                <p className={css.cardDesc}>{t('bridge.caption')}</p>
              </div>
              <span className={`${css.tag}${bridge?.connected ? ` ${css.ok}` : ''}`}>{bridge?.connected ? t('bridge.connected') : t('bridge.disconnected')}</span>
            </div>
            <div className={css.grid}>
              <div className={css.field}>
                <span className={css.label}>{t('bridge.address')}</span>
                <div className={css.linkRow}>
                  <input className={css.input} readOnly value={bridge?.url || ''} />
                  {bridge?.url && <button className={css.btn} onClick={() => void copy('bridge.copiedAddress', bridge.url || '', 'common.copyFailed')}>{t('bridge.copyAddress')}</button>}
                </div>
              </div>
              <div className={css.field}>
                <span className={css.label}>{t('bridge.token')}</span>
                <div className={css.linkRow}>
                  <input className={css.input} type="password" readOnly value={bridge?.token || ''} />
                  {bridge?.token && <button className={css.btn} onClick={() => void copy('bridge.copiedToken', bridge.token || '', 'common.copyFailed')}>{t('bridge.copyToken')}</button>}
                </div>
              </div>
            </div>
            <p className={css.hint}>{t('webchat.sessionHint')}</p>
          </section>
        </>}

        {tab === 'rpa' && <>
          <section className={css.card} data-browser-layout>
            <div className={css.cardHead}>
              <div>
                <h3 className={css.cardTitle}>{t('rpa.channels')}</h3>
                <p className={css.cardDesc}>{t('rpa.channelsHint')}</p>
              </div>
            </div>
            <div className={css.task} data-browser-layout>
              <div className={css.taskMain}>{t('rpa.managed')}<div className={css.windowMeta}>{state?.rpa?.channels?.managed?.ready ? t('rpa.managedReady', { count: state.rpa.channels.managed.profiles || 0 }) : t('rpa.managedMissing')}</div></div>
              <span className={`${css.tag}${state?.rpa?.channels?.managed?.ready ? ` ${css.ok}` : ` ${css.warn}`}`}>{state?.rpa?.channels?.managed?.ready ? t('runtime.ready') : t('runtime.missing')}</span>
            </div>
            <div className={css.task} data-browser-layout>
              <div className={css.taskMain}>{t('rpa.local')}<div className={css.windowMeta}>{state?.rpa?.channels?.local?.connected ? t('rpa.localConnected', { url: state.rpa.channels.local.url || '' }) : t('rpa.localDisconnected')}</div></div>
              <span className={`${css.tag}${state?.rpa?.channels?.local?.connected ? ` ${css.ok}` : ''}`}>{state?.rpa?.channels?.local?.connected ? t('bridge.connected') : t('bridge.disconnected')}</span>
            </div>
            <div className={css.task} data-browser-layout>
              <div className={css.taskMain}>{t('rpa.desktop')}<div className={css.windowMeta}>{t('rpa.desktopHint')}</div><div className={css.windowMeta}>{t('rpa.cuaNeedsPermission')}</div></div>
              <span className={`${css.tag}${state?.rpa?.channels?.desktop?.providerReady ? ` ${css.ok}` : state?.rpa?.channels?.desktop?.enabled ? ` ${css.warn}` : ''}`}>
                {state?.rpa?.channels?.desktop?.providerReady ? t('rpa.cuaProviderReady') : state?.rpa?.channels?.desktop?.permissionReady ? t('rpa.cuaPermissionReady') : state?.rpa?.channels?.desktop?.enabled ? t('rpa.cuaEnabled') : t('rpa.cuaDisabled')}
              </span>
              {!state?.rpa?.channels?.desktop?.enabled && <button className={`${css.btn}`} disabled={busy === 'cua/enable'} onClick={() => void run('rpa.cuaEnabled', 'cua/enable')}>{t('rpa.cuaEnable')}</button>}
              <button className={`${css.btn}`} onClick={() => void load()}>{t('rpa.cuaRecheck')}</button>
            </div>
          </section>
          <section className={css.card} data-browser-layout>
            <div className={css.cardHead}>
              <div>
                <h3 className={css.cardTitle}>{t('tab.rpa')}</h3>
                <p className={css.cardDesc}>{t('rpa.last', { status: state?.rpa?.last?.status || '—', message: state?.rpa?.last?.message || '' })}</p>
              </div>
              <div className={css.actions}>
                <button className={css.btn} disabled={busy === 'rpa'} onClick={() => void run('rpa.refreshed', 'rpa', { auto: !state?.rpa?.auto })}>
                  {state?.rpa?.auto ? t('common.disable') : t('common.enable')} · {t('rpa.auto')}
                </button>
                <button className={css.btn} disabled={busy === 'rpa'} onClick={() => void run('rpa.refreshed', 'rpa', {})}>{t('rpa.refresh')}</button>
              </div>
            </div>
            {(state?.rpa?.tasks || []).map(task => <div className={css.task} data-browser-layout key={task.id || task.title}>
              <div className={css.taskMain}>{t('rpa.task', { id: task.id || '—' })} · {task.title}</div>
              <span className={`${css.tag}${task.done ? ` ${css.ok}` : ''}`}>{task.done ? t('rpa.done') : task.running ? t('rpa.running') : t('rpa.pending')}</span>
              {!task.done && <button className={`${css.btn}`} disabled={busy === 'rpa'} onClick={() => void run('rpa.executed', 'rpa', { taskId: task.id })}>{t('rpa.run')}</button>}
            </div>)}
            {(state?.rpa?.tasks || []).length === 0 && <div className={css.empty}>{t('rpa.empty')}</div>}
          </section>
        </>}

        {tab === 'runtime' && <>
          <section className={css.card} data-browser-layout>
            <div className={css.cardHead}>
              <div><h3 className={css.cardTitle}>{t('runtime.kernel')}</h3><p className={css.cardDesc}>{t('runtime.current', { path: state?.currentKernel || '—' })}</p></div>
              <span className={`${css.tag} ${state?.currentKernel ? css.ok : css.warn}`}>{state?.currentKernel ? t('runtime.ready') : t('runtime.missing')}</span>
            </div>
            {!state?.currentKernel && <p className={css.hint}>{t('runtime.missingHint')}</p>}
            <div className={css.form} style={{ marginTop: 10 }}>
              <input className={css.input} value={currentKernelPath} onChange={(event) =>{  setKernelPath(event.target.value) }} placeholder={t('runtime.pathPlaceholder')} />
              <button className={`${css.btn} ${css.primary}`} disabled={busy === 'runtime.imported'} onClick={() => void run('runtime.imported', 'kernels', { path: currentKernelPath })}>{t('runtime.import')}</button>
            </div>
          </section>
          <section className={css.card} data-browser-layout>
            <div className={css.cardHead}><h3 className={css.cardTitle}>{t('runtime.directory')}</h3></div>
            <div className={css.form}>
              <input className={css.input} value={currentKernelDir} onChange={(event) =>{  setKernelDir(event.target.value) }} placeholder={t('runtime.directory')} />
              <button className={css.btn} disabled={busy === 'runtime.directorySaved'} onClick={() => void run('runtime.directorySaved', 'kernel-root', { path: currentKernelDir })}>{t('runtime.saveDirectory')}</button>
            </div>
          </section>
          {(state?.kernels || []).length > 0 && <section className={css.card} data-browser-layout>
            <div className={css.cardHead}><h3 className={css.cardTitle}>{t('runtime.kernel')}</h3></div>
            {state?.kernels.map(kernel => <div className={css.task} data-browser-layout key={kernel.id}>
              <div className={css.taskMain}>{kernel.name}<div className={css.windowMeta}>{kernel.path}</div></div>
              <span className={`${css.tag}${state.currentKernel === kernel.path ? ` ${css.ok}` : ''}`}>{state.currentKernel === kernel.path ? t('runtime.ready') : t('runtime.localImported')}</span>
              <button className={`${css.btn} ${css.danger}`} onClick={() => void run('runtime.kernelDeleted', 'kernels/' + kernel.id)}>{t('common.delete')}</button>
            </div>)}
          </section>}
          <section className={css.card} data-browser-layout>
            <div className={css.field}><span className={css.label}>{t('runtime.kernelRoot', { path: state?.kernelRoot || '—' })}</span></div>
            <div className={css.field}><span className={css.label}>{t('runtime.dataRoot', { path: state?.dataDir || '—' })}</span></div>
            <p className={css.hint}>{t('runtime.loopback')}</p>
            {state?.kernelError && <p className={css.reportError}>{state.kernelError}</p>}
          </section>
        </>}

      </div>

      {editing && <div className={css.dialog} role="dialog" aria-modal="true" aria-label={t('edit.title')} onMouseDown={(event) => { if (event.target === event.currentTarget) setEditing(null) }}>
        <div className={css.dialogCard}>
          <div className={css.dialogHead}><h3 className={css.dialogTitle}>{t('edit.title')}</h3><button className={`${css.btn}`} onClick={() =>{  setEditing(null) }}>{t('common.cancel')}</button></div>
          <div className={css.grid}>
            <div className={css.field}><span className={css.label}>{t('edit.name')}</span><input className={css.input} value={editName} onChange={(event) =>{  setEditName(event.target.value) }} /></div>
            <div className={css.field}><span className={css.label}>{t('edit.system')}</span><input className={css.input} readOnly value={editing.platform} /></div>
            <div className={css.field}><span className={css.label}>{t('edit.network')}</span><select className={css.select} value={editProxyEnabled ? 'proxy' : 'direct'} onChange={(event) =>{  setEditProxyEnabled(event.target.value === 'proxy') }}><option value="direct">{t('proxy.direct')}</option><option value="proxy">{t('proxy.proxy')}</option></select></div>
            {editProxyEnabled && <>
              <div className={css.field}><span className={css.label}>{t('edit.proxyHost')}</span><input className={css.input} value={editProxyHost} onChange={(event) =>{  setEditProxyHost(event.target.value) }} /></div>
              <div className={css.field}><span className={css.label}>{t('proxy.port')}</span><input className={css.input} value={editProxyPort} onChange={(event) =>{  setEditProxyPort(event.target.value) }} inputMode="numeric" /></div>
              <div className={css.field}><span className={css.label}>{t('proxy.username')}</span><input className={css.input} value={editProxyUser} onChange={(event) =>{  setEditProxyUser(event.target.value) }} /></div>
              <div className={css.field}><span className={css.label}>{t('proxy.password')}</span><input className={css.input} type="password" value={editPassword} onChange={(event) =>{  setEditPassword(event.target.value) }} placeholder={t('edit.keepPassword')} /></div>
            </>}
            <div className={css.field}><span className={css.label}>{t('edit.canvas')}</span><select className={css.select} value={editCanvas} onChange={(event) =>{  setEditCanvas(event.target.value as 'off' | 'light' | 'strict') }}><option value="off">{t('edit.off')}</option><option value="light">{t('edit.light')}</option><option value="strict">{t('edit.strict')}</option></select></div>
            <div className={css.field}><span className={css.label}>{t('edit.audio')}</span><select className={css.select} value={editAudio} onChange={(event) =>{  setEditAudio(event.target.value as 'off' | 'light' | 'strict') }}><option value="off">{t('edit.off')}</option><option value="light">{t('edit.light')}</option><option value="strict">{t('edit.strict')}</option></select></div>
          </div>
          <div className={css.actions} style={{ marginTop: 16, justifyContent: 'flex-end' }}>
            <button className={css.btn} onClick={() =>{  setEditing(null) }}>{t('common.cancel')}</button>
            <button className={`${css.btn} ${css.primary}`} disabled={busy === 'window.saved'} onClick={() => void saveEdit()}>{t('common.save')}</button>
          </div>
        </div>
      </div>}
    </div>
  )
}

const SLOT_ID = 'awbotdsh-browser-settings'
export const inject = ['slots', 'locale']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }))
  const controller = new BrowserSettingsController(browserSettingsRequest)
  ctx.effect(() => () =>{  controller.dispose() })
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('settings.app.general', () => ctx.slots.register({
    name: 'settings.app.general',
    id: SLOT_ID,
    order: 2,
    label: () => t('settings.title'),
    locale: NS,
    inject: () => ({
      hooks: { browserSettings: controller.store },
      load: () => controller.load(),
      execute: (action: string, payload: Record<string, unknown> | undefined, success: string) =>
        controller.execute(action, payload, success),
      notify: (value: string) =>{  controller.notify(value) },
    }),
  }, BrowserSettings))
}
