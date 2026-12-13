import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DISK_WATERMARK_LIMIT,
  ReciprocityRequiredError,
  ReciprocityService,
  createReciprocityService,
  type ReciprocityProbes,
  type ReciprocityScope,
  type ReciprocityServiceOptions,
  type ReciprocityStatus,
} from '../../src/core/reciprocity/service.ts'

const T0 = 1_700_000_000_000

interface ProbeState {
  listening: boolean
  peers: number
  relay: boolean
  seeding: number
  watermark: number
}

function readyState(): ProbeState {
  return { listening: true, peers: 3, relay: true, seeding: 2, watermark: 0.4 }
}

function probesOf(state: ProbeState): ReciprocityProbes {
  return {
    listening: () => state.listening,
    dhtPeers: () => state.peers,
    relayReady: () => state.relay,
    seedingCount: () => state.seeding,
    diskWatermark: () => state.watermark,
  }
}

function missing(status: ReciprocityStatus): string[] {
  return status.issues.map(issue => issue.code)
}

const dirs: string[] = []

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'awbotdsh-reciprocity-'))
  dirs.push(dir)
  return join(dir, 'reciprocity.json')
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

function service(state = readyState(), overrides: Partial<ReciprocityServiceOptions> = {}) {
  return new ReciprocityService({ probes: probesOf(state), now: () => T0, ...overrides })
}

describe('reciprocity service: disabled state', () => {
  it('reports disabled without probing and asks for the switch', async () => {
    const state = readyState()
    const check = vi.fn(() => true)
    const svc = new ReciprocityService({
      probes: { ...probesOf(state), listening: check },
      now: () => T0,
    })
    const status = await svc.status()
    expect(status.state).toBe('disabled')
    expect(status.ready).toBe(false)
    expect(status.consumptionAllowed).toBe(false)
    expect(status.fix).toBe('enable-p2p')
    expect(missing(status)).toEqual(['RECIPROCITY_DISABLED'])
    expect(check).not.toHaveBeenCalled()
  })

  it('throws P2P_RECIPROCITY_REQUIRED with the fix action from require()', async () => {
    const svc = service()
    const failure = await svc.require('download').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ReciprocityRequiredError)
    const required = failure as ReciprocityRequiredError
    expect(required.code).toBe('P2P_RECIPROCITY_REQUIRED')
    expect(required.scope).toBe('download')
    expect(required.fix).toBe('enable-p2p')
    expect(required.issues.map(issue => issue.code)).toEqual(['RECIPROCITY_DISABLED'])
  })

  it('rejects an unknown consumption scope', async () => {
    const svc = service()
    await expect(svc.require('teleport' as ReciprocityScope)).rejects.toThrow('未知消费类型')
  })
})

describe('reciprocity service: enable path', () => {
  it('becomes ready when all three dimensions are satisfied', async () => {
    const svc = service()
    const status = await svc.enable()
    expect(status.state).toBe('ready')
    expect(status.enabled).toBe(true)
    expect(status.ready).toBe(true)
    expect(status.consumptionAllowed).toBe(true)
    expect(status.issues).toEqual([])
    expect(status.fix).toBeNull()
    expect(status.dimensions.map(dimension => dimension.dimension)).toEqual(['storage', 'network', 'transport'])
    expect(status.dimensions.every(dimension => dimension.ok)).toBe(true)
    const granted = await svc.require('room')
    expect(granted.consumptionAllowed).toBe(true)
  })

  it('persists the switch atomically with owner-only permissions', async () => {
    const file = await tempFile()
    const svc = service(readyState(), { file })
    await svc.enable()
    const stored = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    expect(stored).toMatchObject({ version: 1, enabled: true, enabledAt: T0 })
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
    const reloaded = service(readyState(), { file })
    expect((await reloaded.status()).state).toBe('ready')
  })

  it('ignores a corrupted state file and stays disabled', async () => {
    const file = await tempFile()
    const svc = service(readyState(), { file })
    await svc.enable()
    await rm(file, { force: true })
    await writeFile(file, '{"version":1,"enabled":"yes"}', 'utf8')
    const reloaded = service(readyState(), { file })
    expect((await reloaded.status()).state).toBe('disabled')
  })

  it('runs the activation hook and records activation failure without throwing', async () => {
    const activate = vi.fn(async () => {
      throw new Error('dht join failed')
    })
    const state = readyState()
    const svc = new ReciprocityService({ probes: probesOf(state), now: () => T0, activation: { activate } })
    const status = await svc.enable()
    expect(activate).toHaveBeenCalledTimes(1)
    expect(status.activationError).toBe('dht join failed')
    // 探测仍全部通过时保持就绪，激活失败只作为诊断信息展示
    expect(status.ready).toBe(true)
    expect(missing(status)).toContain('ACTIVATION_FAILED')
  })

  it('disables again and calls the deactivation hook', async () => {
    const deactivate = vi.fn(async () => undefined)
    const state = readyState()
    const svc = new ReciprocityService({ probes: probesOf(state), now: () => T0, activation: { deactivate } })
    await svc.enable()
    const status = await svc.disable()
    expect(deactivate).toHaveBeenCalledTimes(1)
    expect(status.state).toBe('disabled')
    expect(status.ready).toBe(false)
    await expect(svc.require('live')).rejects.toBeInstanceOf(ReciprocityRequiredError)
  })

  it('does not block the switch when deactivation fails', async () => {
    const deactivate = vi.fn(async () => {
      throw new Error('relay close timeout')
    })
    const svc = new ReciprocityService({ probes: probesOf(readyState()), now: () => T0, activation: { deactivate } })
    await svc.enable()
    expect((await svc.disable()).state).toBe('disabled')
  })
})

describe('reciprocity service: partial readiness', () => {
  it('fails with only seeding enabled and names the single fix', async () => {
    const state = { ...readyState(), listening: false, peers: 0, relay: false }
    const status = await service(state).enable()
    expect(status.state).toBe('not-ready')
    expect(status.fix).toBe('network-repair')
    expect(missing(status)).toEqual(expect.arrayContaining(['NETWORK_UNREACHABLE', 'DHT_NO_PEERS', 'TRANSPORT_NOT_READY']))
    expect(status.dimensions.find(dimension => dimension.dimension === 'storage')?.ok).toBe(true)
  })

  it('fails with relay only (no seeding) and keeps storage as the fix', async () => {
    const state = { ...readyState(), seeding: 0 }
    const status = await service(state).enable()
    expect(status.ready).toBe(false)
    expect(status.fix).toBe('seed-public-content')
    expect(missing(status)).toContain('STORAGE_EMPTY')
    const storage = status.dimensions.find(dimension => dimension.dimension === 'storage')
    expect(storage?.ok).toBe(false)
    expect(storage?.probes).toEqual({ seedingCount: 0, diskWatermark: 0.4 })
  })

  it('treats a full disk as a storage blocker and prefers freeing space', async () => {
    const state = { ...readyState(), seeding: 0, watermark: DISK_WATERMARK_LIMIT }
    const status = await service(state).enable()
    expect(missing(status)).toEqual(expect.arrayContaining(['STORAGE_EMPTY', 'STORAGE_DISK_FULL']))
    expect(status.fix).toBe('free-disk-space')
  })

  it('fails when relay is not ready and offers retrying the relay', async () => {
    const state = { ...readyState(), relay: false }
    const svc = service(state)
    const status = await svc.enable()
    expect(status.fix).toBe('retry-relay')
    expect(status.dimensions.find(dimension => dimension.dimension === 'transport')?.ok).toBe(false)
    await expect(svc.require('market')).rejects.toBeInstanceOf(ReciprocityRequiredError)
  })

  it('turns probe exceptions into dimension failures instead of throwing', async () => {
    const state = readyState()
    const probes: ReciprocityProbes = {
      ...probesOf(state),
      listening: () => {
        throw new Error('ipv6 gate crashed')
      },
      dhtPeers: async () => Number.POSITIVE_INFINITY,
    }
    const svc = new ReciprocityService({ probes, now: () => T0 })
    const status = await svc.enable()
    expect(status.ready).toBe(false)
    expect(missing(status)).toEqual(expect.arrayContaining(['NETWORK_UNREACHABLE', 'PROBE_FAILED']))
  })
})

describe('reciprocity service: throttling and fairness', () => {
  it('degrades quotas on metered networks without reaching zero', async () => {
    const svc = new ReciprocityService({
      probes: probesOf(readyState()),
      environment: { meteredNetwork: () => true, powerSaver: () => true, batteryPercent: () => 15 },
      now: () => T0,
    })
    const status = await svc.enable()
    expect(status.throttles).toEqual(['metered-network', 'power-saver', 'low-battery'])
    expect(status.quotas.relayBytesPerSec).toBe(Math.round(512 * 1024 * 0.1))
    expect(status.quotas.relayConcurrency).toBeGreaterThanOrEqual(1)
    expect(status.ready).toBe(true)
  })

  it('keeps quotas positive on an aggressive environment', async () => {
    const svc = new ReciprocityService({
      probes: probesOf(readyState()),
      environment: { powerSaver: () => true },
      quotas: { relayBytesPerSec: 1, relayConcurrency: 1, seedingSlots: 1, downloadBytesPerDay: 1 },
      now: () => T0,
    })
    const status = await svc.enable()
    expect(status.quotas.relayBytesPerSec).toBe(1)
    expect(status.quotas.relayConcurrency).toBe(1)
    expect(status.quotas.seedingSlots).toBe(1)
    expect(status.quotas.downloadBytesPerDay).toBe(1)
  })

  it('blocks consumption when the ledger reports a read-only node', async () => {
    const svc = new ReciprocityService({
      probes: probesOf(readyState()),
      fairness: { nodeState: () => ({ readOnly: true }) },
      now: () => T0,
    })
    const status = await svc.enable()
    expect(status.ready).toBe(true)
    expect(status.consumptionAllowed).toBe(false)
    expect(status.fix).toBe('seed-public-content')
    expect(missing(status)).toContain('NODE_READ_ONLY')
    await expect(svc.require('app')).rejects.toBeInstanceOf(ReciprocityRequiredError)
  })

  it('ignores failing environment probes', async () => {
    const svc = new ReciprocityService({
      probes: probesOf(readyState()),
      environment: {
        meteredNetwork: () => {
          throw new Error('network manager unavailable')
        },
        batteryPercent: () => {
          throw new Error('battery unavailable')
        },
      },
      now: () => T0,
    })
    const status = await svc.enable()
    expect(status.throttles).toEqual([])
    expect(status.ready).toBe(true)
  })
})

describe('reciprocity service: state machine edges', () => {
  it('treats a second enable as a recheck of the same switch', async () => {
    const svc = service()
    const first = await svc.enable()
    const second = await svc.enable()
    expect(first.enabled).toBe(true)
    expect(second.state).toBe('ready')
  })

  it('restores an enabled state with a missing timestamp as null', async () => {
    const file = await tempFile()
    await writeFile(file, '{"version":1,"enabled":true,"enabledAt":"yesterday"}', 'utf8')
    const svc = service(readyState(), { file })
    expect((await svc.status()).state).toBe('ready')
  })

  it('records non-Error activation failures as text', async () => {
    const activation: { activate(): Promise<void> } = {
      activate: async () => {
        throw 'relay breaker open'
      },
    }
    const svc = new ReciprocityService({ probes: probesOf(readyState()), now: () => T0, activation })
    const status = await svc.enable()
    expect(status.activationError).toBe('relay breaker open')
  })

  it('deduplicates repeated probe failures and defaults the clock', async () => {
    const svc = createReciprocityService({
      probes: {
        listening: () => true,
        dhtPeers: () => 1,
        relayReady: () => true,
        seedingCount: () => {
          throw 'seed probe down'
        },
        diskWatermark: () => {
          throw 'disk probe down'
        },
      },
    })
    const status = await svc.enable()
    expect(status.issues.filter(issue => issue.code === 'PROBE_FAILED')).toHaveLength(1)
    expect(status.checkedAt).toBeGreaterThan(0)
  })

  it('keeps a stable single fix when several dimensions fail', async () => {
    const state = { listening: false, peers: 0, relay: false, seeding: 0, watermark: 0.99 }
    const status = await service(state).enable()
    expect(status.fix).toBe('network-repair')
    expect(status.missing).toEqual(expect.arrayContaining(['NETWORK_UNREACHABLE', 'DHT_NO_PEERS', 'STORAGE_EMPTY', 'STORAGE_DISK_FULL', 'TRANSPORT_NOT_READY']))
  })
})

describe('reciprocity service: enabling window', () => {
  it('reports the enabling state while activation is still running', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const svc = new ReciprocityService({ probes: probesOf(readyState()), now: () => T0, activation: { activate: () => gate } })
    const pending = svc.enable()
    const during = await svc.status()
    expect(during.state).toBe('enabling')
    expect(during.consumptionAllowed).toBe(true)
    release()
    expect((await pending).state).toBe('ready')
  })

  it('falls back to the generic message when the status carries no issue', () => {
    const bare: ReciprocityStatus = {
      state: 'not-ready',
      enabled: true,
      ready: false,
      consumptionAllowed: false,
      dimensions: [],
      issues: [],
      fix: null,
      missing: [],
      quotas: { relayBytesPerSec: 1, relayConcurrency: 1, seedingSlots: 1, downloadBytesPerDay: 1 },
      throttles: [],
      activationError: null,
      checkedAt: T0,
    }
    const error = new ReciprocityRequiredError('live', bare)
    expect(error.message).toBe('P2P 网络未开通（enable-p2p）')
    expect(error.fix).toBeNull()
  })
})

describe('reciprocity service: idempotent disable and disabled throttles', () => {
  it('disables an already disabled switch without running side effects', async () => {
    const deactivate = vi.fn(async () => undefined)
    const svc = new ReciprocityService({ probes: probesOf(readyState()), now: () => T0, activation: { deactivate } })
    expect((await svc.disable()).state).toBe('disabled')
    expect(deactivate).not.toHaveBeenCalled()
  })

  it('does not throttle when the environment reports a healthy state', async () => {
    const svc = new ReciprocityService({
      probes: probesOf(readyState()),
      environment: { meteredNetwork: () => false, powerSaver: () => false, batteryPercent: () => 90 },
      now: () => T0,
    })
    const status = await svc.enable()
    expect(status.throttles).toEqual([])
    expect(status.quotas.relayBytesPerSec).toBe(512 * 1024)
  })
})

describe('reciprocity service: public-only mode', () => {
  it('admits storage + network when only the relay dimension is missing', async () => {
    const svc = service({ ...readyState(), relay: false })
    const enabled = await svc.enable()
    expect(enabled.consumptionAllowed).toBe(false)
    expect(missing(enabled)).toContain('TRANSPORT_NOT_READY')
    await expect(svc.require('app')).rejects.toBeInstanceOf(ReciprocityRequiredError)
    const admitted = await svc.requirePublic('app')
    expect(admitted.enabled).toBe(true)
  })

  it('still refuses public mode when storage or network is missing', async () => {
    const noStorage = service({ ...readyState(), relay: false, seeding: 0 })
    await noStorage.enable()
    await expect(noStorage.requirePublic('app')).rejects.toBeInstanceOf(ReciprocityRequiredError)
    const noNetwork = service({ ...readyState(), relay: false, listening: false })
    await noNetwork.enable()
    await expect(noNetwork.requirePublic('app')).rejects.toBeInstanceOf(ReciprocityRequiredError)
  })
})
