/**
 * 本地多维表格：与平台多维表格同构的表 / 列 / 行模型，存在本机 DSH 目录，离线可用。
 * 一个文件、串行写事务；与 store.json 分开，避免表格行拖慢热点/趋势的快照读写。
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pluginRoot } from '../settings.ts'
import type { DailyField, DailyFieldType, DailyRow, DailyTable } from './types.ts'

interface LocalTablesDb {
  version: 1
  nextTableId: number
  nextFieldId: number
  nextRowId: number
  tables: Array<Omit<DailyTable, 'fields' | 'rowCount'>>
  fields: DailyField[]
  rows: DailyRow[]
}

/** 幂等锚的比较口径：对象先 JSON 化，空值与空串同口径。 */
function anchor(value: unknown): string {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'object') return JSON.stringify(value)
  return typeof value === 'string' ? value : JSON.stringify(value)
}

const FIELD_TYPES: readonly DailyFieldType[] = ['text', 'number', 'boolean', 'date', 'url', 'email', 'json', 'select']

function emptyDb(): LocalTablesDb {
  return { version: 1, nextTableId: 1, nextFieldId: 1, nextRowId: 1, tables: [], fields: [], rows: [] }
}

function normalize(raw: unknown): LocalTablesDb {
  const base = emptyDb()
  if (!raw || typeof raw !== 'object') return base
  const input = raw as Partial<LocalTablesDb>
  return {
    version: 1,
    nextTableId: Math.max(Number(input.nextTableId) || 1, 0),
    nextFieldId: Math.max(Number(input.nextFieldId) || 1, 0),
    nextRowId: Math.max(Number(input.nextRowId) || 1, 0),
    tables: Array.isArray(input.tables) ? input.tables : [],
    fields: Array.isArray(input.fields) ? input.fields : [],
    rows: Array.isArray(input.rows) ? input.rows : [],
  }
}

/** 列键：小写字母 / 数字 / 下划线；优先用中文列名归一后的拼音无关占位，因此只清洗字符。 */
export function fieldKeyOf(name: string, taken: Set<string>): string {
  const base = name.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'field'
  let key = base
  let index = 2
  while (taken.has(key)) {
    key = `${base}_${index}`
    index += 1
  }
  return key
}

export function fieldTypeOf(value: unknown): DailyFieldType {
  return FIELD_TYPES.includes(value as DailyFieldType) ? value as DailyFieldType : 'text'
}

export function localTablesFile(): string {
  return join(pluginRoot(), 'local-tables.json')
}

export class LocalTableStore {
  private data: LocalTablesDb | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: string = localTablesFile(), private readonly createdBy = 'local') {}

  async init(): Promise<void> {
    try {
      this.data = normalize(JSON.parse(await readFile(this.file, 'utf8')))
    } catch {
      this.data = emptyDb()
      await this.persist(this.data)
    }
  }

  private ensure(): LocalTablesDb {
    if (!this.data) throw new Error('本地多维表格尚未初始化')
    return this.data
  }

  private mutate<T>(work: (db: LocalTablesDb) => T): Promise<T> {
    const task = this.queue.then(async () => {
      const draft = structuredClone(this.ensure())
      const result = work(draft)
      await this.persist(draft)
      this.data = draft
      return result
    })
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  /** 表列表：与平台 dataTableSchema 同构（带列与行数）。 */
  list(): DailyTable[] {
    const db = this.ensure()
    return db.tables
      .map((table) => {
        const fields = db.fields.filter(field => field.tableId === table.id).sort((a, b) => a.sortOrder - b.sortOrder)
        const rowCount = db.rows.filter(row => row.tableId === table.id).length
        return { ...structuredClone(table), fields: structuredClone(fields), rowCount }
      })
      .sort((a, b) => b.id - a.id)
  }

  get(id: number): DailyTable {
    const found = this.list().find(table => table.id === id)
    if (!found) throw new Error(`本地多维表格 #${id} 不存在`)
    return found
  }

  create(name: string, description = ''): Promise<DailyTable> {
    const clean = name.trim().slice(0, 60)
    if (!clean) throw new Error('请填写表格名称')
    return this.mutate((db) => {
      const now = new Date().toISOString()
      const table = {
        id: db.nextTableId++,
        createdBy: this.createdBy,
        name: clean,
        description: description.trim().slice(0, 200),
        createdAt: now,
        updatedAt: now,
      }
      db.tables.push(table)
      return { ...structuredClone(table), fields: [], rowCount: 0 }
    })
  }

  update(id: number, patch: { name?: string; description?: string }): Promise<DailyTable> {
    return this.mutate((db) => {
      const table = db.tables.find(item => item.id === id)
      if (!table) throw new Error(`本地多维表格 #${id} 不存在`)
      if (patch.name !== undefined) {
        const clean = patch.name.trim().slice(0, 60)
        if (!clean) throw new Error('请填写表格名称')
        table.name = clean
      }
      if (patch.description !== undefined) table.description = patch.description.trim().slice(0, 200)
      table.updatedAt = new Date().toISOString()
      return this.snapshotTable(db, id)
    })
  }

  remove(id: number): Promise<{ id: number; deleted: true }> {
    return this.mutate((db) => {
      const index = db.tables.findIndex(item => item.id === id)
      if (index < 0) throw new Error(`本地多维表格 #${id} 不存在`)
      db.tables.splice(index, 1)
      db.fields = db.fields.filter(field => field.tableId !== id)
      db.rows = db.rows.filter(row => row.tableId !== id)
      return { id, deleted: true as const }
    })
  }

  addField(tableId: number, input: { name: unknown; fieldType?: unknown; options?: unknown; required?: unknown }): Promise<DailyField> {
    const name = typeof input.name === 'string' ? input.name.trim().slice(0, 40) : ''
    if (!name) throw new Error('请填写列名')
    return this.mutate((db) => {
      const table = db.tables.find(item => item.id === tableId)
      if (!table) throw new Error(`本地多维表格 #${tableId} 不存在`)
      const taken = new Set(db.fields.filter(field => field.tableId === tableId).map(field => field.fieldKey))
      if (db.fields.some(field => field.tableId === tableId && field.name === name)) throw new Error(`列「${name}」已存在`)
      const field: DailyField = {
        id: db.nextFieldId++,
        tableId,
        name,
        fieldKey: fieldKeyOf(name, taken),
        fieldType: fieldTypeOf(input.fieldType),
        sortOrder: db.fields.filter(item => item.tableId === tableId).length,
        options: input.options && typeof input.options === 'object' ? input.options as Record<string, unknown> : {},
        required: input.required === true,
        createdAt: new Date().toISOString(),
      }
      db.fields.push(field)
      table.updatedAt = field.createdAt
      return structuredClone(field)
    })
  }

  /** 批量建列：一次事务，任一名冲突整体不落库。 */
  addFields(
    tableId: number,
    inputs: Array<{ name: unknown; fieldType?: unknown; options?: unknown; required?: unknown }>,
  ): Promise<DailyField[]> {
    return this.mutate((db) => {
      const table = db.tables.find(item => item.id === tableId)
      if (!table) throw new Error(`本地多维表格 #${tableId} 不存在`)
      const taken = new Set(db.fields.filter(field => field.tableId === tableId).map(field => field.fieldKey))
      const names = new Set(db.fields.filter(field => field.tableId === tableId).map(field => field.name))
      const added: DailyField[] = []
      const now = new Date().toISOString()
      for (const input of inputs) {
        const name = typeof input.name === 'string' ? input.name.trim().slice(0, 40) : ''
        if (!name) throw new Error('列名不能为空')
        if (names.has(name)) throw new Error(`列「${name}」已存在`)
        names.add(name)
        const field: DailyField = {
          id: db.nextFieldId++,
          tableId,
          name,
          fieldKey: fieldKeyOf(name, taken),
          fieldType: fieldTypeOf(input.fieldType),
          sortOrder: db.fields.filter(item => item.tableId === tableId).length + added.length,
          options: input.options && typeof input.options === 'object' ? input.options as Record<string, unknown> : {},
          required: input.required === true,
          createdAt: now,
        }
        taken.add(field.fieldKey)
        db.fields.push(field)
        added.push(structuredClone(field))
      }
      table.updatedAt = now
      return added
    })
  }

  updateField(
    tableId: number,
    fieldId: number,
    patch: { name?: unknown; fieldType?: unknown; options?: unknown; required?: unknown },
  ): Promise<DailyField> {
    return this.mutate((db) => {
      const field = db.fields.find(item => item.id === fieldId && item.tableId === tableId)
      if (!field) throw new Error(`列 #${fieldId} 不存在`)
      if (patch.name !== undefined) {
        const name = typeof patch.name === 'string' ? patch.name.trim().slice(0, 40) : ''
        if (!name) throw new Error('请填写列名')
        if (db.fields.some(item => item.tableId === tableId && item.id !== fieldId && item.name === name)) throw new Error(`列「${name}」已存在`)
        field.name = name
      }
      if (patch.fieldType !== undefined) field.fieldType = fieldTypeOf(patch.fieldType)
      if (patch.options !== undefined && patch.options && typeof patch.options === 'object') field.options = patch.options as Record<string, unknown>
      if (patch.required !== undefined) field.required = patch.required === true
      return structuredClone(field)
    })
  }

  removeField(tableId: number, fieldId: number): Promise<{ id: number; deleted: true }> {
    return this.mutate((db) => {
      const index = db.fields.findIndex(item => item.id === fieldId && item.tableId === tableId)
      const field = db.fields[index]
      if (!field) throw new Error(`列 #${fieldId} 不存在`)
      const key = field.fieldKey
      db.fields.splice(index, 1)
      for (const row of db.rows) if (row.tableId === tableId) Reflect.deleteProperty(row.data, key)
      return { id: fieldId, deleted: true as const }
    })
  }

  rows(
    tableId: number,
    query: { page?: number; pageSize?: number } = {},
  ): { list: DailyRow[]; total: number; page: number; pageSize: number } {
    const db = this.ensure()
    if (!db.tables.some(table => table.id === tableId)) throw new Error(`本地多维表格 #${tableId} 不存在`)
    const page = Math.max(1, Math.floor(Number(query.page) || 1))
    const pageSize = Math.min(200, Math.max(1, Math.floor(Number(query.pageSize) || 50)))
    const matched = db.rows.filter(row => row.tableId === tableId).sort((a, b) => b.id - a.id)
    return { list: structuredClone(matched.slice((page - 1) * pageSize, page * pageSize)), total: matched.length, page, pageSize }
  }

  /** 新建行：只收本表已声明的列键，其余键丢弃并回传，便于用户核对。 */
  addRow(tableId: number, input: unknown): Promise<DailyRow & { missedKeys: string[] }> {
    return this.mutate((db) => {
      const table = db.tables.find(item => item.id === tableId)
      if (!table) throw new Error(`本地多维表格 #${tableId} 不存在`)
      const keys = new Set(db.fields.filter(field => field.tableId === tableId).map(field => field.fieldKey))
      const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
      const data: Record<string, unknown> = {}
      const missedKeys: string[] = []
      for (const [key, value] of Object.entries(raw)) {
        if (keys.has(key)) data[key] = value
        else missedKeys.push(key)
      }
      const now = new Date().toISOString()
      const row: DailyRow = { id: db.nextRowId++, tableId, data, createdBy: this.createdBy, createdAt: now, updatedAt: now }
      db.rows.push(row)
      table.updatedAt = now
      return { ...structuredClone(row), missedKeys }
    })
  }

  updateRow(tableId: number, rowId: number, patch: unknown): Promise<DailyRow> {
    return this.mutate((db) => {
      const row = db.rows.find(item => item.id === rowId && item.tableId === tableId)
      if (!row) throw new Error(`行 #${rowId} 不存在`)
      const keys = new Set(db.fields.filter(field => field.tableId === tableId).map(field => field.fieldKey))
      const raw = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch as Record<string, unknown> : {}
      for (const [key, value] of Object.entries(raw)) if (keys.has(key)) row.data[key] = value
      row.updatedAt = new Date().toISOString()
      return structuredClone(row)
    })
  }

  removeRow(tableId: number, rowId: number): Promise<{ id: number; deleted: true }> {
    return this.mutate((db) => {
      const index = db.rows.findIndex(item => item.id === rowId && item.tableId === tableId)
      if (index < 0) throw new Error(`行 #${rowId} 不存在`)
      db.rows.splice(index, 1)
      return { id: rowId, deleted: true as const }
    })
  }

  /**
   * 采集落表：按 dedupKeys 幂等（命中则更新），缺列按 fields 补齐。
   * 与平台 land-rows 的口径一致，返回新建/更新/跳过与本次补的列。
   */
  landRows(body: {
    tableId?: unknown
    tableName?: unknown
    description?: unknown
    rows?: unknown
    fields?: unknown
    dedupBy?: unknown
    source?: unknown
  }): Promise<{
    tableId: number
    tableName: string
    tableCreated: boolean
    created: number
    updated: number
    skipped: number
    addedFields: Array<{ key: string; name: string; type: string }>
    missedKeys: string[]
  }> {
    return this.mutate((db) => {
      const rows = Array.isArray(body.rows) ? body.rows.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object' && !Array.isArray(row)) : []
      if (!rows.length) throw new Error('没有可落表的数据')
      let tableId = Math.max(0, Math.floor(Number(body.tableId) || 0))
      let tableCreated = false
      const now = new Date().toISOString()
      if (!tableId) {
        const name = typeof body.tableName === 'string' ? body.tableName.trim().slice(0, 60) : ''
        if (!name) throw new Error('请指定目标表编号或新表名称')
        const table = { id: db.nextTableId++, createdBy: this.createdBy, name, description: typeof body.description === 'string' ? body.description.slice(0, 200) : '', createdAt: now, updatedAt: now }
        db.tables.push(table)
        tableId = table.id
        tableCreated = true
      }
      const table = db.tables.find(item => item.id === tableId)
      if (!table) throw new Error(`本地多维表格 #${tableId} 不存在`)
      const addedFields: Array<{ key: string; name: string; type: string }> = []
      const declared = Array.isArray(body.fields) ? body.fields.filter((field): field is Record<string, unknown> => Boolean(field) && typeof field === 'object') : []
      const existingNames = new Set(db.fields.filter(field => field.tableId === tableId).map(field => field.name))
      for (const field of declared) {
        const name = typeof field.name === 'string' ? field.name.trim().slice(0, 40) : ''
        if (!name || existingNames.has(name)) continue
        const taken = new Set(db.fields.filter(item => item.tableId === tableId).map(item => item.fieldKey))
        const key = typeof field.key === 'string' && /^[a-z0-9_]+$/.test(field.key) ? field.key : fieldKeyOf(name, taken)
        if (taken.has(key)) continue
        db.fields.push({
          id: db.nextFieldId++,
          tableId,
          name,
          fieldKey: key,
          fieldType: fieldTypeOf(field.type),
          sortOrder: db.fields.filter(item => item.tableId === tableId).length,
          options: Array.isArray(field.choices) ? { choices: field.choices } : {},
          required: false,
          createdAt: now,
        })
        existingNames.add(name)
        addedFields.push({ key, name, type: fieldTypeOf(field.type) })
      }
      const keys = new Set(db.fields.filter(field => field.tableId === tableId).map(field => field.fieldKey))
      const dedup = Array.isArray(body.dedupBy) ? body.dedupBy.filter((key): key is string => typeof key === 'string' && keys.has(key)) : []
      const source = typeof body.source === 'string' ? body.source.slice(0, 120) : ''
      const missed = new Set<string>()
      let created = 0
      let updated = 0
      let skipped = 0
      for (const raw of rows) {
        const data: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(raw)) {
          if (keys.has(key)) data[key] = value
          else missed.add(key)
        }
        if (source) data._source = source
        const sameAnchor = (row: DailyRow): boolean => dedup.every(key => anchor(row.data[key]) === anchor(data[key]))
        const existing = dedup.length ? db.rows.find(row => row.tableId === tableId && sameAnchor(row)) : undefined
        if (existing) {
          const unchanged = Object.entries(data).every(([key, value]) => JSON.stringify(existing.data[key]) === JSON.stringify(value))
          if (unchanged) skipped += 1
          else { Object.assign(existing.data, data); existing.updatedAt = now; updated += 1 }
        } else {
          db.rows.push({ id: db.nextRowId++, tableId, data, createdBy: this.createdBy, createdAt: now, updatedAt: now })
          created += 1
        }
      }
      table.updatedAt = now
      return { tableId, tableName: table.name, tableCreated, created, updated, skipped, addedFields, missedKeys: [...missed] }
    })
  }

  exportCsv(tableId: number): { filename: string; body: string } {
    const db = this.ensure()
    const table = this.get(tableId)
    const fields = db.fields.filter(field => field.tableId === tableId).sort((a, b) => a.sortOrder - b.sortOrder)
    const rows = db.rows.filter(row => row.tableId === tableId)
    const escape = (value: unknown): string => {
      const text = value === null || value === undefined
        ? ''
        : typeof value === 'string' ? value : JSON.stringify(value)
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
    }
    const lines = [fields.map(field => escape(field.name)).join(','), ...rows.map(row => fields.map(field => escape(row.data[field.fieldKey])).join(','))]
    return { filename: `${table.name.replace(/[\\/:*?"<>|]/g, '_')}.csv`, body: '\uFEFF' + lines.join('\n') + '\n' }
  }

  private snapshotTable(db: LocalTablesDb, id: number): DailyTable {
    const table = db.tables.find(item => item.id === id)
    if (!table) throw new Error(`本地多维表格 #${id} 不存在`)
    return {
      ...structuredClone(table),
      fields: structuredClone(db.fields.filter(field => field.tableId === id).sort((a, b) => a.sortOrder - b.sortOrder)),
      rowCount: db.rows.filter(row => row.tableId === id).length,
    }
  }

  private async persist(db: LocalTablesDb): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    const temp = `${this.file}.tmp-${process.pid}-${Date.now()}`
    await writeFile(temp, JSON.stringify(db, null, 2) + '\n', { mode: 0o600 })
    try {
      await rename(temp, this.file)
    } catch {
      await rm(this.file, { force: true })
      await rename(temp, this.file)
    }
  }
}
