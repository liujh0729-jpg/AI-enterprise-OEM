/**
 * 客户端错误捕获：监听全局错误、未处理的 Promise 拒绝与 console.error，
 * 把错误规范化成 CapturedIssue，并按时间去重后交给外部存储供设置页与修复弹窗使用。
 * 纯 TS，不依赖 React，也不自动上报。
 */

/** 一条已捕获的客户端错误。 */
export interface CapturedIssue {
  id: string
  module: string
  content: string
  stack?: string
  detail: string
  at: string
}

/** 兜底模块名：消息里没有 `[模块]` 前缀时使用。 */
const DEFAULT_MODULE = '客户端'
/** 内容最大长度，与宿主端 normalizeErrorReport 的 CONTENT_MAX 一致。 */
const CONTENT_MAX = 500
/** 详情最大长度，与宿主端 normalizeErrorReport 的 DETAIL_MAX 一致。 */
const DETAIL_MAX = 16000
/** 内存里最多保留的错误条数。 */
const MAX_STORED = 20
/** 自报循环防护标记：带这个标记的消息一律跳过。 */
const SELF_MARKER = 'awbotdsh-error-report:'

/**
 * 生成一个随机 id（uuid 优先）。
 * @returns 随机 id 字符串。
 */
function newId(): string {
  const cryptoApi: Pick<Crypto, 'randomUUID'> = globalThis.crypto
  if (typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 基于时间的去重器：同一 key 在窗口内只接收一次。
 * @param windowMs - 去重窗口（毫秒），默认 60 秒。
 * @returns accept(key) 返回是否应接收这条错误。
 */
export function createIssueDeduper(windowMs = 60_000): { accept(key: string): boolean } {
  const seen = new Map<string, number>()
  return {
    accept(key: string): boolean {
      const now = Date.now()
      // 顺带清理已过期的记录，避免长期运行后 Map 无限增长。
      for (const [entryKey, at] of seen) {
        if (now - at >= windowMs) seen.delete(entryKey)
      }
      const last = seen.get(key)
      if (last !== undefined && now - last < windowMs) return false
      seen.set(key, now)
      return true
    },
  }
}

/**
 * 把原始错误信息规范成一条 CapturedIssue（纯函数）。
 * - module：消息里第一个 `[xxx]` 前缀，没有则用 '客户端'；
 * - content：一行 `${name}: ${message}`（没有 name 时只用 message），trim 后截断到 500 字符；
 * - detail：包含 meta、message、stack 的 JSON 字符串，截断到 16000 字符；
 * - id：随机字符串；at：ISO 时间。
 * @param raw - 原始错误字段。
 * @param now - 时间，默认当前时间。
 * @returns 规范化后的错误条目。
 */
export function deriveIssue(
  raw: { message: string; name?: string; stack?: string; meta?: Record<string, unknown> },
  now: Date = new Date(),
): CapturedIssue {
  const message = raw.message
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  const stack = typeof raw.stack === 'string' ? raw.stack : ''
  const prefix = /^\s*\[([^\]]+)\]/.exec(message)
  const moduleValue = prefix?.[1]?.trim() || DEFAULT_MODULE
  const text = (name ? `${name}: ${message}` : message)
    .replace(/\s+/g, ' ')
    .trim()
  const content = text.slice(0, CONTENT_MAX)
  let detail = ''
  try {
    detail = JSON.stringify({
      meta: raw.meta ?? null,
      message,
      stack,
    })
  } catch {
    // meta 不可序列化（循环引用等）时退化到最小字段，保证不抛错。
    detail = JSON.stringify({ message, stack })
  }
  return {
    id: newId(),
    module: moduleValue,
    content,
    ...(stack ? { stack } : {}),
    detail: detail.slice(0, DETAIL_MAX),
    at: now.toISOString(),
  }
}

/** 可序列化的元信息：只保留字符串/数字/布尔等可读字段。 */
function metaOf(...values: unknown[]): Record<string, unknown> {
  const meta: Record<string, unknown> = {}
  values.forEach((value, index) => {
    if (value instanceof Error) {
      meta[`arg${index}`] = { name: value.name, message: value.message }
    } else if (value === undefined) {
      meta[`arg${index}`] = null
    } else {
      try {
        meta[`arg${index}`] = JSON.parse(JSON.stringify(value))
      } catch {
        meta[`arg${index}`] = typeof value === 'string' ? value : Object.prototype.toString.call(value)
      }
    }
  })
  return meta
}

/**
 * 安全地交给上层：上层出错（例如 issueStore 异常）也不能让错误处理器自己抛错。
 */
function safeNotify(onIssue: (issue: CapturedIssue) => void, issue: CapturedIssue): void {
  try {
    onIssue(issue)
  } catch {
    // 忽略：捕获器本身绝不抛错，避免再次触发错误循环。
  }
}

/**
 * 安装全局错误捕获。
 * 监听 window 的 error（脚本错误 + 资源加载错误）、unhandledrejection，并包装 console.error。
 * 非浏览器环境直接返回空 disposer。
 * @param options - 回调与去重窗口。
 * @returns disposer：移除监听并恢复 console.error。
 */
export function installErrorCapture(options: {
  onIssue: (issue: CapturedIssue) => void
  windowMs?: number
}): () => void {
  if (typeof window === 'undefined') return () => undefined
  const deduper = createIssueDeduper(options.windowMs)
  const emit = (issue: CapturedIssue): void => {
    if (deduper.accept(`${issue.module}\u0000${issue.content}`)) safeNotify(options.onIssue, issue)
  }

  // 1) window 'error'：脚本错误带 error 对象，资源加载错误（img/script/link）没有 error 对象。
  const onError = (event: ErrorEvent): void => {
    try {
      const target = event.target
      if (!(target instanceof Error) && event.error === undefined && !event.message) {
        // 资源加载失败：event.target 是节点本身（img/script/link）。
        const tag = target instanceof Element ? target.tagName.toLowerCase() : 'resource'
        const rawUrl = target instanceof HTMLImageElement || target instanceof HTMLScriptElement
          ? target.src
          : target instanceof HTMLLinkElement ? target.href : ''
        const message = `[资源加载] ${tag}${rawUrl ? `: ${rawUrl}` : ''}`
        emit(deriveIssue({ message, name: 'ResourceError', meta: { tag, url: rawUrl } }))
        return
      }
      const thrown: unknown = event.error
      const error = thrown instanceof Error ? thrown : null
      const message = event.message || error?.message || ''
      if (message.includes(SELF_MARKER)) return
      emit(deriveIssue({
        message,
        name: error?.name || 'Error',
        stack: error?.stack ?? '',
        meta: { filename: event.filename, lineno: event.lineno, colno: event.colno },
      }))
    } catch {
      // 处理器自身绝不抛错。
    }
  }

  // 2) unhandledrejection：拒绝原因可能是 Error、字符串或任意值。
  const onRejection = (event: PromiseRejectionEvent): void => {
    try {
      const reason: unknown = event.reason
      const error = reason instanceof Error ? reason : null
      // 拒绝原因可能是任意值：Error 取 message，字符串直接用，其余用 JSON/类型名兜底。
      const message = error?.message ?? (typeof reason === 'string' ? reason : JSON.stringify(reason))
      if (message.includes(SELF_MARKER)) return
      emit(deriveIssue({
        message,
        name: error?.name ?? 'UnhandledRejection',
        stack: error?.stack ?? '',
        meta: error ? { reason: error.message } : { reason: typeof reason === 'string' ? reason : metaOf(reason) },
      }))
    } catch {
      // 处理器自身绝不抛错。
    }
  }

  // 3) console.error：始终先调用原始实现，再捕获其中 Error / 文本。
  // 保存未绑定的原函数，disposer 原样放回，保证调用方引用相等。
  const originalConsoleError = console.error
  console.error = (...args: unknown[]): void => {
    try {
      const errorArg = args.find((arg): arg is Error => arg instanceof Error)
      const message = errorArg?.message ?? args
        .map(arg => (typeof arg === 'string' ? arg : arg instanceof Error ? arg.message : ''))
        .filter(text => text !== '')
        .join(' ')
      if (message && !message.includes(SELF_MARKER)) {
        emit(deriveIssue({
          message,
          name: errorArg?.name ?? 'ConsoleError',
          stack: errorArg?.stack ?? '',
          meta: metaOf(...args),
        }))
      }
    } catch {
      // 处理器自身绝不抛错。
    }
    originalConsoleError.apply(console, args)
  }

  window.addEventListener('error', onError as EventListener, true)
  window.addEventListener('unhandledrejection', onRejection as EventListener)

  return () => {
    window.removeEventListener('error', onError as EventListener, true)
    window.removeEventListener('unhandledrejection', onRejection as EventListener)
    console.error = originalConsoleError
  }
}

/** 自动上报的结果：reported 已上报，queued 已暂存（宿主或本机队列），failed 本次发送失败待重试。 */
export type AutoReportState = 'reported' | 'queued' | 'failed'

/** 本机待重试的自动上报队列（只在本进程内存里，最多 20 条，按到达顺序）。 */
const MAX_AUTO_QUEUE = 20
const autoQueue: CapturedIssue[] = []
/** 自动上报串行化：并发的报错按顺序一条条送，不互相覆盖。 */
let autoChain: Promise<void> = Promise.resolve()
/** 错误 id → 最近一次自动上报状态。 */
const autoStatuses = new Map<string, AutoReportState>()
/** 自动上报状态变化订阅者（错误列表据此刷新「已自动上报 / 已暂存」）。 */
const autoListeners = new Set<() => void>()
/** 状态快照的递增版本号，配合 useSyncExternalStore 使用。 */
let autoVersion = 0

/**
 * 把一条错误交给本机宿主错误上报路由。
 * @param issue - 捕获到的错误。
 * @returns 'reported' 已落库；'queued' 宿主已排队（设备未绑定）；'failed' 请求失败。
 */
async function postIssue(issue: CapturedIssue): Promise<AutoReportState> {
  try {
    const response = await fetch('/api/platform/link/error-report', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        module: issue.module,
        content: issue.content,
        clientRequestId: issue.id,
        stack: issue.stack ?? '',
        detail: issue.detail,
        platform: typeof navigator !== 'undefined' ? navigator.platform : '',
        clientVersion: '',
      }),
    })
    const data = await response.json().catch((): null => null) as { delivered?: boolean; queued?: boolean } | null
    if (!response.ok || data === null) return 'failed'
    return data.delivered === true ? 'reported' : data.queued === true ? 'queued' : 'failed'
  } catch {
    return 'failed'
  }
}

/** 推进状态版本并通知订阅者。 */
function notifyAuto(): void {
  autoVersion += 1
  for (const listener of autoListeners) {
    try {
      listener()
    } catch {
      // 单个订阅者出错不影响其余订阅者。
    }
  }
}

/**
 * 把队列里的错误按到达顺序自动上报；请求失败就停并保留条目，等下次触发重试。
 * @returns 本轮处理完成后 resolve（永不 reject）。
 */
function drainAutoQueue(): Promise<void> {
  const run = autoChain.then(async () => {
    while (autoQueue.length > 0) {
      const head = autoQueue[0]
      if (head === undefined) break
      const state = await postIssue(head)
      autoStatuses.set(head.id, state)
      if (state === 'failed') {
        // 保留在队首，下次有错误或补发时再试；平台按 clientRequestId 幂等，不会重复落库。
        notifyAuto()
        break
      }
      autoQueue.shift()
      notifyAuto()
    }
  })
  autoChain = run.then(() => undefined, () => undefined)
  return run
}

/**
 * 自动上报一条捕获到的错误：客户端发现报错即提交，不需要用户点提交。
 * 设备未绑定时宿主路由会把错误放进宿主队列，绑定后由宿主自动补发。
 * @param issue - 捕获到的错误。
 * @returns 自动上报处理完成后 resolve（永不 reject）。
 */
export function autoReportIssue(issue: CapturedIssue): Promise<void> {
  autoQueue.push(issue)
  while (autoQueue.length > MAX_AUTO_QUEUE) autoQueue.shift()
  return drainAutoQueue()
}

/**
 * 重新尝试之前失败的自动上报（例如网络恢复、设备刚绑定、打开错误列表时）。
 * @returns 处理完成后 resolve。
 */
export function flushAutoReported(): Promise<void> {
  if (autoQueue.length === 0) return Promise.resolve()
  return drainAutoQueue()
}

/** 某条错误当前的自动上报状态；尚未处理时为 undefined。 */
export function autoReportStatus(id: string): AutoReportState | undefined {
  return autoStatuses.get(id)
}

/** 自动上报状态的只读订阅面：快照是递增版本号，配合 useSyncExternalStore 使用。 */
export const autoReportStore = {
  subscribe(listener: () => void): () => void {
    autoListeners.add(listener)
    return () => { autoListeners.delete(listener) }
  },
  getSnapshot(): number {
    return autoVersion
  },
}

/** 测试用：清空自动上报队列与状态。 */
export function resetAutoReport(): void {
  autoQueue.length = 0
  autoStatuses.clear()
  notifyAuto()
}

/** 捕获错误的内存外部存储：最多 20 条，最新在前，配合 React 的 useSyncExternalStore 使用。 */
export const issueStore = (() => {
  let snapshot: CapturedIssue[] = []
  const listeners = new Set<() => void>()
  const notify = (): void => {
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        // 单个订阅者出错不影响其余订阅者。
      }
    }
  }
  return {
    /** 订阅变化，返回取消订阅函数。 */
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /** 当前快照（不可变数组，最新在前）。 */
    getSnapshot(): CapturedIssue[] {
      return snapshot
    },
    /** 追加一条错误：最新在前，超过 20 条丢弃最旧的。 */
    push(issue: CapturedIssue): void {
      snapshot = [issue, ...snapshot].slice(0, MAX_STORED)
      notify()
    },
    /** 清空全部错误记录。 */
    clear(): void {
      if (snapshot.length === 0) return
      snapshot = []
      notify()
    },
  }
})()
