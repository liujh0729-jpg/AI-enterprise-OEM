export const name = 'awbotdsh-ecosystem-stub'

export function apply(ctx) {
  const p2p = {
    node: () => ({ peerId: 'a'.repeat(40), publicKey: 'stub', listening: true, peers: 1 }),
    publish: async () => 0,
    find: async () => [],
    publishAsset: async () => ({ recordKey: 'asset:stub', stored: 0 }),
    findAssets: async () => [],
    searchAssets: async () => [],
    publishWorld: async () => ({ recordKey: 'world:stub', stored: 0, version: 1 }),
    findWorld: async () => null,
    searchWorlds: async () => [],
    requireNetwork: async () => undefined,
  }
  const tickets = {
    epoch: 0,
    issue: () => 'ticket',
    verify: async () => ({ ok: true, claims: {} }),
    revokeEpoch: () => 0,
  }
  const reciprocity = {
    status: async () => ({}),
    require: async () => ({}),
    requirePublic: async () => ({}),
    enable: async () => ({}),
  }
  const ledger = { record: async () => undefined, appState: () => ({}), summary: () => ({}) }
  const world = {
    available: true,
    status: () => ({}),
    home: async () => ({}),
    social: async () => ({}),
    open: async () => ({}),
    diagnose: async () => ({ baseUrl: 'http://[2001:db8::1]:17630' }),
  }
  const info = {
    version: 1,
    capabilities: ['p2p.records', 'p2p.assets', 'tickets', 'reciprocity', 'ledger', 'world.social', 'world.open', 'room.tickets'],
    panelIds: { world: 'awbotdsh-intelligent-ecosystem-world', appCenter: 'awbotdsh-intelligent-ecosystem-appcenter' },
  }
  for (const [name, value] of Object.entries({ awbotdshP2P: p2p, awbotdshTickets: tickets, awbotdshReciprocity: reciprocity, awbotdshLedger: ledger, awbotdshWorld: world, awbotdshEcosystemInfo: info })) {
    ctx.effect(() => ctx.provide(name, value))
  }
}
