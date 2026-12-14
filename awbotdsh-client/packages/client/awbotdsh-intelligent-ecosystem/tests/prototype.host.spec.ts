import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { importAxureRp } from '../src/daily/prototype/importer.ts'
import { PrototypeService } from '../src/daily/prototype/service.ts'
import type { PrototypeOp } from '../src/daily/prototype/types.ts'
import { normalizeDoc } from '../src/daily/prototype/validate.ts'

const roots: string[] = []

async function service(): Promise<PrototypeService> {
  const root = await mkdtemp(join(tmpdir(), 'awbotdsh-prototype-'))
  roots.push(root)
  const svc = new PrototypeService({ root })
  await svc.init()
  return svc
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

const axureFixture = new URL('./fixtures/prototype/basics.rp', import.meta.url)

describe('Axure .rp import', () => {
  // 二进制训练样本不在源码快照中；没有夹具时显式跳过，避免把缺失夹具报成解析回归。
  it.skipIf(!existsSync(axureFixture))('reads pages, widgets, panels, assets and interactions from the training sample', async () => {
    const bytes = await readFile(axureFixture)
    const result = importAxureRp(new Uint8Array(bytes), 'Prototyping Basics.rp')
    expect(result.doc.pages.length).toBe(1)
    expect(result.doc.pages[0]?.nodes.length).toBeGreaterThan(100)
    expect(result.doc.importReport?.counts.panels).toBe(2)
    expect(result.doc.importReport?.counts.panelStates).toBe(5)
    expect(result.doc.importReport?.counts.interactions).toBeGreaterThan(0)
    expect(result.assets.size).toBeGreaterThan(0)
    expect(result.doc.source?.axureVersion).toBe(11)
    expect(result.doc.pages[0]?.nodes.some(node => node.type === 'panel')).toBe(true)
    expect(result.doc.pages[0]?.nodes.some(node => node.type === 'image' && node.assetId)).toBe(true)
  })
})

describe('prototype service', () => {
  it('creates, edits, patches and exports with revision protection', async () => {
    const svc = await service()
    const created = await svc.create({ title: 'Demo' })
    const pageId = created.pages[0]!.id
    const op: PrototypeOp = {
      op: 'addNode',
      pageId,
      node: { id: 'n1', type: 'rect', x: 10, y: 20, w: 120, h: 40, text: 'Hello' },
    }
    const edited = await svc.apply(created.id, [op], created.revision)
    expect(edited.pages[0]?.nodes[0]?.text).toBe('Hello')

    const patched = await svc.textPatch(created.id, [{ nodeId: 'n1', text: 'World' }], edited.revision)
    expect(patched.pages[0]?.nodes[0]?.text).toBe('World')

    const markdown = await svc.export(created.id, 'md', {})
    expect(String(markdown.body)).toContain('World')
    const html = await svc.export(created.id, 'html', {})
    expect(String(html.body)).toContain('World')
    const svg = await svc.export(created.id, 'svg', {})
    expect(String(svg.body)).toContain('<svg')

    await expect(svc.update(created.id, { title: 'Other', expectedRevision: 1 }))
      .rejects.toMatchObject({ code: 'revision_conflict' })
  })

  it('rejects duplicate node ids in JSON source', () => {
    expect(() => normalizeDoc({
      version: 1,
      title: 'x',
      pages: [{
        id: 'p1',
        name: 'P',
        width: 100,
        height: 100,
        nodes: [
          { id: 'n1', type: 'rect', x: 0, y: 0, w: 10, h: 10 },
          { id: 'n1', type: 'rect', x: 20, y: 20, w: 10, h: 10 },
        ],
      }],
    }, { id: 'doc' })).toThrow(/ID 重复/u)
  })
})
