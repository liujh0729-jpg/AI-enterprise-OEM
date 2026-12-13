import { mkdir, rename } from 'node:fs/promises'
import path from 'node:path'
import { resolveWithin } from './files.js'

function yearOf(ts) { return new Date(Number(ts) || Date.now()).getUTCFullYear() }

export class MediaArchive {
  constructor(store, files) {
    this.store = store
    this.files = files
  }
  status() {
    const archived = this.store.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS bytes FROM files WHERE path LIKE 'archive/%'").get()
    const active = this.store.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS bytes FROM files WHERE path NOT LIKE 'archive/%'").get()
    return { archived, active, afterDays: Number(this.store.setting('media_archive_after_days', '180')) || 180 }
  }
  async archive(input = {}) {
    const olderThanDays = Math.max(0, Number(input.olderThanDays ?? this.store.setting('media_archive_after_days', '180')) || 180)
    const year = Number.isInteger(input.year) ? input.year : null
    const cutoff = year ? Date.UTC(year + 1, 0, 1) : Date.now() - olderThanDays * 24 * 60 * 60 * 1000
    const limit = Math.max(1, Math.min(500, Number(input.limit) || 200))
    const rows = this.store.db.prepare("SELECT * FROM files WHERE created_at < ? AND path NOT LIKE 'archive/%' ORDER BY created_at LIMIT ?").all(cutoff, limit)
    const moved = []
    for (const row of rows) {
      const target = `archive/${year || yearOf(row.created_at)}/${row.sha256}`
      const from = await resolveWithin(this.files.root, row.path)
      const to = await resolveWithin(this.files.root, target)
      await mkdir(to.parent, { recursive: true })
      try { await rename(from.target, to.target) } catch { continue }
      this.store.db.prepare('UPDATE files SET path=? WHERE id=?').run(target, row.id)
      moved.push({ id: row.id, path: target, size: row.size })
    }
    return { moved: moved.length, files: moved, cutoff }
  }
  async restore(input = {}) {
    const limit = Math.max(1, Math.min(500, Number(input.limit) || 200))
    const rows = this.store.db.prepare("SELECT * FROM files WHERE path LIKE 'archive/%' ORDER BY created_at LIMIT ?").all(limit)
    const moved = []
    for (const row of rows) {
      const target = `objects/${row.sha256}`
      const from = await resolveWithin(this.files.root, row.path)
      const to = await resolveWithin(this.files.root, target)
      await mkdir(to.parent, { recursive: true })
      try { await rename(from.target, to.target) } catch { continue }
      this.store.db.prepare('UPDATE files SET path=? WHERE id=?').run(target, row.id)
      moved.push({ id: row.id, path: target })
    }
    return { moved: moved.length, files: moved }
  }
}
