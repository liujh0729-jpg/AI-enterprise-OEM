import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyOutline, serializeOutline } from '../src/daily/mindmap/outline.ts'
import { layoutSheet } from '../src/daily/mindmap/layout.ts'
import { toMarkdown } from '../src/daily/mindmap/markdown.ts'
import { pdfFromJpeg } from '../src/daily/mindmap/pdf.ts'
import { MindMapService } from '../src/daily/mindmap/service.ts'
import { renderSvg } from '../src/daily/mindmap/svg.ts'
import {
  MindMapError,
  type MindMapDoc,
} from '../src/daily/mindmap/types.ts'
import { newDoc, normalizeDoc, walkSheetNodes } from '../src/daily/mindmap/validate.ts'
import { exportXmind, importXmind } from '../src/daily/mindmap/xmind/adapter.ts'
import { readZip, writeZip } from '../src/daily/mindmap/xmind/zip.ts'

const tempDirs: string[] = []

/** 最小合法的 PNG 头部（IHDR），足够让服务按文件头识别类型并读出宽高。 */
function tinyPng(width: number, height: number): Buffer {
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  const size = Buffer.alloc(8)
  size.writeUInt32BE(width, 0)
  size.writeUInt32BE(height, 4)
  return Buffer.concat([header, size, Buffer.from([8, 6, 0, 0, 0])])
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

function sampleDoc(): MindMapDoc {
  const doc = newDoc('发布计划', 'logic-right')
  const outline = [
    '# 发布计划 {#root}',
    '- 调研 {#n1} [priority-1] [label:本周]',
    '  > 备注第一行',
    '  > 备注第二行',
    '  - 竞品 {#n2} [collapsed]',
    '- [设计](https://example.com/design) {#n3}',
  ].join('\n')
  return applyOutline(doc, outline)
}

describe('mind map outline', () => {
  it('round-trips ids, notes, markers and labels', () => {
    const doc = sampleDoc()
    const text = serializeOutline(doc)
    const again = applyOutline(doc, text)
    const a = again.sheets[0]?.root
    expect(a?.id).toBe('root')
    expect(a?.children?.[0]?.id).toBe('n1')
    expect(a?.children?.[0]?.note).toContain('备注第二行')
    expect(a?.children?.[0]?.markers).toEqual(['priority-1'])
    expect(a?.children?.[0]?.labels).toEqual(['本周'])
    expect(a?.children?.[1]?.href).toBe('https://example.com/design')
    expect(a?.children?.[0]?.children?.[0]?.collapsed).toBe(true)
  })

  it('rejects duplicate ids and indentation jumps', () => {
    const doc = newDoc('x')
    expect(() => applyOutline(doc, '# root {#a}\n- one {#a}')).toThrow(MindMapError)
    expect(() => applyOutline(doc, '# root\n    - bad')).toThrow(MindMapError)
  })

  it('preserves relationships when outlines do not mention them', () => {
    const doc = sampleDoc()
    const sheet = doc.sheets[0]
    if (!sheet) throw new Error('missing sheet')
    sheet.relationships = [{ id: 'r1', from: 'n1', to: 'n3', label: '输入' }]
    const next = applyOutline(doc, serializeOutline(doc))
    expect(next.sheets[0]?.relationships?.[0]?.id).toBe('r1')
  })
})

describe('mind map layout and svg', () => {
  it('lays out every structure without throwing', () => {
    const base = sampleDoc()
    for (const structure of ['mindmap', 'logic-left', 'org-down', 'org-up', 'tree-right', 'brace-right', 'timeline-vertical', 'timeline-horizontal', 'fishbone-left'] as const) {
      const doc = structuredClone(base)
      const sheet = doc.sheets[0]
      if (!sheet) throw new Error('missing sheet')
      sheet.structure = structure
      const layout = layoutSheet(sheet)
      expect(layout.nodes.length).toBeGreaterThan(0)
      expect(layout.width).toBeGreaterThan(0)
      expect(layout.height).toBeGreaterThan(0)
    }
  })

  it('renders escaped svg with node ids', () => {
    const doc = sampleDoc()
    const sheet = doc.sheets[0]
    if (!sheet) throw new Error('missing sheet')
    sheet.root.text = '<script>alert(1)</script>'
    const rendered = renderSvg(sheet, { interactive: true })
    expect(rendered.svg).toContain('&lt;script&gt;')
    expect(rendered.svg).toContain('data-id="root"')
    expect(rendered.svg).not.toContain('<script>alert')
  })

  it('exports markdown notes and labels', () => {
    const markdown = toMarkdown(sampleDoc(), { includeNotes: true, includeMeta: true })
    expect(markdown).toContain('# 发布计划')
    expect(markdown).toContain('[priority-1]')
    expect(markdown).toContain('`本周`')
    expect(markdown).toContain('> 备注第一行')
  })
})

describe('mind map xmind adapter', () => {
  function xmindFixture(): Uint8Array {
    const content = [{
      id: 'sheet-1',
      class: 'sheet',
      title: 'Fixture',
      rootTopic: {
        id: 'root',
        title: 'Root',
        structureClass: 'org.xmind.ui.logic.right',
        boundaries: [{ id: 'b1', range: 'master', title: '范围' }],
        summaries: [{ id: 's1', range: '(0,1)', topicId: 'summary-topic' }],
        children: {
          attached: [{
            id: 'a1',
            title: 'A',
            notes: { plain: { content: '纯文本备注' }, realHTML: { content: '<p>HTML 备注</p>' } },
            labels: ['标签'],
            markers: [{ markerId: 'priority-1' }],
            href: 'https://example.com/a',
            image: { src: 'xap:resources/abc.png', width: 40, height: 30 },
          }],
          summary: [{ id: 'summary-topic', title: '摘要文字' }],
        },
      },
      relationships: [{ id: 'rel-1', end1Id: 'root', end2Id: 'a1', title: '依赖' }],
    }]
    return writeZip([
      { name: 'content.json', data: Buffer.from(JSON.stringify(content), 'utf8') },
      { name: 'metadata.json', data: Buffer.from(JSON.stringify({ dataStructureVersion: '2', creator: { name: 'Vana', version: '27.01' } }), 'utf8') },
      { name: 'manifest.json', data: Buffer.from(JSON.stringify({ 'file-entries': { 'content.json': {}, 'metadata.json': {}, 'resources/abc.png': {} } }), 'utf8') },
      { name: 'resources/abc.png', data: Uint8Array.from([1, 2, 3, 4]) },
    ])
  }

  it('imports notes, labels, markers, summaries, boundaries and resources', () => {
    const imported = importXmind(xmindFixture())
    const sheet = imported.doc.sheets[0]
    const root = sheet?.root
    expect(root?.boundaries?.[0]?.text).toBe('范围')
    expect(root?.summaries?.[0]?.text).toBe('摘要文字')
    const node = root?.children?.[0]
    expect(node?.note).toBe('纯文本备注')
    expect(node?.noteHtml).toBe('<p>HTML 备注</p>')
    expect(node?.labels).toEqual(['标签'])
    expect(node?.markers).toEqual(['priority-1'])
    expect(node?.image?.src).toBe('awb-asset:abc.png')
    expect(imported.resources.get('abc.png')).toEqual(Uint8Array.from([1, 2, 3, 4]))
    expect(sheet?.relationships?.[0]?.label).toBe('依赖')
  })

  it('exports a zip that can be imported again', () => {
    const imported = importXmind(xmindFixture())
    const bytes = exportXmind(imported.doc, {
      creatorVersion: 'test',
      readAsset: name => name === 'abc.png' ? Uint8Array.from([1, 2, 3, 4]) : null,
    })
    const zip = readZip(bytes)
    expect(zip.files.has('content.json')).toBe(true)
    expect(zip.files.has('resources/abc.png')).toBe(true)
    const again = importXmind(bytes)
    expect(again.doc.sheets[0]?.root.children?.[0]?.note).toBe('纯文本备注')
    expect(again.doc.sheets[0]?.root.children?.[0]?.image?.src).toBe('awb-asset:abc.png')
  })
})

describe('mind map service', () => {
  it('creates, edits, detects conflicts and exports', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mm-service-'))
    tempDirs.push(dir)
    const service = new MindMapService({ root: dir })
    await service.init()
    const doc = await service.create({
      title: 'Service',
      outline: '# 根 {#root}\n- 子 {#child}',
    })
    expect(service.list()).toHaveLength(1)
    const applied = await service.apply(doc.id, [
      { op: 'update', id: 'child', patch: { text: '子节点', note: '备注', markers: ['priority-2'] } },
      { op: 'add', parentId: 'child', node: { id: 'leaf', text: '叶子' } },
    ], doc.revision)
    expect(applied.revision).toBe(doc.revision + 1)
    const leaf = applied.sheets[0]?.root.children?.[0]?.children?.[0]
    expect(leaf?.text).toBe('叶子')
    await expect(service.apply(doc.id, [], doc.revision)).rejects.toMatchObject({ code: 'revision_conflict' })
    await expect(service.apply(applied.id, [{ op: 'remove', id: 'child' }], applied.revision)).rejects.toMatchObject({ code: 'has_children' })

    const md = await service.export(doc.id, 'md')
    expect(String(md.body)).toContain('子节点')
    const svg = await service.export(doc.id, 'svg')
    expect(String(svg.body)).toContain('<svg')
    const json = await service.export(doc.id, 'json')
    expect((JSON.parse(String(json.body)) as { title: string }).title).toBe('Service')
    const xmind = await service.export(doc.id, 'xmind')
    expect(importXmind(xmind.body as Uint8Array).doc.sheets.length).toBe(1)
  })

  it('rejects duplicate ids and dangling relationships', () => {
    const doc = sampleDoc()
    const raw = JSON.parse(JSON.stringify(doc)) as MindMapDoc
    raw.sheets[0]!.root.children![0]!.id = raw.sheets[0]!.root.id
    expect(() => normalizeDoc(raw)).toThrow(MindMapError)
    const other = JSON.parse(JSON.stringify(doc)) as MindMapDoc
    other.sheets[0]!.relationships = [{ id: 'r', from: 'n1', to: 'missing' }]
    expect(() => normalizeDoc(other)).toThrow(MindMapError)
  })

  it('does not lose ids after normalize', () => {
    const doc = sampleDoc()
    const again = normalizeDoc(JSON.parse(JSON.stringify(doc)))
    const ids: string[] = []
    walkSheetNodes(again.sheets[0]!, node => ids.push(node.id))
    expect(ids).toContain('root')
    expect(ids).toContain('n1')
    expect(ids).toContain('n2')
  })

  it('saves node images, rejects bad MIME and oversized payloads', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mm-image-'))
    tempDirs.push(dir)
    const service = new MindMapService({ root: dir })
    await service.init()
    const doc = await service.create({ title: 'Image', outline: '# 根 {#root}\n- 图 {#pic}' })
    const png = tinyPng(4, 3)
    const saved = await service.saveImage(doc.id, png.toString('base64'), '截图.png')
    expect(saved.name).toMatch(/\.png$/u)
    expect(saved.width).toBe(4)
    expect(saved.height).toBe(3)
    const asset = await service.assetFile(doc.id, saved.name)
    expect(asset.type).toBe('image/png')
    expect((await readFile(asset.path)).equals(png)).toBe(true)

    await expect(service.saveImage(doc.id, Buffer.from('not an image').toString('base64'), 'x.png'))
      .rejects.toMatchObject({ code: 'invalid_image_type' })
    const big = Buffer.alloc(5 * 1024 * 1024 + 16)
    Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(big)
    await expect(service.saveImage(doc.id, big.toString('base64'), 'big.png'))
      .rejects.toMatchObject({ code: 'image_too_large' })
    // 路径穿越被 basename 收敛成普通文件名，再按不存在拒绝；非法字符则直接拒绝。
    await expect(service.assetFile(doc.id, '../escape.png')).rejects.toMatchObject({ code: 'not_found' })
    await expect(service.assetFile(doc.id, 'bad:name.png')).rejects.toMatchObject({ code: 'invalid_asset' })
  })

  it('applies node image patches and renders them into svg', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mm-image-svg-'))
    tempDirs.push(dir)
    const service = new MindMapService({ root: dir })
    await service.init()
    const doc = await service.create({ title: 'Image SVG', outline: '# 根 {#root}\n- 图 {#pic}' })
    const saved = await service.saveImage(doc.id, tinyPng(4, 3).toString('base64'), 'pic.png')
    const applied = await service.apply(doc.id, [
      { op: 'update', id: 'pic', patch: { image: {
        src: `awb-asset:${saved.name}`,
        ...(saved.width === undefined ? {} : { width: saved.width }),
        ...(saved.height === undefined ? {} : { height: saved.height }),
      } } },
    ], doc.revision)
    expect(applied.sheets[0]?.root.children?.[0]?.image?.src).toBe(`awb-asset:${saved.name}`)
    await expect(service.apply(applied.id, [{ op: 'update', id: 'pic', patch: { image: { src: 'javascript:alert(1)' } } }], applied.revision))
      .rejects.toMatchObject({ code: 'invalid_image' })

    const svg = await service.export(applied.id, 'svg')
    expect(String(svg.body)).toContain('<image')
    expect(String(svg.body)).toContain('data:image/png;base64,')

    const cleared = await service.apply(applied.id, [{ op: 'update', id: 'pic', patch: { image: null } }], applied.revision)
    expect(cleared.sheets[0]?.root.children?.[0]?.image).toBeUndefined()
  })
})

describe('mind map free position', () => {
  it('writes, clamps and clears a detached topic position', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mm-position-'))
    tempDirs.push(dir)
    const service = new MindMapService({ root: dir })
    await service.init()
    const doc = await service.create({ title: 'Position', outline: '# 根 {#root}\n- 子 {#child}' })
    const sheet = doc.sheets[0]
    if (!sheet) throw new Error('missing sheet')
    const free = { id: 'free', text: '自由主题' }
    const seeded = await service.replace(doc.id, {
      ...doc,
      sheets: [{ ...sheet, root: { ...sheet.root, detached: [free] } }],
    }, doc.revision)

    const moved = await service.apply(seeded.id, [{ op: 'setPosition', id: 'free', x: 120, y: -80 }], seeded.revision)
    expect(moved.sheets[0]?.root.detached?.[0]?.position).toEqual({ x: 120, y: -80 })

    const clamped = await service.apply(moved.id, [{ op: 'setPosition', id: 'free', x: 90_000, y: -90_000 }], moved.revision)
    expect(clamped.sheets[0]?.root.detached?.[0]?.position).toEqual({ x: 5000, y: -5000 })

    const cleared = await service.apply(clamped.id, [{ op: 'setPosition', id: 'free', x: null, y: null }], clamped.revision)
    expect(cleared.sheets[0]?.root.detached?.[0]?.position).toBeUndefined()

    await expect(service.apply(cleared.id, [{ op: 'setPosition', id: 'missing', x: 1, y: 2 }], cleared.revision))
      .rejects.toMatchObject({ code: 'not_found' })
  })

  it('lays out a detached topic at its stored position', () => {
    const doc = newDoc('位置', 'logic-right')
    const sheet = doc.sheets[0]
    if (!sheet) throw new Error('missing sheet')
    sheet.root.detached = [{ id: 'free', text: '自由主题', position: { x: 640, y: 320 } }]
    const layout = layoutSheet(sheet)
    const root = layout.nodes.find(node => node.id === sheet.root.id)
    const placed = layout.nodes.find(node => node.id === 'free')
    expect(root).toBeDefined()
    expect(placed?.kind).toBe('detached')
    // placeDetached 以 (position.x, position.y) 作为子树左上角，子树内部再按树高居中第一个节点。
    expect(placed?.x).toBe(640)
    expect(placed?.y).toBe(320)
  })
})

describe('mind map pdf', () => {
  it('wraps a jpeg into a readable pdf structure', () => {
    const pdf = pdfFromJpeg(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]), 100, 60, { title: '测试' })
    const text = Buffer.from(pdf).toString('latin1')
    expect(text.startsWith('%PDF-1.4')).toBe(true)
    expect(text).toContain('/DCTDecode')
    expect(text).toContain('%%EOF')
  })
})
