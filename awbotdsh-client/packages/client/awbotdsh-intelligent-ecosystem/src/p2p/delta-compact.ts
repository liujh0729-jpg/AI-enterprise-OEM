import { existsSync } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { deltaFileName } from './protocol.ts'
import type { P2PSqlState } from './ports.ts'
import { strOf, text } from './narrow.ts'

/** 压实文件的固定名：引擎按数据集打开它作为 Delta 基线。 */
export const COMPACTED_FILE = 'compacted.sqlite'

/** 压实文件的绝对路径；目录由调用方注入，公共层不读任何业务目录设置。 */
export function compactedPath(dataset: string, deltasDir: () => string): string {
  return join(deltasDir(), dataset, COMPACTED_FILE)
}

export interface CompactOptions {
  /** Delta 目录（业务方注入）。 */
  deltasDir: () => string
  /** 至少积累这么多可合并的 Delta 才压实（默认 50，避免频繁重写）。 */
  keepAfter?: number
}

interface MergedRow {
  op: string
  values: Record<string, unknown>
}

/**
 * 本地 Delta 压实：把 `seq <= applied_seq` 且已连续应用的 Delta 合并成一个基线文件，
 * 让查询期打开的文件数不再随 Delta 数量线性增长。
 *
 * - 按 seq 升序合并，同一 id 后者覆盖前者；最终状态是墓碑则保留墓碑行。
 * - 成功后原 Delta 文件删除，`deltas_seen` 行改为 `status='compacted'`（保留 seq 供定位基线）。
 * - 只合并已应用的部分：未应用的 Delta 原样保留，查询结果不变。
 * @param state - 状态库。
 * @param dataset - 数据集名。
 * @param options - Delta 目录与压实阈值；不满足阈值时不做任何改写。
 * @returns 本次合并的 Delta 数与合并到的最大学号；不满足条件时均为 0。
 */
export async function compactDeltas(
  state: P2PSqlState,
  dataset: string,
  options: CompactOptions,
): Promise<{ compacted: number; seq: number }> {
  const keepAfter = options.keepAfter ?? 50
  const deltasDir = options.deltasDir
  const applied = state.get<{ applied_seq: number }>('SELECT applied_seq FROM dataset_watermark WHERE dataset = ?', dataset)?.applied_seq ?? 0
  if (!applied) return { compacted: 0, seq: 0 }
  const rows = state.all<{ seq: number; path: string }>(
    'SELECT seq, path FROM deltas_seen WHERE dataset = ? AND status = \'held\' AND seq <= ? ORDER BY seq ASC',
    dataset, applied,
  )
  if (rows.length < keepAfter) return { compacted: 0, seq: 0 }

  const { DatabaseSync: Ctor } = await import('node:sqlite')
  const target = compactedPath(dataset, deltasDir)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const merged = new Map<string, MergedRow>()
  const columns = new Set<string>(['id', 'op'])

  const absorb = (db: DatabaseSync): void => {
    if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'delta'").get()) return
    for (const row of db.prepare('SELECT * FROM delta').all() as Array<Record<string, unknown>>) {
      const id = strOf(row.id)
      if (!id) continue
      const values: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(row)) {
        if (key === 'id' || key === 'op') continue
        values[key] = value
        columns.add(key)
      }
      merged.set(id, { op: text(row.op, 'upsert'), values })
    }
  }

  const temp = `${target}.tmp-${process.pid}-${Date.now()}`
  try {
    if (existsSync(target)) {
      const existing = new Ctor(target, { readOnly: true })
      try { absorb(existing) } finally { existing.close() }
    }
    for (const row of rows) {
      const path = row.path || join(deltasDir(), dataset, deltaFileName(row.seq))
      if (!existsSync(path)) continue
      const db = new Ctor(path, { readOnly: true })
      try { absorb(db) } finally { db.close() }
    }
    const columnList = [...columns]
    const out = new Ctor(temp)
    try {
      out.exec(`CREATE TABLE delta (id TEXT PRIMARY KEY${columnList.filter(name => name !== 'id').map(name => `, ${name}`).join('')})`)
      const insert = out.prepare(`INSERT INTO delta (${columnList.join(', ')}) VALUES (${columnList.map(() => '?').join(', ')})`)
      out.exec('BEGIN')
      for (const [id, row] of merged) {
        insert.run(...columnList.map(name => name === 'id' ? id : name === 'op' ? row.op : (row.values[name] ?? null) as never))
      }
      out.exec('COMMIT')
    } finally {
      out.close()
    }
    await rename(temp, target)
    const maxSeq = rows[rows.length - 1]?.seq ?? 0
    state.tx(() => {
      for (const row of rows) state.run("UPDATE deltas_seen SET status = 'compacted', path = '' WHERE dataset = ? AND seq = ?", dataset, row.seq)
    })
    for (const row of rows) await rm(row.path || join(deltasDir(), dataset, deltaFileName(row.seq)), { force: true })
    return { compacted: rows.length, seq: maxSeq }
  } catch (error) {
    // 压实失败不影响查询：保留原 Delta，下一轮再试
    void error
    await rm(temp, { force: true }).catch(() => undefined)
    return { compacted: 0, seq: 0 }
  }
}
