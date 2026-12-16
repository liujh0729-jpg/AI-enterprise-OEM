import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { record, strOf, type JsonObject } from '../src/browser/narrow.ts'

const require = createRequire(import.meta.url)
const wsClient = require('../src/browser/vendor/ws-client.cjs') as {
  listPages(port: number, signal?: AbortSignal): Promise<Array<{ id: string }>>
  cdpCall(url: string, method: string, params: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<unknown>
  browserSession(port: number, timeoutMs?: number, targetId?: string, signal?: AbortSignal): Promise<VendorSession>
  MAX_WS_FRAME_BYTES: number
  MAX_HTTP_RESPONSE_BYTES: number
}

/** vendor ws-client 交回的浏览器会话：只声明本用例用到的成员。 */
interface VendorSession {
  page: JsonObject | null
  sessionId: string
  call(method: string, params?: Record<string, unknown>): Promise<unknown>
  browserCall(method: string, params?: Record<string, unknown>): Promise<unknown>
  close(): void
}

const servers: Server[] = []
const sockets = new Set<Duplex>()

afterEach(async () => {
  for (const socket of sockets) socket.destroy()
  sockets.clear()
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() =>{  resolve() }))))
})

async function listen(server: Server): Promise<number> {
  servers.push(server)
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

function frame(text: string): Buffer {
  const payload = Buffer.from(text)
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
  if (payload.length < 65536) {
    const header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(payload.length, 2)
    return Buffer.concat([header, payload])
  }
  const header = Buffer.alloc(10)
  header[0] = 0x81
  header[1] = 127
  header.writeBigUInt64BE(BigInt(payload.length), 2)
  return Buffer.concat([header, payload])
}

async function websocket(
  onMessage?: (message: JsonObject, send: (value: unknown) => void) => void,
): Promise<{ port: number; upgraded: Promise<void> }> {
  let notify!: () => void
  const upgraded = new Promise<void>((resolve) => { notify = resolve })
  let port = 0
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser` }))
  })
  server.on('upgrade', (_request, socket) => {
    const key = _request.headers['sec-websocket-key'] || ''
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    let pending = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk])
      if (pending.length < 2) return
      let length = pending.readUInt8(1) & 0x7f
      let offset = 2
      if (length === 126) {
        if (pending.length < 4) return
        length = pending.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (pending.length < 10) return
        length = Number(pending.readBigUInt64BE(2))
        offset = 10
      }
      const masked = (pending.readUInt8(1) & 0x80) !== 0
      if (masked) offset += 4
      if (pending.length < offset + length) return
      const payload = Buffer.from(pending.subarray(offset, offset + length))
      if (masked) {
        const mask = pending.subarray(offset - 4, offset)
        for (let index = 0; index < payload.length; index += 1) {
          payload.writeUInt8(
            payload.readUInt8(index) ^ mask.readUInt8(index % 4),
            index,
          )
        }
      }
      pending = pending.subarray(offset + length)
      const message = record(JSON.parse(payload.toString('utf8')))
      onMessage?.(message, value => socket.write(frame(JSON.stringify(value))))
    })
    notify()
  })
  port = await listen(server)
  return { port, upgraded }
}

describe('browser CDP vendor client', () => {
  it('lists pages with an abort signal attached', async () => {
    const port = await listen(createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify([{ id: 'page-1', type: 'page', url: 'https://example.com' }]))
    }))
    await expect(wsClient.listPages(port, new AbortController().signal)).resolves.toEqual([
      { id: 'page-1', type: 'page', url: 'https://example.com' },
    ])
  })

  it('rejects a pending CDP call when its signal aborts', async () => {
    const { port, upgraded } = await websocket()
    const controller = new AbortController()
    const pending = wsClient.cdpCall(`ws://127.0.0.1:${port}/devtools/browser`, 'Runtime.evaluate', {}, 5000, controller.signal)
    await upgraded
    const started = Date.now()
    controller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow(/cancelled|CDP 连接已断开/)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('rejects a pending browser session when its signal aborts', async () => {
    const { port, upgraded } = await websocket()
    const controller = new AbortController()
    const pending = wsClient.browserSession(port, 5000, '', controller.signal)
    await upgraded
    const started = Date.now()
    controller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow(/cancelled|CDP 连接已断开/)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('supports browser-only sessions with zero pages', async () => {
    const methods: string[] = []
    const { port } = await websocket((message, send) => {
      methods.push(strOf(message.method))
      send({ id: message.id, result: message.method === 'Target.getTargets' ? { targetInfos: [] } : { targetId: 'new-tab' } })
    })
    const session = await wsClient.browserSession(port, 5000, '')
    expect(session.page).toBeNull()
    expect(session.sessionId).toBe('')
    await expect(session.browserCall('Target.createTarget', { url: 'https://example.com/' })).resolves.toEqual({ targetId: 'new-tab' })
    expect(methods).not.toContain('Target.attachToTarget')
    session.close()
  })

  it('aborts a pending call made after a browser session was established', async () => {
    const { port } = await websocket((message, send) => {
      if (strOf(message.method) === 'Target.getTargets') send({ id: message.id, result: { targetInfos: [{ targetId: 'tab', type: 'page' }] } })
      else if (strOf(message.method) === 'Target.attachToTarget') send({ id: message.id, result: { sessionId: 'session-1' } })
    })
    const controller = new AbortController()
    const session = await wsClient.browserSession(port, 5000, 'tab', controller.signal)
    const pending = session.call('Runtime.evaluate', { expression: 'new Promise(() => {})' })
    controller.abort(new Error('stop evaluate'))
    await expect(pending).rejects.toThrow('stop evaluate')
  })

  it('closes an oversized WebSocket frame before buffering its payload', async () => {
    let port = 0
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser` }))
    })
    server.on('upgrade', (_request, socket) => {
      const key = _request.headers['sec-websocket-key'] || ''
      const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
      const header = Buffer.alloc(10)
      header[0] = 0x81
      header[1] = 127
      header.writeBigUInt64BE(BigInt(wsClient.MAX_WS_FRAME_BYTES + 1), 2)
      socket.write(header)
    })
    port = await listen(server)
    const pending = wsClient.cdpCall(`ws://127.0.0.1:${port}/devtools/browser`, 'Runtime.evaluate', {}, 5000)
    await expect(pending).rejects.toThrow(/CDP 连接已断开|超时/)
  })

  it('rejects an HTTP JSON response while it exceeds the byte limit', async () => {
    const port = await listen(createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(Buffer.alloc(wsClient.MAX_HTTP_RESPONSE_BYTES + 1, 0x20))
    }))
    await expect(wsClient.listPages(port)).rejects.toThrow(/4 MiB/)
  })
})
