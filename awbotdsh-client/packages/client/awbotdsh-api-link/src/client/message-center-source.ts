/**
 * 消息小铃铛的浏览器数据源：轮询本插件的 `/api/platform/link/messages`，
 * 发布稳定的快照给组件；窗口重新获得焦点或绑定变化时立即刷新。
 * 与 brand.tsx 同一模式：一个 observable 源 + 显式 dispose。
 */
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { MessageCenterSnapshot } from '../message-center-types.ts'

const EMPTY: MessageCenterSnapshot = {
  fetchedAt: '',
  unread: 0,
  items: [],
  sources: {
    platform: { configured: false, available: false, unread: 0, error: '' },
    aipdd: { configured: false, available: false, unread: 0, error: '' },
  },
}

/** 轮询间隔：铃铛只需近实时，避免频繁请求平台与上游。 */
const POLL_MS = 60_000

function same(a: MessageCenterSnapshot, b: MessageCenterSnapshot): boolean {
  return a.unread === b.unread
    && a.fetchedAt === b.fetchedAt
    && JSON.stringify(a.items) === JSON.stringify(b.items)
    && JSON.stringify(a.sources) === JSON.stringify(b.sources)
}

/**
 * Create the message-center source and start polling.
 * @returns the observable source plus its timer/listener disposal.
 */
export function createMessageCenterSource(): HostObservable<MessageCenterSnapshot> & { refresh(): void; dispose(): void } {
  let snapshot: MessageCenterSnapshot = EMPTY
  const listeners = new Set<() => void>()
  let timer: ReturnType<typeof setInterval> | undefined
  let inFlight = false
  const publish = (next: MessageCenterSnapshot): void => {
    if (same(next, snapshot)) return
    snapshot = next
    for (const listener of listeners) listener()
  }
  const load = async (): Promise<void> => {
    if (inFlight) return
    inFlight = true
    try {
      const response = await fetch('/api/platform/link/messages', { cache: 'no-store' })
      const data = await response.json().catch(() => null) as MessageCenterSnapshot & { error?: string } | null
      if (data && !data.error) publish(data)
    } catch {
      /* 离线时保留上一份快照 */
    } finally {
      inFlight = false
    }
  }
  const refresh = (): void => { void load() }
  const browser = typeof window !== 'undefined'
  void load()
  timer = setInterval(refresh, POLL_MS)
  if (browser) {
    window.addEventListener('focus', refresh)
    window.addEventListener('awbotdsh-link-changed', refresh)
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    refresh,
    dispose: () => {
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
      if (browser) {
        window.removeEventListener('focus', refresh)
        window.removeEventListener('awbotdsh-link-changed', refresh)
      }
      listeners.clear()
    },
  }
}
