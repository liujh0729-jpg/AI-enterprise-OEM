import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { WordService, type WordParagraphBlock, type WordTocBlock } from '../../src/daily/word-service.ts'
import { PptService } from '../../src/daily/ppt-service.ts'
import { ExcelService } from '../../src/daily/excel-service.ts'
import { buildXlsx, extractEntry, readCentralDirectory, readXlsx } from '../../src/daily/xlsx-codec.ts'
import { buildRichDocx } from '../../src/daily/docx.ts'
import { patchZip } from '../../src/daily/office/zip-patch.ts'
import { parseMergeSource } from '../../src/daily/office/merge-source.ts'

let dir = ''
let reply = ''

function makeLlm(): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: vi.fn(async () => reply),
    json: vi.fn(async () => ({})),
  }
}

function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const parts = new Map<string, Uint8Array>()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (const entry of readCentralDirectory(bytes)) parts.set(entry.name, extractEntry(bytes, view, entry))
  return parts
}

const decoder = new TextDecoder()

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'office-deep-'))
  reply = ''
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('Excel deep features', () => {
  it('enforces validation, filters rows, stores comments, charts and pivots, and round-trips XLSX', async () => {
    const service = new ExcelService({ llm: makeLlm() }, join(dir, 'excel.json'))
    await service.init()
    const book = await service.create({ title: '深度表格' })
    await service.setCell(book.id, { cell: 'A1', value: '类别' })
    await service.setCell(book.id, { cell: 'B1', value: '金额' })
    await service.setCell(book.id, { cell: 'A2', value: 'A' })
    await service.setCell(book.id, { cell: 'B2', value: 10 })
    await service.setCell(book.id, { cell: 'A3', value: 'B' })
    await service.setCell(book.id, { cell: 'B3', value: 20 })
    await service.setCell(book.id, { cell: 'A4', value: 'A' })
    await service.setCell(book.id, { cell: 'B4', value: 30 })
    await service.setDataValidation(book.id, { range: 'A2:A4', validationType: 'list', values: ['A', 'B'] })
    await expect(Promise.resolve().then(() => service.setCell(book.id, { cell: 'A2', value: 'C' }))).rejects.toThrow(/数据验证/)
    await service.setCell(book.id, { cell: 'A2', value: 'A' })
    const filtered = await service.setFilter(book.id, { range: 'A1:B4', rules: [{ column: 'A', operator: 'equals', value: 'A' }] })
    expect(filtered.sheets[0]?.hiddenRows).toEqual([3])
    await service.setComment(book.id, { cell: 'B2', text: '需要复核', author: '审阅人' })
    await service.addChart(book.id, { chartType: 'column', title: '金额趋势', categoryRange: 'A2:A4', series: [{ name: '金额', range: 'B2:B4' }], x: 10, y: 10, w: 300, h: 200 })
    const pivot = await service.addPivotTable(book.id, {
      name: '类别汇总', sourceRange: 'A1:B4', rows: ['类别'], values: [{ column: '金额', aggregate: 'sum' }], targetCell: 'D1',
    })
    const sheet = pivot.sheets[0]
    expect(sheet?.charts?.[0]).toMatchObject({ title: '金额趋势', type: 'column' })
    expect(sheet?.pivotTables?.[0]).toMatchObject({ name: '类别汇总' })
    expect(sheet?.rows[0]?.[3]?.value).toBe('类别')
    expect(sheet?.rows[1]?.[4]?.value).toBe(40)
    const exported = service.exportXlsx(book.id).body as Uint8Array
    const parsed = readXlsx(exported)
    expect(parsed.sheets[0]?.validations?.[0]).toMatchObject({ range: 'A2:A4', type: 'list' })
    expect(parsed.sheets[0]?.filter?.range).toBe('A1:B4')
    expect(parsed.sheets[0]?.hiddenRows).toEqual([3])
    expect(parsed.sheets[0]?.rows[1]?.[1]?.comment?.text).toBe('需要复核')
    expect(parsed.sheets[0]?.charts?.[0]).toMatchObject({ title: '金额趋势', type: 'column' })
  })

  it('patch-saves imported XLSX while preserving unknown package parts', async () => {
    const base = buildXlsx([{ id: 's1', name: 'Sheet1', rows: [[{ value: '旧值' }]], merges: [] }])
    const original = patchZip(base, { updates: { 'custom/keep.xml': new TextEncoder().encode('<keep>原样保留</keep>') } })
    const service = new ExcelService({ llm: makeLlm() }, join(dir, 'patched.json'))
    await service.init()
    const imported = await service.importXlsx({ bytes: original, title: '补丁表', filename: 'source.xlsx' })
    await service.setCell(imported.id, { cell: 'A1', value: '新值' })
    const patched = await service.exportPatched(imported.id)
    const parts = unzip(patched.body as Uint8Array)
    expect(decoder.decode(parts.get('custom/keep.xml'))).toContain('原样保留')
    expect(readXlsx(patched.body as Uint8Array).sheets[0]?.rows[0]?.[0]?.value).toBe('新值')
  })
})

describe('Word deep features', () => {
  it('handles TOC, comments, tracked revisions, properties, mail merge and DOCX export', async () => {
    const service = new WordService({ llm: makeLlm(), knowledge: () => '', skill: async () => '' }, join(dir, 'word.json'))
    await service.init()
    const created = await service.create({ title: '模板文档' })
    await service.replaceBlocks(created.id, {
      blocks: [
        { id: 'p1', type: 'paragraph', style: 'normal', runs: [{ text: '你好 {{name}}，来自 {{company}}。' }] },
        { id: 'h1', type: 'paragraph', style: 'h1', runs: [{ text: '第一章' }] },
        { id: 'h2', type: 'paragraph', style: 'h2', runs: [{ text: '第一节' }] },
      ],
    })
    const withToc = await service.insertToc(created.id, { title: '目录' })
    expect(withToc.blocks[0]).toMatchObject({ type: 'toc', title: '目录' })
    expect((withToc.blocks[0] as WordTocBlock).entries.map(item => item.text)).toEqual(['第一章', '第一节'])
    const updatedToc = await service.updateToc(created.id)
    expect((updatedToc.blocks[0] as WordTocBlock).type).toBe('toc')

    await service.addComment(created.id, { blockId: 'h1', text: '标题需要再确认', author: '编辑' })
    const withComment = service.get(created.id)
    expect(withComment.comments?.[0]?.text).toBe('标题需要再确认')
    await service.updateComment(created.id, withComment.comments![0]!.id, { resolved: true })
    expect(service.get(created.id).comments?.[0]?.resolved).toBe(true)

    await service.setTrackChanges(created.id, true)
    reply = JSON.stringify({ operations: [{ op: 'setRuns', blockId: 'h1', runs: [{ text: '第一章（修订）' }] }] })
    const applied = await service.applyInstruction(created.id, { instruction: '改写标题' })
    expect(applied.doc.revisions?.some(item => item.status === 'pending' && item.blockId === 'h1')).toBe(true)
    const revisionId = applied.doc.revisions!.find(item => item.blockId === 'h1')!.id
    const rejected = await service.rejectRevision(created.id, revisionId)
    expect((rejected.blocks.find(block => block.id === 'h1') as WordParagraphBlock).runs[0]?.text).toBe('第一章')
    expect(rejected.revisions?.find(item => item.id === revisionId)?.status).toBe('rejected')

    const props = await service.updateProperties(created.id, { author: '测试作者', subject: '主题', company: '示例公司' })
    expect(props.properties).toMatchObject({ author: '测试作者', subject: '主题', company: '示例公司' })

    const merged = await service.mailMerge(created.id, { rows: [{ name: '张三', company: '甲公司' }, { name: '李四', company: '乙公司' }], commit: true })
    expect(merged.fields.sort()).toEqual(['company', 'name'])
    expect(merged.documents.map(item => item.title)).toContain('模板文档')
    const mergedDoc = service.get(merged.documents[0]!.docId!)
    expect(JSON.stringify(mergedDoc.blocks)).toContain('张三')
    expect(JSON.stringify(mergedDoc.blocks)).not.toContain('{{name}}')

    const exported = service.export(created.id, 'docx').body as Uint8Array
    const parts = unzip(exported)
    expect(decoder.decode(parts.get('word/document.xml'))).toContain('TOC')
    expect(decoder.decode(parts.get('word/comments.xml'))).toContain('标题需要再确认')
    expect(decoder.decode(parts.get('docProps/core.xml'))).toContain('测试作者')
  })

  it('patch-saves imported DOCX while preserving unknown package parts', async () => {
    const base = buildRichDocx([{ kind: 'paragraph', style: 'normal', runs: [{ text: '旧正文' }] }])
    const original = patchZip(base, { updates: { 'custom/chart.xml': new TextEncoder().encode('<chart>保留</chart>') } })
    const service = new WordService({ llm: makeLlm(), knowledge: () => '', skill: async () => '' }, join(dir, 'word-patch.json'))
    await service.init()
    const created = await service.create({ title: '补丁文档' })
    await service.importDocx(created.id, { bytes: original })
    await service.replaceBlocks(created.id, { blocks: [{ id: 'p1', type: 'paragraph', style: 'normal', runs: [{ text: '新正文' }] }] })
    const patched = await service.exportPatched(created.id)
    const parts = unzip(patched.body as Uint8Array)
    expect(decoder.decode(parts.get('custom/chart.xml'))).toContain('保留')
    expect(decoder.decode(parts.get('word/document.xml'))).toContain('新正文')
  })
})

describe('PPT deep features', () => {
  it('supports master settings, extra shapes, native charts, animation timelines and patched save', async () => {
    const service = new PptService({ llm: makeLlm(), knowledge: () => '', skill: async () => '' }, join(dir, 'ppt.json'))
    await service.init()
    const deck = await service.create({ title: '深度演示' })
    const slideId = deck.slides[0]!.id
    await service.updateMaster(deck.id, { background: '#f0f4ff', accentColor: '#ff5500', footer: '示例页脚', showFooter: true, logoText: 'LOGO', headingFont: 'Georgia' })
    const updated = await service.updateSlide(deck.id, slideId, {
      addElements: [
        { type: 'shape', shape: 'triangle', x: 40, y: 40, w: 120, h: 100, fill: '#123456' },
        { type: 'shape', shape: 'star', x: 200, y: 40, w: 80, h: 80, fill: '#abcdef' },
      ],
    })
    const shapeEl = updated.slides[0]!.elements.find(element => element.type === 'shape')
    expect(shapeEl?.type).toBe('shape')
    const withChart = await service.addChart(deck.id, slideId, {
      chartType: 'column', title: '季度营收', categories: ['Q1', 'Q2'], series: [{ name: '营收', values: [10, 20] }], x: 120, y: 200, w: 400, h: 220,
    })
    const chartEl = withChart.slides[0]!.elements.find(element => element.type === 'chart')
    expect(chartEl).toMatchObject({ chartType: 'column', title: '季度营收' })
    const animated = await service.setAnimations(deck.id, slideId, [
      { elementId: chartEl!.id, effect: 'fade', trigger: 'click', duration: 600, delay: 100 },
      { elementId: shapeEl!.id, effect: 'zoom', trigger: 'afterPrevious', duration: 400, delay: 0 },
    ])
    expect(animated.slides[0]?.animations).toHaveLength(2)
    const chartAnimation = animated.slides[0]!.animations!.find(item => item.elementId === chartEl!.id)!
    const reordered = await service.reorderAnimations(deck.id, slideId, chartAnimation.id, 'down')
    expect(reordered.slides[0]?.animations?.[1]?.elementId).toBe(chartEl!.id)
    const exported = service.export(deck.id, 'pptx').body as Uint8Array
    const parts = unzip(exported)
    const slideXml = decoder.decode(parts.get('ppt/slides/slide1.xml'))
    expect(slideXml).toContain('triangle')
    expect(slideXml).toContain('<p:timing>')
    expect(slideXml).toContain('示例页脚')
    expect([...parts.keys()].some(name => /^ppt\/charts\/chart\d+\.xml$/.test(name))).toBe(true)
    expect(decoder.decode(parts.get('ppt/theme/theme1.xml'))).toContain('F0F4FF')

    const original = patchZip(exported, { updates: { 'custom/smartart.bin': new Uint8Array([1, 2, 3, 4]) } })
    const patchedService = new PptService({ llm: makeLlm(), knowledge: () => '', skill: async () => '' }, join(dir, 'ppt-patch.json'))
    await patchedService.init()
    const imported = await patchedService.importPptx({ bytes: original, title: '补丁演示' })
    await patchedService.updateMaster(imported.id, { logoText: '新LOGO' })
    const patched = await patchedService.exportPatched(imported.id)
    const patchedParts = unzip(patched.body as Uint8Array)
    expect(Array.from(patchedParts.get('custom/smartart.bin') ?? [])).toEqual([1, 2, 3, 4])
    expect(decoder.decode(patchedParts.get('ppt/slides/slide1.xml'))).toContain('新LOGO')
  })
})

describe('zip patcher', () => {
  it('replaces only requested entries and preserves untouched raw entries', () => {
    const original = patchZip(buildXlsx([{ id: 's', name: 'Sheet1', rows: [[{ value: 'a' }]], merges: [] }]), {
      updates: { 'extra/same.txt': new TextEncoder().encode('unchanged-bytes') },
    })
    const patched = patchZip(original, { updates: { 'extra/new.txt': new TextEncoder().encode('added') } })
    const parts = unzip(patched)
    expect(decoder.decode(parts.get('extra/same.txt'))).toBe('unchanged-bytes')
    expect(decoder.decode(parts.get('extra/new.txt'))).toBe('added')
  })
})

describe('cross-format fusion', () => {
  it('converts rows into workbooks and text pages into slides', async () => {
    const excel = new ExcelService({ llm: makeLlm() }, join(dir, 'rows.json'))
    await excel.init()
    const book = await excel.importRows({
      title: 'PDF 表格', sheetName: 'PDF',
      rows: [['项目', '金额'], ['A 类', '120'], ['B 类', '80']],
    })
    expect(book.sheets[0]?.name).toBe('PDF')
    expect(book.sheets[0]?.rows[1]?.[0]?.value).toBe('A 类')
    expect(book.sheets[0]?.rows[1]?.[1]?.value).toBe(120)

    const ppt = new PptService({ llm: makeLlm(), knowledge: () => '', skill: async () => '' }, join(dir, 'pages.json'))
    await ppt.init()
    const deck = await ppt.importTextPages({ title: 'PDF 演示', pages: [['第一页标题', '第一页正文'], ['第二页标题', '第二页正文']] })
    expect(deck.slides).toHaveLength(2)
    expect(deck.slides[0]?.elements.some(element => element.type === 'text' && element.text === '第一页标题')).toBe(true)
    expect(deck.slides[1]?.elements.some(element => element.type === 'text' && element.text === '第二页正文')).toBe(true)
  })

  it('opens legacy .doc and .ppt through the host Office adapter', async () => {
    const docxBytes = buildRichDocx([{ kind: 'paragraph', style: 'normal', runs: [{ text: '旧版 Doc 内容' }] }])
    const deckService = new PptService({ llm: makeLlm(), knowledge: () => '', skill: async () => '' }, join(dir, 'legacy-source-ppt.json'))
    await deckService.init()
    const baseDeck = await deckService.create({ title: '旧版来源' })
    const pptxBytes = deckService.export(baseDeck.id, 'pptx').body as Uint8Array
    const office = {
      convertToXlsx: async () => new Uint8Array(),
      recalculateXlsx: async () => new Uint8Array(),
      convertOffice: async (_bytes: Uint8Array, _filename: string, format: string) => {
        if (format === 'docx') return docxBytes
        if (format === 'pptx') return pptxBytes
        throw new Error(`unexpected target ${format}`)
      },
    }
    const word = new WordService({ llm: makeLlm(), knowledge: () => '', skill: async () => '', office }, join(dir, 'legacy-word.json'))
    await word.init()
    const created = await word.create({ title: '旧版文档' })
    const imported = await word.importDocx(created.id, { bytes: new TextEncoder().encode('legacy-binary'), filename: 'legacy.doc' })
    expect(JSON.stringify(imported.blocks)).toContain('旧版 Doc 内容')

    const ppt = new PptService({ llm: makeLlm(), knowledge: () => '', skill: async () => '', office }, join(dir, 'legacy-ppt.json'))
    await ppt.init()
    const importedDeck = await ppt.importPptx({ bytes: new TextEncoder().encode('legacy-binary'), filename: 'legacy.ppt', title: '旧版演示' })
    expect(importedDeck.slides.length).toBeGreaterThan(0)
  })

  it('parses XLSX and CSV mail-merge sources', () => {
    const xlsx = buildXlsx([{
      id: 's', name: 'Sheet1', merges: [],
      rows: [[{ value: '姓名' }, { value: '公司' }], [{ value: '张三' }, { value: '甲公司' }], [{ value: '李四' }, { value: '乙公司' }]],
    }])
    expect(parseMergeSource('contacts.xlsx', xlsx)).toEqual({
      fields: ['姓名', '公司'],
      rows: [{ 姓名: '张三', 公司: '甲公司' }, { 姓名: '李四', 公司: '乙公司' }],
    })
    const csv = new TextEncoder().encode('name,company\n"Alice, A.",Example Co\nBob,Beta')
    expect(parseMergeSource('contacts.csv', csv).rows[0]).toEqual({ name: 'Alice, A.', company: 'Example Co' })
  })
})
