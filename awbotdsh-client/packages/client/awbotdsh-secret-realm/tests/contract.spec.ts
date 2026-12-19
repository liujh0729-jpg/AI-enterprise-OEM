import { describe, expect, it } from 'vitest'
import { MIN_ECOSYSTEM_API_VERSION, resolveEcosystem, type ContextLike } from '../src/contract.ts'

function healthy(): Record<string, unknown> {
  return {
    awbotdshP2P: {
      node: () => null,
      publish: async () => 0,
      find: async () => [],
      publishAsset: async () => ({ recordKey: '', stored: 0 }),
      findAssets: async () => [],
      searchAssets: async () => [],
      publishWorld: async () => ({ recordKey: 'world:x', stored: 0, version: 1 }),
      findWorld: async () => null,
      searchWorlds: async () => [],
      requireNetwork: async () => undefined,
    },
    awbotdshTickets: {
      issue: () => '',
      verify: async () => ({ ok: false, code: 'MALFORMED' }),
      revokeEpoch: () => 0,
    },
    awbotdshReciprocity: {
      status: async () => ({}),
      require: async () => ({}),
      requirePublic: async () => ({}),
      enable: async () => ({}),
    },
    awbotdshLedger: {
      record: async () => undefined,
      appState: () => ({}),
      summary: () => ({}),
    },
    awbotdshWorld: {
      available: true,
      status: () => ({}),
      home: async () => ({}),
      social: async () => ({}),
      open: async () => ({}),
      diagnose: () => ({}),
    },
    awbotdshEcosystemInfo: {
      version: MIN_ECOSYSTEM_API_VERSION,
      capabilities: ['p2p.records', 'p2p.assets', 'tickets', 'reciprocity', 'ledger', 'world.social', 'world.open', 'room.tickets'],
      panelIds: { world: 'awbotdsh-intelligent-ecosystem-world' },
    },
  }
}

function contextOf(services: Record<string, unknown>): ContextLike {
  return { get: (name: string) => services[name] }
}

describe('生态契约依赖', () => {
  it('服务齐备时解析成功', () => {
    const resolution = resolveEcosystem(contextOf(healthy()))
    expect(resolution.ok).toBe(true)
    if (resolution.ok) {
      expect(resolution.services.info.version).toBe(MIN_ECOSYSTEM_API_VERSION)
      expect(resolution.services.info.panelIds.world).toBe('awbotdsh-intelligent-ecosystem-world')
    }
  })

  it('缺少生态服务时返回阻塞问题', () => {
    const resolution = resolveEcosystem({ get: () => undefined })
    expect(resolution.ok).toBe(false)
    if (!resolution.ok) {
      expect(resolution.problem.code).toBe('ECOSYSTEM_REQUIRED')
      expect(resolution.problem.missing).toContain('awbotdshP2P')
      expect(resolution.problem.missing).toContain('awbotdshWorld')
    }
  })

  it('契约版本过低时降级运行：仍返回服务，只给提示', () => {
    const services = healthy()
    services.awbotdshEcosystemInfo = { version: 0, capabilities: [], panelIds: {} }
    const resolution = resolveEcosystem(contextOf(services))
    expect(resolution.ok).toBe(true)
    if (resolution.ok) {
      expect(resolution.services.info.version).toBe(0)
      expect(resolution.warnings.map(warning => warning.code)).toContain('ECOSYSTEM_INCOMPATIBLE')
      expect(resolution.warnings.some(warning => warning.message.includes('版本较低'))).toBe(true)
    }
  })

  it('缺少能力时降级运行：保留服务并提示缺哪项', () => {
    const services = healthy()
    services.awbotdshEcosystemInfo = { version: MIN_ECOSYSTEM_API_VERSION, capabilities: ['p2p.records', 'tickets'], panelIds: {} }
    const resolution = resolveEcosystem(contextOf(services))
    expect(resolution.ok).toBe(true)
    if (resolution.ok) {
      const missing = resolution.warnings.flatMap(warning => warning.missing)
      expect(missing).toContain('world.social')
    }
  })

  it('服务齐备且版本达标时没有提示', () => {
    const resolution = resolveEcosystem(contextOf(healthy()))
    expect(resolution.ok).toBe(true)
    if (resolution.ok) expect(resolution.warnings).toEqual([])
  })
})
