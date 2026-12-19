import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { WordService } from '../../src/daily/word-service.ts'
import { formatWordDocument, normalizeChinesePunctuation } from '../../src/daily/office/word-format.ts'
import type { WordDoc, WordParagraphBlock, WordTableBlock } from '../../src/daily/word-types.ts'
let dir = ''
const deps = { llm: { catalog: async () => ({ providers: [], defaultSelection: null }), selection: () => ({ provider: 'p', model: 'm' }), complete: async () => '{}', json: vi.fn(async () => ({})) } as LlmRunner, knowledge: () => '', skill: async () => '' }

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'word-format-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

function paragraph (id: string, text: string, extra: Partial<WordParagraphBlock> = {}): WordParagraphBlock {
  return { id, type: 'paragraph', style: 'normal', runs: [{ text }], ...extra }
}

function doc (blocks: WordDoc['blocks']): WordDoc {
  return {
    id: 1, title: '测试文档', blocks, createdAt: '', updatedAt: '',
    page: { size: 'a4', marginTop: 72, marginRight: 72, marginBottom: 72, marginLeft: 72 },
  }
}

describe('Word smart formatting', () => {
  it('normalizes conservative Chinese punctuation', () => {
    expect(normalizeChinesePunctuation('你好,世界.这是一个(测试)')).toBe('你好，世界。这是一个（测试）')
    expect(normalizeChinesePunctuation('版本1.2的说明,请看')).toBe('版本1.2的说明，请看')
    expect(normalizeChinesePunctuation('https://example.com/a?b=1')).toBe('https://example.com/a?b=1')
  })

  it('applies format through the service and records undo history', async () => {
    const service = new WordService(deps, join(dir, 'word-format-service.json'))
    await service.init()
    const created = await service.create({ title: '服务排版' })
    const source = doc([
      paragraph('title', '工作报告'),
      paragraph('body', '内容'),
    ])
    await service.replaceBlocks(created.id, { blocks: source.blocks })
    const result = await service.format(created.id, {
      preset: 'report', normalizePunctuation: false, blankLineMode: 'preserve', formatSignature: false, pageSetup: true,
    })
    expect(result.preset).toBe('report')
    expect(result.changes.length).toBeGreaterThan(0)
    expect(result.doc.page).toMatchObject({ marginTop: 72, marginRight: 72, marginBottom: 72, marginLeft: 72 })
    const body = result.doc.blocks.find(block => block.id === 'body') as WordParagraphBlock
    expect(body.runs[0]).toMatchObject({ fontFamily: '宋体', fontSize: 12 })
    const undone = await service.undo(created.id)
    const restored = undone.blocks.find(block => block.id === 'body') as WordParagraphBlock
    expect(restored.runs[0]).toEqual({ text: '内容' })
  })

  it('formats official documents: title, headings, body, punctuation, table, signature and margins', async () => {
    const tableBlock: WordTableBlock = { id: 'tbl', type: 'table', rows: [['序号', '金额', '备注'], ['1', '1000', '测试'], ['合计', '1000', '']] }
    const mainDoc = doc([
      paragraph('blank1', ''),
      paragraph('title', '关于开展季度检查工作的通知'),
      paragraph('body1', '  这是正文,包含英文逗号,和句号.以及(括号)与引号"示例"。'),
      paragraph('h1', '一、总体要求'),
      paragraph('h2-inline', '（一）工作目标。各单位要按时完成检查任务。'),
      paragraph('h2', '(二) 重点任务'),
      paragraph('h3', '1. 数据核对'),
      tableBlock,
      paragraph('unit', '某某市人民政府办公室'),
      paragraph('date', '2025-1-2'),
      paragraph('blank2', ''),
      paragraph('blank3', ''),
    ])
    const formatted = formatWordDocument(mainDoc, {
      preset: 'official', normalizePunctuation: true, blankLineMode: 'delete-single',
      formatTables: true, smartTableAlign: true, formatSignature: true, normalizeDate: true, pageSetup: true,
    }).doc

    // 空行清理后首块是主标题
    const title = formatted.blocks[0] as WordParagraphBlock
    expect(title.runs[0]).toMatchObject({ fontFamily: '方正小标宋简体', fontSize: 22 })
    expect(title.align).toBe('center')
    const body = formatted.blocks[1] as WordParagraphBlock
    expect(body.runs.map(run => run.text).join('')).toBe('这是正文，包含英文逗号，和句号。以及（括号）与引号“示例”。')
    expect(body).toMatchObject({ align: 'justify', firstLineIndent: 32, lineSpacing: 28 })
    expect(body.runs[0]).toMatchObject({ fontFamily: '仿宋_GB2312', fontSize: 16 })
    const h1 = formatted.blocks.find(block => block.id === 'h1') as WordParagraphBlock
    expect(h1.style).toBe('h1')
    expect(h1.runs[0]).toMatchObject({ fontFamily: '黑体', fontSize: 16 })
    const inline = formatted.blocks.find(block => block.id === 'h2-inline') as WordParagraphBlock
    expect(inline.style).toBe('h2')
    expect(inline.runs[0]).toMatchObject({ fontFamily: '楷体_GB2312', fontSize: 16 })
    expect(inline.runs[1]).toMatchObject({ fontFamily: '仿宋_GB2312', fontSize: 16 })
    const h2 = formatted.blocks.find(block => block.id === 'h2') as WordParagraphBlock
    expect(h2.runs.map(run => run.text).join('')).toBe('（二） 重点任务')
    const table = formatted.blocks.find(block => block.type === 'table') as WordTableBlock
    expect(table.style).toMatchObject({ fontFamily: '仿宋_GB2312', fontSize: 12, headerFontFamily: '仿宋_GB2312', headerBold: true, alignment: 'smart', borderColor: '000000' })
    const unit = formatted.blocks.find(block => block.id === 'unit') as WordParagraphBlock
    expect(unit.align).toBe('right')
    const date = formatted.blocks.find(block => block.id === 'date') as WordParagraphBlock
    expect(date.align).toBe('right')
    expect(date.runs.map(run => run.text).join('')).toBe('2025年1月2日')
    expect(formatted.page).toMatchObject({ marginTop: 105, marginRight: 74, marginBottom: 99, marginLeft: 79 })
  })

  it('inserts page breaks before attachments and formats attachment labels', async () => {
    const main = doc([
      paragraph('title', '通知'),
      paragraph('body', '正文内容。'),
      paragraph('att', '附件1：检查清单'),
      paragraph('att-body', '请逐项核对。'),
    ])
    const formatted = formatWordDocument(main, { preset: 'report', formatAttachments: true, formatSignature: false, normalizePunctuation: false, blankLineMode: 'preserve' }).doc
    const breakIndex = formatted.blocks.findIndex(block => block.type === 'page-break')
    expect(breakIndex).toBeGreaterThan(0)
    expect(formatted.blocks[breakIndex - 1]?.type).toBe('paragraph')
    const label = formatted.blocks[breakIndex + 1] as WordParagraphBlock
    expect(label.runs[0]).toMatchObject({ fontFamily: '黑体', fontSize: 16, bold: true })
  })

  it('exports first-line indent, line spacing and styled tables into DOCX', async () => {
    const service = new WordService(deps, join(dir, 'word-format-docx.json'))
    await service.init()
    const created = await service.create({ title: '导出' })
    const source = doc([
      paragraph('title', '报告标题'),
      paragraph('body', '正文内容'),
      { id: 't1', type: 'table', rows: [['序号', '金额'], ['1', '100']] },
    ])
    const formatted = formatWordDocument(source, {
      preset: 'official', normalizePunctuation: false, blankLineMode: 'preserve',
      formatTables: true, formatSignature: false,
    }).doc
    await service.replaceBlocks(created.id, { blocks: formatted.blocks })
    const bytes = service.export(created.id, 'docx').body as Uint8Array
    const text = new TextDecoder().decode(bytes)
    expect(text).toContain('w:firstLine="640"')
    expect(text).toContain('w:line="560"')
    expect(text).toContain('w:lineRule="exact"')
    expect(text).toContain('仿宋_GB2312')
  })
})
