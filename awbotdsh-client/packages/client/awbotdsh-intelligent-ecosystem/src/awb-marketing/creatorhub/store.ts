/**
 * 自媒体运营的本地存储：一个 JSON 库 + 素材原文件目录，全部落在营销数据目录内。
 *
 * 写入沿用营销库的串行事务与原子落盘；素材文件只保存文件名与相对位置，
 * 对外返回的字段里不出现任何本机绝对路径。
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { pluginRoot } from '../settings.ts'
import { readJsonFile, writeJsonFile } from '../../shared/json-store.ts'
import type { CreatorDatabase, PublishRecord } from './types.ts'

/** 素材原文件目录：营销数据根下的 creatorhub/materials。 */
export function materialRoot (): string {
  return join(pluginRoot(), 'creatorhub', 'materials')
}

/** 本域数据库文件：营销数据根下的 creatorhub.json。 */
export function creatorStoreFile (): string {
  return join(pluginRoot(), 'creatorhub.json')
}

/** 当前 schema 版本：v2 = 素材库 / 内容资产 / 发布台账。 */
export const CREATOR_SCHEMA_VERSION = 2 as const

function emptyDatabase (): CreatorDatabase {
  return {
    version: CREATOR_SCHEMA_VERSION,
    counters: { materials: 0, assets: 0, records: 0 },
    materials: [],
    assets: [],
    records: [],
  }
}

/** 台账行只保留已知字段；旧版本文件或手改过的行缺字段时按默认值补齐。 */
function normalizeRecord (raw: unknown): PublishRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Partial<PublishRecord>
  const id = Math.round(Number(row.id) || 0)
  if (id <= 0) return null
  const status = row.status === 'ready' || row.status === 'published' || row.status === 'archived' ? row.status : 'draft'
  const platform = row.platform && typeof row.platform === 'object' ? row.platform : { code: '', label: '' }
  const now = new Date().toISOString()
  return {
    id,
    title: typeof row.title === 'string' ? row.title : '',
    summary: typeof row.summary === 'string' ? row.summary : '',
    platform: {
      code: typeof platform.code === 'string' ? platform.code : '',
      label: typeof platform.label === 'string' ? platform.label : '',
    },
    status,
    plannedAt: typeof row.plannedAt === 'string' ? row.plannedAt : '',
    url: typeof row.url === 'string' ? row.url : '',
    note: typeof row.note === 'string' ? row.note : '',
    materialId: Math.round(Number(row.materialId) || 0),
    assetId: Math.round(Number(row.assetId) || 0),
    createdAt: typeof row.createdAt === 'string' && row.createdAt ? row.createdAt : now,
    updatedAt: typeof row.updatedAt === 'string' && row.updatedAt ? row.updatedAt : now,
  }
}

/**
 * 读入任意版本的库文件：旧文件（v1，没有台账）照常可读，台账按空表补齐。
 * 损坏或不是对象的输入按空库处理。
 */
function normalize (raw: unknown): CreatorDatabase {
  const base = emptyDatabase()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
  const input = raw as Partial<CreatorDatabase>
  const counters = (input.counters && typeof input.counters === 'object' ? input.counters : {}) as Partial<CreatorDatabase['counters']>
  const records = Array.isArray(input.records)
    ? input.records.map(normalizeRecord).filter((row): row is PublishRecord => row !== null)
    : []
  // 计数器只增不减：旧文件里缺台账计数时，按现存最大 id 补齐，避免新行复用旧 id。
  const maxRecord = records.reduce((max, row) => Math.max(max, row.id), 0)
  return {
    version: CREATOR_SCHEMA_VERSION,
    counters: {
      materials: Math.max(0, Math.round(Number(counters.materials) || 0)),
      assets: Math.max(0, Math.round(Number(counters.assets) || 0)),
      records: Math.max(maxRecord, Math.round(Number(counters.records) || 0)),
    },
    materials: Array.isArray(input.materials) ? input.materials : [],
    assets: Array.isArray(input.assets) ? input.assets : [],
    records,
  }
}

/** 只保留文件名里安全的部分，去掉目录与可疑字符。 */
export function safeFileName (name: string, fallback = 'material'): string {
  const base = basename((name || '').replace(/\\/g, '/')).replace(/[^\w.\-\u4e00-\u9fa5]+/g, '_')
  return base.slice(0, 120) || fallback
}

/**
 * 素材库事务存储：进程内常驻、写操作串行、失败不落盘。
 */
export class CreatorStore {
  private data: CreatorDatabase | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor (private readonly file: string = creatorStoreFile()) {}

  async init (): Promise<void> {
    const raw = await readJsonFile(this.file)
    this.data = raw === null ? emptyDatabase() : normalize(raw)
  }

  snapshot (): CreatorDatabase {
    if (!this.data) throw new Error('自媒体数据库尚未初始化')
    return structuredClone(this.data)
  }

  async mutate<T> (work: (db: CreatorDatabase) => T | Promise<T>): Promise<T> {
    const task = this.queue.then(async () => {
      if (!this.data) throw new Error('自媒体数据库尚未初始化')
      const draft = structuredClone(this.data)
      const result = await work(draft)
      await writeJsonFile(this.file, draft)
      this.data = draft
      return result
    })
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  /** 写入素材原文件；返回保存用的文件名（不含目录）。 */
  async saveFile (id: number, name: string, bytes: Buffer): Promise<string> {
    await mkdir(materialRoot(), { recursive: true, mode: 0o700 })
    const stored = `${id}-${safeFileName(name)}`
    await writeFile(join(materialRoot(), stored), bytes, { mode: 0o600 })
    return stored
  }

  /** 读取素材原文件；缺失时返回 null。 */
  async readFile (id: number, fileName: string): Promise<Buffer | null> {
    try {
      return await readFile(join(materialRoot(), `${id}-${safeFileName(fileName)}`))
    } catch {
      return null
    }
  }

  async removeFile (id: number, fileName: string): Promise<void> {
    await rm(join(materialRoot(), `${id}-${safeFileName(fileName)}`), { force: true })
  }
}

/** 由文件名推断可读的扩展名（不含点）。 */
export function extensionOf (name: string): string {
  return extname(name).replace(/^\./, '').toLowerCase()
}
