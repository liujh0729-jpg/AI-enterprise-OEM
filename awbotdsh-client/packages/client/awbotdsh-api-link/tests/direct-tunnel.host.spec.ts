/**
 * 直连隧道（电脑端）：票据一次性与过期、认证失败、一元请求的状态码与剥头、
 * 流帧与 mux 套接字的映射、两台手机互不串，以及隧道帧与普通消息在同一条 DataChannel 上分流。
 */
import { createCipheriv, createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { Peer, type PeerScope } from '@deepseek-ai/dsh-client-connection'
import { type RtcDataChannel, type RtcIceCandidateInit, type RtcPeerConnection, type RtcPeerConnectionFactory, type RtcSessionDescriptionInit, type RtcStats } from '@dsh-remote/webrtc'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DirectLink } from '../src/mobile/direct-link.ts'
import {
  DirectTunnel,
  TUNNEL_MAX_BODY_BYTES,
  TUNNEL_TICKET_TTL_MS,
  isTunnelFrameText,
  parseTunnelFrame,
  type DirectTunnelOptions,
  type TunnelCredentialRegistry,
  type TunnelSocket,
} from '../src/mobile/direct-tunnel.ts'

/** 让排队的微任务与 setImmediate 跑完：帧处理都是异步链路。 */
async function flush(): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt += 1) await new Promise((resolve) => { setImmediate(resolve) })
}

function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

function unb64(text: unknown): string {
  return Buffer.from(String(text), 'base64').toString('utf8')
}

/** 手机发一帧隧道帧。 */
function frame(value: Record<string, unknown>): string {
  return JSON.stringify({ awbotTunnel: 1, ...value })
}

/** 轮询等待条件成立，避免依赖固定的 1s 信令泵节奏。 */
async function until(check: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
    await new Promise((resolve) => { setTimeout(resolve, 25) })
  }
}

/** 假 mux 套接字：测试自己决定什么时候"打开"、什么时候收到 Host 下行帧。 */
class FakeSocket implements TunnelSocket {
  onmessage: ((event: { readonly data: unknown }) => void) | null = null
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  readonly sent: string[] = []
  closed = false
  /** 模拟 WebSocket 处于 CONNECTING/CLOSED：send 同步抛错。 */
  broken = false

  constructor(readonly url: string) {}

  send(data: string): void {
    if (this.broken) throw new Error('InvalidStateError: WebSocket is not open')
    this.sent.push(data)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.onclose?.()
  }

  open(): void {
    this.onopen?.()
  }

  receive(value: unknown): void {
    this.onmessage?.({ data: JSON.stringify(value) })
  }

  /** 已发出的 mux 帧（解析后）。 */
  frames(): Array<Record<string, unknown>> {
    return this.sent.map(text => JSON.parse(text) as Record<string, unknown>)
  }
}

interface Harness {
  tunnel: DirectTunnel
  sent: Array<{ peerId: string; frame: Record<string, unknown> }>
  sockets: FakeSocket[]
  peers: PeerScope[]
  requests: Request[]
}

/** 一套假的本机连接：`/api` 处理器、Peer 铸造、凭据注册表与套接字工厂都可观察。 */
function harness(overrides: Partial<DirectTunnelOptions> = {}): Harness {
  const sent: Harness['sent'] = []
  const sockets: FakeSocket[] = []
  const peers: PeerScope[] = []
  const requests: Request[] = []
  const authentication: TunnelCredentialRegistry = {
    register() {
      return async () => undefined
    },
  }
  const tunnel = new DirectTunnel({
    fetch: async (request) => {
      requests.push(request)
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'session=x' },
      })
    },
    createPeer: () => {
      const peer = new Peer(new Context(), { principal: { kind: 'owner' }, interactions: 'answer' })
      peers.push(peer)
      return peer
    },
    authentication,
    origin: () => 'http://127.0.0.1:3080',
    send: async (peerId, text) => { sent.push({ peerId, frame: JSON.parse(text) as Record<string, unknown> }) },
    openSocket: (url) => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket
    },
    ...overrides,
  })
  tunnels.push(tunnel)
  return { tunnel, sent, sockets, peers, requests }
}

let tunnels: DirectTunnel[] = []

afterEach(() => {
  for (const tunnel of tunnels) tunnel.dispose()
  tunnels = []
  vi.restoreAllMocks()
})

/** 认证一台手机（不经套接字）。 */
async function authenticate(host: Harness, peerId: string): Promise<void> {
  host.tunnel.accept(peerId, frame({ t: 'auth', ticket: host.tunnel.mint(peerId).ticket }))
  await flush()
}

/** 认证并开一条流，返回已打开的 mux 套接字。 */
async function openStream(host: Harness, peerId: string, id: string, path = 'session/stream', payload?: unknown): Promise<FakeSocket> {
  host.tunnel.accept(peerId, frame({ t: 'open', id, path, ...(payload === undefined ? {} : { payload }) }))
  await flush()
  const socket = host.sockets.at(-1)!
  socket.open()
  await flush()
  return socket
}

describe('隧道帧分流', () => {
  it('只认带 awbotTunnel 标记的 JSON，普通文本与普通 JSON 都留在消息通道', () => {
    expect(isTunnelFrameText(frame({ t: 'ping' }))).toBe(true)
    expect(isTunnelFrameText('你好')).toBe(false)
    expect(isTunnelFrameText('{"text":"hi"}')).toBe(false)
    expect(isTunnelFrameText('{"awbotTunnel":2,"t":"ping"}')).toBe(false)
    expect(isTunnelFrameText('{ awbotTunnel')).toBe(false)
    expect(parseTunnelFrame(frame({
      t: 'req', id: 'r1', method: 'post', path: '/api/x', headers: { 'Content-Type': 'application/json' }, body: 'e30=',
    }))).toEqual({
      t: 'req', id: 'r1', method: 'POST', path: '/api/x', headers: { 'content-type': 'application/json' }, body: 'e30=',
    })
    expect(parseTunnelFrame(frame({ t: 'req', id: '', path: '/api/x' }))).toBeUndefined()
    expect(parseTunnelFrame(frame({ t: 'open', id: 's1', path: 'session/stream' }))).toMatchObject({ t: 'open', id: 's1' })
    expect(parseTunnelFrame(frame({ t: 'end', id: '' }))).toBeUndefined()
    expect(parseTunnelFrame(frame({ t: 'nope' }))).toBeUndefined()
  })
})

describe('隧道 mux 套接字', () => {
  it('默认套接字连本机 /api/remote.mux，租约放在查询参数里，不带 Origin', async () => {
    const seen: Array<{ url: string; host: string; origin: string }> = []
    const sockets: Array<{ destroy: () => void }> = []
    const server = createServer((_request, response) => { response.writeHead(400).end() })
    server.on('upgrade', (request, socket) => {
      sockets.push(socket)
      seen.push({
        url: request.url ?? '',
        host: (request.headers.host ?? ''),
        origin: (request.headers.origin ?? ''),
      })
      const accept = createHash('sha1')
        .update(`${String(request.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64')
      socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`, '', ''].join('\r\n'))
    })
    await new Promise<void>((resolve) => { server.listen({ host: '127.0.0.1', port: 0 }, () => { resolve() }) })
    const port = (server.address() as AddressInfo).port
    const sent: Harness['sent'] = []
    const tunnel = new DirectTunnel({
      fetch: async () => new Response('{}', { status: 200 }),
      createPeer: () => new Peer(new Context(), { principal: { kind: 'owner' } }),
      authentication: { register: () => async () => undefined },
      origin: () => `http://127.0.0.1:${String(port)}`,
      send: async (peerId, text) => { sent.push({ peerId, frame: JSON.parse(text) as Record<string, unknown> }) },
    })
    tunnels.push(tunnel)
    try {
      tunnel.accept('peer-a', frame({ t: 'auth', ticket: tunnel.mint('peer-a').ticket }))
      tunnel.accept('peer-a', frame({ t: 'open', id: 's1', path: 'session/stream' }))
      await until(() => sent.some(entry => entry.frame.t === 'opened'), '套接字打开并回 opened')
      expect(seen).toHaveLength(1)
      expect(seen[0]!.url.startsWith('/api/remote.mux?awbotTunnelLease=')).toBe(true)
      expect(seen[0]!.host).toBe(`127.0.0.1:${String(port)}`)
      // 本机信任栅栏要求：不带跨站 Origin，Host 走回环。
      expect(seen[0]!.origin).toBe('')
    } finally {
      tunnel.dispose()
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    }
  }, 20_000)
})

describe('隧道票据', () => {
  it('票据是 32B、30 秒有效，用一次就作废', async () => {
    const host = harness()
    const issued = host.tunnel.mint('peer-a')
    expect(Buffer.from(issued.ticket, 'base64url')).toHaveLength(32)
    expect(Date.parse(issued.expiresAt) - Date.now()).toBeLessThanOrEqual(TUNNEL_TICKET_TTL_MS)

    host.tunnel.accept('peer-a', frame({ t: 'auth', ticket: issued.ticket }))
    await flush()
    expect(host.peers).toHaveLength(1)
    expect(host.sent).toEqual([])

    // 同一张票再用：拒绝，且不新建 Peer。
    host.tunnel.accept('peer-a', frame({ t: 'auth', ticket: issued.ticket }))
    await flush()
    expect(host.peers).toHaveLength(1)
    expect(host.sent.at(-1)?.frame).toMatchObject({ awbotTunnel: 1, t: 'err', code: 'unauthorized' })
  })

  it('票据过期后不再可用', async () => {
    const host = harness()
    const issued = host.tunnel.mint('peer-a')
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + TUNNEL_TICKET_TTL_MS + 1)
    host.tunnel.accept('peer-a', frame({ t: 'auth', ticket: issued.ticket }))
    await flush()
    expect(host.peers).toEqual([])
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', code: 'unauthorized' })
  })

  it('未知票据、别的手机的票据都按未授权处理；重新认证替换旧通道', async () => {
    const host = harness()
    host.tunnel.accept('peer-a', frame({ t: 'auth', ticket: 'not-a-ticket' }))
    await flush()
    expect(host.peers).toEqual([])
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', code: 'unauthorized' })

    // 票据绑定 peerId：同一张票换一台手机认证也拒绝。
    const issued = host.tunnel.mint('peer-a')
    host.tunnel.accept('peer-b', frame({ t: 'auth', ticket: issued.ticket }))
    await flush()
    expect(host.peers).toEqual([])

    await authenticate(host, 'peer-a')
    await authenticate(host, 'peer-a')
    expect(host.peers).toHaveLength(2)
    expect(host.peers[0]!.signal.aborted).toBe(true)
    expect(host.peers[1]!.signal.aborted).toBe(false)
  })
})

describe('隧道一元请求', () => {
  it('200：剥掉 cookie/authorization/forwarded 后交给本机 /api，响应 cookie 不回传', async () => {
    const host = harness()
    await authenticate(host, 'peer-a')
    host.tunnel.accept('peer-a', frame({
      t: 'req',
      id: 'r1',
      method: 'POST',
      path: '/api/session/list?limit=1',
      headers: {
        cookie: 'sid=1',
        authorization: 'Bearer phone',
        'proxy-authorization': 'Basic x',
        forwarded: 'for=10.0.0.2',
        'x-forwarded-for': '10.0.0.2',
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/json',
      },
      body: b64('{"args":{}}'),
    }))
    await flush()

    const request = host.requests[0]!
    expect(request.method).toBe('POST')
    expect(request.url).toBe('http://127.0.0.1:3080/api/session/list?limit=1')
    expect(request.headers.get('cookie')).toBeNull()
    expect(request.headers.get('authorization')).toBeNull()
    expect(request.headers.get('proxy-authorization')).toBeNull()
    expect(request.headers.get('forwarded')).toBeNull()
    expect(request.headers.get('x-forwarded-for')).toBeNull()
    expect(request.headers.get('sec-fetch-site')).toBeNull()
    expect(request.headers.get('content-type')).toBe('application/json')
    expect(await request.text()).toBe('{"args":{}}')

    const reply = host.sent.at(-1)!
    expect(reply.peerId).toBe('peer-a')
    expect(reply.frame).toMatchObject({
      awbotTunnel: 1, t: 'res', id: 'r1', status: 200, headers: { 'content-type': 'application/json' },
    })
    expect(unb64(reply.frame.body)).toBe('{"ok":true}')
  })

  it('未认证 401、越界路径 403、方法不支持 405、请求体过大 413', async () => {
    const host = harness()
    // 未认证：连通道都没有。
    host.tunnel.accept('peer-a', frame({ t: 'req', id: 'r0', method: 'GET', path: '/api/whoami' }))
    await flush()
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: 'r0', status: 401, code: 'unauthorized' })

    await authenticate(host, 'peer-a')
    const refusedPaths = ['/connect', '/api/connect', '/index.html', 'http://evil.example/api/x', '//evil.example/api/x', '/api/x?token=abc']
    for (const [index, path] of refusedPaths.entries()) {
      host.tunnel.accept('peer-a', frame({ t: 'req', id: `p${String(index)}`, method: 'GET', path }))
      await flush()
      expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: `p${String(index)}`, status: 403, code: 'path_refused' })
    }
    expect(host.requests).toEqual([])

    host.tunnel.accept('peer-a', frame({ t: 'req', id: 'm1', method: 'DELETE', path: '/api/x' }))
    await flush()
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: 'm1', status: 405, code: 'method_not_allowed' })

    host.tunnel.accept('peer-a', frame({
      t: 'req', id: 'b1', method: 'POST', path: '/api/x', body: Buffer.alloc(TUNNEL_MAX_BODY_BYTES + 1).toString('base64'),
    }))
    await flush()
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: 'b1', status: 413, code: 'body_too_large' })
  })

  it('同一台手机的并发一元请求超过上限时回 busy', async () => {
    let release = (): void => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const host = harness({ fetch: async () => { await gate; return new Response('{}', { status: 200 }) } })
    await authenticate(host, 'peer-a')
    for (let index = 0; index < 5; index += 1) {
      host.tunnel.accept('peer-a', frame({ t: 'req', id: `c${String(index)}`, method: 'GET', path: '/api/x' }))
    }
    await flush()
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: 'c4', status: 429, code: 'busy' })
    release()
    await flush()
    expect(host.sent.filter(entry => entry.frame.t === 'res')).toHaveLength(4)
  })

  it('加密帧回退走同一口径，未装配隧道时拒绝', async () => {    const host = harness()
    await expect(host.tunnel.request('peer-a', { method: 'GET', path: '/api/whoami', headers: { cookie: 'sid=1' } })).resolves.toEqual({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: b64('{"ok":true}'),
    })
    expect(host.requests[0]!.headers.get('cookie')).toBeNull()
    await expect(host.tunnel.request('peer-a', { method: 'GET', path: '/index.html' })).resolves.toMatchObject({ status: 403, code: 'path_refused' })

    const bare = harness({ fetch: async () => { throw new Error('上游不可用') } })
    await authenticate(bare, 'peer-a')
    bare.tunnel.accept('peer-a', frame({ t: 'req', id: 'e1', method: 'GET', path: '/api/x' }))
    await flush()
    expect(bare.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: 'e1', status: 502, code: 'upstream_failed' })
  })
})

describe('隧道流', () => {
  it('open 开本机 mux 流，op/item/end 与 mux 帧一一对应', async () => {
    const host = harness()
    await authenticate(host, 'peer-a')
    host.tunnel.accept('peer-a', frame({ t: 'open', id: 's1', path: 'session/stream', payload: { args: { q: 'hi' } } }))
    await flush()
    // 套接字还没打开：先不认领流，也不回 opened。
    expect(host.sent).toEqual([])
    const socket = host.sockets[0]!
    socket.open()
    await flush()

    expect(socket.url.startsWith('ws://127.0.0.1:3080/api/remote.mux?')).toBe(true)
    expect(socket.url).toContain('awbotTunnelLease=')
    expect(host.sent.at(-1)?.frame).toEqual({ awbotTunnel: 1, t: 'opened', id: 's1' })
    expect(socket.frames()[0]).toEqual({ type: 'open', streamId: 's1', endpoint: 'session/stream', payload: { args: { q: 'hi' } } })

    host.tunnel.accept('peer-a', frame({ t: 'op', id: 's1', data: b64('{"answer":"yes"}') }))
    expect(socket.frames()[1]).toEqual({ type: 'item', streamId: 's1', value: { answer: 'yes' } })

    socket.receive({ type: 'item', streamId: 's1', value: { chunk: 1 } })
    expect(host.sent.at(-1)?.frame).toEqual({ awbotTunnel: 1, t: 'item', id: 's1', data: b64('{"chunk":1}') })

    host.tunnel.accept('peer-a', frame({ t: 'end', id: 's1' }))
    expect(socket.frames().at(-1)).toEqual({ type: 'end', streamId: 's1' })
    // 流已结束：再发一条就是未知流。
    host.tunnel.accept('peer-a', frame({ t: 'op', id: 's1', data: b64('1') }))
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: 's1', code: 'no_stream' })
  })

  it('cancel、Host 侧 error 与非法端点都收口成隧道 err', async () => {
    const host = harness()
    await authenticate(host, 'peer-a')
    host.tunnel.accept('peer-a', frame({ t: 'open', id: 's2', path: 'http://evil.example/ws' }))
    await flush()
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: 's2', code: 'path_refused' })
    expect(host.sockets).toEqual([])

    const socket = await openStream(host, 'peer-a', 's1')
    expect(socket.frames()[0]).toEqual({ type: 'open', streamId: 's1', endpoint: 'session/stream', payload: { args: {} } })

    const cancelled = await openStream(host, 'peer-a', 's3')
    host.tunnel.accept('peer-a', frame({ t: 'cancel', id: 's3' }))
    expect(cancelled.frames().at(-1)).toEqual({ type: 'cancel', streamId: 's3' })

    socket.receive({ type: 'error', streamId: 's1', error: { code: 'gateway/context-not-found', message: 'no such session', details: {} } })
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: 's1', code: 'gateway/context-not-found', message: 'no such session' })

    host.tunnel.accept('peer-a', frame({ t: 'op', id: 's3', data: b64('not-json') }))
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: 's3', code: 'no_stream' })
  })

  it('mux 套接字断开后，这条通道上的流全部以 err 结束', async () => {
    const host = harness()
    await authenticate(host, 'peer-a')
    const socket = await openStream(host, 'peer-a', 's1')
    socket.close()
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: 's1', code: 'mux_closed' })
  })

  it('mux 套接字不可写时 send 的同步异常收口成 err，不外泄成未处理拒绝', async () => {
    const host = harness()
    await authenticate(host, 'peer-a')
    const socket = await openStream(host, 'peer-a', 's1')
    socket.broken = true

    host.tunnel.accept('peer-a', frame({ t: 'op', id: 's1', data: b64('1') }))
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: 's1', code: 'mux_unavailable' })

    // 流已按错误收掉：再开一条新流也会因为套接字不可写而回 err，而不是回 opened。
    host.tunnel.accept('peer-a', frame({ t: 'open', id: 's2', path: 'session/stream' }))
    await flush()
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: 's2', code: 'mux_unavailable' })

    // end/cancel 不再抛给调用方。
    expect(() => { host.tunnel.accept('peer-a', frame({ t: 'end', id: 's1' })) }).not.toThrow()
  })
})

describe('多手机隧道隔离', () => {
  it('每台手机自己的票据、通道与套接字，互不串台', async () => {
    const host = harness()
    const staffTicket = host.tunnel.mint('peer-a')
    await authenticate(host, 'peer-a')
    await authenticate(host, 'peer-b')
    expect(host.peers).toHaveLength(2)

    // a 的票据拿到 b 上认证：拒绝，b 的通道不受影响。
    host.tunnel.accept('peer-b', frame({ t: 'auth', ticket: staffTicket.ticket }))
    await flush()
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', code: 'unauthorized' })

    host.tunnel.accept('peer-a', frame({ t: 'open', id: 'sa', path: 'session/stream' }))
    host.tunnel.accept('peer-b', frame({ t: 'open', id: 'sb', path: 'session/stream' }))
    await flush()
    const [socketA, socketB] = host.sockets
    socketA!.open()
    socketB!.open()
    await flush()
    expect(socketA!.url).not.toBe(socketB!.url)
    expect(socketA!.frames()[0]).toMatchObject({ streamId: 'sa' })
    expect(socketB!.frames()[0]).toMatchObject({ streamId: 'sb' })

    socketA!.receive({ type: 'item', streamId: 'sa', value: 'for-a' })
    expect(host.sent.filter(entry => entry.frame.t === 'item')).toEqual([
      { peerId: 'peer-a', frame: { awbotTunnel: 1, t: 'item', id: 'sa', data: b64('"for-a"') } },
    ])

    // b 发 a 的流编号：b 自己没有这条流。
    host.tunnel.accept('peer-b', frame({ t: 'end', id: 'sa' }))
    expect(host.sent.at(-1)).toEqual({ peerId: 'peer-b', frame: { awbotTunnel: 1, t: 'err', id: 'sa', code: 'no_stream' } })

    // 释放一台不影响另一台。
    host.tunnel.drop('peer-b')
    expect(socketB!.closed).toBe(true)
    expect(socketA!.closed).toBe(false)
    host.tunnel.accept('peer-b', frame({ t: 'req', id: 'r9', method: 'GET', path: '/api/x' }))
    await flush()
    expect(host.sent.at(-1)?.frame).toMatchObject({ t: 'err', id: 'r9', status: 401 })
  })
})

let home = ''
let previousHome: string | undefined

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-tunnel-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
})

afterAll(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      await rm(home, { recursive: true, force: true })
      return
    } catch {
      await new Promise((resolve) => { setTimeout(resolve, 100) })
    }
  }
})

/** 手机侧的最小白盒：配对与封帧用同一套 ECDH + HKDF + AES-GCM 口径。 */
function phone(): {
  publicKey: string
  keyFor: (hostPublicKey: string, hostId: string, peerId: string) => Buffer
  seal: (key: Buffer, text: string) => { n: string; c: string; t: string }
  open: (key: Buffer, frame: { n: string; c: string; t: string }) => string
} {
  const pair = generateKeyPairSync('x25519')
  const der = pair.publicKey.export({ format: 'der', type: 'spki' })
  const publicKey = der.subarray(der.length - 32).toString('base64')
  const keyFor = (hostPublicKey: string, hostId: string, peerId: string): Buffer => {
    const raw = Buffer.from(hostPublicKey, 'base64')
    const peer = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' })
    const shared = diffieHellman({ privateKey: pair.privateKey, publicKey: peer })
    return Buffer.from(hkdfSync('sha256', shared, Buffer.from(`${hostId}|${peerId}`, 'utf8'), Buffer.from('awbotdsh-direct-v1', 'utf8'), 32))
  }
  return {
    publicKey,
    keyFor,
    seal: (key, text) => {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from('awbotdsh-direct-v1', 'utf8'))
      const c = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      return { n: nonce.toString('base64'), c: c.toString('base64'), t: cipher.getAuthTag().toString('base64') }
    },
    open: (key, sealed) => {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.n, 'base64'))
      decipher.setAAD(Buffer.from('awbotdsh-direct-v1', 'utf8'))
      decipher.setAuthTag(Buffer.from(sealed.t, 'base64'))
      return Buffer.concat([decipher.update(Buffer.from(sealed.c, 'base64')), decipher.final()]).toString('utf8')
    },
  }
}

/** 假 DataChannel / PeerConnection：只覆盖直连服务用到的成员。 */
class FakeChannel implements RtcDataChannel {
  label = 'dsh'
  ordered = true
  readyState: RtcDataChannel['readyState'] = 'connecting'
  bufferedAmount = 0
  binaryType = 'arraybuffer'
  onopen: (() => void) | null = null
  onmessage: ((event: { data: ArrayBuffer | string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onbufferedamountlow: (() => void) | null = null
  readonly sent: (ArrayBuffer | string)[] = []

  send(data: ArrayBuffer | string): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = 'closed'
    this.onclose?.()
  }

  open(): void {
    this.readyState = 'open'
    this.onopen?.()
  }

  /** 模拟手机发来一条文本。 */
  deliver(text: string): void {
    this.onmessage?.({ data: text })
  }
}

class FakePeerConnection implements RtcPeerConnection {
  connectionState = 'new'
  iceConnectionState = 'new'
  iceGatheringState = 'new'
  signalingState = 'stable'
  onconnectionstatechange: (() => void) | null = null
  oniceconnectionstatechange: (() => void) | null = null
  onicegatheringstatechange: (() => void) | null = null
  onicecandidate: ((event: { candidate: RtcIceCandidateInit | null }) => void) | null = null
  ondatachannel: ((event: { channel: RtcDataChannel }) => void) | null = null
  readonly channel = new FakeChannel()
  readonly calls: string[] = []

  createDataChannel(): RtcDataChannel {
    return this.channel
  }

  createOffer(): Promise<RtcSessionDescriptionInit> {
    this.calls.push('createOffer')
    return Promise.resolve({ type: 'offer', sdp: 'v=0' })
  }

  createAnswer(): Promise<RtcSessionDescriptionInit> {
    this.calls.push('createAnswer')
    return Promise.resolve({ type: 'answer', sdp: 'v=0' })
  }

  setLocalDescription(description?: RtcSessionDescriptionInit): Promise<void> {
    this.calls.push(`setLocalDescription:${description?.type ?? ''}`)
    return Promise.resolve()
  }

  setRemoteDescription(description: RtcSessionDescriptionInit): Promise<void> {
    this.calls.push(`setRemoteDescription:${description.type}`)
    // 真实实现里对端 offer 落定后，DataChannel 经 ondatachannel 交给应答方。
    if (description.type === 'offer') this.ondatachannel?.({ channel: this.channel })
    return Promise.resolve()
  }

  addIceCandidate(): Promise<void> {
    this.calls.push('addIceCandidate')
    return Promise.resolve()
  }

  getStats(): Promise<RtcStats> {
    return Promise.resolve(new Map())
  }

  close(): void {
    this.calls.push('close')
  }
}

async function call(link: DirectLink, path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch(`http://127.0.0.1:${String(Number(new URL(link.address).port))}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return await response.json() as Record<string, unknown>
}

describe('直连服务的隧道路由与帧分流', () => {
  let link: DirectLink | null = null
  let connections: FakePeerConnection[] = []
  let accepted: Array<{ peerId: string; text: string }> = []
  let minted: string[] = []
  let unary: Array<{ peerId: string; input: unknown }> = []
  let wired = true

  beforeEach(async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        await rm(join(home, 'awbotdsh-link'), { recursive: true, force: true })
        break
      } catch {
        await new Promise((resolve) => { setTimeout(resolve, 100) })
      }
    }
    connections = []
    accepted = []
    minted = []
    unary = []
    wired = true
    const factory: RtcPeerConnectionFactory = {
      create: () => {
        const connection = new FakePeerConnection()
        connections.push(connection)
        return connection
      },
    }
    link = new DirectLink({
      name: () => '测试主机',
      rtc: () => Promise.resolve(factory),
      tunnel: () => wired
        ? {
          mint: (peerId) => {
            minted.push(peerId)
            return { ticket: `ticket-for-${peerId}`, expiresAt: new Date(Date.now() + TUNNEL_TICKET_TTL_MS).toISOString() }
          },
          accept: (peerId, text) => { accepted.push({ peerId, text }) },
          request: async (peerId, input) => {
            unary.push({ peerId, input })
            return { status: 200, headers: { 'content-type': 'application/json' }, body: b64('{"ok":true}') }
          },
          drop: () => undefined,
        }
        : undefined,
    })
    await link.start()
  })

  afterEach(async () => {
    await link?.stop()
    link = null
  })

  /** 配对一台手机并完成信道协商，返回封帧材料与已打开的 DataChannel。 */
  async function pair(): Promise<{ device: ReturnType<typeof phone>; token: string; peerId: string; key: Buffer; channel: FakeChannel }> {
    const host = link!
    const value = await host.code()
    const device = phone()
    const paired = await call(host, '/direct/pair', { code: value.code, publicKey: device.publicKey, name: '测试手机' })
    expect(paired.ok).toBe(true)
    const peerId = String(paired.peerId)
    const token = String(paired.token)
    const key = device.keyFor(String(paired.hostPublicKey), String(paired.hostId), peerId)
    await until(() => host.statusRtc(peerId).rtc, 'RTC 会话建立')
    const connection = connections.at(-1)!
    // 手机投递 offer：假连接在 offer 落定时把 DataChannel 交给应答方。
    await call(host, '/direct/signal', {
      token,
      frame: device.seal(key, JSON.stringify({ kind: 'offer', body: JSON.stringify({ type: 'offer', sdp: 'v=0' }) })),
    })
    await until(() => connection.calls.includes('setLocalDescription:answer'), '主机应答 offer')
    connection.channel.open()
    await until(() => host.rtcReady(peerId), 'DataChannel 打开')
    return { device, token, peerId, key, channel: connection.channel }
  }

  it('隧道帧交给隧道端口，普通消息照旧进收件箱', async () => {
    const host = link!
    const { peerId, channel } = await pair()
    channel.deliver(frame({ t: 'ping' }))
    channel.deliver('普通消息')
    await flush()
    expect(accepted).toEqual([{ peerId, text: frame({ t: 'ping' }) }])
    expect(host.messages(peerId).map(message => message.text)).toEqual(['普通消息'])
  }, 20_000)

  it('票据与一元回退都经加密帧往返，无效令牌与未装配隧道都明确拒绝', async () => {
    const host = link!
    const { device, token, peerId, key } = await pair()

    const ticketReply = await call(host, '/direct/tunnel/ticket', { token, frame: device.seal(key, '{}') })
    expect(ticketReply.ok).toBe(true)
    expect(JSON.parse(device.open(key, ticketReply.frame as never))).toMatchObject({ ticket: `ticket-for-${peerId}` })
    expect(minted).toEqual([peerId])

    const unaryReply = await call(host, '/direct/tunnel/req', {
      token,
      frame: device.seal(key, JSON.stringify({ method: 'GET', path: '/api/whoami' })),
    })
    expect(JSON.parse(device.open(key, unaryReply.frame as never))).toMatchObject({ status: 200, body: b64('{"ok":true}') })
    expect(unary).toEqual([{ peerId, input: { method: 'GET', path: '/api/whoami' } }])

    await expect(call(host, '/direct/tunnel/ticket', { token: 'nope', frame: device.seal(key, '{}') })).resolves.toMatchObject({ ok: false })

    // 本机没装配隧道时：明确回「未接入」，而不是静默失败。
    wired = false
    const missing = await call(host, '/direct/tunnel/ticket', { token, frame: device.seal(key, '{}') })
    expect(missing.ok).toBe(false)
    expect(String(missing.error)).toContain('本机未接入直连隧道')
  }, 20_000)
})
