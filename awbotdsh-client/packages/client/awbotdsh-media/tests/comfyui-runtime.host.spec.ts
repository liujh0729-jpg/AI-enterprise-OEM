import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ComfyAssets } from '../src/tools/comfyui/assets.ts'
import { BRIDGE_PROTOCOL, ComfyRuntime, EXTERNAL_SESSION } from '../src/tools/comfyui/host/runtime.js'

// The bridge and proxy used to hand the master token to any local GET and forward any local
// request into ComfyUI, so a process that never touched a panel could rewrite the canvas without
// the write lease. These specs pin the two S0 invariants: no token without a pane identity, and no
// proxied request without the same session credential (plus the lease for writes).

const pane = { clientId: 'client-1111-aaaa-bbbb', sessionId: 'session-1111-aaaa-bbbb' }
const second = { clientId: 'client-2222-cccc-dddd', sessionId: 'session-2222-cccc-dddd' }

/** bootstrap 响应体；401 时不返回任何凭证字段，因此每个字段都可能缺失。 */
interface BootstrapBody {
  readonly token?: string
  readonly bridgeToken?: string
  readonly bridgeTicket?: string
  readonly bridgeProtocol?: string
  readonly bridgeVersion?: string
  readonly bridgeBase?: string
}

/** 桥接失败响应体：只声明本 spec 断言到的字段。 */
interface BridgeErrorBody {
  readonly code?: string
  readonly lease?: { readonly holder: string | null } | null
}

/** `Response.json()` 返回 `any`；断言前统一收窄到上面声明的线上形状。 */
async function jsonAs<T>(res: Response): Promise<T> {
  return await res.json() as T
}

let upstream: http.Server
let upstreamPort = 0
let upstreamRequests: { method: string; url: string }[] = []
let runtime: ComfyRuntime
let base = ''
let directory = ''

beforeAll(async () => {
  const assets = new ComfyAssets(resolve(import.meta.dirname, '../assets/comfyui'))
  upstream = http.createServer((req, res) => {
    upstreamRequests.push({ method: req.method ?? '', url: req.url ?? '' })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise<void>(ready => upstream.listen(0, '127.0.0.1', ready))
  upstreamPort = (upstream.address() as AddressInfo).port
  directory = await mkdtemp(join(tmpdir(), 'dsh-comfyui-runtime-'))
  runtime = await new ComfyRuntime(join(directory, 'config.json'), { url: `http://127.0.0.1:${upstreamPort}`, port: 0, assets }).start()
  base = runtime.frameOrigin as string
})

afterAll(async () => {
  await runtime.stop()
  await new Promise<void>(ready => upstream.close(() =>{  ready() }))
  await rm(directory, { recursive: true, force: true })
})

const grantFor = async (identity: { clientId: string; sessionId: string }): Promise<string> => {
  const res = await fetch(`${base}/__dsh_comfyui/bootstrap?clientId=${identity.clientId}&sessionId=${identity.sessionId}`)
  expect(res.status).toBe(200)
  const body = await jsonAs<BootstrapBody>(res)
  return body.bridgeToken ?? ''
}
/** The one-time ticket the same handshake hands the command stream; a URL may carry only this. */
const ticketFor = async (identity: { clientId: string; sessionId: string }): Promise<string> => {
  const res = await fetch(`${base}/__dsh_comfyui/bootstrap?clientId=${identity.clientId}&sessionId=${identity.sessionId}`)
  expect(res.status).toBe(200)
  const body = await jsonAs<BootstrapBody>(res)
  return body.bridgeTicket ?? ''
}
const postBridge = (path: string, body: unknown, token: string) => fetch(`${base}/__dsh_comfyui/${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dsh-Comfy-Token': token }, body: JSON.stringify(body),
})

/** 命令流地址：query 一处拼好，`bridgeProtocol` 与一次性 ticket 一起声明。 */
function commandsUrl(params: Record<string, string>): string {
  const query = new URLSearchParams({ ...params, bridgeProtocol: String(BRIDGE_PROTOCOL) })
  return `${base}/__dsh_comfyui/commands?${query.toString()}`
}

describe('ComfyUI 桥接凭证发放', () => {
  it('没有面板页身份的 bootstrap 得到 401，且不返回任何 token', async () => {
    const anonymous = await fetch(`${base}/__dsh_comfyui/bootstrap`)
    expect(anonymous.status).toBe(401)
    const body = await jsonAs<BootstrapBody>(anonymous)
    expect(body.token).toBeUndefined()
    expect(body.bridgeToken).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain(runtime.token)

    // A standalone ComfyUI page is not a session, so it is not a control plane either.
    const external = await fetch(`${base}/__dsh_comfyui/bootstrap?clientId=${pane.clientId}&sessionId=${EXTERNAL_SESSION}`)
    expect(external.status).toBe(401)
  })

  it('凭证绑定面板页与会话，且不等于主 token', async () => {
    const res = await fetch(`${base}/__dsh_comfyui/bootstrap?clientId=${pane.clientId}&sessionId=${pane.sessionId}`)
    expect(res.status).toBe(200)
    const body = await jsonAs<BootstrapBody>(res)
    expect(body.bridgeToken).not.toBe(runtime.token)
    expect(JSON.stringify(body)).not.toContain(runtime.token)
    const grant = runtime.verifyBridgeGrant(body.bridgeToken ?? '')
    expect(grant?.clientId).toBe(pane.clientId)
    expect(grant?.sessionId).toBe(pane.sessionId)
    expect(grant?.origin).toBe(`http://127.0.0.1:${upstreamPort}`)
    expect(typeof grant?.expiresAt).toBe('number')
  })

  it('bootstrap 仍然保留 bridge 启动所需的版本与协议信息', async () => {
    const body = await jsonAs<BootstrapBody>(await fetch(
      `${base}/__dsh_comfyui/bootstrap?clientId=${pane.clientId}&sessionId=${pane.sessionId}`,
    ))
    expect(body.bridgeProtocol).toBe(BRIDGE_PROTOCOL)
    expect(body.bridgeVersion).toBe(runtime.bridgeVersion)
    expect(body.bridgeBase).toBe(base)
  })

  it('bootstrap 只交出一次性 ticket，不把主 token 放进任何地址', async () => {
    const body = await jsonAs<BootstrapBody>(await fetch(
      `${base}/__dsh_comfyui/bootstrap?clientId=${pane.clientId}&sessionId=${pane.sessionId}`,
    ))
    expect(typeof body.bridgeTicket).toBe('string')
    expect(body.bridgeTicket).not.toBe(runtime.token)
    expect(JSON.stringify(body)).not.toContain(runtime.token)
  })

  it('bridge.js 源码不再内嵌密钥', async () => {
    const res = await fetch(`${base}/__dsh_comfyui/bridge.js`)
    expect(res.status).toBe(200)
    const code = await res.text()
    expect(code).not.toContain(runtime.token)
    expect(code).not.toContain('__DSH_BRIDGE_TOKEN__')
    expect(code).not.toContain('__DSH_BRIDGE_VERSION__')
    expect(code).toContain(runtime.bridgeVersion as string)
  })

  it('篡改、过期与跨会话的凭证一律失效', async () => {
    const grant = await grantFor(pane)
    const [data, signature] = grant.split('.')
    const forged = Buffer.from(JSON.stringify({ clientId: pane.clientId, sessionId: second.sessionId,
      origin: runtime.url, expiresAt: Date.now() + 60000 })).toString('base64url')
    expect(runtime.verifyBridgeGrant(`${forged}.${signature}`)).toBeNull()
    const expired = Buffer.from(JSON.stringify({ clientId: pane.clientId, sessionId: pane.sessionId,
      origin: runtime.url, expiresAt: Date.now() - 1 })).toString('base64url')
    expect(runtime.verifyBridgeGrant(`${expired}.${runtime.signBridgeGrant(expired).toString('base64url')}`)).toBeNull()
    expect(runtime.verifyBridgeGrant('garbage')).toBeNull()
    expect(runtime.verifyBridgeGrant(`${data}.`)).toBeNull()
  })
})

describe('ComfyUI 桥接通道的会话绑定', () => {
  it('凭证不能替另一条会话登记状态', async () => {
    const grant = await grantFor(pane)
    const foreign = await postBridge('state', { clientId: pane.clientId, sessionId: second.sessionId, bridgeProtocol: BRIDGE_PROTOCOL }, grant)
    expect(foreign.status).toBe(403)
    const foreignBody = await jsonAs<BridgeErrorBody>(foreign)
    expect(foreignBody.code).toBe('unauthorized')
    const bogus = await postBridge('state', { clientId: pane.clientId, sessionId: pane.sessionId, bridgeProtocol: BRIDGE_PROTOCOL }, 'not-a-grant')
    expect(bogus.status).toBe(403)
    const own = await postBridge('state', { clientId: pane.clientId, sessionId: pane.sessionId, bridgeProtocol: BRIDGE_PROTOCOL, ready: true }, grant)
    expect(own.status).toBe(200)
  })

  it('命令流要求凭证与流自身声明的是同一个面板页', async () => {
    const ticket = await ticketFor(pane)
    const mismatched = await fetch(commandsUrl({ ticket, clientId: second.clientId, sessionId: second.sessionId }))
    expect(mismatched.status).toBe(403)
  })

  it('命令流不再接受 query 里的可复用凭证或主 token', async () => {
    const grant = await grantFor(pane)
    const identity = { clientId: pane.clientId, sessionId: pane.sessionId }
    expect((await fetch(commandsUrl({ token: grant, ...identity }))).status).toBe(403)
    expect((await fetch(commandsUrl({ token: runtime.token, ...identity }))).status).toBe(403)
    expect(runtime.token).not.toBe('')
  })

  it('一次性 ticket 只能用一次：复用或换会话都被拒绝', async () => {
    const ticket = await ticketFor(pane)
    const own = commandsUrl({ ticket, clientId: pane.clientId, sessionId: pane.sessionId })
    const first = await fetch(own, { signal: AbortSignal.timeout(5000) })
    expect(first.status).toBe(200)
    await first.body?.cancel()
    const replay = await fetch(own)
    expect(replay.status).toBe(403)
    // A fresh ticket minted for one pane does not open another pane's stream.
    const foreign = await ticketFor(pane)
    const other = commandsUrl({ ticket: foreign, clientId: second.clientId, sessionId: second.sessionId })
    expect((await fetch(other)).status).toBe(403)
  })

  it('过期 ticket 被拒绝', async () => {
    const expired = runtime.mintEventTicket(pane.sessionId, pane.clientId, -1)
    const query = commandsUrl({ ticket: expired.ticket, clientId: pane.clientId, sessionId: pane.sessionId })
    expect((await fetch(query)).status).toBe(403)
  })
})

describe('ComfyUI 反代的会话与租约授权', () => {
  it('未授权请求返回 401 且不转发给 ComfyUI', async () => {
    upstreamRequests = []
    const read = await fetch(`${base}/object_info`)
    expect(read.status).toBe(401)
    const readBodyForbidden = await jsonAs<BridgeErrorBody>(read)
    expect(readBodyForbidden.code).toBe('unauthorized')
    const write = await fetch(`${base}/prompt`, { method: 'POST', body: '{}' })
    expect(write.status).toBe(401)
    expect(upstreamRequests).toHaveLength(0)
  })

  it('持会话凭证的读请求可以穿过反代，凭证不外泄给 ComfyUI', async () => {
    const grant = await grantFor(pane)
    upstreamRequests = []
    const res = await fetch(`${base}/object_info`, { headers: { 'X-Dsh-Comfy-Token': grant } })
    expect(res.status).toBe(200)
    expect(upstreamRequests).toEqual([{ method: 'GET', url: '/object_info' }])
  })

  it('主 token 不再接受 query，一次性 ticket 只放行一次', async () => {
    upstreamRequests = []
    const master = await fetch(`${base}/object_info?token=${encodeURIComponent(runtime.token)}`)
    expect(master.status).toBe(401)
    const masterBody = await jsonAs<BridgeErrorBody>(master)
    expect(masterBody.code).toBe('unauthorized')
    expect(upstreamRequests).toHaveLength(0)

    const ticket = runtime.mintEventTicket(pane.sessionId, pane.clientId).ticket
    const first = await fetch(`${base}/object_info?ticket=${encodeURIComponent(ticket)}`)
    expect(first.status).toBe(200)
    expect(upstreamRequests).toEqual([{ method: 'GET', url: '/object_info' }])
    const replay = await fetch(`${base}/object_info?ticket=${encodeURIComponent(ticket)}`)
    expect(replay.status).toBe(401)
    expect(upstreamRequests).toHaveLength(1)
  })

  it('主 token 不能代替会话身份做反代写操作', async () => {
    upstreamRequests = []
    const res = await fetch(`${base}/prompt`, { method: 'POST', body: '{}', headers: { 'X-Dsh-Comfy-Token': runtime.token } })
    expect(res.status).toBe(403)
    const writeBody = await jsonAs<BridgeErrorBody>(res)
    expect(writeBody.code).toBe('session_required')
    expect(upstreamRequests).toHaveLength(0)
  })

  it('没有活面板页的会话不能借反代写画布', async () => {
    const grant = await grantFor(second)
    upstreamRequests = []
    const res = await fetch(`${base}/prompt`, { method: 'POST', body: '{}', headers: { 'X-Dsh-Comfy-Token': grant } })
    expect(res.status).toBe(403)
    const body = await jsonAs<BridgeErrorBody>(res)
    expect(body.code).toBe('lease_conflict')
    expect(body.lease?.holder).toBeNull()
    expect(upstreamRequests).toHaveLength(0)
  })

  it('活面板页的会话经反代写入时取得写租约，随后被其它会话拒绝', async () => {
    const grant = await grantFor(pane)
    const ticket = await ticketFor(pane)
    const stream = new AbortController()
    const commands = await fetch(commandsUrl({ ticket, clientId: pane.clientId, sessionId: pane.sessionId }),
      { signal: stream.signal })
    expect(commands.status).toBe(200)
    try {
      upstreamRequests = []
      const mine = await fetch(`${base}/prompt`, { method: 'POST', body: '{}', headers: { 'X-Dsh-Comfy-Token': grant } })
      expect(mine.status).toBe(200)
      expect(upstreamRequests).toEqual([{ method: 'POST', url: '/prompt' }])
      expect(runtime.leaseState().holder).toBe(pane.sessionId)

      const foreignGrant = await grantFor(second)
      const conflict = await fetch(`${base}/queue`, { method: 'POST', body: '{}', headers: { 'X-Dsh-Comfy-Token': foreignGrant } })
      expect(conflict.status).toBe(403)
      const conflictBody = await jsonAs<BridgeErrorBody>(conflict)
      expect(conflictBody.code).toBe('lease_conflict')
    } finally {
      stream.abort()
      runtime.releaseLease(pane.sessionId, true)
    }
  })

  it('未授权的 WebSocket 升级同样返回 401', async () => {
    const status = await new Promise<number>((ready, fail) => {
      const request = http.request({ host: '127.0.0.1', port: Number(new URL(base).port),
        path: '/ws', headers: { Connection: 'Upgrade', Upgrade: 'websocket' } })
      request.on('response', (response) => { response.resume(); ready(response.statusCode ?? 0) })
      request.on('upgrade', (response, socket) => { socket.destroy(); ready(response.statusCode ?? 0) })
      request.on('error', fail)
      request.end()
    })
    expect(status).toBe(401)
  })
})
