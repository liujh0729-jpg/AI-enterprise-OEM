import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'
import { BIGDATA_APPLICATION_ID, BIGDATA_SCHEMA_VERSION } from './constants.ts'
import { stateDbFile } from './settings.ts'

export type SqlValue = null | number | bigint | string | Uint8Array
export type SqlRow = Record<string, unknown>

/** sqlite 绑定不接受 undefined/boolean，这里统一收口；对象序列化为 JSON 文本。 */
function bind(values: unknown[]): SqlValue[] {
  return values.map((value) => {
    if (value === undefined || value === null) return null
    if (typeof value === 'boolean') return value ? 1 : 0
    if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'string') return value
    if (value instanceof Uint8Array) return value
    return JSON.stringify(value)
  })
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS license (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS shards (
  shard_id TEXT PRIMARY KEY,
  dataset TEXT NOT NULL,
  dim_key TEXT NOT NULL,
  dim_value TEXT NOT NULL DEFAULT '',
  dim_hash TEXT NOT NULL,
  revision INTEGER NOT NULL,
  row_count INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  path TEXT NOT NULL,
  sqlite_sha256 TEXT NOT NULL,
  merkle_root TEXT NOT NULL DEFAULT '',
  piece_size INTEGER NOT NULL DEFAULT 1048576,
  piece_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  declared INTEGER NOT NULL DEFAULT 0,
  last_verified_at TEXT NOT NULL DEFAULT '',
  last_queried_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shards_dataset ON shards (dataset, status);
CREATE TABLE IF NOT EXISTS dataset_watermark (
  dataset TEXT PRIMARY KEY,
  registry_version INTEGER NOT NULL DEFAULT 0,
  manifest_version INTEGER NOT NULL DEFAULT 0,
  delta_seq INTEGER NOT NULL DEFAULT 0,
  last_base_revision INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS deltas_seen (
  dataset TEXT NOT NULL,
  seq INTEGER NOT NULL,
  delta_id TEXT NOT NULL,
  sha256 TEXT NOT NULL DEFAULT '',
  row_count INTEGER NOT NULL DEFAULT 0,
  path TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'held',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (dataset, seq)
);
CREATE TABLE IF NOT EXISTS download_queue (
  shard_id TEXT PRIMARY KEY,
  dataset TEXT NOT NULL,
  revision INTEGER NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0,
  piece_bitmap BLOB,
  piece_count INTEGER NOT NULL DEFAULT 0,
  next_piece INTEGER NOT NULL DEFAULT 0,
  sources TEXT NOT NULL DEFAULT '[]',
  priority INTEGER NOT NULL DEFAULT 100,
  state TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS peers_cache (
  peer_id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL DEFAULT '',
  health INTEGER NOT NULL DEFAULT 50,
  last_seen TEXT NOT NULL,
  queryable INTEGER NOT NULL DEFAULT 0,
  relay_only INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS placements (
  shard_id TEXT NOT NULL,
  peer_id TEXT NOT NULL,
  health INTEGER NOT NULL DEFAULT 50,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (shard_id, peer_id)
);
CREATE TABLE IF NOT EXISTS revocations (
  peer_id TEXT PRIMARY KEY,
  seen_at TEXT NOT NULL,
  revocation_seq INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS delta_failures (
  dataset TEXT NOT NULL,
  seq INTEGER NOT NULL,
  error TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (dataset, seq)
);
CREATE TABLE IF NOT EXISTS bad_sources (
  shard_id TEXT NOT NULL,
  source TEXT NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (shard_id, source)
);
CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  dataset TEXT NOT NULL,
  op TEXT NOT NULL,
  natural_key TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL,
  provenance_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  sent_at TEXT NOT NULL DEFAULT '',
  next_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS ingest_receipts (
  event_id TEXT PRIMARY KEY,
  accepted INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  received_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dataset_owner (
  dataset TEXT PRIMARY KEY,
  owner_node TEXT NOT NULL DEFAULT '',
  owner_endpoint TEXT NOT NULL DEFAULT '',
  epoch INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
-- 知识包导入记录：客户端发起的导入交付（pack/revision/目标库/条目数/结果）
CREATE TABLE IF NOT EXISTS import_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pack_id TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  target_kb TEXT NOT NULL DEFAULT '',
  entries INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stats (
  day TEXT PRIMARY KEY,
  served_q INTEGER NOT NULL DEFAULT 0,
  sent_bytes INTEGER NOT NULL DEFAULT 0,
  recv_bytes INTEGER NOT NULL DEFAULT 0,
  challenges_ok INTEGER NOT NULL DEFAULT 0,
  challenges_fail INTEGER NOT NULL DEFAULT 0,
  online_s INTEGER NOT NULL DEFAULT 0,
  denials_no_license INTEGER NOT NULL DEFAULT 0,
  denials_quota INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS challenges (
  shard_id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL DEFAULT 0,
  passed INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  answered_at TEXT NOT NULL DEFAULT ''
);
`

export interface DailyStatsRow {
  day: string
  served_q: number
  sent_bytes: number
  recv_bytes: number
  challenges_ok: number
  challenges_fail: number
  online_s: number
  denials_no_license: number
  denials_quota: number
}

function emptyStats(day: string): DailyStatsRow {
  return {
    day,
    served_q: 0,
    sent_bytes: 0,
    recv_bytes: 0,
    challenges_ok: 0,
    challenges_fail: 0,
    online_s: 0,
    denials_no_license: 0,
    denials_quota: 0,
  }
}

const STAT_COLUMNS = [
  'served_q', 'sent_bytes', 'recv_bytes', 'challenges_ok', 'challenges_fail', 'online_s', 'denials_no_license', 'denials_quota',
] as const

/**
 * 大数据状态库：`$DSH_HOME/awbotdsh-intelligent-work/bigdata/state.db`。
 * 只承载库存、水位、队列、台账与统计；业务明细在不可变分片文件里，不进这个库。
 */
export class BigdataState {
  private readonly statements = new Map<string, StatementSync>()
  private closed = false

  private constructor(readonly file: string, private readonly db: DatabaseSync) {}

  /** 动态导入 node:sqlite（与 knowledge 插件同一做法），并以 0600 建库。 */
  static async open(file: string = stateDbFile()): Promise<BigdataState> {
    const { DatabaseSync: Ctor } = await import('node:sqlite')
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    try {
      closeSync(openSync(file, 'wx', 0o600))
    } catch (error) {
      // 文件已存在：沿用既有库，权限保持原状，后续 PRAGMA 校验负责拒绝外来库
      void error
    }
    const state = new BigdataState(file, new Ctor(file))
    try {
      state.init()
    } catch (error) {
      // 初始化失败（外来库/版本过高）必须释放句柄，避免文件被长期占用
      state.close()
      throw error
    }
    return state
  }

  get ready(): boolean {
    return !this.closed
  }

  /** PRAGMA + 迁移；应用标识不匹配直接拒绝，避免误写他人库。 */
  init(): void {
    const app = this.get<{ application_id: number }>('PRAGMA application_id')?.application_id ?? 0
    const version = this.get<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0
    if (app !== 0 && app !== BIGDATA_APPLICATION_ID) throw new Error('状态库不属于智慧分析大数据模块，已拒绝打开')
    if (version > BIGDATA_SCHEMA_VERSION) throw new Error(`状态库版本 ${version} 高于当前插件支持的 ${BIGDATA_SCHEMA_VERSION}`)
    this.exec('PRAGMA journal_mode = WAL')
    this.exec('PRAGMA synchronous = NORMAL')
    this.exec('PRAGMA foreign_keys = ON')
    this.exec('PRAGMA busy_timeout = 3000')
    this.exec('PRAGMA cache_size = -8192')
    this.exec(SCHEMA_SQL)
    this.migrateColumns()
    this.exec(`PRAGMA application_id = ${BIGDATA_APPLICATION_ID}`)
    this.exec(`PRAGMA user_version = ${BIGDATA_SCHEMA_VERSION}`)
  }

  /**
   * 既有库按需补列：`CREATE TABLE IF NOT EXISTS` 不会给旧表加列。
   * 只做加列（旧代码可忽略新列），不删不改，保证回滚旧版本仍能打开。
   */
  private migrateColumns(): void {
    const ensure = (table: string, column: string, definition: string): void => {
      const columns = this.all<{ name: string }>(`PRAGMA table_info(${table})`).map(row => row.name)
      if (!columns.includes(column)) this.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
    }
    ensure('deltas_seen', 'applied_at', "TEXT NOT NULL DEFAULT ''")
    ensure('delta_failures', 'attempt', 'INTEGER NOT NULL DEFAULT 0')
    ensure('delta_failures', 'next_at', "TEXT NOT NULL DEFAULT ''")
    ensure('dataset_watermark', 'applied_seq', 'INTEGER NOT NULL DEFAULT 0')
    ensure('inbox', 'next_at', "TEXT NOT NULL DEFAULT ''")
  }

  exec(sql: string): void {
    this.db.exec(sql)
  }

  run(sql: string, ...values: unknown[]): void {
    this.statement(sql).run(...bind(values))
  }

  // 磁盘行的列类型由调用方按建表语句声明，泛型只出现在返回值上，无法在不改所有调用点的前提下消掉
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- SQLite 磁盘行的列布局只有调用方知道，泛型是唯一的类型来源
  get<T extends object>(sql: string, ...values: unknown[]): T | null {
    const row = this.statement(sql).get(...bind(values))
    return row ? row as T : null
  }

  all<T extends object>(sql: string, ...values: unknown[]): T[] {
    return this.statement(sql).all(...bind(values)) as T[]
  }

  /** 同步事务：JS 单线程保证不与其它事务交错；异常一律回滚后原样抛出。 */
  tx<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch (rollbackError) {
        // 回滚失败意味着连接已失效，抛出原始错误更有助于定位
        void rollbackError
      }
      throw error
    }
  }

  statement(sql: string): StatementSync {
    const cached = this.statements.get(sql)
    if (cached) return cached
    const prepared = this.db.prepare(sql)
    this.statements.set(sql, prepared)
    return prepared
  }

  /* ------------------------------------------------------------ license */

  licenseValues(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const row of this.all<{ key: string; value: string }>('SELECT key, value FROM license')) out[row.key] = row.value
    return out
  }

  licenseValue(key: string): string {
    return this.get<{ value: string }>('SELECT value FROM license WHERE key = ?', key)?.value ?? ''
  }

  setLicense(key: string, value: string): void {
    this.run(
      `INSERT INTO license (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      key, value, new Date().toISOString(),
    )
  }

  removeLicense(keys: string[]): void {
    for (const key of keys) this.run('DELETE FROM license WHERE key = ?', key)
  }

  metaValue(key: string): string {
    return this.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)?.value ?? ''
  }

  setMeta(key: string, value: string): void {
    this.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value)
  }

  /* ---------------------------------------------------------------- stats */

  todayStats(): DailyStatsRow {
    const day = new Date().toISOString().slice(0, 10)
    return this.get<DailyStatsRow>('SELECT * FROM stats WHERE day = ?', day) ?? emptyStats(day)
  }

  /** 以增量累加口径记账；负增量用于回滚误记。 */
  bumpStats(patch: Partial<Record<(typeof STAT_COLUMNS)[number], number>>): void {
    const day = new Date().toISOString().slice(0, 10)
    this.tx(() => {
      const row = this.get<DailyStatsRow>('SELECT * FROM stats WHERE day = ?', day) ?? emptyStats(day)
      for (const column of STAT_COLUMNS) {
        const delta = patch[column]
        if (typeof delta !== 'number' || !Number.isFinite(delta)) continue
        row[column] = Math.max(0, Math.floor((row[column] || 0) + delta))
      }
      this.run(
        `INSERT INTO stats (day, served_q, sent_bytes, recv_bytes, challenges_ok, challenges_fail, online_s, denials_no_license, denials_quota)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(day) DO UPDATE SET served_q = excluded.served_q, sent_bytes = excluded.sent_bytes, recv_bytes = excluded.recv_bytes,
           challenges_ok = excluded.challenges_ok, challenges_fail = excluded.challenges_fail, online_s = excluded.online_s,
           denials_no_license = excluded.denials_no_license, denials_quota = excluded.denials_quota`,
        day,
        row.served_q,
        row.sent_bytes,
        row.recv_bytes,
        row.challenges_ok,
        row.challenges_fail,
        row.online_s,
        row.denials_no_license,
        row.denials_quota,
      )
    })
  }

  statsSince(day: string, limit: number): DailyStatsRow[] {
    return this.all<DailyStatsRow>('SELECT * FROM stats WHERE day >= ? ORDER BY day DESC LIMIT ?', day, Math.max(1, limit))
  }

  /** 保留最近 N 天服务统计，避免长期运行后状态库无界增长。 */
  pruneStats(keepDays: number): number {
    const cutoff = new Date(Date.now() - Math.max(1, keepDays) * 86400_000).toISOString().slice(0, 10)
    const before = this.all<{ n: number }>('SELECT COUNT(*) AS n FROM stats WHERE day < ?', cutoff)[0]?.n ?? 0
    this.run('DELETE FROM stats WHERE day < ?', cutoff)
    return before
  }

  checkpoint(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch (error) {
      // 检查点失败不影响后续读写，WAL 会在下次打开时自动恢复
      void error
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.statements.clear()
    this.checkpoint()
    this.db.close()
  }
}
