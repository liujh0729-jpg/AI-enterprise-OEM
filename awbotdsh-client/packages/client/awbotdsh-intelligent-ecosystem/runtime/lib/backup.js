import { createHash, randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile, rename } from 'node:fs/promises'
import path from 'node:path'
import { resolveWithin } from './files.js'

function encrypt(body, password) {
  const salt = randomBytes(16), iv = randomBytes(12)
  const key = scryptSync(password, salt, 32)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(body), cipher.final()])
  return { format: 'awbot-small-world-backup', version: 1, cipher: 'aes-256-gcm', salt: salt.toString('hex'), iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), ciphertext: ciphertext.toString('base64') }
}

function decrypt(envelope, password) {
  if (envelope.format !== 'awbot-small-world-backup' || envelope.version !== 1 || envelope.cipher !== 'aes-256-gcm') throw new Error('unsupported backup')
  const key = scryptSync(password, Buffer.from(envelope.salt, 'hex'), 32)
  const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'hex'))
  cipher.setAuthTag(Buffer.from(envelope.tag, 'hex'))
  try { return Buffer.concat([cipher.update(Buffer.from(envelope.ciphertext, 'base64')), cipher.final()]) } catch { throw new Error('backup authentication failed') }
}

async function readBody(filename, password) {
  const body = JSON.parse(decrypt(JSON.parse(await readFile(filename, 'utf8')), password).toString('utf8'))
  if (body.version !== 1 || typeof body.db !== 'string' || !Array.isArray(body.files)) throw new Error('invalid backup body')
  return body
}

function verifyLedger(db) {
  for (const account of db.prepare('SELECT world_user_id,balance FROM world_point_accounts').all()) {
    const sum = Number(db.prepare('SELECT COALESCE(SUM(delta),0) AS n FROM world_point_ledger WHERE world_user_id=?').get(account.world_user_id).n) || 0
    if (sum !== Number(account.balance)) throw new Error(`灵晶账实不符：${account.world_user_id} 余额 ${account.balance}，流水合计 ${sum}`)
  }
  return true
}

export async function createBackup(store, files, destination, password) {
  if (typeof password !== 'string' || password.length < 10) throw new Error('backup password must contain at least 10 characters')
  verifyLedger(store.db)
  const tmp = path.join(store.dataDir, 'backups', `.backup-${Date.now()}.sqlite`)
  await mkdir(path.dirname(tmp), { recursive: true })
  store.snapshot(tmp)
  const fileManifest = []
  for (const row of store.db.prepare('SELECT id,path,sha256,size FROM files').all()) {
    const data = await readFile(await files.pathFor(row.id))
    if (createHash('sha256').update(data).digest('hex') !== row.sha256) throw new Error('file checksum mismatch')
    fileManifest.push({ id: row.id, path: row.path, sha256: row.sha256, size: row.size, data: data.toString('base64') })
  }
  const plain = Buffer.from(JSON.stringify({ version: 1, schema: store.get('schema_version'), worldId: store.get('world_id'), createdAt: Date.now(), db: (await readFile(tmp)).toString('base64'), files: fileManifest }))
  await writeFile(destination, JSON.stringify(encrypt(plain, password)), { mode: 0o600 })
  return { destination, bytes: (await readFile(destination)).length }
}

export async function inspectBackup(store, files, filename, password) {
  const body = await readBody(filename, password)
  for (const row of body.files) if (!/^objects\/[a-f0-9]{64}$/.test(row.path) || row.sha256 !== path.basename(row.path) || createHash('sha256').update(Buffer.from(row.data, 'base64')).digest('hex') !== row.sha256) throw new Error('invalid backup file')
  return { schema: body.schema, worldId: body.worldId, fileCount: body.files.length, createdAt: body.createdAt }
}

export async function restoreBackup(store, files, filename, password) {
  const body = await readBody(filename, password)
  for (const row of body.files) {
    if (!/^objects\/[a-f0-9]{64}$/.test(row.path) || row.sha256 !== path.basename(row.path) || createHash('sha256').update(Buffer.from(row.data, 'base64')).digest('hex') !== row.sha256) throw new Error('invalid backup file')
    await resolveWithin(files.root, row.path)
  }
  store.snapshot(path.join(store.dataDir, 'backups', `pre-restore-${Date.now()}.sqlite`))
  const staging = path.join(store.dataDir, 'backups', `.restore-${Date.now()}.sqlite`)
  await writeFile(staging, Buffer.from(body.db, 'base64'), { mode: 0o600 })
  const { DatabaseSync } = await import('node:sqlite')
  const check = new DatabaseSync(staging, { readOnly: true })
  try {
    if (check.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('backup SQLite integrity failed')
    verifyLedger(check)
  } finally { check.close() }
  const fileStaging = await mkdtemp(path.join(store.dataDir, '.restore-files-'))
  await mkdir(path.join(fileStaging, 'objects'), { recursive: true, mode: 0o700 })
  for (const row of body.files) {
    const safe = await resolveWithin(fileStaging, row.path)
    await writeFile(safe.target, Buffer.from(row.data, 'base64'), { mode: 0o600, flag: 'wx' })
  }
  return { staging, fileStaging, restored: false, worldId: body.worldId, schema: body.schema, fileCount: body.files.length }
}
