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
