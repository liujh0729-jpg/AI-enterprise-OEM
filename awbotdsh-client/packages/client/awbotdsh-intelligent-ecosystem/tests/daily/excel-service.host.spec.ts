import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { ExcelService, buildInstructionPrompt, parseExcelOperations, translateFormula } from '../../src/daily/excel-service.ts'
import type { ExcelSheet } from '../../src/daily/excel-types.ts'
import { buildXlsx, readXlsx } from '../../src/daily/xlsx-codec.ts'
import { zipStore } from '../../src/daily/docx.ts'

let dir = ''
let service: ExcelService
let llm: LlmRunner
let replies: string[]
let cursor = 0
let source: Uint8Array = new Uint8Array()
/** complete 的 mock 句柄：直接引用它，避免在断言里取未绑定的 LlmRunner 方法。 */
let completeMock: Mock<LlmRunner['complete']>

const encoder = new TextEncoder()

function fixture(): ExcelSheet[] {
  return [
    {
      id: 'sheet-orders',
      name: '订单',
      merges: ['A1:D1'],
      rows: [
        [{ value: '产品' }, { value: '单价' }, { value: '数量' }, { value: '金额' }],
        [{ value: '笔记本' }, { value: 50 }, { value: 2 }, { value: 100, formula: 'B2*C2' }],
        [{ value: '钢笔' }, { value: 10 }, { value: 5 }, { value: null }],
      ],
    },
    { id: 'sheet-prices', name: '价格表', merges: [], rows: [[{ value: '产品' }, { value: '单价' }], [{ value: '笔记本' }, { value: 50 }]] },
  ]
}

function queue(...list: string[]): void {
  replies = list
  cursor = 0
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-excel-'))
  replies = []
  cursor = 0
  completeMock = vi.fn<LlmRunner['complete']>(async () => {
    const reply = replies[cursor] ?? replies[replies.length - 1] ?? ''
    cursor += 1
    return reply
  })
  llm = {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: completeMock,
    json: vi.fn(async () => JSON.parse('{}') as unknown),
  }
  service = new ExcelService({ llm }, join(dir, 'excel-projects.json'))
  await service.init()
  source = buildXlsx(fixture())
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function imported(): Promise<number> {
  const project = await service.importXlsx({ bytes: source, filename: '销售明细.xlsx' })
  return project.id
}

describe('excel service storage', () => {
  it('imports an xlsx into a project and summarises it in the list', async () => {
    const project = await service.importXlsx({ bytes: source, filename: '销售明细.xlsx' })
    expect(project.title).toBe('销售明细')
    expect(project.sheets.map(sheet => sheet.name)).toEqual(['订单', '价格表'])
    expect(project.revision).toBe(0)
    const list = service.list()
    expect(list[0]).toMatchObject({ id: project.id, sheetCount: 2, rowCount: 5 })
    expect(list[0]?.cellCount).toBe(16)
    expect(service.get(project.id).sheets[0]?.merges).toEqual(['A1:D1'])
  })

  it('rejects macro workbooks, legacy formats and empty payloads', async () => {
    await expect(service.importXlsx({ bytes: source, filename: '宏.xlsm' })).rejects.toThrow('含宏')
    await expect(service.importXlsx({ bytes: source, filename: '旧.xls' })).rejects.toThrow('旧版 .xls')
    await expect(service.importXlsx({ bytes: new Uint8Array() })).rejects.toThrow('请选择要导入的 .xlsx 文件')
    const macro = zipStore([
      { name: '[Content_Types].xml', data: encoder.encode('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
      { name: 'xl/workbook.xml', data: encoder.encode('<?xml version="1.0"?><workbook><sheets><sheet name="S" sheetId="1"/></sheets></workbook>') },
      { name: 'xl/vbaProject.bin', data: encoder.encode('macro') },
    ])
    await expect(service.importXlsx({ bytes: macro, filename: '带宏的.xlsx' })).rejects.toThrow('VBA 宏')
  })

  it('renames and deletes projects, and reports missing ids', async () => {
    const id = await imported()
    const renamed = await service.rename(id, '销售明细 2026')
    expect(renamed.title).toBe('销售明细 2026')
    await expect(service.rename(id, '  ')).rejects.toThrow('标题不能为空')
    expect(await service.remove(id)).toEqual({ id, deleted: true })
    expect(() => service.get(id)).toThrow(`Excel 项目 #${id} 不存在`)
    await expect(service.remove(id)).rejects.toThrow('不存在')
  })

  it('copies a dragged fill range with formulas translated and styles preserved', async () => {
    const id = await imported()
    const styled = await service.setStyle(id, { sheet: '订单', range: 'D2', style: { bold: true, fill: '#FFF2CC' } })
    expect(styled.sheets[0]?.rows[1]?.[3]?.style).toMatchObject({ bold: true, fill: '#FFF2CC' })
    const filled = await service.copyRange(id, { sheet: '订单', source: 'D2', target: 'D2:D4' })
    const rows = filled.sheets[0]?.rows ?? []
    expect(rows[2]?.[3]?.formula).toBe('B3*C3')
    expect(rows[3]?.[3]?.formula).toBe('B4*C4')
    expect(rows[2]?.[3]?.style).toMatchObject({ bold: true, fill: '#FFF2CC' })
    expect(rows[1]?.[3]?.formula).toBe('B2*C2')
    await expect(service.copyRange(id, { sheet: '订单', source: 'B2:C3', target: 'B2:B3' })).rejects.toThrow('包含源区域')
  })
})

describe('excel service AI operations', () => {
  it('applies setCell, setFormula, fillRange and sheet operations in order', async () => {
    const id = await imported()
    queue(JSON.stringify({
      summary: '补齐金额列并加合计行',
      operations: [
        { op: 'setFormula', sheet: '订单', cell: 'D2', formula: '=B2*C2' },
        { op: 'fillRange', sheet: '订单', range: 'D2:D4', formula: '=B2*C2' },
        { op: 'setCell', sheet: '订单', cell: 'A4', value: '合计' },
        { op: 'setCell', sheet: '订单', cell: 'D4', value: '=SUM(D2:D3)' },
        { op: 'addSheet', name: '说明' },
        { op: 'renameSheet', sheet: '说明', name: '操作说明' },
      ],
    }))
    const result = await service.applyInstruction(id, { instruction: '把金额列补上并加合计', sheet: '订单' })

    expect(result.dryRun).toBe(false)
    expect(result.operations).toHaveLength(6)
    const order = result.workbook.sheets.find(sheet => sheet.name === '订单')
    expect(order?.rows[1]?.[3]).toEqual({ value: null, formula: 'B2*C2' })
    // fillRange 的模板公式按相对引用平移
    expect(order?.rows[2]?.[3]).toEqual({ value: null, formula: 'B3*C3' })
    expect(order?.rows[3]?.[0]).toEqual({ value: '合计' })
    expect(order?.rows[3]?.[3]).toEqual({ value: null, formula: 'SUM(D2:D3)' })
    expect(result.workbook.sheets.map(sheet => sheet.name)).toEqual(['订单', '价格表', '操作说明'])
    expect(result.workbook.revision).toBe(1)
    // changed 只统计真正发生变化的单元格：D2/D3/D4/A4 四个；加表与改名不算单元格变更。
    expect(result.changed).toBe(4)
    expect(result.summary.join('\n')).toContain('订单：4 个单元格变更')

    const prompt = completeMock.mock.calls.at(-1)?.[0]
    expect(prompt?.system).toContain('VLOOKUP')
    expect(prompt?.system).toContain('SUMIF')
    expect(prompt?.user).toContain('工作表「订单」')
    expect(prompt?.user).toContain('A=产品')
    expect(prompt?.user).toContain('本次优先修改工作表「订单」')
  })

  it('returns a dryRun summary without touching the stored project', async () => {
    const id = await imported()
    queue(JSON.stringify({ operations: [{ op: 'setCell', sheet: '订单', cell: 'B2', value: 60 }] }))
    const dry = await service.applyInstruction(id, { instruction: '把笔记本单价改成 60', dryRun: true })
    expect(dry.dryRun).toBe(true)
    expect(dry.changed).toBe(1)
    expect(dry.summary.join('\n')).toContain('订单!B2')
    expect(dry.summary.join('\n')).toContain('60')
    expect(service.get(id).revision).toBe(0)
    expect(service.get(id).sheets[0]?.rows[1]?.[1]).toEqual({ value: 50 })
  })

  it('shifts rows, columns and merges on insert', async () => {
    const id = await imported()
    queue(JSON.stringify({
      operations: [
        { op: 'insertRow', sheet: '订单', at: 2, count: 1 },
        { op: 'insertColumn', sheet: '订单', at: 'B', count: 1 },
      ],
    }))
    const result = await service.applyInstruction(id, { instruction: '插入一行一列' })
    const order = result.workbook.sheets.find(sheet => sheet.name === '订单')
    expect(order?.rows).toHaveLength(4)
    // 原第 2 行下移到第 3 行，并在 B 列前插了一列
    expect(order?.rows[2]?.slice(0, 5)).toEqual([{ value: '笔记本' }, { value: null }, { value: 50 }, { value: 2 }, { value: 100, formula: 'B2*C2' }])
    expect(order?.merges).toEqual(['A1:E1'])
  })

  it('rejects unsupported, unbalanced and unsafe operations', async () => {
    const id = await imported()
    queue(JSON.stringify({ operations: [{ op: 'deleteSheet', sheet: '订单' }] }))
    await expect(service.applyInstruction(id, { instruction: '删表' })).rejects.toThrow('不支持的操作类型')

    queue(JSON.stringify({ operations: [{ op: 'setCell', sheet: '不存在', cell: 'A1', value: 1 }] }))
    await expect(service.applyInstruction(id, { instruction: '写值' })).rejects.toThrow('第 1 条操作：工作表「不存在」不存在')

    queue(JSON.stringify({ operations: [{ op: 'setFormula', sheet: '订单', cell: 'A1', formula: '=[Book1.xlsx]Sheet1!A1' }] }))
    await expect(service.applyInstruction(id, { instruction: '外部引用' })).rejects.toThrow('外部工作簿')

    queue(JSON.stringify({ operations: [{ op: 'setFormula', sheet: '订单', cell: 'A1', formula: '=WEBSERVICE("http://x")' }] }))
    await expect(service.applyInstruction(id, { instruction: '外部取数' })).rejects.toThrow('外部取数')

    queue(JSON.stringify({ operations: [{ op: 'setCell', sheet: '订单', cell: 'A0', value: 1 }] }))
    await expect(service.applyInstruction(id, { instruction: '写值' })).rejects.toThrow('不是有效的 A1')

    queue(JSON.stringify({ operations: [{ op: 'fillRange', sheet: '订单', range: 'A1:Z999', value: 1 }] }))
    await expect(service.applyInstruction(id, { instruction: '填充' })).rejects.toThrow('超过单次')

    queue(JSON.stringify({ operations: [{ op: 'addSheet', name: '订单' }] }))
    await expect(service.applyInstruction(id, { instruction: '加表' })).rejects.toThrow('已存在')

    queue(JSON.stringify({ operations: [] }))
    await expect(service.applyInstruction(id, { instruction: '空' })).rejects.toThrow('没有给出可执行的操作')

    queue('{"operations":[]}')
    await expect(service.applyInstruction(id, { instruction: '   ' })).rejects.toThrow('请先输入要做的表格操作')
    expect(service.get(id).revision).toBe(0)
  })

  it('rejects an unknown target sheet name in the request itself', async () => {
    const id = await imported()
    await expect(service.applyInstruction(id, { instruction: '写值', sheet: '不存在' })).rejects.toThrow('工作表「不存在」不存在')
  })

  it('parses and normalises model output before touching cells', () => {
    expect(parseExcelOperations({ operations: [{ op: 'setCell', sheet: '订单', cell: 'a1', value: '=SUM(B1:B2)' }] }))
      .toEqual([{ op: 'setFormula', sheet: '订单', cell: 'A1', formula: 'SUM(B1:B2)' }])
    expect(parseExcelOperations([{ op: 'addSheet', name: '新表' }])).toEqual([{ op: 'addSheet', name: '新表' }])
    expect(() => parseExcelOperations({ operations: [{ op: 'fillRange', sheet: '订单', range: 'A1:B2' }] }))
      .toThrow('formula 或 value')
    expect(() => parseExcelOperations({ operations: [{ op: 'setCell', sheet: '订单', cell: 'A1', value: { a: 1 } }] }))
      .toThrow('只能是文本、数字、布尔')
    expect(() => parseExcelOperations({ nope: true })).toThrow('没有给出可执行的操作')
  })

  it('translates relative references but keeps absolute ones and literals', () => {
    expect(translateFormula('B2*C2', 2, 0)).toBe('B4*C4')
    expect(translateFormula('$B$2*C2', 1, 1)).toBe('$B$2*D3')
    expect(translateFormula('SUMIF(明细!$B$2:$B$9,A2,明细!$C$2:$C$9)', 1, 0)).toBe('SUMIF(明细!$B$2:$B$9,A3,明细!$C$2:$C$9)')
    expect(translateFormula('IF(A2>10,"A2 超大","")', 1, 0)).toBe('IF(A3>10,"A2 超大","")')
    expect(translateFormula('XLOOKUP(A2,$A$2:$B$9,2)', 0, 1)).toBe('XLOOKUP(B2,$A$2:$B$9,2)')
  })
})

describe('excel service export', () => {
  it('exports xlsx that the codec reads back with formulas and merges intact', async () => {
    const id = await imported()
    queue(JSON.stringify({ operations: [{ op: 'fillRange', sheet: '订单', range: 'D2:D3', formula: '=B2*C2' }] }))
    await service.applyInstruction(id, { instruction: '补金额' })
    const exported = service.exportXlsx(id)
    expect(exported.filename).toBe('销售明细.xlsx')
    expect(exported.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    const read = readXlsx(exported.body as Uint8Array)
    const order = read.sheets[0]
    expect(read.sheets.map(sheet => sheet.name)).toEqual(['订单', '价格表'])
    expect(order?.merges).toEqual(['A1:D1'])
    expect(order?.rows[1]?.[3]).toEqual({ value: null, formula: 'B2*C2' })
    expect(order?.rows[2]?.[3]).toEqual({ value: null, formula: 'B3*C3' })
    expect(order?.rows[0]?.[0]?.value).toBe('产品')
  })

  it('exports one sheet as CSV and refuses unknown sheets', async () => {
    const id = await imported()
    const csv = service.exportCsv(id, '价格表')
    expect(csv.filename).toBe('销售明细-价格表.csv')
    expect(csv.type).toBe('text/csv; charset=utf-8')
    const text = String(csv.body)
    expect(text.startsWith('\uFEFF')).toBe(true)
    expect(text).toContain('笔记本,50')
    // 未指定表名时取第一张
    expect(String(service.exportCsv(id).body)).toContain('产品,单价,数量,金额')
    expect(() => service.exportCsv(id, '不存在')).toThrow('工作表「不存在」不存在')
  })

  it('keeps projects across a restart and exposes the prompt builder', async () => {
    const id = await imported()
    const reopened = new ExcelService({ llm }, join(dir, 'excel-projects.json'))
    await reopened.init()
    expect(reopened.get(id).sheets[1]?.rows[0]?.[1]?.value).toBe('单价')
    const prompt = buildInstructionPrompt(reopened.get(id), '按单价乘数量算金额')
    expect(prompt.system).toContain('只输出一个 JSON 对象')
    expect(prompt.user).toContain('工作表「价格表」')
    expect(prompt.user).toContain('按单价乘数量算金额')
  })
})

describe('excel office adapter', () => {
  it('converts a legacy .xls through the host adapter before import', async () => {
    const office = { convertToXlsx: vi.fn(async () => source), recalculateXlsx: vi.fn(async () => source) }
    const withOffice = new ExcelService({ llm, office }, join(dir, 'office.xls.json'))
    await withOffice.init()
    const project = await withOffice.importXlsx({ bytes: encoder.encode('legacy'), filename: '旧表.xls' })
    expect(office.convertToXlsx).toHaveBeenCalledOnce()
    expect(project.sheets[0]?.name).toBe('订单')
  })

  it('recalculates formulas through the host adapter and bumps the revision', async () => {
    const recalculated = buildXlsx([{ id: 'sheet-recalc', name: '订单', merges: [], rows: [[{ value: 2, formula: '1+1' }]] }])
    const office = { convertToXlsx: vi.fn(async () => source), recalculateXlsx: vi.fn(async () => recalculated) }
    const withOffice = new ExcelService({ llm, office }, join(dir, 'office.recalc.json'))
    await withOffice.init()
    const project = await withOffice.importXlsx({ bytes: source, filename: '表.xlsx' })
    const updated = await withOffice.recalculate(project.id)
    expect(office.recalculateXlsx).toHaveBeenCalledOnce()
    expect(updated.revision).toBe(1)
    expect(updated.sheets[0]?.rows[0]?.[0]?.value).toBe(2)
  })

  it('still rejects .xls when the host has no office engine', async () => {
    await expect(service.importXlsx({ bytes: encoder.encode('legacy'), filename: '旧表.xls' })).rejects.toThrow(/xls/)
  })
})

describe('excel manual editing', () => {
  it('writes a formula and a typed value into the same model used by AI', async () => {
    const id = await imported()
    const formula = await service.setCell(id, { sheet: '订单', cell: 'e2', value: '=B2*C2' })
    expect(formula.sheets[0]?.rows[1]?.[4]?.formula).toBe('B2*C2')
    expect(formula.revision).toBe(1)
    const typed = await service.setCell(id, { sheet: '订单', cell: 'E3', value: '42' })
    expect(typed.sheets[0]?.rows[2]?.[4]?.value).toBe(42)
    expect(typed.revision).toBe(2)
  })

  it('rejects malformed cell addresses and unknown sheets', async () => {
    const id = await imported()
    expect(() => service.setCell(id, { sheet: '订单', cell: '1A', value: 'x' })).toThrow('单元格地址无效')
    expect(() => service.setCell(id, { sheet: '不存在', cell: 'A1', value: 'x' })).toThrow('工作表「不存在」不存在')
  })
})

describe('excel defined names', () => {
  it('defines, updates, deletes and round-trips workbook names', async () => {
    const id = await imported()
    const created = await service.setDefinedName(id, '销售额', '订单!$D$2:$D$3')
    expect(created.definedNames).toEqual({ 销售额: '订单!$D$2:$D$3' })
    const updated = await service.setDefinedName(id, '销售额', '订单!$D$2')
    expect(updated.definedNames).toEqual({ 销售额: '订单!$D$2' })
    expect(updated.revision).toBe(2)
    const read = readXlsx(service.exportXlsx(id).body as Uint8Array)
    expect(read.definedNames).toEqual({ 销售额: '订单!$D$2' })
    const removed = await service.setDefinedName(id, '销售额', '')
    expect(removed.definedNames).toBeUndefined()
  })

  it('rejects invalid names and keeps names from an imported workbook', async () => {
    const id = await imported()
    expect(() => service.setDefinedName(id, 'A1', '订单!$A$1')).toThrow('单元格地址')
    expect(() => service.setDefinedName(id, '1x', '订单!$A$1')).toThrow('名称必须')
    const withNames = buildXlsx(fixture(), { 明细: '订单!$A$1:$D$3' })
    const project = await service.importXlsx({ bytes: withNames, filename: '带名称.xlsx' })
    expect(project.definedNames).toEqual({ 明细: '订单!$A$1:$D$3' })
  })

  it('marks only the top-of-stack AI revision as revertable after a manual edit', async () => {
    const id = await imported()
    queue(JSON.stringify({ operations: [{ op: 'setCell', sheet: '订单', cell: 'B2', value: 60 }] }))
    await service.applyInstruction(id, { instruction: '把笔记本单价改成 60' })
    expect(service.revisions(id).map(item => item.canRevert)).toEqual([true])
    await service.setCell(id, { sheet: '订单', cell: 'B2', value: 55 })
    expect(service.revisions(id).map(item => item.canRevert)).toEqual([false])
    await expect(service.undoAi(id)).rejects.toThrow('最近一步不是 AI 修改')
    await service.undo(id)
    expect(service.revisions(id).map(item => item.canRevert)).toEqual([true])
  })
})
