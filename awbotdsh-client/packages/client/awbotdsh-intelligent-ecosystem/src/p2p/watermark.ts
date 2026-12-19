import { mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { sha256Hex } from './crypto.ts'
import type { QueryRow } from './protocol.ts'

/**
 * 结果层水印：每次对外应答都在本机 overlay 台账登记「谁、查了什么、命中哪些行」，
 * 并生成可对外的水印码（随响应头返回）。台账用于泄漏追溯，不改写用户数据列。
 * 本机文件直读无法阻止——这一边界在 README 中如实声明，靠台账与水位追溯。
 */
export class Watermarker {
  private db: DatabaseSync | null = null

  constructor(private readonly file: string, private readonly peerId: string) {}

  private async open(): Promise<DatabaseSync> {
    if (this.db) return this.db
    const { DatabaseSync } = await import('node:sqlite')
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(this.file)
    // 初始化失败时关掉已打开句柄再抛出，避免半个连接泄漏（this.db 尚未赋值，close() 管不到）
    try {
      db.exec('PRAGMA journal_mode = WAL')
      db.exec('PRAGMA synchronous = NORMAL')
      db.exec(`CREATE TABLE IF NOT EXISTS wm_served (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        dataset TEXT NOT NULL,
        requester TEXT NOT NULL,
        scene TEXT NOT NULL DEFAULT '',
        filter_hash TEXT NOT NULL,
        row_count INTEGER NOT NULL,
        row_ids TEXT NOT NULL,
        code TEXT NOT NULL,
        served_at TEXT NOT NULL
      )`)
    } catch (error) {
      db.close()
      throw error
    }
    this.db = db
    return db
  }

  /** 水印码：本机身份 + 当次请求的可复算摘要，长度 12，便于肉眼比对。 */
  codeFor(requester: string, dataset: string, filterHash: string, servedAt: string): string {
    return sha256Hex(`${this.peerId}|${requester}|${dataset}|${filterHash}|${servedAt}`).slice(0, 12)
  }

  async record(input: {
    dataset: string
    requester: string
    scene: string
    filters: Record<string, unknown>
    rows: QueryRow[]
    servedAt?: string
  }): Promise<string> {
    const servedAt = input.servedAt ?? new Date().toISOString()
    const filterHash = sha256Hex(JSON.stringify(input.filters)).slice(0, 16)
    const code = this.codeFor(input.requester, input.dataset, filterHash, servedAt)
    const db = await this.open()
    const rowIds = input.rows.slice(0, 500).map(row => row.id)
    db.prepare(
      `INSERT INTO wm_served (dataset, requester, scene, filter_hash, row_count, row_ids, code, served_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(input.dataset, input.requester, input.scene.slice(0, 200), filterHash, input.rows.length, JSON.stringify(rowIds), code, servedAt)
    return code
  }

  /** 回溯：按水印码或请求方查询最近的应答记录。 */
  async traces(input: { code?: string; requester?: string; limit?: number }): Promise<Array<Record<string, unknown>>> {
    const db = await this.open()
    const requested = Number(input.limit ?? 20)
    const limit = Math.min(200, Math.max(1, Number.isFinite(requested) ? Math.floor(requested) : 20))
    if (input.code) return db.prepare('SELECT * FROM wm_served WHERE code = ? ORDER BY id DESC LIMIT ?').all(input.code, limit)
    if (input.requester) return db.prepare('SELECT * FROM wm_served WHERE requester = ? ORDER BY id DESC LIMIT ?').all(input.requester, limit)
    return db.prepare('SELECT * FROM wm_served ORDER BY id DESC LIMIT ?').all(limit)
  }

  /** 退出网络并选择"删除本地分片"时一并清除水印台账。 */
  async purge(): Promise<void> {
    this.db?.close()
    this.db = null
    await rm(this.file, { force: true })
  }

  close(): void {
    this.db?.close()
    this.db = null
  }
}
