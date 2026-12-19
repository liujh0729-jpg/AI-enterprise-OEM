/**
 * PDF 组装：按选中的页面把对象集裁剪出来，重新编号后写成新的 PDF。
 * 熔炼自 PdfCraft 的 combine / extract / split / organize 操作。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/pdf/writer
 */
import { deflateSync } from 'node:zlib'
import { appendedStreams, openPdf, pageContent, pageResources, pageSize, reachableObjects, streamOf, type PdfDocument } from './engine.ts'

/** 一页的来源：文档 + 页序号（0 起）。 */
export interface PagePick {
  document: PdfDocument
  index: number
}

interface RawObject {
  value: string
  stream: Buffer | null
  /** 流数据是否已由本模块解码（决定序列化时是否去掉旧 /Filter）。 */
  decoded?: boolean
}

/** 收集页面依赖的对象，重编号后序列化。 */
class Assembler {
  private readonly map = new Map<string, number>()
  private readonly raw = new Map<number, RawObject>()
  private next = 1

  constructor (private readonly sources: PdfDocument[]) {}

  /** 把一个来源对象（及其递归引用）搬进来，返回新编号。 */
  import (sourceIndex: number, num: number): number {
    const key = `${sourceIndex}:${num}`
    const existing = this.map.get(key)
    if (existing) return existing
    const doc = this.sources[sourceIndex] as PdfDocument
    const object = doc.objects.get(num)
    const assigned = this.next++
    this.map.set(key, assigned)
    if (!object) {
      this.raw.set(assigned, { value: 'null', stream: null })
      return assigned
    }
    const appendedMap = appendedStreams.get(doc)
    // 追加的叠加流（水印/页码/页眉）不来自原文件，按文档登记表取。
    const stream = streamOf(doc.text, num, appendedMap)
    // 只有「声明 Flate、已被 streamOf 解压」的流才算解码过：序列化时去掉旧 /Filter。
    // JPEG 等原样字节流保留自己的过滤器。
    const declaredFlate = /\/Filter\s*\/FlateDecode\b/.test(object.raw)
    const decoded = stream !== null && (declaredFlate || appendedMap?.has(num) === true)
    this.raw.set(assigned, { value: this.rewrite(sourceIndex, object.raw), stream, ...(decoded ? { decoded } : {}) })
    return assigned
  }

  /** 把对象原文里的引用换成新编号；未解析到的引用退化成 null，保证输出可读。 */
  private rewrite (sourceIndex: number, value: string): string {
    return value.replace(/(\d+)\s+(\d+)\s+R\b/g, (_whole, num: string) => {
      const doc = this.sources[sourceIndex] as PdfDocument
      if (!doc.objects.has(Number(num))) return 'null'
      return `${this.import(sourceIndex, Number(num))} 0 R`
    })
  }

  /** 预留一个对象编号。 */
  reserve (): number {
    const assigned = this.next++
    this.raw.set(assigned, { value: 'null', stream: null })
    return assigned
  }

  set (num: number, value: string, stream: Buffer | null = null): void {
    this.raw.set(num, { value, stream })
  }

  /** 已登记的正文（引用已改写）；不存在时为 null。 */
  body (num: number): string | null {
    return this.raw.get(num)?.value ?? null
  }

  /** 序列化整个文件；catalog 与 pages 已由调用方填好。 */
  serialize (catalog: number, info: number | null): Uint8Array {
    const chunks: Buffer[] = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1')]
    const offsets: number[] = []
    let position = chunks[0]?.length ?? 0
    const size = this.next
    for (let num = 1; num < size; num += 1) {
      const object = this.raw.get(num) ?? { value: 'null', stream: null }
      offsets.push(position)
      const head = `${num} 0 obj\n${object.value}\n`
      if (object.stream) {
        const length = object.stream.length
        const body = Buffer.concat([
          Buffer.from(`${head.replace(/\n$/, '')}\nstream\n`, 'latin1'),
          object.stream,
          Buffer.from('\nendstream\nendobj\n', 'latin1'),
        ])
        // 字典里已有 /Length 时以实际流长度为准，避免继承来的旧长度出错。
        const fixed = body.toString('latin1').startsWith(head)
          ? Buffer.concat([Buffer.from(fixLength(head, length, object.decoded === true), 'latin1'), body.subarray(head.length)])
          : body
        chunks.push(fixed)
        position += fixed.length
      } else {
        const body = Buffer.from(`${head}endobj\n`, 'latin1')
        chunks.push(body)
        position += body.length
      }
    }
    const xrefOffset = position
    const xref = ['xref', `0 ${size}`, '0000000000 65535 f ']
    for (const offset of offsets) xref.push(`${String(offset).padStart(10, '0')} 00000 n `)
    xref.push('trailer', `<< /Size ${size} /Root ${catalog} 0 R${info ? ` /Info ${info} 0 R` : ''} >>`, 'startxref', String(xrefOffset), '%%EOF', '')
    chunks.push(Buffer.from(xref.join('\n'), 'latin1'))
    return new Uint8Array(Buffer.concat(chunks))
  }
}

/**
 * 用实际流长度修正 /Length。
 * @param decoded - 该流已由本模块解码为明文（内容流、追加层），需去掉旧 /Filter；
 *   原样搬运的字节流（JPEG / Flate 图片）保留自己的过滤器。
 */
function fixLength (head: string, length: number, decoded: boolean): string {
  const base = head.replace(/\n$/, '')
  const dict = decoded ? base.replace(/\/Filter\s*(\[[^\]]*\]|\/\w+)/g, '') : base
  const fixed = /\/Length\s+\d+/.test(dict) ? dict.replace(/\/Length\s+\d+/, `/Length ${length}`) : dict.replace(/>>\s*$/, `/Length ${length} >>`)
  return `${fixed}\n`
}

/**
 * 从多份文档里挑页重新组装。
 * @param picks - 按输出顺序排列的页面。
 * @param options - 标题等元数据。
 * @returns 新的 PDF 字节。
 */
export function assemblePdf (picks: PagePick[], options: AssembleOptions = {}): Uint8Array {
  if (!picks.length) throw new Error('至少需要一页才能生成 PDF')
  const sources: PdfDocument[] = []
  for (const pick of picks) if (!sources.includes(pick.document)) sources.push(pick.document)
  const assembler = new Assembler(sources)
  const catalog = assembler.reserve()
  const rootPages = assembler.reserve()
  const pageIds: number[] = []
  for (const pick of picks) {
    const sourceIndex = sources.indexOf(pick.document)
    const page = pick.document.pages[pick.index]
    if (!page) continue
    const pageId = assembler.import(sourceIndex, page.id)
    pageIds.push(pageId)
    // 在已改写引用的正文上改父节点；不能用原文件里的页面字典，否则字体等引用会指回旧编号。
    const body = assembler.body(pageId) ?? '<< >>'
    assembler.set(pageId, /\/Parent\s+\d+\s+0\s+R/.test(body)
      ? body.replace(/\/Parent\s+\d+\s+0\s+R/, `/Parent ${rootPages} 0 R`)
      : body.replace(/^<<\s*/, `<< /Parent ${rootPages} 0 R `))
  }
  assembler.set(rootPages, `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`)
  assembler.set(catalog, `<< /Type /Catalog /Pages ${rootPages} 0 R >>`)
  let info: number | null = null
  if (options.title || options.metadata) {
    info = assembler.reserve()
    const meta = options.metadata ?? {}
    const fields: string[] = []
    if (options.title) fields.push(`/Title ${pdfString(options.title)}`)
    for (const [key, value] of Object.entries(meta)) if (value) fields.push(`/${key} ${pdfString(value)}`)
    fields.push('/Producer (awbotdsh-intelligent-ecosystem)')
    assembler.set(info, `<< ${fields.join(' ')} >>`)
  }
  return assembler.serialize(catalog, info)
}

/** 组装参数：标题与文档信息。 */
export interface AssembleOptions {
  title?: string
  metadata?: Partial<Record<'Title' | 'Author' | 'Subject' | 'Keywords' | 'Creator', string>>
}

/**
 * 压缩 / 清理：只保留可达对象、去掉流上已解码的 /Filter、重写一次 xref。
 * 对已带冗余对象、旧修订或重复资源的文件通常能明显变小；对已高度压缩的文件变化不大。
 */
export function rewriteCompact (document: PdfDocument, options: { title?: string } = {}): Uint8Array {
  const reached = reachableObjects(document)
  const assembler = new Assembler([document])
  const map = new Map<number, number>()
  // 先搬 catalog 与页面，确保它们的引用编号已分配；其余可达对象随后补齐。
  const catalog = document.root ? assembler.import(0, document.root) : assembler.reserve()
  for (const page of document.pages) assembler.import(0, page.id)
  for (const num of [...reached].sort((a, b) => a - b)) map.set(num, assembler.import(0, num))
  const catalogBody = document.objects.get(document.root)?.raw ?? '<< /Type /Catalog >>'
  const pagesRef = /\/Pages\s+(\d+)\s+0\s+R/.exec(catalogBody)?.[1]
  const rootPages = pagesRef ? map.get(Number(pagesRef)) ?? 0 : 0
  // 只替换 /Pages 的编号，保留目录、附件、表单、页码标签等其它条目（它们已随可达对象搬入）。
  const rewrittenCatalog = /\/Pages\s+\d+\s+0\s+R/.test(catalogBody)
    ? catalogBody.replace(/\/Pages\s+\d+\s+0\s+R/, `/Pages ${rootPages} 0 R`)
    : catalogBody.replace(/^<<\s*/, `<< /Pages ${rootPages} 0 R `)
  assembler.set(catalog, rewrittenCatalog)
  const infoRef = document.trailer.get('Info')
  const oldInfo = infoRef && 'ref' in infoRef ? map.get(infoRef.ref) : undefined
  let info: number | null = oldInfo ?? null
  if (options.title) {
    info = assembler.reserve()
    assembler.set(info, `<< /Title ${pdfString(options.title)} /Producer (awbotdsh-intelligent-ecosystem) >>`)
  }
  return assembler.serialize(catalog, info)
}

/** 资源字典原文里的引用逐个搬入组装器并换成新编号（保留 /Font /XObject 等结构）。 */
function resourcesFor (assembler: Assembler, sourceIndex: number, document: PdfDocument, pageIndex: number): string {
  const resources = pageResources(document, pageIndex)
  return resources.replace(/(\d+)\s+(\d+)\s+R\b/g, (_whole, num: string) => {
    const id = Number(num)
    return document.objects.has(id) ? `${assembler.import(sourceIndex, id)} 0 R` : 'null'
  })
}

/** 新页上的一个绘制单元：源页 + 目标矩形（pt，左下角原点）。 */
export interface DrawCell {
  pick: PagePick
  x: number
  y: number
  width: number
  height: number
}

/**
 * 把源页作为 Form XObject 画到一张或多张新页上（拼版、海报切分、缩放共用）。
 * 每个源页的内容流与资源整体搬运，源内容流被包进 q … Q，不会泄漏图形状态。
 * @param pages - 每张新页的尺寸与要画的单元。
 * @returns 新 PDF 字节。
 */
export function composePages (pages: Array<{ width: number; height: number; cells: DrawCell[] }>, options: { title?: string } = {}): Uint8Array {
  if (!pages.length) throw new Error('至少需要一页才能生成 PDF')
  const sources: PdfDocument[] = []
  for (const page of pages) for (const cell of page.cells) if (!sources.includes(cell.pick.document)) sources.push(cell.pick.document)
  const assembler = new Assembler(sources)
  const catalog = assembler.reserve()
  const rootPages = assembler.reserve()
  const pageIds: number[] = []
  for (const page of pages) {
    const pageId = assembler.reserve()
    const xobjects: string[] = []
    const drawings: string[] = []
    page.cells.forEach((cell, index) => {
      const size = pageSize(cell.pick.document, cell.pick.index)
      const formId = assembler.reserve()
      const content = pageContent(cell.pick.document, cell.pick.index).toString('latin1')
      // 资源字典里的对象号属于源文档，必须经组装器搬入并重编号，否则字体/图片引用会指错。
      const resources = resourcesFor(assembler, sources.indexOf(cell.pick.document), cell.pick.document, cell.pick.index)
      assembler.set(formId, `<< /Type /XObject /Subtype /Form /BBox [0 0 ${size.width} ${size.height}] /Resources ${resources} /Length ${Buffer.byteLength(content, 'latin1')} >>`, Buffer.from(content, 'latin1'))
      const key = `Fm${index}`
      xobjects.push(`/${key} ${formId} 0 R`)
      const scaleX = cell.width / (size.width || 1)
      const scaleY = cell.height / (size.height || 1)
      drawings.push(`q ${scaleX.toFixed(4)} 0 0 ${scaleY.toFixed(4)} ${cell.x.toFixed(2)} ${cell.y.toFixed(2)} cm /${key} Do Q`)
    })
    const content = Buffer.from(drawings.join('\n'), 'latin1')
    const contentId = assembler.reserve()
    assembler.set(contentId, `<< /Length ${content.length} >>`, content)
    assembler.set(pageId, `<< /Type /Page /MediaBox [0 0 ${page.width.toFixed(2)} ${page.height.toFixed(2)}] /Resources << /XObject << ${xobjects.join(' ')} >> >> /Contents ${contentId} 0 R >>`)
    pageIds.push(pageId)
  }
  assembler.set(rootPages, `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`)
  assembler.set(catalog, `<< /Type /Catalog /Pages ${rootPages} 0 R >>`)
  let info: number | null = null
  if (options.title) {
    info = assembler.reserve()
    assembler.set(info, `<< /Title ${pdfString(options.title)} /Producer (awbotdsh-intelligent-ecosystem) >>`)
  }
  return assembler.serialize(catalog, info)
}

function pdfString (value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return `(${value.replace(/[\\()]/g, '\\$&')})`
  const hex = Buffer.from(value, 'utf16le').swap16().toString('hex').toUpperCase()
  return `<FEFF${hex}>`
}

/**
 * 图片转 PDF：每张图一页，页面尺寸按图片的 72dpi 尺寸。JPEG 原样嵌入（DCTDecode），
 * 已解码的 RGB 像素用 Flate 压缩嵌入。图片按等比缩放居中放进页面。
 * @param images - 已解码的图片（见 images.ts 的 decodeImage）。
 * @param options - 标题。
 * @returns 新 PDF 字节。
 */
export function pdfFromImages (images: Array<{ width: number; height: number; kind: 'jpeg' | 'rgb'; data: Buffer }>, options: { title?: string } = {}): Uint8Array {
  if (!images.length) throw new Error('请至少选择一张图片')
  const assembler = new Assembler([])
  const catalog = assembler.reserve()
  const rootPages = assembler.reserve()
  const pageIds: number[] = []
  for (const image of images) {
    const imageId = assembler.reserve()
    const width = Math.max(1, Math.round(image.width))
    const height = Math.max(1, Math.round(image.height))
    if (image.kind === 'jpeg') {
      assembler.set(imageId, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.data.length} >>`, image.data)
    } else {
      const compressed = deflateSync(image.data)
      assembler.set(imageId, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.length} >>`, compressed)
    }
    const content = Buffer.from(`q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`, 'latin1')
    const contentId = assembler.reserve()
    assembler.set(contentId, `<< /Length ${content.length} >>`, content)
    const pageId = assembler.reserve()
    assembler.set(pageId, `<< /Type /Page /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`)
    pageIds.push(pageId)
  }
  assembler.set(rootPages, `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`)
  assembler.set(catalog, `<< /Type /Catalog /Pages ${rootPages} 0 R >>`)
  let info: number | null = null
  if (options.title) {
    info = assembler.reserve()
    assembler.set(info, `<< /Title ${pdfString(options.title)} /Producer (awbotdsh-intelligent-ecosystem) >>`)
  }
  return assembler.serialize(catalog, info)
}

/**
 * 表格转 PDF 页面：按 A4 横向分页，首行作表头并每页重复，画网格线与行底色。
 * @param rows - 单元格文本（首行表头）。
 * @param options - 标题。
 * @returns 新 PDF 字节。
 */
export function pdfFromTable (rows: string[][], options: { title?: string } = {}): Uint8Array {
  if (!rows.length) throw new Error('表格为空')
  const pageWidth = 841.89
  const pageHeight = 595.28
  const margin = 28
  const columns = Math.max(1, ...rows.map(row => row.length))
  const cellWidth = (pageWidth - margin * 2) / columns
  const fontSize = Math.max(6, Math.min(9, cellWidth / 8))
  const lineHeight = fontSize + 4
  const rowHeight = (row: string[]): number => {
    const wrapped = Math.max(1, ...Array.from({ length: columns }, (_, column) => Math.ceil((row[column] ?? '').length / Math.max(1, Math.floor(cellWidth / (fontSize * 0.6))))))
    return wrapped * lineHeight + 4
  }
  const pages: string[] = []
  let body = ''
  let y = pageHeight - margin
  const header = rows[0] ?? []
  const startPage = (): void => {
    y = pageHeight - margin
    // 表头：浅灰底 + 粗体。
    const headerHeight = rowHeight(header)
    body += `q 0.92 0.92 0.92 rg ${margin} ${(y - headerHeight).toFixed(2)} ${(pageWidth - margin * 2).toFixed(2)} ${headerHeight.toFixed(2)} re f Q\n`
    header.forEach((value, column) => {
      body += `BT ${fontFor(value)} ${fontSize} Tf ${(margin + column * cellWidth + 2).toFixed(2)} ${(y - fontSize - 2).toFixed(2)} Td ${textForPdf(value)} Tj ET\n`
    })
    y -= headerHeight
  }
  startPage()
  for (const row of rows.slice(1)) {
    const height = rowHeight(row)
    if (y - height < margin) {
      pages.push(body)
      body = ''
      startPage()
    }
    row.forEach((value, column) => {
      const maxChars = Math.max(1, Math.floor(cellWidth / (fontSize * 0.6)))
      const chunks = value ? Array.from({ length: Math.ceil(value.length / maxChars) }, (_, index) => value.slice(index * maxChars, (index + 1) * maxChars)) : ['']
      chunks.forEach((chunk, line) => {
        body += `BT ${fontFor(chunk)} ${fontSize} Tf ${(margin + column * cellWidth + 2).toFixed(2)} ${(y - fontSize - 2 - line * lineHeight).toFixed(2)} Td ${textForPdf(chunk)} Tj ET\n`
      })
    })
    // 单元格网格。
    for (let column = 0; column <= columns; column += 1) {
      const x = margin + column * cellWidth
      body += `0.75 w 0.6 0.6 0.6 RG ${x.toFixed(2)} ${(y - height).toFixed(2)} m ${x.toFixed(2)} ${y.toFixed(2)} l S\n`
    }
    body += `0.75 w 0.6 0.6 0.6 RG ${margin} ${(y - height).toFixed(2)} m ${(pageWidth - margin).toFixed(2)} ${(y - height).toFixed(2)} l S\n`
    y -= height
  }
  pages.push(body)

  const assembler = new Assembler([])
  const catalog = assembler.reserve()
  const rootPages = assembler.reserve()
  const latinFont = assembler.reserve()
  const cjkFont = assembler.reserve()
  assembler.set(latinFont, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  assembler.set(cjkFont, '<< /Type /Font /Subtype /Type1 /BaseFont /HeiseiKakuGo-W5 /Encoding /UniJIS-UCS2-H >>')
  const pageIds: number[] = []
  for (const content of pages) {
    const bytes = Buffer.from(content, 'latin1')
    const contentId = assembler.reserve()
    assembler.set(contentId, `<< /Length ${bytes.length} >>`, bytes)
    const pageId = assembler.reserve()
    assembler.set(pageId, `<< /Type /Page /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 ${latinFont} 0 R /F2 ${cjkFont} 0 R >> >> /Contents ${contentId} 0 R >>`)
    pageIds.push(pageId)
  }
  assembler.set(rootPages, `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`)
  assembler.set(catalog, `<< /Type /Catalog /Pages ${rootPages} 0 R >>`)
  let info: number | null = null
  if (options.title) {
    info = assembler.reserve()
    assembler.set(info, `<< /Title ${pdfString(options.title)} /Producer (awbotdsh-intelligent-ecosystem) >>`)
  }
  return assembler.serialize(catalog, info)
}

/** 单元格文字：ASCII 走字面量，其余走 CJK 十六进制串。 */
function textForPdf (value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return `(${value.replace(/[\\()]/g, '\\$&')})`
  return `<${Buffer.from(value, 'utf16le').swap16().toString('hex').toUpperCase()}>`
}

/** 字体资源：含非 ASCII 字符时用 CJK 字型，否则用 Helvetica。 */
function fontFor (value: string): string {
  return /^[\x20-\x7e]*$/.test(value) ? '/F1' : '/F2'
}

/** 便捷入口：从文件字节按页号（1 起）挑页；空列表表示全部页。 */
export function pickPages (bytes: Uint8Array, pages: number[] = []): PagePick[] {
  const document = openPdf(bytes)
  if (document.encrypted) throw new Error('该 PDF 已加密，暂不支持在插件内处理；请先用原文密码在其他工具中解除加密')
  const wanted = pages.length ? pages : document.pages.map((_, index) => index + 1)
  return wanted.map(page => {
    const index = page - 1
    if (!document.pages[index]) throw new Error(`页码超出范围：${page}（共 ${document.pages.length} 页）`)
    return { document, index }
  })
}

