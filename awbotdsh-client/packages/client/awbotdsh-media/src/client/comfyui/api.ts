/**
 * ComfyUI 面板浏览器侧 SDK：`/dsh-comfyui/*` 的路径、租约 token、SSE 与媒体读取只在这里拼装。
 *
 * - 页面代码只调用这里的函数，不再自己拼 URL 或直接 `fetch` / `new EventSource`。
 * - 传输错误映射复用 `../http.ts`：非 2xx 由 `HttpError` 给出状态与文案，
 *   这里再收敛成面板可展示的 `Error`（中止保持原样，交给调用方判断 `signal`）。
 * - `/dsh-comfyui/*` 是宿主已冻结的外部协议，路径与 token 头不得改动。
 * - 事件流是 `EventSource`，发不了请求头：它不拿长期 token，而是用
 *   `POST /dsh-comfyui/ticket` 换来的一次性 `ticket`（首个请求即失效）开流，
 *   宿主同时下发同会话、HttpOnly、SameSite 的 cookie 作为同一凭证。
 */

import { HttpError, requestJson } from '../http.js'

/** 宿主注册的 ComfyUI 控制面前缀。 */
export const COMFYUI_PREFIX = '/dsh-comfyui'

/** 面板访问宿主的四个端点；其余地址一律视为非法。 */
export const COMFYUI_PATHS = Object.freeze({
  /** 设置读取（GET）与操作分发（POST，需 token）。 */
  api: `${COMFYUI_PREFIX}/api`,
  /** 用主 token 换事件流的一次性 ticket（POST，同源，需 token 头）。 */
  ticket: `${COMFYUI_PREFIX}/ticket`,
  /** 任务结果 SSE（`sessionId` + 一次性 `ticket` 查询参数）。 */
  events: `${COMFYUI_PREFIX}/events`,
  /** 带签名 ticket 的媒体直链。 */
  media: `${COMFYUI_PREFIX}/media`,
})

/** POST 控制面携带的租约 token 头；GET 不发送。 */
export const COMFYUI_TOKEN_HEADER = 'X-Dsh-Comfy-Token'

/** SSE 断线重连间隔。 */
export const COMFYUI_RETRY_MS = 3000

/** 媒体直链形态：`/dsh-comfyui/media?ticket=…`。 */
export const COMFYUI_MEDIA_URL = new RegExp('^' + COMFYUI_PATHS.media + '\\?ticket=[A-Za-z0-9_.-]+$')

/** 加入对话草稿允许的媒体类型与体积上限。 */
export const COMFY_MEDIA_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
export const COMFY_MEDIA_MAX_BYTES = 20 * 1024 * 1024

const FALLBACK_ERROR = '连接失败'
const MEDIA_MISSING = '无法读取图片，文件可能已移动或删除。'
const MEDIA_UNSUPPORTED = 'DSH 无法引用这种图片格式，可以下载原图。'
const MEDIA_TOO_LARGE = '图片超过 20 MB，无法加入草稿。'

/** 判断中止错误：调用方按自己的 `signal` 决定是否展示。 */
function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

/**
 * 把传输层失败收敛成面板可展示的错误。
 * @param error - `requestJson` / `fetch` / `EventSource` 抛出的错误。
 * @param fallback - 没有可用文案时的兜底消息。
 * @returns 中止原样返回；`HttpError` 取服务端 `error` 文本；其余保留原消息。
 */
export function toComfyError(error: unknown, fallback = FALLBACK_ERROR): Error {
  if (isAbortError(error)) return error as Error
  // 传输层错误：`http.ts#readJson` 已取到服务端 `{ error }` 文本或 `HTTP <status>`。
  if (error instanceof HttpError) return new Error(error.message || fallback)
  if (error instanceof Error) return new Error(error.message || fallback)
  return new Error(fallback)
}

/**
 * 控制面请求：`body` 为空走 GET（读设置），否则 POST（带租约 token）。
 * @param body - 操作请求体；`null` 表示读取设置。
 * @param token - 租约 token；POST 必填，GET 忽略。
 * @param signal - 中止信号（组件卸载时取消）。
 * @returns 解析后的响应体。
 * @throws 非 2xx、200 里带 `error`、网络失败时抛出带可展示文案的 `Error`。
 */
export async function comfyApi<T = Record<string, unknown>>(
  body: Record<string, unknown> | null = null,
  token: string | null = null,
  signal?: AbortSignal,
): Promise<T> {
  try {
    if (body) {
      return await requestJson<T>(COMFYUI_PATHS.api, {
        body,
        failOnBodyError: true,
        fallbackError: FALLBACK_ERROR,
        headers: { [COMFYUI_TOKEN_HEADER]: token ?? '' },
        ...(signal ? { signal } : {}),
      })
    }
    return await requestJson<T>(COMFYUI_PATHS.api, {
      method: 'GET',
      cache: 'no-store',
      failOnBodyError: true,
      fallbackError: FALLBACK_ERROR,
      ...(signal ? { signal } : {}),
    })
  } catch (error) {
    throw toComfyError(error)
  }
}

/** ComfyUI 服务（iframe 与桥接消息）的 origin。 */
export function comfyFrameOrigin(base: string): string {
  return new URL(base).origin
}

/** 一次事件流凭证：只能用于一次连接，过期时间由宿主给出。 */
export interface ComfyEventTicket {
  readonly ticket: string
  readonly expiresAt: number
}

/**
 * 用主 token 换一次性事件流 ticket。`EventSource` 不能带请求头，所以每次（重）连都换一张新
 * ticket；主 token 只出现在请求头里，绝不进入 URL。宿主同时设置同会话的 HttpOnly cookie。
 * @param sessionId - 当前对话身份。
 * @param token - 控制面 token（来自 `comfyApi()` 的设置读取）。
 * @param signal - 中止信号。
 * @returns 一次性 ticket 与过期时间。
 * @throws 未授权、网络失败或响应缺少 ticket 时抛出带可展示文案的 `Error`。
 */
export async function requestComfyTicket(
  sessionId: string,
  token: string,
  signal?: AbortSignal,
): Promise<ComfyEventTicket> {
  try {
    const data = await requestJson<{ ticket?: unknown; expiresAt?: unknown }>(COMFYUI_PATHS.ticket, {
      body: { sessionId },
      failOnBodyError: true,
      fallbackError: FALLBACK_ERROR,
      headers: { [COMFYUI_TOKEN_HEADER]: token },
      ...(signal ? { signal } : {}),
    })
    if (typeof data.ticket !== 'string' || !data.ticket) throw new Error(FALLBACK_ERROR)
    return { ticket: data.ticket, expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : 0 }
  } catch (error) {
    throw toComfyError(error)
  }
}

/**
 * iframe 地址：ComfyUI 自身服务 + 会话隔离参数（`dsh_client` / `dsh_session` / `dsh_bridge`）。
 * @param base - 连接设置里的 ComfyUI 地址。
 * @param options - 本页 clientId、DSH 会话与桥接 origin。
 */
export function comfyFrameUrl(
  base: string,
  options: { readonly clientId: string; readonly sessionId: string; readonly bridgeOrigin: string },
): string {
  return base + '/?dsh_client=' + encodeURIComponent(options.clientId)
    + '&dsh_session=' + encodeURIComponent(options.sessionId)
    + '&dsh_bridge=' + encodeURIComponent(options.bridgeOrigin)
}

/** 判断结果里的媒体地址是否是本插件的媒体直链。 */
export function isComfyMediaUrl(value: string): boolean {
  return COMFYUI_MEDIA_URL.test(value)
}

/** 只保留 `EventSource` 里真正用到的成员，便于测试替换。 */
export interface ComfyEventStream {
  onmessage: ((event: MessageEvent) => void) | null
  onerror: (() => void) | null
  close(): void
}

/** 构造 `ComfyEventStream` 的工厂（默认用全局 `EventSource`）。 */
export type ComfyEventStreamFactory = (url: string) => ComfyEventStream

/** 任务结果 SSE 的连接参数。 */
export interface ComfyTaskStreamOptions {
  readonly sessionId: string
  /**
   * 每次连接前换一张一次性 ticket（ticket 用一个即废，不能缓存；重连必须重新领取）。
   * 调用方通常写成 `requestComfyTicket(sessionId, token)`。
   */
  readonly loadTicket: (signal: AbortSignal) => Promise<string>
  /** 每次收到事件时的任务列表（没有 `tasks` 时为 `[]`）。 */
  readonly onTasks: (tasks: readonly unknown[]) => void
  /** 断线重连间隔，默认 {@link COMFYUI_RETRY_MS}。 */
  readonly retryMs?: number
  /** 测试替换用的 `EventSource` 工厂。 */
  readonly eventSource?: ComfyEventStreamFactory
}

/** 任务结果 SSE 的连接句柄。 */
export interface ComfyTaskStream {
  close(): void
}

/** 用全局 `EventSource` 建流；宿主没注入时按断线处理。 */
function defaultEventStream(url: string): ComfyEventStream {
  const ctor = (globalThis as unknown as { EventSource?: new (url: string) => EventSource }).EventSource
  if (!ctor) throw new Error(FALLBACK_ERROR)
  const source = new ctor(url)
  const stream: ComfyEventStream = { onmessage: null, onerror: null, close: () =>{  source.close() } }
  source.onmessage = event => stream.onmessage?.(event)
  source.onerror = () => stream.onerror?.()
  return stream
}

/**
 * 打开任务结果 SSE：首次连接、错误后重连、`close()` 清理都集中在这里。
 * @param options - 会话、一次性 ticket 领取器与任务回调。
 * @returns 句柄；`close()` 关闭当前流、取消待执行重连并中止 ticket 请求。
 */
export function openComfyTaskStream(options: ComfyTaskStreamOptions): ComfyTaskStream {
  const retryMs = options.retryMs ?? COMFYUI_RETRY_MS
  const create = options.eventSource ?? defaultEventStream
  let closed = false
  let stream: ComfyEventStream | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let controller: AbortController | null = null
  /** `closed` 只在 `close()` 里写入；闭包写入逃过静态分析，守卫统一经这个读函数。 */
  const isClosed = (): boolean => closed
  const retry = () => {
    if (closed) return
    timer = setTimeout(() => {
      timer = null
      void connect()
    }, retryMs)
  }
  async function connect(): Promise<void> {
    if (closed) return
    controller?.abort()
    const attempt = (controller = new AbortController())
    try {
      const ticket = await options.loadTicket(attempt.signal)
      if (isClosed()) return
      const query = new URLSearchParams({ sessionId: options.sessionId, ticket })
      const next = create(COMFYUI_PATHS.events + '?' + query.toString())
      stream = next
      next.onmessage = (event) => {
        if (closed || stream !== next) return
        try {
          const data = JSON.parse(String(event.data)) as { tasks?: unknown }
          options.onTasks(Array.isArray(data.tasks) ? data.tasks : [])
        } catch {
          // 半条事件忽略；下一次推送会补齐整份任务列表。
        }
      }
      next.onerror = () => {
        next.close()
        if (stream === next) stream = null
        retry()
      }
    } catch (error) {
      if (!isClosed() && !isAbortError(error)) retry()
    }
  }
  void connect()
  return {
    close() {
      closed = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      controller?.abort()
      controller = null
      stream?.close()
      stream = null
    },
  }
}

/** 读取完成的本插件媒体。 */
export interface ComfyMedia {
  /** 分块读到的字节，可直接构造 `File`。 */
  readonly parts: readonly Uint8Array[]
  readonly mediaType: string
  readonly size: number
}

/** 读取媒体直链的选项。 */
export interface ReadComfyMediaOptions {
  readonly signal?: AbortSignal
  /** 期望的同源 origin；默认取 `location.origin`。 */
  readonly origin?: string
  readonly maxBytes?: number
  readonly types?: readonly string[]
}

/**
 * 读取 `/dsh-comfyui/media` 直链：校验同源、路径、类型与体积后返回字节。
 * @param value - 任务结果里的媒体地址。
 * @param options - 中止信号、同源 origin 与体积/类型上限。
 * @throws 路径、类型或体积不合法，以及读取失败时抛出带用户可读文案的 `Error`。
 */
export async function readComfyMedia(value: string, options: ReadComfyMediaOptions = {}): Promise<ComfyMedia> {
  const origin = options.origin ?? globalThis.location.origin
  const maxBytes = options.maxBytes ?? COMFY_MEDIA_MAX_BYTES
  const types = options.types ?? COMFY_MEDIA_TYPES
  const url = new URL(value, origin)
  if (url.origin !== origin || url.pathname !== COMFYUI_PATHS.media) throw new Error(MEDIA_MISSING)
  let response: Response
  try {
    response = await fetch(url, {
      cache: 'no-store',
      redirect: 'error',
      ...(options.signal ? { signal: options.signal } : {}),
    })
  } catch (error) {
    if (isAbortError(error)) throw error
    throw new Error(MEDIA_MISSING)
  }
  const mediaType = response.headers.get('content-type')?.split(';')[0] ?? ''
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(MEDIA_MISSING)
  }
  if (!types.includes(mediaType)) {
    await response.body?.cancel()
    throw new Error(MEDIA_UNSUPPORTED)
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error(MEDIA_MISSING)
  const parts: Uint8Array[] = []
  let size = 0
  try {
    if (Number(response.headers.get('content-length')) > maxBytes) throw new Error(MEDIA_TOO_LARGE)
    for (;;) {
      const { done, value: chunk } = await reader.read()
      if (done) break
      size += chunk.byteLength
      if (size > maxBytes) throw new Error(MEDIA_TOO_LARGE)
      parts.push(chunk)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  } finally {
    reader.releaseLock()
  }
  options.signal?.throwIfAborted()
  if (!size) throw new Error(MEDIA_MISSING)
  return { parts, mediaType, size }
}
