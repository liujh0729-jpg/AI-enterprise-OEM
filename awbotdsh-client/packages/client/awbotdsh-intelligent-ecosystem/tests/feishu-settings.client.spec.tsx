// @vitest-environment jsdom
/**
 * 应用基础设置里的飞书设置卡：凭证保存不回显 App Secret、授权登录展示链接与二维码并轮询、
 * 退出与清除需二次确认、设置保存与审计读取兼容对象 / 数组两种响应。
 */
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeishuSettingsCard } from '../src/client/feishu-settings.tsx'
import { zh } from '../src/client/locales.ts'

const IW = '/api/intelligent-work/feishu'
const POLL_MS = 2500

function translate(key: string, params?: Record<string, unknown>): string {
  const template = key in zh ? zh[key as keyof typeof zh] : key
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match))
}

const t = translate as never

const PENDING = {
  deviceCode: 'device-123',
  verificationUrl: 'https://example.test/feishu/verify',
  qrDataUrl: 'data:image/png;base64,AAAA',
  expiresAt: '2099-01-01T00:00:00.000Z',
}

const BASE_STATUS = {
  configured: true,
  appId: 'cli_test_app',
  brand: 'feishu',
  appSecretSaved: true,
  cli: {
    available: true,
    version: '1.2.3',
    expectedVersion: '1.2.3',
    path: '/usr/local/bin/lark',
    source: 'system',
    bundled: false,
  },
  auth: {
    loggedIn: false,
    identity: '',
    scopes: [],
    missingScopes: ['base:record:read'],
  },
  settings: {
    defaultIdentity: 'user',
    enabledDomains: ['im', 'docs'],
    writeConfirm: false,
    auditRetentionDays: 30,
    autoUpgrade: false,
  },
  pendingAuth: null,
  auditCount: 2,
}

const AUDIT_ITEMS = [
  { at: '2026-01-01T00:00:00.000Z', action: 'im.list', domain: 'im', identity: 'user', ok: true, durationMs: 18 },
  { at: '2026-01-01T00:01:00.000Z', action: 'doc.write', domain: 'doc', identity: 'bot', ok: false, code: 'E_IM_DENIED', error: 'denied' },
]

interface Call {
  method: string
  url: string
  path: string
  body: Record<string, unknown> | null
}

type RouteHandler = (call: Call) => unknown

interface StubOptions {
  status?: () => unknown
  audit?: unknown
  routes?: Record<string, RouteHandler>
}

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response
}

function stubFetch(options: StubOptions = {}): Call[] {
  const calls: Call[] = []
  const statusBody = options.status ?? (() => BASE_STATUS)
  const auditBody = options.audit ?? { items: AUDIT_ITEMS }
  const routes = options.routes ?? {}
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const method = init?.method ?? 'GET'
    const rawBody = init?.body
    const body = typeof rawBody === 'string' ? JSON.parse(rawBody) as Record<string, unknown> : null
    const relative = url.slice(url.indexOf(IW) + IW.length)
    const [pathPart] = relative.split('?')
    const path = pathPart ?? relative
    const call = { method, url, path, body }
    calls.push(call)
    if (path === '/status') return jsonResponse(statusBody())
    if (path === '/audit') return jsonResponse(auditBody)
    const handler = routes[path]
    if (handler !== undefined) return jsonResponse(handler(call))
    return jsonResponse({})
  }))
  return calls
}

async function flush(rounds = 25): Promise<void> {
  await act(async () => {
    for (let index = 0; index < rounds; index += 1) await Promise.resolve()
  })
}

async function mount(): Promise<void> {
  render(createElement(FeishuSettingsCard, { t } as never))
  await flush()
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Feishu settings card', () => {
  it('renders status, credentials, preferences and audit sections', async () => {
    stubFetch()
    await mount()
    expect(screen.getByText(zh['feishu.credentials'])).toBeTruthy()
    expect(screen.getByText(zh['feishu.cli'])).toBeTruthy()
    expect(screen.getByRole('button', { name: zh['feishu.authStart'] })).toBeTruthy()
    expect(screen.getByText(zh['feishu.preferences'])).toBeTruthy()
    expect(screen.getByText(zh['feishu.audit'])).toBeTruthy()
    const appIdInput = screen.getByLabelText(zh['feishu.appId']) as HTMLInputElement
    expect(appIdInput.value).toBe('cli_test_app')
    const secretInput = screen.getByLabelText(zh['feishu.appSecret']) as HTMLInputElement
    expect(secretInput.value).toBe('')
    expect(secretInput.type).toBe('password')
    expect(secretInput.placeholder).toBe(zh['feishu.appSecretSavedPlaceholder'])
    expect(screen.getByLabelText(zh['feishu.defaultIdentity']).value).toBe('user')
    expect(screen.getByRole('checkbox', { name: zh['feishu.domain.im'] }).checked).toBe(true)
    expect(screen.getByRole('checkbox', { name: zh['feishu.domain.base'] }).checked).toBe(false)
    expect(screen.getByText('im.list')).toBeTruthy()
    expect(screen.getByText('E_IM_DENIED')).toBeTruthy()
    expect(screen.getByText(zh['feishu.authMissingScopesHint'])).toBeTruthy()
  })

  it('saves app credentials without echoing the secret back', async () => {
    const calls = stubFetch()
    await mount()
    const secret = 'very-secret-value'
    fireEvent.change(screen.getByLabelText(zh['feishu.appId']), { target: { value: 'cli_new_app' } })
    fireEvent.change(screen.getByLabelText(zh['feishu.appSecret']), { target: { value: secret } })
    fireEvent.click(screen.getByRole('button', { name: zh['feishu.saveConfig'] }))
    await flush()
    const saved = calls.find(call => call.path === '/config')
    expect(saved?.method).toBe('POST')
    expect(saved?.body).toEqual({ appId: 'cli_new_app', appSecret: secret, brand: 'feishu' })
    expect(screen.getByLabelText(zh['feishu.appSecret']).value).toBe('')
    expect(screen.queryByDisplayValue(secret)).toBeNull()
    expect(document.body.textContent ?? '').not.toContain(secret)
    expect(screen.getByText(zh['feishu.configSaved'])).toBeTruthy()
  })

  it('keeps the saved secret when the secret field is left empty', async () => {
    const calls = stubFetch()
    await mount()
    fireEvent.click(screen.getByRole('button', { name: zh['feishu.saveConfig'] }))
    await flush()
    const saved = calls.find(call => call.path === '/config')
    expect(saved?.body).toEqual({ appId: 'cli_test_app', brand: 'feishu' })
  })

  it('clears the app configuration only after confirmation', async () => {
    const calls = stubFetch()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await mount()
    const clearButton = screen.getByRole('button', { name: zh['feishu.clearConfig'] })
    fireEvent.click(clearButton)
    await flush()
    expect(confirmSpy).toHaveBeenCalledWith(zh['feishu.clearConfigConfirm'])
    expect(calls.some(call => call.path === '/config/clear')).toBe(false)
    confirmSpy.mockReturnValue(true)
    fireEvent.click(clearButton)
    await flush()
    expect(calls.some(call => call.path === '/config/clear' && call.method === 'POST')).toBe(true)
    expect(screen.getByText(zh['feishu.configCleared'])).toBeTruthy()
  })

  it('shows the authorization link and QR code, then polls until signed in', async () => {
    vi.useFakeTimers()
    const pendingStatus = { ...BASE_STATUS, pendingAuth: PENDING }
    const signedIn = {
      ...BASE_STATUS,
      auth: { loggedIn: true, identity: 'user', userName: 'Alice', scopes: ['im', 'doc'], missingScopes: [] },
      pendingAuth: null,
    }
    const calls = stubFetch({
      status: () => BASE_STATUS,
      routes: {
        '/auth/start': () => ({ status: pendingStatus, pendingAuth: PENDING }),
        '/auth/poll': () => ({ status: signedIn, pendingAuth: null }),
      },
    })
    render(createElement(FeishuSettingsCard, { t } as never))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: zh['feishu.authStart'] }))
    await flush()
    const link = screen.getByRole('link', { name: zh['feishu.authOpenLink'] })
    expect(link.getAttribute('href')).toBe(PENDING.verificationUrl)
    expect(screen.getByText(PENDING.verificationUrl)).toBeTruthy()
    const qr = screen.getByAltText(zh['feishu.authQrAlt'])
    expect(qr.getAttribute('src')).toBe(PENDING.qrDataUrl)
    expect(screen.getByText(zh['feishu.authPending'])).toBeTruthy()
    expect(calls.some(call => call.path === '/auth/poll')).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS) })
    await flush()
    const pollCalls = calls.filter(call => call.path === '/auth/poll')
    expect(pollCalls).toHaveLength(1)
    expect(pollCalls[0]?.method).toBe('POST')
    expect(pollCalls[0]?.body).toEqual({ deviceCode: PENDING.deviceCode })
    expect(screen.getByText(zh['feishu.authSuccess'])).toBeTruthy()
    expect(screen.queryByText(zh['feishu.authPending'])).toBeNull()
    expect(screen.getByText(zh['feishu.authLoggedIn'])).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS * 2) })
    expect(calls.filter(call => call.path === '/auth/poll')).toHaveLength(1)
  })

  it('stops polling after unmount', async () => {
    vi.useFakeTimers()
    const pendingStatus = { ...BASE_STATUS, pendingAuth: PENDING }
    const calls = stubFetch({ status: () => pendingStatus })
    const view = render(createElement(FeishuSettingsCard, { t } as never))
    await flush()
    expect(screen.getByText(zh['feishu.authPending'])).toBeTruthy()
    view.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS * 3) })
    expect(calls.some(call => call.path === '/auth/poll')).toBe(false)
  })

  it('asks for confirmation before signing out', async () => {
    const loggedInStatus = {
      ...BASE_STATUS,
      auth: { loggedIn: true, identity: 'user', userName: 'Alice', scopes: ['im'], missingScopes: [] },
    }
    const calls = stubFetch({ status: () => loggedInStatus })
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await mount()
    const logoutButton = screen.getByRole('button', { name: zh['feishu.logout'] })
    fireEvent.click(logoutButton)
    await flush()
    expect(confirmSpy).toHaveBeenCalledWith(zh['feishu.logoutConfirm'])
    expect(calls.some(call => call.path === '/auth/logout')).toBe(false)
    confirmSpy.mockReturnValue(true)
    fireEvent.click(logoutButton)
    await flush()
    expect(calls.some(call => call.path === '/auth/logout' && call.method === 'POST')).toBe(true)
    expect(screen.getByText(zh['feishu.loggedOut'])).toBeTruthy()
  })

  it('saves identity, safety and allowed domain settings', async () => {
    const calls = stubFetch()
    await mount()
    fireEvent.change(screen.getByLabelText(zh['feishu.defaultIdentity']), { target: { value: 'bot' } })
    fireEvent.click(screen.getByRole('checkbox', { name: zh['feishu.writeConfirm'] }))
    fireEvent.click(screen.getByRole('checkbox', { name: zh['feishu.autoUpgrade'] }))
    fireEvent.click(screen.getByRole('checkbox', { name: zh['feishu.domain.base'] }))
    fireEvent.click(screen.getByRole('checkbox', { name: zh['feishu.domain.im'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['feishu.saveSettings'] }))
    await flush()
    const saved = calls.find(call => call.path === '/settings')
    expect(saved?.method).toBe('POST')
    expect(saved?.body).toEqual({
      defaultIdentity: 'bot',
      enabledDomains: ['docs', 'base'],
      writeConfirm: true,
      auditRetentionDays: 30,
      autoUpgrade: true,
    })
    expect(screen.getByText(zh['feishu.settingsSaved'])).toBeTruthy()
  })

  it('handles backend shapes: direct pending auth, entries audit, empty domains as all, numeric expiry', async () => {
    const pending = {
      deviceCode: 'device-real',
      verificationUrl: 'https://example.test/feishu/real',
      qrDataUrl: 'data:image/png;base64,BBBB',
      expiresAt: Date.now() + 600_000,
    }
    const loggedInStatus = {
      ...BASE_STATUS,
      settings: { ...BASE_STATUS.settings, enabledDomains: [] },
      auth: { loggedIn: true, identity: 'user', userName: 'Bob', scopes: ['im'], missingScopes: [] },
    }
    let signedIn = false
    const calls = stubFetch({
      status: () => (signedIn ? loggedInStatus : { ...BASE_STATUS, settings: { ...BASE_STATUS.settings, enabledDomains: [] } }),
      audit: { entries: [{ ts: 1767225600000, iso: '2026-01-01T00:00:00.000Z', action: 'im/send', domain: 'im', identity: 'bot', ok: true, code: '', durationMs: 9 }] },
      routes: {
        '/auth/start': () => pending,
        '/auth/poll': () => { signedIn = true; return { ok: true, status: 'authorized', pendingAuth: null, missingScopes: [], auth: loggedInStatus.auth } },
      },
    })
    await mount()
    // enabledDomains=[] 表示全部允许，界面应显示全部勾选，且审计读取 entries 字段。
    expect(screen.getByRole('checkbox', { name: zh['feishu.domain.doc'] }).checked).toBe(true)
    expect(screen.getByText('im/send')).toBeTruthy()

    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: zh['feishu.authStart'] }))
    await flush()
    expect(screen.getByText(pending.verificationUrl)).toBeTruthy()
    expect(screen.getByText(zh['feishu.authPending'])).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS) })
    await flush()
    expect(calls.some(call => call.path === '/auth/start')).toBe(true)
    expect(calls.some(call => call.path === '/auth/poll')).toBe(true)
    expect(screen.getByText(zh['feishu.authSuccess'])).toBeTruthy()
  })

  it('loads audit records from an array response and clears after confirmation', async () => {
    const calls = stubFetch({
      audit: [{ at: '2026-01-01T00:00:00.000Z', action: 'doc.read', identity: 'bot', ok: true, durationMs: 12 }],
    })
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    await mount()
    expect(screen.getByText('doc.read')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['feishu.clearAudit'] }))
    await flush()
    expect(confirmSpy).toHaveBeenCalledWith(zh['feishu.clearAuditConfirm'])
    expect(calls.some(call => call.path === '/audit/clear' && call.method === 'POST')).toBe(true)
    expect(screen.getByText(zh['feishu.auditCleared'])).toBeTruthy()
  })
})
