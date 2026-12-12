import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { DemandRecord, StoreData } from './types.ts'

export function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function pluginRoot(): string {
  // 供需服务已并入小世界：沿用原目录，已有草稿、匹配记录与幂等键不迁移。
  return join(dshHome(), 'awbotdsh-supply')
}

export function storeFile(): string {
  return join(pluginRoot(), 'store.json')
}

function emptyStore(): StoreData {
  return { version: 1, demands: [], idempotency: {} }
}

function recordOf(value: unknown): DemandRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const listingId = typeof row.listingId === 'string' ? row.listingId.trim() : ''
  if (!listingId) return null
  return {
    listingId,
    matchRunId: typeof row.matchRunId === 'string' ? row.matchRunId : '',
    title: typeof row.title === 'string' ? row.title.slice(0, 200) : '',
    subcategoryId: typeof row.subcategoryId === 'string' ? row.subcategoryId : '',
    status: typeof row.status === 'string' ? row.status : 'DRAFT',
    createdAt: typeof row.createdAt === 'string' ? row.createdAt : new Date(0).toISOString(),
    updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : new Date(0).toISOString(),
  }
}

function normalize(raw: unknown): StoreData {
  const store = emptyStore()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return store
  const input = raw as Record<string, unknown>
  const demands = Array.isArray(input.demands) ? input.demands : []
  const seen = new Set<string>()
  for (const item of demands) {
    const record = recordOf(item)
    if (record && !seen.has(record.listingId)) {
      seen.add(record.listingId)
      store.demands.push(record)
    }
  }
  const idem = input.idempotency && typeof input.idempotency === 'object' && !Array.isArray(input.idempotency)
    ? input.idempotency as Record<string, unknown>
    : {}
  for (const [key, value] of Object.entries(idem)) {
    if (typeof value === 'string' && value) store.idempotency[key] = value
  }
  return store
}

/** 本机草稿、匹配记录与幂等键；写操作串行化并原子替换文件。 */
export class SupplyStore {
  private data: StoreData = emptyStore()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: string = storeFile()) {}

  async init(): Promise<void> {
    try {
      this.data = normalize(JSON.parse(await readFile(this.file, 'utf8')))
    } catch {
      this.data = emptyStore()
    }
  }

  snapshot(): StoreData {
    return structuredClone(this.data)
  }

  demands(): DemandRecord[] {
    return [...this.data.demands].sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  }

  findDemand(listingId: string): DemandRecord | undefined {
    return this.data.demands.find(item => item.listingId === listingId)
  }

  async upsertDemand(record: DemandRecord): Promise<void> {
    await this.mutate(() => {
      const index = this.data.demands.findIndex(item => item.listingId === record.listingId)
      if (index >= 0) this.data.demands[index] = record
      else this.data.demands.push(record)
    })
  }

  async patchDemand(listingId: string, patch: Partial<Omit<DemandRecord, 'listingId'>>): Promise<void> {
    await this.mutate(() => {
      const index = this.data.demands.findIndex(item => item.listingId === listingId)
      const current = this.data.demands[index]
      if (!current) return
      this.data.demands[index] = { ...current, ...patch, listingId }
    })
  }

  /** 同一动作复用同一把幂等键，避免外部写重试造成重复发布/匹配。 */
  async idempotencyKey(scope: string, create: () => string): Promise<string> {
    const existing = this.data.idempotency[scope]
    if (existing) return existing
    let key = ''
    await this.mutate(() => {
      key = this.data.idempotency[scope] || create()
      this.data.idempotency[scope] = key
    })
    return key
  }

  private async mutate(work: () => void): Promise<void> {
    const next = this.queue.then(async () => {
      work()
      await this.flush()
    })
    this.queue = next.catch(() => undefined)
    return next
  }

  private async flush(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    const temp = `${this.file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    await writeFile(temp, JSON.stringify(this.data, null, 2) + '\n', { mode: 0o600 })
    try {
      await rename(temp, this.file)
    } catch {
      await rm(this.file, { force: true })
      await rename(temp, this.file)
    }
  }
}
