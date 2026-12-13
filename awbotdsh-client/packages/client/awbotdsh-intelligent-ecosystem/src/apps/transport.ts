/**
 * 房间传输适配（设计 §6.2 传输：首期宿主 webServer 上的 WebSocket，二期 WebRTC DataChannel）。
 *
 * 宿主接线（把房间服务挂到 webServer 的 `/room/*` 票据入口）后续完成；本模块只提供
 * 传输无关的接口、测试用的 {@link MemoryTransport} 与一个不依赖具体实现的结构型
 * WebSocket 适配器（不用 DOM 类型，也不引入 ws 依赖）。
 * 线上载荷是协议帧的 UTF-8 JSON 文本；校验发生在 {@link module:apps/protocol} 一侧。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/apps/transport
 */
import { Buffer } from 'node:buffer'
import { encodeFrame, type Frame } from './protocol.ts'

/** 关闭监听的回调：调用即解绑，可重复调用。 */
export type Unsubscribe = () => void

/**
 * 传输适配接口。`send` 只接受已编码的线上文本，`onFrame` 交付收到的文本；
 * `close` 必须幂等，并且此后 `send` 不再产生副作用。
 */
export interface Transport {
  send(frame: string): void
  onFrame(cb: (payload: string) => void): Unsubscribe
  close(): void
}

/** 编码并发送一帧；超限（>64KB）时抛 RangeError，不发出非法帧。 */
export function sendFrame(transport: Transport, frame: Frame): void {
  transport.send(encodeFrame(frame))
}

export interface MemoryTransportOptions {
  /** 关闭后 `send` 是否抛错；默认 false（静默丢弃，模拟对端已断开）。 */
  throwOnClosedSend?: boolean | undefined
}

/**
 * 内存传输：记录发出的帧，`receive` 模拟入站；`onSend` 用于把两个实例接成一条“线”。
 * 只用于测试，不进生产接线。
 */
export class MemoryTransport implements Transport {
  private readonly outbox: string[] = []
  private readonly listeners = new Set<(payload: string) => void>()
  private readonly sendListeners = new Set<(payload: string) => void>()
  private readonly throwOnClosedSend: boolean
  private isClosed = false

  constructor(options: MemoryTransportOptions = {}) {
    this.throwOnClosedSend = options.throwOnClosedSend === true
  }

  send(frame: string): void {
    if (typeof frame !== 'string') throw new TypeError('MemoryTransport.send 只接受已编码文本')
    if (this.isClosed) {
      if (this.throwOnClosedSend) throw new Error('传输已关闭')
      return
    }
    this.outbox.push(frame)
    for (const listener of [...this.sendListeners]) listener(frame)
  }

  onFrame(cb: (payload: string) => void): Unsubscribe {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }

  close(): void {
    if (this.isClosed) return
    this.isClosed = true
    this.sendListeners.clear()
    this.listeners.clear()
  }

  /** 模拟入站一帧：交给当前全部监听者；已关闭则丢弃。 */
  receive(payload: string): void {
    if (this.isClosed) return
    for (const listener of [...this.listeners]) listener(payload)
  }

  /** 观察发出的帧（用于把两个实例接成一条线）。 */
  onSend(cb: (payload: string) => void): Unsubscribe {
    this.sendListeners.add(cb)
    return () => {
      this.sendListeners.delete(cb)
    }
  }

  /** 已发出的帧（按顺序）。 */
  get frames(): readonly string[] {
    return this.outbox
  }

  get closed(): boolean {
    return this.isClosed
  }
}

/** 一对互相接线的内存传输。 */
export interface MemoryPair {
  host: MemoryTransport
  guest: MemoryTransport
  close(): void
}

/** 建立双向内存线：一侧 `send` 即另一侧 `onFrame`。 */
export function createMemoryPair(): MemoryPair {
  const host = new MemoryTransport()
  const guest = new MemoryTransport()
  const offHost = host.onSend((payload) => {
    guest.receive(payload)
  })
  const offGuest = guest.onSend((payload) => {
    host.receive(payload)
  })
  return {
    host,
    guest,
    close: () => {
      offHost()
      offGuest()
      host.close()
      guest.close()
    },
  }
}

/**
 * WebSocket 的结构型最小面：只声明用到的方法，不绑定 DOM 或 ws 的具体类型。
 * 宿主侧把真实连接（浏览器 `WebSocket` 或服务端实现的连接对象）传进来即可。
 */
export interface WebSocketLike {
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void
}

/** 把 WebSocket 的 `message.data` 还原为文本：二进制帧按 UTF-8 解码。 */
export function payloadText(data: unknown): string | null {
  if (typeof data === 'string') return data
  if (data instanceof Uint8Array) return Buffer.from(data).toString('utf8')
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data.map(part => Buffer.from(part as Uint8Array))).toString('utf8')
  return null
}

/**
 * 结构型 WebSocket 适配器：依赖由调用方注入，本包不 import 任何 socket 实现。
 * 非文本载荷（无法解码的数据）直接丢弃，避免把不可解析内容交给协议层。
 */
export function createWebSocketTransport(socket: WebSocketLike): Transport {
  const listeners = new Set<(payload: string) => void>()
  let closed = false
  const forward = (event: { data: unknown }): void => {
    const text = payloadText(event.data)
    if (text === null) return
    for (const listener of [...listeners]) listener(text)
  }
  socket.addEventListener('message', forward)
  return {
    send: (frame: string): void => {
      if (closed) throw new Error('传输已关闭')
      socket.send(frame)
    },
    onFrame: (cb: (payload: string) => void): Unsubscribe => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    close: (): void => {
      if (closed) return
      closed = true
      listeners.clear()
      socket.removeEventListener('message', forward)
      socket.close()
    },
  }
}
