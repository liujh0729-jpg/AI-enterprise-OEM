import type { ComfyGateway, ComfySocketLike } from './ports.js'
import { httpFetch } from './io.js'

/**
 * The concrete gateway: one ComfyUI origin, one fetch implementation. A JSON reply that is not 2xx
 * keeps the server's own words in the error (truncated), because "ComfyUI 400" with no body is what
 * turns a schema mistake into a guessing game.
 */
export class ComfyHttpGateway implements ComfyGateway {
  private readonly origin: () => string
  private readonly transport: (url: string, init?: RequestInit) => Promise<Response>

  constructor(origin: () => string, transport: (url: string, init?: RequestInit) => Promise<Response> = httpFetch) {
    this.origin = origin
    this.transport = transport
  }

  get url(): string { return this.origin() }

  async request<T = unknown>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(20000)
    const res = await this.transport(this.url + path, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    const text = await res.text()
    const data = text ? JSON.parse(text) : {}
    if (!res.ok) throw new Error(`ComfyUI ${res.status}: ${JSON.stringify(data).slice(0, 1500)}`)
    return data as T
  }

  fetch(path: string, init: RequestInit = {}): Promise<Response> {
    return this.transport(this.url + path, init)
  }

  send(url: string, init: RequestInit = {}): Promise<Response> {
    return this.transport(url, init)
  }

  /** The realtime door. The monitor listens with its own client id so it never takes the page's. */
  socket(url: URL): ComfySocketLike {
    const Constructor = (globalThis as { WebSocket?: new (url: URL) => ComfySocketLike }).WebSocket
    if (!Constructor) throw new Error('当前运行环境没有 WebSocket，无法接收 ComfyUI 完成通知')
    return new Constructor(url)
  }
}
