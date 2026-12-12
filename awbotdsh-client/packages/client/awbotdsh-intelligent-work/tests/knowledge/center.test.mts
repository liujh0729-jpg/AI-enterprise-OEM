import assert from 'node:assert/strict'
import test from 'node:test'
import { KnowledgeCenter, LocalP2PAdapter } from '../../src/knowledge/center.ts'

function fixture() {
  const imported = []
  const entries = new Map([
    ['e1', { id: 'e1', title: '本地甲', type: 'note', tags: ['t'], project: 'p', body: 'body-1', updatedAt: '2026-01-01T00:00:00.000Z', archived: false }],
    ['e2', { id: 'e2', title: '本地乙', type: 'method', tags: [], project: 'p', body: 'body-2', updatedAt: '2026-01-02T00:00:00.000Z', archived: false }],
  ])
  const service = {
    store: { entries, local: (...parts) => parts.join('/') },
    importExternal: async (inputs, options) => {
      imported.push({ inputs, options })
      return { added: inputs.length, skipped: 0, entryIds: inputs.map((_, index) => 'new-' + index) }
    },
  }
  const pages = [{ id: 9, title: '内部页', status: 'PUBLISHED' }]
  const written = []
  const online = {
    status: (spaces) => ({ connected: true, spaces }),
    listSpaces: async () => [{ id: 1, name: '组织空间', visibility: 'ORG', ownerUserId: 'u1', pageCount: 1, description: '', updatedAt: '' }],
    serviceManifest: async () => ({ topics: [{ id: 1, name: '主题', systems: [{ id: 2, name: '体系', items: [{ id: 3, title: '平台文件', fileName: 'a.md', fileSize: 7, description: '' }] }] }] }),
    platformFile: async () => Buffer.from('# hello'),
    listPages: async () => ({ list: pages }),
    readPage: async (id) => ({ id, title: '内部页', body: 'internal body' }),
    writePage: async (body) => { written.push(body); return { id: 99, title: body.title } },
    me: async () => ({ userId: 'u1', identities: ['ENTERPRISE_USER'], enterprise: { id: 1 } }),
    createSpace: async (body) => ({ id: 7, ...body }),
  }
  const published = []
  const p2p = {
    status: async () => ({ connected: true, peerId: 'peer-1' }),
    catalog: async () => ({ packs: [{ pack_id: 'p1', title: '行业包' }] }),
    publish: async (pack) => { published.push(pack); return { packId: 'p1', entries: pack.entries.length } },
    fetchPack: async () => ({ title: '行业包', entries: [{ id: 'x1', title: '行业知识', body: 'industry body', tags: ['i'] }] }),
  }
  const participated = { value: true }
  const participation = { read: () => ({ contributed: participated.value }), set: async (value) => { participated.value = value } }
  return { center: new KnowledgeCenter(service, online, p2p, null, participation), imported, written, published, participated }
}

test('知识中心：平台知识同步导入本地', async () => {
  const { center, imported } = fixture()
  const result = await center.syncPlatform()
  assert.equal(result.downloaded, 1)
  assert.equal(result.files, 1)
  assert.equal(imported.length, 1)
  assert.equal(imported[0].inputs[0].sourceRef, 'platform:item:3:a.md')
  assert.match(imported[0].inputs[0].body, /hello/)
})

test('知识中心：我的知识库同步与部分分享', async () => {
  const { center, imported, written } = fixture()
  const spaces = await center.mySpaces()
  assert.deepEqual(spaces.map((space) => space.id), [1])
  assert.equal(spaces[0].visibility, 'ORG')
  const synced = await center.syncMine()
  assert.equal(synced.pages, 1)
  assert.equal(imported.length, 1)
  const shared = await center.shareToCloud({ spaceId: 1, entryIds: ['e1'] })
  assert.equal(shared.shared, 1)
  assert.equal(written[0].spaceId, 1)
  assert.equal(written[0].frontmatter.entryId, 'e1')
})

test('知识中心：行业包发布与下载走 bigdata 适配层', async () => {
  const { center, imported, published } = fixture()
  const catalog = await center.industryCatalog()
  assert.equal(catalog.packs[0].pack_id, 'p1')
  const result = await center.publishIndustry({ entryIds: ['e1', 'e2'], title: '我的知识包', industry: 'AI', visibility: 'PUBLIC', legalConfirm: true })
  assert.equal(result.entries, 2)
  assert.equal(published[0].entries.length, 2)
  const downloaded = await center.downloadIndustry({ packId: 'p1' })
  assert.equal(downloaded.packId, 'p1')
  assert.equal(imported.length, 1)
  assert.equal(imported[0].inputs[0].sourceRef, 'p2p:p1:x1')
})

test('知识中心：未同意参与时拒绝下载与发布，同意后放行', async () => {
  const { center, participated } = fixture()
  participated.value = false
  await assert.rejects(() => center.downloadIndustry({ packId: 'p1' }), /参与知识共享/)
  await assert.rejects(() => center.publishIndustry({ entryIds: ['e1'], title: 't', industry: 'AI', visibility: 'PUBLIC', legalConfirm: true }), /参与知识共享/)
  const state = await center.state()
  assert.equal(state.p2p.consented, false)
  await center.setParticipation(true)
  assert.equal((await center.state()).p2p.consented, true)
  await center.downloadIndustry({ packId: 'p1' })
})

function loggingFixture(fetchPack) {
  const { center: _center, imported: _imported } = fixture()
  const base = fixture()
  const records = []
  const service = {
    store: base.center.service.store,
    importExternal: async (inputs, options) => ({ added: inputs.length, skipped: 0, entryIds: [] }),
  }
  const p2p = { ...base.center.p2p, fetchPack }
  const participation = { read: () => ({ contributed: true }), set: async () => undefined }
  return { center: new KnowledgeCenter(service, base.center.online, p2p, { record: (input) => records.push(input) }, participation), records }
}

test('P2P 适配器：走本插件自己的 P2P 公共服务', async () => {
  const pack = { packId: 'kb-1', title: 'AI 政策', entries: [{ id: 'x', title: 't', body: 'b' }] }
  const p2p = {
    node: () => ({ peerId: 'peer-1', peers: 3 }),
    publishKnowledgePack: async (input) => ({ packId: input.packId, version: 2, stored: 4 }),
    findKnowledgePack: async () => pack,
    listKnowledgePacks: async () => [{ packId: 'kb-1', title: 'AI 政策', industry: 'AI', visibility: 'PUBLIC', entryCount: 1, version: 2, updatedAt: 1 }],
  }
  const adapter = new LocalP2PAdapter(() => p2p)
  const status = await adapter.status()
  assert.equal(status.connected, true)
  assert.equal(status.peerId, 'peer-1')
  const catalog = await adapter.catalog()
  assert.equal(catalog.packs[0].pack_id, 'kb-1')
  const published = await adapter.publish({ pack_id: 'kb-1', title: 'AI 政策', entries: [{ entry_id: 'x', title: 't', content: 'b' }] })
  assert.equal(published.version, 2)
  const fetched = await adapter.fetchPack('kb-1')
  assert.equal(fetched.entries[0].body, 'b')
  const offline = new LocalP2PAdapter(() => null)
  assert.equal((await offline.status()).connected, false)
  await assert.rejects(() => offline.fetchPack('kb-1'), /P2P 尚未启动/)
})

test('知识中心：导入交付写入大数据导入记录', async () => {
  const { center, records } = loggingFixture(async () => ({ revision: 3, entries: [{ id: 'x', title: 't', body: 'b' }] }))
  await center.downloadIndustry({ packId: 'p9' })
  assert.equal(records.length, 1)
  assert.equal(records[0].pack_id, 'p9')
  assert.equal(records[0].status, 'done')
  assert.equal(records[0].entries, 1)
})

test('知识中心：导入失败也记录原因且不吞掉错误', async () => {
  const { center, records } = loggingFixture(async () => { throw new Error('p2p down') })
  await assert.rejects(() => center.downloadIndustry({ packId: 'p10' }))
  assert.equal(records[0].status, 'failed')
  assert.match(records[0].error, /p2p down/)
})

