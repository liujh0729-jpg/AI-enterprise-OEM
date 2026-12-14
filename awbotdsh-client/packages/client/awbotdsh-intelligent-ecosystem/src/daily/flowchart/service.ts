/**
 * 流程图服务：独立于思维导图的本机存储、增量编辑与导出。
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pluginRoot } from '../../settings.ts'
import { pdfFromJpeg } from '../mindmap/pdf.ts'
import { rasterizeSvg } from '../mindmap/raster.ts'
import { renderFlowSvg, renderFlowThumbnail } from './render.ts'
import {
  FLOW_LIMITS,
  FlowError,
  type FlowDoc,
  type FlowEdge,
  type FlowExportFormat,
  type FlowOp,
  type FlowSummary,
} from './types.ts'
import { cloneFlowDoc, flowNodeIndex, newFlowDoc, normalizeFlowDoc } from './validate.ts'

const ID = /^[a-zA-Z0-9_-]{1,80}$/u

interface IndexFile {
  version: 1
  docs: FlowSummary[]
}

export interface FlowServiceOptions {
  root?: string
}

export class FlowchartService {
  private readonly root: string
  private index: FlowSummary[] = []
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: FlowServiceOptions = {}) {
    this.root = options.root ?? join(pluginRoot(), 'flowcharts')
  }

  async init(): Promise<void> {
    await mkdir(this.root, { recursive: true })
    await this.refreshIndex()
  }

  private docFile(id: string): string {
    return join(this.root, `${this.safeId(id)}.json`)
  }

  private thumbFile(id: string): string {
    return join(this.root, 'assets', this.safeId(id), 'thumbnail.svg')
  }

  private exportsDir(): string {
    return join(this.root, 'exports')
  }

  private safeId(id: string): string {
    return ID.test(id) ? id : randomUUID()
  }

  private async refreshIndex(): Promise<void> {
    const docs: FlowSummary[] = []
    let names: string[] = []
    try {
      names = await readdir(this.root)
    } catch {
      names = []
    }
    for (const name of names) {
      if (!name.endsWith('.json') || name === 'index.json') continue
      const id = name.slice(0, -5)
      if (!ID.test(id)) continue
      try {
        const raw = await readFile(this.docFile(id), 'utf8')
        const doc = normalizeFlowDoc(JSON.parse(raw) as unknown, { id })
        docs.push({
          id,
          title: doc.title,
          nodeCount: doc.nodes.length,
          edgeCount: doc.edges.length,
          updatedAt: doc.updatedAt,
          hasThumbnail: await this.hasThumb(id),
        })
      } catch {
        continue
      }
    }
    docs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    this.index = docs
    await this.persistIndex()
  }

  private async persistIndex(): Promise<void> {
    const payload: IndexFile = { version: 1, docs: this.index }
    await this.atomicWrite(join(this.root, 'index.json'), Buffer.from(JSON.stringify(payload), 'utf8'))
  }

  private async atomicWrite(file: string, bytes: Uint8Array): Promise<void> {
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`
    await writeFile(temp, bytes)
    await rename(temp, file)
  }

  private async hasThumb(id: string): Promise<boolean> {
    try {
      await stat(this.thumbFile(id))
      return true
    } catch {
      return false
    }
  }

  list(): FlowSummary[] {
    return this.index.map(item => ({ ...item }))
  }

  async get(id: string): Promise<FlowDoc> {
    let raw: string
    try {
      raw = await readFile(this.docFile(id), 'utf8')
    } catch {
      throw new FlowError('not_found', '流程图不存在', 'id')
    }
    if (Buffer.byteLength(raw) > FLOW_LIMITS.docBytes) throw new FlowError('doc_too_large', '流程图超过 4MB', 'id')
    return normalizeFlowDoc(JSON.parse(raw) as unknown, { id: this.safeId(id) })
  }

  create(title: string, template: 'basic' | 'blank' | 'approval' = 'basic'): Promise<FlowDoc> {
    return this.enqueue(async () => {
      const doc = newFlowDoc(title)
      if (template === 'blank') {
        doc.nodes = []
        doc.edges = []
      } else if (template === 'approval') {
        doc.nodes = [
          { id: 'start', shape: 'start', x: 460, y: 60, w: 160, h: 56, text: '开始' },
          { id: 'submit', shape: 'process', x: 450, y: 170, w: 180, h: 76, text: '提交申请' },
          { id: 'check', shape: 'decision', x: 445, y: 290, w: 190, h: 110, text: '审批通过？' },
          { id: 'approve', shape: 'process', x: 250, y: 450, w: 170, h: 76, text: '归档' },
          { id: 'reject', shape: 'process', x: 650, y: 450, w: 170, h: 76, text: '退回修改' },
          { id: 'end', shape: 'end', x: 460, y: 580, w: 160, h: 56, text: '结束' },
        ]
        doc.edges = [
          { id: 'e1', from: 'start', to: 'submit', router: 'orthogonal', arrowEnd: true },
          { id: 'e2', from: 'submit', to: 'check', router: 'orthogonal', arrowEnd: true },
          { id: 'e3', from: 'check', to: 'approve', router: 'orthogonal', label: '是', arrowEnd: true },
          { id: 'e4', from: 'check', to: 'reject', router: 'orthogonal', label: '否', arrowEnd: true },
          { id: 'e5', from: 'approve', to: 'end', router: 'orthogonal', arrowEnd: true },
          { id: 'e6', from: 'reject', to: 'submit', router: 'orthogonal', arrowEnd: true },
        ]
      }
      await this.writeDoc(doc)
      return doc
    })
  }

  update(id: string, patch: { title?: string; expectedRevision?: number }): Promise<FlowDoc> {
    return this.mutate(id, patch.expectedRevision, doc => {
      if (patch.title !== undefined) doc.title = patch.title.slice(0, 200).trim() || doc.title
      return doc
    })
  }

  replace(id: string, next: unknown, expectedRevision?: number): Promise<FlowDoc> {
    return this.mutate(id, expectedRevision, (_doc, current) => {
      const normalized = normalizeFlowDoc(next, { id: current.id })
      normalized.id = current.id
      normalized.createdAt = current.createdAt
      return normalized
    })
  }

  apply(id: string, ops: FlowOp[], expectedRevision?: number): Promise<FlowDoc> {
    return this.mutate(id, expectedRevision, doc => {
      ops.forEach((op, index) => this.applyOp(doc, op, `ops[${index}]`))
      return doc
    })
  }

  private applyOp(doc: FlowDoc, op: FlowOp, path: string): void {
    if (op.op === 'setCanvas') {
      if (op.width !== undefined) doc.width = op.width
      if (op.height !== undefined) doc.height = op.height
      if (op.background !== undefined) doc.background = op.background
      return
    }
    if (op.op === 'addNode') {
      const ids = new Set(doc.nodes.map(node => node.id))
      let id = op.node.id && !ids.has(op.node.id) ? op.node.id : randomUUID()
      if (ids.has(id)) id = randomUUID()
      const node = {
        id,
        shape: op.node.shape,
        x: op.node.x,
        y: op.node.y,
        w: op.node.w,
        h: op.node.h,
        text: op.node.text,
        ...(op.node.fill ? { fill: op.node.fill } : {}),
        ...(op.node.stroke ? { stroke: op.node.stroke } : {}),
        ...(op.node.textColor ? { textColor: op.node.textColor } : {}),
        ...(op.node.fontSize ? { fontSize: op.node.fontSize } : {}),
        ...(op.node.note ? { note: op.node.note } : {}),
        ...(op.node.link ? { link: op.node.link } : {}),
        ...(op.node.z !== undefined ? { z: op.node.z } : {}),
      }
      doc.nodes.push(node)
      return
    }
    if (op.op === 'addEdge') {
      const ids = flowNodeIndex(doc)
      if (!ids.has(op.edge.from) || !ids.has(op.edge.to)) throw new FlowError('dangling_edge', '连线端点不存在', path)
      const edgeIds = new Set(doc.edges.map(edge => edge.id))
      const id = op.edge.id && !edgeIds.has(op.edge.id) ? op.edge.id : randomUUID()
      const edge: FlowEdge = {
        id,
        from: op.edge.from,
        to: op.edge.to,
        router: op.edge.router,
        arrowEnd: op.edge.arrowEnd !== false,
        ...(op.edge.fromPort ? { fromPort: op.edge.fromPort } : {}),
        ...(op.edge.toPort ? { toPort: op.edge.toPort } : {}),
        ...(op.edge.points?.length ? { points: op.edge.points } : {}),
        ...(op.edge.label ? { label: op.edge.label } : {}),
        ...(op.edge.dashed ? { dashed: true } : {}),
        ...(op.edge.arrowStart ? { arrowStart: true } : {}),
      }
      doc.edges.push(edge)
      return
    }
    const node = doc.nodes.find(item => item.id === op.id)
    if (op.op === 'updateNode') {
      if (!node) throw new FlowError('not_found', `节点不存在：${op.id}`, path)
      Object.assign(node, op.patch)
      return
    }
    if (op.op === 'moveNode') {
      if (!node) throw new FlowError('not_found', `节点不存在：${op.id}`, path)
      node.x = op.x
      node.y = op.y
      return
    }
    if (op.op === 'removeNode') {
      if (!node) throw new FlowError('not_found', `节点不存在：${op.id}`, path)
      doc.nodes = doc.nodes.filter(item => item.id !== op.id)
      doc.edges = doc.edges.filter(edge => edge.from !== op.id && edge.to !== op.id)
      return
    }
    const edge = doc.edges.find(item => item.id === op.id)
    if (op.op === 'updateEdge') {
      if (!edge) throw new FlowError('not_found', `连线不存在：${op.id}`, path)
      Object.assign(edge, op.patch)
      return
    }
    if (op.op === 'removeEdge') {
      if (!edge) throw new FlowError('not_found', `连线不存在：${op.id}`, path)
      doc.edges = doc.edges.filter(item => item.id !== op.id)
      return
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const task = this.queue.then(work)
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  private async mutate(
    id: string,
    expectedRevision: number | undefined,
    work: (doc: FlowDoc, current: FlowDoc) => FlowDoc,
  ): Promise<FlowDoc> {
    return this.enqueue(async () => {
      const current = await this.get(id)
      if (expectedRevision !== undefined && current.revision !== expectedRevision) {
        throw new FlowError('revision_conflict', `流程图已更新（当前版本 ${current.revision}），请刷新后重试`, 'revision')
      }
      const next = work(cloneFlowDoc(current), current)
      next.id = current.id
      next.revision = current.revision + 1
      next.updatedAt = new Date().toISOString()
      await this.writeDoc(next)
      return next
    })
  }

  private async writeDoc(doc: FlowDoc): Promise<void> {
    const normalized = normalizeFlowDoc(doc, { id: doc.id })
    normalized.revision = doc.revision
    normalized.updatedAt = doc.updatedAt
    normalized.createdAt = doc.createdAt
    const bytes = Buffer.from(JSON.stringify(normalized), 'utf8')
    if (bytes.byteLength > FLOW_LIMITS.docBytes) throw new FlowError('doc_too_large', '流程图超过 4MB', 'doc')
    await mkdir(join(this.root, 'assets', normalized.id), { recursive: true })
    await this.atomicWrite(this.docFile(normalized.id), bytes)
    try {
      await writeFile(this.thumbFile(normalized.id), Buffer.from(renderFlowThumbnail(normalized), 'utf8'))
    } catch {
      // 缩略图失败不影响保存。
    }
    this.index = [
      {
        id: normalized.id,
        title: normalized.title,
        nodeCount: normalized.nodes.length,
        edgeCount: normalized.edges.length,
        updatedAt: normalized.updatedAt,
        hasThumbnail: await this.hasThumb(normalized.id),
      },
      ...this.index.filter(item => item.id !== normalized.id),
    ]
    await this.persistIndex()
  }

  async remove(id: string): Promise<void> {
    await this.enqueue(async () => {
      await rm(this.docFile(id), { force: true })
      await rm(join(this.root, 'assets', this.safeId(id)), { recursive: true, force: true })
      this.index = this.index.filter(item => item.id !== id)
      await this.persistIndex()
    })
  }

  async assetFile(id: string, name: string): Promise<{ path: string; type: string }> {
    if (name !== 'thumbnail.svg') throw new FlowError('not_found', '资源不存在', 'asset')
    const path = this.thumbFile(id)
    const info = await stat(path).catch(() => null)
    if (!info || !info.isFile()) throw new FlowError('not_found', '资源不存在', 'asset')
    return { path, type: 'image/svg+xml' }
  }

  async export(id: string, format: FlowExportFormat, options: { background?: 'white' | 'transparent'; scale?: number; interactive?: boolean } = {}): Promise<{ filename: string; type: string; body: string | Uint8Array }> {
    const doc = await this.get(id)
    const safe = (doc.title || 'flowchart').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120)
    if (format === 'json') return { filename: `${safe}.json`, type: 'application/json; charset=utf-8', body: JSON.stringify(normalizeFlowDoc(doc, { id: doc.id }), null, 2) }
    const rendered = renderFlowSvg(doc, {
      background: options.background ?? 'white',
      interactive: options.interactive === true,
    })
    if (format === 'svg') return { filename: `${safe}.svg`, type: 'image/svg+xml', body: rendered.svg }
    const scale = Math.min(4, Math.max(1, options.scale ?? (format === 'pdf' ? 3 : 2)))
    const background = options.background === 'transparent' ? 'transparent' : '#ffffff'
    const png = await rasterizeSvg(rendered.svg, {
      format: format === 'pdf' ? 'jpeg' : format === 'jpg' ? 'jpeg' : 'png',
      scale,
      ...(background !== 'transparent' ? { background } : {}),
    })
    if (format === 'png') return { filename: `${safe}.png`, type: 'image/png', body: png }
    if (format === 'jpg') return { filename: `${safe}.jpg`, type: 'image/jpeg', body: png }
    return {
      filename: `${safe}.pdf`,
      type: 'application/pdf',
      body: pdfFromJpeg(png, rendered.width * scale, rendered.height * scale, { title: doc.title, pageSize: 'a4', orientation: 'auto' }),
    }
  }

  async writeExport(id: string, format: FlowExportFormat, options: { background?: 'white' | 'transparent'; scale?: number } = {}): Promise<{ path: string; filename: string; type: string; bytes: number }> {
    const exported = await this.export(id, format, options)
    await mkdir(this.exportsDir(), { recursive: true })
    const path = join(this.exportsDir(), `${Date.now()}-${exported.filename}`)
    const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
    await writeFile(path, bytes)
    return { path, filename: exported.filename, type: exported.type, bytes: bytes.byteLength }
  }
}
