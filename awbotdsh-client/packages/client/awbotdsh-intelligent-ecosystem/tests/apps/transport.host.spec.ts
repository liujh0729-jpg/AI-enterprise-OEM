import { describe, expect, it } from 'vitest'
import { parseFrame, type Frame } from '../../src/apps/protocol.ts'
import {
  MemoryTransport,
  createMemoryPair,
  createWebSocketTransport,
  payloadText,
  sendFrame,
  type WebSocketLike,
} from '../../src/apps/transport.ts'

const PING: Frame = { type: 'ping', seq: 1, at: 1_700_000_000_000 }

/** 结构型假 socket：记录发出的文本与关闭调用。 */
function fakeSocket() {
  const sent: string[] = []
  const listeners = new Set<(event: { data: unknown }) => void>()
  let closed = false
  const socket: WebSocketLike = {
    send: (data) => {
      sent.push(data)
    },
    close: () => {
      closed = true
    },
    addEventListener: (_type, listener) => {
      listeners.add(listener)
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener)
    },
  }
  const emit = (data: unknown): void => {
    for (const listener of [...listeners]) listener({ data })
  }
  return { socket, sent, emit, isClosed: () => closed, listenerCount: () => listeners.size }
}

describe('transport: MemoryTransport', () => {
  it('成对内存线双向交付协议帧', () => {
    const pair = createMemoryPair()
    const received: string[] = []
    const off = pair.guest.onFrame(payload => received.push(payload))
    sendFrame(pair.host, PING)
    expect(received).toHaveLength(1)
    const verdict = parseFrame(received[0])
    expect(verdict.ok).toBe(true)
    expect(pair.host.frames).toHaveLength(1)

    sendFrame(pair.guest, { type: 'pong', seq: 2, at: 1 })
    expect(pair.host.frames).toHaveLength(1)
    off()
    sendFrame(pair.host, { type: 'ping', seq: 3, at: 2 })
    expect(received).toHaveLength(1)
    pair.close()
    expect(pair.host.closed).toBe(true)
    expect(pair.guest.closed).toBe(true)
  })

  it('关闭后 send 默认静默丢弃，可配置为抛错；close 幂等', () => {
    const quiet = new MemoryTransport()
    quiet.close()
    quiet.close()
    expect(() => {
      quiet.send('x')
    }).not.toThrow()
    expect(quiet.frames).toEqual([])

    const strict = new MemoryTransport({ throwOnClosedSend: true })
    strict.close()
    expect(() => {
      strict.send('x')
    }).toThrow('传输已关闭')
    expect(() => {
      strict.send(42 as unknown as string)
    }).toThrow(TypeError)
  })

  it('receive 只交付当前监听者，关闭后不再交付', () => {
    const transport = new MemoryTransport()
    const seen: string[] = []
    const off = transport.onFrame(payload => seen.push(payload))
    transport.receive('a')
    off()
    transport.receive('b')
    expect(seen).toEqual(['a'])
    transport.close()
    transport.receive('c')
    expect(seen).toEqual(['a'])
  })
})

describe('transport: WebSocket 适配（结构型，不依赖具体实现）', () => {
  it('文本与二进制帧都转成文本，非法载荷丢弃', () => {
    const harness = fakeSocket()
    const transport = createWebSocketTransport(harness.socket)
    const seen: string[] = []
    transport.onFrame(payload => seen.push(payload))

    harness.emit(JSON.stringify(PING))
    harness.emit(new Uint8Array(Buffer.from(JSON.stringify({ type: 'pong', seq: 2, at: 1 }), 'utf8')))
    harness.emit(Buffer.from(JSON.stringify({ type: 'ping', seq: 3, at: 2 }), 'utf8'))
    harness.emit({ not: 'a frame payload' })

    expect(seen).toHaveLength(3)
    expect(seen.map(payload => (parseFrame(payload).ok ? 'ok' : 'bad'))).toEqual(['ok', 'ok', 'ok'])
  })

  it('send 透传文本，close 解绑监听并关闭 socket', () => {
    const harness = fakeSocket()
    const transport = createWebSocketTransport(harness.socket)
    sendFrame(transport, PING)
    expect(harness.sent).toEqual([JSON.stringify(PING)])
    expect(harness.listenerCount()).toBe(1)
    transport.close()
    expect(harness.isClosed()).toBe(true)
    expect(harness.listenerCount()).toBe(0)
    expect(() => {
      transport.send('x')
    }).toThrow('传输已关闭')
    transport.close()
  })

  it('payloadText 对无法解码的载荷返回 null', () => {
    expect(payloadText('abc')).toBe('abc')
    expect(payloadText(new Uint8Array([97]))).toBe('a')
    expect(payloadText(new TextEncoder().encode('b').buffer)).toBe('b')
    expect(payloadText([new Uint8Array([97]), new Uint8Array([98])])).toBe('ab')
    expect(payloadText(42)).toBeNull()
    expect(payloadText(null)).toBeNull()
  })
})
