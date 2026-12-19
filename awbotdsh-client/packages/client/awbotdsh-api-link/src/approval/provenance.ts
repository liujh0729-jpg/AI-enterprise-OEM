/**
 * Per-session provenance ledger: which paths this session wrote or downloaded.
 *
 * The approval reviewer is never shown file contents, so a call like
 * `node scripts/setup.js` cannot be judged from its text. The ledger supplies the
 * one fact neither the reviewer nor the person at the card knows: whether the
 * agent itself produced that file moments ago. It stores paths and a fixed kind
 * only — never bytes, never a file's contents.
 *
 * Modelled on OpenWorker's `coworker/provenance.py` (`SessionFiles`), reduced to
 * the part that is pure state: no filesystem reads, no shell parsing.
 */

/** How a path came into being this session. */
export type ProvenanceKind = 'written' | 'downloaded'

/** One recorded path and its origin. */
export interface ProvenanceEntry {
  /** Normalised path as recorded. */
  path: string
  /** The agent wrote it, or fetched it from outside. */
  kind: ProvenanceKind
}

/** The per-session ledger. Every method is keyed by session id; there is no global state. */
export interface ProvenanceLedger {
  /** Note that `sessionId` wrote or downloaded `path`. A later record for the same path wins. */
  record(sessionId: string, path: string, kind: ProvenanceKind): void
  /** Whether `sessionId` already recorded this path. */
  has(sessionId: string, path: string): boolean
  /** Recorded entries for a session, oldest first. */
  list(sessionId: string): ProvenanceEntry[]
}

/** Sessions retained before the oldest is dropped. */
const MAX_SESSIONS = 100
/** Paths retained per session before the oldest is dropped. */
const MAX_ENTRIES = 500

/**
 * Normalise a path to one canonical key: `/` separators, no `.` segments, `..` folded,
 * no duplicate or trailing separators, a drive letter kept upper-case. `./a.ts`,
 * `a.ts` and `src/../a.ts` collapse to the same key.
 * @param raw - a path as written by a caller.
 * @returns the canonical key, or '' for an empty path.
 */
export function normalizePath(raw: string): string {
  const text = raw.trim().replace(/\\/g, '/')
  if (!text) return ''
  const drive = /^[A-Za-z]:/.exec(text)?.[0] ?? ''
  const absolute = drive !== '' || text.startsWith('/')
  const rest = drive ? text.slice(2) : text
  const segments: string[] = []
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (segments.length > 0 && segments[segments.length - 1] !== '..') segments.pop()
      else if (!absolute) segments.push('..')
      continue
    }
    segments.push(part)
  }
  const body = segments.join('/')
  if (drive) return `${drive.toUpperCase()}/${body}`.replace(/\/$/, '')
  return absolute ? `/${body}` : body
}

/**
 * Create an empty ledger.
 * @returns a ledger with no singleton behind it: each caller owns one instance.
 */
export function createProvenanceLedger(): ProvenanceLedger {
  const sessions = new Map<string, Map<string, ProvenanceKind>>()

  const sessionMap = (sessionId: string): Map<string, ProvenanceKind> => {
    let entries = sessions.get(sessionId)
    if (!entries) {
      entries = new Map()
      sessions.set(sessionId, entries)
      while (sessions.size > MAX_SESSIONS) {
        const oldest = sessions.keys().next().value
        if (oldest === undefined) break
        sessions.delete(oldest)
      }
    }
    return entries
  }

  return {
    record(sessionId: string, path: string, kind: ProvenanceKind): void {
      const key = normalizePath(path)
      if (!sessionId || !key) return
      const entries = sessionMap(sessionId)
      // Re-insert so a later write over the same path also becomes the newest entry.
      entries.delete(key)
      entries.set(key, kind)
      while (entries.size > MAX_ENTRIES) {
        const oldest = entries.keys().next().value
        if (oldest === undefined) break
        entries.delete(oldest)
      }
    },
    has(sessionId: string, path: string): boolean {
      const key = normalizePath(path)
      return Boolean(sessionId && key && sessions.get(sessionId)?.has(key))
    },
    list(sessionId: string): ProvenanceEntry[] {
      const entries = sessions.get(sessionId)
      if (!entries) return []
      return [...entries].map(([path, kind]) => ({ path, kind }))
    },
  }
}
