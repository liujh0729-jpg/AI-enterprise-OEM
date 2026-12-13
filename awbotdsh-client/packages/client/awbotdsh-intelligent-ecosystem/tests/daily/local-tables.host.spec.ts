import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LocalTableStore, fieldKeyOf } from '../../src/daily/local-tables.ts'

let dir = ''
let store: LocalTableStore

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-tables-'))
  store = new LocalTableStore(join(dir, 'local-tables.json'))
  await store.init()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('local multi-dimensional tables', () => {
  it('creates a table with fields and stores rows by field key', async () => {
    const created = await store.create('招标台账', '测试')
    expect(created.id).toBe(1)
    await store.addFields(created.id, [{ name: '项目名称', fieldType: 'text' }, { name: '预算', fieldType: 'number' }])
    const table = store.get(created.id)
    expect(table.fields.map((field) => field.name)).toEqual(['项目名称', '预算'])
    const row = await store.addRow(created.id, { field: '项目名称', 预算: 3 })
    expect(Object.keys(row.data)).toEqual(['field'])
    expect(row.missedKeys).toEqual(['预算'])

    const target = table.fields.find((field) => field.name === '预算')
    if (!target) throw new Error('field missing')
    const saved = await store.addRow(created.id, { [target.fieldKey]: 120 })
    expect(saved.data[target.fieldKey]).toBe(120)
    expect(store.rows(created.id).total).toBe(2)
  })

  it('lands rows idempotently and updates changed rows', async () => {
    const first = await store.landRows({
      tableName: '公告',
      rows: [{ project_name: 'A 项目', buyer: '甲单位' }],
      fields: [{ name: '项目名称', key: 'project_name' }, { name: '采购人', key: 'buyer' }],
      dedupBy: ['project_name'],
    })
    expect(first.tableCreated).toBe(true)
    expect(first.created).toBe(1)

    const repeat = await store.landRows({
      tableId: first.tableId,
      rows: [{ project_name: 'A 项目', buyer: '甲单位' }],
      dedupBy: ['project_name'],
    })
    expect(repeat.created).toBe(0)
    expect(repeat.skipped).toBe(1)

    const changed = await store.landRows({
      tableId: first.tableId,
      rows: [{ project_name: 'A 项目', buyer: '乙单位' }],
      dedupBy: ['project_name'],
    })
    expect(changed.updated).toBe(1)
  })

  it('rejects duplicate fields inside one batch without partial writes', async () => {
    const created = await store.create('批量')
    await expect(store.addFields(created.id, [{ name: '名称' }, { name: '名称' }])).rejects.toThrow('已存在')
    expect(store.get(created.id).fields).toHaveLength(0)
  })

  it('exports CSV with header names and deletes fields from rows', async () => {
    const created = await store.create('导出,测试')
    const [field] = await store.addFields(created.id, [{ name: '名称' }])
    if (!field) throw new Error('field missing')
    await store.addRow(created.id, { [field.fieldKey]: '含,逗号' })
    const csv = store.exportCsv(created.id)
    expect(csv.filename).toBe('导出,测试.csv')
    expect(csv.body).toContain('名称')
    expect(csv.body).toContain('"含,逗号"')

    await store.removeField(created.id, field.id)
    const page = store.rows(created.id)
    expect(page.list[0]?.data).toEqual({})
  })

  it('keeps field keys unique and sanitized', () => {
    const taken = new Set<string>(['name'])
    expect(fieldKeyOf('Name', taken)).toBe('name_2')
    expect(fieldKeyOf('中文列', new Set())).toBe('field')
  })
})
