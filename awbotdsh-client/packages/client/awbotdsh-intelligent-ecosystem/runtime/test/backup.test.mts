import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { FileStore } from '../lib/files.js'
import { createBackup, inspectBackup, restoreBackup } from '../lib/backup.js'
import { LocalAuth } from '../lib/local-auth.js'

test('restore validates and stages database and files before replacing originals', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-backup-'))
  const store = new Store(path.join(dir, 'data'))
  const files = await new FileStore(path.join(dir, 'data', 'files'), store).init()
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  const source = path.join(dir, 'source.txt')
  await writeFile(source, 'original')
  const row = await files.importFile(source, 'text/plain')
  const backup = path.join(dir, 'backup.json')
  await createBackup(store, files, backup, 'correct-password')
  assert.equal((await inspectBackup(store, files, backup, 'correct-password')).fileCount, 1)
  await writeFile(await files.pathFor(row.id), 'changed')
  const plan = await restoreBackup(store, files, backup, 'correct-password')
  assert.equal(await readFile(await files.pathFor(row.id), 'utf8'), 'changed')
  assert.equal(await readFile(path.join(plan.fileStaging, row.path), 'utf8'), 'original')
  await assert.rejects(restoreBackup(store, files, backup, 'wrong-password'), /authentication/)
})

test('backup refuses a database whose points balance does not match its ledger', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-backup-ledger-'))
  const store = new Store(path.join(dir, 'data'))
  const files = await new FileStore(path.join(dir, 'data', 'files'), store).init()
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  const owner = new LocalAuth(store).setupOwner({ username: 'owner', password: 'owner-pass-123' })
  store.db.prepare("INSERT INTO world_point_accounts(world_user_id,balance,updated_at) VALUES(?,5,?)").run(owner.id, Date.now())
  await assert.rejects(createBackup(store, files, path.join(dir, 'bad.json'), 'correct-password'), /灵晶账实不符/)
})
