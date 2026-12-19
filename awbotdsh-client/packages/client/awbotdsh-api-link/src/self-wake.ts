/**
 * Self-wake records: a long-running agent suspends and is re-invoked on a trigger.
 *
 * Three triggers: a timer (`sleepFor` relative, `sleepUntil` absolute), the completion
 * of a background job (`wakeOn`), and cancellation. The store owns the records and the
 * due/complete logic; a scheduler tick consumes `due()` and resumes the session.
 * Records persist as JSON so a restart keeps a pending sleep.
 *
 * Modelled on OpenWorker's `coworker/selfwake.py` (`WakeStore`), with one session per
 * store instance instead of a session id on every record.
 */
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { writeJson0600 } from './core/fs.js'
import { strOf } from './core/json.ts'

/** A wake trigger. */
export type WakeKind = 'timer' | 'completion'

/** Where one wake record stands. */
export type WakeState = 'pending' | 'due' | 'fired' | 'cancelled'

/** One persisted wake record. */
export interface WakeRecord {
  id: string
  kind: WakeKind
  state: WakeState
  /** ISO fire time for a timer wake. */
  fireAt?: string
  /** Background job a completion wake waits for. */
  jobId?: string
  createdAt: string
}

/** The store handle. */
export interface SelfWakeStore {
  /** Wake after a number of seconds; replaces an earlier pending timer. */
  sleepFor(seconds: number): WakeRecord
  /** Wake at an absolute time; a past time is due immediately. */
  sleepUntil(when: Date): WakeRecord
  /** Wake when `jobId` completes. */
  wakeOn(jobId: string): WakeRecord
  /** Cancel one record by id; false when it is unknown or already settled. */
  cancel(id: string): boolean
  /** Records that should wake the session at `now`, oldest first. */
  due(now: Date): WakeRecord[]
  /** Mark a job complete: its completion wakes become due. Returns the affected records. */
  complete(jobId: string): WakeRecord[]
  /** Pending and due records, oldest first. */
  list(): WakeRecord[]
  /** Settle pending disk writes (tests and shutdown). */
  idle(): Promise<void>
}

/** Options for {@link createSelfWakeStore}. */
export interface SelfWakeOptions {
  /** JSON file holding the records. */
  path: string
  /** Clock for created/fire comparisons; tests inject a fixed one. */
  now?: () => Date
}

/** Most records kept before settled ones are pruned. */
const MAX_RECORDS = 200
const OPEN: readonly WakeState[] = ['pending', 'due']

/** Read one persisted row, rejecting malformed entries. */
function recordOf(raw: unknown): WakeRecord | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const id = strOf(row.id)
  const kind = row.kind === 'completion' ? 'completion' : row.kind === 'timer' ? 'timer' : null
  const state = row.state === 'due' || row.state === 'fired' || row.state === 'cancelled' ? row.state : 'pending'
  if (!id || kind === null) return null
  const fireAt = strOf(row.fireAt)
  const jobId = strOf(row.jobId)
  return {
    id,
    kind,
    state,
    ...(fireAt ? { fireAt } : {}),
    ...(jobId ? { jobId } : {}),
    createdAt: strOf(row.createdAt) || new Date(0).toISOString(),
  }
}

/**
 * Create a self-wake store backed by one JSON file.
 * @param options - the file path and an optional clock.
 * @returns the store; it loads existing records on first write, keeping settled ones bounded.
 */
export function createSelfWakeStore(options: SelfWakeOptions): SelfWakeStore {
  const now = options.now ?? (() => new Date())
  const records = new Map<string, WakeRecord>()
  let saving: Promise<void> = Promise.resolve()

  // Read once, synchronously: every method here is synchronous, and a due check
  // right after a restart must already see the restored records.
  try {
    const raw = JSON.parse(readFileSync(options.path, 'utf8')) as unknown
    const rows = raw !== null && typeof raw === 'object' && Array.isArray((raw as { wakes?: unknown }).wakes)
      ? (raw as { wakes: unknown[] }).wakes
      : []
    for (const row of rows) {
      const record = recordOf(row)
      if (record && !records.has(record.id)) records.set(record.id, record)
    }
  } catch {
    // Missing or malformed file: start empty rather than fail the plugin.
  }

  const save = (): void => {
    const rows = [...records.values()]
    // Keep every open record; prune the oldest settled ones beyond the cap.
    const open = rows.filter(record => OPEN.includes(record.state))
    const budget = Math.max(0, MAX_RECORDS - open.length)
    const settled = budget === 0 ? [] : rows.filter(record => !OPEN.includes(record.state)).slice(-budget)
    const snapshot = { wakes: [...open, ...settled] }
    saving = saving.then(() => writeJson0600(options.path, snapshot)).catch(() => undefined)
  }

  const add = (record: Omit<WakeRecord, 'id' | 'createdAt' | 'state'>): WakeRecord => {
    const full: WakeRecord = { ...record, id: randomBytes(8).toString('hex'), state: 'pending', createdAt: now().toISOString() }
    records.set(full.id, full)
    save()
    return { ...full }
  }

  const cancelTimers = (): void => {
    let changed = false
    for (const record of records.values()) {
      if (record.kind === 'timer' && OPEN.includes(record.state)) {
        record.state = 'cancelled'
        changed = true
      }
    }
    if (changed) save()
  }

  const store: SelfWakeStore = {
    sleepFor(seconds: number): WakeRecord {
      if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('sleepFor 需要正数秒')
      cancelTimers()
      return add({ kind: 'timer', fireAt: new Date(now().getTime() + seconds * 1000).toISOString() })
    },

    sleepUntil(when: Date): WakeRecord {
      if (Number.isNaN(when.getTime())) throw new Error('sleepUntil 需要有效时间')
      cancelTimers()
      return add({ kind: 'timer', fireAt: when.toISOString() })
    },

    wakeOn(jobId: string): WakeRecord {
      if (!jobId.trim()) throw new Error('wakeOn 需要作业编号')
      return add({ kind: 'completion', jobId: jobId.trim() })
    },

    cancel(id: string): boolean {
      const record = records.get(id)
      if (!record || !OPEN.includes(record.state)) return false
      record.state = 'cancelled'
      save()
      return true
    },

    due(at: Date): WakeRecord[] {
      const time = at.getTime()
      let changed = false
      const out: WakeRecord[] = []
      for (const record of records.values()) {
        if (!OPEN.includes(record.state)) continue
        if (record.kind === 'timer' && record.fireAt && Date.parse(record.fireAt) <= time) {
          if (record.state === 'pending') {
            record.state = 'due'
            changed = true
          }
          out.push({ ...record })
        } else if (record.kind === 'completion' && record.state === 'due') {
          out.push({ ...record })
        }
      }
      if (changed) save()
      return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    },

    complete(jobId: string): WakeRecord[] {
      const out: WakeRecord[] = []
      for (const record of records.values()) {
        if (record.kind === 'completion' && record.jobId === jobId && record.state === 'pending') {
          record.state = 'due'
          out.push({ ...record })
        }
      }
      if (out.length > 0) save()
      return out
    },

    list(): WakeRecord[] {
      return [...records.values()]
        .filter(record => OPEN.includes(record.state))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map(record => ({ ...record }))
    },

    async idle(): Promise<void> {
      await saving
    },
  }
  return store
}
