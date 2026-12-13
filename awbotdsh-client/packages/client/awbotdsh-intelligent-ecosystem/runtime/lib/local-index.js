import { createHash } from 'node:crypto'
import { filterSensitive } from './sensitive.js'

function now() { return Date.now() }
function sha(value) { return createHash('sha256').update(String(value)).digest('hex') }
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  return JSON.stringify(value ?? null)
}
function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function tokenize(value) {
  const result = new Set()
  const normalized = String(value || '').toLowerCase().replace(/\s+/g, ' ').trim()
  for (const word of normalized.match(/[a-z0-9][a-z0-9_.-]{1,63}/g) || []) result.add(word)
  const han = normalized.replace(/[^\u4e00-\u9fff]/g, '')
  for (let i = 0; i < han.length - 1; i += 1) result.add(han.slice(i, i + 2))
  return [...result]
}
function plain(value) { return String(value || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() }
function ensureColumn(db, table, column, ddl) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all()
  if (!columns.some((entry) => entry.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`)
}

export class LocalIndex {
  constructor(store, auth, content, baseUrl) {
    this.store = store; this.auth = auth; this.content = content; this.baseUrl = baseUrl; this.dht = null; this.assetSource = null
    ensureColumn(store.db, 'bot_search_settings', 'include_assets', 'INTEGER NOT NULL DEFAULT 1')
    ensureColumn(store.db, 'search_docs', 'entry', 'TEXT')
    ensureColumn(store.db, 'search_doc_index', 'entry', 'TEXT')
  }
  owner() { return this.auth.owner() }
  signature(payload) {
    if (this.dht?.identitySync && this.dht?.signSync) {
      const identity = this.dht.identitySync()
      return `ed25519:${identity.publicKey}:${this.dht.signSync(payload)}`
    }
    return `local:${sha(canonical(payload))}`
  }
  settings() {
    const row = this.store.db.prepare('SELECT * FROM bot_search_settings WHERE id=1').get()
    return { enabled: !!row?.enabled, level: row?.level || 'META', includeBlog: row?.include_blog !== 0, includeAlbum: row?.include_album !== 0, includeMystery: row?.include_mystery !== 0, includeAssets: row?.include_assets !== 0, indexVersion: row?.index_version || 0 }
  }
  gate() {
    if (!this.settings().enabled) return { ok: false, reason: 'DISABLED' }
    if (this.store.setting('search_enabled', '1') !== '1') return { ok: false, reason: 'INDEX_DISABLED' }
    if (this.store.setting('world_searchable', '1') !== '1') return { ok: false, reason: 'WORLD_NOT_SEARCHABLE' }
    if (this.store.setting('world_visibility', 'PUBLIC') !== 'PUBLIC') return { ok: false, reason: 'WORLD_NOT_PUBLIC' }
    if (String(this.store.setting('access_password_enabled', '0')) === '1') return { ok: false, reason: 'PASSWORD_ENABLED' }
    return { ok: true, reason: null }
  }
  updateSettings(ownerId, input = {}) {
    const owner = this.owner(); if (!owner || owner.id !== ownerId) throw new Error('仅主人可配置搜索')
    const current = this.settings()
    const enabled = input.enabled === undefined ? current.enabled : !!input.enabled
    if (enabled && (this.store.setting('world_visibility', 'PUBLIC') !== 'PUBLIC' || String(this.store.setting('access_password_enabled', '0')) === '1')) throw new Error('密码开启或世界非公开时不能开启 Bot 搜索')
    const at = now()
    this.store.db.prepare('INSERT INTO bot_search_settings(id,enabled,level,include_blog,include_album,include_mystery,include_assets,index_version,updated_at) VALUES(1,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,level=excluded.level,include_blog=excluded.include_blog,include_album=excluded.include_album,include_mystery=excluded.include_mystery,include_assets=excluded.include_assets,index_version=excluded.index_version,updated_at=excluded.updated_at')
      .run(enabled ? 1 : 0, input.level === 'FULLTEXT' ? 'FULLTEXT' : 'META', input.includeBlog === undefined ? (current.includeBlog ? 1 : 0) : input.includeBlog ? 1 : 0, input.includeAlbum === undefined ? (current.includeAlbum ? 1 : 0) : input.includeAlbum ? 1 : 0, input.includeMystery === undefined ? (current.includeMystery ? 1 : 0) : input.includeMystery ? 1 : 0, input.includeAssets === undefined ? (current.includeAssets ? 1 : 0) : input.includeAssets ? 1 : 0, current.indexVersion + 1, at)
    const saved = this.settings()
    if (!saved.enabled) { this.withdraw(); this.dht?.withdrawSearch?.() }
    return saved
  }
  entries() {
    const settings = this.settings()
    const rows = []
    if (settings.includeBlog || settings.includeAlbum) {
      for (const row of this.store.db.prepare("SELECT * FROM contents WHERE status='PUBLISHED' AND deleted_at IS NULL AND visibility='PUBLIC'").all()) {
        const include = row.kind === 'gallery' || row.kind === 'video' ? settings.includeAlbum : settings.includeBlog
        if (!include) continue
        rows.push({ docId: row.id, kind: row.kind, title: row.title, summary: plain(row.body).slice(0, 120), body: row.body, updatedAt: row.updated_at })
      }
    }
    if (settings.includeMystery) {
      const posts = this.store.db.prepare("SELECT p.id,p.title,p.body,p.updated_at FROM mystery_group_posts p JOIN mystery_groups g ON g.id=p.group_id JOIN mysteries m ON m.id=g.mystery_id WHERE p.status='VISIBLE' AND m.status='OPEN' AND m.visibility='PUBLIC' AND g.visibility='PUBLIC' ORDER BY p.updated_at DESC LIMIT 200").all()
      for (const row of posts) rows.push({ docId: row.id, kind: 'mystery', title: row.title || '秘境帖子', summary: plain(row.body).slice(0, 120), body: row.body, updatedAt: row.updated_at })
    }
    if (settings.includeAssets && this.assetSource) {
      try {
        for (const entry of this.assetSource() || []) rows.push(entry)
      } catch {
        // A corrupted drive index must not block the rest of the search index.
      }
    }
    return rows
  }
  rebuild(ownerId) {
    const owner = this.owner(); if (!owner || owner.id !== ownerId) throw new Error('仅主人可重建搜索索引')
    const worldId = this.store.get('world_id'); const worldName = this.store.setting('name', '小世界'); const version = this.settings().indexVersion + 1
    const gate = this.gate()
    const at = now()
    this.store.transaction(() => {
      this.store.db.prepare('DELETE FROM search_docs WHERE world_id=?').run(worldId)
      this.store.db.prepare('DELETE FROM search_terms WHERE doc_id NOT IN (SELECT doc_id FROM search_docs)').run()
      if (gate.ok) {
        const level = this.settings().level
        for (const entry of this.entries()) {
          this.store.db.prepare('INSERT OR REPLACE INTO search_docs(world_id,world_name,doc_id,kind,title,summary,entry,tags,visibility,status,index_version,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(worldId, worldName, entry.docId, entry.kind, entry.title, entry.summary, entry.entry || null, '[]', 'PUBLIC', 'PUBLISHED', version, at)
          for (const token of tokenize(`${entry.title} ${entry.summary}`)) this.store.db.prepare('INSERT OR REPLACE INTO search_terms(token_hash,doc_id,field,tf,updated_at) VALUES(?,?,?,?,?)').run(sha(token), entry.docId, 'TITLE', 1, at)
          if (level === 'FULLTEXT') for (const token of tokenize(entry.body)) this.store.db.prepare('INSERT OR REPLACE INTO search_terms(token_hash,doc_id,field,tf,updated_at) VALUES(?,?,?,?,?)').run(sha(token), entry.docId, 'BODY', 1, at)
        }
      }
      this.store.db.prepare('UPDATE bot_search_settings SET index_version=?,updated_at=? WHERE id=1').run(version, at)
      if (gate.ok) { this.buildShards(worldId, version, at); this.publish(worldId, version) }
      else this.withdraw()
    })
    if (gate.ok) this.dht?.publishSearch?.(); else this.dht?.withdrawSearch?.()
    return { indexed: this.store.db.prepare('SELECT COUNT(*) AS n FROM search_docs WHERE world_id=?').get(worldId).n, version, enabled: gate.ok, reason: gate.reason }
  }
  publish(worldId, version = this.settings().indexVersion) {
    const worldHash = sha(worldId); const endpoint = String(this.baseUrl() || '').replace(/\/$/, ''); const at = now(); const expires = at + 7 * 24 * 60 * 60 * 1000
    const providerSignature = this.signature({ worldId, version, endpoint })
    this.store.db.prepare('INSERT OR REPLACE INTO provider_records(world_id_hash,manifest_hash,seq,providers,signature,expires_at) VALUES(?,?,?,?,?,?)').run(worldHash, sha(`${worldId}:${version}`), version, JSON.stringify([endpoint]), providerSignature, expires)
    this.store.db.prepare('INSERT OR REPLACE INTO catalog_shards(shard_key,world_id_hash,manifest_hash,region,tags,updated_at) VALUES(?,?,?,?,?,?)').run('local', worldHash, sha(`${worldId}:${version}`), '', '[]', at)
    this.store.db.prepare('INSERT OR REPLACE INTO catalog_root(version,shard_keys,root_hash,signature,updated_at) VALUES(?,?,?,?,?)').run(version, JSON.stringify(['local']), sha(`root:${version}`), this.signature({ version, shards: ['local'] }), at)
    const docs = this.store.db.prepare('SELECT * FROM search_docs WHERE world_id=?').all(worldId)
    for (const doc of docs) {
      const docHash = sha(`${worldId}:${doc.kind}:${doc.doc_id}`)
      const docPayload = { worldId, docId: doc.doc_id, kind: doc.kind, worldName: doc.world_name, title: doc.title, summary: doc.summary, updatedAt: doc.updated_at }
      if (doc.entry) docPayload.entry = doc.entry
      const docSignature = this.signature(docPayload)
      this.store.db.prepare('INSERT OR REPLACE INTO search_doc_index(doc_hash,world_id,world_name,doc_id,kind,title,summary,tags,entry,updated_at,signature,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(docHash, worldId, doc.world_name, doc.doc_id, doc.kind, doc.title, doc.summary, doc.tags, doc.entry || null, doc.updated_at, docSignature, expires)
      if (doc.kind === 'blog' || doc.kind === 'page') this.store.db.prepare('INSERT OR REPLACE INTO blog_index(world_id_hash,post_id,title,published_at,status,endpoint,signature,updated_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)').run(worldHash, doc.doc_id, doc.title, doc.updated_at, 'PUBLISHED', endpoint, `local:${docHash}`, at, expires)
      if (doc.kind === 'gallery' || doc.kind === 'video') this.store.db.prepare('INSERT OR REPLACE INTO album_index(world_id_hash,album_id,title,item_count,status,endpoint,signature,updated_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)').run(worldHash, doc.doc_id, doc.title, 1, 'OPEN', endpoint, `local:${docHash}`, at, expires)
    }
  }
  buildShards(worldId, version, at = now()) {
    this.store.db.prepare('DELETE FROM search_index_heads').run()
    this.store.db.prepare('DELETE FROM search_index_shards').run()
    const rows = this.store.db.prepare('SELECT t.token_hash,t.doc_id,t.tf,d.kind,d.world_id FROM search_terms t JOIN search_docs d ON d.doc_id=t.doc_id WHERE d.world_id=?').all(worldId)
    const groups = new Map()
    for (const row of rows) {
      if (!groups.has(row.token_hash)) groups.set(row.token_hash, [])
      groups.get(row.token_hash).push({ worldId: row.world_id, docId: row.doc_id, kind: row.kind, tf: row.tf })
    }
    const expires = at + 7 * 24 * 60 * 60 * 1000
    for (const [tokenHash, postings] of groups) {
      const bucketCount = Math.max(1, Math.min(16, Math.ceil(postings.length / 2000)))
      const buckets = Array.from({ length: bucketCount }, () => [])
      for (const posting of postings) {
        const bucket = parseInt(sha(`${posting.worldId}:${posting.docId}`).slice(0, 8), 16) % bucketCount
        if (buckets[bucket].length < 2000) buckets[bucket].push(posting)
      }
      const truncated = buckets.some((bucket) => bucket.length >= 2000) || postings.length > 16 * 2000
      for (let bucket = 0; bucket < buckets.length; bucket += 1) {
        if (!buckets[bucket].length) continue
        const payload = JSON.stringify(buckets[bucket])
        const signature = this.signature({ tokenHash, bucket, postings: buckets[bucket], version })
        this.store.db.prepare('INSERT OR REPLACE INTO search_index_shards(shard_key,token_hash,bucket,postings,posting_count,truncated,version,signature,expires_at) VALUES(?,?,?,?,?,?,?,?,?)')
          .run(`search:${tokenHash}:${bucket}`, tokenHash, bucket, payload, buckets[bucket].length, truncated ? 1 : 0, version, signature, expires)
      }
      const signature = this.signature({ tokenHash, bucketCount, postingCount: postings.length, version })
      this.store.db.prepare('INSERT OR REPLACE INTO search_index_heads(token_hash,bucket_count,posting_count,truncated,version,signature,expires_at) VALUES(?,?,?,?,?,?,?)')
        .run(tokenHash, bucketCount, postings.length, truncated ? 1 : 0, version, signature, expires)
    }
  }
  dhtHead(tokenHash) { return this.store.db.prepare('SELECT * FROM search_index_heads WHERE token_hash=? AND expires_at>?').get(tokenHash, now()) || null }
  dhtShard(tokenHash, bucket) { return this.store.db.prepare('SELECT * FROM search_index_shards WHERE shard_key=? AND expires_at>?').get(`search:${tokenHash}:${bucket}`, now()) || null }
  dhtDoc(docHash) { return this.store.db.prepare('SELECT * FROM search_doc_index WHERE doc_hash=? AND expires_at>?').get(docHash, now()) || null }
  dhtProvider(worldHash) { return this.store.db.prepare('SELECT * FROM provider_records WHERE world_id_hash=? AND expires_at>?').get(worldHash, now()) || null }
  dhtRoot() { return this.store.db.prepare('SELECT * FROM catalog_root ORDER BY version DESC LIMIT 1').get() || null }
  dhtCatalog(shardKey) { return this.store.db.prepare('SELECT * FROM catalog_shards WHERE shard_key=?').all(shardKey) }
  shardManifest() {
    const rows = this.store.db.prepare('SELECT shard_key,bucket,posting_count,version FROM search_index_shards ORDER BY shard_key').all()
    const buckets = rows.map((row) => ({ key: row.shard_key, count: row.posting_count, hash: sha(`${row.shard_key}:${row.version}:${row.posting_count}`) }))
    const version = this.settings().indexVersion
    const rootHash = sha(buckets.map((bucket) => `${bucket.key}:${bucket.hash}`).join('|'))
    const signature = this.signature({ version, rootHash })
    const manifest = { worldId: this.store.get('world_id'), version, generatedAt: now(), buckets }
    this.store.db.prepare('INSERT INTO shard_manifest(id,version,root_hash,manifest_json,signature,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,root_hash=excluded.root_hash,manifest_json=excluded.manifest_json,signature=excluded.signature,updated_at=excluded.updated_at')
      .run('current', version, rootHash, JSON.stringify(manifest), signature, now())
    return { version, rootHash, signature, bucketCount: buckets.length, manifest }
  }
  shardState() {
    const row = this.store.db.prepare("SELECT * FROM shard_manifest WHERE id='current'").get()
    if (!row) return null
    let manifest = null
    try { manifest = JSON.parse(row.manifest_json) } catch {}
    return { version: row.version, rootHash: row.root_hash, signature: row.signature, updatedAt: row.updated_at, bucketCount: Array.isArray(manifest?.buckets) ? manifest.buckets.length : 0 }
  }
  verifyShardManifest() {
    const row = this.store.db.prepare("SELECT * FROM shard_manifest WHERE id='current'").get()
    if (!row) return { ok: false, reason: 'MISSING' }
    let manifest = null
    try { manifest = JSON.parse(row.manifest_json) } catch { return { ok: false, reason: 'CORRUPT' } }
    const buckets = Array.isArray(manifest?.buckets) ? manifest.buckets : []
    const rootHash = sha(buckets.map((bucket) => `${bucket.key}:${bucket.hash}`).join('|'))
    return { ok: rootHash === row.root_hash, rootHash, expected: row.root_hash }
  }
  withdraw() {
    const worldId = this.store.get('world_id'); if (!worldId) return
    const worldHash = sha(worldId)
    this.store.db.prepare('DELETE FROM search_doc_index WHERE world_id=?').run(worldId)
    this.store.db.prepare('DELETE FROM provider_records WHERE world_id_hash=?').run(worldHash)
    this.store.db.prepare('DELETE FROM catalog_shards WHERE world_id_hash=?').run(worldHash)
    this.store.db.prepare('DELETE FROM blog_index WHERE world_id_hash=?').run(worldHash)
    this.store.db.prepare('DELETE FROM album_index WHERE world_id_hash=?').run(worldHash)
  }
  search(query) {
    const gate = this.gate(); if (!gate.ok) return { list: [], truncated: false, reason: gate.reason }
    const tokens = tokenize(query); if (!tokens.length) return { list: [], truncated: false, reason: null }
    const ids = new Set()
    for (const token of tokens.slice(0, 16)) for (const row of this.store.db.prepare('SELECT doc_id FROM search_terms WHERE token_hash=? LIMIT 200').all(sha(token))) ids.add(row.doc_id)
    const worldId = this.store.get('world_id')
    const docs = this.store.db.prepare('SELECT * FROM search_docs WHERE world_id=?').all(worldId).filter((doc) => ids.has(doc.doc_id))
    const endpoint = String(this.baseUrl() || '').replace(/\/$/, '')
    const results = []
    for (const doc of docs) {
      if (doc.kind === 'mystery') {
        const post = this.store.db.prepare("SELECT p.id FROM mystery_group_posts p JOIN mystery_groups g ON g.id=p.group_id JOIN mysteries m ON m.id=g.mystery_id WHERE p.id=? AND p.status='VISIBLE' AND m.status='OPEN' AND m.visibility='PUBLIC' AND g.visibility='PUBLIC'").get(doc.doc_id)
        if (!post) continue
      } else if (doc.kind !== 'asset') {
        let content = null
        try { content = this.content.ensureContent(doc.doc_id) } catch { continue }
        if (!this.content.canReadContent(content, null)) continue
      }
      const title = filterSensitive(this.store, doc.title, { targetType: 'search_doc', targetId: doc.doc_id })
      if (title.blocked) continue
      const summary = filterSensitive(this.store, doc.summary, { targetType: 'search_doc', targetId: doc.doc_id })
      if (summary.blocked) continue
      results.push({ worldId, docId: doc.doc_id, kind: doc.kind, title: title.value, summary: summary.value, worldName: doc.world_name, entryUrl: endpoint ? (doc.entry ? `${endpoint}${doc.entry}` : `${endpoint}/#${encodeURIComponent(doc.doc_id)}`) : null, updatedAt: doc.updated_at, score: 1 })
    }
    results.sort((a, b) => b.updatedAt - a.updatedAt)
    return { list: results.slice(0, 20), truncated: results.length > 20, reason: null }
  }
  status() { const gate = this.gate(); return { ...this.settings(), publishable: gate.ok, reason: gate.reason, docs: this.store.db.prepare('SELECT COUNT(*) AS n FROM search_docs').get().n, terms: this.store.db.prepare('SELECT COUNT(*) AS n FROM search_terms').get().n, shards: this.store.db.prepare('SELECT COUNT(*) AS n FROM search_doc_index').get().n } }
  exportDht() {
    return { routing: this.store.db.prepare('SELECT * FROM dht_routing').all(), providers: this.store.db.prepare('SELECT * FROM provider_records').all(), catalog: this.store.db.prepare('SELECT * FROM catalog_shards').all(), worldId: this.store.get('world_id') }
  }
  importDht(data = {}) {
    let imported = 0
    this.store.transaction(() => {
      for (const row of data.providers || []) { this.store.db.prepare('INSERT OR REPLACE INTO provider_records(world_id_hash,manifest_hash,seq,providers,signature,expires_at) VALUES(?,?,?,?,?,?)').run(row.world_id_hash, row.manifest_hash, row.seq, row.providers, row.signature, row.expires_at); imported += 1 }
      for (const row of data.catalog || []) { this.store.db.prepare('INSERT OR REPLACE INTO catalog_shards(shard_key,world_id_hash,manifest_hash,region,tags,updated_at) VALUES(?,?,?,?,?,?)').run(row.shard_key, row.world_id_hash, row.manifest_hash, row.region || null, row.tags || '[]', row.updated_at || now()); imported += 1 }
    })
    return { imported }
  }
  worlds() { return this.store.db.prepare("SELECT world_id_hash,manifest_hash,region,tags,updated_at FROM catalog_shards ORDER BY updated_at DESC").all() }
}