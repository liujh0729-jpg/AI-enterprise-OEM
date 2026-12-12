import { describe, expect, it } from 'vitest'
import { createP2PService } from '../src/p2p/service.ts'
import { makeDht, mirrorRecords } from './helpers/dht-harness.host.ts'

const SHA = 'a'.repeat(64)

function service(dht: ReturnType<typeof makeDht> | null) {
  return createP2PService({
    dht,
    identity: dht?.identity ?? null,
    ipv6Gate: async () => null,
    ipv4Available: async () => true,
    logger: { warn: () => undefined },
  })
}

describe('asset records over the public P2P service', () => {
  it('publishes a self-signed asset record and finds it from another node without any origin', async () => {
    const publisher = makeDht({ endpoint: 'http://[2001:db8::1]:47654' })
    const querier = makeDht({ endpoint: 'http://[2001:db8::2]:47654' })
    const published = await service(publisher).publishAsset({
      fileSha256: SHA, version: 2, size: 1024, pieces: 3, pieceSize: 512, endpoint: 'http://[2001:db8::1]:47654',
    })
    expect(published.recordKey).toBe(`asset:${SHA}`)
    mirrorRecords(publisher, querier)
    const found = await service(querier).findAssets(SHA)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ fileSha256: SHA, version: 2, pieces: 3, publisher: publisher.identity.peerId })
    expect(await service(querier).findAssets(SHA, 3)).toEqual([])
  })

  it('keeps the highest version per publisher and rejects malformed hashes', async () => {
    const node = makeDht({ endpoint: 'http://[2001:db8::3]:47654' })
    const svc = service(node)
    await svc.publishAsset({ fileSha256: SHA, version: 1, size: 10, pieces: 1, pieceSize: 10, endpoint: 'http://[2001:db8::3]:47654' })
    await svc.publishAsset({ fileSha256: SHA, version: 3, size: 10, pieces: 1, pieceSize: 10, endpoint: 'http://[2001:db8::3]:47654' })
    expect((await svc.findAssets(SHA))[0]).toMatchObject({ version: 3 })
    await expect(svc.publishAsset({ fileSha256: 'nope', version: 1, size: 1, pieces: 1, pieceSize: 1, endpoint: '' })).rejects.toThrow('文件哈希')
  })

  it('reports no assets when the DHT is not running', async () => {
    const svc = service(null)
    expect(await svc.findAssets(SHA)).toEqual([])
    expect(await svc.searchAssets('任何词')).toEqual([])
    await expect(svc.publishAsset({ fileSha256: SHA, version: 1, size: 1, pieces: 1, pieceSize: 1, endpoint: '' })).rejects.toThrow('P2P 尚未启动')
  })

  it('finds assets by keyword through the name index without an origin', async () => {
    const publisher = makeDht({ endpoint: 'http://[2001:db8::4]:47654' })
    const querier = makeDht({ endpoint: 'http://[2001:db8::5]:47654' })
    await service(publisher).publishAsset({
      fileSha256: SHA, version: 1, size: 2048, pieces: 2, pieceSize: 1024,
      endpoint: 'http://[2001:db8::4]:47654', name: '产品手册.pdf',
    })
    mirrorRecords(publisher, querier)
    const hits = await service(querier).searchAssets('手册')
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ fileSha256: SHA, name: '产品手册.pdf', matched: 1 })
    expect(await service(querier).searchAssets('不存在')).toEqual([])
  })

  it('publishes a knowledge pack, lists it by title index, and fetches it on another node', async () => {
    const publisher = makeDht({ endpoint: 'http://[2001:db8::6]:47654' })
    const querier = makeDht({ endpoint: 'http://[2001:db8::7]:47654' })
    const pack = { packId: 'kb-1', title: 'AI 政策', industry: 'AI', entries: [{ id: 'x', title: '条款', body: '正文' }] }
    const first = await service(publisher).publishKnowledgePack(pack)
    expect(first).toMatchObject({ packId: 'kb-1', version: 1 })
    const second = await service(publisher).publishKnowledgePack({ ...pack, entries: [{ id: 'x', title: '条款', body: '正文 v2' }] })
    expect(second.version).toBe(2)
    mirrorRecords(publisher, querier)
    const found = await service(querier).findKnowledgePack('kb-1')
    expect(found?.entries[0]).toMatchObject({ id: 'x', body: '正文 v2' })
    const listed = await service(querier).listKnowledgePacks()
    expect(listed.map((row) => row.packId)).toContain('kb-1')
    await expect(service(null).publishKnowledgePack(pack)).rejects.toThrow('P2P 尚未启动')
    expect(await service(null).findKnowledgePack('kb-1')).toBeNull()
  })
})
