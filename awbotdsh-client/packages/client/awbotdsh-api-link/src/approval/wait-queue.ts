/**
 * Durable wait queue: prompts a session parks while it waits for a human.
 *
 * An approval card, a question or any other gate is one item. Each item moves
 * `pending → resolved` exactly once: the first responder wins and later answers are
 * no-ops, so answering from any surface (the app, a mirrored channel, the composer
 * after a reconnect) is safe. Pending items are persisted as JSON, so a dropped socket
 * or a restart loses no prompt; `reload()` restores them and `wait()` resumes.
 *
 * Modelled on OpenWorker's `coworker/inbox.py` (`InboxStore`), reduced to the queue
 * itself: no visibility routing, no approval mapping.
 */
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { readJsonFile, writeJson0600 } from '../core/fs.js'
import { strOf } from '../core/json.ts'

/** One parked prompt. */
export interface WaitItem {
  /** Queue identity. */
  id: string
  /** What is being waited for: `approval`, `question`, or a caller's own name. */
  kind: string
  /** Caller data for the item; persisted as JSON. */
  payload: unknown
  /** ISO time the item was created. */
  createdAt: string
}

/** The queue handle. One per owner; nothing is module-global. */
export interface WaitQueue {
  /** Park a new item and return it. */
  create(kind: string, payload?: unknown): WaitItem
  /** Resolve when the item is answered; resolves immediately for a recently answered id. */
  wait(id: string): Promise<unknown>
  /** Answer an item. First responder wins; a repeat returns false and changes nothing. */
  answer(id: string, value: unknown): boolean
  /** Still-pending items, oldest first. */
  list(): WaitItem[]
  /** Re-read the file and restore pending items (after a restart or an external answer). */
  reload(): Promise<void>
  /** Settle pending disk writes (tests and shutdown). */
  idle(): Promise<void>
}

/** Options for {@link createWaitQueue}. */
export interface WaitQueueOptions {
  /** State directory; the queue file is `wait-queue.json` inside it. */
  dir: string
  /** Clock for `createdAt`; tests inject a fixed one. */
  now?: () => Date
}

interface Persisted {
  items: WaitItem[]
}

/**
 * Resolved ids kept for late waiters. `wait()` on an answered id must still return its
 * answer (a mirrored channel or a reconnected composer reads it late), but the map would
 * otherwise grow for the whole process lifetime, so the oldest entry is evicted first.
 */
const MAX_RESOLUTIONS = 512

/** Narrow a loaded row; anything malformed is dropped rather than trusted. */
function itemOf(raw: unknown): WaitItem | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const id = strOf(row.id)
  const kind = strOf(row.kind)
  if (!id || !kind) return null
  return { id, kind, payload: row.payload, createdAt: strOf(row.createdAt) || new Date(0).toISOString() }
}

/**
 * Create a wait queue over one directory.
 * @param options - the state directory and an optional clock.
 * @returns a queue that persists pending items under `<dir>/wait-queue.json`.
 */
export function createWaitQueue(options: WaitQueueOptions): WaitQueue {
  const now = options.now ?? (() => new Date())
  const file = join(options.dir, 'wait-queue.json')
  const items = new Map<string, WaitItem>()
  const resolutions = new Map<string, unknown>()
  const waiters = new Map<string, Array<(value: unknown) => void>>()
  let saving: Promise<void> = Promise.resolve()

  const save = (): void => {
    const snapshot: Persisted = { items: [...items.values()] }
    saving = saving.then(() => writeJson0600(file, snapshot)).catch(() => undefined)
  }

  const settle = (id: string, value: unknown): void => {
    for (const resolve of waiters.get(id) ?? []) resolve(value)
    waiters.delete(id)
  }

  return {
    create(kind: string, payload: unknown = null): WaitItem {
      const item: WaitItem = { id: randomBytes(8).toString('hex'), kind, payload, createdAt: now().toISOString() }
      items.set(item.id, item)
      save()
      return { ...item }
    },

    wait(id: string): Promise<unknown> {
      if (resolutions.has(id)) return Promise.resolve(resolutions.get(id))
      const item = items.get(id)
      if (!item) return Promise.reject(new Error(`等待项不存在或已结束：${id}`))
      return new Promise((resolve) => {
        const list = waiters.get(id) ?? []
        list.push(resolve)
        waiters.set(id, list)
      })
    },

    answer(id: string, value: unknown): boolean {
      const item = items.get(id)
      if (!item) return false
      items.delete(id)
      resolutions.set(id, value)
      // Evict oldest first; waiters for an id are settled synchronously below, so no entry
      // removed here is still being awaited.
      while (resolutions.size > MAX_RESOLUTIONS) {
        const oldest = resolutions.keys().next()
        if (oldest.done) break
        resolutions.delete(oldest.value)
      }
      save()
      settle(id, value)
      return true
    },

    list(): WaitItem[] {
      return [...items.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(item => ({ ...item }))
    },

    async reload(): Promise<void> {
      const raw = await readJsonFile(file)
      const rows = raw !== null && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
        ? (raw as { items: unknown[] }).items
        : []
      for (const row of rows) {
        const item = itemOf(row)
        // In-memory items are newer than the file; a resolved id is never resurrected.
        if (item && !items.has(item.id) && !resolutions.has(item.id)) items.set(item.id, item)
      }
    },

    idle(): Promise<void> {
      return saving
    },
  }
}
