import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'node:crypto'

function now() { return Date.now() }
function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function id(value) { const result = text(value, 100); if (!/^[a-zA-Z0-9_-]+$/.test(result)) throw new Error('无效 ID'); return result }
function hash(value) { return createHash('sha256').update(String(value)).digest('hex') }

function encrypt(keyBase64, plaintext) {
  const key = Buffer.from(keyBase64, 'base64')
  if (key.length !== 32) throw new Error('频道密钥无效')
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return {
    nonce: nonce.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  }
}
function decrypt(keyBase64, payload) {
  const key = Buffer.from(keyBase64, 'base64')
  if (key.length !== 32) throw new Error('频道密钥无效')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(payload.nonce, 'base64'))
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(payload.ciphertext, 'base64')), decipher.final()]).toString('utf8')
}
function deriveWrap(shared) {
  return Buffer.from(hkdfSync('sha256', shared, Buffer.from('small-world-channel'), 'block-key-wrap', 32))
}
function wrapChannelKey(channelKey, guestPublicKey) {
  const ephemeral = generateKeyPairSync('x25519')
  const shared = diffieHellman({
    privateKey: ephemeral.privateKey,
    publicKey: createPublicKey({ key: Buffer.from(guestPublicKey, 'base64'), format: 'der', type: 'spki' }),
  })
  return {
    ephemeralPublicKey: ephemeral.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    ...encrypt(deriveWrap(shared).toString('base64'), channelKey),
  }
}
function unwrapChannelKey(keyWrap, guestPrivateKey) {
  const shared = diffieHellman({
    privateKey: createPrivateKey({ key: Buffer.from(guestPrivateKey, 'base64'), format: 'der', type: 'pkcs8' }),
    publicKey: createPublicKey({ key: Buffer.from(keyWrap.ephemeralPublicKey, 'base64'), format: 'der', type: 'spki' }),
  })
  return decrypt(deriveWrap(shared).toString('base64'), keyWrap)
}
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000

export class LocalChannels {
  constructor(store, auth, social) { this.store = store; this.auth = auth; this.social = social }

  create(ownerId, input = {}) {
    const owner = this.auth.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可创建私有频道')
    const roomId = id(input.roomId)
    const room = this.store.db.prepare("SELECT id FROM chat_rooms WHERE id=? AND status='ACTIVE'").get(roomId)
    if (!room) throw new Error('聊天室不存在')
    const name = text(input.name, 80)
    if (!name) throw new Error('频道名称不能为空')
    const entryUrl = text(input.entryUrl, 500)
    if (!/^https?:\/\/[^\s]+$/i.test(entryUrl)) throw new Error('频道入口必须是 http/https 地址')
    const channelId = randomUUID(); const at = now()
    this.store.db.prepare('INSERT INTO private_channels(id,room_id,name,summary,listed,entry_url,channel_key,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(channelId, roomId, name, text(input.summary, 500), input.listed === false ? 0 : 1, entryUrl.replace(/\/$/, ''), randomBytes(32).toString('base64'), at)
    return this.get(channelId)
  }

  channelKey(channelId) {
    const row = this.store.db.prepare('SELECT channel_key FROM private_channels WHERE id=?').get(id(channelId))
    if (!row) throw new Error('频道不存在')
    if (!row.channel_key) {
      const key = randomBytes(32).toString('base64')
      this.store.db.prepare('UPDATE private_channels SET channel_key=? WHERE id=?').run(key, channelId)
      return key
    }
    return row.channel_key
  }

  guestKeypair() {
    const row = this.store.db.prepare('SELECT public_key,private_key FROM channel_guest_keys WHERE id=1').get()
    if (row) return { publicKey: row.public_key, privateKey: row.private_key }
    const pair = generateKeyPairSync('x25519')
    const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
    const privateKey = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
    this.store.db.prepare('INSERT INTO channel_guest_keys(id,public_key,private_key,created_at) VALUES(1,?,?,?)').run(publicKey, privateKey, now())
    return { publicKey, privateKey }
  }

  unwrapChannelKey(keyWrap, guestPrivateKey) {
    if (!keyWrap?.ephemeralPublicKey) throw new Error('频道密钥封装缺失')
    return unwrapChannelKey(keyWrap, guestPrivateKey)
  }

  encryptFeed(channelId, feed, issuedAt = now()) {
    const key = this.channelKey(channelId)
    return { channelId: id(channelId), cipher: 'AES-256-GCM', issuedAt, ...encrypt(key, JSON.stringify(feed)) }
  }

  decryptFeed(subscription, envelope) {
    if (!envelope || envelope.cipher !== 'AES-256-GCM' || !subscription?.channelKey) throw new Error('频道密文不正确')
    const feed = JSON.parse(decrypt(subscription.channelKey, envelope))
    if (feed.channel?.id && feed.channel.id !== subscription.channelId) throw new Error('频道密文不匹配')
    return feed
  }

  get(channelId) {
    const row = this.store.db.prepare('SELECT * FROM private_channels WHERE id=?').get(id(channelId))
    if (!row) throw new Error('频道不存在')
    return { id: row.id, roomId: row.room_id, name: row.name, summary: row.summary, listed: !!row.listed, entryUrl: row.entry_url, createdAt: row.created_at }
  }

  list(viewer) {
    const owner = this.auth.owner()
    const rows = owner && viewer?.id === owner.id
      ? this.store.db.prepare('SELECT * FROM private_channels ORDER BY created_at DESC').all()
      : this.store.db.prepare('SELECT * FROM private_channels WHERE listed=1 ORDER BY created_at DESC').all()
    return rows.map((row) => ({ id: row.id, roomId: row.room_id, name: row.name, summary: row.summary, listed: !!row.listed, entryUrl: row.entry_url, createdAt: row.created_at }))
  }

  createInvite(ownerId, channelId, input = {}) {
    const owner = this.auth.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可创建邀请码')
    const channel = this.get(channelId)
    const code = randomBytes(9).toString('base64url')
    const at = now()
    const maxUses = Math.min(Math.max(Number(input.maxUses) || 1, 1), 100)
    const expiresAt = Number(input.expiresAt) > at ? Number(input.expiresAt) : at + INVITE_TTL_MS
    this.store.db.prepare('INSERT INTO private_channel_invites(code_hash,channel_id,expires_at,max_uses,used_count,created_at) VALUES(?,?,?,?,0,?)')
      .run(hash(code), channel.id, expiresAt, maxUses, at)
    return { code, channelId: channel.id, expiresAt, maxUses }
  }

  redeem(channelId, code, subscriber = {}) {
    const channel = this.get(channelId)
    const codeHash = hash(text(code, 128))
    const invite = this.store.db.prepare('SELECT * FROM private_channel_invites WHERE code_hash=? AND channel_id=?').get(codeHash, channel.id)
    if (!invite || invite.expires_at < now() || invite.used_count >= invite.max_uses) throw new Error('邀请码无效或已过期')
    const consumed = this.store.db.prepare('UPDATE private_channel_invites SET used_count=used_count+1 WHERE code_hash=? AND used_count<max_uses').run(codeHash)
    if (!consumed.changes) throw new Error('邀请码已被使用')
    const token = randomBytes(32).toString('base64url'); const at = now()
    const subscriberId = randomUUID()
    this.store.db.prepare('INSERT INTO private_channel_subscribers(id,channel_id,subscriber_world_id,subscriber_name,subscriber_public_key,token_hash,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(subscriberId, channel.id, text(subscriber.worldId, 80), text(subscriber.name, 80), text(subscriber.publicKey, 100), hash(token), at + TOKEN_TTL_MS, at)
    const keyWrap = subscriber.encryptionPublicKey
      ? wrapChannelKey(this.channelKey(channel.id), text(subscriber.encryptionPublicKey, 200))
      : null
    return { token, expiresAt: at + TOKEN_TTL_MS, channel: { id: channel.id, name: channel.name, summary: channel.summary, roomId: channel.roomId }, keyWrap }
  }

  feed(channelId, token) {
    const channel = this.get(channelId)
    const subscriber = this.store.db.prepare('SELECT * FROM private_channel_subscribers WHERE token_hash=? AND channel_id=?').get(hash(text(token, 128)), channel.id)
    if (!subscriber || subscriber.expires_at < now()) throw new Error('订阅凭证无效或已过期')
    const rows = this.store.db.prepare("SELECT m.id,m.body,m.created_at,u.display_name,u.username FROM chat_room_messages m JOIN world_users u ON u.id=m.author_world_user_id WHERE m.room_id=? AND m.status='VISIBLE' ORDER BY m.created_at DESC LIMIT 200").all(channel.roomId).reverse()
    return {
      channel: { id: channel.id, name: channel.name, summary: channel.summary },
      messages: rows.map((row) => ({ id: row.id, author: row.display_name || row.username, body: row.body, createdAt: row.created_at })),
    }
  }

  upsertCards(list) {
    const at = now()
    this.store.transaction(() => {
      for (const raw of Array.isArray(list) ? list : []) {
        const cardId = text(raw?.id, 100)
        if (!cardId) continue
        this.store.db.prepare(`INSERT INTO channel_cards_cache(id,host_world_id,room_id,title,summary,entry_url,public_key,signature,payload_json,fetched_at)
          VALUES(?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET title=excluded.title,summary=excluded.summary,entry_url=excluded.entry_url,payload_json=excluded.payload_json,fetched_at=excluded.fetched_at`)
          .run(cardId, text(raw.hostWorldId, 80), text(raw.roomId, 80), text(raw.title, 120), text(raw.summary, 500), text(raw.entryUrl, 500), text(raw.publicKey, 100), text(raw.signature, 500), JSON.stringify(raw.payload || {}), at)
      }
    })
  }

  cards() {
    return this.store.db.prepare('SELECT * FROM channel_cards_cache ORDER BY fetched_at DESC LIMIT 100').all().map((row) => ({
      id: row.id, hostWorldId: row.host_world_id, roomId: row.room_id, title: row.title, summary: row.summary,
      entryUrl: row.entry_url, publicKey: row.public_key, signature: row.signature,
      payload: (() => { try { return JSON.parse(row.payload_json) } catch { return null } })(),
    }))
  }

  saveSubscription(card, token, channelKey = '') {
    const at = now()
    this.store.db.prepare('INSERT INTO private_channel_subscriptions(channel_id,entry_url,token,card_json,channel_key,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(channel_id) DO UPDATE SET entry_url=excluded.entry_url,token=excluded.token,card_json=excluded.card_json,channel_key=excluded.channel_key,updated_at=excluded.updated_at')
      .run(card.id, String(card.entryUrl).replace(/\/$/, ''), token, JSON.stringify(card), channelKey, at)
    return { channelId: card.id, updatedAt: at }
  }

  subscriptions() {
    return this.store.db.prepare('SELECT * FROM private_channel_subscriptions ORDER BY updated_at DESC').all().map((row) => ({
      channelId: row.channel_id, entryUrl: row.entry_url, token: row.token, channelKey: row.channel_key || '',
      card: (() => { try { return JSON.parse(row.card_json) } catch { return null } })(), updatedAt: row.updated_at,
    }))
  }

  upsertMessages(channelId, messages) {
    this.store.transaction(() => {
      for (const raw of Array.isArray(messages) ? messages : []) {
        const messageId = text(raw?.id, 100)
        if (!messageId) continue
        this.store.db.prepare('INSERT OR IGNORE INTO private_channel_messages(channel_id,message_id,author,body,created_at) VALUES(?,?,?,?,?)')
          .run(id(channelId), messageId, text(raw.author, 80), text(raw.body, 4000), Number(raw.createdAt) || now())
      }
    })
  }

  messages(channelId) {
    return this.store.db.prepare('SELECT message_id,author,body,created_at FROM private_channel_messages WHERE channel_id=? ORDER BY created_at ASC LIMIT 500').all(id(channelId))
      .map((row) => ({ id: row.message_id, author: row.author, body: row.body, createdAt: row.created_at }))
  }
}
