import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync, copyFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export class Store {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir)
    mkdirSync(this.dataDir, { recursive: true })
    this.dbPath = path.join(this.dataDir, 'world.sqlite')
    this.db = new DatabaseSync(this.dbPath)
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;')
    this.migrate()
  }
  migrate() {
    const table = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='meta'").get()
    const version = table ? Number(this.get('schema_version') || 0) : 0
    if (!version && table) this.integrity()
    const migrations = [
      { version: 1, file: '001_initial.sql' },
      { version: 2, file: '002_independent_world.sql' },
      { version: 3, file: '003_dht_network.sql' },
      { version: 4, file: '004_direct_chat.sql' },
      { version: 5, file: '005_live_viewers.sql' },
      { version: 6, file: '006_social.sql' },
      { version: 7, file: '007_federation.sql' },
      { version: 8, file: '008_aiworkin_binding_notify.sql' },
      { version: 9, file: '009_pet.sql' },
      { version: 10, file: '010_aiworkin_bind_proof.sql' },
      { version: 11, file: '011_local_ai.sql' },
      { version: 12, file: '012_sns.sql' },
      { version: 13, file: '013_aiworkin_import.sql' },
      { version: 14, file: '014_world_events.sql' },
      { version: 15, file: '015_joint_events.sql' },
      { version: 16, file: '016_private_channels.sql' },
      { version: 17, file: '017_channel_encryption.sql' },
      { version: 18, file: '018_paid_reading.sql' },
      { version: 19, file: '019_whip_ingest.sql' },
    ]
    for (const migration of migrations.filter((m) => m.version > version)) {
      if (version > 0) this.snapshot(path.join(this.dataDir, 'backups', `pre-migration-${version}-${Date.now()}.sqlite`))
      this.transaction(() => this.db.exec(readFileSync(new URL(`../migrations/${migration.file}`, import.meta.url), 'utf8')))
      this.set('schema_version', migration.version)
    }
    if (!this.get('world_id')) this.set('world_id', randomUUID())
    if (!this.get('device_id')) this.set('device_id', randomUUID())
  }
  get(key) { return this.db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value ?? null }
  set(key, value) { this.db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value)) }
  setting(key, fallback = null) { return this.db.prepare('SELECT value FROM app_settings WHERE key=?').get(key)?.value ?? fallback }
  setSetting(key, value) { this.db.prepare('INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value)) }
  transaction(fn) { this.db.exec('BEGIN IMMEDIATE'); try { const result = fn(); this.db.exec('COMMIT'); return result } catch (e) { this.db.exec('ROLLBACK'); throw e } }
  snapshot(destination) { mkdirSync(path.dirname(destination), { recursive: true }); const s = new DatabaseSync(this.dbPath); try { s.exec('PRAGMA wal_checkpoint(TRUNCATE)'); copyFileSync(this.dbPath, destination) } finally { s.close() } }
  integrity() { const result = this.db.prepare('PRAGMA integrity_check').get(); if (result.integrity_check !== 'ok') throw new Error(`SQLite integrity failed: ${result.integrity_check}; original retained`); return true }
  list(kind) { return this.db.prepare('SELECT * FROM contents WHERE kind=? ORDER BY updated_at DESC').all(kind) }
  getContent(id) { return this.db.prepare('SELECT * FROM contents WHERE id=?').get(id) }
  channelEntities(id) { return this.db.prepare('SELECT * FROM channel_entities WHERE channel_id=? ORDER BY created_at').all(id) }
  close() { this.db.close() }
}
