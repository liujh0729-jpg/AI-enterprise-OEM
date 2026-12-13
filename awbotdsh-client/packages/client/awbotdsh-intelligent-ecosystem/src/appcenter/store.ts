/**
 * 应用安装台账（设计文档 §17.3「更新与回滚」、§17.5「已安装应用保留」）。
 *
 * 一个世界一份 JSON 台账，目录由调用方注入；写入走临时文件 + 改名，权限 0600。
 * 台账只记录安装事实（版本、哈希、运行时、来源仓库），不存应用数据本身。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/appcenter/store
 */
import { join } from 'node:path'
import { AppCenterError, normalizeSha256, runtimeLevelOf, type RuntimeLevel } from './manifest.ts'
import { readJsonFile, writeJsonFile } from '../shared/json-store.ts'

/** 台账中的一条安装记录。 */
export interface InstalledApp {
  appId: string
  version: string
  sha256: string
  runtime: RuntimeLevel
  installedAt: string
  /** 来源仓库 `owner/repo`（可带 `#tag`），用于展示与冲突提示。 */
  sourceRepo: string
  /** 安装包字节数，便于诊断与配额统计。 */
  size?: number | undefined
  /** 包内入口相对路径。 */
  entry?: string | undefined
  /** G2 原生插件的 npm 包名。 */
  packageName?: string | undefined
}

interface LedgerFile {
  schema: 1
  apps: InstalledApp[]
}

const APP_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

function normalizeRecord(raw: unknown): InstalledApp | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const appId = typeof record.appId === 'string' && APP_ID_PATTERN.test(record.appId) ? record.appId : null
  const version = typeof record.version === 'string' && VERSION_PATTERN.test(record.version) ? record.version : null
  const sha256 = normalizeSha256(record.sha256)
  const runtime = runtimeLevelOf(record.runtime)
  const installedAt = typeof record.installedAt === 'string' && !Number.isNaN(Date.parse(record.installedAt)) ? record.installedAt : null
  const sourceRepo = typeof record.sourceRepo === 'string' ? record.sourceRepo : ''
  if (!appId || !version || !sha256 || !runtime || !installedAt) return null
  return {
    appId,
    version,
    sha256,
    runtime,
    installedAt,
    sourceRepo,
    size: typeof record.size === 'number' && Number.isInteger(record.size) && record.size >= 0 ? record.size : undefined,
    entry: typeof record.entry === 'string' ? record.entry : undefined,
    packageName: typeof record.packageName === 'string' ? record.packageName : undefined,
  }
}

/**
 * 安装台账。构造后调用 {@link init} 载入；单条坏记录会被丢弃而不是让整份台账失效。
 * 所有写操作串行执行，避免并发 upsert 互相覆盖。
 */
export class AppCenterStore {
  private apps = new Map<string, InstalledApp>()
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly dir: string) {}

  /** 台账文件路径（`<dir>/installed.json`）。 */
  get file(): string {
    return join(this.dir, 'installed.json')
  }

  /** 载入台账；文件缺失或整体损坏时视为空台账。 */
  async init(): Promise<void> {
    const raw = await readJsonFile(this.file)
    this.apps.clear()
    if (typeof raw !== 'object' || raw === null) return
    const record = raw as Partial<LedgerFile>
    if (record.schema !== 1 || !Array.isArray(record.apps)) return
    for (const item of record.apps) {
      const normalized = normalizeRecord(item)
      if (normalized) this.apps.set(normalized.appId, normalized)
    }
  }

  /** 当前台账快照，按 appId 排序；返回副本，调用方修改不影响台账。 */
  list(): InstalledApp[] {
    return [...this.apps.values()]
      .sort((left, right) => left.appId.localeCompare(right.appId))
      .map(app => ({ ...app }))
  }

  /** 读取单个应用。 */
  get(appId: string): InstalledApp | null {
    const app = this.apps.get(appId)
    return app ? { ...app } : null
  }

  /** 写入或更新一条安装记录（同 appId 覆盖，用于「保留上一版本」之外的当前版本事实）。 */
  async upsert(app: InstalledApp): Promise<InstalledApp> {
    const normalized = normalizeRecord(app)
    if (!normalized) {
      throw new AppCenterError('ledger.invalid-entry', '安装记录缺少合法字段：appId/version/sha256/runtime/installedAt')
    }
    return this.mutate(() => {
      this.apps.set(normalized.appId, normalized)
      return normalized
    })
  }

  /** 删除一条记录；不存在时返回 false。 */
  async remove(appId: string): Promise<boolean> {
    return this.mutate(() => this.apps.delete(appId))
  }

  private async mutate<T>(change: () => T): Promise<T> {
    const run = this.queue.then(async () => {
      const result = change()
      await this.persist()
      return result
    })
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  private async persist(): Promise<void> {
    const ledger: LedgerFile = { schema: 1, apps: this.list() }
    await writeJsonFile(this.file, ledger)
  }
}
