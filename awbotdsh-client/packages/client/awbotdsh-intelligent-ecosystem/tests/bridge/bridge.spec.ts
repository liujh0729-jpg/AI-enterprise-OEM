import { describe, expect, it, vi } from 'vitest'
import {
  BRIDGE_METHODS,
  BridgeError,
  EcosystemBridge,
  createEcosystemBridge,
  roomNamespace,
  type BridgeAuditEntry,
  type BridgeAuditSink,
  type BridgeAssetsPort,
  type BridgeLedgerPort,
  type BridgeLimits,
  type BridgeP2PPort,
  type BridgeRevokeHooks,
  type BridgeTicketPort,
  type EcosystemBridgeDeps,
} from '../../src/core/bridge/index.ts'
import { ReciprocityRequiredError, ReciprocityService } from '../../src/core/reciprocity/service.ts'

const T0 = 1_700_000_000_000
const SHA = 'a'.repeat(64)
const APP = 'app_demo'
const OTHER = 'app_other'

function harness(overrides: {
  limits?: Partial<BridgeLimits>
  readOnly?: boolean
  reciprocity?: EcosystemBridgeDeps['reciprocity']
  audit?: BridgeAuditSink
} = {}) {
  const audit: BridgeAuditEntry[] = []
  const assets = {
    stat: vi.fn<BridgeAssetsPort['stat']>(async () => ({ sha256: SHA, size: 1000, name: 'demo.bin' })),
    download: vi.fn<BridgeAssetsPort['download']>(async () => ({ size: 1000 })),
    publish: vi.fn<BridgeAssetsPort['publish']>(async input => ({ recordKey: `asset:${input.dataset}` })),
  }
  const p2p = {
    searchAssets: vi.fn<BridgeP2PPort['searchAssets']>(async () => [
      { sha256: SHA, size: 10, name: 'a' },
      { sha256: 'b'.repeat(64), size: 20, name: 'b' },
      { sha256: 'c'.repeat(64), size: 30, name: 'c' },
    ]),
    createRoom: vi.fn<BridgeP2PPort['createRoom']>(async () => ({ sessionId: 'session-create' })),
    joinRoom: vi.fn<BridgeP2PPort['joinRoom']>(async () => ({ sessionId: 'session-join' })),
    closeRoom: vi.fn<BridgeP2PPort['closeRoom']>(async () => undefined),
  }
  const tickets = {
    issue: vi.fn<BridgeTicketPort['issue']>(() => 'ticket-1'),
    verify: vi.fn<BridgeTicketPort['verify']>(async () => ({ ok: true })),
  }
  const require = vi.fn(async () => undefined)
  const ledger = { appState: vi.fn<BridgeLedgerPort['appState']>(() => ({ readOnly: overrides.readOnly === true })) }
  const onRevokeApp = vi.fn<NonNullable<BridgeRevokeHooks['onRevokeApp']>>(async () => undefined)
  const bridge = new EcosystemBridge(
    {
      assets,
      p2p,
      tickets,
      reciprocity: overrides.reciprocity ?? { require },
      audit: overrides.audit ?? { record: (entry: BridgeAuditEntry) => { audit.push(entry) } },
      ledger,
      hooks: { onRevokeApp },
    },
    { now: () => T0, ...(overrides.limits ? { limits: overrides.limits } : {}) },
  )
  return { bridge, audit, assets, p2p, tickets, require, ledger, onRevokeApp }
}

type Harness = ReturnType<typeof harness>

function lastAudit(harnessRef: Harness): BridgeAuditEntry {
  const entry = harnessRef.audit[harnessRef.audit.length - 1]
  if (!entry) throw new Error('no audit entry recorded')
  return entry
}

describe('ecosystem bridge: whitelist and identity', () => {
  it('exposes exactly the six allowed methods', () => {
    expect(BRIDGE_METHODS).toEqual(['readAssets', 'searchAssets', 'publishAsset', 'download', 'rooms.create', 'rooms.join'])
  })

  it('rejects key-reading and non-whitelisted methods without touching deps', async () => {
    const h = harness()
    for (const method of ['readKeys', 'node.sign', 'getNodeKey', 'tickets.issue', 'p2p.raw', 'downloadAll']) {
      const failure = await h.bridge.call(APP, method, {}).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(BridgeError)
      expect((failure as BridgeError).code).toBe('BRIDGE_METHOD_FORBIDDEN')
      expect(lastAudit(h)).toMatchObject({ appId: APP, method, result: 'denied', code: 'BRIDGE_METHOD_FORBIDDEN' })
    }
    expect(h.assets.stat).not.toHaveBeenCalled()
    expect(h.p2p.searchAssets).not.toHaveBeenCalled()
  })

  it('rejects a malformed app id', async () => {
    const h = harness()
    const failure = await h.bridge.call('demo', 'readAssets', { sha256: SHA }).catch((error: unknown) => error)
    expect((failure as BridgeError).code).toBe('BRIDGE_INVALID_ARGUMENT')
    expect(lastAudit(h)).toMatchObject({ appId: 'demo', result: 'denied', code: 'BRIDGE_INVALID_ARGUMENT' })
  })

  it('reads asset metadata and audits the success', async () => {
    const h = harness()
    const result = await h.bridge.readAssets(APP, { sha256: SHA.toUpperCase() })
    expect(result.asset).toMatchObject({ sha256: SHA, size: 1000 })
    expect(h.assets.stat).toHaveBeenCalledWith(SHA)
    expect(lastAudit(h)).toEqual({ at: T0, appId: APP, method: 'readAssets', bytes: 0, result: 'ok', code: null })
  })

  it('rejects malformed arguments and oversized search limits', async () => {
    const h = harness()
    await expect(h.bridge.call(APP, 'readAssets', null)).rejects.toMatchObject({ code: 'BRIDGE_INVALID_ARGUMENT' })
    await expect(h.bridge.call(APP, 'readAssets', { sha256: 'xyz' })).rejects.toMatchObject({ code: 'BRIDGE_INVALID_ARGUMENT' })
    await expect(h.bridge.searchAssets(APP, { keyword: '' })).rejects.toMatchObject({ code: 'BRIDGE_INVALID_ARGUMENT' })
    await expect(h.bridge.searchAssets(APP, { keyword: 'k', limit: 999 })).rejects.toMatchObject({ code: 'BRIDGE_INVALID_ARGUMENT' })
    expect(h.p2p.searchAssets).not.toHaveBeenCalled()
  })

  it('caps search results at the requested limit', async () => {
    const h = harness()
    const result = await h.bridge.searchAssets(APP, { keyword: ' demo ', limit: 2 })
    expect(result.hits).toHaveLength(2)
    expect(h.p2p.searchAssets).toHaveBeenCalledWith('demo', 2)
  })
})

describe('ecosystem bridge: namespace and size enforcement', () => {
  it('forces the app namespace on publish and rejects a foreign namespace', async () => {
    const h = harness()
    const result = await h.bridge.publishAsset(APP, { name: 'map.bin', sha256: SHA, size: 2048 })
    expect(result.dataset).toBe(`app:${APP}/asset/${SHA}`)
    expect(h.assets.publish).toHaveBeenCalledWith({ dataset: `app:${APP}/asset/${SHA}`, sha256: SHA, size: 2048, name: 'map.bin' })
    const failure = await h.bridge.publishAsset(APP, { name: 'map.bin', sha256: SHA, size: 2048, namespace: `app:${OTHER}` }).catch((error: unknown) => error)
    expect((failure as BridgeError).code).toBe('BRIDGE_NAMESPACE')
    expect(h.assets.publish).toHaveBeenCalledTimes(1)
  })

  it('rejects assets over the size limit and record metadata over 32KB', async () => {
    const h = harness({ limits: { maxAssetBytes: 1024, maxRecordBytes: 16 } })
    await expect(h.bridge.publishAsset(APP, { name: 'big.bin', sha256: SHA, size: 2048 })).rejects.toMatchObject({ code: 'BRIDGE_TOO_LARGE' })
    await expect(h.bridge.publishAsset(APP, { name: 'a.bin', sha256: SHA, size: 512 })).rejects.toMatchObject({ code: 'BRIDGE_TOO_LARGE' })
    expect(h.assets.publish).not.toHaveBeenCalled()
  })

  it('rejects asset names that could escape the namespace', async () => {
    const h = harness()
    await expect(h.bridge.publishAsset(APP, { name: '../escape', sha256: SHA, size: 1 })).rejects.toMatchObject({ code: 'BRIDGE_INVALID_ARGUMENT' })
    await expect(h.bridge.publishAsset(APP, { name: 'a/b', sha256: SHA, size: 1 })).rejects.toMatchObject({ code: 'BRIDGE_INVALID_ARGUMENT' })
  })
})

describe('ecosystem bridge: quotas and rate limits', () => {
  it('limits publish records per day', async () => {
    const h = harness({ limits: { publishRecordsPerDay: 1 } })
    await h.bridge.publishAsset(APP, { name: 'a.bin', sha256: SHA, size: 1 })
    await expect(h.bridge.publishAsset(APP, { name: 'b.bin', sha256: SHA, size: 1 })).rejects.toMatchObject({ code: 'BRIDGE_QUOTA_EXCEEDED' })
  })

  it('limits download bytes per day', async () => {
    const h = harness({ limits: { downloadBytesPerDay: 1500 } })
    await h.bridge.download(APP, { sha256: SHA })
    await expect(h.bridge.download(APP, { sha256: SHA })).rejects.toMatchObject({ code: 'BRIDGE_QUOTA_EXCEEDED' })
    expect(h.assets.download).toHaveBeenCalledTimes(1)
    expect(lastAudit(h)).toMatchObject({ method: 'download', bytes: 0, result: 'denied', code: 'BRIDGE_QUOTA_EXCEEDED' })
  })

  it('rejects downloads above the single-asset limit and missing assets', async () => {
    const h = harness({ limits: { maxDownloadBytes: 500 } })
    await expect(h.bridge.download(APP, { sha256: SHA })).rejects.toMatchObject({ code: 'BRIDGE_TOO_LARGE' })
    h.assets.stat.mockResolvedValueOnce(null)
    await expect(h.bridge.download(APP, { sha256: SHA })).rejects.toMatchObject({ code: 'BRIDGE_ASSET_NOT_FOUND' })
  })

  it('rate limits per app and charges denied calls too', async () => {
    const h = harness({ limits: { callsPerMinute: 2 } })
    await h.bridge.readAssets(APP, { sha256: SHA })
    await h.bridge.readAssets(APP, { sha256: SHA })
    await expect(h.bridge.readAssets(APP, { sha256: SHA })).rejects.toMatchObject({ code: 'BRIDGE_RATE_LIMITED' })
    await expect(h.bridge.readAssets(APP, { sha256: SHA })).rejects.toMatchObject({ code: 'BRIDGE_RATE_LIMITED' })
    expect(lastAudit(h)).toMatchObject({ result: 'denied', code: 'BRIDGE_RATE_LIMITED' })
  })

  it('records successful download bytes in the audit row', async () => {
    const h = harness()
    const result = await h.bridge.download(APP, { sha256: SHA })
    expect(result).toEqual({ sha256: SHA, size: 1000 })
    expect(lastAudit(h)).toMatchObject({ method: 'download', bytes: 1000, result: 'ok' })
  })
})

describe('ecosystem bridge: reciprocity and app read-only', () => {
  it('propagates P2P_RECIPROCITY_REQUIRED from a disabled node and audits it', async () => {
    const reciprocity = new ReciprocityService({
      probes: { listening: () => true, dhtPeers: () => 1, relayReady: () => true, seedingCount: () => 1, diskWatermark: () => 0.1 },
      now: () => T0,
    })
    const h = harness({ reciprocity })
    const failure = await h.bridge.download(APP, { sha256: SHA }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ReciprocityRequiredError)
    expect((failure as ReciprocityRequiredError).code).toBe('P2P_RECIPROCITY_REQUIRED')
    expect(lastAudit(h)).toMatchObject({ method: 'download', result: 'denied', code: 'P2P_RECIPROCITY_REQUIRED' })
    expect(h.assets.download).not.toHaveBeenCalled()
  })

  it('requires reciprocity for rooms and passes the room scope', async () => {
    const h = harness()
    await h.bridge.createRoom(APP, { roomId: 'r1' })
    expect(h.require).toHaveBeenCalledWith('room')
    await h.bridge.download(APP, { sha256: SHA })
    expect(h.require).toHaveBeenCalledWith('download')
  })

  it('keeps browsing allowed but denies downloads and rooms for read-only apps', async () => {
    const h = harness({ readOnly: true })
    await expect(h.bridge.searchAssets(APP, { keyword: 'demo' })).resolves.toBeDefined()
    await expect(h.bridge.readAssets(APP, { sha256: SHA })).resolves.toBeDefined()
    await expect(h.bridge.download(APP, { sha256: SHA })).rejects.toMatchObject({ code: 'BRIDGE_APP_READ_ONLY' })
    await expect(h.bridge.createRoom(APP, { roomId: 'r1' })).rejects.toMatchObject({ code: 'BRIDGE_APP_READ_ONLY' })
    expect(h.assets.download).not.toHaveBeenCalled()
    expect(h.p2p.createRoom).not.toHaveBeenCalled()
  })
})

describe('ecosystem bridge: rooms and tickets', () => {
  it('creates a room with a ticket scoped to the app namespace', async () => {
    const h = harness()
    const result = await h.bridge.createRoom(APP, { roomId: 'r1', maxSeats: 4 })
    expect(result).toEqual({
      roomId: 'r1',
      namespace: roomNamespace(APP, 'r1'),
      sessionId: 'session-create',
      ticket: 'ticket-1',
      expiresAt: T0 + 300_000,
    })
    expect(h.tickets.issue).toHaveBeenCalledWith('room', `app:${APP}/room:r1`, 300)
    expect(h.p2p.createRoom).toHaveBeenCalledWith({ namespace: `app:${APP}/room:r1`, roomId: 'r1', maxSeats: 4 })
    expect(h.bridge.sessions(APP)).toHaveLength(1)
  })

  it('joins only with a ticket valid for this app and room', async () => {
    const h = harness()
    const joined = await h.bridge.joinRoom(APP, { roomId: 'r1', ticket: 'ticket-ok' })
    expect(joined.sessionId).toBe('session-join')
    expect(h.tickets.verify).toHaveBeenCalledWith('ticket-ok', 'room', `app:${APP}/room:r1`)
    h.tickets.verify.mockResolvedValueOnce({ ok: false, code: 'TARGET' })
    await expect(h.bridge.joinRoom(APP, { roomId: 'r2', ticket: 'ticket-bad' })).rejects.toMatchObject({ code: 'BRIDGE_SCOPE' })
    expect(h.p2p.joinRoom).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid room ids, seats and tickets', async () => {
    const h = harness()
    await expect(h.bridge.createRoom(APP, { roomId: '../r1' })).rejects.toMatchObject({ code: 'BRIDGE_INVALID_ARGUMENT' })
    await expect(h.bridge.createRoom(APP, { roomId: 'r1', maxSeats: 99 })).rejects.toMatchObject({ code: 'BRIDGE_INVALID_ARGUMENT' })
    await expect(h.bridge.joinRoom(APP, { roomId: 'r1', ticket: '' })).rejects.toMatchObject({ code: 'BRIDGE_INVALID_ARGUMENT' })
    await expect(h.bridge.joinRoom(APP, { roomId: 'r1', ticket: 'x'.repeat(4097) })).rejects.toMatchObject({ code: 'BRIDGE_INVALID_ARGUMENT' })
  })
})

describe('ecosystem bridge: kill switch and revocation', () => {
  it('denies every third-party call while the kill switch is on', async () => {
    const h = harness()
    h.bridge.setKillSwitch(true)
    expect(h.bridge.killSwitch).toBe(true)
    for (const method of BRIDGE_METHODS) {
      await expect(h.bridge.call(APP, method, {})).rejects.toMatchObject({ code: 'BRIDGE_KILL_SWITCH' })
    }
    expect(h.assets.stat).not.toHaveBeenCalled()
    expect(h.assets.download).not.toHaveBeenCalled()
    expect(h.p2p.createRoom).not.toHaveBeenCalled()
    h.bridge.setKillSwitch(false)
    await expect(h.bridge.readAssets(APP, { sha256: SHA })).resolves.toBeDefined()
  })

  it('revokes one app only, closing its sessions and calling the host hook', async () => {
    const h = harness()
    await h.bridge.createRoom(APP, { roomId: 'r1' })
    await h.bridge.revokeApp(APP)
    expect(h.p2p.closeRoom).toHaveBeenCalledWith('session-create')
    expect(h.bridge.sessions(APP)).toHaveLength(0)
    expect(h.onRevokeApp).toHaveBeenCalledWith(APP, { sessions: ['session-create'] })
    expect(h.bridge.isRevoked(APP)).toBe(true)
    expect(lastAudit(h).method).toBe('system.revokeApp')
    await expect(h.bridge.readAssets(APP, { sha256: SHA })).rejects.toMatchObject({ code: 'BRIDGE_APP_REVOKED' })
    await expect(h.bridge.readAssets(OTHER, { sha256: SHA })).resolves.toBeDefined()
  })

  it('keeps revocation working when closing a room fails', async () => {
    const h = harness()
    await h.bridge.createRoom(APP, { roomId: 'r1' })
    h.p2p.closeRoom.mockRejectedValueOnce(new Error('already closed'))
    await h.bridge.revokeApp(APP)
    expect(h.bridge.sessions(APP)).toHaveLength(0)
  })

  it('rejects revoking a malformed app id', async () => {
    const h = harness()
    await expect(h.bridge.revokeApp('demo')).rejects.toMatchObject({ code: 'BRIDGE_INVALID_ARGUMENT' })
  })
})

describe('ecosystem bridge: failure containment', () => {
  it('wraps upstream failures as BRIDGE_UPSTREAM and audits them as errors', async () => {
    const h = harness()
    h.assets.stat.mockRejectedValueOnce(new Error('disk offline'))
    const failure = await h.bridge.readAssets(APP, { sha256: SHA }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(BridgeError)
    expect((failure as BridgeError).code).toBe('BRIDGE_UPSTREAM')
    expect(lastAudit(h)).toMatchObject({ result: 'error', code: 'BRIDGE_UPSTREAM' })
  })

  it('rejects a download result without a byte count', async () => {
    const h = harness()
    h.assets.download.mockResolvedValueOnce({ size: Number.NaN })
    await expect(h.bridge.download(APP, { sha256: SHA })).rejects.toMatchObject({ code: 'BRIDGE_UPSTREAM' })
  })

  it('does not let a failing audit sink break allowed calls', async () => {
    const h = harness({ audit: { record: () => { throw new Error('audit disk full') } } })
    await expect(h.bridge.readAssets(APP, { sha256: SHA })).resolves.toBeDefined()
  })
})

describe('ecosystem bridge: defaults and session views', () => {
  it('constructs through the factory with default limits and clock', async () => {
    const deps = {
      assets: {
        stat: async () => ({ sha256: SHA, size: 1, name: 'a' }),
        download: async () => ({ size: 1 }),
        publish: async () => ({ recordKey: 'asset:app:app_demo/asset/x' }),
      },
      p2p: {
        searchAssets: async () => [],
        createRoom: async () => ({ sessionId: 's' }),
        joinRoom: async () => ({ sessionId: 's' }),
        closeRoom: async () => undefined,
      },
      tickets: { issue: () => 't', verify: async () => ({ ok: true }) },
      reciprocity: { require: async () => undefined },
      audit: { record: () => undefined },
    }
    const bridge = createEcosystemBridge(deps)
    await expect(bridge.readAssets(APP, { sha256: SHA })).resolves.toBeDefined()
    expect(bridge.killSwitch).toBe(false)
  })

  it('lists sessions across all apps when no app id is given', async () => {
    const h = harness()
    await h.bridge.createRoom(APP, { roomId: 'r1' })
    await h.bridge.createRoom(OTHER, { roomId: 'r2' })
    expect(h.bridge.sessions(APP)).toHaveLength(1)
    expect(h.bridge.sessions()).toHaveLength(2)
  })

  it('rejects non-string app ids and methods', async () => {
    const h = harness()
    await expect(h.bridge.call(42 as unknown as string, 'readAssets', { sha256: SHA })).rejects.toMatchObject({ code: 'BRIDGE_INVALID_ARGUMENT' })
    await expect(h.bridge.call(APP, 42 as unknown as string, {})).rejects.toMatchObject({ code: 'BRIDGE_METHOD_FORBIDDEN' })
    expect(lastAudit(h)).toMatchObject({ method: '', result: 'denied', code: 'BRIDGE_METHOD_FORBIDDEN' })
  })

  it('rejects search results that are not an array and ticket verdicts without a code', async () => {
    const h = harness()
    h.p2p.searchAssets.mockResolvedValueOnce(null as unknown as never)
    await expect(h.bridge.searchAssets(APP, { keyword: 'demo' })).rejects.toMatchObject({ code: 'BRIDGE_UPSTREAM' })
    h.tickets.verify.mockResolvedValueOnce({ ok: false })
    await expect(h.bridge.joinRoom(APP, { roomId: 'r1', ticket: 't' })).rejects.toThrow('unknown')
  })

  it('limits publish bytes per day independently of the record count', async () => {
    const h = harness({ limits: { publishBytesPerDay: 1 } })
    await expect(h.bridge.publishAsset(APP, { name: 'a.bin', sha256: SHA, size: 1 })).rejects.toMatchObject({ code: 'BRIDGE_QUOTA_EXCEEDED' })
    expect(h.assets.publish).not.toHaveBeenCalled()
  })

  it('allows downloads without an injected ledger or revoke hooks', async () => {
    const deps = {
      assets: {
        stat: async () => ({ sha256: SHA, size: 10, name: 'a' }),
        download: async () => ({ size: 10 }),
        publish: async () => ({ recordKey: 'asset:x' }),
      },
      p2p: {
        searchAssets: async () => [],
        createRoom: async () => ({ sessionId: 's' }),
        joinRoom: async () => ({ sessionId: 's' }),
        closeRoom: async () => undefined,
      },
      tickets: { issue: () => 't', verify: async () => ({ ok: true }) },
      reciprocity: { require: async () => undefined },
      audit: { record: () => undefined },
    }
    const bridge = createEcosystemBridge(deps)
    await expect(bridge.download(APP, { sha256: SHA })).resolves.toEqual({ sha256: SHA, size: 10 })
  })
})

describe('ecosystem bridge: revocation and upstream edges', () => {
  it('revokes an app that never opened a room', async () => {
    const h = harness()
    await h.bridge.revokeApp(OTHER)
    expect(h.bridge.sessions(OTHER)).toHaveLength(0)
    expect(h.onRevokeApp).toHaveBeenCalledWith(OTHER, { sessions: [] })
  })

  it('wraps non-Error upstream failures with their text', async () => {
    const h = harness()
    h.assets.stat.mockRejectedValueOnce('boom')
    const failure = await h.bridge.readAssets(APP, { sha256: SHA }).catch((error: unknown) => error)
    expect((failure as BridgeError).code).toBe('BRIDGE_UPSTREAM')
    expect((failure as BridgeError).message).toContain('boom')
  })
})
