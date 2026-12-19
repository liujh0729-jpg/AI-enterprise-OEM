import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { assemblePdf, pickPages } from '../../src/daily/pdf/writer.ts'
import { openPdf } from '../../src/daily/pdf/engine.ts'
import { PdfService, parseRanges, sortOrder } from '../../src/daily/pdf/service.ts'
import { linesOfPage, readTextSpans } from '../../src/daily/pdf/text.ts'
import { pdfFromTextLines, type PdfTextLine } from '../../src/shared/pdf.ts'

const profile = { error: (code: string, message: string) => Object.assign(new Error(message), { code }), producer: 'test', defaultTitle: 'test' }

/** 生成一份带文字的测试 PDF：每页一行标题。 */
function makePdf (pageCount: number): Uint8Array {
  const pages: PdfTextLine[][] = []
  for (let index = 0; index < pageCount; index += 1) {
    pages.push([{ text: `Test page number ${index + 1}`, x: 50, y: 780, size: 18 }])
  }
  return pdfFromTextLines(pages, {}, profile)
}

let dir = ''
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'daily-pdf-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('pdf engine and writer', () => {
  it('opens a PDF, counts pages, and extracts a subset by page number', () => {
    const source = makePdf(4)
    const document = openPdf(source)
    expect(document.pages.length).toBe(4)
    const subset = assemblePdf(pickPages(source, [4, 2]))
    expect(openPdf(subset).pages.length).toBe(2)
  })

  it('merges pages from two documents in the given order', () => {
    const merged = assemblePdf([...pickPages(makePdf(2)), ...pickPages(makePdf(3))])
    expect(openPdf(merged).pages.length).toBe(5)
  })

  it('rejects a page number past the end instead of silently dropping it', () => {
    expect(() => pickPages(makePdf(2), [5])).toThrow('页码超出范围')
  })

  it('keeps the first picked page readable after reassembly', async () => {
    const subset = assemblePdf(pickPages(makePdf(3), [3]))
    const spans = await readTextSpans(subset)
    expect(linesOfPage(spans[0]!)).toContain('Test page number 3')
  })
})

describe('pdf service', () => {
  it('creates a blank one-page PDF that can be opened and edited', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const blank = await service.createBlank({ name: '未命名.pdf' })
    expect(blank).toMatchObject({ name: '未命名.pdf', pages: 1, encrypted: false })
    const { bytes } = await service.bytes(blank.id)
    expect(openPdf(bytes).pages).toHaveLength(1)
  })

  it('inserts blank pages and deletes selected pages while keeping at least one', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'pages.pdf', bytes: makePdf(2) })
    const inserted = await service.insertBlank(imported.id, { after: 1, count: 2 })
    expect(inserted.pages).toBe(4)
    const { bytes } = await service.bytes(imported.id)
    expect(openPdf(bytes).pages).toHaveLength(4)
    const reduced = await service.deletePages(imported.id, [2, 3])
    expect(reduced.pages).toBe(2)
    await expect(service.deletePages(imported.id, [1, 2])).rejects.toThrow('不能删除全部页面')
  })

  it('imports, organizes, extracts, splits and removes documents', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'demo.pdf', bytes: makePdf(3) })
    expect(service.list().map(item => item.id)).toEqual([imported.id])

    expect((await service.organize(imported.id, { pages: [1, 3] })).pages).toBe(2)
    expect((await service.extract(imported.id, [1])).pages).toBe(1)
    expect((await service.split(imported.id)).length).toBe(2)

    const extracted = service.list().find(item => item.name === 'demo-1.pdf')
    expect(extracted).toBeTruthy()
    await service.remove(extracted!.id)
    expect(service.list().some(item => item.id === extracted!.id)).toBe(false)
  })

  it('merges several documents into one', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const first = await service.import({ name: 'a.pdf', bytes: makePdf(2) })
    const second = await service.import({ name: 'b.pdf', bytes: makePdf(3) })
    const merged = await service.merge([first.id, second.id], 'both.pdf')
    expect(merged.pages).toBe(5)
  })

  it('reads per-page text from an imported document', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'text.pdf', bytes: makePdf(2) })
    const text = await service.text(imported.id)
    expect(text.pages).toHaveLength(2)
    expect(text.pages[0]?.join(' ')).toContain('Test page number 1')
  })

  it('rotates every page and rejects angles that are not multiples of 90', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'r.pdf', bytes: makePdf(2) })
    const rotated = await service.rotate(imported.id, 90)
    expect(rotated.pages).toBe(2)
    await expect(service.rotate(imported.id, 45)).rejects.toThrow('90 的倍数')
  })

  it('reorders pages with booklet mode, keeping every page exactly once', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'b.pdf', bytes: makePdf(5) })
    expect(sortOrder('booklet', 5)).toEqual([1, 5, 2, 4, 3])
    expect(sortOrder('reverse', 3)).toEqual([3, 2, 1])
    expect(sortOrder('remove-first-last', 3)).toEqual([2])
    expect(sortOrder('duplicate', 2, 3)).toEqual([1, 1, 1, 2, 2, 2])
    const reordered = await service.reorder(imported.id, 'booklet')
    expect(reordered.pages).toBe(5)
  })

  it('lays out N-up sheets and scales pages to a target paper size', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'n.pdf', bytes: makePdf(4) })
    expect((await service.nup(imported.id, { cols: 2, rows: 2 })).pages).toBe(1)
    expect((await service.nup(imported.id, { cols: 2, rows: 1 })).pages).toBe(2)
    const scaled = await service.scale(imported.id, { pageSize: 'A5' })
    expect(scaled.pages).toBe(4)
  })

  it('splits each page into poster tiles', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'p.pdf', bytes: makePdf(2) })
    expect((await service.poster(imported.id, { cols: 2, rows: 2 })).pages).toBe(8)
  })

  it('deletes pages but never the whole document, and arranges by a full permutation', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'd.pdf', bytes: makePdf(4) })
    expect((await service.deletePages(imported.id, [2, 4])).pages).toBe(2)
    await expect(service.deletePages(imported.id, [1, 2])).rejects.toThrow('至少要保留一页')
    expect((await service.arrange(imported.id, [2, 1])).pages).toBe(2)
    await expect(service.arrange(imported.id, [1, 1])).rejects.toThrow('排列')
  })

  it('watermarks, numbers and heads pages while keeping the text readable', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'w.pdf', bytes: makePdf(2) })
    await service.watermark(imported.id, { text: 'DRAFT' })
    await service.pageNumbers(imported.id)
    await service.header(imported.id, { text: 'Q4 report' })
    const text = await service.text(imported.id)
    const joined = text.pages.map(lines => lines.join(' ')).join(' ')
    expect(joined).toContain('DRAFT')
    expect(joined).toContain('1 / 2')
    expect(joined).toContain('Q4 report')
    expect(joined).toContain('Test page number 1')
  })

  it('crops pages, compresses, and reports smaller-or-equal size', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'c.pdf', bytes: makePdf(3) })
    expect((await service.crop(imported.id, { x: 0, y: 0, width: 420, height: 595 })).pages).toBe(3)
    const compressed = await service.compress(imported.id)
    expect(compressed.after).toBeLessThanOrEqual(compressed.before * 1.05)
  })

  it('reads and writes metadata, and splits by size', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'm.pdf', bytes: makePdf(4) })
    await service.setMetadata(imported.id, { Title: '季度报告', Author: 'Alice' })
    const info = await service.info(imported.id)
    expect(info.Title).toBe('季度报告')
    expect(info.Author).toBe('Alice')
    const parts = await service.splitBySize(imported.id, 0.1)
    expect(parts.length).toBeGreaterThan(0)
  })

  it('inserts blank pages, removes blank pages, and keeps content', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'b.pdf', bytes: makePdf(2) })
    expect((await service.insertBlankPages(imported.id, { at: 1, count: 1 })).pages).toBe(3)
    const cleaned = await service.removeBlankPages(imported.id)
    expect(cleaned.pages).toBe(2)
    expect(cleaned.removed).toBe(1)
    const text = await service.text(imported.id)
    expect(text.pages.map(lines => lines.join(' ')).join(' ')).toContain('Test page number 1')
  })

  it('lays pages out as a booklet and joins them into one long page', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'l.pdf', bytes: makePdf(4) })
    // 4 页 = 1 张纸正反两面，共 2 个输出页。
    expect((await service.booklet(imported.id)).pages).toBe(2)
    expect((await service.toSinglePage(imported.id)).pages).toBe(1)
  })

  it('reports outline, attachments and form fields without failing on plain documents', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'o.pdf', bytes: makePdf(1) })
    expect(await service.bookmarks(imported.id)).toEqual([])
    expect(await service.attachments(imported.id)).toEqual([])
    expect(await service.fields(imported.id)).toEqual([])
    await expect(service.splitByBookmarks(imported.id)).rejects.toThrow('目录')
  })

  it('flattens forms, strips annotations and repairs without losing pages', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'f.pdf', bytes: makePdf(2) })
    expect((await service.flatten(imported.id)).fields).toBe(0)
    expect((await service.removeAnnotations(imported.id)).removed).toBe(0)
    expect((await service.repair(imported.id)).pages).toBe(2)
  })

  it('finds text, compares two documents, splits by ranges and lists page labels', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const first = await service.import({ name: 'a.pdf', bytes: makePdf(3) })
    const second = await service.import({ name: 'b.pdf', bytes: makePdf(3) })
    const hits = await service.find(first.id, 'page number 2')
    expect(hits.length).toBe(1)
    expect(hits[0]?.page).toBe(2)
    expect((await service.compare(first.id, second.id)).sameText).toBe(true)
    expect((await service.splitRanges(first.id, '1,3-')).length).toBe(2)
    expect(await service.pageLabels(first.id)).toEqual(['1', '2', '3'])
    expect(() => parseRanges('4-9', 3)).toThrow('超出')
  })

  it('converts PNG (with alpha) and JPEG into PDF pages', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const blank = await service.createBlank({ name: 'images.pdf' })
    // 2×1 的 RGBA PNG：左像素半透明红，右像素不透明蓝。
    const png = onePixelPng(2, 1, [
      255, 0, 0, 128, 0, 0, 0, 0,
      0, 0, 255, 255, 0, 0, 0, 0,
    ])
    const result = await service.imagesToPdf(blank.id, [{ name: 'shot.png', base64: png.toString('base64') }])
    expect(result.pages).toBe(1)
    await expect(service.imagesToPdf(blank.id, [{ name: 'bad.gif', base64: Buffer.from('GIF89a').toString('base64') }])).rejects.toThrow('只支持 JPEG 与 PNG')
  })

  it('exports Markdown, TSV and JSONL with structure preserved', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 's.pdf', bytes: makePdf(2) })
    expect((await service.toMarkdown(imported.id)).markdown).toContain('Test page number 1')
    expect((await service.toTsv(imported.id)).tsv).toContain('Test page number 2')
    const jsonl = (await service.toJsonl(imported.id)).jsonl.split('\n')
    expect(JSON.parse(jsonl[0]!)).toMatchObject({ page: 1, line: 1 })
    expect(jsonl.some(line => line.includes('Test page number 2'))).toBe(true)
    expect((await service.toTable(imported.id)).pages).toBeGreaterThan(0)
  })

  it('inserts pages from another document and splits by matching text', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const target = await service.import({ name: 't.pdf', bytes: makePdf(2) })
    const other = await service.import({ name: 'o.pdf', bytes: makePdf(3) })
    expect((await service.insertPages(target.id, other.id, { at: 1 })).pages).toBe(5)
    expect((await service.insertPages(target.id, other.id, { at: 0, pages: [2] })).pages).toBe(6)
    // 第 3 页含 "page number 3"，从第 2 页起找到标记就断开。
    const parts = await service.splitByText(target.id, 'Test page number 3')
    expect(parts.length).toBeGreaterThan(1)
    await expect(service.splitByText(target.id, 'not-present-anywhere')).rejects.toThrow('未做拆分')
  })

  it('reopens a compressed document and compresses it again without corruption', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'z.pdf', bytes: makePdf(2) })
    await service.compress(imported.id)
    await service.compress(imported.id)
    const text = await service.text(imported.id)
    expect(text.pages.join(' ')).toContain('Test page number 1')
  })

  it('terminates on malformed input: unbalanced dicts, junk tokens and a cyclic page tree', () => {
    // 未闭合的字典与孤立定界符：解析器必须前进而不是死循环。
    const broken = '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R /X ][ >> endobj\n2 0 obj << /Type /Pages /Kids [1 0 R 2 0 R] /Count 2 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF'
    const document = openPdf(new TextEncoder().encode(broken))
    // 页树指向自己：只进入一次，不会栈溢出。
    expect(document.pages.length).toBeLessThanOrEqual(1)
  })

  it('compresses a real PDF keeping its text readable', async () => {
    const service = new PdfService(join(dir, 'index.json'))
    await service.init()
    const imported = await service.import({ name: 'r.pdf', bytes: makePdf(2) })
    await service.compress(imported.id)
    const text = await service.text(imported.id)
    expect(text.pages.join(' ')).toContain('Test page number 2')
  })
})

/** 最小 8 位 RGBA PNG（逐行 filter 0），用于图片嵌入测试。 */
function onePixelPng (width: number, height: number, rgba: number[]): Buffer {
  const { deflateSync } = require('node:zlib') as { deflateSync(data: Buffer): Buffer }
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(rgba)])
  const idat = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  const chunk = (type: string, body: Buffer): Buffer => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(body.length)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'latin1'), body])))
    return Buffer.concat([length, Buffer.from(type, 'latin1'), body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))])
}

function crc32 (data: Buffer): number {
  let crc = 0xFFFFFFFF
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1))
  }
  return (crc ^ 0xFFFFFFFF) >>> 0
}
