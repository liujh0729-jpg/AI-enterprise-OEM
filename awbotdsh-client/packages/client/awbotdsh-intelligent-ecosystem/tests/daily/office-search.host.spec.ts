import { describe, expect, it } from 'vitest'
import {
  excelSearchDocument,
  parseOfficeSearchKinds,
  pdfSearchDocument,
  pptSearchDocument,
  searchOfficeDocuments,
  wordSearchDocument,
} from '../../src/daily/office/search.ts'
import type { WordDoc } from '../../src/daily/word-types.ts'
import type { ExcelWorkbook } from '../../src/daily/excel-types.ts'
import type { PptDeck } from '../../src/daily/ppt-service.ts'

const wordDoc: WordDoc = {
  id: 1, title: '年度经营报告', page: { size: 'a4', marginTop: 72, marginRight: 72, marginBottom: 72, marginLeft: 72 },
  blocks: [{
    id: 'b1', type: 'paragraph', style: 'h1', runs: [{ text: '年度经营报告' }],
  }, {
    id: 'b2', type: 'paragraph', style: 'normal', runs: [{ text: '本年度营业收入同比增长百分之二十。' }],
  }], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
}

const workbook: ExcelWorkbook = {
  id: 2, title: '销售台账', activeSheet: 's1', revision: 1,
  sheets: [{
    id: 's1', name: '销售', merges: [], rows: [
      [{ value: '产品' }, { value: '金额' }],
      [{ value: '工业路由器' }, { value: 120, formula: 'SUM(B2:B2)', comment: { text: '含税' } }],
    ],
  }], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z',
}

const deck: PptDeck = {
  id: 3, title: '季度汇报', styleId: 'clean', audience: '管理层', width: 960, height: 540,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-04T00:00:00.000Z',
  slides: [{
    id: 'sl1', kind: 'cover', background: '#FFFFFF', speakerNotes: '强调毛利率改善',
    elements: [{ id: 'e1', type: 'text', x: 0, y: 0, w: 100, h: 40, rotation: 0, z: 1, text: '季度汇报', style: { fontSize: 24, bold: true, italic: false, underline: false, align: 'left', color: '#000000' } }],
  }, {
    id: 'sl2', kind: 'content', background: '#FFFFFF', speakerNotes: '',
    elements: [{ id: 'e2', type: 'table', x: 0, y: 0, w: 100, h: 40, rotation: 0, z: 1, rows: [['区域', '毛利率'], ['华东', '38%']] }],
  }],
}

describe('office search', () => {
  it('builds searchable segments from Word, Excel, PPT and PDF documents', () => {
    const word = wordSearchDocument(wordDoc)
    expect(word.segments).toHaveLength(2)
    expect(word.segments[1]).toEqual({ location: '第 2 块', text: '本年度营业收入同比增长百分之二十。' })

    const excel = excelSearchDocument(workbook)
    expect(excel.segments[1]).toMatchObject({ location: '销售 第 2 行' })
    expect(excel.segments[1]?.text).toContain('工业路由器')
    expect(excel.segments[1]?.text).toContain('公式 =SUM')
    expect(excel.segments[1]?.text).toContain('批注：含税')

    const ppt = pptSearchDocument(deck)
    expect(ppt.segments[0]?.location).toBe('第 1 页')
    expect(ppt.segments[0]?.text).toContain('备注：强调毛利率改善')
    expect(ppt.segments[1]?.text).toContain('华东 | 38%')

    const pdf = pdfSearchDocument({
      id: 4, name: '合同.pdf', pages: 2, bytes: 1024, encrypted: false,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-05T00:00:00.000Z',
    }, [['第一页'], ['付款条款'], []])
    expect(pdf.segments).toHaveLength(2)
    expect(pdf.segments[1]).toEqual({ location: '第 2 页', text: '付款条款' })
  })

  it('ranks stronger matches first and returns location, snippet and counts', () => {
    const docs = [
      wordSearchDocument(wordDoc),
      excelSearchDocument(workbook),
      pptSearchDocument({ ...deck, title: '年度经营复盘' }),
    ]
    const result = searchOfficeDocuments(docs, { query: '年度经营' })
    expect(result.total).toBe(2)
    expect(result.items[0]).toMatchObject({ kind: 'word', id: 1, location: '第 1 块' })
    expect(result.items[1]).toMatchObject({ kind: 'ppt', location: '第 1 页' })
    expect(result.items[1]?.score).toBeLessThan(result.items[0]?.score ?? 0)
    expect(result.counts).toEqual({ word: 1, excel: 0, ppt: 1, pdf: 0 })
    expect(result.scanned).toBe(3)
  })

  it('matches terms across language and supports kinds, limit and errors', () => {
    const docs = [
      wordSearchDocument(wordDoc),
      excelSearchDocument(workbook),
      pdfSearchDocument({
        id: 4, name: '付款合同.pdf', pages: 1, bytes: 512, encrypted: false,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-05T00:00:00.000Z',
      }, [['付款期限为 30 天']]),
    ]
    expect(searchOfficeDocuments(docs, { query: '付款 30', kinds: ['pdf'] }).items).toHaveLength(1)
    expect(searchOfficeDocuments(docs, { query: '付款', kinds: 'word,pdf' }).counts).toEqual({ word: 0, excel: 0, ppt: 0, pdf: 1 })
    expect(searchOfficeDocuments(docs, { query: '营业收入', limit: 1 }).items).toHaveLength(1)
    expect(searchOfficeDocuments(docs, { query: '工业路由器' }).items[0]).toMatchObject({ kind: 'excel', location: '销售 第 2 行' })
    expect(() => searchOfficeDocuments(docs, { query: '   ' })).toThrow('query 不能为空')
    expect(parseOfficeSearchKinds(['PDF', 'bad', 'word'])).toEqual(['pdf', 'word'])
  })

  it('returns title-only matches for documents whose body was skipped', () => {
    const result = searchOfficeDocuments([
      { kind: 'pdf', id: 9, title: '未扫描的合同', updatedAt: '2026-01-01T00:00:00.000Z', segments: [] },
    ], { query: '合同' })
    expect(result.items[0]).toMatchObject({ kind: 'pdf', id: 9, location: '标题', score: 50 })
  })
})
