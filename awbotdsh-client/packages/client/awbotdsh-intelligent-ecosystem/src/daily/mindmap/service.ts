/**
 * 思维导图服务：本机 JSON 存储、增量操作、XMind 互操作与导出。
 * 界面路由与 Agent 工具只经由这里。
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { pluginRoot } from '../../settings.ts'
import { listSnapshots, parseSnapshotDocument, readSnapshot, saveSnapshot, type SnapshotEntry } from '../snapshot-store.ts'
import { toMarkdown } from './markdown.ts'
import { applyOutline, serializeOutline } from './outline.ts'
import { pdfFromJpeg } from './pdf.ts'
import { rasterizeSvg } from './raster.ts'
import { renderSvg, renderThumbnailSvg } from './svg.ts'
import { themeOf } from './theme.ts'
import {
  MindMapError,
  MINDMAP_LIMITS,
  type MindMapDoc,
  type MindMapExportFormat,
  type MindMapExportOptions,
  type MindMapExportResult,
  type MindMapNode,
  type MindMapOp,
  type MindMapSheet,
  type MindMapSummaryItem,
  type MindMapStructure,
  type MindMapTheme,
} from './types.ts'
import {
  cloneDoc,
  findNodeInSheet,
  findSheet,
  newDoc,
  newSheet,
  normalizeDoc,
  sanitizeNodeStyle,
  walkSheetNodes,
} from './validate.ts'
import { exportXmind, importXmind } from './xmind/adapter.ts'

const DOC_ID = /^[a-zA-Z0-9_-]{1,80}$/u
const ASSET_NAME = /^[a-zA-Z0-9._-]{1,120}$/u
const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}

interface IndexFile {
  version: 1
  docs: MindMapSummaryItem[]
}

interface Located {
  sheet: MindMapSheet
  node: MindMapNode
  parent: MindMapNode | null
  list: MindMapNode[]
  index: number
}

function ensureId(value: unknown): string {
  const id = typeof value === 'string' && DOC_ID.test(value) ? value : randomUUID()
  return id
}

function safeAsset(name: string): string {
  const base = basename(name)
  if (!ASSET_NAME.test(base)) throw new MindMapError('invalid_asset', `非法资源名：${name}`, 'asset')
  return base
}

function locate(sheet: MindMapSheet, id: string): Located | null {
  let found: Located | null = null
  const walk = (node: MindMapNode, parent: MindMapNode | null, list: MindMapNode[]): void => {
    if (found) return
    if (node.id === id) {
      found = { sheet, node, parent, list, index: list.indexOf(node) }
      return
    }
    for (const group of [node.children, node.detached, node.callouts]) {
      for (const child of group ?? []) walk(child, node, group as MindMapNode[])
    }
  }
  walk(sheet.root, null, [sheet.root])
  return found
}

function countNodes(doc: MindMapDoc): number {
  let count = 0
  for (const sheet of doc.sheets) walkSheetNodes(sheet, () => { count += 1 })
  return count
}

function nodeIds(sheet: MindMapSheet): Set<string> {
  const ids = new Set<string>()
  walkSheetNodes(sheet, node => ids.add(node.id))
  return ids
}

function isDescendant(sheet: MindMapSheet, ancestorId: string, id: string): boolean {
  const ancestor = findNodeInSheet(sheet, ancestorId)
  if (!ancestor) return false
  let found = false
  const walk = (node: MindMapNode): void => {
    if (found) return
    if (node.id === id) {
      found = true
      return
    }
    for (const child of node.children ?? []) walk(child)
  }
  for (const child of ancestor.children ?? []) walk(child)
  return found
}

function safeFileName(value: string): string {
  return (value || 'mindmap').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120)
}

function dataUrl(name: string, bytes: Uint8Array): string {
  const mime = MIME[extname(name).toLowerCase()] ?? 'application/octet-stream'
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
}

/** 支持的图片类型：按文件头识别，扩展名只由识别结果决定，不信任调用方。 */
const IMAGE_TYPES: Array<{ ext: string; test: (bytes: Buffer) => boolean }> = [
  { ext: 'png', test: bytes => bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 },
  { ext: 'jpg', test: bytes => bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff },
  { ext: 'gif', test: bytes => bytes.length > 6 && bytes.subarray(0, 4).toString('latin1') === 'GIF8' },
  { ext: 'webp', test: bytes => bytes.length > 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP' },
  { ext: 'svg', test: bytes => /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>]*>\s*)?<svg[\s>]/iu.test(bytes.subarray(0, 1024).toString('utf8')) },
]

function detectImageType(bytes: Buffer): { ext: string } | null {
  return IMAGE_TYPES.find(item => item.test(bytes)) ?? null
}

/**
 * 从文件头简单推断像素宽高：PNG / GIF / JPEG / WEBP 直接读头部，SVG 读 viewBox 或宽高属性。
 * @param bytes - 图片字节。
 * @returns 推断出的宽高；认不出时为空对象。
 */
export function imageSize(bytes: Buffer): { width?: number; height?: number } {
  try {
    if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
      return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    }
    if (bytes.length > 10 && bytes.subarray(0, 4).toString('latin1') === 'GIF8') {
      return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) }
    }
    if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      let offset = 2
      while (offset + 9 < bytes.length) {
        if (bytes[offset] !== 0xff) { offset += 1; continue }
        const marker = bytes[offset + 1] ?? 0
        const length = bytes.readUInt16BE(offset + 2)
        // SOF0-SOF15（去掉 DHT/JPG/DAC 三个非帧头）带宽高。
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) }
        }
        offset += 2 + length
      }
      return {}
    }
    if (bytes.length > 30 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') {
      const chunk = bytes.subarray(12, 16).toString('latin1')
      if (chunk === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
      if (chunk === 'VP8L') {
        const bits = bytes.readUInt32LE(21)
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
      }
      if (chunk === 'VP8X') return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 }
      return {}
    }
    const head = bytes.subarray(0, 2048).toString('utf8')
    if (/<svg[\s>]/iu.test(head)) {
      const viewBox = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/iu.exec(head)
      if (viewBox) return { width: Math.round(Number(viewBox[1])), height: Math.round(Number(viewBox[2])) }
      const width = /\bwidth\s*=\s*["']([\d.]+)(?:px)?["']/iu.exec(head)
      const height = /\bheight\s*=\s*["']([\d.]+)(?:px)?["']/iu.exec(head)
      if (width && height) return { width: Math.round(Number(width[1])), height: Math.round(Number(height[1])) }
    }
  } catch {
    // 头部损坏时不给尺寸，布局回落到默认大小。
  }
  return {}
}

export interface MindMapServiceOptions {
  root?: string
  creatorVersion?: string
}

export class MindMapService {
  private readonly root: string
  private readonly creatorVersion: string
  private index: MindMapSummaryItem[] = []
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: MindMapServiceOptions = {}) {
    this.root = options.root ?? join(pluginRoot(), 'mindmaps')
    this.creatorVersion = options.creatorVersion ?? '0.4.4'
  }

  async init(): Promise<void> {
    await mkdir(this.root, { recursive: true })
    await this.refreshIndex()
  }

  private docFile(id: string): string {
    return join(this.root, `${ensureId(id)}.json`)
  }

  private assetDir(id: string): string {
    return join(this.root, 'assets', ensureId(id))
  }

  private exportsDir(): string {
    return join(this.root, 'exports')
  }

  private async refreshIndex(): Promise<void> {
    const docs: MindMapSummaryItem[] = []
    let names: string[] = []
    try {
      names = await readdir(this.root)
    } catch {
      names = []
    }
    for (const name of names) {
      if (!name.endsWith('.json') || name === 'index.json') continue
      const id = name.slice(0, -'.json'.length)
      if (!DOC_ID.test(id)) continue
      try {
        const raw = await readFile(this.docFile(id), 'utf8')
        const doc = normalizeDoc(JSON.parse(raw) as unknown, { id })
        docs.push({
          id,
          title: doc.title,
          sheetCount: doc.sheets.length,
          nodeCount: countNodes(doc),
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
      await stat(join(this.assetDir(id), 'thumbnail.svg'))
      return true
    } catch {
      return false
    }
  }

  list(): MindMapSummaryItem[] {
    return this.index.map(item => ({ ...item }))
  }

  async get(id: string): Promise<MindMapDoc> {
    const file = this.docFile(id)
    let raw: string
    try {
      raw = await readFile(file, 'utf8')
    } catch {
      throw new MindMapError('not_found', '思维导图不存在', 'id')
    }
    if (Buffer.byteLength(raw) > MINDMAP_LIMITS.docBytes) throw new MindMapError('doc_too_large', '思维导图超过 8MB', 'id')
    return normalizeDoc(JSON.parse(raw) as unknown, { id: ensureId(id) })
  }

  create(input: { title: string; structure?: MindMapStructure; theme?: MindMapTheme; outline?: string }): Promise<MindMapDoc> {
    return this.enqueue(async () => {
      const doc = newDoc(input.title, input.structure ?? 'logic-right', input.theme ?? 'dawn')
      if (input.outline?.trim()) {
        const merged = applyOutline(doc, input.outline, doc.sheets[0]?.id)
        merged.id = doc.id
        await this.writeDoc(merged)
        return merged
      }
      await this.writeDoc(doc)
      return doc
    })
  }

  update(id: string, patch: { title?: string; expectedRevision?: number }): Promise<MindMapDoc> {
    return this.mutate(id, patch.expectedRevision, (doc) => {
      if (patch.title !== undefined) doc.title = patch.title.slice(0, 200).trim() || doc.title
      return doc
    })
  }

  saveOutline(id: string, outline: string, expectedRevision?: number, sheetId?: string): Promise<MindMapDoc> {
    return this.mutate(id, expectedRevision, (doc, currentSheet) => applyOutline(doc, outline, currentSheet), sheetId)
  }

  replace(id: string, next: unknown, expectedRevision?: number): Promise<MindMapDoc> {
    return this.mutate(id, expectedRevision, (_doc, _sheetId, current) => {
      const normalized = normalizeDoc(next, { id: current.id })
      normalized.id = current.id
      normalized.createdAt = current.createdAt
      return normalized
    })
  }

  apply(id: string, ops: MindMapOp[], expectedRevision?: number, sheetId?: string): Promise<MindMapDoc> {
    return this.mutate(id, expectedRevision, (doc, currentSheet) => {
      let sheet = findSheet(doc, currentSheet)
      ops.forEach((op, index) => {
        if (op.op === 'addSheet') {
          const next = newSheet(op.title || `Sheet ${doc.sheets.length + 1}`, op.structure ?? 'logic-right', op.theme ?? 'dawn')
          doc.sheets.push(next)
          sheet = next
          return
        }
        if (op.op === 'removeSheet') {
          if (doc.sheets.length <= 1) throw new MindMapError('cannot_remove_last_sheet', '至少保留一个工作表', `ops[${index}]`)
          doc.sheets = doc.sheets.filter(item => item.id !== op.sheetId)
          sheet = doc.sheets[0] as MindMapSheet
          return
        }
        if (op.op === 'renameSheet') {
          const target = doc.sheets.find(item => item.id === op.sheetId)
          if (!target) throw new MindMapError('not_found', '工作表不存在', `ops[${index}]`)
          target.title = op.title.slice(0, 200).trim() || target.title
          return
        }
        this.applyOp(doc, sheet, op, `ops[${index}]`)
      })
      return doc
    }, sheetId)
  }

  private applyOp(_doc: MindMapDoc, sheet: MindMapSheet, op: MindMapOp, path: string): void {
    // 工作表级操作在 apply() 里已消费；这里收窄类型，防止 addSheet 等落到节点分支。
    if (op.op === 'addSheet' || op.op === 'removeSheet' || op.op === 'renameSheet') return
    if (op.op === 'setStructure') {
      sheet.structure = op.structure
      return
    }
    if (op.op === 'setTheme') {
      sheet.theme = op.theme
      return
    }
    if (op.op === 'addRelationship') {
      const ids = nodeIds(sheet)
      if (!ids.has(op.from) || !ids.has(op.to)) throw new MindMapError('dangling_relationship', '关系线端点不存在', path)
      sheet.relationships = [...(sheet.relationships ?? []), {
        id: randomUUID(),
        from: op.from,
        to: op.to,
        ...(op.label ? { label: op.label.slice(0, 200) } : {}),
      }]
      return
    }
    if (op.op === 'removeRelationship') {
      sheet.relationships = (sheet.relationships ?? []).filter(relation => relation.id !== op.id)
      if (!sheet.relationships.length) delete sheet.relationships
      return
    }
    if (op.op === 'updateRelationship') {
      const relation = (sheet.relationships ?? []).find(item => item.id === op.id)
      if (!relation) throw new MindMapError('not_found', `关系线不存在：${op.id}`, path)
      if (op.label !== undefined) {
        if (op.label) relation.label = op.label.slice(0, 200)
        else delete relation.label
      }
      return
    }
    if (op.op === 'removeBoundary') {
      const owner = locate(sheet, op.ownerId)
      const list = owner?.node.boundaries ?? []
      const index = list.findIndex(item => item.id === op.id)
      if (!owner || index < 0) throw new MindMapError('not_found', `外框不存在：${op.id}`, path)
      list.splice(index, 1)
      if (!list.length) delete owner.node.boundaries
      return
    }
    if (op.op === 'removeSummary') {
      const owner = locate(sheet, op.ownerId)
      const list = owner?.node.summaries ?? []
      const index = list.findIndex(item => item.id === op.id)
      if (!owner || index < 0) throw new MindMapError('not_found', `概要不存在：${op.id}`, path)
      list.splice(index, 1)
      if (!list.length) delete owner.node.summaries
      return
    }
    if (op.op === 'add') {
      const parent = locate(sheet, op.parentId)
      if (!parent) throw new MindMapError('not_found', `父节点不存在：${op.parentId}`, path)
      const children = parent.node.children ?? (parent.node.children = [])
      const node: MindMapNode = {
        id: op.node.id && !nodeIds(sheet).has(op.node.id) ? op.node.id : randomUUID(),
        text: op.node.text.slice(0, MINDMAP_LIMITS.text),
        ...(op.node.note ? { note: op.node.note.slice(0, MINDMAP_LIMITS.note) } : {}),
        ...(op.node.href ? { href: op.node.href } : {}),
        ...(op.node.labels?.length ? { labels: op.node.labels.slice(0, MINDMAP_LIMITS.labels) } : {}),
        ...(op.node.markers?.length ? { markers: op.node.markers.slice(0, MINDMAP_LIMITS.markers) } : {}),
      }
      const index = op.index === undefined ? children.length : Math.max(0, Math.min(children.length, op.index))
      children.splice(index, 0, node)
      return
    }
    const target = locate(sheet, op.id)
    if (!target) throw new MindMapError('not_found', `节点不存在：${op.id}`, path)
    if (op.op === 'setPosition') {
      // 自由主题的摆放坐标：限幅避免离画布太远；任一轴为 null 即清除，回到自动布局。
      if (op.x === null || op.y === null) {
        delete target.node.position
        return
      }
      const x = Number(op.x)
      const y = Number(op.y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new MindMapError('invalid_position', '摆放坐标必须是有限数字', path)
      }
      const limit = (value: number): number => Math.max(-5000, Math.min(5000, value))
      target.node.position = { x: limit(x), y: limit(y) }
      return
    }
    if (op.op === 'addBoundary') {
      target.node.boundaries = [...(target.node.boundaries ?? []), {
        id: randomUUID(),
        range: op.range ?? 'master',
        ...(op.text ? { text: op.text.slice(0, 500) } : {}),
      }]
      return
    }
    if (op.op === 'addSummary') {
      const count = target.node.children?.length ?? 0
      if (!count) throw new MindMapError('no_children', '摘要需要节点至少有一个子节点', path)
      target.node.summaries = [...(target.node.summaries ?? []), {
        id: randomUUID(),
        range: op.range ?? [0, count],
        text: op.text.slice(0, MINDMAP_LIMITS.text),
      }]
      return
    }
    if (op.op === 'update') {
      const patch = op.patch
      if (patch.text !== undefined) target.node.text = patch.text.slice(0, MINDMAP_LIMITS.text)
      if (patch.note !== undefined) {
        if (patch.note) target.node.note = patch.note.slice(0, MINDMAP_LIMITS.note)
        else delete target.node.note
      }
      if (patch.href !== undefined) {
        if (patch.href) target.node.href = patch.href.slice(0, 2000)
        else delete target.node.href
      }
      if (patch.labels !== undefined) {
        const labels = patch.labels.filter(Boolean).slice(0, MINDMAP_LIMITS.labels)
        if (labels.length) target.node.labels = labels
        else delete target.node.labels
      }
      if (patch.markers !== undefined) {
        const markers = patch.markers.filter(Boolean).slice(0, MINDMAP_LIMITS.markers)
        if (markers.length) target.node.markers = markers
        else delete target.node.markers
      }
      if (patch.collapsed !== undefined) {
        if (patch.collapsed) target.node.collapsed = true
        else delete target.node.collapsed
      }
      if (patch.width !== undefined) {
        if (patch.width > 0) target.node.width = Math.min(MINDMAP_LIMITS.width, Math.max(60, patch.width))
        else delete target.node.width
      }
      if (patch.style !== undefined) {
        if (patch.style === null) delete target.node.style
        else target.node.style = sanitizeNodeStyle(patch.style)
      }
      if (patch.image !== undefined) {
        // 只接受本机资源引用（awb-asset:）或 http(s)/data 图片；图片字节由 saveImage 落到资源目录。
        const image = patch.image
        if (image === null) delete target.node.image
        else {
          const src = typeof image.src === 'string' ? image.src.trim() : ''
          if (!src || !(/^awb-asset:[a-zA-Z0-9._-]{1,120}$/u.test(src) || /^(?:https?:|data:image\/)/u.test(src))) {
            throw new MindMapError('invalid_image', '图片地址必须是 awb-asset: 资源名、http(s) 链接或 data:image 数据', `${path}.patch.image.src`)
          }
          const width = Math.floor(Number(image.width) || 0)
          const height = Math.floor(Number(image.height) || 0)
          target.node.image = {
            src: src.slice(0, 4000),
            ...(width > 0 ? { width: Math.min(4000, width) } : {}),
            ...(height > 0 ? { height: Math.min(4000, height) } : {}),
          }
        }
      }
      return
    }
    if (target.node.id === sheet.root.id) throw new MindMapError('cannot_modify_root', '根节点不能移动或删除', path)
    if (op.op === 'remove') {
      if (target.node.children?.length) {
        throw new MindMapError('has_children', '该节点仍有子节点；请先移动或删除子节点', path)
      }
      target.list.splice(target.index, 1)
      if (sheet.relationships) {
        const next = sheet.relationships.filter(relation => relation.from !== target.node.id && relation.to !== target.node.id)
        if (next.length) sheet.relationships = next
        else delete sheet.relationships
      }
      return
    }
    if (isDescendant(sheet, target.node.id, op.parentId)) {
      throw new MindMapError('invalid_move', '不能把节点移动到自己的子树里', path)
    }
    const parent = locate(sheet, op.parentId)
    if (!parent) throw new MindMapError('not_found', `父节点不存在：${op.parentId}`, path)
    target.list.splice(target.index, 1)
    const children = parent.node.children ?? (parent.node.children = [])
    const index = op.index === undefined ? children.length : Math.max(0, Math.min(children.length, op.index))
    children.splice(index, 0, target.node)
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const task = this.queue.then(work)
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  private async mutate(
    id: string,
    expectedRevision: number | undefined,
    work: (doc: MindMapDoc, sheetId: string, current: MindMapDoc) => MindMapDoc,
    sheetId?: string,
  ): Promise<MindMapDoc> {
    return this.enqueue(async () => {
      const current = await this.get(id)
      if (expectedRevision !== undefined && current.revision !== expectedRevision) {
        throw new MindMapError('revision_conflict', `文档已更新（当前版本 ${current.revision}），请刷新后重试`, 'revision')
      }
      const next = work(cloneDoc(current), sheetId ?? current.sheets[0]?.id ?? '', current)
      next.id = current.id
      next.revision = current.revision + 1
      next.updatedAt = new Date().toISOString()
      // 覆盖前先把旧正文存一份快照，供产物历史回退；快照失败不阻断保存。
      await this.snapshot(current.id, '修改前自动备份').catch(() => undefined)
      await this.writeDoc(next)
      return next
    })
  }

  private async writeDoc(doc: MindMapDoc): Promise<void> {
    const normalized = normalizeDoc(doc, { id: doc.id })
    normalized.revision = doc.revision
    normalized.updatedAt = doc.updatedAt
    normalized.createdAt = doc.createdAt
    const bytes = Buffer.from(JSON.stringify(normalized), 'utf8')
    if (bytes.byteLength > MINDMAP_LIMITS.docBytes) throw new MindMapError('doc_too_large', '思维导图超过 8MB', 'doc')
    await mkdir(this.assetDir(normalized.id), { recursive: true })
    await this.atomicWrite(this.docFile(normalized.id), bytes)
    const first = normalized.sheets[0]
    if (first) {
      try {
        const thumbnail = renderThumbnailSvg(first)
        await writeFile(join(this.assetDir(normalized.id), 'thumbnail.svg'), Buffer.from(thumbnail, 'utf8'))
      } catch {
        // 缩略图失败不影响文档保存。
      }
    }
    this.index = [
      {
        id: normalized.id,
        title: normalized.title,
        sheetCount: normalized.sheets.length,
        nodeCount: countNodes(normalized),
        updatedAt: normalized.updatedAt,
        hasThumbnail: await this.hasThumb(normalized.id),
      },
      ...this.index.filter(item => item.id !== normalized.id),
    ]
    await this.persistIndex()
  }

  /** 快照目录：保存旧正文供产物历史回退，最多保留 10 份。 */
  private historyDir(id: string): string {
    return join(this.root, 'history', ensureId(id))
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
  async restoreSnapshot(id: string, snapshotId: string): Promise<MindMapDoc> {
    const bytes = await readSnapshot(this.historyDir(id), '.json', snapshotId)
    if (!bytes) throw new MindMapError('not_found', `快照不存在：${snapshotId}`, 'path')
    const parsed = parseSnapshotDocument(bytes, `思维导图 ${id}`)
    if (!Array.isArray(parsed.sheets)) {
      throw new MindMapError('bad_request', `快照 ${snapshotId} 不是有效的思维导图文档，已拒绝恢复`, 'doc')
    }
    await this.enqueue(async () => {
      await this.snapshot(id, '回退前自动备份')
      await this.writeDoc(parsed as unknown as MindMapDoc)
    })
    return this.get(id)
  }

  async remove(id: string): Promise<void> {
    await this.enqueue(async () => {
      await rm(this.docFile(id), { force: true })
      await rm(this.assetDir(id), { recursive: true, force: true })
      this.index = this.index.filter(item => item.id !== id)
      await this.persistIndex()
    })
  }

  async importXmindBytes(bytes: Uint8Array, title?: string): Promise<MindMapDoc> {
    if (bytes.byteLength > MINDMAP_LIMITS.importBytes) throw new MindMapError('import_too_large', '导入文件超过 50MB', 'file')
    const imported = importXmind(bytes, title)
    const id = randomUUID()
    imported.doc.id = id
    imported.doc.revision = 0
    return this.enqueue(async () => {
      await mkdir(this.assetDir(id), { recursive: true })
      for (const [name, data] of imported.resources) {
        const safe = safeAsset(name)
        await writeFile(join(this.assetDir(id), safe), data)
      }
      await this.writeDoc(imported.doc)
      return imported.doc
    })
  }

  async importXmindFile(path: string, title?: string): Promise<MindMapDoc> {
    const info = await stat(path).catch(() => null)
    if (!info || !info.isFile()) throw new MindMapError('not_found', '导入文件不存在', 'path')
    if (info.size > MINDMAP_LIMITS.importBytes) throw new MindMapError('import_too_large', '导入文件超过 50MB', 'path')
    return this.importXmindBytes(new Uint8Array(await readFile(path)), title)
  }

  async assetFile(id: string, name: string): Promise<{ path: string; type: string }> {
    const safe = safeAsset(name)
    const path = join(this.assetDir(id), safe)
    const info = await stat(path).catch(() => null)
    if (!info || !info.isFile()) throw new MindMapError('not_found', '资源不存在', 'asset')
    return { path, type: MIME[extname(safe).toLowerCase()] ?? 'application/octet-stream' }
  }

  /**
   * 保存一张插入节点的图片：校验 MIME 与大小，写入文档资源目录并返回安全文件名与宽高。
   * @param id - 文档 id。
   * @param base64 - 图片字节的 base64（可带 data: 前缀）。
   * @param filename - 原始文件名，只用于取基名与提示。
   * @returns 资源名（可直接拼成 `awb-asset:` 引用）与推断出的宽高。
   */
  async saveImage(id: string, base64: string, filename: string): Promise<{ name: string; width?: number; height?: number }> {
    const raw = typeof base64 === 'string' ? base64.replace(/^data:[^,]*,/u, '').trim() : ''
    if (!raw) throw new MindMapError('invalid_image', '缺少图片内容', 'base64')
    const bytes = Buffer.from(raw, 'base64')
    if (!bytes.byteLength) throw new MindMapError('invalid_image', '图片内容不是有效的 base64', 'base64')
    if (bytes.byteLength > MINDMAP_LIMITS.imageBytes) {
      throw new MindMapError('image_too_large', `图片超过 ${Math.round(MINDMAP_LIMITS.imageBytes / 1024 / 1024)}MB`, 'base64')
    }
    const detected = detectImageType(bytes)
    if (!detected) throw new MindMapError('invalid_image_type', '只支持 png/jpg/jpeg/gif/webp/svg 图片', 'base64')
    const base = basename(filename || 'image').replace(/\.[^.]*$/u, '').replace(/[^a-zA-Z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'image'
    const name = safeAsset(`${base.slice(0, 80)}-${randomUUID().slice(0, 8)}.${detected.ext}`)
    return this.enqueue(async () => {
      await mkdir(this.assetDir(id), { recursive: true })
      await writeFile(join(this.assetDir(id), name), bytes)
      return { name, ...imageSize(bytes) }
    })
  }

  private async imageData(doc: MindMapDoc): Promise<(src: string) => string | null> {
    const cache = new Map<string, string>()
    for (const sheet of doc.sheets) {
      walkSheetNodes(sheet, (node) => {
        const src = node.image?.src
        if (!src?.startsWith('awb-asset:')) return
        cache.set(src, '')
      })
    }
    for (const src of cache.keys()) {
      const name = safeAsset(src.slice('awb-asset:'.length))
      try {
        const bytes = await readFile(join(this.assetDir(doc.id), name))
        cache.set(src, dataUrl(name, bytes))
      } catch {
        cache.set(src, '')
      }
    }
    return (src) => {
      const value = cache.get(src)
      return value ? value : null
    }
  }

  async export(id: string, format: MindMapExportFormat, options: MindMapExportOptions = {}): Promise<MindMapExportResult> {
    const doc = await this.get(id)
    const sheet = findSheet(doc, options.sheetId)
    const safe = safeFileName(doc.title)
    if (format === 'json') return { filename: `${safe}.json`, type: 'application/json; charset=utf-8', body: JSON.stringify(normalizeDoc(doc, { id: doc.id }), null, 2) }
    if (format === 'outline') return { filename: `${safe}.outline.md`, type: 'text/markdown; charset=utf-8', body: serializeOutline(doc, sheet.id) }
    if (format === 'md') return {
      filename: `${safe}.md`,
      type: 'text/markdown; charset=utf-8',
      body: toMarkdown(doc, {
        ...(options.sheetId ? { sheetId: options.sheetId } : {}),
        includeNotes: options.includeNotes ?? true,
        includeMeta: true,
      }),
    }
    const resolver = await this.imageData(doc)
    if (format === 'svg') {
      const rendered = renderSvg(sheet, {
        background: options.background ?? 'theme',
        resolveImage: resolver,
        interactive: options.interactive === true,
      })
      return { filename: `${safe}.svg`, type: 'image/svg+xml', body: rendered.svg }
    }
    if (format === 'xmind') {
      const assets = new Map<string, Uint8Array>()
      for (const docSheet of doc.sheets) {
        walkSheetNodes(docSheet, (node) => {
          const src = node.image?.src
          if (src?.startsWith('awb-asset:')) {
            const name = safeAsset(src.slice('awb-asset:'.length))
            if (!assets.has(name)) assets.set(name, new Uint8Array())
          }
        })
      }
      for (const name of assets.keys()) {
        try {
          assets.set(name, new Uint8Array(await readFile(join(this.assetDir(doc.id), name))))
        } catch {
          assets.delete(name)
        }
      }
      const body = exportXmind(doc, {
        creatorVersion: this.creatorVersion,
        readAsset: name => assets.get(safeAsset(name)) ?? null,
      })
      return { filename: `${safe}.xmind`, type: 'application/zip', body }
    }
    const scale = Math.min(4, Math.max(1, options.scale ?? (format === 'pdf' ? 3 : 2)))
    const background = options.background ?? 'theme'
    const svg = renderSvg(sheet, {
      background: background === 'transparent' && format !== 'png' ? 'white' : background,
      resolveImage: resolver,
    })
    if (format === 'png' || format === 'jpg') {
      const bytes = await rasterizeSvg(svg.svg, {
        format: format === 'png' ? 'png' : 'jpeg',
        scale,
        ...(background !== 'transparent' ? { background: background === 'white' ? '#ffffff' : themeOf(sheet.theme).background } : {}),
      })
      return {
        filename: `${safe}.${format === 'png' ? 'png' : 'jpg'}`,
        type: format === 'png' ? 'image/png' : 'image/jpeg',
        body: bytes,
      }
    }
    const jpeg = await rasterizeSvg(svg.svg, {
      format: 'jpeg',
      scale,
      background: background === 'white' ? '#ffffff' : themeOf(sheet.theme).background,
    })
    const body = pdfFromJpeg(jpeg, svg.width * scale, svg.height * scale, {
      title: doc.title,
      pageSize: options.pageSize ?? 'a4',
      orientation: options.orientation ?? 'auto',
    })
    return { filename: `${safe}.pdf`, type: 'application/pdf', body }
  }

  async writeExport (
    id: string,
    format: MindMapExportFormat,
    options: MindMapExportOptions = {},
  ): Promise<{ path: string; filename: string; type: string; bytes: number }> {
    const exported = await this.export(id, format, options)
    await mkdir(this.exportsDir(), { recursive: true })
    const filename = `${Date.now()}-${exported.filename}`
    const path = join(this.exportsDir(), filename)
    const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
    await writeFile(path, bytes)
    return { path, filename: exported.filename, type: exported.type, bytes: bytes.byteLength }
  }
}
