import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { FileStore } from '../lib/files.js'
import { createContent, updateContent, importAsset, manageChannel, listChats, exportSource } from '../lib/management.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-management-'))
  const store = new Store(path.join(dir, 'data'))
  const files = await new FileStore(path.join(dir, 'data', 'files'), store).init()
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  return { dir, store, files }
}

test('content, assets, custom channels and chats remain in local storage', async (t) => {
  const { dir, store, files } = await fixture(t)
  const content = createContent(store, { kind: 'blog', title: 'Local post', body: 'Private to this world', visibility: 'FRIENDS' })
  assert.equal(content.kind, 'blog')
  assert.equal(content.visibility, 'FRIENDS')
  assert.equal(updateContent(store, { id: content.id, title: 'Updated' }).title, 'Updated')
  assert.throws(() => createContent(store, { kind: 'unknown', title: 'No' }), /unsupported content kind/)
  assert.throws(() => updateContent(store, { id: content.id, title: '' }), /title is required/)
  assert.throws(() => updateContent(store, { id: content.id, body: 42 }), /body must be a string/)

  const source = path.join(dir, 'asset.txt')
  await writeFile(source, 'local asset')
  const asset = await importAsset(store, files, { sourcePath: source, mime: 'text/plain', contentId: content.id })
  assert.equal(asset.size, 11)
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM content_assets').get().count, 1)
  await assert.rejects(importAsset(store, files, { sourcePath: source, contentId: content.id }), /UNIQUE constraint failed/)
  assert.equal(store.db.prepare('SELECT ref_count FROM files WHERE id=?').get(asset.id).ref_count, 1)

  const channel = manageChannel(store, { action: 'create', name: 'Recipes', icon: 'book', schema: { fields: ['title'] } })
  const entity = manageChannel(store, { action: 'entity.create', id: channel.id, data: { title: 'Soup' } })
  assert.equal(store.channelEntities(channel.id).length, 1)
  assert.equal(manageChannel(store, { action: 'update', id: channel.id, name: 'Local recipes' }).name, 'Local recipes')
  manageChannel(store, { action: 'entity.delete', id: channel.id, entityId: entity.id })
  assert.equal(store.channelEntities(channel.id).length, 0)
  manageChannel(store, { action: 'delete', id: channel.id })
  assert.throws(() => manageChannel(store, { action: 'update', id: channel.id }), /channel not found/)

  const now = Date.now()
  store.db.prepare('INSERT INTO chat_threads(id,kind,created_at) VALUES(?,?,?)').run('thread', 'GROUP', now)
  store.db.prepare('INSERT INTO chat_members(thread_id,peer_id) VALUES(?,?)').run('thread', 'peer')
  const insert = store.db.prepare('INSERT INTO chat_messages(id,thread_id,sender,body,created_at) VALUES(?,?,?,?,?)')
  for (let index = 0; index < 205; index++) insert.run(`message-${index}`, 'thread', 'peer', `Message ${index}`, now + index)
  const chat = listChats(store, { threadId: 'thread' })
  assert.equal(chat.messages.length, 200)
  assert.equal(chat.messages[0].body, 'Message 5')
  assert.equal(chat.members[0].peer_id, 'peer')
  assert.equal(listChats(store).threads[0].message_count, 205)
})

test('source export creates a new directory and excludes secrets and dependencies', async (t) => {
  const { dir } = await fixture(t)
  const source = path.join(dir, 'source')
  const destination = path.join(dir, 'exported')
  await import('node:fs/promises').then(({ mkdir }) => mkdir(path.join(source, 'lib'), { recursive: true }))
  await writeFile(path.join(source, 'lib', 'index.js'), 'export me')
  await writeFile(path.join(source, '.env'), 'secret')
  await import('node:fs/promises').then(({ mkdir }) => mkdir(path.join(source, 'node_modules')))
  await writeFile(path.join(source, 'node_modules', 'dependency.js'), 'excluded')
  const result = await exportSource(source, destination)
  assert.equal(result.format, 'directory')
  assert.equal(await readFile(path.join(destination, 'lib', 'index.js'), 'utf8'), 'export me')
  await assert.rejects(readFile(path.join(destination, '.env')), { code: 'ENOENT' })
  await assert.rejects(readFile(path.join(destination, 'node_modules', 'dependency.js')), { code: 'ENOENT' })
  await assert.rejects(exportSource(source, destination), /destination already exists/)
  await assert.rejects(exportSource(source, path.join(source, 'nested')), /outside the source directory/)
})
