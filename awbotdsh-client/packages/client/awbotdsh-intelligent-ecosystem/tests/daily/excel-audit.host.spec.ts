import { describe, expect, it } from 'vitest'
import { auditExcelWorkbook } from '../../src/daily/office/excel-audit.ts'
import type { ExcelCell, ExcelWorkbook } from '../../src/daily/excel-types.ts'

function cell (value: string | number | null, formula?: string): ExcelCell {
  return { value, ...(formula ? { formula } : {}) }
}

function workbook (rows: ExcelCell[][], extra: Partial<ExcelWorkbook['sheets'][number]> = {}): ExcelWorkbook {
  return {
    id: 1, title: '审计', activeSheet: 's1', revision: 1,
    sheets: [{ id: 's1', name: '数据', merges: [], rows, ...extra }],
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
  }
}

function kinds (report: ReturnType<typeof auditExcelWorkbook>): string[] {
  return report.issues.map(issue => issue.kind)
}

describe('excel audit', () => {
  it('reports cached error values', () => {
    const report = auditExcelWorkbook(workbook([
      [cell('#DIV/0!', 'A2/A3')],
      [cell('#REF!')],
      [cell('正常')],
    ]))
    expect(report.counts.error).toBe(2)
    expect(kinds(report)).toContain('error-value')
  })

  it('reports self references and circular references across cells', () => {
    const report = auditExcelWorkbook(workbook([
      [cell(0, 'A1+1')],
      [cell(0, 'A3')],
      [cell(0, 'A2')],
    ]))
    expect(kinds(report)).toContain('self-reference')
    expect(kinds(report)).toContain('circular-reference')
    expect(report.formulas).toBe(3)
  })

  it('reports external references and missing sheets', () => {
    const report = auditExcelWorkbook(workbook([
      [cell(0, '[Book1.xlsx]Sheet1!A1')],
      [cell(0, '不存在的表!B2')],
      [cell(0, "'数据'!A1")],
    ]))
    expect(kinds(report)).toContain('external-reference')
    expect(kinds(report)).toContain('missing-sheet')
    expect(kinds(report).filter(kind => kind === 'missing-sheet')).toHaveLength(1)
  })

  it('does not treat sheet-like text inside string literals as a reference', () => {
    const report = auditExcelWorkbook(workbook([[cell(0, 'CONCAT("Sheet1!A1", "x")')]]))
    expect(kinds(report)).not.toContain('missing-sheet')
  })

  it('reports duplicate headers, merged values and blank rows', () => {
    const report = auditExcelWorkbook(workbook([
      [cell('名称'), cell('金额')],
      [cell('名称'), cell('金额')],
      [cell('a'), cell(1)],
      [cell(null), cell(null)],
      [cell('b'), cell(2)],
    ], { merges: ['A1:B1'] }))
    expect(kinds(report)).toContain('duplicate-header')
    expect(kinds(report)).toContain('merged-value')
    expect(kinds(report)).toContain('blank-row')
  })

  it('reports empty sheets, dedupes and sorts deterministically', () => {
    const report = auditExcelWorkbook(workbook([[cell('#REF!')], [cell('#REF!')]]))
    const labels = report.issues.filter(issue => issue.kind === 'error-value').map(issue => issue.cell)
    expect(labels).toEqual(['A1', 'A2'])
    const empty = auditExcelWorkbook({ ...workbook([[]]), sheets: [{ id: 's1', name: '空表', merges: [], rows: [] }] })
    expect(kinds(empty)).toEqual(['empty-sheet'])
    expect(empty.counts).toEqual({ error: 0, warning: 0, info: 1 })
  })
})
