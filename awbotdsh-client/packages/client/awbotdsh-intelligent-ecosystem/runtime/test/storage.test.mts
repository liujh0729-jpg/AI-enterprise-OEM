import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, symlink, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { FileStore, resolveWithin, parseRange, hashFile } from '../lib/files.js'
import { createBackup, inspectBackup } from '../lib/backup.js'
import { createViewer } from '../web/live.ts'

async function fixture(t) { const dir = await mkdtemp(path.join(tmpdir(),'small-world-')); const store = new Store(path.join(dir,'data')); const files = await new FileStore(path.join(dir,'data','files'),store).init(); t.after(async () => { store.close(); await rm(dir,{recursive:true,force:true}) }); return {dir,store,files} }
test('SQLite migration, WAL, transaction rollback and integrity', async (t) => {
  const {store} = await fixture(t)
  assert.ok(Number(store.get('schema_version')) >= 11); assert.match(store.dbPath,/world\.sqlite$/)
  assert.ok(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='world_users'").get())
  assert.ok(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='world_point_ledger'").get())
  assert.ok(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='dht_records'").get())
  assert.ok(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='companion_personas'").get())
  assert.ok(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='content_reactions'").get())
  assert.equal(store.db.prepare('PRAGMA journal_mode').get().journal_mode,'wal')
  assert.equal(store.db.prepare('PRAGMA foreign_keys').get().foreign_keys,1)
  assert.throws(() => store.transaction(() => { store.set('test','x'); throw new Error('fail') }), /fail/)
  assert.equal(store.get('test'),null); assert.equal(store.integrity(),true)

})
test('files deduplicate by SHA256 and use reference counts', async (t) => {
  const {dir,files,store} = await fixture(t)
  const source = path.join(dir,'input.txt'); await writeFile(source,'same content')
  const a = await files.importFile(source,'text/plain'), b = await files.importFile(source,'text/plain')
  assert.equal(a.id,b.id); assert.equal(b.ref_count,2)
  assert.equal(await hashFile(await files.pathFor(a.id)), await hashFile(source))
  await files.remove(a.id); assert.equal(store.db.prepare('SELECT ref_count FROM files WHERE id=?').get(a.id).ref_count,1)
  await files.remove(b.id); assert.equal(store.db.prepare('SELECT * FROM files WHERE id=?').get(a.id),undefined)

})
test('path traversal and symlink escapes rejected', async (t) => {
  const {dir,files} = await fixture(t); const outside = path.join(dir,'outside'); await mkdir(outside); await writeFile(path.join(outside,'secret'),'x')
  await assert.rejects(resolveWithin(files.root,'../outside/secret'), /invalid|escapes/)
  const linked = await symlink(outside,path.join(files.root,'link')).then(() => true).catch(() => false)
  if (linked) await assert.rejects(files.importFile(path.join(files.root,'link','secret')), /symbolic|invalid|source/)
})
test('single and suffix byte ranges', () => {
  assert.deepEqual(parseRange('bytes=2-5',10),{start:2,end:5})
  assert.deepEqual(parseRange('bytes=-3',10),{start:7,end:9})
  assert.throws(() => parseRange('bytes=11-',10), /range/)
  assert.throws(() => parseRange('bytes=5-2',10), /range/)
})
test('encrypted backup authenticates and excludes secrets', async (t) => {
  const {dir,files,store} = await fixture(t); const source = path.join(dir,'input'); await writeFile(source,'business'); await files.importFile(source,'text/plain')
  const dest = path.join(dir,'backup.aes')
  await createBackup(store,files,dest,'correct horse battery')
  const text = await (await import('node:fs/promises')).readFile(dest,'utf8')
  assert.ok(!text.includes('business')); assert.ok(!text.includes('control-session'))
  const info = await inspectBackup(store,files,dest,'correct horse battery'); assert.equal(info.fileCount,1)
  await assert.rejects(inspectBackup(store,files,dest,'wrong password'), /authentication/)

})
test('browser viewer has no capture and fails honestly without mailbox', () => {
  assert.equal(createViewer({}).supported,false)
  assert.equal(createViewer({mailbox:{receive(){}},RTCPeerConnection:class {addTransceiver(){}}}).supported,true)
})
