import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, open, rename, stat, lstat, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

export function hashFile(filename) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256'); const stream = createReadStream(filename)
    stream.on('data', (chunk) => hash.update(chunk)); stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

export async function resolveWithin(root, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.includes('\0') || relative.split(/[\\/]/).includes('..')) throw new Error('invalid file path')
  const base = await realpath(root)
  const target = path.resolve(base, relative)
  if (target !== base && !target.startsWith(base + path.sep)) throw new Error('path escapes file root')
  let current = base
  for (const part of relative.split(/[\\/]/).filter(Boolean)) {
    current = path.join(current, part)
    try { if ((await lstat(current)).isSymbolicLink()) throw new Error('symbolic links are not allowed') } catch (e) { if (e.code !== 'ENOENT') throw e }
  }
  return { base, target, parent: path.dirname(target) }
}

export class FileStore {
  constructor(root, db) { this.root = path.resolve(root); this.db = db }
  async init() { await mkdir(this.root, { recursive: true }); return this }
  async importFile(sourcePath, mime = 'application/octet-stream') {
    const sourceLink = await lstat(sourcePath)
    if (sourceLink.isSymbolicLink()) throw new Error('symbolic-link source files are not allowed')
    const sha256 = await hashFile(sourcePath)
    const existing = this.db.db.prepare('SELECT * FROM files WHERE sha256=?').get(sha256)
    if (existing) {
      if (existing.ref_count < 2147483647) this.db.db.prepare('UPDATE files SET ref_count=ref_count+1 WHERE id=?').run(existing.id)
      return { ...existing, ref_count: existing.ref_count + 1 }
    }
    const source = await stat(sourcePath)
    if (!source.isFile()) throw new Error('source must be a regular file')
    if (await realpath(sourcePath) !== sourcePath.replace(/\//g, path.sep)) {
      // A non-canonical input may be a valid direct path; resolveWithin still
      // guards every destination. Reject links detected on any path component.
      let current = path.parse(sourcePath).root
      for (const part of sourcePath.slice(current.length).split(/[\\/]/).filter(Boolean)) {
        current = path.join(current, part)
        try { if ((await lstat(current)).isSymbolicLink()) throw new Error('symbolic-link source paths are not allowed') } catch (e) { if (e.code !== 'ENOENT') throw e }
      }
    }
    const safe = await resolveWithin(this.root, `objects/${sha256}`)
    await mkdir(safe.parent, { recursive: true })
    const temp = path.join(safe.parent, `.${randomUUID()}.tmp`)
    await pipeline(createReadStream(sourcePath), createWriteStream(temp, { flags: 'wx', mode: 0o600 }))
    if (await hashFile(temp) !== sha256) { await rm(temp, { force: true }); throw new Error('file checksum mismatch') }
    await rename(temp, safe.target)
    const row = { id: randomUUID(), path: `objects/${sha256}`, sha256, size: source.size, mime, ref_count: 1, created_at: Date.now() }
    this.db.db.prepare('INSERT INTO files(id,path,sha256,size,mime,ref_count,created_at) VALUES(?,?,?,?,?,?,?)').run(...Object.values(row))
    return row
  }
  async dereference(id) {
    return this.db.transaction(() => {
      const row = this.db.db.prepare('SELECT * FROM files WHERE id=?').get(id)
      if (!row) throw new Error('file not found')
      if (row.ref_count > 1) { this.db.db.prepare('UPDATE files SET ref_count=ref_count-1 WHERE id=?').run(id); return false }
      this.db.db.prepare('DELETE FROM files WHERE id=?').run(id)
      return true
    })
  }
  async remove(id) {
    const row = this.db.db.prepare('SELECT * FROM files WHERE id=?').get(id)
    if (!row) return
    if (await this.dereference(id)) { const safe = await resolveWithin(this.root, row.path); await rm(safe.target, { force: true }) }
  }
  async pathFor(id) { const row = this.db.db.prepare('SELECT path FROM files WHERE id=?').get(id); if (!row) throw new Error('file not found'); return (await resolveWithin(this.root, row.path)).target }
  descriptor(id, download = false) {
    const row = this.db.db.prepare('SELECT * FROM files WHERE id=?').get(id)
    if (!row) throw new Error('file not found')
    const preview = !download && /^(image\/(png|jpeg|gif|webp)|video\/(mp4|webm)|audio\/(mpeg|ogg|wav))$/.test(row.mime)
    return { ...row, inline: preview, disposition: `${preview ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(path.basename(row.path))}` }
  }
}

export function parseRange(value, size) {
  if (!value) return { start: 0, end: size - 1 }
  const m = /^bytes=(\d*)-(\d*)$/.exec(value)
  if (!m || size <= 0) throw new Error('invalid range')
  let start, end
  if (!m[1]) { start = Math.max(0, size - Number(m[2])); end = size - 1 } else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1 }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) throw new Error('range not satisfiable')
  return { start, end }
}
