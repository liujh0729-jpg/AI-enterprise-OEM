import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, realpath, rm } from 'node:fs/promises'
import path from 'node:path'

const KINDS = ['blog', 'page', 'gallery', 'video']
const VISIBILITIES = ['PUBLIC', 'FOLLOWERS', 'FRIENDS']

function text(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function identifier(value) {
  const result = text(value, 80)
  if (!/^[a-zA-Z0-9_-]+$/.test(result)) throw new Error('invalid identifier')
  return result
}

function visibility(value) {
  const result = text(value, 16).toUpperCase()
  if (!VISIBILITIES.includes(result)) throw new Error('unsupported visibility')
  return result
}

function jsonObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`)
  const encoded = JSON.stringify(value)
  if (encoded.length > 16384) throw new Error(`${label} is too large`)
  return encoded
}

export function createContent(store, input = {}) {
  const kind = text(input.kind, 16).toLowerCase()
  const title = text(input.title, 200)
  const body = input.body === undefined ? '' : typeof input.body === 'string' ? input.body.slice(0, 1_000_000) : null
  if (!KINDS.includes(kind)) throw new Error('unsupported content kind')
  if (!title) throw new Error('title is required')
  if (body === null) throw new Error('body must be a string')
  const now = Date.now()
  const row = {
    id: randomUUID(),
    kind,
    title,
    body,
    visibility: visibility(input.visibility || 'PUBLIC'),
    created_at: now,
    updated_at: now,
  }
  store.db.prepare('INSERT INTO contents(id,kind,title,body,visibility,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(...Object.values(row))
  return row
}

export function updateContent(store, input = {}) {
  const id = identifier(input.id)
  return store.transaction(() => {
    const existing = store.getContent(id)
    if (!existing) throw new Error('content not found')
    const title = input.title === undefined ? existing.title : text(input.title, 200)
    if (!title) throw new Error('title is required')
    const body = input.body === undefined ? existing.body : typeof input.body === 'string' ? input.body.slice(0, 1_000_000) : null
    if (body === null) throw new Error('body must be a string')
    const nextVisibility = input.visibility === undefined ? existing.visibility : visibility(input.visibility)
    store.db.prepare('UPDATE contents SET title=?,body=?,visibility=?,updated_at=? WHERE id=?').run(title, body, nextVisibility, Date.now(), id)
    return store.getContent(id)
  })
}

export async function importAsset(store, files, input = {}) {
  if (typeof input.sourcePath !== 'string' || !input.sourcePath || input.sourcePath.includes('\0')) throw new Error('sourcePath is required')
  const contentId = input.contentId === undefined ? null : identifier(input.contentId)
  if (input.position !== undefined && (!Number.isInteger(input.position) || input.position < 0)) throw new Error('position must be a non-negative integer')
  if (contentId && !store.getContent(contentId)) throw new Error('content not found')
  const row = await files.importFile(path.resolve(input.sourcePath), text(input.mime, 120) || 'application/octet-stream')
  if (contentId) {
    try {
      store.transaction(() => {
        if (!store.getContent(contentId)) throw new Error('content not found')
        store.db.prepare('INSERT INTO content_assets(content_id,file_id,position) VALUES(?,?,?)').run(contentId, row.id, Number.isInteger(input.position) && input.position >= 0 ? input.position : 0)
      })
    } catch (error) {
      await files.remove(row.id)
      throw error
    }
  }
  return { id: row.id, sha256: row.sha256, size: row.size, mime: row.mime, contentId }
}

export function manageChannel(store, input = {}) {
  const action = text(input.action, 24).toLowerCase()
  if (input.position !== undefined && (!Number.isInteger(input.position) || input.position < 0)) throw new Error('position must be a non-negative integer')
  if (action === 'create') {
    const name = text(input.name, 80)
    if (!name) throw new Error('channel name is required')
    const now = Date.now()
    const row = {
      id: randomUUID(), name, icon: text(input.icon, 40) || null,
      position: Number.isInteger(input.position) && input.position >= 0 ? input.position : 0,
      schema_json: jsonObject(input.schema || {}, 'schema'), custom: 1,
    }
    store.db.prepare('INSERT INTO channels(id,name,icon,position,schema_json,custom) VALUES(?,?,?,?,?,?)').run(...Object.values(row))
    return row
  }
  const id = identifier(input.id)
  const existing = store.db.prepare('SELECT * FROM channels WHERE id=?').get(id)
  if (!existing) throw new Error('channel not found')
  if (action === 'update') {
    const name = input.name === undefined ? existing.name : text(input.name, 80)
    if (!name) throw new Error('channel name is required')
    const icon = input.icon === undefined ? existing.icon : text(input.icon, 40) || null
    const position = input.position === undefined ? existing.position : Number.isInteger(input.position) && input.position >= 0 ? input.position : existing.position
    const schema = input.schema === undefined ? existing.schema_json : jsonObject(input.schema, 'schema')
    store.db.prepare('UPDATE channels SET name=?,icon=?,position=?,schema_json=? WHERE id=?').run(name, icon, position, schema, id)
    return store.db.prepare('SELECT * FROM channels WHERE id=?').get(id)
  }
  if (action === 'delete') {
    store.db.prepare('DELETE FROM channels WHERE id=?').run(id)
    return { deleted: true, id }
  }
  if (action === 'entity.create') {
    const data = jsonObject(input.data, 'data')
    const entity = { id: randomUUID(), channel_id: id, data_json: data, created_at: Date.now() }
    store.db.prepare('INSERT INTO channel_entities(id,channel_id,data_json,created_at) VALUES(?,?,?,?)').run(...Object.values(entity))
    return entity
  }
  if (action === 'entity.delete') {
    const entityId = identifier(input.entityId)
    const result = store.db.prepare('DELETE FROM channel_entities WHERE id=? AND channel_id=?').run(entityId, id)
    if (!result.changes) throw new Error('channel entity not found')
    return { deleted: true, id: entityId }
  }
  throw new Error('unsupported channel action')
}

export function listChats(store, input = {}) {
  if (input.threadId !== undefined) {
    const threadId = identifier(input.threadId)
    const thread = store.db.prepare('SELECT * FROM chat_threads WHERE id=?').get(threadId)
    if (!thread) throw new Error('chat thread not found')
    const messages = store.db.prepare('SELECT * FROM chat_messages WHERE thread_id=? ORDER BY created_at DESC LIMIT 200').all(threadId).reverse()
    return {
      thread,
      members: store.db.prepare('SELECT peer_id FROM chat_members WHERE thread_id=? ORDER BY peer_id').all(threadId),
      messages,
    }
  }
  return {
    threads: store.db.prepare(`
      SELECT t.*, COUNT(m.id) AS message_count, MAX(m.created_at) AS last_message_at
      FROM chat_threads t LEFT JOIN chat_messages m ON m.thread_id=t.id
      GROUP BY t.id ORDER BY COALESCE(MAX(m.created_at),t.created_at) DESC LIMIT 50
    `).all(),
  }
}

export async function exportSource(sourceDir, destination) {
  if (typeof destination !== 'string' || !destination || destination.includes('\0')) throw new Error('destination is required')
  const source = await realpath(sourceDir)
  const target = path.resolve(destination)
  const canonicalTarget = path.join(await realpath(path.dirname(target)), path.basename(target))
  const relativeTarget = path.relative(source, canonicalTarget)
  if (!relativeTarget || (!relativeTarget.startsWith(`..${path.sep}`) && relativeTarget !== '..' && !path.isAbsolute(relativeTarget))) throw new Error('destination must be outside the source directory')
  try {
    await lstat(target)
    throw new Error('destination already exists')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  await mkdir(path.dirname(target), { recursive: true })
  await mkdir(target)
  const skipped = new Set(['node_modules', '.git', 'keys', 'data', 'backups', 'logs'])
  async function copyDirectory(from, to) {
    const entries = await readdir(from, { withFileTypes: true })
    for (const entry of entries) {
      if (from === source && (skipped.has(entry.name) || entry.name === '.env' || entry.name.startsWith('.env.'))) continue
      const sourcePath = path.join(from, entry.name)
      const targetPath = path.join(to, entry.name)
      if (entry.isSymbolicLink()) throw new Error('symbolic links are not allowed in source export')
      if (entry.isDirectory()) {
        await mkdir(targetPath)
        await copyDirectory(sourcePath, targetPath)
      } else if (entry.isFile()) {
        await copyFile(sourcePath, targetPath, 1)
      }
    }
  }
  try {
    await copyDirectory(source, target)
  } catch (error) {
    await rm(target, { recursive: true, force: true })
    throw error
  }
  return { destination: target, format: 'directory' }
}
