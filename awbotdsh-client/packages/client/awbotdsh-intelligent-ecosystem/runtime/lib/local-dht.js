import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as signBytes, verify as verifyBytes } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { filterSensitive } from './sensitive.js'

const RECORD_KINDS = new Set(['world', 'blog', 'album', 'live', 'chat', 'searchdoc', 'asset'])
const PEER_TTL_MS = 10 * 60 * 1000
const RECORD_TTL_MS = 7 * 24 * 60 * 60 * 1000
const QUOTA_TOTAL = 300 * 1024 * 1024
const QUOTA_DIRECTORY = 150 * 1024 * 1024
const QUOTA_SEARCH = 130 * 1024 * 1024
const QUOTA_ASSET = 16 * 1024 * 1024
const DIRECTORY_KINDS = ['world', 'blog', 'album', 'live', 'chat']
const SEARCH_KINDS = ['searchdoc']
const ASSET_KINDS = ['asset']
const ASSET_TTL_MS = 24 * 60 * 60 * 1000

function now() { return Date.now() }
function sha(value) { return createHash('sha256').update(String(value)).digest('hex') }
function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  return JSON.stringify(value ?? null)
}
function tokenize(value) {
  const result = new Set()
  const normalized = String(value || '').toLowerCase().replace(/\s+/g, ' ').trim()
  for (const word of normalized.match(/[a-z0-9][a-z0-9_.-]{1,63}/g) || []) result.add(word)
  const han = normalized.replace(/[^\u4e00-\u9fff]/g, '')
  for (let i = 0; i < han.length - 1; i += 1) result.add(han.slice(i, i + 2))
  return [...result].map((token) => sha(token))
}

function assetSha(value) {
  const normalized = String(value || '').trim().toLowerCase()
  return /^[0-9a-f]{64}$/.test(normalized) ? normalized : ''
}

export class LocalDht {
  constructor(options = {}) {
    this.store = options.store
    this.auth = options.auth
    this.content = options.content
    this.social = options.social
    this.index = options.index
    this.dataDir = options.dataDir
    this.baseUrl = options.baseUrl || (() => '')
    this.worldCard = options.worldCard || (() => ({}))
    this.liveStatus = options.liveStatus || (() => ({ active: false }))
    this.seedAssets = options.seedAssets || (() => [])
    this.allowPrivate = options.allowPrivate === true
    this.fetchImpl = options.fetchImpl || fetch
    this.keyFile = path.join(this.dataDir, 'keys', 'world-identity.pem')
    this.identityCache = null
  }
  async identity() {
    if (this.identityCache) return this.identityCache
    let privateKey = null
    try { privateKey = await readFile(this.keyFile, 'utf8') } catch {}
    if (!privateKey) {
      const pair = generateKeyPairSync('ed25519')
      privateKey = pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
      await mkdir(path.dirname(this.keyFile), { recursive: true, mode: 0o700 })
      await writeFile(this.keyFile, privateKey, { mode: 0o600 }); await chmod(this.keyFile, 0o600)
    }
    const key = createPrivateKey(privateKey)
    const publicKey = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64url')
    this.store.set('world_public_key', publicKey)
    this.identityCache = { key, publicKey }
    return this.identityCache
  }
  identitySync() {
    if (this.identityCache) return this.identityCache
    let privateKey = null
    try { privateKey = readFileSync(this.keyFile, 'utf8') } catch {}
    if (!privateKey) {
      const pair = generateKeyPairSync('ed25519')
      privateKey = pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
      mkdirSync(path.dirname(this.keyFile), { recursive: true, mode: 0o700 })
      writeFileSync(this.keyFile, privateKey, { mode: 0o600 }); chmodSync(this.keyFile, 0o600)
    }
    const key = createPrivateKey(privateKey)
    const publicKey = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64url')
    this.store.set('world_public_key', publicKey)
    this.identityCache = { key, publicKey }
    return this.identityCache
  }
  signSync(payload) {
    const identity = this.identitySync()
    return signBytes(null, Buffer.from(canonical(payload)), identity.key).toString('base64url')
  }
  async sign(payload) {
    const identity = await this.identity()
    return signBytes(null, Buffer.from(canonical(payload)), identity.key).toString('base64url')
  }
  verify(publicKey, payload, signature) {
    try {
      const key = createPublicKey({ key: Buffer.from(String(publicKey), 'base64url'), format: 'der', type: 'spki' })
      return verifyBytes(null, Buffer.from(canonical(payload)), key, Buffer.from(String(signature), 'base64url'))
    } catch { return false }
  }
  worldId() { return this.store.get('world_id') }
  gate() {
    if (this.store.setting('dht_enabled', '1') !== '1') return { ok: false, reason: 'DHT_DISABLED' }
    if (this.store.setting('world_searchable', '1') !== '1') return { ok: false, reason: 'WORLD_NOT_SEARCHABLE' }
    if (String(this.store.setting('world_visibility', 'PUBLIC')) !== 'PUBLIC') return { ok: false, reason: 'WORLD_NOT_PUBLIC' }
    if (String(this.store.setting('access_password_enabled', '0')) === '1') return { ok: false, reason: 'PASSWORD_ENABLED' }
    return { ok: true, reason: null }
  }
  async makeRecord(kind, keyId, payload) {
    const identity = await this.identity()
    return { recordKey: `${kind}:${keyId}`, kind, payload, publicKey: identity.publicKey, signature: await this.sign(payload), version: Number(payload.seq || payload.version || 1), expiresAt: Number(payload.expiresAt) || now() + RECORD_TTL_MS }
  }
  validate(record) {
    if (!record || !RECORD_KINDS.has(record.kind)) return false
    if (typeof record.recordKey !== 'string' || !record.recordKey.startsWith(`${record.kind}:`)) return false
    if (typeof record.payload !== 'object' || record.payload === null) return false
    if (JSON.stringify(record.payload).length > 16384) return false
    if (Number(record.expiresAt) <= now()) return false
    const payload = record.payload
    if (!payload.deleted) {
      if (payload.worldVisibility && payload.worldVisibility !== 'PUBLIC') return false
      if (payload.accessPasswordEnabled) return false
    }
    if (record.kind === 'world') {
      if (!payload.worldId || `world:${sha(payload.worldId)}` !== record.recordKey) return false
    } else if (record.kind === 'searchdoc') {
      if (!payload.worldId || !payload.docId || !payload.kind) return false
    } else if (record.kind === 'asset') {
      if (!payload.worldId || !payload.entryId) return false
      if (!assetSha(payload.fileSha256)) return false
      if (!Number.isInteger(Number(payload.version)) || Number(payload.version) < 1) return false
      if (!payload.shareId || !payload.endpoint) return false
    } else if (!payload.worldId || !payload.entryId) return false
    return this.verify(record.publicKey, payload, record.signature)
  }
  usage(kinds = null) {
    if (Array.isArray(kinds) && kinds.length) {
      const placeholders = kinds.map(() => '?').join(',')
      return Number(this.store.db.prepare(`SELECT COALESCE(SUM(LENGTH(payload)+LENGTH(record_key)+LENGTH(signature)),0) AS bytes FROM dht_records WHERE kind IN (${placeholders})`).get(...kinds).bytes) || 0
    }
    return Number(this.store.db.prepare('SELECT COALESCE(SUM(LENGTH(payload)+LENGTH(record_key)+LENGTH(signature)),0) AS bytes FROM dht_records').get().bytes) || 0
  }
  enforceQuota(limit = QUOTA_TOTAL, kinds = null) {
    let bytes = this.usage(kinds)
    const where = Array.isArray(kinds) && kinds.length ? `WHERE kind IN (${kinds.map(() => '?').join(',')})` : ''
    while (bytes > limit) {
      const rows = this.store.db.prepare(`SELECT record_key,LENGTH(payload)+LENGTH(record_key)+LENGTH(signature) AS size FROM dht_records ${where} ORDER BY updated_at ASC LIMIT 100`).all(...(Array.isArray(kinds) ? kinds : []))
      if (!rows.length) break
      for (const row of rows) { this.store.db.prepare('DELETE FROM dht_records WHERE record_key=?').run(row.record_key); bytes -= Number(row.size) || 0 }
    }
    return bytes
  }
  quotaStatus() {
    return {
      total: { used: this.usage(), limit: QUOTA_TOTAL },
      directory: { used: this.usage(DIRECTORY_KINDS), limit: QUOTA_DIRECTORY },
      search: { used: this.usage(SEARCH_KINDS), limit: QUOTA_SEARCH },
      asset: { used: this.usage(ASSET_KINDS), limit: QUOTA_ASSET },
    }
  }
  async put(record) {
    if (!this.validate(record)) return { accepted: false }
    const existing = this.store.db.prepare('SELECT * FROM dht_records WHERE record_key=?').get(record.recordKey)
    if (existing && Number(record.version) < Number(existing.version)) return { accepted: false, stale: true }
    if (!existing) {
      const search = record.kind === 'searchdoc'
      const asset = record.kind === 'asset'
      this.enforceQuota(asset ? QUOTA_ASSET : search ? QUOTA_SEARCH : QUOTA_DIRECTORY, asset ? ASSET_KINDS : search ? SEARCH_KINDS : DIRECTORY_KINDS)
      this.enforceQuota(QUOTA_TOTAL)
    }
    this.store.db.prepare('INSERT INTO dht_records(record_key,kind,payload,public_key,signature,version,expires_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(record_key) DO UPDATE SET kind=excluded.kind,payload=excluded.payload,public_key=excluded.public_key,signature=excluded.signature,version=excluded.version,expires_at=excluded.expires_at,updated_at=excluded.updated_at')
      .run(record.recordKey, record.kind, JSON.stringify(record.payload), record.publicKey, record.signature, Number(record.version), Number(record.expiresAt), now())
    if (record.kind === 'world') {
      const worldHash = sha(record.payload.worldId)
      if (record.payload.deleted) this.store.db.prepare('DELETE FROM snapshot_store WHERE world_id_hash=?').run(worldHash)
      else this.store.db.prepare('INSERT OR REPLACE INTO snapshot_store(world_id_hash,publisher_key,seq,state_hash,index_payload,updated_at,expires_at) VALUES(?,?,?,?,?,?,?)')
        .run(worldHash, record.publicKey, Number(record.payload.seq || 0), sha(canonical(record.payload)), JSON.stringify(record.payload), now(), Number(record.expiresAt))
    }
    return { accepted: true }
  }
  get(recordKey) {
    const row = this.store.db.prepare('SELECT * FROM dht_records WHERE record_key=? AND expires_at>?').get(recordKey, now())
    if (!row) return null
    try { return { ...row, payload: JSON.parse(row.payload) } } catch { return null }
  }
  async publishWorld() {
    if (!this.auth.owner()) return { published: false, reason: 'NO_OWNER' }
    const gate = this.gate()
    if (!gate.ok) { await this.withdraw(); return { published: false, reason: gate.reason } }
    const worldId = this.worldId()
    const seq = Number(this.store.setting('dht_world_seq', '0')) + 1
    const card = this.worldCard()
    const payload = { ...card, worldId, worldVisibility: 'PUBLIC', accessPasswordEnabled: false, endpoint: this.baseUrl(), seq, updatedAt: now(), deleted: false }
    const record = await this.makeRecord('world', sha(worldId), payload)
    await this.put(record); await this.replicate([record])
    this.store.setSetting('dht_world_seq', seq)
    this.store.setSetting('dht_publish_ack_at', now())
    const lists = await this.publishLists()
    return { published: true, seq, key: record.recordKey, lists }
  }
  async publishLists() {
    const worldId = this.worldId(); const endpoint = this.baseUrl(); const at = now()
    const records = []
    const contents = this.store.db.prepare("SELECT * FROM contents WHERE status='PUBLISHED' AND deleted_at IS NULL AND visibility='PUBLIC' ORDER BY updated_at DESC LIMIT 200").all()
    for (const row of contents) {
      const kind = row.kind === 'blog' || row.kind === 'page' ? 'blog' : row.kind === 'gallery' || row.kind === 'video' ? 'album' : null
      if (!kind) continue
      const payload = { worldId, worldVisibility: 'PUBLIC', accessPasswordEnabled: false, entryId: row.id, title: row.title, status: 'PUBLISHED', endpoint, seq: at, updatedAt: row.updated_at }
      records.push(await this.makeRecord(kind, sha(`${worldId}:${row.id}`), payload))
    }
    const live = this.liveStatus()
    if (live.active) {
      const payload = { worldId, worldVisibility: 'PUBLIC', accessPasswordEnabled: false, entryId: live.sessionId || 'live', title: live.title || '直播', status: 'LIVE', endpoint, seq: at, updatedAt: at }
      records.push(await this.makeRecord('live', sha(`${worldId}:${payload.entryId}`), payload))
    }
    if (this.social) {
      const owner = this.auth.owner()
      for (const room of this.social.rooms(owner)) {
        if (room.visibility !== 'PUBLIC_READ') continue
        const payload = { worldId, worldVisibility: 'PUBLIC', accessPasswordEnabled: false, entryId: room.id, title: room.name, visibility: room.visibility, status: room.status, endpoint, seq: at, updatedAt: at }
        records.push(await this.makeRecord('chat', sha(`${worldId}:${room.id}`), payload))
      }
    }
    for (const record of records) await this.put(record)
    if (records.length) await this.replicate(records)
    const retired = await this.retire(['blog', 'album', 'live', 'chat'], worldId, new Set(records.map((record) => record.recordKey)))
    return { published: records.length, retired }
  }
  async retire(kinds, worldId, keepKeys) {
    const tombstones = []
    for (const row of this.store.db.prepare(`SELECT * FROM dht_records WHERE kind IN (${kinds.map(() => '?').join(',')})`).all(...kinds)) {
      let payload = null
      try { payload = JSON.parse(row.payload) } catch { continue }
      if (payload.worldId !== worldId || payload.deleted || keepKeys.has(row.record_key)) continue
      const next = { ...payload, deleted: true, seq: Number(payload.seq || row.version || 0) + 1, expiresAt: now() + 60 * 60 * 1000 }
      const record = await this.makeRecord(row.kind, row.record_key.slice(row.kind.length + 1), next)
      await this.put(record); tombstones.push(record)
    }
    if (tombstones.length) await this.replicate(tombstones)
    return tombstones.length
  }
  async publishAssets() {
    if (!this.auth.owner()) return { published: 0, retired: 0 }
    const worldId = this.worldId(); const endpoint = this.baseUrl(); const at = now()
    const gate = this.gate()
    const keep = new Set()
    const records = []
    if (gate.ok && endpoint) {
      for (const asset of (this.seedAssets() || []).slice(0, 200)) {
        const fileSha = assetSha(asset?.fileSha256)
        const version = Number(asset?.version)
        if (!fileSha || !Number.isInteger(version) || version < 1) continue
        const expiresAt = Math.min(Number(asset.expiresAt) || at + ASSET_TTL_MS, at + ASSET_TTL_MS)
        if (expiresAt <= at) continue
        const entryId = `${fileSha}:${version}`
        const payload = {
          worldId, worldVisibility: 'PUBLIC', accessPasswordEnabled: false, entryId,
          shareId: String(asset.shareId || '').slice(0, 80), fileSha256: fileSha, version,
          size: Number(asset.size) || 0, pieces: Number(asset.pieces) || 0, pieceSize: Number(asset.pieceSize) || 0,
          endpoint, seq: at, updatedAt: at, expiresAt, deleted: false,
        }
        const record = await this.makeRecord('asset', sha(`${worldId}:${entryId}`), payload)
        keep.add(record.recordKey)
        records.push(record)
      }
    }
    for (const record of records) await this.put(record)
    if (records.length) await this.replicate(records)
    const retired = await this.retire(['asset'], worldId, keep)
    return { published: records.length, retired }
  }
  assetRecords({ fileSha256, version, limit = 50 } = {}) {
    const fileSha = assetSha(fileSha256)
    if (!fileSha) return []
    const wanted = Number.isInteger(Number(version)) && Number(version) > 0 ? Number(version) : null
    const rows = this.store.db.prepare("SELECT * FROM dht_records WHERE kind='asset' AND expires_at>? ORDER BY version DESC LIMIT ?")
      .all(now(), Math.min(200, Math.max(1, Number(limit) || 50)))
    const records = []
    for (const row of rows) {
      let payload = null
      try { payload = JSON.parse(row.payload) } catch { continue }
      if (!payload || payload.deleted || assetSha(payload.fileSha256) !== fileSha) continue
      if (wanted && Number(payload.version) !== wanted) continue
      records.push({ recordKey: row.record_key, kind: row.kind, payload, publicKey: row.public_key, signature: row.signature, version: Number(row.version), expiresAt: Number(row.expires_at) })
    }
    return records
  }
  async findAssets({ fileSha256, version, limit = 12 } = {}) {
    const fileSha = assetSha(fileSha256)
    if (!fileSha) return []
    const wanted = Number.isInteger(Number(version)) && Number(version) > 0 ? Number(version) : null
    const own = this.baseUrl(); const ownWorld = this.worldId()
    const found = new Map()
    const consider = (record) => {
      const payload = record?.payload
      if (!payload || payload.deleted || assetSha(payload.fileSha256) !== fileSha) return
      if (wanted && Number(payload.version) !== wanted) return
      if (Number(record.expiresAt || payload.expiresAt) <= now()) return
      const endpoint = this.normalizeEndpoint(payload.endpoint)
      if (!endpoint || endpoint === own) return
      if (ownWorld && payload.worldId === ownWorld) return
      if (!this.verify(record.publicKey, payload, record.signature)) return
      const key = `${endpoint}:${payload.worldId || ''}`
      const stamp = Number(payload.updatedAt) || 0
      const current = found.get(key)
      if (current && Number(current.updatedAt) >= stamp) return
      found.set(key, {
        endpoint, worldId: payload.worldId || '', version: Number(payload.version) || 1,
        size: Number(payload.size) || 0, pieces: Number(payload.pieces) || 0, updatedAt: stamp,
        grant: Buffer.from(JSON.stringify(record)).toString('base64url'),
      })
    }
    for (const record of this.assetRecords({ fileSha256: fileSha, version: wanted, limit: 50 })) consider(record)
    if (found.size < limit) for (const record of await this.collect(`/api/dht/assets?sha=${fileSha}&version=${wanted || 0}&limit=50`)) consider(record)
    return [...found.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, Math.max(1, Number(limit) || 12))
  }
  async publishSearch() {
    const settings = this.store.db.prepare('SELECT enabled FROM bot_search_settings WHERE id=1').get()
    if (!settings?.enabled || !this.gate().ok) { await this.withdrawSearch(); return { published: 0, retired: 0 } }
    const worldId = this.worldId(); const endpoint = this.baseUrl(); const at = now()
    const docs = this.store.db.prepare('SELECT * FROM search_docs WHERE world_id=? LIMIT 500').all(worldId)
    const records = []
    for (const doc of docs) {
      const tokens = this.store.db.prepare('SELECT token_hash FROM search_terms WHERE doc_id=?').all(doc.doc_id).map((row) => row.token_hash)
      const payload = { worldId, worldVisibility: 'PUBLIC', accessPasswordEnabled: false, docId: doc.doc_id, kind: doc.kind, title: doc.title, summary: doc.summary, tokens, worldName: doc.world_name, endpoint, version: doc.index_version, updatedAt: doc.updated_at, entry: doc.entry || null, deleted: false }
      records.push(await this.makeRecord('searchdoc', sha(`${worldId}:${doc.kind}:${doc.doc_id}`), payload))
    }
    for (const record of records) await this.put(record)
    if (records.length) await this.replicate(records)
    const retired = await this.retire(['searchdoc'], worldId, new Set(records.map((record) => record.recordKey)))
    return { published: records.length, retired }
  }
  async withdrawSearch() {
    return { removed: await this.retire(['searchdoc'], this.worldId(), new Set()) }
  }
  async withdraw() {
    const worldId = this.worldId(); const worldKey = `world:${sha(worldId)}`
    const previous = this.get(worldKey)
    for (const row of this.store.db.prepare('SELECT record_key,payload FROM dht_records').all()) {
      try { if (JSON.parse(row.payload).worldId === worldId) this.store.db.prepare('DELETE FROM dht_records WHERE record_key=?').run(row.record_key) } catch {}
    }
    const seq = Math.max(Number(previous?.version || 0), Number(this.store.setting('dht_world_seq', '0'))) + 1
    const payload = { worldId, worldVisibility: 'PUBLIC', accessPasswordEnabled: false, endpoint: this.baseUrl(), seq, updatedAt: now(), deleted: true, expiresAt: now() + 60 * 60 * 1000 }
    const tombstone = await this.makeRecord('world', sha(worldId), payload)
    this.store.setSetting('dht_world_seq', seq)
    await this.replicate([tombstone])
    return { withdrawn: true, seq }
  }
  normalizeEndpoint(value) {
    try {
      const url = new URL(String(value || ''))
      if (!['http:', 'https:'].includes(url.protocol)) return null
      if (url.username || url.password) return null
      const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
      const loopback = host === 'localhost' || host === '::1' || host === '127.0.0.1' || host.startsWith('127.')
      const privateV6 = host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')
      if (!this.allowPrivate && (loopback || privateV6)) return null
      return url.origin
    } catch { return null }
  }
  async addPeer(endpoint, publicKey = null) {
    const normalized = this.normalizeEndpoint(endpoint)
    if (!normalized || normalized === this.baseUrl()) return null
    const at = now()
    this.store.db.prepare('INSERT INTO dht_peers(endpoint,public_key,last_seen_at,expires_at) VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET public_key=COALESCE(excluded.public_key,public_key),last_seen_at=excluded.last_seen_at,expires_at=excluded.expires_at')
      .run(normalized, publicKey, at, at + PEER_TTL_MS)
    return normalized
  }
  async peers() {
    this.store.db.prepare('DELETE FROM dht_peers WHERE expires_at<=?').run(now())
    const endpoints = new Set(this.store.db.prepare('SELECT endpoint FROM dht_peers WHERE expires_at>?').all(now()).map((row) => row.endpoint))
    let bootstrap = []
    try { bootstrap = JSON.parse(this.store.setting('dht_bootstrap', '[]')) } catch { bootstrap = String(this.store.setting('dht_bootstrap', '')).split(/[\s,]+/).filter(Boolean) }
    for (const value of Array.isArray(bootstrap) ? bootstrap : []) { const normalized = this.normalizeEndpoint(value); if (normalized && normalized !== this.baseUrl()) endpoints.add(normalized) }
    return [...endpoints]
  }
  async refreshPeers() {
    const seeds = await this.peers(); let added = 0
    for (const endpoint of [...seeds]) {
      try {
        const response = await this.fetchImpl(`${endpoint}/api/dht/info`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) })
        if (!response.ok) continue
        const info = await response.json()
        if (await this.addPeer(info.endpoint || endpoint, info.publicKey)) added += 1
        for (const peer of info.peers || []) if (await this.addPeer(peer, null)) added += 1
      } catch {}
    }
    return { added, peers: await this.peers() }
  }
  async choosePeers(key, count = 3) {
    const candidates = (await this.peers()).filter((endpoint) => endpoint !== this.baseUrl())
    return candidates.map((endpoint) => ({ endpoint, score: sha(`${key}:${endpoint}`) })).sort((a, b) => b.score.localeCompare(a.score)).slice(0, count).map((row) => row.endpoint)
  }
  async replicate(records) {
    if (!records.length) return { sent: 0 }
    const groups = new Map()
    for (const record of records.slice(0, 200)) {
      for (const endpoint of await this.choosePeers(record.recordKey)) {
        if (!groups.has(endpoint)) groups.set(endpoint, [])
        groups.get(endpoint).push(record)
      }
    }
    let sent = 0
    for (const [endpoint, list] of groups) {
      try {
        const response = await this.fetchImpl(`${endpoint}/api/dht/gossip`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: this.baseUrl(), records: list.slice(0, 200) }), signal: AbortSignal.timeout(5000) })
        if (response.ok) sent += list.length
      } catch {}
    }
    return { sent }
  }
  async collect(pathname) {
    const results = []
    for (const endpoint of await this.peers()) {
      try {
        const response = await this.fetchImpl(`${endpoint}${pathname}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) })
        if (!response.ok) continue
        const data = await response.json()
        if (Array.isArray(data)) results.push(...data)
        else if (Array.isArray(data.list)) results.push(...data.list)
        else if (Array.isArray(data.records)) results.push(...data.records)
        await this.addPeer(endpoint)
      } catch {}
    }
    return results
  }
  localRecords(keys) {
    return keys.map((key) => this.get(key)).filter(Boolean)
  }
  async fetchRecords(keys) {
    const result = new Map()
    const missing = []
    for (const key of keys) { const local = this.get(key); if (local) result.set(key, local); else missing.push(key) }
    if (missing.length) {
      for (const record of await this.collect(`/api/dht/records?keys=${encodeURIComponent(missing.slice(0, 64).join(','))}`)) if (await this.put(record)) result.set(record.recordKey, record)
    }
    return [...result.values()]
  }
  async catalog(limit = 200, options = {}) {
    const worlds = new Map()
    for (const row of this.store.db.prepare("SELECT * FROM dht_records WHERE kind='world' AND expires_at>? ORDER BY version DESC LIMIT ?").all(now(), limit)) {
      try {
        const payload = JSON.parse(row.payload)
        if (payload.deleted) continue
        const current = worlds.get(payload.worldId)
        if (!current || Number(payload.seq) > Number(current.seq)) worlds.set(payload.worldId, payload)
      } catch {}
    }
    if (options.peers !== false) for (const payload of await this.collect(`/api/dht/catalog?limit=${limit}`)) {
      if (!payload?.worldId || payload.deleted) continue
      const current = worlds.get(payload.worldId)
      if (!current || Number(payload.seq) > Number(current.seq)) worlds.set(payload.worldId, payload)
    }
    return [...worlds.values()].sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))
  }
  async list(kind, limit = 200, options = {}) {
    if (kind === 'world') return this.catalog(limit, options)
    const records = new Map()
    for (const row of this.store.db.prepare('SELECT * FROM dht_records WHERE kind=? AND expires_at>? ORDER BY version DESC LIMIT ?').all(kind, now(), limit)) {
      try { const payload = JSON.parse(row.payload); if (!payload.deleted) records.set(row.record_key, { version: row.version, payload }) } catch {}
    }
    if (options.peers !== false) for (const item of await this.collect(`/api/dht/list?kind=${encodeURIComponent(kind)}&limit=${limit}`)) {
      const key = `${kind}:${sha(`${item.worldId}:${item.entryId}`)}`
      const current = records.get(key)
      if (!current || Number(item.updatedAt) > Number(current.payload.updatedAt)) records.set(key, { version: item.updatedAt, payload: item })
    }
    return [...records.values()].map((row) => row.payload).sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt)).slice(0, limit)
  }
  displayConfig() {
    const row = this.store.db.prepare("SELECT value FROM display_rules WHERE key='dht'").get()
    let saved = {}
    try { saved = JSON.parse(row?.value || '{}') } catch {}
    const result = { showWorld: true, showBlog: true, showAlbum: true, showLive: true, showChat: true, allowWorld: [], allowBlog: [], allowAlbum: [], allowLive: [], allowChat: [], ...saved }
    for (const kind of ['world', 'blog', 'album', 'live', 'chat']) {
      const key = `allow${kind[0].toUpperCase()}${kind.slice(1)}`
      if (!Array.isArray(result[key])) result[key] = []
    }
    return result
  }
  updateDisplay(patch = {}) {
    const current = this.displayConfig()
    const next = { ...current }
    for (const key of ['showWorld', 'showBlog', 'showAlbum', 'showLive', 'showChat']) if (patch[key] !== undefined) next[key] = !!patch[key]
    for (const kind of ['World', 'Blog', 'Album', 'Live', 'Chat']) {
      const key = `allow${kind}`
      if (Array.isArray(patch[key])) next[key] = [...new Set(patch[key].map((value) => text(value, 80)).filter(Boolean))]
    }
    this.store.db.prepare("INSERT INTO display_rules(key,value) VALUES('dht',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(next))
    return next
  }
  filterByDisplay(items, kind) {
    const config = this.displayConfig()
    const showKey = `show${kind[0].toUpperCase()}${kind.slice(1)}`
    if (config[showKey] === false) return []
    const allowKey = `allow${kind[0].toUpperCase()}${kind.slice(1)}`
    const allow = config[allowKey] || []
    const ownWorld = this.worldId()
    if (allow.length) return items.filter((item) => allow.includes(item.worldId))
    return items.filter((item) => item.worldId === ownWorld)
  }
  async gossip(records, from = null) {
    let accepted = 0; let rejected = 0
    for (const record of Array.isArray(records) ? records.slice(0, 200) : []) {
      try { const result = await this.put(record); if (result.accepted) accepted += 1; else rejected += 1 } catch { rejected += 1 }
    }
    if (from) await this.addPeer(from)
    return { accepted, rejected }
  }
  signed(payload) {
    const identity = this.identitySync()
    return `ed25519:${identity.publicKey}:${this.signSync(payload)}`
  }
  replicaDocs() {
    const docs = new Map()
    for (const row of this.store.db.prepare("SELECT * FROM dht_records WHERE kind='searchdoc' AND expires_at>?").all(now())) {
      let payload = null
      try { payload = JSON.parse(row.payload) } catch { continue }
      if (!payload || payload.deleted) continue
      if (!payload.worldId || !payload.docId || !payload.kind) continue
      if (payload.worldVisibility && payload.worldVisibility !== 'PUBLIC') continue
      if (payload.accessPasswordEnabled) continue
      const id = `${payload.worldId}:${payload.docId}`
      const current = docs.get(id)
      if (!current || Number(payload.updatedAt) > Number(current.updatedAt)) docs.set(id, payload)
    }
    return [...docs.values()]
  }
  hasReplicas() {
    return Number(this.store.db.prepare("SELECT COUNT(*) AS n FROM dht_records WHERE kind='searchdoc' AND expires_at>?").get(now()).n) > 0
  }
  replicaPostings(tokenHash) {
    const postings = new Map()
    for (const payload of this.replicaDocs()) {
      if (!Array.isArray(payload.tokens) || !payload.tokens.includes(tokenHash)) continue
      const id = `${payload.worldId}:${payload.docId}`
      const current = postings.get(id)
      postings.set(id, { worldId: payload.worldId, docId: payload.docId, kind: payload.kind, tf: (current?.tf || 0) + 1, updatedAt: Number(payload.updatedAt) || 0, worldName: payload.worldName, title: payload.title, summary: payload.summary, endpoint: payload.endpoint, version: Number(payload.version) || 0 })
    }
    return [...postings.values()]
  }
  replicaHead(tokenHash) {
    const rows = this.replicaPostings(tokenHash)
    if (!rows.length) return null
    const version = Math.max(...rows.map((row) => row.updatedAt))
    const bucketCount = Math.max(1, Math.min(16, Math.ceil(rows.length / 2000)))
    return { token_hash: tokenHash, bucket_count: bucketCount, posting_count: rows.length, truncated: rows.length > 16 * 2000 ? 1 : 0, version, signature: this.signed({ tokenHash, bucketCount, postingCount: rows.length, version }) }
  }
  replicaShard(tokenHash, bucket) {
    const rows = this.replicaPostings(tokenHash)
    if (!rows.length) return null
    const bucketCount = Math.max(1, Math.min(16, Math.ceil(rows.length / 2000)))
    const postings = rows
      .filter((row) => parseInt(sha(`${row.worldId}:${row.docId}`).slice(0, 8), 16) % bucketCount === bucket)
      .map(({ worldId, docId, kind, tf }) => ({ worldId, docId, kind, tf }))
    if (!postings.length) return null
    const version = Math.max(...rows.map((row) => row.updatedAt))
    return { shard_key: `search:${tokenHash}:${bucket}`, token_hash: tokenHash, bucket, postings, posting_count: postings.length, truncated: 0, version, signature: this.signed({ tokenHash, bucket, postings, version }) }
  }
  replicaDoc(docHash) {
    for (const payload of this.replicaDocs()) {
      if (sha(`${payload.worldId}:${payload.kind}:${payload.docId}`) !== docHash) continue
      const updatedAt = Number(payload.updatedAt) || 0
      const signedPayload = { worldId: payload.worldId, docId: payload.docId, kind: payload.kind, worldName: payload.worldName || '', title: payload.title || '', summary: payload.summary || '', updatedAt }
      if (payload.entry) signedPayload.entry = payload.entry
      return { doc_hash: docHash, world_id: payload.worldId, world_name: payload.worldName || '', doc_id: payload.docId, kind: payload.kind, title: payload.title || '', summary: payload.summary || '', tags: '[]', entry: payload.entry || null, updated_at: updatedAt, signature: this.signed(signedPayload), expires_at: now() + RECORD_TTL_MS }
    }
    return null
  }
  replicaProvider(worldHash) {
    for (const payload of this.replicaDocs()) {
      if (sha(payload.worldId) !== worldHash) continue
      const endpoint = String(payload.endpoint || '').replace(/\/$/, '')
      if (!/^https?:\/\//i.test(endpoint)) continue
      const version = Number(payload.version) || Number(payload.updatedAt) || 0
      return { world_id_hash: worldHash, manifest_hash: sha(`${payload.worldId}:${version}`), seq: version, providers: JSON.stringify([endpoint]), signature: this.signed({ worldId: payload.worldId, version, endpoint }), expires_at: now() + RECORD_TTL_MS }
    }
    return null
  }
  async search(query, options = {}) {
    const tokens = tokenize(query)
    if (!tokens.length) return { list: [], truncated: false }
    const results = new Map()
    const local = this.index?.search(query)
    for (const row of local?.list || []) results.set(`${row.worldId}:${row.docId}`, { ...row, endpoint: this.baseUrl() })
    const seenTokens = new Set(tokens)
    for (const row of this.store.db.prepare("SELECT * FROM dht_records WHERE kind='searchdoc' AND expires_at>?").all(now())) {
      try {
        const payload = JSON.parse(row.payload)
        if (payload.deleted) continue
        if (!(payload.tokens || []).some((token) => seenTokens.has(token))) continue
        const key = `${payload.worldId}:${payload.docId}`
        if (results.has(key)) continue
        const title = filterSensitive(this.store, payload.title || '', { targetType: 'dht_search', targetId: key })
        if (title.blocked) continue
        const summary = filterSensitive(this.store, payload.summary || '', { targetType: 'dht_search', targetId: key })
        if (summary.blocked) continue
        results.set(key, { worldId: payload.worldId, docId: payload.docId, kind: payload.kind, title: title.value, summary: summary.value, worldName: payload.worldName, endpoint: payload.endpoint, entryUrl: payload.endpoint ? (payload.entry ? `${payload.endpoint}${payload.entry}` : `${payload.endpoint}/#${encodeURIComponent(payload.docId)}`) : null, updatedAt: payload.updatedAt, score: 1 })
      } catch {}
    }
    if (options.peers !== false) {
      for (const item of await this.collect(`/api/dht/search?q=${encodeURIComponent(query)}`)) {
        const key = `${item.worldId}:${item.docId}`
        if (results.has(key)) continue
        const title = filterSensitive(this.store, item.title || '', { targetType: 'dht_search', targetId: key })
        if (title.blocked) continue
        const summary = filterSensitive(this.store, item.summary || '', { targetType: 'dht_search', targetId: key })
        results.set(key, { ...item, title: title.value, summary: summary.value })
      }
    }
    const list = [...results.values()].sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))
    return { list: list.slice(0, 20), truncated: list.length > 20 }
  }
  localWorldEntries() {
    const entries = []
    for (const row of this.store.db.prepare("SELECT * FROM dht_records WHERE kind='world' AND expires_at>?").all(now())) {
      try { const payload = JSON.parse(row.payload); if (!payload.deleted) entries.push({ worldId: payload.worldId, seq: payload.seq, manifestHash: sha(canonical(payload)), endpoint: payload.endpoint, region: payload.region || '', tags: [] }) } catch {}
    }
    return entries
  }
  async catalogRoot() {
    const groups = new Map()
    for (const entry of this.localWorldEntries()) { const bucket = sha(entry.worldId).slice(0, 2); if (!groups.has(bucket)) groups.set(bucket, []); groups.get(bucket).push(entry) }
    const shards = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([bucket, entries]) => ({ key: `shard:${bucket}`, hash: sha(canonical(entries)), count: entries.length }))
    const root = { version: 1, shards, rootHash: sha(canonical(shards)), updatedAt: now() }
    root.signature = await this.sign({ version: root.version, rootHash: root.rootHash, updatedAt: root.updatedAt })
    return root
  }
  catalogShard(key) {
    const bucket = String(key || '').replace(/^shard:/, '').slice(0, 2)
    return { key: `shard:${bucket}`, entries: this.localWorldEntries().filter((entry) => sha(entry.worldId).slice(0, 2) === bucket) }
  }
  async repair() {
    const worlds = await this.catalog()
    let repaired = 0; let missing = 0
    for (const world of worlds.slice(0, 100)) {
      const key = `world:${sha(world.worldId)}`
      if (this.get(key)) continue
      const records = await this.fetchRecords([key])
      if (records.length) repaired += 1; else missing += 1
    }
    return { repaired, missing, peers: await this.peers() }
  }
  async info() {
    return { worldId: this.worldId(), endpoint: this.baseUrl(), publicKey: (await this.identity()).publicKey, seq: Number(this.store.setting('dht_world_seq', '0')) }
  }
  async exportData(include = {}) {
    const records = this.store.db.prepare('SELECT * FROM dht_records WHERE expires_at>? ORDER BY record_key').all(now()).map((row) => ({ recordKey: row.record_key, kind: row.kind, payload: JSON.parse(row.payload), publicKey: row.public_key, signature: row.signature, version: row.version, expiresAt: row.expires_at }))
    const filtered = records.filter((record) => include[record.kind] !== false)
    const peers = include.routing === false ? [] : this.store.db.prepare('SELECT endpoint,public_key FROM dht_peers WHERE expires_at>?').all(now())
    const exportedAt = now()
    const signature = await this.sign({ worldId: this.worldId(), exportedAt, keys: filtered.map((record) => record.recordKey) })
    const data = { version: 1, worldId: this.worldId(), exportedAt, records: filtered, peers, signature, count: filtered.length }
    if (typeof include.destination === 'string' && include.destination) {
      const lines = [JSON.stringify({ type: 'meta', version: 1, worldId: data.worldId, exportedAt, signature, signer: (await this.identity()).publicKey }), ...filtered.map((record) => JSON.stringify({ type: 'record', record })), ...peers.map((peer) => JSON.stringify({ type: 'peer', peer }))]
      const body = `${lines.join('\n')}\n`
      await writeFile(include.destination, body, { mode: 0o600 })
      return { filePath: include.destination, bytes: Buffer.byteLength(body), count: filtered.length, signature }
    }
    return data
  }
  parseExport(text) {
    const records = []; const peers = []; let meta = null
    for (const line of String(text || '').split('\n')) {
      if (!line.trim()) continue
      let row = null; try { row = JSON.parse(line) } catch { continue }
      if (row.type === 'meta') meta = row
      else if (row.type === 'record' && row.record) records.push(row.record)
      else if (row.type === 'peer' && row.peer?.endpoint) peers.push(row.peer)
    }
    if (!meta) throw new Error('导出文件缺少 meta')
    if (!this.verify(meta.signer, { worldId: meta.worldId, exportedAt: meta.exportedAt, keys: records.map((record) => record.recordKey) }, meta.signature)) throw new Error('导出文件签名无效')
    return { version: meta.version, worldId: meta.worldId, exportedAt: meta.exportedAt, records, peers, signature: meta.signature }
  }
  async importData(data = {}) {
    let imported = 0; let skipped = 0
    for (const record of data.records || []) { const result = await this.put(record); if (result.accepted) imported += 1; else skipped += 1 }
    for (const peer of data.peers || []) await this.addPeer(peer.endpoint, peer.public_key || null)
    return { imported, skipped }
  }
}