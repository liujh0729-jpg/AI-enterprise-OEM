import { readFile } from 'node:fs/promises'
import { join  } from 'node:path'
import { pluginRoot } from './settings.ts'
import { isMissingOrInvalidJson, writeJsonFile } from './shared/json-store.ts'

/**
 * FDE / 咨询分析记录的本地库：与主 store.json 分开，避免大段报告拖慢热点/趋势的每次快照读写。
 * 每条记录先以 running 落盘再调模型，失败也留在历史里并带错误原因。
 */

export type AnalysisStatus = 'running' | 'success' | 'failed'

export interface AnalysisRecord {
  id: number
  kind: 'fde' | 'consulting'
  companyName: string
  industry: string
  status: AnalysisStatus
  profile: Record<string, string>
  /** 咨询专用的已选模型 key 列表；FDE 为空数组。 */
  frameworkKeys: string[]
  result: Record<string, unknown> | null
  model: string
  error: string
  createdAt: string
  updatedAt: string
}

interface AnalysisDatabase {
  version: 1
  nextId: number
  rows: AnalysisRecord[]
}

function emptyDatabase(): AnalysisDatabase {
  return { version: 1, nextId: 1, rows: [] }
}

function normalize(raw: unknown): AnalysisDatabase {
  const base = emptyDatabase()
  if (!raw || typeof raw !== 'object') return base
  const input = raw as Partial<AnalysisDatabase>
  const rows = Array.isArray(input.rows) ? input.rows : []
  const nextId = Math.max(Number(input.nextId) || 1, rows.reduce((max, row) => Math.max(max, row.id || 0), 0) + 1)
  return { version: 1, nextId, rows }
}

/** 历史条数上限：超出按最旧记录淘汰，报告正文另存文件。 */
const MAX_ROWS = 500

export function analysesFile(): string {
  return join(pluginRoot(), 'analyses.json')
}

export class AnalysisStore {
  private data: AnalysisDatabase | null = null
  private queue: Promise<unknown> = Promise.resolve()

  async init(): Promise<void> {
    try {
      this.data = normalize(JSON.parse(await readFile(analysesFile(), 'utf8')))
    } catch (error) {
      // 只有文件不存在或内容不是 JSON 才按空库初始化；权限/占用等读失败必须上抛，不能清掉历史。
      if (!isMissingOrInvalidJson(error)) throw error
      this.data = emptyDatabase()
      await this.persist(this.data)
    }
  }

  private ensure(): AnalysisDatabase {
    if (!this.data) throw new Error('分析记录库尚未初始化')
    return this.data
  }

  list(kind: AnalysisRecord['kind']): AnalysisRecord[] {
    return this.ensure().rows.filter(row => row.kind === kind).sort((a, b) => b.id - a.id)
  }

  get(id: number): AnalysisRecord {
    const row = this.ensure().rows.find(item => item.id === id)
    if (!row) throw new Error(`分析记录 #${id} 不存在`)
    return structuredClone(row)
  }

  async create(seed: Omit<AnalysisRecord, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'result' | 'model' | 'error'>): Promise<AnalysisRecord> {
    return this.mutate((db) => {
      const now = new Date().toISOString()
      const row: AnalysisRecord = { ...seed, id: db.nextId, status: 'running', result: null, model: '', error: '', createdAt: now, updatedAt: now }
      db.nextId += 1
      db.rows.push(row)
      return structuredClone(row)
    })
  }

  async update(id: number, patch: Partial<Pick<AnalysisRecord, 'status' | 'result' | 'model' | 'error'>>): Promise<AnalysisRecord> {
    return this.mutate((db) => {
      const row = db.rows.find(item => item.id === id)
      if (!row) throw new Error(`分析记录 #${id} 不存在`)
      Object.assign(row, patch, { updatedAt: new Date().toISOString() })
      return structuredClone(row)
    })
  }

  async remove(id: number): Promise<{ id: number; deleted: true }> {
    return this.mutate((db) => {
      const index = db.rows.findIndex(item => item.id === id)
      if (index < 0) throw new Error(`分析记录 #${id} 不存在`)
      db.rows.splice(index, 1)
      return { id, deleted: true as const }
    })
  }

  private async mutate<T>(work: (db: AnalysisDatabase) => T): Promise<T> {
    const task = this.queue.then(async () => {
      const current = this.ensure()
      const draft: AnalysisDatabase = structuredClone(current)
      const result = work(draft)
      if (draft.rows.length > MAX_ROWS) draft.rows.splice(0, draft.rows.length - MAX_ROWS)
      await this.persist(draft)
      this.data = draft
      return result
    })
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  private async persist(db: AnalysisDatabase): Promise<void> {
    const file = analysesFile()
    await writeJsonFile(file, db)
  }
}
