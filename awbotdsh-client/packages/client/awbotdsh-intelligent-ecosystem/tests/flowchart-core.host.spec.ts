import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FlowchartService } from '../src/daily/flowchart/service.ts'
import { renderFlowSvg } from '../src/daily/flowchart/render.ts'
import { FlowError, type FlowDoc } from '../src/daily/flowchart/types.ts'
import { newFlowDoc, normalizeFlowDoc } from '../src/daily/flowchart/validate.ts'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('flowchart model', () => {
  it('normalizes shapes, ports and dangling edges', () => {
    const doc = newFlowDoc('流程')
    const again = normalizeFlowDoc(JSON.parse(JSON.stringify(doc)))
    expect(again.nodes).toHaveLength(3)
    expect(again.edges).toHaveLength(2)
    const raw = JSON.parse(JSON.stringify(doc)) as FlowDoc
    raw.edges[0]!.to = 'missing'
    expect(() => normalizeFlowDoc(raw)).toThrow(FlowError)
    const dup = JSON.parse(JSON.stringify(doc)) as FlowDoc
    dup.nodes[1]!.id = dup.nodes[0]!.id
    expect(() => normalizeFlowDoc(dup)).toThrow(FlowError)
  })

  it('renders all shape families and connectors', () => {
    const doc = newFlowDoc('形状')
    doc.nodes = [
      { id: 's', shape: 'start', x: 20, y: 20, w: 140, h: 56, text: '开始' },
      { id: 'p', shape: 'process', x: 20, y: 120, w: 160, h: 70, text: '处理' },
      { id: 'd', shape: 'decision', x: 220, y: 20, w: 170, h: 110, text: '判断' },
      { id: 'i', shape: 'io', x: 220, y: 170, w: 160, h: 70, text: '输入' },
      { id: 'doc', shape: 'document', x: 420, y: 20, w: 160, h: 80, text: '文档' },
      { id: 'db', shape: 'database', x: 420, y: 140, w: 150, h: 100, text: '数据库' },
      { id: 'c', shape: 'connector', x: 620, y: 40, w: 64, h: 64, text: 'A' },
      { id: 'n', shape: 'note', x: 620, y: 140, w: 180, h: 100, text: '注释' },
    ]
    doc.edges = [
      { id: 'e1', from: 's', to: 'p', router: 'orthogonal', arrowEnd: true },
      { id: 'e2', from: 'p', to: 'd', router: 'curve', label: '是', arrowEnd: true },
      { id: 'e3', from: 'd', to: 'i', router: 'straight', dashed: true, arrowEnd: true },
    ]
    const rendered = renderFlowSvg(doc, { interactive: true })
    expect(rendered.svg).toContain('data-flow-node="d"')
    expect(rendered.svg).toContain('data-flow-edge="e2"')
    expect(rendered.svg).toContain('stroke-dasharray="6 4"')
    expect(rendered.svg).toContain('是')
    expect(rendered.width).toBeGreaterThan(700)
  })

  it('escapes node text', () => {
    const doc = newFlowDoc('x')
    doc.nodes[0]!.text = '<img src=x onerror=alert(1)>'
    expect(renderFlowSvg(doc).svg).not.toContain('<img')
    expect(renderFlowSvg(doc).svg).toContain('&lt;img')
  })
})

describe('flowchart service', () => {
  async function service(): Promise<FlowchartService> {
    const dir = await mkdtemp(join(tmpdir(), 'flow-service-'))
    tempDirs.push(dir)
    const instance = new FlowchartService({ root: dir })
    await instance.init()
    return instance
  }

  it('creates, edits, detects conflicts and removes incident edges', async () => {
    const svc = await service()
    const doc = await svc.create('服务测试')
    expect(svc.list()).toHaveLength(1)
    const applied = await svc.apply(doc.id, [
      { op: 'addNode', node: { shape: 'decision', x: 200, y: 200, w: 180, h: 110, text: '是否通过' } },
      { op: 'updateNode', id: 'process', patch: { text: '提交申请' } },
    ], doc.revision)
    expect(applied.nodes).toHaveLength(4)
    expect(applied.nodes.find(node => node.id === 'process')?.text).toBe('提交申请')
    const node = applied.nodes[applied.nodes.length - 1]!
    const linked = await svc.apply(applied.id, [
      { op: 'addEdge', edge: { from: 'process', to: node.id, router: 'orthogonal', label: '下一步', arrowEnd: true } },
    ], applied.revision)
    const edge = linked.edges[linked.edges.length - 1]!
    expect(edge.label).toBe('下一步')
    const removed = await svc.apply(linked.id, [{ op: 'removeNode', id: node.id }], linked.revision)
    expect(removed.nodes).toHaveLength(3)
    expect(removed.edges.every(item => item.to !== node.id && item.from !== node.id)).toBe(true)
    await expect(svc.apply(removed.id, [], doc.revision)).rejects.toMatchObject({ code: 'revision_conflict' })
  })

  it('exports json, svg, png, jpg and pdf', async () => {
    const svc = await service()
    const doc = await svc.create('导出')
    const json = await svc.export(doc.id, 'json')
    expect((JSON.parse(String(json.body)) as { title: string }).title).toBe('导出')
    const svg = await svc.export(doc.id, 'svg')
    expect(String(svg.body)).toContain('<svg')
    const png = await svc.export(doc.id, 'png', { scale: 1 })
    expect(png.body[0]).toBe(0x89)
    const jpg = await svc.export(doc.id, 'jpg', { scale: 1 })
    expect(jpg.body[0]).toBe(0xff)
    const pdf = await svc.export(doc.id, 'pdf', { scale: 1 })
    expect(Buffer.from(pdf.body as Uint8Array).subarray(0, 5).toString()).toBe('%PDF-')
  })

  it('replaces a document and keeps the id', async () => {
    const svc = await service()
    const doc = await svc.create('替换')
    const next: FlowDoc = { ...doc, title: '新标题', nodes: doc.nodes.slice(0, 1), edges: [] }
    const replaced = await svc.replace(doc.id, next, doc.revision)
    expect(replaced.id).toBe(doc.id)
    expect(replaced.title).toBe('新标题')
    expect(replaced.nodes).toHaveLength(1)
    expect(replaced.edges).toHaveLength(0)
  })
})
