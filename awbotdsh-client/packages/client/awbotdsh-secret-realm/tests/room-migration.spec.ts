import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createExpedition } from '../src/realm/engine.ts'
import { MIN_ECOSYSTEM_API_VERSION } from '../src/contract.ts'
import { realmDbFile } from '../src/settings.ts'
import { RealmStore } from '../src/store.ts'
import { RealmService } from '../src/service.ts'

const dirs: string[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

function ecosystem(): Record<string, unknown> {
  const node = { peerId: 'a'.repeat(40), publicKey: 'key', listening: true, peers: 1 }
  return {
    awbotdshP2P: {
      node: () => node,
      publish: async () => 0, find: async () => [], publishAsset: async () => ({}), findAssets: async () => [],
      searchAssets: async () => [],
      publishWorld: async () => ({ recordKey: 'world:x', stored: 1, version: 1 }), findWorld: async () => null, searchWorlds: async () => [],
      requireNetwork: async () => undefined,
    },
    awbotdshTickets: { epoch: 0, issue: () => 'ticket', verify: async () => ({ ok: true, claims: {} }), revokeEpoch: () => 0 },
    awbotdshReciprocity: { status: async () => ({}), require: async () => ({}), requirePublic: async () => ({}), enable: async () => ({}) },
    awbotdshLedger: { record: async () => undefined, appState: () => ({}), summary: () => ({}) },
    awbotdshWorld: {
      available: true, status: () => ({}), home: async () => ({}), social: async () => ({}),
      open: async () => ({}), diagnose: async () => ({ baseUrl: 'http://[2001:db8::1]:17630' }),
    },
    awbotdshEcosystemInfo: {
      version: MIN_ECOSYSTEM_API_VERSION,
      capabilities: ['p2p.records', 'p2p.assets', 'tickets', 'reciprocity', 'ledger', 'world.social', 'world.open', 'room.tickets'],
      panelIds: { world: 'awbotdsh-intelligent-ecosystem-world' },
    },
  }
}

describe('自动房主迁移', () => {
  it('房主不可达时用缓存状态接管并重开房', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'secret-realm-migration-'))
    dirs.push(dir)
    vi.stubEnv('DSH_HOME', dir)
    const state = createExpedition(42, 3, [{ id: 'char_qingluo', name: '青萝' }])
    const store = new RealmStore(realmDbFile())
    await store.saveRemoteRoom('room_old', 'http://[2001:db8::1]:17630', 'guest-token', JSON.stringify(state))
    store.close()
    vi.stubGlobal('fetch', async () => { throw new Error('host offline') })
    const services = ecosystem()
    const service = new RealmService({
      get: (name: string) => services[name],
      logger: { info: () => undefined, warn: () => undefined },
    })
    const outcome = await service.remoteRoomAct('room_old', state.nodes[0]!.choices[0]!.id)
    expect(outcome.migrated).toBe(true)
    expect(outcome.room?.roomId).not.toBe('room_old')
    expect(outcome.room?.state.id).toBe(state.id)
    service.dispose()
  })
})
