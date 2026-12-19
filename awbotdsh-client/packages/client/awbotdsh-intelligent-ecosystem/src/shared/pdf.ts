/**
 * 最小多页 PDF：每页一张 JPEG（DCTDecode），文字不可选中，零额外依赖。
 * 导图、流程图与原型共用同一份写入器，错误与 Producer 文案由调用方注入。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/shared/pdf
 */
export interface PdfPage {
  jpeg: Uint8Array
  width: number
  height: number
}

export interface PdfOptions {
  title?: string
  pageSize?: 'auto' | 'a4' | 'a3'
  orientation?: 'auto' | 'portrait' | 'landscape'
}

/** 文字页里的一行：字体为 Helvetica（西文）或 HostCjk（中文），x/y 以页面左下角为原点。 */
export interface PdfTextLine {
  text: string
  x: number
  y: number
  size: number
  font?: 'latin' | 'cjk'
}

export interface PdfProfile {
  error: (code: string, message: string) => Error
  producer: string
  defaultTitle: string
}

const A4: [number, number] = [595.28, 841.89]
const A3: [number, number] = [841.89, 1190.55]
const MARGIN = 36

function pdfText (value: string): string {
  if (/^[\x20-\x7e]*$/u.test(value)) return `(${value.replace(/[\\()]/gu, '\\$&')})`
  const hex = Buffer.from(value, 'utf16le').swap16().toString('hex').toUpperCase()
  return `<FEFF${hex}>`
}

function pageBox (imageWidth: number, imageHeight: number, options: PdfOptions): { width: number; height: number } {
  const size = options.pageSize ?? 'a4'
  let width: number
  let height: number
  if (size === 'auto') {
    width = imageWidth * 0.75 + MARGIN * 2
    height = imageHeight * 0.75 + MARGIN * 2
  } else {
    [width, height] = size === 'a3' ? A3 : A4
  }
  const landscape = options.orientation === 'landscape'
    || (options.orientation === 'auto' && imageWidth > imageHeight)
  if (landscape) [width, height] = [Math.max(width, height), Math.min(width, height)]
  else if (options.orientation === 'portrait') [width, height] = [Math.min(width, height), Math.max(width, height)]
  return { width, height }
}

function pageContent (
  page: PdfPage,
  options: PdfOptions,
  profile: PdfProfile,
): { content: Buffer; width: number; height: number } {
  if (page.jpeg.length < 4 || page.jpeg[0] !== 0xff || page.jpeg[1] !== 0xd8) {
    throw profile.error('invalid_image', 'PDF 导出需要 JPEG 数据')
  }
  const box = pageBox(page.width, page.height, options)
  const availableW = Math.max(1, box.width - MARGIN * 2)
  const availableH = Math.max(1, box.height - MARGIN * 2)
  const scale = Math.min(availableW / page.width, availableH / page.height)
  const drawW = page.width * scale
  const drawH = page.height * scale
  const x = (box.width - drawW) / 2
  const y = (box.height - drawH) / 2
  const content = Buffer.from(`q\n${drawW.toFixed(3)} 0 0 ${drawH.toFixed(3)} ${x.toFixed(3)} ${y.toFixed(3)} cm\n/Im0 Do\nQ\n`, 'ascii')
  return { content, width: box.width, height: box.height }
}

export function pdfFromJpegs (pages: PdfPage[], options: PdfOptions = {}, profile: PdfProfile): Uint8Array {
  if (!pages.length) throw profile.error('empty_pdf', '没有可导出的页面')
  const objects: Buffer[] = []
  const pageIds: number[] = []
  const pageObjects: Array<{
    pageId: number
    contentId: number
    imageId: number
    content: Buffer
    page: PdfPage
    box: { width: number; height: number }
  }> = []
  for (const page of pages) {
    const { content, width, height } = pageContent(page, options, profile)
    pageObjects.push({ pageId: 0, contentId: 0, imageId: 0, content, page, box: { width, height } })
  }
  const firstPageId = 3
  pageObjects.forEach((entry, index) => {
    entry.pageId = firstPageId + index * 3
    entry.contentId = entry.pageId + 1
    entry.imageId = entry.pageId + 2
    pageIds.push(entry.pageId)
  })
  objects.push(Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'ascii'))
  objects.push(Buffer.from(`<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`, 'ascii'))
  for (const entry of pageObjects) {
    objects.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${entry.box.width.toFixed(2)} ${entry.box.height.toFixed(2)}] /Resources << /XObject << /Im0 ${entry.imageId} 0 R >> >> /Contents ${entry.contentId} 0 R >>`, 'ascii'))
    objects.push(Buffer.concat([
      Buffer.from(`<< /Length ${entry.content.length} >>\nstream\n`, 'ascii'),
      entry.content,
      Buffer.from('endstream', 'ascii'),
    ]))
    objects.push(Buffer.concat([
      Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${Math.round(entry.page.width)} /Height ${Math.round(entry.page.height)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${entry.page.jpeg.length} >>\nstream\n`, 'ascii'),
      Buffer.from(entry.page.jpeg),
      Buffer.from('\nendstream', 'ascii'),
    ]))
  }
  const infoId = objects.length + 1
  const title = options.title ? pdfText(options.title) : profile.defaultTitle
  objects.push(Buffer.from(`<< /Title ${title} /Producer (${profile.producer}) >>`, 'ascii'))
  const header = Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'binary')
  const chunks: Buffer[] = [header]
  const offsets: number[] = []
  let position = header.length
  objects.forEach((body, index) => {
    offsets.push(position)
    const object = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`, 'ascii'),
      body,
      Buffer.from('\nendobj\n', 'ascii'),
    ])
    chunks.push(object)
    position += object.length
  })
  const xrefOffset = position
  const xref = ['xref', `0 ${objects.length + 1}`, '0000000000 65535 f ']
  for (const offset of offsets) xref.push(`${String(offset).padStart(10, '0')} 00000 n `)
  xref.push('trailer', `<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoId} 0 R >>`, 'startxref', String(xrefOffset), '%%EOF', '')
  chunks.push(Buffer.from(xref.join('\n'), 'ascii'))
  return new Uint8Array(Buffer.concat(chunks))
}

/**
 * 可选中文字的 PDF：每页一组文本行，使用 Helvetica 与内置的中日韩无衬线字型。
 * 字型按 Base14 引用、不带字体程序，由阅读器替换，因此不依赖任何嵌入字体文件。
 * @param pages - 每页的行数组（左下角坐标）。
 * @param options - 页面尺寸与标题。
 * @param profile - 错误与 Producer 文案。
 * @returns 完整的 PDF 字节。
 */
export function pdfFromTextLines (pages: PdfTextLine[][], options: PdfOptions = {}, profile: PdfProfile): Uint8Array {
  if (!pages.length) throw profile.error('empty_pdf', '没有可导出的页面')
  const scene: PdfTextLine[][] = []
  for (const lines of pages) {
    const height = pageBox(0, 0, options).height
    let offset = 0
    let chunk: PdfTextLine[] = []
    for (const line of lines) {
      if (line.y - offset < MARGIN) {
        scene.push(chunk)
        chunk = []
        offset += height - MARGIN * 2
      }
      chunk.push({ ...line, y: line.y - offset })
    }
    scene.push(chunk)
  }
  const objects: Buffer[] = []
  const pageIds: number[] = []
  const entries: Array<{ pageId: number; contentId: number; content: Buffer; box: { width: number; height: number } }> = []
  for (const lines of scene) {
    const box = pageBox(0, 0, options)
    // 含非 ASCII 的行整体交给 CJK 字型：UCS-2 十六进制串不带 BOM，Helvetica 只收 WinAnsi 字面量。
    const content = Buffer.from(lines.map(line => {
      const cjk = line.font === 'cjk' || /[^\x20-\x7e]/u.test(line.text)
      const shown = cjk
        ? `<${Buffer.from(line.text, 'utf16le').swap16().toString('hex').toUpperCase()}>`
        : pdfText(line.text)
      return `BT ${cjk ? '/F2' : '/F1'} ${line.size} Tf ${line.x.toFixed(2)} ${line.y.toFixed(2)} Td ${shown} Tj ET`
    }).join('\n'), 'ascii')
    entries.push({ pageId: 0, contentId: 0, content, box })
  }
  const firstPageId = 5
  entries.forEach((entry, index) => {
    entry.pageId = firstPageId + index * 2
    entry.contentId = entry.pageId + 1
    pageIds.push(entry.pageId)
  })
  objects.push(Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'ascii'))
  objects.push(Buffer.from(`<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`, 'ascii'))
  objects.push(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', 'ascii'))
  objects.push(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /HeiseiKakuGo-W5 /Encoding /UniJIS-UCS2-H >>', 'ascii'))
  for (const entry of entries) {
    objects.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${entry.box.width.toFixed(2)} ${entry.box.height.toFixed(2)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${entry.contentId} 0 R >>`, 'ascii'))
    objects.push(Buffer.concat([
      Buffer.from(`<< /Length ${entry.content.length} >>\nstream\n`, 'ascii'),
      entry.content,
      Buffer.from('\nendstream', 'ascii'),
    ]))
  }
  const infoId = objects.length + 1
  const title = options.title ? pdfText(options.title) : profile.defaultTitle
  objects.push(Buffer.from(`<< /Title ${title} /Producer (${profile.producer}) >>`, 'ascii'))
  const header = Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'binary')
  const chunks: Buffer[] = [header]
  const offsets: number[] = []
  let position = header.length
  objects.forEach((body, index) => {
    offsets.push(position)
    const object = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`, 'ascii'), body, Buffer.from('\nendobj\n', 'ascii')])
    chunks.push(object)
    position += object.length
  })
  const xrefOffset = position
  const xref = ['xref', `0 ${objects.length + 1}`, '0000000000 65535 f ']
  for (const offset of offsets) xref.push(`${String(offset).padStart(10, '0')} 00000 n `)
  xref.push('trailer', `<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoId} 0 R >>`, 'startxref', String(xrefOffset), '%%EOF', '')
  chunks.push(Buffer.from(xref.join('\n'), 'ascii'))
  return new Uint8Array(Buffer.concat(chunks))
}
