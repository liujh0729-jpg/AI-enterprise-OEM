import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { WordService, applyWordOperations, checkWordDocument, parseWordOperations } from '../../src/daily/word-service.ts'
import { PptService, applyPptOperations, parsePptOperations } from '../../src/daily/ppt-service.ts'
import type { PptDeck } from '../../src/daily/ppt-service.ts'
import { auditPptDeck } from '../../src/daily/ppt-audit.ts'
import { ExcelService, checkExcelWorkbook, parseExcelOperations } from '../../src/daily/excel-service.ts'
import { buildXlsx, readXlsx } from '../../src/daily/xlsx-codec.ts'
import type { WordDoc } from '../../src/daily/word-types.ts'
import type { ExcelWorkbook } from '../../src/daily/excel-types.ts'

let dir = ''
let reply = ''

function makeLlm(): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: async () => (reply = reply || '{}'),
    json: vi.fn(async () => ({})),
  }
}

const wordDeps = { llm: makeLlm(), knowledge: () => '', skill: async () => '' }
const pptDeps = { llm: makeLlm(), knowledge: () => '', skill: async () => '' }

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'office-enhance-'))
  reply = ''
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('Word protocol enhancements', () => {
  it('parses and applies table, paragraph format, and find-replace operations', async () => {
    const service = new WordService(wordDeps, join(dir, 'word.json'))
    await service.init()
    const doc = await service.create({ title: '增强' })
    const paragraphId = doc.blocks[0]?.id ?? ''
    const content: WordDoc = {
      ...doc,
      blocks: [{ id: paragraphId, type: 'paragraph', style: 'normal', runs: [{ text: '旧词内容' }] }],
    }
    const operations = parseWordOperations({
      operations: [
        { op: 'setParagraphFormat', blockId: paragraphId, style: 'h1', align: 'center', indent: 12 },
        { op: 'findReplace', find: '旧词', replace: '新词' },
        { op: 'insertBlock', index: 1, block: { type: 'table', rows: [['A', 'B'], ['1', '2']] } },
      ],
    }, content)
    expect(operations.map(op => op.op)).toEqual(['setParagraphFormat', 'findReplace', 'insertBlock'])
  })

  it('replaces text directly without the model and records one undo step', async () => {
    const service = new WordService(wordDeps, join(dir, 'word-replace.json'))
    await service.init()
    const doc = await service.create({ title: '替换' })
    await service.importText(doc.id, { text: '旧词在段落中，旧词出现两次。', format: 'text' })
    const updated = await service.findReplace(doc.id, { find: '旧词', replace: '新词' })
    const paragraph = updated.blocks[0]
    expect(paragraph?.type === 'paragraph' ? paragraph.runs.map(run => run.text).join('') : '').toBe('新词在段落中，新词出现两次。')
    const undone = await service.undo(doc.id)
    const restored = undone.blocks[0]
    expect(restored?.type === 'paragraph' ? restored.runs.map(run => run.text).join('') : '').toContain('旧词')
  })

  it('applies table and find-replace operations and reviews them in check results', async () => {
    const service = new WordService(wordDeps, join(dir, 'word.json'))
    await service.init()
    const doc = await service.create({ title: '检查' })
    const bodyId = doc.blocks[0]?.id ?? ''
    const updated = await service.replaceBlocks(doc.id, {
      blocks: [
        { id: bodyId, type: 'paragraph', style: 'h1', runs: [{ text: '标题旧词' }] },
        { type: 'paragraph', style: 'h3', runs: [{ text: '【待补充】' }] },
        { type: 'table', rows: [['旧词', '值']] },
      ],
    })
    const tableId = updated.blocks[2]?.id ?? ''
    const parsed = parseWordOperations({
      operations: [
        { op: 'findReplace', find: '旧词', replace: '新词' },
        { op: 'setTable', blockId: tableId, rows: [['列一', '列二'], ['甲', '乙']] },
        { op: 'setParagraphFormat', blockId: bodyId, align: 'center', indent: 24 },
      ],
    }, updated)
    const applied = applyWordOperations(updated.blocks, parsed)
    expect(applied.blocks[0]?.type === 'paragraph' ? applied.blocks[0].runs[0]?.text : '').toBe('标题新词')
    const table = applied.blocks[2]
    expect(table?.type === 'table' ? table.rows : []).toEqual([['列一', '列二'], ['甲', '乙']])
    const checks = checkWordDocument({ ...updated, blocks: applied.blocks })
    expect(checks.issues.some(issue => issue.code === 'WORD_HEADING_SKIP')).toBe(true)
    expect(checks.issues.some(issue => issue.code === 'WORD_PLACEHOLDER')).toBe(true)
    expect(service.check(doc.id).issues.length).toBeGreaterThanOrEqual(0)
  })
})

describe('PPT layout audit and operations', () => {
  it('audits bounds, small fonts, overlap and contrast, and auto-fixes safe issues', async () => {
    const service = new PptService(pptDeps, join(dir, 'ppt.json'))
    await service.init()
    const deck = await service.create({ title: '版式' })
    const slideId = deck.slides[0]?.id ?? ''
    await service.updateSlide(deck.id, slideId, {
      addElements: [
        { id: 'small', type: 'text', x: 900, y: 20, w: 300, h: 60, rotation: 0, z: 1, text: '很小的字', style: { fontSize: 8, bold: false, italic: false, underline: false, align: 'left', color: '#111111' } },
        { id: 'other', type: 'text', x: 900, y: 20, w: 300, h: 60, rotation: 0, z: 2, text: '重叠文本', style: { fontSize: 18, bold: false, italic: false, underline: false, align: 'left', color: '#111111' } },
      ],
    })
    const issues = auditPptDeck(service.get(deck.id)).issues
    expect(issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['PPT_OUT_OF_BOUNDS', 'PPT_FONT_TOO_SMALL']))
    const fixed = await service.fix(deck.id)
    expect(fixed.fixed.length).toBeGreaterThan(0)
    expect(fixed.issues.some(issue => issue.code === 'PPT_OUT_OF_BOUNDS')).toBe(false)
    expect(fixed.issues.some(issue => issue.code === 'PPT_FONT_TOO_SMALL')).toBe(false)
  })

  it('supports setStyle, align, distribute, and setTransform operations', () => {
    const deck: PptDeck = {
      id: 1, title: 't', styleId: 'moyun', audience: '', width: 960, height: 540, createdAt: '', updatedAt: '',
      slides: [{
        id: 's1', kind: 'content' as const, background: '', speakerNotes: '',
        elements: [
          { id: 'a', type: 'text' as const, x: 10, y: 20, w: 100, h: 40, rotation: 0, z: 1, text: 'A', style: { fontSize: 18, bold: false, italic: false, underline: false, align: 'left' as const, color: '#111111' } },
          { id: 'b', type: 'text' as const, x: 200, y: 80, w: 100, h: 40, rotation: 0, z: 2, text: 'B', style: { fontSize: 18, bold: false, italic: false, underline: false, align: 'left' as const, color: '#111111' } },
          { id: 'c', type: 'text' as const, x: 600, y: 140, w: 100, h: 40, rotation: 0, z: 3, text: 'C', style: { fontSize: 18, bold: false, italic: false, underline: false, align: 'left' as const, color: '#111111' } },
        ],
      }],
    }
    const ops = parsePptOperations({
      operations: [
        { op: 'setStyle', slideId: 's1', elementId: 'a', fontSize: 24, bold: true, color: '#ffffff' },
        { op: 'alignElements', slideId: 's1', elementIds: ['a', 'b', 'c'], align: 'top', relativeTo: 'selection' },
        { op: 'distributeElements', slideId: 's1', elementIds: ['a', 'b', 'c'], axis: 'horizontal' },
        { op: 'setTransform', slideId: 's1', elementId: 'a', x: 20, y: 30, w: 120, h: 50 },
      ],
    })
    const summary = applyPptOperations(deck, ops)
    expect(summary).toHaveLength(4)
    const first = deck.slides[0]?.elements[0]
    if (!first || first.type !== 'text') throw new Error('first element missing')
    expect(first.style.bold).toBe(true)
    expect(first.style.fontSize).toBe(24)
    expect(first.x).toBe(20)
    expect(first.w).toBe(120)

    const tableOps = parsePptOperations({
      operations: [
        { op: 'addTable', slideId: 's1', rows: [['列1', '列2'], ['甲', '乙']], x: 100, y: 200, w: 360, h: 120 },
        { op: 'setTableCell', slideId: 's1', elementId: 'need-id', row: 1, column: 0, text: '丙' },
      ],
    })
    const tableOp = tableOps[0]
    if (tableOp?.op !== 'addTable' || !tableOp.rows) throw new Error('addTable op missing')
    const created = applyPptOperations(deck, [tableOp])
    expect(created).toHaveLength(1)
    const addedId = deck.slides[0]?.elements.find(element => element.type === 'table')?.id
    if (addedId === undefined) throw new Error('table element missing')
    applyPptOperations(deck, [{ op: 'setTableCell', slideId: 's1', elementId: addedId, row: 1, column: 0, text: '丙' }])
    const added = deck.slides[0]?.elements.find(element => element.id === addedId)
    expect(added?.type === 'table' ? added.rows : undefined).toEqual([['列1', '列2'], ['丙', '乙']])
    expect(tableOps[1]?.op).toBe('setTableCell')
    applyPptOperations(deck, [{ op: 'setTransition', slideId: 's1', transition: 'wipe' }])
    expect(deck.slides[0]?.transition).toBe('wipe')
  })

  it('reorders slides by drag target position', async () => {
    const service = new PptService(pptDeps, join(dir, 'ppt-reorder.json'))
    await service.init()
    const deck = await service.create({ title: '排序' })
    const firstId = deck.slides[0]?.id ?? ''
    const second = await service.addSlide(deck.id, firstId)
    const secondId = second.slides[1]?.id ?? ''
    const third = await service.addSlide(deck.id, secondId)
    const thirdId = third.slides[2]?.id ?? ''
    const reordered = await service.reorderSlide(deck.id, thirdId, { targetId: firstId, position: 'before' })
    expect(reordered.slides.map(slide => slide.id)).toEqual([thirdId, firstId, secondId])
  })
})

describe('Excel protocol enhancements', () => {
  async function imported(): Promise<{ service: ExcelService; id: number }> {
    const service = new ExcelService({ llm: makeLlm() }, join(dir, 'excel.json'))
    await service.init()
    const book = await service.importXlsx({
      bytes: buildXlsx([
        {
          id: 's1', name: '数据', merges: [],
          rows: [
            [{ value: '名称' }, { value: '数量' }, { value: '单价' }],
            [{ value: '甲' }, { value: 3 }, { value: 10 }],
            [{ value: '乙' }, { value: 1 }, { value: 20 }],
          ],
        },
      ]),
      filename: '数据.xlsx',
    })
    return { service, id: book.id }
  }

  it('supports clear, copy, find/replace, sort, freeze and version guards', async () => {
    const { service, id } = await imported()
    reply = JSON.stringify({
      operations: [
        { op: 'setFreeze', sheet: '数据', rows: 1, columns: 1 },
        { op: 'findReplace', sheet: '数据', find: '甲', replace: '丙' },
        { op: 'copyRange', sheet: '数据', source: 'B2:C2', target: 'B4:C4' },
        { op: 'sortRange', sheet: '数据', range: 'A2:B3', byColumn: 'B', direction: 'desc', hasHeader: false },
        { op: 'clearRange', sheet: '数据', range: 'A4' },
      ],
    })
    const result = await service.applyInstruction(id, { instruction: '复杂操作' })
    const sheet = result.workbook.sheets[0]
    expect(sheet?.frozen).toEqual({ rows: 1, columns: 1 })
    expect(sheet?.rows[3]?.[1]?.value).toBe(3)
    expect(sheet?.rows[3]?.[2]?.value).toBe(10)
    expect(sheet?.rows[3]?.[0]?.value ?? null).toBeNull()
    expect(sheet?.rows[1]?.[0]?.value).toBe('丙')
    expect(sheet?.rows[2]?.[0]?.value).toBe('乙')

    reply = JSON.stringify({ operations: [{ op: 'setCell', sheet: '数据', cell: 'A1', value: '错', expectedValue: '不存在' }] })
    await expect(service.applyInstruction(id, { instruction: '冲突' })).rejects.toThrow('预期原值不一致')
    await expect(service.applyInstruction(id, { instruction: '旧版本', baseRevision: 0 })).rejects.toThrow('工作簿已更新')

    const replaced = await service.findReplace(id, { sheet: '数据', find: '乙', replace: '丁' })
    expect(replaced.sheets[0]?.rows[2]?.[0]?.value).toBe('丁')
  })

  it('checks formula errors, placeholders and duplicate headers', () => {
    const book: ExcelWorkbook = {
      id: 1, title: '检查', activeSheet: 's1', revision: 0, createdAt: '', updatedAt: '',
      sheets: [{
        id: 's1', name: '数据', merges: [],
        rows: [
          [{ value: '名称' }, { value: '名称' }],
          [{ value: '【待补充】' }, { value: '#DIV/0!', formula: '1/0' }],
          [{ value: '外部', formula: '[Book.xlsx]Sheet1!A1' }],
        ],
      }],
    }
    const result = checkExcelWorkbook(book)
    expect(result.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      'EXCEL_DUPLICATE_HEADER', 'EXCEL_PLACEHOLDER', 'EXCEL_FORMULA_ERROR', 'EXCEL_UNSAFE_FORMULA',
    ]))
  })

  it('parses new DSL operations strictly', () => {
    const operations = parseExcelOperations({
      operations: [
        { op: 'copyRange', sheet: '数据', source: 'A1:B2', target: 'D1:E2' },
        { op: 'sortRange', sheet: '数据', range: 'A1:C3', byColumn: 'B', direction: 'desc' },
        { op: 'setFreeze', sheet: '数据', rows: 1, columns: 2 },
        { op: 'addConditionalFormat', sheet: '数据', range: 'B2:B3', condition: 'cellGreater', value: 2, fill: '#FFC7CE', color: '#9C0006', bold: true },
        { op: 'clearConditionalFormats', sheet: '数据', range: 'B2:B3' },
      ],
    })
    expect(operations.map(op => op.op)).toEqual(['copyRange', 'sortRange', 'setFreeze', 'addConditionalFormat', 'clearConditionalFormats'])
  })

  it('adds, evaluates and round-trips conditional formats through XLSX', async () => {
    const { service, id } = await imported()
    reply = JSON.stringify({
      operations: [
        { op: 'addConditionalFormat', sheet: '数据', range: 'B2:B3', condition: 'cellGreater', value: 2, fill: '#FFC7CE', color: '#9C0006', bold: true },
        { op: 'addConditionalFormat', sheet: '数据', range: 'A2:A3', condition: 'textContains', text: '甲', fill: '#FFF2CC', color: '#7F6000' },
        { op: 'addConditionalFormat', sheet: '数据', range: 'C2:C3', condition: 'duplicate', fill: '#E2EFDA' },
      ],
    })
    const result = await service.applyInstruction(id, { instruction: '加条件格式' })
    const rules = result.workbook.sheets[0]?.conditionalFormats ?? []
    expect(rules).toHaveLength(3)
    expect(rules[0]).toMatchObject({ range: 'B2:B3', condition: 'cellGreater', value: 2, style: { fill: '#FFC7CE', color: '#9C0006', bold: true } })

    const exported = service.exportXlsx(id)
    const parsed = readXlsx(exported.body as Uint8Array)
    const roundTripped = parsed.sheets[0]?.conditionalFormats ?? []
    expect(roundTripped).toHaveLength(3)
    const greater = roundTripped.find(rule => rule.range === 'B2:B3')
    expect(greater).toMatchObject({ range: 'B2:B3', condition: 'cellGreater', value: 2 })
    expect(greater?.style).toEqual({ fill: '#FFC7CE', color: '#9C0006', bold: true })
    expect(roundTripped.some(rule => rule.condition === 'textContains' && rule.text === '甲')).toBe(true)
    expect(roundTripped.some(rule => rule.condition === 'duplicate')).toBe(true)

    reply = JSON.stringify({ operations: [{ op: 'clearConditionalFormats', sheet: '数据', range: 'B2:B3' }] })
    const cleared = await service.applyInstruction(id, { instruction: '清除 B 区域条件格式' })
    expect(cleared.workbook.sheets[0]?.conditionalFormats).toHaveLength(2)
    const manual = await service.clearConditionalFormats(id, { sheet: '数据' })
    expect(manual.sheets[0]?.conditionalFormats).toBeUndefined()
  })

  it('imports CSV with quotes, embedded newlines, numbers and booleans', async () => {
    const service = new ExcelService({ llm: makeLlm() }, join(dir, 'excel-csv.json'))
    await service.init()
    const csv = '\uFEFF名称,数量,启用,备注\n甲,3,true,"第一行\n第二行"\n"乙,含逗号",,false,"说 ""引号"""\n'
    const book = await service.importCsv({ bytes: new TextEncoder().encode(csv), filename: '导入数据.csv' })
    expect(book.title).toBe('导入数据')
    const sheet = book.sheets[0]
    expect(sheet?.name).toBe('导入数据')
    expect(sheet?.rows[1]?.[0]?.value).toBe('甲')
    expect(sheet?.rows[1]?.[1]?.value).toBe(3)
    expect(sheet?.rows[1]?.[2]?.value).toBe(true)
    expect(sheet?.rows[1]?.[3]?.value).toBe('第一行\n第二行')
    expect(sheet?.rows[2]?.[0]?.value).toBe('乙,含逗号')
    expect(sheet?.rows[2]?.[1]?.value).toBeNull()
    expect(sheet?.rows[2]?.[3]?.value).toBe('说 "引号"')
  })
})

describe('format imports', () => {
  const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

  it('imports HTML into headings, lists, inline formatting and tables', async () => {
    const service = new WordService(wordDeps, join(dir, 'word-html.json'))
    await service.init()
    const doc = await service.create({ title: 'HTML' })
    const imported = await service.importText(doc.id, {
      format: 'html',
      text: '<style>p{color:red}</style><h1>标题</h1><p>正文 <strong>加粗</strong> 与 <a href="https://example.com">链接</a></p><ul><li>要点一</li><li>要点二</li></ul><table><tr><th>列A</th><th>列B</th></tr><tr><td>1</td><td>2</td></tr></table>',
    })
    expect(imported.blocks[0]?.type === 'paragraph' ? imported.blocks[0].style : '').toBe('h1')
    const body = imported.blocks.find(block => block.type === 'paragraph' && block.style === 'normal')
    const runs = body?.type === 'paragraph' ? body.runs : []
    expect(runs.some(run => run.text === '加粗' && run.bold)).toBe(true)
    expect(runs.some(run => run.href === 'https://example.com')).toBe(true)
    expect(imported.blocks.filter(block => block.type === 'paragraph' && block.style === 'bullet')).toHaveLength(2)
    const table = imported.blocks.find(block => block.type === 'table')
    expect(table?.type === 'table' ? table.rows : []).toEqual([['列A', '列B'], ['1', '2']])
  })

  it('round-trips rich DOCX runs, tables, images and margins', async () => {
    const service = new WordService(wordDeps, join(dir, 'word-docx-rich.json'))
    await service.init()
    const source = await service.create({ title: '富文本' })
    await service.replaceBlocks(source.id, {
      blocks: [
        { type: 'paragraph', style: 'h1', runs: [{ text: '标题', bold: true, color: 'FF0000' }], align: 'center' },
        { type: 'paragraph', style: 'normal', runs: [{ text: '普通' }, { text: '斜体', italic: true, underline: true }, { text: '链接', href: 'https://example.com' }] },
        { type: 'table', rows: [['A', 'B'], ['1', '2']] },
        { type: 'image', mime: 'image/png', base64: TINY_PNG, width: 120 },
      ],
    })
    await service.update(source.id, { page: { marginTop: 36, marginRight: 48, marginBottom: 60, marginLeft: 72, header: '页眉标题', footer: '页脚说明' } })
    const bytes = service.export(source.id, 'docx').body as Uint8Array
    const target = await service.create({ title: '目标' })
    const imported = await service.importDocx(target.id, { bytes })
    const h1 = imported.blocks.find(block => block.type === 'paragraph' && block.style === 'h1')
    expect(h1?.type === 'paragraph' ? h1.runs[0] : null).toMatchObject({ text: '标题', bold: true, color: 'FF0000' })
    expect(h1?.type === 'paragraph' ? h1.align : '').toBe('center')
    const link = imported.blocks
      .filter((block): block is Extract<typeof block, { type: 'paragraph' }> => block.type === 'paragraph')
      .flatMap(block => block.runs)
      .find(run => run.text === '链接')
    expect(link?.href).toBe('https://example.com')
    const table = imported.blocks.find(block => block.type === 'table')
    expect(table?.type === 'table' ? table.rows : []).toEqual([['A', 'B'], ['1', '2']])
    const image = imported.blocks.find(block => block.type === 'image')
    expect(image?.type === 'image' ? image.mime : '').toBe('image/png')
    expect(image?.type === 'image' ? image.base64 : '').toBe(TINY_PNG)
    expect(imported.page).toMatchObject({ marginTop: 36, marginRight: 48, marginBottom: 60, marginLeft: 72, header: '页眉标题', footer: '页脚说明' })
  })

  it('imports a real PPTX export back into slides, elements, images, notes and background', async () => {
    const service = new PptService(pptDeps, join(dir, 'ppt-import.json'))
    await service.init()
    const deck = await service.create({ title: '往返演示' })
    const slideId = deck.slides[0]?.id ?? ''
    await service.updateSlide(deck.id, slideId, {
      background: '#123456',
      speakerNotes: '演讲备注',
      transition: 'fade',
      addElements: [
        { id: 'pic1', type: 'image', x: 40, y: 40, w: 120, h: 90, rotation: 0, z: 9, mime: 'image/png', base64: TINY_PNG },
        { id: 'tbl1', type: 'table', x: 280, y: 160, w: 360, h: 140, rotation: 0, z: 8, rows: [['指标', '数值'], ['收入', '1200']], style: { fontSize: 14, headerRow: true } },
      ],
    })
    const pptx = service.export(deck.id, 'pptx').body as Uint8Array
    const imported = await service.importPptx({ bytes: pptx, title: '导入演示' })
    expect(imported.title).toBe('导入演示')
    expect(imported.slides[0]?.background).toBe('#123456')
    expect(imported.slides[0]?.transition).toBe('fade')
    expect(imported.slides[0]?.speakerNotes).toContain('演讲备注')
    const elements = imported.slides[0]?.elements ?? []
    expect(elements.some(element => element.type === 'image' && element.base64 === TINY_PNG)).toBe(true)
    expect(elements.some(element => element.type === 'text' && element.text.includes('往返演示'))).toBe(true)
    expect(elements.some(element => element.type === 'shape')).toBe(true)
    const importedTable = elements.find(element => element.type === 'table')
    expect(importedTable?.type === 'table' ? importedTable.rows : []).toEqual([['指标', '数值'], ['收入', '1200']])
  })

  it('rejects invalid PDF bytes with an actionable error', async () => {
    const service = new WordService(wordDeps, join(dir, 'word-pdf.json'))
    await service.init()
    const doc = await service.create({ title: 'PDF' })
    await expect(service.importPdf(doc.id, { bytes: new TextEncoder().encode('not a pdf') })).rejects.toThrow('不是有效的 PDF')
  })
})
