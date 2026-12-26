/** 原型服务：本机 JSON/资源存储、导入、增量编辑与导出。界面与工具只经由这里。 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pluginRoot } from '../../settings.ts'
import { listSnapshots, parseSnapshotDocument, readSnapshot, saveSnapshot, type SnapshotEntry } from '../snapshot-store.ts'
import { pdfFromJpegs } from './pdf.ts'
import { rasterizeSvg } from './raster.ts'
import { renderHtml, renderMarkdown, renderSvg, renderTextSheet, type RenderAsset } from './render.ts'
import { packPackage, readPackage } from './package.ts'
import { designTokensOf, getDesignTemplate } from './library.ts'
import { extractTemplateHtml, sanitizeHtml } from './html.ts'
import {
  applyPatch,
  findNode,
  newDoc,
  normalizeDoc,
  nowIso,
  safeFileName,
  walkNodes,
} from './validate.ts'
import {
  PROTOTYPE_LIMITS,
  PrototypeError,
  type PrototypeDoc,
  type PrototypeExportOptions,
  type PrototypeExportResult,
  type PrototypeFormat,
  type PrototypeNode,
  type PrototypeOp,
  type PrototypePage,
  type PrototypeMediaBridge,
  type PrototypeSummaryItem,
  type TextChange,
} from './types.ts'

const DOC_ID = /^[a-zA-Z0-9_-]{1,80}$/u
const ASSET_NAME = /^[a-f0-9]{64}\.(png|jpg)$/u

interface IndexFile {
  version: 1
  docs: PrototypeSummaryItem[]
}

interface AssetFile {
  path: string
  type: string
}

function ensureId(value: unknown): string {
  return typeof value === 'string' && DOC_ID.test(value) ? value : randomUUID()
}

function countNodeList(nodes: PrototypeNode[]): number {
  let count = 0
  for (const node of nodes) {
    count += 1
    if (node.children) count += countNodeList(node.children)
    for (const state of node.states ?? []) count += countNodeList(state.nodes)
  }
  return count
}

function countNodes(pages: PrototypePage[]): number {
  return pages.reduce((total, page) => total + countNodeList(page.nodes), 0)
}

function mimeOf(ext: string): string {
  return ext === 'png' ? 'image/png' : 'image/jpeg'
}


/** 标题与设计绑定的增量修改；systemId/templateId 传 null 表示解绑。 */
export interface PrototypeUpdatePatch {
  title?: string
  expectedRevision?: number
  systemId?: string | null
  templateId?: string | null
}

/** 按提示词生成图片的输入：坐标与尺寸缺省时用 80,80 与 320×200。 */
export interface GenerateImageInput {
  prompt: string
  pageId?: string
  x?: number
  y?: number
  w?: number
  h?: number
  model?: string
  size?: string
}

/** AI 设计的输入与结果：设计器由日常工作域装配，服务不直接持有模型。 */
export interface DesignInput {
  prompt: string
  pageId?: string
  selectedNodeId?: string
}

export interface DesignResult {
  doc: PrototypeDoc
  reply: string
  ops: number
}

export interface PrototypeDesignerLike {
  turn(doc: PrototypeDoc, input: DesignInput, signal?: AbortSignal): Promise<{ reply: string; ops: PrototypeOp[] }>
}

export interface PrototypeServiceOptions {
  root?: string
  /** 图片生成桥：宿主注入 awbotdsh-api-link 的媒体接口；缺省时生成入口报可行动错误。 */
  media?: PrototypeMediaBridge | null
}

export class PrototypeService {
  private readonly root: string
  private readonly media: PrototypeMediaBridge | null
  private index: PrototypeSummaryItem[] = []
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: PrototypeServiceOptions = {}) {
    this.root = options.root ?? join(pluginRoot(), 'prototypes')
    this.media = options.media ?? null
  }

  async init(): Promise<void> {
    await mkdir(this.root, { recursive: true })
    await this.refreshIndex()
  }

  private docDir(id: string): string {
    return join(this.root, ensureId(id))
  }

  private docFile(id: string): string {
    return join(this.docDir(id), 'prototype.json')
  }

  private assetsDir(id: string): string {
    return join(this.docDir(id), 'assets')
  }

  private exportsDir(id: string): string {
    return join(this.docDir(id), 'exports')
  }

  private async atomicWrite(file: string, bytes: Uint8Array | string): Promise<void> {
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`
    await writeFile(temp, bytes)
    await rename(temp, file)
  }

  private async refreshIndex(): Promise<void> {
    const docs: PrototypeSummaryItem[] = []
    let names: string[] = []
    try {
      names = await readdir(this.root)
    } catch {
      names = []
    }
    for (const name of names) {
      if (!DOC_ID.test(name)) continue
      const file = join(this.root, name, 'prototype.json')
      try {
        const raw = await readFile(file, 'utf8')
        if (Buffer.byteLength(raw) > PROTOTYPE_LIMITS.docBytes) continue
        const parsed: unknown = JSON.parse(raw)
        if (typeof parsed !== 'object' || parsed === null) continue
        if ((parsed as { version?: unknown }).version !== 1) continue
        const doc = parsed as PrototypeDoc
        if (!Array.isArray(doc.pages)) continue
        docs.push({
          id: name,
          title: doc.title,
          pageCount: doc.pages.length,
          nodeCount: countNodes(doc.pages),
          updatedAt: doc.updatedAt,
          sourceKind: doc.source?.kind === 'rp' ? 'rp' : 'created',
          ...(doc.source?.axureVersion ? { axureVersion: doc.source.axureVersion } : {}),
          hasThumbnail: await this.hasThumb(name),
        })
      } catch {
        continue
      }
    }
    docs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    this.index = docs
    await this.atomicWrite(join(this.root, 'index.json'), JSON.stringify({ version: 1, docs } satisfies IndexFile))
  }

  private async hasThumb(id: string): Promise<boolean> {
    try {
      await stat(join(this.docDir(id), 'thumbnail.svg'))
      return true
    } catch {
      return false
    }
  }

  private async writeThumb(id: string, doc: PrototypeDoc): Promise<void> {
    const page = doc.pages[0]
    if (!page) return
    try {
      const assets = await this.loadAssets(doc)
      const svg = renderSvg(doc, page, assets.lookup)
      await this.atomicWrite(join(this.docDir(id), 'thumbnail.svg'), svg)
      this.index = this.index.map(item => item.id === id ? { ...item, hasThumbnail: true } : item)
      await this.atomicWrite(join(this.root, 'index.json'), JSON.stringify({ version: 1, docs: this.index } satisfies IndexFile))
    } catch {
      // 缩略图失败不影响导入；列表回退为无缩略图。
    }
  }

  list(): PrototypeSummaryItem[] {
    return this.index.map(item => ({ ...item }))
  }

  async get(id: string): Promise<PrototypeDoc> {
    if (!DOC_ID.test(id)) throw new PrototypeError('not_found', '原型不存在', 'id')
    let raw: string
    try {
      raw = await readFile(this.docFile(id), 'utf8')
    } catch {
      throw new PrototypeError('not_found', '原型不存在', 'id')
    }
    if (Buffer.byteLength(raw) > PROTOTYPE_LIMITS.docBytes) throw new PrototypeError('doc_too_large', '原型源码超过 64MB', 'id')
    return JSON.parse(raw) as PrototypeDoc
  }

  private async persist(id: string, doc: PrototypeDoc): Promise<PrototypeDoc> {
    doc.updatedAt = nowIso()
    const raw = JSON.stringify(doc)
    if (Buffer.byteLength(raw) > PROTOTYPE_LIMITS.docBytes) throw new PrototypeError('doc_too_large', '原型源码超过 64MB', 'id')
    await mkdir(this.docDir(id), { recursive: true })
    await this.atomicWrite(this.docFile(id), raw)
    const summary: PrototypeSummaryItem = {
      id,
      title: doc.title,
      pageCount: doc.pages.length,
      nodeCount: countNodes(doc.pages),
      updatedAt: doc.updatedAt,
      sourceKind: doc.source?.kind === 'rp' ? 'rp' : 'created',
      ...(doc.source?.axureVersion ? { axureVersion: doc.source.axureVersion } : {}),
      hasThumbnail: await this.hasThumb(id),
    }
    this.index = [summary, ...this.index.filter(item => item.id !== id)]
    await this.atomicWrite(join(this.root, 'index.json'), JSON.stringify({ version: 1, docs: this.index } satisfies IndexFile))
    return doc
  }

  create(input: { title: string; width?: number; height?: number }): Promise<PrototypeDoc> {
    return this.enqueue(async () => {
      const doc = newDoc(input.title, input.width, input.height)
      await mkdir(this.docDir(doc.id), { recursive: true })
      await this.persist(doc.id, doc)
      await this.writeThumb(doc.id, doc)
      return doc
    })
  }

  /**
   * 按模板新建：模板的 example.html 成为第一页的原生 HTML，
   * 文档记录模板与设计系统绑定，后续 AI 设计据此带上对应上下文。
   */
  createFromTemplate(input: { templateId: string; systemId?: string; title?: string }): Promise<PrototypeDoc> {
    return this.enqueue(async () => {
      const template = getDesignTemplate(input.templateId)
      if (!template) throw new PrototypeError('template_not_found', `模板不存在：${input.templateId}`, 'import')
      const doc = newDoc(input.title || template.name)
      const page = doc.pages[0]
      if (page && template.example) {
        const extracted = extractTemplateHtml(template.example)
        const html = sanitizeHtml(extracted.body)
        if (html) page.html = html
        if (extracted.styles) page.css = extracted.styles.slice(0, PROTOTYPE_LIMITS.pageCss)
      }
      doc.design = { templateId: template.id, ...(input.systemId ? { systemId: input.systemId } : {}) }
      await mkdir(this.docDir(doc.id), { recursive: true })
      await this.persist(doc.id, doc)
      await this.writeThumb(doc.id, doc)
      return doc
    })
  }

  /** 导入 HTML 文件包（zip）：prototype.json 为文档，assets/ 为图片原件。 */
  importPackage(bytes: Uint8Array, options: { title?: string } = {}): Promise<PrototypeDoc> {
    return this.enqueue(async () => {
      const id = randomUUID()
      const result = readPackage(bytes, { id, ...(options.title ? { title: options.title } : {}) })
      const doc = result.doc
      await mkdir(this.assetsDir(doc.id), { recursive: true })
      for (const [name, asset] of result.assets) await writeFile(join(this.assetsDir(doc.id), name), asset.bytes)
      await this.persist(doc.id, doc)
      await this.writeThumb(doc.id, doc)
      return doc
    })
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  private async mutate(id: string, expectedRevision: number | undefined, change: (doc: PrototypeDoc) => void): Promise<PrototypeDoc> {
    return this.enqueue(async () => {
      const doc = await this.get(id)
      if (expectedRevision !== undefined && doc.revision !== expectedRevision) {
        throw new PrototypeError('revision_conflict', `文档已在别处更新（当前版本 ${doc.revision}，期望 ${expectedRevision}）；请先重新读取`, 'revision')
      }
      change(doc)
      // 覆盖前先把旧正文存一份快照，供产物历史回退；快照失败不阻断保存。
      await this.snapshot(id, '修改前自动备份').catch(() => undefined)
      doc.revision += 1
      return this.persist(id, doc)
    })
  }

  update(id: string, patch: PrototypeUpdatePatch): Promise<PrototypeDoc> {
    return this.mutate(id, patch.expectedRevision, (doc) => {
      if (patch.title !== undefined) doc.title = patch.title.trim().slice(0, PROTOTYPE_LIMITS.title) || doc.title
      if (patch.systemId !== undefined || patch.templateId !== undefined) {
        const systemId = patch.systemId === undefined ? doc.design?.systemId : patch.systemId || undefined
        const templateId = patch.templateId === undefined ? doc.design?.templateId : patch.templateId || undefined
        if (systemId || templateId) doc.design = { ...(systemId ? { systemId } : {}), ...(templateId ? { templateId } : {}) }
        else delete doc.design
      }
    })
  }

  replace(id: string, next: unknown, expectedRevision?: number): Promise<PrototypeDoc> {
    return this.mutate(id, expectedRevision, (doc) => {
      const normalized = normalizeDoc(next, { id: doc.id })
      doc.title = normalized.title
      doc.canvas = normalized.canvas
      doc.pages = normalized.pages
      if (normalized.variables) doc.variables = normalized.variables
      else delete doc.variables
      doc.assets = { ...doc.assets, ...normalized.assets }
    })
  }

  apply(id: string, ops: PrototypeOp[], expectedRevision?: number): Promise<PrototypeDoc> {
    if (!Array.isArray(ops) || ops.length > PROTOTYPE_LIMITS.ops) {
      return Promise.reject(new PrototypeError('too_many_ops', `一次最多 ${PROTOTYPE_LIMITS.ops} 个操作`, 'format'))
    }
    return this.mutate(id, expectedRevision, (doc) => {
      ops.forEach((op, index) =>{  applyOp(doc, op, `ops[${index}]`) })
    })
  }

  /**
   * AI 设计：模型给出 reply 与一组操作，操作在 revision 保护下整批应用；
   * 没有操作时只返回说明，不改文档。
   */
  async design(
    id: string,
    designer: PrototypeDesignerLike,
    input: DesignInput,
    expectedRevision?: number,
  ): Promise<DesignResult> {
    const doc = await this.get(id)
    if (expectedRevision !== undefined && doc.revision !== expectedRevision) {
      throw new PrototypeError('revision_conflict', `文档已在别处更新（当前版本 ${doc.revision}，期望 ${expectedRevision}）；请先重新读取`, 'revision')
    }
    const result = await designer.turn(doc, input)
    if (!result.ops.length) return { doc, reply: result.reply, ops: 0 }
    const next = await this.apply(id, result.ops, expectedRevision)
    return { doc: next, reply: result.reply, ops: result.ops.length }
  }

  textPatch(id: string, changes: TextChange[], expectedRevision?: number): Promise<PrototypeDoc> {
    if (!Array.isArray(changes) || changes.length > PROTOTYPE_LIMITS.textChanges) {
      return Promise.reject(new PrototypeError('too_many_changes', `一次最多 ${PROTOTYPE_LIMITS.textChanges} 条文字修改`, 'format'))
    }
    return this.mutate(id, expectedRevision, (doc) => {
      changes.forEach((change, index) => {
        let found = false
        for (const page of doc.pages) {
          const located = findNode(page.nodes, change.nodeId, page)
          if (!located) continue
          found = true
          if (change.text !== undefined) located.node.text = change.text.slice(0, PROTOTYPE_LIMITS.text)
          if (change.note !== undefined) located.node.note = change.note.slice(0, PROTOTYPE_LIMITS.note)
          break
        }
        if (!found) throw new PrototypeError('not_found', `节点不存在：${change.nodeId}（changes[${index}]）`, 'node')
      })
    })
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
  async restoreSnapshot(id: string, snapshotId: string): Promise<PrototypeDoc> {
    const bytes = await readSnapshot(this.historyDir(id), '.json', snapshotId)
    if (!bytes) throw new PrototypeError('not_found', `快照不存在：${snapshotId}`, 'path')
    const parsed = parseSnapshotDocument(bytes, `原型 ${id}`)
    if (!Array.isArray(parsed.pages)) {
      throw new PrototypeError('bad_request', `快照 ${snapshotId} 不是有效的原型文档，已拒绝恢复`, 'json')
    }
    await this.enqueue(async () => {
      await this.snapshot(id, '回退前自动备份')
      await this.persist(id, parsed as unknown as PrototypeDoc)
    })
    return this.get(id)
  }

  remove(id: string): Promise<void> {
    return this.enqueue(async () => {
      await rm(this.docDir(id), { recursive: true, force: true })
      this.index = this.index.filter(item => item.id !== id)
      await this.atomicWrite(join(this.root, 'index.json'), JSON.stringify({ version: 1, docs: this.index } satisfies IndexFile))
    })
  }

  report(id: string): Promise<PrototypeDoc['importReport']> {
    return this.get(id).then(doc => doc.importReport)
  }

  async loadAssets(doc: PrototypeDoc): Promise<{ map: Map<string, RenderAsset>; lookup: (id: string) => RenderAsset | undefined }> {
    const map = new Map<string, RenderAsset>()
    for (const [name, meta] of Object.entries(doc.assets)) {
      if (!ASSET_NAME.test(name)) continue
      try {
        const bytes = await readFile(join(this.assetsDir(doc.id), name))
        map.set(name, { bytes: new Uint8Array(bytes), mime: mimeOf(meta.ext) })
      } catch {
        continue
      }
    }
    return { map, lookup: id => map.get(id) }
  }

  async assetFile(id: string, name: string): Promise<AssetFile> {
    if (!DOC_ID.test(id) || !ASSET_NAME.test(name)) throw new PrototypeError('not_found', '资源不存在', 'asset')
    const path = join(this.assetsDir(id), name)
    const info = await stat(path).catch(() => null)
    if (!info?.isFile()) throw new PrototypeError('not_found', '资源不存在', 'asset')
    return { path, type: mimeOf(name.endsWith('.png') ? 'png' : 'jpg') }
  }

  /**
   * 按提示词生成图片并存入文档资源：调用媒体桥（awbotdsh-api-link），
   * 下载第一张结果，按 sha256 命名后写入 assets/，同时在当前页面放一个图片元素。
   * @returns 新资源名、元素 id 与生成模型。
   */
  async generateImage(id: string, input: GenerateImageInput): Promise<{ asset: string; nodeId: string; model: string }> {
    const prompt = input.prompt.trim().slice(0, 4_000)
    if (!prompt) throw new PrototypeError('empty_prompt', '请填写图片提示词', 'json')
    if (!this.media?.imageGenerate) {
      throw new PrototypeError('media_unavailable', '图片生成不可用：请安装并启用「接口能力」插件（awbotdsh-api-link），并在「设置 → 接口能力」确认平台已配对、开关已打开', 'asset')
    }
    const result = await this.media.imageGenerate({
      prompt,
      count: 1,
      ...(input.model ? { model: input.model } : {}),
      ...(input.size ? { size: input.size } : {}),
    }, AbortSignal.timeout(300_000))
    const first = result.images[0]
    const source = first?.url || first?.path || ''
    if (!source) throw new PrototypeError('image_empty', '图片接口没有返回结果', 'asset')
    const bytes = /^https?:/u.test(source)
      ? new Uint8Array(await (await fetch(source, { signal: AbortSignal.timeout(120_000) })).arrayBuffer())
      : new Uint8Array(await readFile(source))
    if (!bytes.byteLength) throw new PrototypeError('image_empty', '图片内容为空', 'asset')
    if (bytes.byteLength > PROTOTYPE_LIMITS.assetBytes) throw new PrototypeError('asset_too_large', '图片超过 24MB', 'asset')
    const ext: 'png' | 'jpg' = bytes[0] === 0x89 && bytes[1] === 0x50 ? 'png' : 'jpg'
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const name = `${sha256}.${ext}`
    const doc = await this.get(id)
    await mkdir(this.assetsDir(id), { recursive: true })
    await writeFile(join(this.assetsDir(id), name), bytes)
    const pageId = input.pageId && doc.pages.some(page => page.id === input.pageId) ? input.pageId : doc.pages[0]?.id
    if (!pageId) throw new PrototypeError('no_pages', '没有可放置图片的页面', 'page')
    const nodeId = `img-${sha256.slice(0, 8)}`
    // 资源元数据与节点必须在同一次带 revision 保护的变更里落盘：单独先改内存文档会被后续重读覆盖。
    await this.mutate(id, doc.revision, (next) => {
      next.assets[name] = { sha256, ext, bytes: bytes.byteLength }
      applyOp(next, {
        op: 'addNode',
        pageId,
        node: {
          id: nodeId, type: 'image', assetId: name, fit: 'fill',
          x: Number.isFinite(input.x) ? input.x as number : 80,
          y: Number.isFinite(input.y) ? input.y as number : 80,
          w: Number.isFinite(input.w) ? input.w as number : 320,
          h: Number.isFinite(input.h) ? input.h as number : 200,
          name: prompt.slice(0, 60),
        },
      }, 'generateImage')
    })
    return { asset: name, nodeId, model: result.model }
  }

  async previewHtml(id: string, pageId?: string): Promise<string> {
    const doc = await this.get(id)
    const assets = await this.loadAssets(doc)
    return renderHtml(doc, assets.lookup, { ...(pageId ? { pageId } : {}), designTokens: designTokensOf(doc) })
  }

  async thumbnailSvg(id: string): Promise<string> {
    const path = join(this.docDir(id), 'thumbnail.svg')
    try {
      return await readFile(path, 'utf8')
    } catch {
      const doc = await this.get(id)
      const page = doc.pages[0]
      if (!page) throw new PrototypeError('no_pages', '没有可预览的页面', 'page')
      const assets = await this.loadAssets(doc)
      const svg = renderSvg(doc, page, assets.lookup)
      await this.atomicWrite(path, svg)
      return svg
    }
  }

  async textSheet(id: string): Promise<string> {
    return renderTextSheet(await this.get(id))
  }

  async saveExport(id: string, filename: string, body: Uint8Array | string): Promise<string> {
    const dir = this.exportsDir(id)
    await mkdir(dir, { recursive: true })
    const name = `${Date.now()}-${safeFileName(filename)}`
    const path = join(dir, name)
    await writeFile(path, body)
    return path
  }

  async export(id: string, format: PrototypeFormat, options: PrototypeExportOptions = {}): Promise<PrototypeExportResult> {
    const doc = await this.get(id)
    const page = options.pageId
      ? doc.pages.find(item => item.id === options.pageId)
      : doc.pages[0]
    if (!page && ['svg', 'png', 'jpg', 'pdf'].includes(format)) throw new PrototypeError('page_not_found', '页面不存在', 'page')
    const base = safeFileName(doc.title)
    if (format === 'md') {
      return { filename: `${base}.md`, type: 'text/markdown; charset=utf-8', body: renderMarkdown(doc, options) }
    }
    if (format === 'text') {
      return { filename: `${base}-文字稿.md`, type: 'text/markdown; charset=utf-8', body: renderTextSheet(doc) }
    }
    if (format === 'json') {
      return { filename: `${base}.json`, type: 'application/json; charset=utf-8', body: JSON.stringify(doc, null, 2) }
    }
    const assets = await this.loadAssets(doc)
    if (format === 'html') {
      return { filename: `${base}.html`, type: 'text/html; charset=utf-8', body: renderHtml(doc, assets.lookup, options) }
    }
    if (format === 'zip') {
      try {
        return { filename: `${base}.zip`, type: 'application/zip', body: packPackage(doc, assets.lookup) }
      } catch (error) {
        throw new PrototypeError('zip_failed', error instanceof Error ? error.message : String(error), 'zip')
      }
    }
    // 余下的 svg/png/jpg/pdf 都要落到具体页面；第 374 行已拦下缺页的情况，这里只为收窄类型。
    if (!page) throw new PrototypeError('page_not_found', '页面不存在', 'page')
    if (format === 'svg') {
      return { filename: `${base}-${safeFileName(page.name)}.svg`, type: 'image/svg+xml; charset=utf-8', body: renderSvg(doc, page, assets.lookup) }
    }
    if (format === 'png' || format === 'jpg') {
      const svg = renderSvg(doc, page, assets.lookup)
      const background = options.background === 'theme' ? (page.background ?? doc.canvas.background) : '#FFFFFF'
      const body = await rasterizeSvg(svg, {
        format: format === 'png' ? 'png' : 'jpeg',
        scale: options.scale ?? 2,
        ...(format === 'jpg' ? { background } : options.background === 'theme' ? { background } : {}),
      })
      return { filename: `${base}-${safeFileName(page.name)}.${format}`, type: mimeOf(format === 'png' ? 'png' : 'jpg'), body }
    }
    const pages = options.pageId ? [page] : doc.pages
    const jpegs = []
    for (const item of pages) {
      const svg = renderSvg(doc, item, assets.lookup)
      const jpeg = await rasterizeSvg(svg, { format: 'jpeg', scale: 3, background: '#FFFFFF' })
      jpegs.push({ jpeg, width: Math.round(item.width * 3), height: Math.round(item.height * 3) })
    }
    const body = pdfFromJpegs(jpegs, {
      title: doc.title,
      pageSize: options.pageSize ?? 'a4',
      orientation: options.orientation ?? 'auto',
    })
    return { filename: `${base}.pdf`, type: 'application/pdf', body }
  }

}

function applyOp(doc: PrototypeDoc, op: PrototypeOp, path: string): void {
  if (op.op === 'addPage') {
    const page: PrototypePage = {
      id: op.page.id && !doc.pages.some(item => item.id === op.page.id) ? op.page.id : randomUUID(),
      name: op.page.name.slice(0, 200) || `页面 ${doc.pages.length + 1}`,
      width: op.page.width ?? doc.canvas.width,
      height: op.page.height ?? doc.canvas.height,
      background: '#FFFFFF',
      nodes: [],
    }
    doc.pages.push(page)
    return
  }
  if (op.op === 'setVariable') {
    const variables = doc.variables ?? (doc.variables = [])
    const found = variables.find(variable => variable.name === op.name)
    if (found) found.value = op.value.slice(0, 10_000)
    else variables.push({ id: randomUUID(), name: op.name.slice(0, 200), value: op.value.slice(0, 10_000) })
    return
  }
  const page = op.pageId ? doc.pages.find(item => item.id === op.pageId) : undefined
  if (!page) throw new PrototypeError('page_not_found', `页面不存在：${op.pageId}（${path}）`, 'page')
  if (op.op === 'renamePage') {
    page.name = op.name.slice(0, 200) || page.name
    return
  }
  if (op.op === 'removePage') {
    if (doc.pages.length <= 1) throw new PrototypeError('last_page', '至少保留一个页面', 'page')
    doc.pages = doc.pages.filter(item => item.id !== page.id)
    return
  }
  if (op.op === 'addNode') {
    const parent = op.parentId ? findNode(page.nodes, op.parentId, page) : null
    if (op.parentId && !parent) throw new PrototypeError('not_found', `父节点不存在：${op.parentId}`, 'node')
    const list = parent ? (parent.node.children ?? (parent.node.children = [])) : page.nodes
    const node = normalizeSourceNode(op.node, path)
    const existing = new Set<string>()
    for (const item of doc.pages) walkNodes(item.nodes, candidate => existing.add(candidate.id))
    if (existing.has(node.id)) throw new PrototypeError('duplicate_id', `节点 ID 已存在：${node.id}`, 'id')
    const index = op.index === undefined ? list.length : Math.max(0, Math.min(list.length, op.index))
    list.splice(index, 0, node)
    return
  }
  if (op.op === 'setPanelState') {
    const panel = findNode(page.nodes, op.panelId, page)
    if (!panel || panel.node.type !== 'panel' || !panel.node.states?.some(state => state.id === op.stateId)) {
      throw new PrototypeError('invalid_state', `面板或状态不存在：${op.panelId}/${op.stateId}`, 'node')
    }
    panel.node.activeStateId = op.stateId
    return
  }
  const located = findNode(page.nodes, op.nodeId, page)
  if (!located) throw new PrototypeError('not_found', `节点不存在：${op.nodeId}`, 'node')
  if (op.op === 'updateNode') {
    applyPatch(located.node, op.patch)
    return
  }
  if (op.op === 'removeNode') {
    const hasChildren = Boolean(located.node.children?.length || located.node.states?.some(state => state.nodes.length))
    if (hasChildren && !op.recursive) throw new PrototypeError('has_children', '节点仍有子内容；请显式 recursive 或先清空', 'node')
    located.list.splice(located.index, 1)
    return
  }
  if (op.parentId) {
    const target = findNode(page.nodes, op.parentId, page)
    if (!target) throw new PrototypeError('not_found', `父节点不存在：${op.parentId}`, 'node')
    if (target.node.id === located.node.id) throw new PrototypeError('invalid_move', '不能移动到自身', 'node')
    const ids = new Set<string>()
    walkNodes([located.node], node => ids.add(node.id))
    if (ids.has(target.node.id)) throw new PrototypeError('invalid_move', '不能移动到自己的子树', 'node')
    located.list.splice(located.index, 1)
    const list = target.node.children ?? (target.node.children = [])
    const index = op.index === undefined ? list.length : Math.max(0, Math.min(list.length, op.index))
    list.splice(index, 0, located.node)
  } else {
    located.list.splice(located.index, 1)
    const index = op.index === undefined ? page.nodes.length : Math.max(0, Math.min(page.nodes.length, op.index))
    page.nodes.splice(index, 0, located.node)
  }
}

function normalizeSourceNode(node: PrototypeNode, path: string): PrototypeNode {
  // addNode 的输入仍需经过与 JSON 源码相同的字段清洗。
  const normalized = normalizeDoc({
    version: 1,
    id: 'tmp',
    title: 'tmp',
    revision: 1,
    canvas: { width: 1, height: 1, background: '#FFFFFF' },
    pages: [{ id: 'tmp-page', name: 'tmp', width: 1, height: 1, nodes: [node] }],
    assets: {},
    createdAt: nowIso(),
    updatedAt: nowIso(),
  }, { id: 'tmp' })
  const result = normalized.pages[0]?.nodes[0]
  if (!result) throw new PrototypeError('invalid_node', `节点无效：${path}`, 'node')
  return result
}
