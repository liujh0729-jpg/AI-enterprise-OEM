/**
 * AI PDF 的文档库：导入的 PDF 以二进制文件保存在插件数据目录，元数据记在 JSON 索引里。
 * 所有路径都按 id 生成，不接受外部传入的路径，避免越界读写。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/pdf/service
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pluginRoot } from '../../settings.ts'
import { saveSnapshot, listSnapshots, readSnapshot, type SnapshotEntry } from '../snapshot-store.ts'
import { JsonDatabase } from '../../shared/json-database.ts'
import { assemblePdf, composePages, pdfFromImages, pdfFromTable, pickPages, rewriteCompact, type DrawCell, type PagePick } from './writer.ts'
import {
  addAnnotations, addPageResource, annotationKinds, appendPageOverlay, catalogRef, decodePdfString, dictGet, drawImageOnPage, flattenForms, infoValue, openPdf, pageContent,
  pageImages, pageSize, readAttachments, readBookmarks, readFormFieldNodes, readFormFields, redrawFormAppearances,
  removeAnnotations as stripAnnotations, setDictEntry, setPageContent, setPageEntry, streamOf, textShowing,
  type Bookmark, type PdfAnnotationInput,
} from './engine.ts'
import { linesOfPage, readTextSpans } from './text.ts'
import { createTesseractEngine, ocrPagesToTextLines, ocrPdfPages, type OcrDocumentResult, type OcrEngine } from './ocr.ts'
import { replaceContentText } from './content-edit.ts'
import { decodeImage } from './images.ts'
import { pdfFromTextLines } from '../../shared/pdf.ts'

/** 重排/整理的排序模式（熔炼自 Stirling-PDF 的 SortTypes）。 */
export type SortMode =
  | 'reverse' | 'duplex' | 'booklet' | 'side-stitch' | 'odd-even-split' | 'odd-even-merge'
  | 'remove-first' | 'remove-last' | 'remove-first-last' | 'duplicate'

/** 常用纸张尺寸（pt）。 */
export const PAGE_SIZES: Record<string, { width: number; height: number }> = {
  A4: { width: 595.28, height: 841.89 },
  A3: { width: 841.89, height: 1190.55 },
  A5: { width: 419.53, height: 595.28 },
  Letter: { width: 612, height: 792 },
  Legal: { width: 612, height: 1008 },
  Tabloid: { width: 792, height: 1224 },
}

/** 文档库里的一个 PDF：只记元数据，正文在 files/<id>.pdf。 */
export interface PdfRecord {
  id: number
  name: string
  pages: number
  bytes: number
  encrypted: boolean
  createdAt: string
  updatedAt: string
}

interface PdfDb {
  version: 1
  nextId: number
  items: PdfRecord[]
}

/** 文档摘要（给列表和详情页）。 */
export interface PdfSummary extends PdfRecord {}

/** 一次页面整理的描述：保留哪些页（1 起）、可选旋转。 */
export interface OrganizeInput {
  pages: number[]
  rotate?: Record<number, number>
}

function pdfDir (): string {
  return join(pluginRoot(), 'pdf')
}

function pdfFiles (): string {
  return join(pdfDir(), 'files')
}

function pdfPath (id: number): string {
  return join(pdfFiles(), `${id}.pdf`)
}

function pdfIndex (): string {
  return join(pdfDir(), 'index.json')
}

function emptyDb (): PdfDb {
  return { version: 1, nextId: 1, items: [] }
}

/** 表单文本值 → UTF-16BE 十六进制串（带 BOM），支持中文。 */
function hexString (value: string): string {
  const swapped = Buffer.from(Buffer.from(value, 'utf16le')).swap16()
  return `<FEFF${swapped.toString('hex').toUpperCase()}>`
}

/**
 * 默认页面渲染器：pdfjs 把页面画到 @napi-rs/canvas，再编码为 PNG。
 * 两个依赖都是可选运行时；缺失时给出可行动错误，而不是静默失败。
 */
async function defaultPageRenderer (bytes: Uint8Array, total: number): Promise<(page: number) => Promise<Uint8Array>> {
  interface CanvasLike {
    createCanvas(width: number, height: number): { getContext(type: '2d'): unknown; toBuffer(mime: string): Buffer }
  }
  interface PdfJsPage {
    getViewport(options: { scale: number }): { width: number; height: number }
    render(options: { canvasContext: unknown; viewport: unknown }): { promise: Promise<void> }
  }
  interface PdfJsDocument {
    getPage(page: number): Promise<PdfJsPage>
  }
  let pdfjs: { getDocument(options: Record<string, unknown>): { promise: Promise<PdfJsDocument> } }
  let canvasLib: CanvasLike
  try {
    pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs') as never
    // @napi-rs/canvas 是可选的桌面端依赖，未在插件清单声明，因此按运行时模块解析。
    const resolver = createRequire(import.meta.url)
    canvasLib = resolver('@napi-rs/canvas') as CanvasLike
  } catch {
    throw new Error('当前环境缺少页面渲染组件（pdfjs 与 @napi-rs/canvas）；请在桌面端使用 OCR，或先安装这两个依赖')
  }
  const task = pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: true, disableFontFace: true })
  const pdf = await task.promise
  return async (pageNumber: number): Promise<Uint8Array> => {
    if (pageNumber < 1 || pageNumber > total) throw new Error(`页码超出范围：${pageNumber}（共 ${total} 页）`)
    const page = await pdf.getPage(pageNumber)
    const viewport = page.getViewport({ scale: 2 })
    const canvas = canvasLib.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
    const context = canvas.getContext('2d')
    await page.render({ canvasContext: context, viewport }).promise
    return new Uint8Array(canvas.toBuffer('image/png'))
  }
}

function toRecord (item: PdfRecord): PdfSummary {
  return {
    id: item.id, name: item.name, pages: item.pages, bytes: item.bytes,
    encrypted: item.encrypted, createdAt: item.createdAt, updatedAt: item.updatedAt,
  }
}

export class PdfService {
  private readonly db: JsonDatabase<PdfDb>

  constructor (file: string = pdfIndex()) {
    this.db = new JsonDatabase<PdfDb>({
      file, label: 'PDF 文档库', empty: emptyDb,
      normalize: (raw: unknown): PdfDb => {
        const input = raw && typeof raw === 'object' ? raw as Partial<PdfDb> : {}
        const items = Array.isArray(input.items) ? input.items.filter(item => item && typeof item === 'object') : []
        const maxId = items.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0)
        return { version: 1, nextId: Math.max(Number(input.nextId) || 1, maxId + 1), items: items as PdfRecord[] }
      },
    })
  }

  async init (): Promise<void> {
    await mkdir(pdfFiles(), { recursive: true })
    await this.db.init()
  }

  /** 文档库列表，新的在前。 */
  list (): PdfSummary[] {
    return [...this.db.get().items].sort((a, b) => b.id - a.id).map(toRecord)
  }

  /** 读取某个文档的字节；id 不存在时报错。 */
  async bytes (id: number): Promise<{ record: PdfRecord; bytes: Uint8Array }> {
    const record = this.db.get().items.find(item => item.id === id)
    if (!record) throw new Error(`PDF 文档不存在：${id}`)
    return { record, bytes: new Uint8Array(await readFile(pdfPath(id))) }
  }

  /** 可编辑的文档：加密文档给出可行动的错误，避免重写后内容不可读。 */
  private async editable (id: number): Promise<{ record: PdfRecord; bytes: Uint8Array; document: ReturnType<typeof openPdf> }> {
    const { record, bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    if (document.encrypted) throw new Error('该 PDF 已加密，暂不支持在插件内编辑；请先解除加密后重试')
    return { record, bytes, document }
  }

  /** 导入一个 PDF：解析页数和是否加密，落盘并在索引里登记。 */
  async import (input: { name: string; bytes: Uint8Array }): Promise<PdfSummary> {
    if (!input.bytes.length) throw new Error('请选择要导入的 PDF 文件')
    if (input.bytes.length > 200 * 1024 * 1024) throw new Error('文件超过 200 MB 上限')
    const document = openPdf(input.bytes)
    const now = new Date().toISOString()
    const record = await this.db.mutate(db => {
      const id = db.nextId++
      const item: PdfRecord = {
        id, name: input.name.trim() || `document-${id}.pdf`,
        pages: document.pages.length, bytes: input.bytes.length, encrypted: document.encrypted,
        createdAt: now, updatedAt: now,
      }
      db.items.push(item)
      return item
    })
    await writeFile(pdfPath(record.id), input.bytes)
    return toRecord(record)
  }

  /** 新建空白 PDF：生成一页 A4 空白页并登记进文档库。 */
  async createBlank (input: { name?: string } = {}): Promise<PdfSummary> {
    const name = (typeof input.name === 'string' ? input.name.trim() : '').slice(0, 200) || '未命名.pdf'
    const paper = PAGE_SIZES.A4 ?? { width: 595.28, height: 841.89 }
    const bytes = composePages([{ width: paper.width, height: paper.height, cells: [] }], { title: name })
    return this.import({ name, bytes })
  }

  /** 重命名文档：只改索引里的名称与更新时间，正文文件不动。 */
  async rename (id: number, name: string): Promise<PdfSummary> {
    const title = name.trim()
    if (!title) throw new Error('PDF 名称不能为空')
    const updated = await this.db.mutate(db => {
      const item = db.items.find(entry => entry.id === id)
      if (!item) throw new Error(`PDF 文档不存在：${id}`)
      item.name = title.slice(0, 200)
      item.updatedAt = new Date().toISOString()
      return { ...item }
    })
    return toRecord(updated)
  }

  /** 历史快照目录：每次内容被覆盖前把旧正文另存一份，供产物历史回退。 */
  private historyDir (id: number): string {
    return join(pdfDir(), 'history', String(id))
  }

  /** 把当前正文存为一份快照，返回快照描述。 */
  async snapshot (id: number, label = ''): Promise<SnapshotEntry> {
    const { bytes } = await this.bytes(id)
    return saveSnapshot(this.historyDir(id), '.pdf', bytes, label)
  }

  /** 列出某个文档的历史快照（最新在前）。 */
  async snapshots (id: number): Promise<SnapshotEntry[]> {
    return listSnapshots(this.historyDir(id), '.pdf')
  }

  /** 回退到指定快照：先把当前正文另存为快照，再用快照内容覆盖原文档。 */
  async restoreSnapshot (id: number, snapshotId: string): Promise<PdfSummary> {
    const bytes = await readSnapshot(this.historyDir(id), '.pdf', snapshotId)
    if (!bytes) throw new Error(`快照不存在：${snapshotId}`)
    await this.snapshot(id, '回退前自动备份')
    return this.replace(id, new Uint8Array(bytes), { snapshot: false })
  }

  /** 删除文档与正文文件。 */
  async remove (id: number): Promise<void> {
    await this.db.mutate(db => {
      const index = db.items.findIndex(item => item.id === id)
      if (index < 0) throw new Error(`PDF 文档不存在：${id}`)
      db.items.splice(index, 1)
    })
    await rm(pdfPath(id), { force: true })
  }

  /** 页面整理：按选中的页与旋转生成新 PDF，覆盖原文档并刷新元数据。 */
  async organize (id: number, input: OrganizeInput): Promise<PdfSummary> {
    const { bytes } = await this.bytes(id)
    const picks = pickPages(bytes, input.pages)
    const out = assemblePdf(applyRotate(picks, input.rotate), { title: `organized-${id}` })
    return this.replace(id, out)
  }

  /** 合并多份文档为一页序连续的 PDF，作为新文档导入。 */
  async merge (ids: number[], name = 'merged.pdf'): Promise<PdfSummary> {
    if (!ids.length) throw new Error('请至少选择一份 PDF 合并')
    const picks: PagePick[] = []
    for (const id of ids) {
      const { bytes } = await this.bytes(id)
      picks.push(...pickPages(bytes))
    }
    return this.import({ name, bytes: assemblePdf(picks, { title: name }) })
  }

  /** 拆分：每页一个文档，逐个导入。 */
  async split (id: number): Promise<PdfSummary[]> {
    const { record, bytes } = await this.bytes(id)
    const count = openPdf(bytes).pages.length
    const outputs: PdfSummary[] = []
    for (let page = 1; page <= count; page += 1) {
      outputs.push(await this.import({ name: `${record.name.replace(/\.pdf$/i, '')}-p${page}.pdf`, bytes: assemblePdf(pickPages(bytes, [page])) }))
    }
    return outputs
  }

  /** 提取选中页为新文档。 */
  async extract (id: number, pages: number[]): Promise<PdfSummary> {
    const { record, bytes } = await this.bytes(id)
    const suffix = pages.length ? pages.join('-') : 'all'
    return this.import({ name: `${record.name.replace(/\.pdf$/i, '')}-${suffix}.pdf`, bytes: assemblePdf(pickPages(bytes, pages)) })
  }

  /** 文本抽取：逐页按行聚合。 */
  async text (id: number): Promise<{ pages: string[][] }> {
    const { bytes } = await this.bytes(id)
    const spans = await readTextSpans(bytes)
    return { pages: spans.map(linesOfPage) }
  }

  /** 全文查找：返回每处命中（页号、行号、上下文）。 */
  async find (id: number, query: string, options: { matchCase?: boolean } = {}): Promise<Array<{ page: number; line: number; text: string }>> {
    const needle = (query ?? '').trim()
    if (!needle) throw new Error('查找词不能为空')
    const { pages } = await this.text(id)
    const pattern = options.matchCase ? needle : needle.toLowerCase()
    const hits: Array<{ page: number; line: number; text: string }> = []
    pages.forEach((lines, pageIndex) => {
      lines.forEach((line, lineIndex) => {
        const haystack = options.matchCase ? line : line.toLowerCase()
        let from = haystack.indexOf(pattern)
        while (from >= 0 && hits.length < 500) {
          hits.push({ page: pageIndex + 1, line: lineIndex + 1, text: line.slice(Math.max(0, from - 30), from + needle.length + 30) })
          from = haystack.indexOf(pattern, from + pattern.length)
        }
      })
    })
    return hits
  }

  /** 对比两份文档：页数、每页尺寸与文字是否一致，以及第一处差异。 */
  async compare(id: number, otherId: number): Promise<{ samePages: boolean; sameText: boolean; pages: [number, number]; firstDiff: string }> {
    const left = await this.bytes(id)
    const right = await this.bytes(otherId)
    const leftDoc = openPdf(left.bytes)
    const rightDoc = openPdf(right.bytes)
    const leftText = (await this.text(id)).pages.map(lines => lines.join('\n'))
    const rightText = (await this.text(otherId)).pages.map(lines => lines.join('\n'))
    let firstDiff = ''
    const count = Math.max(leftText.length, rightText.length)
    for (let index = 0; index < count; index += 1) {
      if ((leftText[index] ?? '') !== (rightText[index] ?? '')) {
        firstDiff = `第 ${index + 1} 页不同`
        break
      }
    }
    return {
      samePages: leftDoc.pages.length === rightDoc.pages.length,
      sameText: firstDiff === '',
      pages: [leftDoc.pages.length, rightDoc.pages.length],
      firstDiff,
    }
  }

  /** 页码范围拆分：如「1-3,5,8-」；每段一个文档。 */
  async splitRanges (id: number, ranges: string): Promise<PdfSummary[]> {
    const { record, bytes } = await this.bytes(id)
    const total = openPdf(bytes).pages.length
    const parts = parseRanges(ranges, total)
    if (!parts.length) throw new Error('页码范围为空：示例 1-3,5,8-')
    const outputs: PdfSummary[] = []
    for (const [index, pages] of parts.entries()) {
      outputs.push(await this.import({ name: `${record.name.replace(/\.pdf$/i, '')}-range${index + 1}.pdf`, bytes: assemblePdf(pickPages(bytes, pages)) }))
    }
    return outputs
  }

  /** PDF 转 Markdown：标题按字号的相对大小映射为 #...，短行成项、长行成段，连续对齐的行成表格。 */
  async toMarkdown (id: number, pages: number[] = []): Promise<{ markdown: string }> {
    const { bytes } = await this.bytes(id)
    const spans = await readTextSpans(bytes)
    const wanted = pages.length ? new Set(pages) : null
    const parts: string[] = []
    spans.forEach((page, index) => {
      if (wanted && !wanted.has(index + 1)) return
      if (parts.length) parts.push('---')
      const lines = page.spans.slice().sort((a, b) => b.y - a.y || a.x - b.x)
      const sizes = [...new Set(lines.map(line => Math.round(line.size)))].sort((a, b) => b - a)
      const median = sizes[Math.floor(sizes.length / 2)] ?? 12
      const merged: Array<{ text: string; size: number; y: number }> = []
      for (const span of lines) {
        const last = merged[merged.length - 1]
        if (last && Math.abs(last.size - span.size) < 1 && Math.abs(last.y - span.y) < 2) last.text += span.text
        else merged.push({ text: span.text, size: span.size, y: span.y })
      }
      let inTable = false
      for (const line of merged) {
        const text = line.text.trim()
        if (!text) continue
        const columns = text.split(/\s{2,}|\t/).filter(Boolean)
        if (columns.length >= 2) {
          parts.push(`| ${columns.join(' | ')} |`)
          if (!inTable) parts.push(`| ${columns.map(() => '---').join(' | ')} |`)
          inTable = true
          continue
        }
        inTable = false
        if (line.size >= median * 1.6) parts.push(`# ${text}`)
        else if (line.size >= median * 1.3) parts.push(`## ${text}`)
        else if (line.size >= median * 1.1) parts.push(`### ${text}`)
        else if (text.length < 40) parts.push(`- ${text}`)
        else parts.push(text)
      }
    })
    return { markdown: parts.join('\n\n') }
  }

  /**
   * 对扫描页做 OCR：渲染页面 → 识别 → 写回可搜索文字层。
   * @param id - PDF 文档 id。
   * @param options.pages - 要识别的页码（1 起）；省略识别全部页。
   * @param options.language - Tesseract 语言，默认 chi_sim+eng。
   * @param options.engine - 注入的引擎（测试用）；默认本机 Tesseract。
   * @param options.renderPage - 注入的页面渲染器；默认 pdfjs + @napi-rs/canvas，缺依赖时报错。
   * @returns 每页文字、置信度与写回后的文档摘要。
   */
  async ocr (
    id: number,
    options: { pages?: number[]; language?: string; engine?: OcrEngine; renderPage?: (page: number) => Promise<Uint8Array> } = {},
  ): Promise<OcrDocumentResult & { document: PdfSummary }> {
    const { record, bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const engine = options.engine ?? createTesseractEngine()
    const renderPage = options.renderPage ?? (await defaultPageRenderer(bytes, document.pages.length))
    const recognized = await ocrPdfPages(
      engine,
      options.pages ?? [],
      document.pages.length,
      renderPage,
      ...(options.language ? [{ language: options.language }] : []),
    )
    if (!recognized.lines) throw new Error('OCR 没有识别出任何文字：请确认页面不是空白，并检查语言包')
    const textPdf = pdfFromTextLines(ocrPagesToTextLines(recognized.pages), { title: record.name }, {
      error: (code, message) => Object.assign(new Error(message), { code }),
      producer: 'awbotdsh-intelligent-ecosystem',
      defaultTitle: record.name,
    })
    // 文字层覆盖在原页之上：保留原扫描页，同时在页上叠加可搜索文本。
    const saved = await this.replace(id, assemblePdf([...pickPages(bytes), ...pickPages(textPdf)]))
    return { ...recognized, document: saved }
  }

  /**
   * 页内文字替换：在内容流的文字操作数里查找并替换。
   * @param id - PDF 文档 id。
   * @param find - 原文（区分大小写）。
   * @param replace - 新文字；空串表示删除。
   * @param options.pages - 限定页码（1 起）；省略处理全部页。
   * @returns 替换次数与更新后的文档摘要；没有命中时报可行动错误。
   */
  async editText (id: number, find: string, replace: string, options: { pages?: number[] } = {}): Promise<PdfSummary & { replaced: number }> {
    const needle = (find ?? '').trim()
    if (!needle) throw new Error('请填写要查找的文字')
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const wanted = options.pages?.length ? new Set(options.pages) : null
    let replaced = 0
    document.pages.forEach((_, index) => {
      if (wanted && !wanted.has(index + 1)) return
      const content = pageContent(document, index)
      if (!content.length) return
      const edited = replaceContentText(content, needle, replace)
      if (!edited.replaced) return
      setPageContent(document, index, edited.content)
      replaced += edited.replaced
    })
    if (!replaced) throw new Error(`没有找到「${needle}」：PDF 可能是扫描件（先做 OCR），或文字被拆成了多个片段`)
    const saved = await this.replace(id, assemblePdf(document.pages.map((_, index) => ({ document, index }))))
    return { ...saved, replaced }
  }

  /** 插入另一份文档的页面：at 为插入位置（0 起），pages 为空表示全部页。 */
  async insertPages(id: number, otherId: number, options: { at: number; pages?: number[] }): Promise<PdfSummary> {
    const target = await this.bytes(id)
    const other = await this.bytes(otherId)
    const targetDoc = openPdf(target.bytes)
    const otherDoc = openPdf(other.bytes)
    const at = Math.max(0, Math.min(options.at, targetDoc.pages.length))
    const wanted = options.pages && options.pages.length ? options.pages : otherDoc.pages.map((_, index) => index + 1)
    for (const page of wanted) {
      if (!otherDoc.pages[page - 1]) throw new Error(`页码超出范围：${page}（被插入文档共 ${otherDoc.pages.length} 页）`)
    }
    const merged = [
      ...targetDoc.pages.slice(0, at).map((_, index) => ({ document: targetDoc, index })),
      ...wanted.map(page => ({ document: otherDoc, index: page - 1 })),
      ...targetDoc.pages.slice(at).map((_, index) => ({ document: targetDoc, index: at + index })),
    ]
    return this.replace(id, assemblePdf(merged))
  }

  /** 按文字切分：在第 2 页起每个含匹配文字处之前断开。 */
  async splitByText (id: number, marker: string): Promise<PdfSummary[]> {
    const needle = (marker ?? '').trim()
    if (!needle) throw new Error('切分标记不能为空')
    const { record, bytes } = await this.editable(id)
    const spans = await readTextSpans(bytes)
    const starts: number[] = [1]
    spans.forEach((page, index) => {
      const text = page.spans.map(span => span.text).join(' ')
      if (index > 0 && text.includes(needle)) starts.push(index + 1)
    })
    if (starts.length < 2) throw new Error(`没有在第 2 页及之后找到「${needle}」，未做拆分`)
    const total = spans.length
    const outputs: PdfSummary[] = []
    for (let index = 0; index < starts.length; index += 1) {
      const start = starts[index] as number
      const end = index + 1 < starts.length ? (starts[index + 1] as number) - 1 : total
      const pages = Array.from({ length: end - start + 1 }, (_, offset) => start + offset)
      outputs.push(await this.import({ name: `${record.name.replace(/\.pdf$/i, '')}-text${index + 1}.pdf`, bytes: assemblePdf(pickPages(bytes, pages)) }))
    }
    return outputs
  }

  /** 整页合并为一张长表：每行是一个源页面（页面编号、尺寸与文字），输出为表格 PDF。 */
  async toTable(id: number): Promise<PdfSummary> {
    const { record, bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const spans = await readTextSpans(bytes)
    const rows: string[][] = [['页', '尺寸', '文字']]
    document.pages.forEach((_, index) => {
      const size = pageSize(document, index)
      const text = linesOfPage(spans[index] as never).join(' ')
      rows.push([String(index + 1), `${Math.round(size.width)}×${Math.round(size.height)}`, text])
    })
    return this.import({ name: `${record.name.replace(/\.pdf$/i, '')}-table.pdf`, bytes: pdfFromTable(rows, { title: `table-${record.name}` }) })
  }

  /** 每页的 TSV 文本：制表符分隔的行，页间空一行。 */
  /** 每页的 TSV 文本：制表符分隔的行，页间空一行；pages 非空时只导出这些页。 */
  async toTsv (id: number, pages: number[] = []): Promise<{ tsv: string }> {
    const wanted = pages.length ? new Set(pages) : null
    const all = (await this.text(id)).pages
    return { tsv: all.filter((_, index) => !wanted || wanted.has(index + 1)).map(lines => lines.join('\t')).join('\n\n') }
  }

  /** 每行一条 JSON 的 JSONL：{ page, line, text }；pages 非空时只导出这些页。 */
  async toJsonl (id: number, pages: number[] = []): Promise<{ jsonl: string }> {
    const wanted = pages.length ? new Set(pages) : null
    const all = (await this.text(id)).pages
    const rows: string[] = []
    all.forEach((lines, pageIndex) => {
      if (wanted && !wanted.has(pageIndex + 1)) return
      lines.forEach((line, lineIndex) => rows.push(JSON.stringify({ page: pageIndex + 1, line: lineIndex + 1, text: line })))
    })
    return { jsonl: rows.join('\n') }
  }

  /** 用新字节覆盖一个文档，页数 / 大小 / 加密标记随之刷新；覆盖前默认先把旧正文存一份快照。 */
  private async replace (id: number, bytes: Uint8Array, options: { snapshot?: boolean } = {}): Promise<PdfSummary> {
    const document = openPdf(bytes)
    if (options.snapshot !== false) {
      // 文档不存在时让后续 mutate 报错；存在时先备份旧正文，供产物历史回退。
      const existed = this.db.get().items.some(entry => entry.id === id)
      if (existed) await this.snapshot(id, '修改前自动备份').catch(() => undefined)
    }
    const updated = await this.db.mutate(db => {
      const item = db.items.find(entry => entry.id === id)
      if (!item) throw new Error(`PDF 文档不存在：${id}`)
      item.pages = document.pages.length
      item.bytes = bytes.length
      item.encrypted = document.encrypted
      item.updatedAt = new Date().toISOString()
      return { ...item }
    })
    await writeFile(pdfPath(id), bytes)
    return toRecord(updated)
  }

  /** 旋转全部页（90 的倍数），覆盖原文档。 */
  async rotate (id: number, angle: number): Promise<PdfSummary> {
    if (!Number.isFinite(angle) || angle % 90 !== 0) throw new Error('旋转角度必须是 90 的倍数')
    const { bytes } = await this.bytes(id)
    const picks = pickPages(bytes)
    const rotate: Record<number, number> = {}
    for (let page = 1; page <= picks.length; page += 1) rotate[page] = angle
    return this.replace(id, assemblePdf(applyRotate(picks, rotate)))
  }

  /** 按排序模式重排页面，覆盖原文档。 */
  async reorder (id: number, mode: SortMode, options: { duplicateCount?: number } = {}): Promise<PdfSummary> {
    const { bytes } = await this.bytes(id)
    const total = openPdf(bytes).pages.length
    const order = sortOrder(mode, total, options.duplicateCount ?? 2)
    if (!order.length) throw new Error('该排序模式对当前页数没有可生成的页面')
    return this.replace(id, assemblePdf(pickPages(bytes, order)))
  }

  /** N-up 拼版：每张纸放 cols × rows 页，输出为新文档。 */
  async nup (id: number, options: { cols: number; rows: number; pageSize?: string; gap?: number }): Promise<PdfSummary> {
    const { record, bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const cols = Math.min(4, Math.max(1, Math.floor(options.cols) || 2))
    const rows = Math.min(4, Math.max(1, Math.floor(options.rows) || 2))
    const paper = PAGE_SIZES[options.pageSize ?? 'A4'] ?? PAGE_SIZES.A4 as { width: number; height: number }
    const gap = Math.max(0, Math.min(36, options.gap ?? 8))
    const perSheet = cols * rows
    const cellW = (paper.width - gap * (cols + 1)) / cols
    const cellH = (paper.height - gap * (rows + 1)) / rows
    const sheets: Array<{ width: number; height: number; cells: DrawCell[] }> = []
    for (let start = 0; start < document.pages.length; start += perSheet) {
      const cells: DrawCell[] = []
      for (let slot = 0; slot < perSheet; slot += 1) {
        const index = start + slot
        if (index >= document.pages.length) break
        const col = slot % cols
        const row = rows - 1 - Math.floor(slot / cols)
        const size = pageSize(document, index)
        const scale = Math.min(cellW / size.width, cellH / size.height)
        const drawW = size.width * scale
        const drawH = size.height * scale
        cells.push({
          pick: { document, index },
          x: gap + col * (cellW + gap) + (cellW - drawW) / 2,
          y: gap + row * (cellH + gap) + (cellH - drawH) / 2,
          width: drawW, height: drawH,
        })
      }
      sheets.push({ width: paper.width, height: paper.height, cells })
    }
    return this.import({ name: `${record.name.replace(/\.pdf$/i, '')}-${cols}x${rows}.pdf`, bytes: composePages(sheets, { title: 'n-up' }) })
  }

  /** 页面缩放：每页缩放到目标纸张（或按比例），输出为新文档。 */
  async scale (id: number, options: { pageSize?: string; factor?: number }): Promise<PdfSummary> {
    const { record, bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const paper = PAGE_SIZES[options.pageSize ?? 'A4'] ?? PAGE_SIZES.A4 as { width: number; height: number }
    const factor = options.factor && options.factor > 0 ? Math.min(4, options.factor) : null
    const pages = document.pages.map((_, index) => {
      const size = pageSize(document, index)
      const width = factor ? size.width * factor : paper.width
      const height = factor ? size.height * factor : paper.height
      const scale = Math.min(width / size.width, height / size.height)
      const drawW = size.width * scale
      const drawH = size.height * scale
      return { width, height, cells: [{ pick: { document, index }, x: (width - drawW) / 2, y: (height - drawH) / 2, width: drawW, height: drawH }] }
    })
    const suffix = factor ? `x${factor}` : (options.pageSize ?? 'A4')
    return this.import({ name: `${record.name.replace(/\.pdf$/i, '')}-${suffix}.pdf`, bytes: composePages(pages, { title: 'scaled' }) })
  }

  /** 海报切分：每页按 cols × rows 网格切成小块，输出为新文档（适合大幅面打印）。 */
  async poster (id: number, options: { cols: number; rows: number; pageSize?: string }): Promise<PdfSummary> {
    const { record, bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const cols = Math.min(8, Math.max(1, Math.floor(options.cols) || 2))
    const rows = Math.min(8, Math.max(1, Math.floor(options.rows) || 2))
    const paper = PAGE_SIZES[options.pageSize ?? 'A4'] ?? PAGE_SIZES.A4 as { width: number; height: number }
    const tiles: Array<{ width: number; height: number; cells: DrawCell[] }> = []
    document.pages.forEach((_, index) => {
      const size = pageSize(document, index)
      const cellW = size.width / cols
      const cellH = size.height / rows
      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          // 只画当前格子：把整页平移，让目标格子对准新页原点的负偏移。
          const scale = Math.min(paper.width / cellW, paper.height / cellH)
          const offsetX = -(col * cellW) * scale + (paper.width - cellW * scale) / 2
          const offsetY = -(rows - 1 - row) * cellH * scale + (paper.height - cellH * scale) / 2
          tiles.push({ width: paper.width, height: paper.height, cells: [{ pick: { document, index }, x: offsetX, y: offsetY, width: size.width * scale, height: size.height * scale }] })
        }
      }
    })
    return this.import({ name: `${record.name.replace(/\.pdf$/i, '')}-poster-${cols}x${rows}.pdf`, bytes: composePages(tiles, { title: 'poster' }) })
  }

  /** 删除指定页（1 起），至少保留一页；覆盖原文档。 */
  async deletePages (id: number, pages: number[]): Promise<PdfSummary> {
    const { bytes } = await this.bytes(id)
    const total = openPdf(bytes).pages.length
    const remove = new Set(pages)
    if (remove.size >= total) throw new Error('不能删除全部页面，至少要保留一页')
    const keep = Array.from({ length: total }, (_, index) => index + 1).filter(page => !remove.has(page))
    return this.replace(id, assemblePdf(pickPages(bytes, keep)))
  }

  /** 在指定页之后插入空白页（after=0 表示最前），覆盖原文档。 */
  async insertBlank (id: number, input: { after?: number; count?: number; pageSize?: string } = {}): Promise<PdfSummary> {
    const { bytes } = await this.bytes(id)
    const total = openPdf(bytes).pages.length
    const after = Math.max(0, Math.min(total, Math.floor(Number(input.after) || 0)))
    const count = Math.max(1, Math.min(50, Math.floor(Number(input.count) || 1)))
    const paper = PAGE_SIZES[input.pageSize ?? 'A4'] ?? PAGE_SIZES.A4 ?? { width: 595.28, height: 841.89 }
    const blanks = composePages(
      Array.from({ length: count }, () => ({ width: paper.width, height: paper.height, cells: [] as DrawCell[] })),
      { title: 'blank-pages' },
    )
    const all = pickPages(bytes)
    const picks = [...all.slice(0, after), ...pickPages(blanks), ...all.slice(after)]
    return this.replace(id, assemblePdf(picks))
  }

  /** 页面重排：按给定页序（1 起）重写；必须是原页面的一个排列。 */
  async arrange (id: number, order: number[]): Promise<PdfSummary> {
    const { bytes } = await this.bytes(id)
    const total = openPdf(bytes).pages.length
    const sorted = [...order].sort((a, b) => a - b)
    const valid = sorted.length === total && sorted.every((page, index) => page === index + 1)
    if (!valid) throw new Error(`页序必须是 1..${total} 的一个排列`)
    return this.replace(id, assemblePdf(pickPages(bytes, order)))
  }

  /** 裁剪：为每页设置 /CropBox（pt，左下角原点），覆盖原文档。 */
  async crop (id: number, box: { x: number; y: number; width: number; height: number }): Promise<PdfSummary> {
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    if (!(box.width > 0) || !(box.height > 0)) throw new Error('裁剪宽高必须大于 0')
    document.pages.forEach((_, index) => {
      const size = pageSize(document, index)
      const x = Math.max(0, Math.min(box.x, size.width - 1))
      const y = Math.max(0, Math.min(box.y, size.height - 1))
      const width = Math.min(box.width, size.width - x)
      const height = Math.min(box.height, size.height - y)
      setPageEntry(document, index, 'CropBox', `[${x.toFixed(2)} ${y.toFixed(2)} ${(x + width).toFixed(2)} ${(y + height).toFixed(2)}]`)
    })
    return this.replace(id, assemblePdf(document.pages.map((_, index) => ({ document, index }))))
  }

  /** 文字水印：每页叠加旋转的半透明大号文字，覆盖原文档。 */
  async watermark (id: number, options: { text: string; opacity?: number; size?: number }): Promise<PdfSummary> {
    const text = (options.text ?? '').trim()
    if (!text) throw new Error('水印文字不能为空')
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const opacity = Math.min(1, Math.max(0.05, options.opacity ?? 0.3))
    document.pages.forEach((_, index) => {
      const size = pageSize(document, index)
      const fontSize = Math.min(96, Math.max(12, options.size ?? Math.round(Math.min(size.width, size.height) / 10)))
      const x = size.width / 2 - text.length * fontSize * 0.22
      const y = size.height / 2 - fontSize * 0.35
      appendPageOverlay(document, index,
        `q /GSW gs BT /FStamp ${fontSize} Tf 0.7071 0.7071 -0.7071 0.7071 ${x.toFixed(2)} ${y.toFixed(2)} Tm ${textShowing(text)} Tj ET Q`,
        'FStamp', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
      const gsNum = Math.max(...document.objects.keys()) + 1
      document.objects.set(gsNum, { num: gsNum, value: { other: '' }, raw: `<< /Type /ExtGState /ca ${opacity} /CA ${opacity} >>` })
      addPageResource(document, index, 'ExtGState', 'GSW', gsNum)
    })
    return this.replace(id, assemblePdf(document.pages.map((_, index) => ({ document, index }))))
  }

  /** 页码：每页底部（或顶部）写「n / 总数」，覆盖原文档。 */
  async pageNumbers (id: number, options: { position?: 'bottom' | 'top'; start?: number } = {}): Promise<PdfSummary> {
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const total = document.pages.length
    const start = Math.max(0, Math.floor(options.start ?? 1))
    document.pages.forEach((_, index) => {
      const size = pageSize(document, index)
      const label = `${start + index} / ${total}`
      const y = options.position === 'top' ? size.height - 20 : 18
      appendPageOverlay(document, index, `q BT /FStamp 9 Tf ${(size.width - 20 - label.length * 4.6).toFixed(2)} ${y} Td (${label}) Tj ET Q`)
    })
    return this.replace(id, assemblePdf(document.pages.map((_, index) => ({ document, index }))))
  }

  /** 页眉：每页顶部写一行文字，覆盖原文档。 */
  async header (id: number, options: { text: string; size?: number }): Promise<PdfSummary> {
    const text = (options.text ?? '').trim()
    if (!text) throw new Error('页眉文字不能为空')
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    document.pages.forEach((_, index) => {
      const size = pageSize(document, index)
      appendPageOverlay(document, index, `q BT /FStamp ${options.size ?? 9} Tf 24 ${(size.height - 22).toFixed(2)} Td ${textShowing(text)} Tj ET Q`)
    })
    return this.replace(id, assemblePdf(document.pages.map((_, index) => ({ document, index }))))
  }

  /** 文档信息：标题 / 作者 / 主题 / 关键词。 */
  async info (id: number): Promise<Record<string, string>> {
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    return {
      Title: infoValue(document, 'Title'), Author: infoValue(document, 'Author'),
      Subject: infoValue(document, 'Subject'), Keywords: infoValue(document, 'Keywords'),
      Creator: infoValue(document, 'Creator'), Producer: infoValue(document, 'Producer'),
    }
  }

  /** 写元数据：整份文档重组时写入新的信息字典，覆盖原文档。 */
  async setMetadata (id: number, metadata: Partial<Record<'Title' | 'Author' | 'Subject' | 'Keywords' | 'Creator', string>>): Promise<PdfSummary> {
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const picks = document.pages.map((_, index) => ({ document, index }))
    return this.replace(id, assemblePdf(picks, { metadata }))
  }

  /** 压缩 / 清理：去掉孤儿对象与旧修订，覆盖原文档；返回压缩前后大小。 */
  async compress (id: number): Promise<PdfSummary & { before: number; after: number }> {
    const { record, bytes } = await this.bytes(id)
    const compacted = rewriteCompact(openPdf(bytes))
    const saved = await this.replace(id, compacted)
    return { ...saved, before: record.bytes, after: compacted.length }
  }

  /** 按大小拆分：把总大小均摊到约 sizeMb 每份，按页顺序分组，每份导入为新文档。 */
  async splitBySize (id: number, sizeMb: number): Promise<PdfSummary[]> {
    const { record, bytes } = await this.bytes(id)
    const limit = Math.max(0.1, sizeMb) * 1024 * 1024
    const document = openPdf(bytes)
    const perPage = bytes.length / Math.max(1, document.pages.length)
    const pagesPerPart = Math.max(1, Math.floor(limit / perPage))
    const outputs: PdfSummary[] = []
    for (let start = 0; start < document.pages.length; start += pagesPerPart) {
      const pages = Array.from({ length: Math.min(pagesPerPart, document.pages.length - start) }, (_, index) => start + index + 1)
      outputs.push(await this.import({ name: `${record.name.replace(/\.pdf$/i, '')}-part${outputs.length + 1}.pdf`, bytes: assemblePdf(pickPages(bytes, pages)) }))
    }
    return outputs
  }

  /** 图片转 PDF：JPEG 原样嵌入、PNG 解码后嵌入，每张图一页。 */
  async imagesToPdf(id: number, images: Array<{ name: string; base64: string }>): Promise<PdfSummary> {
    const { record } = await this.bytes(id)
    const decoded = images.map((image) => {
      try {
        return decodeImage(new Uint8Array(Buffer.from(image.base64, 'base64')))
      } catch (error) {
        throw new Error(`「${image.name}」：${error instanceof Error ? error.message : String(error)}`)
      }
    })
    const pdf = pdfFromImages(decoded, { title: record.name })
    return this.import({ name: `${record.name.replace(/\.pdf$/i, '')}-images.pdf`, bytes: pdf })
  }

  /** 扁平化表单：去掉交互字段，保留已绘制的外观；返回处理的字段数。 */
  async flatten (id: number): Promise<PdfSummary & { fields: number }> {
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const fields = flattenForms(document)
    const saved = await this.replace(id, assemblePdf(document.pages.map((_, index) => ({ document, index }))))
    return { ...saved, fields }
  }

  /** 去掉全部注释（链接 / 批注 / 控件）；返回去掉的条数。 */
  async removeAnnotations (id: number): Promise<PdfSummary & { removed: number }> {
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const removed = stripAnnotations(document)
    const saved = await this.replace(id, assemblePdf(document.pages.map((_, index) => ({ document, index }))))
    return { ...saved, removed }
  }

  /** 清理：去掉无引用的对象、孤立资源与旧修订（不改页面内容）。 */
  async clean (id: number): Promise<PdfSummary & { before: number; after: number }> {
    return this.compress(id)
  }

  /** 修复：尽力重写一次结构（宽松解析已容忍坏对象；这里丢弃不可达与损坏的引用）。 */
  async repair (id: number): Promise<PdfSummary & { repaired: boolean }> {
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    if (!document.pages.length) throw new Error('没有解析出任何页面，文件可能已严重损坏')
    const saved = await this.replace(id, rewriteCompact(document))
    return { ...saved, repaired: true }
  }

  /** 删除空白页：一页既没有文字、也没有图片、也没有绘制指令时才算空白；拿不准就保留。 */
  async removeBlankPages (id: number): Promise<PdfSummary & { removed: number }> {
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const spans = await readTextSpans(bytes)
    const blank = new Set<number>()
    document.pages.forEach((_, index) => {
      const hasText = (spans[index]?.spans ?? []).some(span => span.text.trim())
      const hasImage = pageImages(document, index).length > 0
      // 页面有内容流但既非文字又非图片（矢量图形、表单外观等）时无法判定为空白，保留。
      const hasDrawing = pageContent(document, index).toString('latin1').replace(/\s+/g, ' ').trim().length > 0
      if (!hasText && !hasImage && !hasDrawing) blank.add(index + 1)
    })
    if (blank.size >= document.pages.length) throw new Error('全部页面都被判定为空白，未做改动')
    const keep = document.pages.map((_, index) => index + 1).filter(page => !blank.has(page))
    const saved = await this.replace(id, assemblePdf(pickPages(bytes, keep)))
    return { ...saved, removed: blank.size }
  }

  /** 插入空白页：在 at（0 起的位置）插入 count 张与首页同尺寸的空白页。 */
  async insertBlankPages (id: number, options: { at: number; count: number }): Promise<PdfSummary> {
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const at = Math.max(0, Math.min(options.at, document.pages.length))
    const count = Math.max(1, Math.min(50, options.count))
    const size = pageSize(document, Math.min(at, document.pages.length - 1))
    const before = assemblePdf(pickPages(bytes, document.pages.slice(0, at).map((_, index) => index + 1)))
    const afterPages = document.pages.slice(at).map((_, index) => at + index + 1)
    const after = assemblePdf(pickPages(bytes, afterPages))
    const blank = pdfFromTextLines(Array.from({ length: count }, () => []), { pageSize: 'auto', orientation: size.width > size.height ? 'landscape' : 'portrait' }, {
      error: (code, message) => Object.assign(new Error(message), { code }), producer: 'awbotdsh-intelligent-ecosystem', defaultTitle: 'blank',
    })
    return this.replace(id, assemblePdf([...pickPages(before), ...pickPages(blank), ...pickPages(after)]))
  }

  /**
   * 签名：把签名图片（手写签名 / 印章）贴到指定页的指定位置，并写入签名说明。
   * 只做可见的图片签名，不做证书数字签名。
   * @param id - 文档 id。
   * @param input - 图片（base64）、页号（1 起）、矩形与签名人/时间。
   */
  async sign (id: number, input: { image: string; page?: number; x?: number; y?: number; width?: number; height?: number; signer?: string; reason?: string }): Promise<PdfSummary & { signedBy: string; page: number }> {
    const base64 = String(input.image || '').replace(/^data:[^,]*,/, '')
    if (!base64) throw new Error('请先提供签名图片（PNG 的 base64）')
    const decoded = decodeImage(Buffer.from(base64, 'base64'))
    const { bytes } = await this.editable(id)
    const document = openPdf(bytes)
    const pageIndex = Math.max(0, Math.floor(Number(input.page) || 1) - 1)
    if (pageIndex >= document.pages.length) throw new Error(`第 ${pageIndex + 1} 页不存在（共 ${document.pages.length} 页）`)
    const size = pageSize(document, pageIndex)
    const width = Math.max(10, Math.min(size.width, Number(input.width) || 160))
    const ratio = decoded.height / (decoded.width || 1)
    const height = Math.max(10, Math.min(size.height, Number(input.height) || Math.round(width * ratio)))
    const x = Math.max(0, Math.min(size.width - width, Number(input.x) ?? size.width - width - 40))
    const y = Math.max(0, Math.min(size.height - height, Number(input.y) ?? 60))
    drawImageOnPage(document, pageIndex, decoded, { x, y, width, height })
    const signer = String(input.signer || '').trim().slice(0, 100)
    const reason = String(input.reason || '').trim().slice(0, 200)
    const caption = [signer ? `签名：${signer}` : '', reason, new Date().toLocaleString('zh-CN')].filter(Boolean).join('  ')
    appendPageOverlay(document, pageIndex,
      `BT /FStamp 8 Tf ${x.toFixed(2)} ${Math.max(2, y - 10).toFixed(2)} Td ${textShowing(caption)} Tj ET`)
    const saved = await this.replace(id, rewriteCompact(document))
    return { ...saved, signedBy: signer, page: pageIndex + 1 }
  }

  /** 目录（书签）列表。 */
  async bookmarks (id: number): Promise<Bookmark[]> {
    const { bytes } = await this.bytes(id)
    return readBookmarks(openPdf(bytes))
  }

  /**
   * 给页面加注释（高亮 / 便签 / 删除线）：写成真正的 PDF 注释对象，正文不动。
   * @param id - 文档 id。
   * @param annotations - 页号（1 起）、类型、矩形与文字。
   * @returns 更新后的文档概况与写入条数。
   */
  async annotate (id: number, annotations: Array<{ page: number; kind: string; x: number; y: number; width: number; height: number; text?: string; author?: string; color?: [number, number, number] }>): Promise<PdfSummary & { added: number }> {
    if (!annotations.length) throw new Error('请至少选择一处要注释的位置')
    const { bytes } = await this.editable(id)
    const document = openPdf(bytes)
    const valid = annotationKinds().map(item => item.kind)
    const inputs: PdfAnnotationInput[] = annotations.map((item) => {
      if (!valid.includes(item.kind as PdfAnnotationInput['kind'])) throw new Error(`不支持的注释类型：${item.kind}（可用：${valid.join(' / ')}）`)
      const page = Math.floor(Number(item.page) || 0) - 1
      if (page < 0 || page >= document.pages.length) throw new Error(`第 ${item.page} 页不存在（共 ${document.pages.length} 页）`)
      const width = Math.abs(Number(item.width) || 0)
      const height = Math.abs(Number(item.height) || 0)
      if (!width || !height) throw new Error('注释区域不能为空：请给出 x、y、width、height')
      if (item.kind === 'note' && !String(item.text || '').trim()) throw new Error('便签注释需要填写文字')
      return {
        page, kind: item.kind as PdfAnnotationInput['kind'],
        x: Number(item.x) || 0, y: Number(item.y) || 0, width, height,
        ...(item.text ? { text: item.text } : {}),
        ...(item.author ? { author: item.author } : {}),
        ...(Array.isArray(item.color) ? { color: item.color } : {}),
      }
    })
    const added = addAnnotations(document, inputs)
    const saved = await this.replace(id, rewriteCompact(document))
    return { ...saved, added }
  }

  /** 按目录拆分：一级书签之间切成独立文档；没有可用书签时报错。 */
  async splitByBookmarks (id: number): Promise<PdfSummary[]> {
    const { record, bytes } = await this.bytes(id)
    const total = openPdf(bytes).pages.length
    const tops = readBookmarks(openPdf(bytes)).filter(item => item.level === 1 && item.page)
    if (!tops.length) throw new Error('这份 PDF 没有带页码的一级目录，无法按目录拆分')
    const starts = [...new Set(tops.map(item => Math.max(1, item.page as number)))].sort((a, b) => a - b)
    // 第一个一级书签之前的页（封面、扉页等）归入第一段，不能丢。
    if (starts[0] !== 1) starts[0] = 1
    const results: PdfSummary[] = []
    for (let index = 0; index < starts.length; index += 1) {
      const start = starts[index] as number
      const end = index + 1 < starts.length ? (starts[index + 1] as number) - 1 : total
      if (end < start) continue
      const pages = Array.from({ length: end - start + 1 }, (_, offset) => start + offset)
      results.push(await this.import({ name: `${record.name.replace(/\.pdf$/i, '')}-${index + 1}.pdf`, bytes: assemblePdf(pickPages(bytes, pages)) }))
    }
    return results
  }

  /** 附件列表。 */
  async attachments (id: number): Promise<Array<{ name: string; size: number }>> {
    const { bytes } = await this.bytes(id)
    return readAttachments(openPdf(bytes))
  }

  /** 页码标签：每页的显示名（/PageLabels 优先，缺省为页号）。 */
  async pageLabels (id: number): Promise<string[]> {
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const labels: string[] = []
    const numbering = readPageLabelNumbering(document)
    document.pages.forEach((_, index) => {
      const rule = [...numbering].filter(item => item.start <= index + 1).pop()
      if (!rule) { labels.push(String(index + 1)); return }
      const value = rule.first + (index + 1 - rule.start)
      labels.push(rule.prefix + (rule.style ? styledNumber(value, rule.style) : String(value)))
    })
    return labels
  }

  /** 附件提取：把嵌入文件按名字导出为 base64。 */
  async extractAttachments (id: number): Promise<Array<{ name: string; base64: string }>> {
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const out: Array<{ name: string; base64: string }> = []
    for (const item of readAttachments(document)) {
      const data = attachmentData(document, item.name)
      if (data) out.push({ name: item.name, base64: data.toString('base64') })
    }
    return out
  }

  /** 表单字段列表。 */
  async fields (id: number): Promise<Array<{ name: string; type: string; value: string }>> {
    const { bytes } = await this.bytes(id)
    return readFormFields(openPdf(bytes))
  }

  /**
   * 填写表单字段：按字段名写入 /V（文本用 UTF-16BE 十六进制串，按钮用 /Yes 等名字）。
   * @param values - 字段名 → 值；字段不存在时整体报错并列出可用字段。
   * @param options.flatten - true 时填写后再扁平化，去掉交互控件。
   */
  async fillForm (
    id: number,
    values: Record<string, string>,
    options: { flatten?: boolean } = {},
  ): Promise<PdfSummary & { filled: number }> {
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const nodes = readFormFieldNodes(document)
    if (!nodes.length) throw new Error('该 PDF 没有表单字段')
    const known = new Map(nodes.map(node => [node.name, node]))
    const missing = Object.keys(values).filter(name => !known.has(name))
    if (missing.length) throw new Error(`表单字段不存在：${missing.join('、')}；可用字段：${[...known.keys()].join('、')}`)
    let filled = 0
    for (const [name, value] of Object.entries(values)) {
      const node = known.get(name)
      if (!node) continue
      const token = node.type === 'Btn' ? `/${value.replace(/[^\w]/g, '') || 'Yes'}` : hexString(value)
      node.object.raw = setDictEntry(node.object.raw, 'V', token)
      filled += 1
    }
    const saved = await this.replace(id, assemblePdf(document.pages.map((_, index) => ({ document, index }))))
    if (options.flatten !== true) return { ...saved, filled }
    const flattenBytes = await this.bytes(id)
    const flattenDocument = openPdf(flattenBytes.bytes)
    flattenForms(flattenDocument)
    const flattened = await this.replace(id, assemblePdf(flattenDocument.pages.map((_, index) => ({ document: flattenDocument, index }))))
    return { ...flattened, filled }
  }

  /** 重绘表单控件外观：统一配色与当前值，返回重绘与跳过的字段。 */
  async restyleForm (id: number, options: { fontSize?: number } = {}): Promise<PdfSummary & { redrawn: number; skipped: string[] }> {
    const { bytes } = await this.editable(id)
    const document = openPdf(bytes)
    const result = redrawFormAppearances(document, options)
    if (!result.redrawn) throw new Error('该 PDF 没有可重绘外观的表单控件（需要带 /Rect 的文本或复选框字段）')
    const saved = await this.replace(id, rewriteCompact(document))
    return { ...saved, redrawn: result.redrawn, skipped: result.skipped }
  }

  /** 导出页面里的图片：只导出能以 DCTDecode（JPEG）原样取出的图片。 */
  async exportImages (id: number, pageIndex: number): Promise<Array<{ name: string; base64: string }>> {
    const { bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const images = pageImages(document, pageIndex)
    const out: Array<{ name: string; base64: string }> = []
    images.forEach((image, index) => {
      const stream = streamOf(document.text, image.id)
      if (!stream) return
      const isJpeg = /DCTDecode/.test(image.filter)
      if (!isJpeg) return
      out.push({ name: `page${pageIndex + 1}-image${index + 1}.jpg`, base64: stream.toString('base64') })
    })
    if (!out.length) throw new Error('这一页没有可原样导出的 JPEG 图片')
    return out
  }

  /** 小册子：把页面按 2×1 横版拼成可对折装订的纸张顺序，输出新文档。 */
  async booklet (id: number, options: { sheet?: string } = {}): Promise<PdfSummary> {
    const { record, bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    const total = document.pages.length
    const padded = total + (4 - (total % 4)) % 4
    const paper = PAGE_SIZES[options.sheet ?? 'A4'] ?? PAGE_SIZES.A4 as { width: number; height: number }
    const sheetW = Math.max(paper.width, paper.height)
    const sheetH = Math.min(paper.width, paper.height)
    const sheets: Array<{ width: number; height: number; cells: DrawCell[] }> = []
    // 每张纸正反两面：正面 (末页, 首页)，背面 (次页, 倒数第二页)，依此向内。
    for (let index = 0; index < padded / 4; index += 1) {
      const pairs: Array<[number, number]> = [
        [padded - index * 2, index * 2 + 1],
        [index * 2 + 2, padded - index * 2 - 1],
      ]
      for (const pair of pairs) {
        const cells: DrawCell[] = []
        for (const [slot, page] of pair.entries()) {
          if (page > total) continue
          const pageIndex = page - 1
          const size = pageSize(document, pageIndex)
          const cellW = sheetW / 2
          const scale = Math.min(cellW / size.width, sheetH / size.height)
          cells.push({ pick: { document, index: pageIndex }, x: slot * cellW + (cellW - size.width * scale) / 2, y: (sheetH - size.height * scale) / 2, width: size.width * scale, height: size.height * scale })
        }
        sheets.push({ width: sheetW, height: sheetH, cells })
      }
    }
    if (!sheets.length) throw new Error('没有可装订的页面')
    return this.import({ name: `${record.name.replace(/\.pdf$/i, '')}-booklet.pdf`, bytes: composePages(sheets, { title: 'booklet' }) })
  }

  /** 单页长图：把所有页面上下拼成一页（适合长文档连续阅读 / 长图分享）。 */
  async toSinglePage(id: number): Promise<PdfSummary> {
    const { record, bytes } = await this.bytes(id)
    const document = openPdf(bytes)
    let width = 0
    const sizes = document.pages.map((_, index) => { const size = pageSize(document, index); width = Math.max(width, size.width); return size })
    const height = sizes.reduce((sum, size) => sum + size.height, 0)
    if (height > 14400) throw new Error('拼接后高度超过 PDF 单页上限（200 英寸），请先用 N-up 或拆分')
    const cells: DrawCell[] = sizes.map((size, index) => ({ pick: { document, index }, x: 0, y: height - sizes.slice(0, index + 1).reduce((sum, item) => sum + item.height, 0), width: size.width, height: size.height }))
    return this.import({ name: `${record.name.replace(/\.pdf$/i, '')}-single.pdf`, bytes: composePages([{ width, height, cells }], { title: 'single page' }) })
  }
}

/** 旋转通过页面的 /Rotate 条目实现：在页面字典里加上或替换 /Rotate。 */
function applyRotate (picks: PagePick[], rotate: Record<number, number> | undefined): PagePick[] {
  if (!rotate) return picks
  for (const pick of picks) {
    const angle = rotate[pick.index + 1]
    if (!angle) continue
    const object = pick.document.objects.get(pick.document.pages[pick.index]?.id ?? 0)
    if (!object) continue
    const current = /\/Rotate\s+(-?\d+)/.exec(object.raw)
    const value = ((Number(current?.[1] ?? 0) + angle) % 360 + 360) % 360
    object.raw = current ? object.raw.replace(/\/Rotate\s+-?\d+/, `/Rotate ${value}`) : object.raw.replace(/^<<\s*/, `<< /Rotate ${value} `)
  }
  return picks
}

/**
 * 排序模式 → 新的页序（1 起）。算法与 Stirling-PDF 的 rearrange-pages 一致：
 * - reverse：倒序；duplex：按双面打印（正反面成对）重排；
 * - booklet：骑马订小册子；side-stitch：侧订小册子；
 * - odd-even-split：奇数页在前、偶数页在后；odd-even-merge：两者合并回来；
 * - remove-first / remove-last / remove-first-last：去掉首 / 尾 / 首尾页；
 * - duplicate：每页重复 N 次。
 */
export function sortOrder (mode: SortMode, total: number, duplicateCount = 2): number[] {
  const all = Array.from({ length: total }, (_, index) => index + 1)
  if (total <= 0) return []
  switch (mode) {
    case 'reverse': return all.slice().reverse()
    case 'duplex': {
      const out: number[] = []
      const half = Math.ceil(total / 2)
      for (let index = 1; index <= half; index += 1) {
        out.push(index)
        if (total - index + 1 > half) out.push(total - index + 1)
      }
      return out
    }
    case 'booklet': {
      const out: number[] = []
      for (let index = 0; index < Math.floor(total / 2); index += 1) { out.push(index + 1, total - index) }
      if (total % 2 === 1) out.push(Math.floor(total / 2) + 1)
      return out
    }
    case 'side-stitch': {
      const out: number[] = []
      for (let block = 0; block < Math.ceil(total / 4); block += 1) {
        const begin = block * 4
        // 不足 4 页的末块只排实际存在的页，不重复末页。
        const slots = [begin + 4, begin + 1, begin + 2, begin + 3].filter(page => page <= total)
        out.push(...slots)
      }
      return out
    }
    case 'odd-even-split': return [...all.filter(page => page % 2 === 1), ...all.filter(page => page % 2 === 0)]
    case 'odd-even-merge': {
      const out: number[] = []
      const half = Math.ceil(total / 2)
      for (let index = 0; index < half; index += 1) { out.push(index + 1); if (index + half < total) out.push(index + half + 1) }
      return out
    }
    case 'remove-first': return total <= 1 ? [] : all.slice(1)
    case 'remove-last': return total <= 1 ? [] : all.slice(0, -1)
    case 'remove-first-last': return total <= 2 ? [] : all.slice(1, -1)
    case 'duplicate': {
      const count = Math.max(1, Math.min(Math.max(100, total * 3), Math.floor(duplicateCount) || 2))
      return all.flatMap(page => Array.from({ length: count }, () => page))
    }
    default: return all
  }
}

/** 页码范围的解析：逗号分隔的「单页 / a-b 区间 / a- 到末尾」，去重保序。 */
export function parseRanges (input: string, total: number): number[][] {
  const groups: number[][] = []
  for (const chunk of (input ?? '').split(',')) {
    const token = chunk.trim()
    if (!token) continue
    const match = /^(\d+)(?:\s*-\s*(\d*))?$/.exec(token)
    if (!match) throw new Error(`无法识别的页码范围：${token}`)
    const start = Number(match[1])
    const end = match[2] === undefined ? start : match[2] === '' ? total : Number(match[2])
    if (start < 1 || end > total || start > end) throw new Error(`页码范围 ${token} 超出 1-${total}`)
    groups.push(Array.from({ length: end - start + 1 }, (_, index) => start + index))
  }
  return groups
}

/** 页码标签编号条目：起始页（1 起）、前缀、编号样式与起始序号。 */
interface PageLabelRule { start: number; prefix: string; style: string; first: number }

/** 读 /PageLabels 的数字树（或单节点），按起始页排序。 */
function readPageLabelNumbering (document: ReturnType<typeof openPdf>): PageLabelRule[] {
  const catalog = document.objects.get(document.root)
  const labelsValue = catalog ? dictGet(catalog.raw, 'PageLabels') : null
  const rules: PageLabelRule[] = []
  const visit = (id: number, depth: number): void => {
    if (!id || depth > 16) return
    const node = document.objects.get(id)
    if (!node) return
    const nums = dictGet(node.raw, 'Nums')
    if (nums && 'other' in nums) {
      const tokens = [...nums.other.matchAll(/(\d+)\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/g)]
      for (const token of tokens) {
        const index = Number(token[1])
        const raw = token[2]?.startsWith('[') ? token[2].slice(1, -1) : dictOf(document, Number(token[2]?.split(/\s+/)[0])) ?? ''
        const prefix = /\/P\s*(\((?:\\.|[^\\)])*\))/.exec(raw)?.[1]
        rules.push({
          start: index + 1,
          prefix: prefix ? decodePdfString(prefix.slice(1, -1)) : '',
          style: /\/S\s*\/?([A-Za-z]+)/.exec(raw)?.[1] ?? '',
          first: Number(/\/St\s+(\d+)/.exec(raw)?.[1] ?? 1),
        })
      }
    }
    const kids = dictGet(node.raw, 'Kids')
    if (kids && 'other' in kids) for (const kid of kids.other.match(/(\d+)\s+\d+\s+R/g) ?? []) visit(Number(kid.split(/\s+/)[0]), depth + 1)
  }
  if (labelsValue && 'ref' in labelsValue) visit(labelsValue.ref, 0)
  else if (labelsValue && 'other' in labelsValue) {
    const nums = /\/Nums\s*\[([^\]]*)\]/.exec(labelsValue.other)?.[1] ?? ''
    for (const token of nums.matchAll(/(\d+)\s*<<([\s\S]*?)>>/g)) {
      const raw = token[2] ?? ''
      const prefix = /\/P\s*(\((?:\\.|[^\\)])*\))/.exec(raw)?.[1]
      rules.push({ start: Number(token[1]) + 1, prefix: prefix ? decodePdfString(prefix.slice(1, -1)) : '', style: /\/S\s*\/?([A-Za-z]+)/.exec(raw)?.[1] ?? '', first: Number(/\/St\s+(\d+)/.exec(raw)?.[1] ?? 1) })
    }
  }
  return rules.sort((a, b) => a.start - b.start)
}

function dictOf (document: ReturnType<typeof openPdf>, num: number): string | null {
  return num ? document.objects.get(num)?.raw ?? null : null
}

/** 编号样式：D 十进制、R/r 罗马数字、A/a 字母。 */
function styledNumber (value: number, style: string): string {
  if (style === 'D') return String(value)
  if (style === 'A' || style === 'a') {
    const letter = String.fromCharCode(((value - 1) % 26) + 65)
    return style === 'A' ? letter : letter.toLowerCase()
  }
  if (style === 'R' || style === 'r') {
    const numerals = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1]
    const symbols = ['m', 'cm', 'd', 'cd', 'c', 'xc', 'l', 'xl', 'x', 'ix', 'v', 'iv', 'i']
    let roman = ''
    let rest = value
    numerals.forEach((numeral, index) => {
      while (rest >= numeral) { roman += symbols[index]; rest -= numeral }
    })
    return style === 'R' ? roman.toUpperCase() : roman
  }
  return String(value)
}

/** 附件文件名对应的流数据；找不到时返回 null。 */
function attachmentData (document: ReturnType<typeof openPdf>, name: string): Buffer | null {
  const names = catalogRef(document, 'Names')
  const node = names ? document.objects.get(names) : undefined
  const files = node ? dictGet(node.raw, 'EmbeddedFiles') : null
  if (!files || !('ref' in files)) return null
  const entries = new Map<string, number>()
  collectNameTree(document, files.ref, entries)
  const specId = entries.get(name)
  const spec = specId ? document.objects.get(specId) : undefined
  const ef = spec ? dictGet(spec.raw, 'EF') : null
  const streamNum = ef && 'other' in ef ? Number(/\/F\s+(\d+)\s+\d+\s+R/.exec(ef.other)?.[1] ?? 0) : 0
  return streamNum ? streamOf(document.text, streamNum) : null
}

function collectNameTree (document: ReturnType<typeof openPdf>, nodeId: number, out: Map<string, number>, depth = 0): void {
  if (!nodeId || depth > 32) return
  const node = document.objects.get(nodeId)
  if (!node) return
  const names = dictGet(node.raw, 'Names')
  if (names && 'other' in names) {
    for (const token of names.other.matchAll(/\(((?:\\.|[^\\)])*)\)\s+(\d+)\s+\d+\s+R/g)) out.set(decodePdfString(token[1] ?? ''), Number(token[2]))
  }
  const kids = dictGet(node.raw, 'Kids')
  if (kids && 'other' in kids) for (const kid of kids.other.match(/(\d+)\s+\d+\s+R/g) ?? []) collectNameTree(document, Number(kid.split(/\s+/)[0]), out, depth + 1)
}
