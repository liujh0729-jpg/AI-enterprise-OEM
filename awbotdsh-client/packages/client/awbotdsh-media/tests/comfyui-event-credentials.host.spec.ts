import http from 'node:http'
import type { IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ComfyRuntime, EVENTS_COOKIE, EXTERNAL_SESSION } from '../src/tools/comfyui/host/runtime.js'
import { VideoMedia } from '../src/tools/comfyui/host/media.js'

// An EventSource cannot send a header, so the task-event stream used to carry the master token in
// its URL — where browser history, proxy logs and Referer keep it. These specs pin the replacement:
// header first, then an HttpOnly SameSite cookie minted for one session, and last a one-time ticket
// that is dead after its first accepted use. The master token is header-only from now on.

const pane = { clientId: 'client-credentials-aaaa', sessionId: 'session-credentials-aaaa' }
const other = { clientId: 'client-credentials-bbbb', sessionId: 'session-credentials-bbbb' }

/** A request as `authorizeEvents` reads it: only the URL and the headers matter. */
function request(url: string, headers: Record<string, string | undefined> = {}): IncomingMessage {
  return { url, headers } as unknown as IncomingMessage
}
/** The cookie header a browser would send back after `Set-Cookie`. */
function cookieHeader(setCookie: string): string {
  const value = setCookie.slice(setCookie.indexOf('=') + 1).split(';')[0] as string
  return 'dsh_prefs=1; ' + EVENTS_COOKIE + '=' + value
}

const runtime = new ComfyRuntime('nowhere/config.json', { url: 'http://127.0.0.1:8188' })
let ticketServer: http.Server
let ticketBase = ''

beforeAll(async () => {
  // The ticket route is registered on the DSH web server in host.js; the handler itself lives on
  // the runtime so its HTTP contract (status, Set-Cookie flags, body) is testable here.
  ticketServer = http.createServer((req, res) => { void runtime.handleEventTicket(req, res) })
  await new Promise<void>(ready => ticketServer.listen(0, '127.0.0.1', ready))
  ticketBase = `http://127.0.0.1:${(ticketServer.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>(ready => ticketServer.close(() =>{  ready() }))
})

describe('事件流凭证：POST /dsh-comfyui/ticket', () => {
  it('用 token 头换 ticket，并下发 HttpOnly、SameSite 的同会话 cookie', async () => {
    const res = await fetch(`${ticketBase}/dsh-comfyui/ticket`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dsh-Comfy-Token': runtime.token },
      body: JSON.stringify({ sessionId: pane.sessionId }),
    })
    expect(res.status).toBe(200)
    const body = await res.json() as { ticket: string; expiresAt: number }
    expect(typeof body.ticket).toBe('string')
    expect(body.ticket).not.toBe(runtime.token)
    expect(body.expiresAt).toBeGreaterThan(Date.now())
    expect(JSON.stringify(body)).not.toContain(runtime.token)
    const setCookie = res.headers.get('set-cookie') ?? ''
    expect(setCookie.startsWith(EVENTS_COOKIE + '=')).toBe(true)
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Strict')
    expect(setCookie).toContain('Path=/dsh-comfyui')
    expect(setCookie).not.toContain(runtime.token)
  })

  it('没有 token 头、外部会话或非 POST 都被拒绝', async () => {
    const anonymous = await fetch(`${ticketBase}/dsh-comfyui/ticket`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: pane.sessionId }),
    })
    expect(anonymous.status).toBe(403)
    const wrong = await fetch(`${ticketBase}/dsh-comfyui/ticket`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dsh-Comfy-Token': 'wrong' },
      body: JSON.stringify({ sessionId: pane.sessionId }),
    })
    expect(wrong.status).toBe(403)
    const external = await fetch(`${ticketBase}/dsh-comfyui/ticket`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dsh-Comfy-Token': runtime.token },
      body: JSON.stringify({ sessionId: EXTERNAL_SESSION }),
    })
    expect(external.status).toBe(400)
    const get = await fetch(`${ticketBase}/dsh-comfyui/ticket`, { headers: { 'X-Dsh-Comfy-Token': runtime.token } })
    expect(get.status).toBe(405)
  })
})

describe('事件流授权顺序：header → cookie → 一次性 ticket', () => {
  it('主 token 放在 query 里不再算凭证', () => {
    expect(runtime.authorizeEvents(request(`/dsh-comfyui/events?sessionId=${pane.sessionId}&token=${encodeURIComponent(runtime.token)}`),
      pane.sessionId)).toBeNull()
    // A query string alone never authorizes, even when it names a real session.
    expect(runtime.authorizeEvents(request(`/dsh-comfyui/events?sessionId=${pane.sessionId}`), pane.sessionId)).toBeNull()
  })

  it('header 优先：主 token 可开任意会话流，签名凭证只能开自己的会话', () => {
    expect(runtime.authorizeEvents(request(`/dsh-comfyui/events?sessionId=${pane.sessionId}`,
      { 'x-dsh-comfy-token': runtime.token }), pane.sessionId)).toEqual({ sessionId: pane.sessionId, via: 'header' })
    const grant = runtime.mintEventsGrant(pane.sessionId).value
    expect(runtime.authorizeEvents(request(`/dsh-comfyui/events?sessionId=${pane.sessionId}`,
      { 'x-dsh-comfy-token': grant }), pane.sessionId)).toEqual({ sessionId: pane.sessionId, via: 'header' })
    expect(runtime.authorizeEvents(request(`/dsh-comfyui/events?sessionId=${other.sessionId}`,
      { 'x-dsh-comfy-token': grant }), other.sessionId)).toBeNull()
  })

  it('cookie 正常：ticket 端点下发的 cookie 能开同会话流，不能开别的会话', () => {
    const issued = runtime.mintEventStreamCredential(pane.sessionId)
    const cookie = cookieHeader(issued.cookie)
    expect(runtime.authorizeEvents(request(`/dsh-comfyui/events?sessionId=${pane.sessionId}`, { cookie }), pane.sessionId))
      .toEqual({ sessionId: pane.sessionId, via: 'cookie' })
    expect(runtime.authorizeEvents(request(`/dsh-comfyui/events?sessionId=${other.sessionId}`, { cookie }), other.sessionId)).toBeNull()
    // A cookie whose signature was tampered with is not a grant. The change lands mid-signature so
    // it cannot fall into the unused base64 bits of the last character.
    const raw = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1))
    const flipped = raw.slice(0, 20) + (raw[20] === 'A' ? 'B' : 'A') + raw.slice(21)
    const tampered = 'dsh_comfy_events=' + encodeURIComponent(flipped)
    expect(runtime.authorizeEvents(request(`/dsh-comfyui/events?sessionId=${pane.sessionId}`, { cookie: tampered }), pane.sessionId))
      .toBeNull()
  })

  it('ticket 一次性：第二条请求失败，过期与跨会话同样失败', () => {
    const issued = runtime.mintEventTicket(pane.sessionId)
    const url = `/dsh-comfyui/events?sessionId=${pane.sessionId}&ticket=${issued.ticket}`
    expect(runtime.authorizeEvents(request(url), pane.sessionId)).toEqual({ sessionId: pane.sessionId, via: 'ticket' })
    expect(runtime.authorizeEvents(request(url), pane.sessionId)).toBeNull()

    const expired = runtime.mintEventTicket(pane.sessionId, undefined, -1)
    expect(runtime.authorizeEvents(request(`/dsh-comfyui/events?sessionId=${pane.sessionId}&ticket=${expired.ticket}`),
      pane.sessionId)).toBeNull()

    const bound = runtime.mintEventTicket(pane.sessionId, pane.clientId)
    expect(runtime.consumeEventTicket(bound.ticket, pane.sessionId, other.clientId)).toBeNull()
    // A rejected binding check burns the ticket instead of leaving it replayable.
    expect(runtime.consumeEventTicket(bound.ticket, pane.sessionId, pane.clientId)).toBeNull()
  })

  it('一次性 ticket 的 sessionId 必须与声明的会话一致', () => {
    const issued = runtime.mintEventTicket(other.sessionId)
    expect(runtime.authorizeEvents(request(`/dsh-comfyui/events?sessionId=${pane.sessionId}&ticket=${issued.ticket}`),
      pane.sessionId)).toBeNull()
  })
})

describe('凭证不落日志', () => {
  it('授权成功或失败都不把主 token 写进日志或响应', async () => {
    const logged: string[] = []
    const spies = [
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')) }),
      vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')) }),
      vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')) }),
      vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')) }),
    ]
    try {
      // The rejected path is the dangerous one: it sees the master token in the URL.
      runtime.authorizeEvents(request(`/dsh-comfyui/events?sessionId=${pane.sessionId}&token=${encodeURIComponent(runtime.token)}`),
        pane.sessionId)
      const issued = runtime.mintEventStreamCredential(pane.sessionId)
      runtime.authorizeEvents(request(`/dsh-comfyui/events?sessionId=${pane.sessionId}`, { cookie: cookieHeader(issued.cookie) }),
        pane.sessionId)
      runtime.authorizeEvents(request(`/dsh-comfyui/events?sessionId=${pane.sessionId}&ticket=${issued.ticket}`), pane.sessionId)
      const res = await fetch(`${ticketBase}/dsh-comfyui/ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Dsh-Comfy-Token': runtime.token },
        body: JSON.stringify({ sessionId: pane.sessionId }),
      })
      expect(res.status).toBe(200)
      expect(await res.text()).not.toContain(runtime.token)
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(logged.join('\n')).not.toContain(runtime.token)
  })
})

describe('媒体直链 ticket 有界', () => {
  const media = new VideoMedia({ url: 'http://127.0.0.1:8188' })
  media.key = Buffer.alloc(32, 7)
  const file = { filename: 'preview.png', subfolder: '', type: 'output' }

  it('describe 出的地址带过期时间，验签与绑定仍然生效', () => {
    const { url } = media.describe(file, 'prompt-1', pane.sessionId)
    expect(url).toMatch(/^\/dsh-comfyui\/media\?ticket=/)
    const ticket = new URL('http://localhost' + url).searchParams.get('ticket')
    const verified = media.verify(ticket)
    expect(verified).toMatchObject({ filename: 'preview.png', sessionId: pane.sessionId,
      server: 'http://127.0.0.1:8188' })
    expect(typeof verified.expiresAt).toBe('number')
  })

  it('过期或被改绑到别的会话的媒体 ticket 被拒绝', () => {
    const expired = Buffer.from(JSON.stringify({ ...file, sessionId: pane.sessionId,
      server: 'http://127.0.0.1:8188', expiresAt: Date.now() - 1 })).toString('base64url')
    expect(() => media.verify(expired + '.' + media.sign(expired).toString('base64url'))).toThrow('已过期')
    const foreign = Buffer.from(JSON.stringify({ ...file, sessionId: pane.sessionId,
      server: 'http://127.0.0.1:9188', expiresAt: Date.now() + 60000 })).toString('base64url')
    expect(() => media.verify(foreign + '.' + media.sign(foreign).toString('base64url'))).toThrow('不属于当前 ComfyUI 连接')
  })
})
