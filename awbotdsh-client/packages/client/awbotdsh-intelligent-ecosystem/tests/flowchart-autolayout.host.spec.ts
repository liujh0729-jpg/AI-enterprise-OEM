import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FlowchartService } from '../src/daily/flowchart/service.ts'
import { autoLayout, renderViewerHtml, toArchifyWorkflow } from '../src/daily/flowchart/layout/adapter.ts'
import { renderFlowSvg } from '../src/daily/flowchart/render.ts'
import { FlowError } from '../src/daily/flowchart/types.ts'
import { newFlowDoc, normalizeFlowDoc } from '../src/daily/flowchart/validate.ts'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

function chainDoc() {
  const doc = newFlowDoc('链')
  doc.edges[1]!.to = 'check'
  doc.nodes.push(
    { id: 'check', shape: 'decision', x: 480, y: 330, w: 180, h: 96, text: '是否通过？' },
    { id: 'rework', shape: 'process', x: 220, y: 460, w: 160, h: 72, text: '退回修改' },
  )
  doc.edges.push(
    { id: 'e3', from: 'check', to: 'end', router: 'orthogonal', arrowEnd: true, label: '是' },
    { id: 'e4', from: 'check', to: 'rework', router: 'orthogonal', arrowEnd: true, label: '否' },
    { id: 'e5', from: 'rework', to: 'process', router: 'orthogonal', arrowEnd: true },
  )
  return doc
}

describe('flowchart auto layout', () => {
  it('maps flow docs to archify workflow ranks along edge direction', () => {
    const workflow = toArchifyWorkflow(chainDoc())
    const col = new Map(workflow.nodes.map(node => [node.id, node.col]))
    // 环 check→rework→process→check 只允许少数边逆流；主链必须单调向前。
    const backward = workflow.edges.filter(edge => col.get(edge.from)! >= col.get(edge.to)!)
    expect(backward.length).toBeLessThanOrEqual(1)
    expect(col.get('start')!).toBeLessThan(col.get('process')!)
    expect(col.get('process')!).toBeLessThan(col.get('check')!)
    expect(new Set(workflow.nodes.map(node => `${node.lane}:${node.col}`)).size).toBe(workflow.nodes.length)
  })

  it('lays out a chain without overlapping nodes and rewrites routes', async () => {
    const doc = chainDoc()
    const { doc: laid, receipt, warnings } = await autoLayout(doc)
    expect(receipt.ok).toBe(true)
    expect(warnings).toEqual([])
    const rects = laid.nodes.map(node => ({ x: node.x, y: node.y, w: node.w, h: node.h }))
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i]!
        const b = rects[j]!
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
        expect(overlap).toBe(false)
      }
    }
    expect(laid.edges.some(edge => edge.points?.length)).toBe(true)
    // 原文档不被原地修改。
    expect(doc.nodes[0]!.x).toBe(480)
    expect(renderFlowSvg(laid).svg).toContain('<svg')
  })

  it('keeps legacy lane containers as swimlanes and re-frames them', async () => {
    const svc = new FlowchartService({ root: await tempDir() })
    await svc.init()
    const swimlane = await svc.create('泳道', 'swimlane')
    const workflow = toArchifyWorkflow(swimlane)
    expect(workflow.lanes).toHaveLength(3)
    const { doc: laid } = await autoLayout(swimlane)
    const containers = laid.nodes.filter(node => (node.z ?? 0) < 0)
    expect(containers).toHaveLength(3)
    for (const container of containers) {
      const members = laid.nodes.filter(node => node !== container && (node.z ?? 0) >= 0
        && node.x + node.w / 2 >= container.x && node.x + node.w / 2 <= container.x + container.w
        && node.y + node.h / 2 >= container.y && node.y + node.h / 2 <= container.y + container.h)
      expect(members.length).toBeGreaterThan(0)
    }
  })

  it('applies layout through the service op with revision bump', async () => {
    const svc = new FlowchartService({ root: await tempDir() })
    await svc.init()
    const doc = await svc.create('服务', 'approval')
    const laid = await svc.apply(doc.id, [{ op: 'autoLayout' }], doc.revision)
    expect(laid.revision).toBe(doc.revision + 1)
    const before = new Map(doc.nodes.map(node => [node.id, node.x]))
    expect(laid.nodes.some(node => before.get(node.id) !== node.x)).toBe(true)
  })

  it('separates same-cell nodes and surfaces failures as FlowError', async () => {
    const doc = newFlowDoc('同格')
    doc.nodes = [
      { id: 'a', shape: 'process', x: 0, y: 0, w: 100, h: 60, text: 'A' },
      { id: 'b', shape: 'process', x: 0, y: 0, w: 100, h: 60, text: 'B' },
    ]
    doc.edges = [{ id: 'e', from: 'a', to: 'b', router: 'orthogonal', arrowEnd: true }]
    const { doc: laid } = await autoLayout(doc)
    expect(laid.nodes[0]!.x).not.toBe(laid.nodes[1]!.x)
    // 孤立连线（端点不存在）在适配层被过滤，不进入 Archify。
    const filtered = { ...doc, edges: [{ id: 'x', from: 'a', to: 'missing', router: 'orthogonal' as const }] }
    await expect(autoLayout(filtered)).resolves.toBeDefined()
    // Archify 的诊断错误必须转成 FlowError，而不是原始异常。
    const crowded = newFlowDoc('拥挤')
    crowded.nodes = Array.from({ length: 12 }, (_, index) => (
      { id: `n${index}`, shape: 'process' as const, x: 0, y: index * 10, w: 120, h: 60, text: `步骤 ${index}` }
    ))
    crowded.edges = []
    const failure = await autoLayout(crowded).then(() => undefined, (error: unknown) => error)
    if (failure !== undefined) expect(failure).toBeInstanceOf(FlowError)
  })

  it('derives phases and a forward main path for semantic workflows', () => {
    const workflow = toArchifyWorkflow(chainDoc())
    expect(workflow.phases?.length).toBeGreaterThan(0)
    expect(workflow.mainPath?.length).toBeGreaterThanOrEqual(2)
    const col = new Map(workflow.nodes.map(node => [node.id, node.col]))
    const path = workflow.mainPath!
    for (let index = 1; index < path.length; index += 1) {
      expect(col.get(path[index]!)!).toBeGreaterThan(col.get(path[index - 1]!)!)
    }
  })

  it('exports a self-contained interactive viewer HTML', async () => {
    const svc = new FlowchartService({ root: await tempDir() })
    await svc.init()
    const doc = await svc.create('查看器', 'approval')
    const html = await svc.export(doc.id, 'html')
    expect(html.filename).toBe('查看器.html')
    expect(html.type).toBe('text/html; charset=utf-8')
    const body = String(html.body)
    expect(body).toContain('<svg')
    expect(body.length).toBeGreaterThan(100_000)
    // 单文件：不引用外部脚本或样式。
    expect(body).not.toMatch(/<script[^>]+src="http/)
    const written = await svc.writeExport(doc.id, 'html')
    expect(written.bytes).toBeGreaterThan(100_000)
  })

  it('round-trips authored semantics through normalization and layout', async () => {
    const raw = newFlowDoc('语义')
    raw.phases = [
      { id: 'intake', label: '受理', fromCol: 0, toCol: 2 },
      { id: 'exec', label: '执行', fromCol: 3, toCol: 5, variant: 'emphasis' },
    ]
    raw.groups = [{ id: 'g1', label: '校验组', lane: 'main', fromCol: 2, toCol: 3 }]
    raw.mainPath = ['start', 'process', 'end']
    raw.nodes[0]!.explanation = '流程入口：用户提交请求。'
    raw.nodes[0]!.sources = ['src/daily/routes.ts:403']
    raw.edges[0]!.role = 'main'
    const doc = normalizeFlowDoc(raw)
    expect(doc.phases).toHaveLength(2)
    expect(doc.groups).toHaveLength(1)
    expect(doc.mainPath).toEqual(['start', 'process', 'end'])
    expect(doc.nodes[0]!.explanation).toContain('流程入口')
    expect(doc.nodes[0]!.sources).toEqual(['src/daily/routes.ts:403'])
    expect(doc.edges[0]!.role).toBe('main')

    const workflow = toArchifyWorkflow(doc)
    expect(workflow.phases?.map(phase => phase.id)).toEqual(['intake', 'exec'])
    expect(workflow.groups).toHaveLength(1)
    expect(workflow.mainPath).toEqual(['start', 'process', 'end'])
    expect(workflow.nodes[0]!.sources?.[0]).toEqual({ path: 'src/daily/routes.ts', line: 403, label: '证据 1' })

    const { doc: laid } = await autoLayout(doc)
    expect(laid.nodes).toHaveLength(doc.nodes.length)
    const html = await renderViewerHtml(doc)
    expect(html).toContain('流程入口')
  })

  it('drops unknown mainPath ids and clamps spans', () => {
    const raw = newFlowDoc('裁剪')
    raw.mainPath = ['start', 'ghost', 'start', 'end']
    raw.phases = [{ id: 'bad id!', label: '', fromCol: 9, toCol: -3 }]
    const doc = normalizeFlowDoc(raw)
    expect(doc.mainPath).toEqual(['start', 'end'])
    expect(doc.phases).toBeUndefined()
  })

  async function tempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'flow-layout-'))
    tempDirs.push(dir)
    return dir
  }
})
