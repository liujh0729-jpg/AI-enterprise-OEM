import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ContributionLedger, LedgerError, createContributionLedger, type LedgerKind } from '../../src/core/reciprocity/ledger.ts'

const T0 = 1_700_000_000_000
const DAY = 24 * 60 * 60 * 1000

const dirs: string[] = []

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'awbotdsh-ledger-'))
  dirs.push(dir)
  return join(dir, 'ledger.json')
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

function ledgerAt(clock: { ms: number }, file?: string): ContributionLedger {
  return createContributionLedger({ now: () => clock.ms, ...(file ? { file } : {}) })
}

describe('contribution ledger: node and app totals', () => {
  it('records all four kinds on the node and the app ledger', async () => {
    const clock = { ms: T0 }
    const ledger = ledgerAt(clock)
    await ledger.record('consumed', 100)
    await ledger.record('served', 200, 'app_demo')
    await ledger.record('relay', 300, 'app_demo')
    await ledger.record('liveRelay', 400, 'app_demo')
    await ledger.record('consumed', 50, 'app_demo')
    const summary = ledger.summary()
    expect(summary.node.totals).toEqual({ consumedBytes: 150, servedBytes: 200, relayBytes: 300, liveRelayBytes: 400 })
    expect(summary.apps.app_demo?.totals).toEqual({ consumedBytes: 50, servedBytes: 200, relayBytes: 300, liveRelayBytes: 400 })
    expect(summary.readOnlyApps).toEqual([])
    expect(summary.windowDays).toBe(30)
    expect(summary.node.readOnly).toBe(false)
  })

  it('returns zeroed state for an app that never consumed', () => {
    const ledger = ledgerAt({ ms: T0 })
    const state = ledger.appState('app_unknown')
    expect(state).toEqual({
      appId: 'app_unknown',
      totals: { consumedBytes: 0, servedBytes: 0, relayBytes: 0, liveRelayBytes: 0 },
      window: { consumedBytes: 0, servedBytes: 0, relayBytes: 0, liveRelayBytes: 0 },
      firstSeenAt: null,
      lastContributionAt: null,
      readOnly: false,
    })
  })

  it('rejects unknown kinds, bad byte counts and malformed app ids', async () => {
    const ledger = ledgerAt({ ms: T0 })
    await expect(ledger.record('download' as LedgerKind, 1)).rejects.toBeInstanceOf(LedgerError)
    await expect(ledger.record('consumed', -1)).rejects.toBeInstanceOf(LedgerError)
    await expect(ledger.record('consumed', Number.NaN)).rejects.toBeInstanceOf(LedgerError)
    await expect(ledger.record('consumed', 1, '../escape')).rejects.toBeInstanceOf(LedgerError)
    await expect(ledger.record('consumed', 1)).resolves.toBeUndefined()
  })
})

describe('contribution ledger: 30-day app read-only rule', () => {
  it('keeps a consuming app writable until the window elapses, then turns it read-only', async () => {
    const clock = { ms: T0 }
    const ledger = ledgerAt(clock)
    await ledger.record('consumed', 1024, 'app_demo')
    expect(ledger.appState('app_demo').readOnly).toBe(false)
    clock.ms = T0 + 30 * DAY - 1
    expect(ledger.appState('app_demo').readOnly).toBe(false)
    clock.ms = T0 + 30 * DAY
    const state = ledger.appState('app_demo')
    expect(state.readOnly).toBe(true)
    expect(state.window.consumedBytes).toBe(1024)
    expect(ledger.summary().readOnlyApps).toEqual(['app_demo'])
  })

  it('clears read-only as soon as the app contributes again', async () => {
    const clock = { ms: T0 }
    const ledger = ledgerAt(clock)
    await ledger.record('consumed', 1024, 'app_demo')
    clock.ms = T0 + 30 * DAY
    expect(ledger.appState('app_demo').readOnly).toBe(true)
    await ledger.record('served', 1, 'app_demo')
    expect(ledger.appState('app_demo').readOnly).toBe(false)
    expect(ledger.summary().readOnlyApps).toEqual([])
  })

  it('does not turn an idle app read-only when nothing was consumed in the window', async () => {
    const clock = { ms: T0 }
    const ledger = ledgerAt(clock)
    await ledger.record('consumed', 1024, 'app_demo')
    clock.ms = T0 + 40 * DAY
    expect(ledger.appState('app_demo').readOnly).toBe(false)
  })

  it('treats live relay as contribution for the app', async () => {
    const clock = { ms: T0 }
    const ledger = ledgerAt(clock)
    await ledger.record('consumed', 1024, 'app_demo')
    clock.ms = T0 + 20 * DAY
    await ledger.record('liveRelay', 8, 'app_demo')
    clock.ms = T0 + 45 * DAY
    expect(ledger.appState('app_demo').readOnly).toBe(false)
  })
})

describe('contribution ledger: node fairness', () => {
  it('flags a node that consumes over 1GiB in 7 days without uploading', async () => {
    const clock = { ms: T0 }
    const ledger = ledgerAt(clock)
    await ledger.record('consumed', 2 * 1024 * 1024 * 1024)
    expect(ledger.nodeState().readOnly).toBe(true)
    await ledger.record('served', 1)
    expect(ledger.nodeState().readOnly).toBe(false)
  })

  it('does not flag consumption below the threshold', async () => {
    const clock = { ms: T0 }
    const ledger = ledgerAt(clock)
    await ledger.record('consumed', 1024 * 1024 * 1024)
    expect(ledger.nodeState().readOnly).toBe(false)
  })
})

describe('contribution ledger: persistence', () => {
  it('reloads totals, windows and read-only state from disk', async () => {
    const clock = { ms: T0 }
    const file = await tempFile()
    const ledger = ledgerAt(clock, file)
    await ledger.record('consumed', 4096, 'app_demo')
    await ledger.record('served', 2048, 'app_demo')
    const reloaded = ledgerAt(clock, file)
    await reloaded.load()
    const state = reloaded.appState('app_demo')
    expect(state.totals.consumedBytes).toBe(4096)
    expect(state.totals.servedBytes).toBe(2048)
    expect(state.firstSeenAt).toBe(T0)
    expect(reloaded.nodeState().totals.servedBytes).toBe(2048)
  })

  it('prunes day buckets older than the retention window', async () => {
    const clock = { ms: T0 }
    const file = await tempFile()
    const ledger = ledgerAt(clock, file)
    await ledger.record('consumed', 1, 'app_demo')
    clock.ms = T0 + 40 * DAY
    await ledger.record('consumed', 1, 'app_demo')
    const raw = JSON.parse(await readFile(file, 'utf8')) as { node: { days: Record<string, number> }; apps: Record<string, { days: Record<string, number> }> }
    expect(Object.keys(raw.node.days)).toHaveLength(1)
    expect(Object.keys(raw.apps.app_demo?.days ?? {})).toHaveLength(1)
  })

  it('ignores a corrupted ledger file', async () => {
    const file = await tempFile()
    await writeFile(file, '{"version":99}', 'utf8')
    const ledger = ledgerAt({ ms: T0 }, file)
    await ledger.load()
    expect(ledger.summary().node.totals.consumedBytes).toBe(0)
  })
})

describe('contribution ledger: defensive restore', () => {
  it('skips malformed day buckets and app entries while keeping valid ones', async () => {
    const file = await tempFile()
    await writeFile(file, JSON.stringify({
      version: 1,
      node: { totals: 'bad', days: { abc: { consumed: 1 }, '7': 'bad', '8': { consumed: 5, served: 'x' } } },
      apps: {
        'bad id': { firstSeenAt: 1 },
        'app_null': { firstSeenAt: null, lastContributionAt: null, totals: {}, days: {} },
        'app_ok': { firstSeenAt: 1000, lastContributionAt: null, totals: {}, days: { '9': { relay: 2 } } },
      },
    }), 'utf8')
    const clock = { ms: T0 }
    const ledger = ledgerAt(clock, file)
    await ledger.load()
    const summary = ledger.summary()
    expect(Object.keys(summary.apps)).toEqual(['app_ok'])
    expect(summary.apps.app_ok?.firstSeenAt).toBe(1000)
    expect(summary.apps.app_ok?.lastContributionAt).toBeNull()
    expect(summary.node.totals.consumedBytes).toBe(0)
  })

  it('defaults to an in-memory ledger with the real clock', async () => {
    const ledger = createContributionLedger()
    await ledger.record('served', 7, 'app_demo')
    expect(ledger.summary().node.totals.servedBytes).toBe(7)
    expect(ledger.appState('app_demo').lastContributionAt).toBeGreaterThan(0)
  })

  it('tolerates a file without day buckets', async () => {
    const file = await tempFile()
    await writeFile(file, JSON.stringify({ version: 1, node: {}, apps: {} }), 'utf8')
    const ledger = ledgerAt({ ms: T0 }, file)
    await ledger.load()
    expect(ledger.summary().node.window.consumedBytes).toBe(0)
  })
})
