/**
 * 流程图服务：独立于思维导图的本机存储、增量编辑与导出。
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pluginRoot } from '../../settings.ts'
import { listSnapshots, parseSnapshotDocument, readSnapshot, saveSnapshot, type SnapshotEntry } from '../snapshot-store.ts'
import { pdfFromJpeg } from '../mindmap/pdf.ts'
import { rasterizeSvg } from '../mindmap/raster.ts'
import { renderFlowSvg, renderFlowThumbnail } from './render.ts'
import {
  FLOW_LIMITS,
  FlowError,
  type FlowDoc,
  type FlowEdge,
  type FlowExportFormat,
  type FlowAlignMode,
  type FlowOp,
  type FlowSummary,
} from './types.ts'
import { autoLayout, renderViewerHtml } from './layout/adapter.ts'
import { isNativeDiagramType, renderNativeDiagram } from './layout/native.ts'
import { applyFlowTemplate } from './templates.ts'
import { compileStructured, type StructuredInput } from './structured.ts'
import { checkSvgText, type SvgCheckReport } from './svg-check.ts'
import { cloneFlowDoc, flowNodeIndex, newFlowDoc, normalizeFlowDoc } from './validate.ts'

const ID = /^[a-zA-Z0-9_-]{1,80}$/u
const GROUP_ID = /^[a-zA-Z0-9_-]{1,80}$/u

/** 对齐 / 分布：在给定节点集合上直接改写坐标，调用方保证 ids 已存在。 */
function alignNodes(doc: FlowDoc, ids: string[], mode: FlowAlignMode, path: string): void {
  const targets = doc.nodes.filter(node => ids.includes(node.id))
  if (targets.length < 2) throw new FlowError('too_few_nodes', '对齐至少需要两个节点', path)
  const minX = Math.min(...targets.map(node => node.x))
  const maxX = Math.max(...targets.map(node => node.x + node.w))
  const minY = Math.min(...targets.map(node => node.y))
  const maxY = Math.max(...targets.map(node => node.y + node.h))
  if (mode === 'left') for (const node of targets) node.x = minX
  else if (mode === 'right') for (const node of targets) node.x = maxX - node.w
  else if (mode === 'top') for (const node of targets) node.y = minY
  else if (mode === 'bottom') for (const node of targets) node.y = maxY - node.h
  else if (mode === 'centerX') {
    const cx = (minX + maxX) / 2
    for (const node of targets) node.x = Math.round(cx - node.w / 2)
  } else if (mode === 'centerY') {
    const cy = (minY + maxY) / 2
    for (const node of targets) node.y = Math.round(cy - node.h / 2)
  } else if (mode === 'distributeX') {
    const sorted = [...targets].sort((a, b) => a.x - b.x)
    const first = sorted[0]
    const last = sorted[sorted.length - 1]
    if (!first || !last) return
    const span = (last.x + last.w) - first.x
    const used = sorted.reduce((sum, node) => sum + node.w, 0)
    const gap = (span - used) / Math.max(1, sorted.length - 1)
    let cursor = first.x
    for (const node of sorted) { node.x = Math.round(cursor); cursor += node.w + gap }
  } else {
    const sorted = [...targets].sort((a, b) => a.y - b.y)
    const first = sorted[0]
    const last = sorted[sorted.length - 1]
    if (!first || !last) return
    const span = (last.y + last.h) - first.y
    const used = sorted.reduce((sum, node) => sum + node.h, 0)
    const gap = (span - used) / Math.max(1, sorted.length - 1)
    let cursor = first.y
    for (const node of sorted) { node.y = Math.round(cursor); cursor += node.h + gap }
  }
}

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

  create(title: string, template = 'basic'): Promise<FlowDoc> {
    return this.enqueue(async () => {
      const doc = newFlowDoc(title)
      applyFlowTemplate(doc, template)
      await this.writeDoc(doc)
      return doc
    })
  }

  /** 用结构化描述（泳道 / 分层 / 矩阵）新建流程图：纯本地布局，不调用外部服务。 */
  createStructured (input: StructuredInput): Promise<FlowDoc> {
    return this.enqueue(async () => {
      const doc = newFlowDoc(input.title || '架构图')
      Object.assign(doc, compileStructured(input, doc))
      await this.writeDoc(doc)
      return doc
    })
  }

  update(id: string, patch: { title?: string; expectedRevision?: number }): Promise<FlowDoc> {
    return this.mutate(id, patch.expectedRevision, (doc) => {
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
    return this.mutate(id, expectedRevision, async (doc) => {
      for (const [index, op] of ops.entries()) await this.applyOp(doc, op, `ops[${index}]`)
      return doc
    })
  }

  private async applyOp(doc: FlowDoc, op: FlowOp, path: string): Promise<void> {
    if (op.op === 'autoLayout') {
      const laid = await autoLayout(doc)
      Object.assign(doc, laid.doc)
      return
    }
    if (op.op === 'setPhases') {
      doc.phases = op.phases
      return
    }
    if (op.op === 'setGroups') {
      doc.groups = op.groups
      return
    }
    if (op.op === 'setMainPath') {
      doc.mainPath = op.ids
      return
    }
    if (op.op === 'setCanvas') {
      if (op.width !== undefined) doc.width = op.width
      if (op.height !== undefined) doc.height = op.height
      if (op.background !== undefined) doc.background = op.background
      return
    }
    if (op.op === 'groupNodes') {
      const ids = new Set(doc.nodes.map(node => node.id))
      const missing = op.ids.filter(id => !ids.has(id))
      if (missing.length) throw new FlowError('not_found', `节点不存在：${missing[0]}`, path)
      const groupId = op.groupId && GROUP_ID.test(op.groupId) ? op.groupId : randomUUID()
      for (const node of doc.nodes) if (op.ids.includes(node.id)) node.group = groupId
      return
    }
    if (op.op === 'ungroupNodes') {
      for (const node of doc.nodes) if (op.ids.includes(node.id)) delete node.group
      return
    }
    if (op.op === 'alignNodes') {
      alignNodes(doc, op.ids, op.mode, path)
      return
    }
    if (op.op === 'setZ') {
      const node = doc.nodes.find(item => item.id === op.id)
      if (!node) throw new FlowError('not_found', `节点不存在：${op.id}`, path)
      const ordered = [...doc.nodes].sort((a, b) => (a.z ?? 0) - (b.z ?? 0))
      const index = ordered.indexOf(node)
      if (op.mode === 'front') ordered.splice(index, 1), ordered.push(node)
      else if (op.mode === 'back') ordered.splice(index, 1), ordered.unshift(node)
      else if (op.mode === 'forward' && index < ordered.length - 1) ordered.splice(index, 1), ordered.splice(index + 1, 0, node)
      else if (op.mode === 'backward' && index > 0) ordered.splice(index, 1), ordered.splice(index - 1, 0, node)
      ordered.forEach((item, i) => { item.z = i })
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
        ...(op.edge.labelOffset ? { labelOffset: op.edge.labelOffset } : {}),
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
      const ids = flowNodeIndex(doc)
      if (op.patch.from !== undefined && !ids.has(op.patch.from)) throw new FlowError('dangling_edge', '连线起点不存在', path)
      if (op.patch.to !== undefined && !ids.has(op.patch.to)) throw new FlowError('dangling_edge', '连线终点不存在', path)
      Object.assign(edge, op.patch)
      return
    }
    if (!edge) throw new FlowError('not_found', `连线不存在：${op.id}`, path)
    doc.edges = doc.edges.filter(item => item.id !== op.id)
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const task = this.queue.then(work)
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  private async mutate(
    id: string,
    expectedRevision: number | undefined,
    work: (doc: FlowDoc, current: FlowDoc) => FlowDoc | Promise<FlowDoc>,
  ): Promise<FlowDoc> {
    return this.enqueue(async () => {
      const current = await this.get(id)
      if (expectedRevision !== undefined && current.revision !== expectedRevision) {
        throw new FlowError('revision_conflict', `流程图已更新（当前版本 ${current.revision}），请刷新后重试`, 'revision')
      }
      const next = await work(cloneFlowDoc(current), current)
      next.id = current.id
      next.revision = current.revision + 1
      next.updatedAt = new Date().toISOString()
      // 覆盖前先把旧正文存一份快照，供产物历史回退；快照失败不阻断保存。
      await this.snapshot(current.id, '修改前自动备份').catch(() => undefined)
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

  /** 快照目录：保存旧正文供产物历史回退，最多保留 10 份。 */
  private historyDir(id: string): string {
    return join(this.root, 'history', this.safeId(id))
  }

  /** 把当前正文存为一份快照，返回快照描述。 */
  async snapshot(id: string, label = ''): Promise<SnapshotEntry> {
    const raw = await readFile(this.docFile(id))
    return saveSnapshot(this.historyDir(id), '.json', raw, label)
  }

  /** 列出某个文档的历史快照（最新在前）。 */
  async snapshots(id: string): Promise<SnapshotEntry[]> {
    return listSnapshots(this.historyDir(id), '.json')
  }

  /** 回退到指定快照：先备份当前正文，再用快照内容覆盖并刷新索引。 */
  async restoreSnapshot(id: string, snapshotId: string): Promise<FlowDoc> {
    const bytes = await readSnapshot(this.historyDir(id), '.json', snapshotId)
    if (!bytes) throw new FlowError('not_found', `快照不存在：${snapshotId}`, 'path')
    const parsed = parseSnapshotDocument(bytes, `流程图 ${id}`)
    if (!Array.isArray(parsed.nodes)) {
      throw new FlowError('bad_request', `快照 ${snapshotId} 不是有效的流程图文档，已拒绝恢复`, 'doc')
    }
    await this.enqueue(async () => {
      await this.snapshot(id, '回退前自动备份')
      await this.writeDoc(parsed as unknown as FlowDoc)
    })
    return this.get(id)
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

  /** 检查 SVG 文字排版（出框 / 未居中 / 越界 / 行间重叠），供导出前自检。 */
  async checkText(id: string): Promise<SvgCheckReport> {
    const doc = await this.get(id)
    const rendered = renderFlowSvg(doc, { background: 'white' })
    return checkSvgText(rendered.svg)
  }

  async export(id: string, format: FlowExportFormat, options: { background?: 'white' | 'transparent'; scale?: number; interactive?: boolean; selected?: string[]; selectedEdge?: string } = {}): Promise<{ filename: string; type: string; body: string | Uint8Array }> {
    const doc = await this.get(id)
    const safe = (doc.title || 'flowchart').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120)
    if (format === 'json') return { filename: `${safe}.json`, type: 'application/json; charset=utf-8', body: JSON.stringify(normalizeFlowDoc(doc, { id: doc.id }), null, 2) }
    if (format === 'html') return { filename: `${safe}.html`, type: 'text/html; charset=utf-8', body: await renderViewerHtml(doc, { title: doc.title }) }
    const rendered = renderFlowSvg(doc, {
      background: options.background ?? 'white',
      interactive: options.interactive === true,
      ...(options.selected?.length ? { selected: options.selected } : {}),
      ...(options.selectedEdge ? { selectedEdge: options.selectedEdge } : {}),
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

  /**
   * 渲染 Archify 原生图类型文档（architecture/sequence/erd/...）为查看器 HTML 并落盘到导出目录。
   * @param type - 图类型。
   * @param document - Archify JSON-IR 文档。
   */
  async renderNative(type: string, document: unknown): Promise<{ path: string; filename: string; type: string; bytes: number; downloadUrl: string }> {
    if (!isNativeDiagramType(type)) throw new FlowError('unsupported_type', `不支持的图类型：${type}`, 'type')
    const rendered = await renderNativeDiagram(type, document)
    await mkdir(this.exportsDir(), { recursive: true })
    const filename = `${rendered.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || type}.html`
    const path = join(this.exportsDir(), `${Date.now()}-${filename}`)
    await writeFile(path, rendered.html, 'utf8')
    return {
      path, filename, type: 'text/html; charset=utf-8', bytes: rendered.bytes,
      downloadUrl: `/api/intelligent-work/daily/native-download?file=${encodeURIComponent(path.slice(this.exportsDir().length + 1))}`,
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
