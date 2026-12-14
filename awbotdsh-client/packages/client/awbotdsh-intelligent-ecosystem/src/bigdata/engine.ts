import type { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { QUERY_LIMITS } from './constants.ts'
import { P2PError } from './errors.ts'
import type { BigdataState } from './state-db.ts'
import type { ShardStore } from './shard-store.ts'
import type { RegistryCache } from './registry.ts'
import type { LocalShard, QueryRequest, QueryResult, QueryRow } from './types.ts'
import { deltasDir } from './settings.ts'
import { compactedPath } from '../p2p/public.ts'

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

interface ShardColumns {
  data: string[]
  delta: string[]
  hasFts: boolean
}

/** SQLite 行是无类型磁盘 JSON 边界：标量转文本，对象等无字符串语义的值按空串处理，避免 [object Object]。 */
function strOf(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

/** 分片内部契约：`data` 明细表 + 可选 `fts` 全文表；Delta 文件用 `delta` 表 + op 列。 */
function columnsOf(db: DatabaseSync, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>
  return rows.map(row => row.name ?? '').filter(name => IDENTIFIER.test(name))
}

function hasTable(db: DatabaseSync, name: string): boolean {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name = ?").get(name)
  return !!row
}

function toJsonValue(value: unknown): unknown {
  if (typeof value === 'bigint') return Number(value)
  if (value instanceof Uint8Array) return undefined
  return value
}

function jsonRow(row: Record<string, unknown>): QueryRow {
  const out: QueryRow = { id: strOf(row.id) }
  for (const [key, value] of Object.entries(row)) {
    if (key === 'id') continue
    const converted = toJsonValue(value)
    if (converted !== undefined) out[key] = converted
  }
  return out
}

/**
 * 本地查询引擎：逐分片只读打开、参数化过滤，再在内存里做 Delta 覆盖与 tombstone 过滤。
 * 不 ATTACH 多库是为了让每个分片保持独立只读句柄，避免跨库 SQL 注入面与锁竞争。
 */
export class QueryEngine {
  constructor(
    private readonly state: BigdataState,
    private readonly store: ShardStore,
    private readonly registry: RegistryCache,
  ) {}

  async query(
    request: QueryRequest,
    options: { maxScan?: number; shardFilter?: (shard: LocalShard) => boolean } = {},
  ): Promise<QueryResult> {
    const dataset = this.registry.dataset(request.dataset)
    if (!dataset || dataset.p2p_status === 'removed') throw new P2PError('P2P_DECLARATION_MISSING', `数据集不存在或已下线：${request.dataset}`)
    const limit = Math.min(QUERY_LIMITS.max, Math.max(QUERY_LIMITS.min, Math.floor(request.limit || QUERY_LIMITS.default)))
    const maxScan = Math.min(QUERY_LIMITS.maxScannedRows, Math.max(limit, options.maxScan ?? QUERY_LIMITS.maxScannedRows))

    const filters: Array<{ key: string; value: string | number }> = []
    let freeText = ''
    for (const [key, value] of Object.entries(request.filters)) {
      // q 是保留的自由词过滤键，不参与字段白名单校验；其它键必须来自 Registry
      if (key === 'q') {
        if (typeof value === 'string') freeText = value.trim().slice(0, 120)
        continue
      }
      const coerced = this.registry.coerceFilter(dataset, key, value)
      if (coerced === null) throw new P2PError('P2P_DECLARATION_MISSING', `筛选字段不在数据集白名单内或取值非法：${key}`)
      filters.push({ key, value: coerced })
    }

    // deprecated 片是被取代的旧 Base：新片未就绪时仍可应答，但结果必须标记 stale，
    // 排序在后让 active 片先占位（同 id 时 active 覆盖旧值）。
    const all = this.store.list(dataset.dataset, ['active', 'deprecated'])
    const allMatching = all
      .filter(shard => !options.shardFilter || options.shardFilter(shard))
      .filter(shard => this.dimensionMatches(shard, dataset.shard_dimensions, filters))
      .sort((a, b) => Number(a.status === 'deprecated') - Number(b.status === 'deprecated'))
    const matching = allMatching.filter(shard => shard.status === 'active')
    // 只有旧片在应答（active 不足）才算陈旧；active 已覆盖时不标记
    const stale = allMatching.some(shard => shard.status === 'deprecated') && matching.length < allMatching.length
    if (!allMatching.length) throw new P2PError('P2P_SHARD_NOT_HELD', `本机未持有 ${dataset.dataset} 的可用分片`)

    const wantedColumns = ['id', ...dataset.columns.map(column => column.key).filter(key => IDENTIFIER.test(key)), 'prov_type', 'prov_ts']
    const base = new Map<string, QueryRow>()
    const order: string[] = []
    let scanned = 0
    let capped = false

    for (const shard of allMatching) {
      if (base.size >= maxScan) {
        capped = true
        break
      }
      let db
      let columns
      try {
        db = await this.store.openReadonly(shard)
        columns = this.columnsFor(db, shard.path)
      } catch (error) {
        // 损坏/被占用的分片不应拖垮整次查询；同步循环会重新复核并降级该片
        void error
        continue
      }
      if (!columns.data.length) continue
      const projected = wantedColumns.filter(column => columns.data.includes(column))
      const { sql, params } = this.buildSelect('data', projected, filters, freeText, columns.hasFts, Math.min(limit * 2, maxScan - base.size))
      let rows: Record<string, unknown>[]
      try {
        rows = db.prepare(sql).all(...params)
      } catch (error) {
        // 单分片 schema 漂移不应拖垮整次查询：跳过并继续其余分片
        void error
        continue
      }
      for (const row of rows) {
        const json = jsonRow(row)
        if (!base.has(json.id)) order.push(json.id)
        base.set(json.id, json)
        scanned += 1
        if (scanned >= maxScan) {
          capped = true
          break
        }
      }
      this.store.touchQueried(shard.shard_id)
    }

    this.applyDeltas(dataset.dataset, base, order, request.filters, maxScan)

    const data = order.slice(0, limit).map(id => base.get(id)).filter((row): row is QueryRow => !!row)
    const total = base.size
    return {
      status: 'ok',
      data,
      total,
      total_capped: capped || total > maxScan,
      served_by: 'local',
      data_version: { delta_seq: this.deltaSeq(dataset.dataset) },
      dataset: dataset.dataset,
      stale,
    }
  }

  private dimensionMatches(shard: LocalShard, dimensions: string[], filters: Array<{ key: string; value: string | number }>): boolean {
    if (!dimensions.includes(shard.dim_key)) return true
    const filter = filters.find(item => item.key === shard.dim_key)
    if (!filter) return true
    return !shard.dim_value || String(filter.value) === shard.dim_value
  }

  private columnsFor(db: DatabaseSync, path: string): ShardColumns {
    return {
      data: existsSync(path) && hasTable(db, 'data') ? columnsOf(db, 'data') : [],
      delta: hasTable(db, 'delta') ? columnsOf(db, 'delta') : [],
      hasFts: hasTable(db, 'fts'),
    }
  }

  /** 只接受 Registry 白名单列名进 SQL；值一律参数绑定。 */
  private buildSelect(
    table: string,
    columns: string[],
    filters: Array<{ key: string; value: string | number }>,
    freeText: string,
    hasFts: boolean,
    limit: number,
  ): { sql: string; params: Array<string | number> } {
    const where: string[] = []
    const params: Array<string | number> = []
    for (const filter of filters) {
      if (!columns.includes(filter.key)) continue
      if (typeof filter.value === 'number') {
        where.push(`${filter.key} = ?`)
        params.push(filter.value)
      } else {
        where.push(`${filter.key} LIKE ?`)
        params.push(`%${filter.value}%`)
      }
    }
    if (freeText) {
      // CJK 在 unicode61 下整段成词，前缀 MATCH 覆盖不到子串；与文本列 LIKE 取并集保证召回
      const conditions: string[] = []
      if (hasFts) {
        conditions.push('id IN (SELECT rowid FROM fts WHERE fts MATCH ?)')
        params.push(freeTextMatch(freeText))
      }
      for (const column of columns) {
        if (column === 'id' || column === 'prov_type' || column === 'prov_ts') continue
        conditions.push(`${column} LIKE ?`)
        params.push(`%${freeText}%`)
      }
      if (conditions.length) where.push(`(${conditions.join(' OR ')})`)
    }
    const list = columns.join(', ')
    const sql = `SELECT ${list} FROM ${table}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} LIMIT ?`
    params.push(limit)
    return { sql, params }
  }

  /**
   * Delta 覆盖：只应用连续序列（`seq == 上一个 + 1`），出现缺口即停止，避免后到的旧值覆盖先到的新值；
   * 同 id upsert 覆盖 Base，墓碑无条件删除（不受查询筛选影响）；
   * 打不开或结构损坏的 Delta 标记为 corrupt 并隔离，由同步循环重新下载，而不是每次查询都静默跳过。
   */
  private applyDeltas(
    dataset: string,
    base: Map<string, QueryRow>,
    order: string[],
    filters: Record<string, unknown>,
    maxScan: number,
  ): void {
    // 压实基线最先应用：它是已应用 Delta 的最终状态
    const compacted = compactedPath(dataset, deltasDir)
    if (existsSync(compacted)) this.applyDeltaFile(compacted, base, order, filters, maxScan)
    const rows = this.state.all<{ seq: number; path: string }>(
      'SELECT seq, path FROM deltas_seen WHERE dataset = ? AND status = ? AND path != ? ORDER BY seq ASC',
      dataset, 'held', '',
    )
    const watermark = this.state.get<{ applied_seq: number }>('SELECT applied_seq FROM dataset_watermark WHERE dataset = ?', dataset)
    let lastSeq = this.floorSeq(dataset, watermark?.applied_seq ?? 0)
    for (const row of rows) {
      const seq = row.seq
      if (seq <= lastSeq) continue
      if (seq !== lastSeq + 1) break
      const path = row.path || join(deltasDir(), dataset, `d${seq}.sqlite`)
      if (!existsSync(path)) break
      try {
        this.applyDeltaFile(path, base, order, filters, maxScan)
        lastSeq = seq
      } catch (error) {
        void error
        this.quarantine(dataset, seq, path)
        break
      }
    }
    if (lastSeq > (watermark?.applied_seq ?? 0)) {
      this.state.run(
        `INSERT INTO dataset_watermark (dataset, registry_version, manifest_version, delta_seq, applied_seq, last_base_revision, updated_at)
         VALUES (?, 0, 0, 0, ?, 0, ?) ON CONFLICT(dataset) DO UPDATE SET applied_seq = MAX(dataset_watermark.applied_seq, excluded.applied_seq), updated_at = excluded.updated_at`,
        dataset, lastSeq, new Date().toISOString(),
      )
    }
  }

  /**
   * 应用单个 Delta 文件：带筛选的 upsert 覆盖 Base，墓碑按 id 无条件删除。
   * 文件打不开或缺少 delta 表时抛出，由调用方决定隔离还是跳过。
   */
  private applyDeltaFile(
    path: string,
    base: Map<string, QueryRow>,
    order: string[],
    filters: Record<string, unknown>,
    maxScan: number,
  ): void {
    // Delta 为不可变小文件，逐次打开即可，避免占用分片句柄额度
    const db = this.store.openFile(path)
    try {
      if (!hasTable(db, 'delta')) throw new Error('delta 表缺失')
      const columns = columnsOf(db, 'delta')
      const projected = ['id', ...columns.filter(column => column !== 'op' && column !== 'id')]
      const { sql, params } = this.buildSelect('delta', projected, this.deltaFilters(columns, filters), '', false, maxScan)
      const deltaRows = db.prepare(sql).all(...params) as Record<string, unknown>[]
      const opColumn = columns.includes('op')
      const opRows = opColumn ? db.prepare('SELECT id, op FROM delta').all() as Array<{ id: string; op: string }> : []
      const tombstones = new Set(opRows.filter(item => item.op === 'tombstone' || item.op === 'delete').map(item => strOf(item.id)))
      for (const deltaRow of deltaRows) {
        const json = jsonRow(deltaRow)
        if (tombstones.has(json.id)) {
          base.delete(json.id)
          continue
        }
        if (!base.has(json.id)) order.push(json.id)
        base.set(json.id, { ...base.get(json.id), ...json })
      }
      // 墓碑独立于筛选执行：被删行即使不含筛选列也必须从结果里消失
      for (const id of tombstones) base.delete(id)
    } finally {
      db.close()
    }
  }

  /**
   * 起始水位：母机压缩/清理过早期 Delta 时没有 seq=1，必须从「最小的已持有 seq - 1」起步，
   * 否则首次同步会永远卡在缺口上。已应用水位更高时以它为准。
   */
  private floorSeq(dataset: string, applied: number): number {
    if (applied > 0) return applied
    const first = this.state.get<{ seq: number }>('SELECT MIN(seq) AS seq FROM deltas_seen WHERE dataset = ? AND status = ?', dataset, 'held')
    const min = first?.seq ?? 0
    return min > 0 ? min - 1 : 0
  }

  /** 坏 Delta：状态记为 corrupt，文件移入隔离目录；查询不再打开它，同步循环据 corrupt 状态重下。 */
  private quarantine(dataset: string, seq: number, path: string): void {
    this.state.run('UPDATE deltas_seen SET status = ?, path = ?, updated_at = ? WHERE dataset = ? AND seq = ?', 'corrupt', '', new Date().toISOString(), dataset, seq)
    try {
      const target = join(deltasDir(), 'quarantine')
      mkdirSync(target, { recursive: true, mode: 0o700 })
      renameSync(path, join(target, `${dataset.replace(/[^A-Za-z0-9_-]/g, '_')}-d${seq}-${Date.now()}.sqlite`))
    } catch (error) {
      // 文件可能已被清理：状态已标记 corrupt，隔离失败不影响重新下载
      void error
    }
  }

  private deltaFilters(columns: string[], filters: Record<string, unknown>): Array<{ key: string; value: string | number }> {
    return Object.entries(filters)
      .filter(([key, value]) => key !== 'q' && columns.includes(key) && (typeof value === 'string' || typeof value === 'number'))
      .map(([key, value]) => ({ key, value: value as string | number }))
  }

  deltaSeq(dataset: string): number {
    return this.state.get<{ delta_seq: number }>('SELECT delta_seq FROM dataset_watermark WHERE dataset = ?', dataset)?.delta_seq ?? 0
  }

}

/** FTS5 查询串：清除语法字符后作为短语查询，兼容 unicode61 与 trigram 分词。 */
export function freeTextMatch(query: string): string {
  const tokens = query.replace(/["'()*:^-]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 8)
  return `"${tokens.map(token => token.slice(0, 40)).join(' ')}"`
}
