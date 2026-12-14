import type { DatabaseSync } from 'node:sqlite'
import { createReadStream } from 'node:fs'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BIGDATA_DEFAULTS, DEPRECATED_GRACE_MS, shardPathOf } from './constants.ts'
import type { LocalShard, ManifestShard } from './types.ts'
import { shardsDir } from './settings.ts'
import { merkleRoot, sha256File, sha256Hex } from '../p2p/public.ts'
import type { BigdataState } from './state-db.ts'

const MAX_OPEN_SHARDS = 6
/** 只读连接缓存：分片不可变，同一 revision 的句柄可安全复用。 */
interface ShardHandle {
  db: DatabaseSync
  shardId: string
  lastUsed: number
}

/** SQLite 行是无类型磁盘 JSON 边界：标量转文本，对象等无字符串语义的值按空串处理，避免 [object Object]。 */
function strOf(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

function toLocalShard(row: Record<string, unknown>): LocalShard {
  /* v8 ignore next 20 -- state.db 列均为 NOT NULL，默认值只防御早期实验库结构；无合法运行路径 */
  const status = strOf(row.status)
  return {
    shard_id: strOf(row.shard_id),
    dataset: strOf(row.dataset),
    dim_key: strOf(row.dim_key),
    dim_value: strOf(row.dim_value),
    dim_hash: strOf(row.dim_hash),
    revision: Number(row.revision ?? 0),
    rows: Number(row.row_count ?? 0),
    bytes: Number(row.bytes ?? 0),
    path: strOf(row.path),
    sqlite_sha256: strOf(row.sqlite_sha256),
    merkle_root: strOf(row.merkle_root),
    piece_size: Number(row.piece_size ?? 1048576),
    piece_count: Number(row.piece_count ?? 0),
    status: status === 'active' ? 'active'
      : status === 'swapping' ? 'swapping'
        : status === 'deprecated' ? 'deprecated' : 'holding',
    declared: Number(row.declared ?? 0),
    last_verified_at: strOf(row.last_verified_at),
    last_queried_at: strOf(row.last_queried_at),
    created_at: strOf(row.created_at),
  }
}

export interface ShardUpsert {
  shard: ManifestShard
  path: string
  status: LocalShard['status']
  declared?: boolean
}

export interface IntegrityReport {
  ok: boolean
  reason: string
  actualSha256: string
}

/**
 * 分片库存：state.db 的 `shards` 表 + 磁盘上不可变的 `shards/{dataset}/{dim_key}/{dim_hash}/r{rev}.sqlite`。
 * 路由、做种、查询引擎和 GC 都只通过这里访问分片文件，避免各处拼接路径。
 */
export class ShardStore {
  private readonly handles = new Map<string, ShardHandle>()
  private opener: ((file: string) => DatabaseSync) | null = null

  private constructor(private readonly state: BigdataState, private readonly root: string, private readonly diskBytes: number) {}

  static async create(
    state: BigdataState,
    root: string = shardsDir(),
    diskBytes: number = BIGDATA_DEFAULTS.diskBytes,
  ): Promise<ShardStore> {
    const { DatabaseSync } = await import('node:sqlite')
    mkdirSync(root, { recursive: true, mode: 0o700 })
    const store = new ShardStore(state, root, diskBytes)
    store.opener = file => new DatabaseSync(file, { readOnly: true, timeout: 1000 })
    return store
  }

  pathOf(input: { dataset: string; dim_key: string; dim_hash: string; revision: number }): string {
    return join(this.root, shardPathOf(input.dataset, input.dim_key, input.dim_hash, input.revision))
  }

  async ensureParent(path: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  }

  /** 下载器写临时文件后调用：校验通过才原子放进正式路径。 */
  async stage(path: string, data: Uint8Array): Promise<string> {
    await this.ensureParent(path)
    const temp = `${path}.part-${process.pid}-${Date.now()}`
    await writeFile(temp, data, { mode: 0o600 })
    await rename(temp, path)
    return path
  }

  exists(shard: { path: string }): boolean {
    return !!shard.path && existsSync(shard.path)
  }

  sizeOnDisk(shard: { path: string }): number {
    if (!this.exists(shard)) return 0
    /* v8 ignore next 8 -- stat 与 existsSync 之间的并发删除由 GC 收敛，单测无法稳定复现 */
    try {
      return statSync(shard.path).size
    } catch (error) {
      // 竞态删除：按 0 计，交由 GC 收敛
      void error
      return 0
    }
  }

  /* ------------------------------------------------------------- 库存读写 */

  upsert(input: ShardUpsert): void {
    const { shard } = input
    const path = input.path
      || this.pathOf({ dataset: shard.dataset, dim_key: shard.dim_key, dim_hash: shard.dim_hash, revision: shard.revision })
    this.state.run(
      `INSERT INTO shards (shard_id, dataset, dim_key, dim_value, dim_hash, revision, row_count, bytes, path, sqlite_sha256, merkle_root, piece_size, piece_count, status, declared, last_verified_at, last_queried_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(shard_id) DO UPDATE SET row_count = excluded.row_count, bytes = excluded.bytes, path = excluded.path,
         sqlite_sha256 = excluded.sqlite_sha256, merkle_root = excluded.merkle_root, piece_size = excluded.piece_size,
         piece_count = excluded.piece_count, status = excluded.status, declared = excluded.declared`,
      shard.shard_id, shard.dataset, shard.dim_key, shard.dim_value, shard.dim_hash, shard.revision, shard.rows, shard.bytes, path,
      shard.sqlite_sha256, shard.merkle_root, shard.piece_size, shard.pieces.length, input.status,
      input.declared === true ? 1 : 0, input.declared === true ? new Date().toISOString() : '', '', shard.created_at || new Date().toISOString(),
    )
  }

  get(shardId: string): LocalShard | null {
    const row = this.state.get<Record<string, unknown>>('SELECT * FROM shards WHERE shard_id = ?', shardId)
    return row ? toLocalShard(row) : null
  }

  list(dataset = '', statuses: LocalShard['status'][] = ['active', 'holding', 'swapping']): LocalShard[] {
    const placeholders = statuses.map(() => '?').join(',')
    const rows = this.state.all<Record<string, unknown>>(
      `SELECT * FROM shards WHERE (? = '' OR dataset = ?) AND status IN (${placeholders}) ORDER BY dataset, dim_key, shard_id`,
      dataset, dataset, ...statuses,
    )
    return rows.map(toLocalShard)
  }

  declaredHolds(): Array<{ shard_id: string; revision: number }> {
    return this.state.all<{ shard_id: string; revision: number }>('SELECT shard_id, revision FROM shards WHERE declared = 1 AND status IN (?, ?) ORDER BY shard_id', 'active', 'holding')
      .map(row => ({ shard_id: row.shard_id, revision: row.revision }))
  }

  setStatus(shardId: string, status: LocalShard['status']): void {
    this.state.run('UPDATE shards SET status = ? WHERE shard_id = ?', status, shardId)
    if (status === 'deprecated') this.releaseHandle(shardId)
  }

  setDeclared(shardId: string, declared: boolean): void {
    // 声明/撤销只改做种意图；完整性时间戳由复核流程维护，撤销声明不等于文件损坏
    this.state.run('UPDATE shards SET declared = ? WHERE shard_id = ?', declared ? 1 : 0, shardId)
  }

  markVerified(shardId: string): void {
    this.state.run('UPDATE shards SET last_verified_at = ? WHERE shard_id = ?', new Date().toISOString(), shardId)
  }

  touchQueried(shardId: string): void {
    this.state.run('UPDATE shards SET last_queried_at = ? WHERE shard_id = ?', new Date().toISOString(), shardId)
  }

  verifyWindowStale(shard: LocalShard, ttlMs: number = BIGDATA_DEFAULTS.integrityTtlMs): boolean {
    if (!shard.last_verified_at) return true
    const age = Date.now() - Date.parse(shard.last_verified_at)
    return !Number.isFinite(age) || age > ttlMs
  }

  /* ------------------------------------------------------------- 完整性 */

  async verifyIntegrity(shard: LocalShard, pieces: string[] = []): Promise<IntegrityReport> {
    if (!this.exists(shard)) return { ok: false, reason: 'missing_file', actualSha256: '' }
    const actual = await sha256File(shard.path)
    if (shard.sqlite_sha256 && actual !== shard.sqlite_sha256) return { ok: false, reason: 'sha256_mismatch', actualSha256: actual }
    if (pieces.length && shard.piece_count !== pieces.length) return { ok: false, reason: 'piece_count_mismatch', actualSha256: actual }
    if (pieces.length) {
      const hashes = await this.pieceHashes(shard)
      if (hashes.some((hash, index) => hash !== (pieces[index] ?? '').toLowerCase())) return { ok: false, reason: 'piece_mismatch', actualSha256: actual }
      if (shard.merkle_root && merkleRoot(hashes) !== shard.merkle_root.toLowerCase()) return { ok: false, reason: 'merkle_mismatch', actualSha256: actual }
    }
    return { ok: true, reason: '', actualSha256: actual }
  }

  /** 逐片流式哈希：只在需要复核时调用，正常查询走 sha256 整片校验的缓存窗口。 */
  async pieceHashes(shard: LocalShard): Promise<string[]> {
    const hashes: string[] = []
    let buffer = Buffer.alloc(0)
    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(shard.path, { highWaterMark: shard.piece_size })
      stream.on('data', (chunk: string | Buffer) => {
        buffer = Buffer.concat([buffer, typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk])
        while (buffer.length >= shard.piece_size) {
          hashes.push(sha256Hex(buffer.subarray(0, shard.piece_size)))
          buffer = buffer.subarray(shard.piece_size)
        }
      })
      stream.on('error', reject)
      stream.on('close', resolve)
    })
    if (buffer.length) hashes.push(sha256Hex(buffer))
    return hashes
  }

  /** 做种出口：按 piece 序号返回切片（可选 Range 截断），并给出该片 sha256。 */
  async readPiece(
    shard: LocalShard,
    piece: number,
    range?: { start: number; end: number },
  ): Promise<{ body: Buffer; sha256: string; total: number } | null> {
    if (!this.exists(shard)) return null
    const start = piece * shard.piece_size
    const handle = await open(shard.path, 'r')
    try {
      const total = (await handle.stat()).size
      if (start >= total) return null
      const wanted = Math.min(shard.piece_size, total - start)
      const buffer = Buffer.alloc(wanted)
      await handle.read(buffer, 0, wanted, start)
      const from = Math.max(0, Math.min(wanted, range?.start ?? 0))
      const to = range?.end === undefined ? wanted : Math.max(from, Math.min(wanted, range.end + 1))
      const body = buffer.subarray(from, to)
      return { body, sha256: sha256Hex(buffer), total }
    } finally {
      await handle.close()
    }
  }

  /* --------------------------------------------------------- 只读连接池 */

  /**
   * 保持原有 async 契约：打开失败一律以 Promise 拒绝抛出，调用方以 await/catch 消费，不产生同步抛。
   * 同步体里没有可等待的 I/O（node:sqlite 只读打开是同步调用），因此直接构造已决 Promise，不再标 async。
   */
  openReadonly(shard: LocalShard): Promise<DatabaseSync> {
    try {
      return Promise.resolve(this.openHandle(shard))
    } catch (error) {
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- 与原 async 包装一致：任何抛出值原样转拒绝，保留错误对象身份
      return Promise.reject(error)
    }
  }

  private openHandle(shard: LocalShard): DatabaseSync {
    const cached = this.handles.get(shard.shard_id)
    if (cached) {
      cached.lastUsed = Date.now()
      return cached.db
    }
    if (!this.opener) throw new Error('分片库存尚未初始化')
    if (!existsSync(shard.path)) throw new Error(`分片文件缺失：${shard.shard_id}`)
    const db = this.opener(shard.path)
    try {
      db.exec('PRAGMA query_only = ON')
      db.exec('PRAGMA busy_timeout = 1000')
      db.exec('PRAGMA cache_size = -4096')
    } catch (error) {
      // 非 SQLite 文件或损坏句柄：立即释放，避免 Windows 下文件被占用
      db.close()
      throw error
    }
    this.handles.set(shard.shard_id, { db, shardId: shard.shard_id, lastUsed: Date.now() })
    this.trimHandles()
    return db
  }

  /** 打开任意只读 sqlite 文件（Delta 等），不进句柄缓存，调用方负责关闭。 */
  openFile(path: string): DatabaseSync {
    if (!this.opener) throw new Error('分片库存尚未初始化')
    return this.opener(path)
  }

  private trimHandles(): void {
    while (this.handles.size > MAX_OPEN_SHARDS) {
      const oldest = [...this.handles.values()].sort((a, b) => a.lastUsed - b.lastUsed)[0]
      if (!oldest) break
      this.releaseHandle(oldest.shardId)
    }
  }

  releaseHandle(shardId: string): void {
    const handle = this.handles.get(shardId)
    if (!handle) return
    this.handles.delete(shardId)
    /* v8 ignore next 7 -- sqlite 句柄被并发查询中断关闭属驱动防御分支，无法稳定复现 */
    try {
      handle.db.close()
    } catch (error) {
      // 句柄可能已被查询中断关闭，忽略即可
      void error
    }
  }

  /* --------------------------------------------------------------- 容量 */

  usedBytes(): number {
    const rows = this.state.all<{ bytes: number }>('SELECT bytes FROM shards WHERE status IN (?, ?, ?)', 'active', 'holding', 'swapping')
    return rows.reduce((sum, row) => sum + (row.bytes || 0), 0)
  }

  freeBytes(): number {
    return Math.max(0, this.diskBytes - this.usedBytes())
  }

  /**
   * 配额回收：优先淘汰「未声明持有 + 最久未查询」。
   * 已声明持有且被 Origin 指派的片不得自动回收，保不住时由调用方走"释放声明"。
   */
  pickEvictions(needBytes: number): { candidates: LocalShard[]; declared: LocalShard[]; available: number } {
    const all = this.list('', ['active', 'holding', 'deprecated'])
    const evictable = all
      .filter(shard => !shard.declared)
      .sort((a, b) => Date.parse(a.last_queried_at || a.created_at) - Date.parse(b.last_queried_at || b.created_at))
    const declared = all.filter(shard => shard.declared)
    let acc = 0
    const candidates: LocalShard[] = []
    for (const shard of evictable) {
      if (acc >= needBytes) break
      candidates.push(shard)
      acc += shard.bytes
    }
    return { candidates, declared, available: acc }
  }

  async drop(shardId: string): Promise<void> {
    const shard = this.get(shardId)
    this.releaseHandle(shardId)
    if (shard?.path) await rm(shard.path, { force: true })
    this.state.run('DELETE FROM shards WHERE shard_id = ?', shardId)
    this.state.run('DELETE FROM download_queue WHERE shard_id = ?', shardId)
    this.state.run('DELETE FROM placements WHERE shard_id = ?', shardId)
  }

  /** 换版/拆分后清理：deprecated 且超过宽限期的片连同文件一起删除。 */
  async gc(now = Date.now()): Promise<string[]> {
    const stale = this.state.all<{ shard_id: string; path: string; created_at: string }>('SELECT shard_id, path, created_at FROM shards WHERE status = ?', 'deprecated')
    const removed: string[] = []
    for (const row of stale) {
      const marked = Date.parse(row.created_at)
      if (Number.isFinite(marked) && now - marked < DEPRECATED_GRACE_MS) continue
      this.releaseHandle(row.shard_id)
      if (row.path) await rm(row.path, { force: true })
      this.state.run('DELETE FROM shards WHERE shard_id = ?', row.shard_id)
      removed.push(row.shard_id)
    }
    return removed
  }

  close(): void {
    for (const shardId of [...this.handles.keys()]) this.releaseHandle(shardId)
  }
}
