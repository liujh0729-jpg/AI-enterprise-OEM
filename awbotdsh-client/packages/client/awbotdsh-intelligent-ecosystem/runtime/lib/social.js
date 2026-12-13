import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import { isGlobalUnicastIPv6 } from './network.js'

const MAX_REMOTE_FEED_BYTES = 4 * 1024 * 1024

function remoteOrigin(value) {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('invalid channel address')
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : ''
  if (!isGlobalUnicastIPv6(host)) throw new Error('channel address must be a global unicast IPv6 origin')
  return url.origin
}

const CONTENT_KINDS = new Set(['article', 'gallery', 'video', 'audio', 'file', 'live', 'event', 'blog', 'page'])
const BOT_CAPABILITIES = new Set(['chat.reply', 'chat.draft', 'content.draft', 'comment.draft', 'content.publish', 'message.send', 'file.read', 'tool.execute'])
const BOT_VISIBILITIES = new Set(['PRIVATE', 'CHANNEL', 'PUBLIC'])
const SAFE_BOT_ACTIONS = new Set(['chat.draft', 'content.draft', 'comment.draft'])

function text(value, fallback = '', max = 10000) {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'string') throw new Error('invalid text field')
  const result = value.trim()
  if (result.length > max) throw new Error(`text field exceeds ${max} characters`)
  return result
}
function required(value, label, max = 10000) {
  const result = text(value, '', max)
  if (!result) throw new Error(`${label} is required`)
  return result
}
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
}
function digest(value) { return createHash('sha256').update(value).digest('hex') }
function eventHash(payload) { return digest(canonical(payload)) }
function parseJson(value, fallback) {
  try { return JSON.parse(value) } catch { return fallback }
}

export class SocialService {
  constructor(store, adapter = {}) {
    this.store = store
    this.adapter = adapter
    this.ready = null
    this.privateKey = null
  }

  async ensure() {
    this.ready ??= this.ensureIdentity().catch((error) => { this.ready = null; throw error })
    return this.ready
  }

  async ensureIdentity() {
    if (typeof this.adapter.getCredential !== 'function' || typeof this.adapter.setCredential !== 'function') throw new Error('secure credential adapter unavailable')
    const existing = this.store.db.prepare('SELECT * FROM social_identities ORDER BY created_at LIMIT 1').get()
    const stored = await this.adapter.getCredential('small-world-social-identity')
    if (existing && !stored) throw new Error('social identity private key is unavailable')
    if (!stored && existing) throw new Error('social identity private key is unavailable')
    let privateKey = stored
    if (!privateKey) {
      const pair = generateKeyPairSync('ed25519')
      privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
      await this.adapter.setCredential('small-world-social-identity', privateKey)
    }
    this.privateKey = privateKey
    const publicKey = createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64')
    if (existing) {
      if (existing.public_key !== publicKey) throw new Error('social identity key mismatch')
      return existing
    }
    const identity = { id: randomUUID(), public_key: publicKey, display_name: text(this.store.setting('name'), '小世界', 80), bio: '', created_at: Date.now() }
    this.store.db.prepare('INSERT OR IGNORE INTO social_identities(id,public_key,display_name,bio,created_at) VALUES(?,?,?,?,?)').run(identity.id, identity.public_key, identity.display_name, identity.bio, identity.created_at)
    return this.store.db.prepare('SELECT * FROM social_identities ORDER BY created_at LIMIT 1').get()
  }

  signPayload(payload) {
    if (!this.privateKey) throw new Error('social identity is not initialized')
    return sign(null, Buffer.from(canonical(payload)), createPrivateKey(this.privateKey)).toString('base64')
  }

  verifyPayload(publicKey, payload, signature) {
    try {
      const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' })
      return verify(null, Buffer.from(canonical(payload)), key, Buffer.from(signature, 'base64'))
    } catch { return false }
  }

  async status() {
    const identity = await this.ensure()
    return {
      identity,
      counts: {
        channels: this.store.db.prepare('SELECT COUNT(*) AS value FROM social_channels').get().value,
        contents: this.store.db.prepare('SELECT COUNT(*) AS value FROM social_contents WHERE deleted_at IS NULL').get().value,
        subscriptions: this.store.db.prepare('SELECT COUNT(*) AS value FROM social_subscriptions').get().value,
        conversations: this.store.db.prepare('SELECT COUNT(*) AS value FROM social_chat_conversations').get().value,
        bots: this.store.db.prepare('SELECT COUNT(*) AS value FROM social_bots WHERE revoked_at IS NULL').get().value,
      },
    }
  }

  async updateProfile(input = {}) {
    const identity = await this.ensure()
    const displayName = required(input.displayName, 'display name', 80)
    const bio = text(input.bio, '', 1000)
    this.store.db.prepare('UPDATE social_identities SET display_name=?,bio=? WHERE id=?').run(displayName, bio, identity.id)
    return this.store.db.prepare('SELECT * FROM social_identities WHERE id=?').get(identity.id)
  }

  async createChannel(input = {}) {
    const identity = await this.ensure()
    const name = required(input.name, 'channel name', 80)
    const description = text(input.description, '', 1000)
    const visibility = text(input.visibility, 'PUBLIC', 20)
    const commentPolicy = text(input.commentPolicy, 'OPEN', 20)
    if (!['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'PRIVATE'].includes(visibility)) throw new Error('unsupported channel visibility')
    if (!['CLOSED', 'OPEN', 'MODERATED', 'SUBSCRIBERS'].includes(commentPolicy)) throw new Error('unsupported comment policy')
    const now = Date.now()
    const channel = { id: randomUUID(), identity_id: identity.id, name, description, visibility, comment_policy: commentPolicy, position: 0, created_at: now, updated_at: now }
    this.store.db.prepare('INSERT INTO social_channels(id,identity_id,name,description,visibility,comment_policy,position,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(channel.id, channel.identity_id, channel.name, channel.description, channel.visibility, channel.comment_policy, channel.position, channel.created_at, channel.updated_at)
    return channel
  }

  async updateChannel(input = {}) {
    const identity = await this.ensure()
    const channel = this.ownedChannel(required(input.channelId, 'channel id', 100), identity.id)
    const name = required(input.name ?? channel.name, 'channel name', 80)
    const description = text(input.description ?? channel.description, '', 1000)
    const visibility = text(input.visibility ?? channel.visibility, 'PUBLIC', 20)
    const commentPolicy = text(input.commentPolicy ?? channel.comment_policy, 'OPEN', 20)
    if (!['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'PRIVATE'].includes(visibility)) throw new Error('unsupported channel visibility')
    if (!['CLOSED', 'OPEN', 'MODERATED', 'SUBSCRIBERS'].includes(commentPolicy)) throw new Error('unsupported comment policy')
    this.store.db.prepare('UPDATE social_channels SET name=?,description=?,visibility=?,comment_policy=?,updated_at=? WHERE id=?').run(name, description, visibility, commentPolicy, Date.now(), channel.id)
    return this.store.db.prepare('SELECT * FROM social_channels WHERE id=?').get(channel.id)
  }

  listChannels() {
    return this.store.db.prepare('SELECT * FROM social_channels ORDER BY position,created_at').all()
  }

  ownedChannel(id, identityId) {
    const channel = this.store.db.prepare('SELECT * FROM social_channels WHERE id=?').get(id)
    if (!channel) throw new Error('channel not found')
    if (channel.identity_id !== identityId) throw new Error('channel belongs to another identity')
    return channel
  }

  async createContent(input = {}) {
    const identity = await this.ensure()
    const channel = this.ownedChannel(required(input.channelId, 'channel id', 100), identity.id)
    const kind = text(input.kind, 'article', 20)
    if (!CONTENT_KINDS.has(kind)) throw new Error('unsupported content kind')
    const title = required(input.title, 'title', 300)
    const summary = text(input.summary, '', 1000)
    const body = text(input.body, '', 1_000_000)
    const visibility = text(input.visibility ?? channel.visibility, 'PUBLIC', 20)
    if (!['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'PRIVATE'].includes(visibility)) throw new Error('unsupported content visibility')
    const now = Date.now()
    const id = randomUUID()
    const payload = { type: 'Create', id, channelId: channel.id, identityId: identity.id, kind, title, summary, body, visibility, revision: 1, createdAt: now }
    const signature = this.signPayload(payload)
    const hash = eventHash(payload)
    this.store.transaction(() => {
      this.store.db.prepare('INSERT INTO social_contents(id,channel_id,identity_id,kind,title,summary,body,visibility,revision,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL)').run(id, channel.id, identity.id, kind, title, summary, body, visibility, 1, now, now)
      this.store.db.prepare('INSERT INTO social_content_revisions(content_id,revision,payload_json,event_hash,previous_hash,signature,created_at) VALUES(?,?,?,?,?,?,?)').run(id, 1, canonical(payload), hash, null, signature, now)
      this.store.db.prepare('INSERT INTO social_outbox(id,kind,aggregate_id,payload_json,event_hash,signature,created_at,sent_at) VALUES(?,?,?,?,?,?,?,NULL)').run(randomUUID(), 'Create', id, canonical(payload), hash, signature, now)
    })
    return this.store.db.prepare('SELECT * FROM social_contents WHERE id=?').get(id)
  }

  async updateContent(input = {}) {
    const identity = await this.ensure()
    const content = this.store.db.prepare('SELECT * FROM social_contents WHERE id=?').get(required(input.contentId, 'content id', 100))
    if (!content || content.deleted_at) throw new Error('content not found')
    this.ownedChannel(content.channel_id, identity.id)
    const title = required(input.title ?? content.title, 'title', 300)
    const summary = text(input.summary ?? content.summary, '', 1000)
    const body = text(input.body ?? content.body, '', 1_000_000)
    const visibility = text(input.visibility ?? content.visibility, 'PUBLIC', 20)
    if (!['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'PRIVATE'].includes(visibility)) throw new Error('unsupported content visibility')
    const revision = content.revision + 1
    const now = Date.now()
    const payload = { type: 'Update', id: content.id, channelId: content.channel_id, identityId: identity.id, kind: content.kind, title, summary, body, visibility, revision, createdAt: content.created_at, updatedAt: now }
    const signature = this.signPayload(payload)
    const hash = eventHash(payload)
    const previous = this.store.db.prepare('SELECT event_hash FROM social_content_revisions WHERE content_id=? AND revision=?').get(content.id, content.revision)
    this.store.transaction(() => {
      this.store.db.prepare('UPDATE social_contents SET title=?,summary=?,body=?,visibility=?,revision=?,updated_at=? WHERE id=?').run(title, summary, body, visibility, revision, now, content.id)
      this.store.db.prepare('INSERT INTO social_content_revisions(content_id,revision,payload_json,event_hash,previous_hash,signature,created_at) VALUES(?,?,?,?,?,?,?)').run(content.id, revision, canonical(payload), hash, previous?.event_hash || null, signature, now)
      this.store.db.prepare('INSERT INTO social_outbox(id,kind,aggregate_id,payload_json,event_hash,signature,created_at,sent_at) VALUES(?,?,?,?,?,?,?,NULL)').run(randomUUID(), 'Update', content.id, canonical(payload), hash, signature, now)
    })
    return this.store.db.prepare('SELECT * FROM social_contents WHERE id=?').get(content.id)
  }

  async deleteContent(input = {}) {
    const identity = await this.ensure()
    const content = this.store.db.prepare('SELECT * FROM social_contents WHERE id=?').get(required(input.contentId, 'content id', 100))
    if (!content || content.deleted_at) throw new Error('content not found')
    this.ownedChannel(content.channel_id, identity.id)
    const revision = content.revision + 1
    const now = Date.now()
    const payload = { type: 'Delete', id: content.id, channelId: content.channel_id, identityId: identity.id, revision, createdAt: content.created_at, deletedAt: now }
    const signature = this.signPayload(payload)
    const hash = eventHash(payload)
    const previous = this.store.db.prepare('SELECT event_hash FROM social_content_revisions WHERE content_id=? AND revision=?').get(content.id, content.revision)
    this.store.transaction(() => {
      this.store.db.prepare('UPDATE social_contents SET revision=?,updated_at=?,deleted_at=? WHERE id=?').run(revision, now, now, content.id)
      this.store.db.prepare('INSERT INTO social_content_revisions(content_id,revision,payload_json,event_hash,previous_hash,signature,created_at) VALUES(?,?,?,?,?,?,?)').run(content.id, revision, canonical(payload), hash, previous?.event_hash || null, signature, now)
      this.store.db.prepare('INSERT INTO social_outbox(id,kind,aggregate_id,payload_json,event_hash,signature,created_at,sent_at) VALUES(?,?,?,?,?,?,?,NULL)').run(randomUUID(), 'Delete', content.id, canonical(payload), hash, signature, now)
    })
    return { deleted: true, id: content.id, revision }
  }

  listContents(input = {}) {
    const clauses = ['deleted_at IS NULL']
    const values = []
    if (input.channelId) { clauses.push('channel_id=?'); values.push(text(input.channelId, '', 100)) }
    if (input.kind) { clauses.push('kind=?'); values.push(text(input.kind, '', 20)) }
    return this.store.db.prepare(`SELECT * FROM social_contents WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC`).all(...values)
  }

  async getContent(input = {}) {
    const content = this.store.db.prepare('SELECT * FROM social_contents WHERE id=?').get(required(input.contentId ?? input.id, 'content id', 100))
    if (!content || content.deleted_at) throw new Error('content not found')
    const includeAll = input.includeAll === true
    const comments = this.store.db.prepare(includeAll ? 'SELECT * FROM social_comments WHERE content_id=? ORDER BY created_at' : "SELECT * FROM social_comments WHERE content_id=? AND status='APPROVED' ORDER BY created_at").all(content.id)
    const revisions = this.store.db.prepare('SELECT revision,event_hash,previous_hash,signature,created_at FROM social_content_revisions WHERE content_id=? ORDER BY revision').all(content.id)
    const channel = this.store.db.prepare('SELECT * FROM social_channels WHERE id=?').get(content.channel_id)
    return { ...content, channel, comments, revisions }
  }

  async subscribe(input = {}) {
    const channelAddress = required(input.channelAddress, 'channel address', 1000)
    const publicKey = required(input.publicKey, 'public key', 1000)
    const now = Date.now()
    const id = randomUUID()
    this.store.db.prepare('INSERT INTO social_subscriptions(id,channel_address,public_key,name,description,folder,created_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(channel_address,public_key) DO UPDATE SET name=excluded.name,description=excluded.description,folder=excluded.folder').run(id, channelAddress, publicKey, text(input.name, '', 120), text(input.description, '', 1000), text(input.folder, '', 120), now)
    return this.store.db.prepare('SELECT * FROM social_subscriptions WHERE channel_address=? AND public_key=?').get(channelAddress, publicKey)
  }

  unsubscribe(input = {}) {
    const id = required(input.subscriptionId, 'subscription id', 100)
    return { removed: this.store.db.prepare('DELETE FROM social_subscriptions WHERE id=?').run(id).changes > 0 }
  }

  listSubscriptions() {
    return this.store.db.prepare('SELECT * FROM social_subscriptions ORDER BY created_at DESC').all()
  }

  exportPublicFeed() {
    const identity = this.store.db.prepare('SELECT id,public_key,display_name,bio FROM social_identities ORDER BY created_at LIMIT 1').get()
    if (!identity) throw new Error('social identity is not initialized')
    const channels = this.listChannels().filter((channel) => channel.visibility === 'PUBLIC').map(({ id, name, description, visibility, comment_policy, created_at, updated_at }) => ({ id, name, description, visibility, commentPolicy: comment_policy, createdAt: created_at, updatedAt: updated_at }))
    const channelIds = new Set(channels.map((channel) => channel.id))
    const contents = this.listContents().filter((content) => content.visibility === 'PUBLIC' && channelIds.has(content.channel_id)).map((content) => ({
      id: content.id,
      channelId: content.channel_id,
      kind: content.kind,
      title: content.title,
      summary: content.summary,
      body: content.body,
      visibility: content.visibility,
      revision: content.revision,
      createdAt: content.created_at,
      updatedAt: content.updated_at,
      revisions: this.store.db.prepare('SELECT revision,payload_json,event_hash,previous_hash,signature,created_at FROM social_content_revisions WHERE content_id=? ORDER BY revision').all(content.id),
    }))
    return { version: 1, identity: { publicKey: identity.public_key, displayName: identity.display_name, bio: identity.bio }, channels, contents, exportedAt: Date.now() }
  }

  verifyRemoteFeed(publicKey, feed) {
    if (!feed || feed.version !== 1 || !feed.identity || feed.identity.publicKey !== publicKey) throw new Error('remote feed identity mismatch')
    if (!Array.isArray(feed.channels) || feed.channels.length > 200 || !Array.isArray(feed.contents) || feed.contents.length > 5000) throw new Error('invalid remote feed')
    const channels = new Map()
    for (const channel of feed.channels) {
      if (typeof channel?.id !== 'string' || channel.visibility !== 'PUBLIC' || typeof channel.name !== 'string') throw new Error('invalid remote channel')
      channels.set(channel.id, channel)
    }
    const contents = []
    for (const content of feed.contents) {
      if (typeof content?.id !== 'string' || typeof content.channelId !== 'string' || !channels.has(content.channelId) || content.visibility !== 'PUBLIC') throw new Error('invalid remote content')
      if (!Array.isArray(content.revisions) || !content.revisions.length || content.revisions.length > 100) throw new Error('invalid remote revisions')
      let previous = null
      let latest = null
      for (const revision of content.revisions) {
        if (!revision || typeof revision.payload_json !== 'string' || revision.payload_json.length > 1_100_000) throw new Error('invalid remote revision')
        const payload = parseJson(revision.payload_json, null)
        if (!payload || payload.id !== content.id || payload.channelId !== content.channelId || payload.revision !== revision.revision) throw new Error('remote payload mismatch')
        if (!this.verifyPayload(publicKey, payload, revision.signature)) throw new Error('invalid remote content signature')
        if (eventHash(payload) !== revision.event_hash) throw new Error('invalid remote event hash')
        if (revision.revision > 1 && revision.previous_hash !== previous) throw new Error('remote revision chain is broken')
        previous = revision.event_hash
        latest = { payload, revision }
      }
      if (!latest || latest.payload.type === 'Delete') continue
      if (latest.payload.title !== content.title || latest.payload.body !== content.body) throw new Error('remote content does not match signed payload')
      contents.push({
        remoteId: content.id,
        channelId: content.channelId,
        kind: text(content.kind, 'article', 20),
        title: required(content.title, 'remote title', 300),
        summary: text(content.summary, '', 1000),
        body: text(content.body, '', 1_000_000),
        visibility: 'PUBLIC',
        revision: latest.revision.revision,
        createdAt: Number(content.createdAt) || 0,
        updatedAt: Number(content.updatedAt) || 0,
        payloadJson: canonical(latest.payload),
        eventHash: latest.revision.event_hash,
        previousHash: latest.revision.previous_hash ?? null,
        signature: latest.revision.signature,
      })
    }
    return { channels: [...channels.values()], contents }
  }

  async syncSubscription(input = {}) {
    const subscription = this.store.db.prepare('SELECT * FROM social_subscriptions WHERE id=?').get(required(input.subscriptionId, 'subscription id', 100))
    if (!subscription) throw new Error('subscription not found')
    const origin = remoteOrigin(subscription.channel_address)
    const response = await fetch(`${origin}/api/social/export`, { headers: { accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(15000) })
    if (response.status !== 200) throw new Error(`remote node returned ${response.status}`)
    const declared = Number(response.headers.get('content-length') || 0)
    if (declared > MAX_REMOTE_FEED_BYTES) throw new Error('remote feed is too large')
    const raw = await response.text()
    if (Buffer.byteLength(raw) > MAX_REMOTE_FEED_BYTES) throw new Error('remote feed is too large')
    const feed = parseJson(raw, null)
    const verified = this.verifyRemoteFeed(subscription.public_key, feed)
    const now = Date.now()
    this.store.transaction(() => {
      this.store.db.prepare('DELETE FROM social_remote_contents WHERE subscription_id=?').run(subscription.id)
      const insert = this.store.db.prepare('INSERT INTO social_remote_contents(subscription_id,remote_id,channel_id,kind,title,summary,body,visibility,revision,created_at,updated_at,payload_json,event_hash,previous_hash,signature,fetched_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      for (const content of verified.contents) insert.run(subscription.id, content.remoteId, content.channelId, content.kind, content.title, content.summary, content.body, content.visibility, content.revision, content.createdAt, content.updatedAt, content.payloadJson, content.eventHash, content.previousHash, content.signature, now)
      this.store.db.prepare('UPDATE social_subscriptions SET synced_at=? WHERE id=?').run(now, subscription.id)
    })
    return { subscriptionId: subscription.id, channels: verified.channels.length, contents: verified.contents.length, syncedAt: now }
  }

  listRemoteContents(input = {}) {
    return this.store.db.prepare('SELECT * FROM social_remote_contents WHERE subscription_id=? ORDER BY updated_at DESC').all(required(input.subscriptionId, 'subscription id', 100))
  }

  async createComment(input = {}) {
    const identity = await this.ensure()
    const content = this.store.db.prepare('SELECT * FROM social_contents WHERE id=? AND deleted_at IS NULL').get(required(input.contentId, 'content id', 100))
    if (!content) throw new Error('content not found')
    const channel = this.ownedChannel(content.channel_id, content.identity_id)
    if (channel.comment_policy === 'CLOSED') throw new Error('comments are closed')
    const body = required(input.body, 'comment', 20000)
    let parentId = input.parentId ? text(input.parentId, '', 100) : null
    if (parentId) {
      const parent = this.store.db.prepare('SELECT id FROM social_comments WHERE id=? AND content_id=?').get(parentId, content.id)
      if (!parent) throw new Error('parent comment not found')
    }
    const now = Date.now()
    const id = randomUUID()
    const payload = { type: 'Comment', id, contentId: content.id, identityId: identity.id, parentId, body, createdAt: now }
    const signature = this.signPayload(payload)
    const hash = eventHash(payload)
    const status = channel.comment_policy === 'OPEN' ? 'APPROVED' : 'PENDING'
    this.store.db.prepare('INSERT INTO social_comments(id,content_id,identity_id,parent_id,body,status,event_hash,signature,created_at,moderated_at) VALUES(?,?,?,?,?,?,?,?,?,NULL)').run(id, content.id, identity.id, parentId, body, status, hash, signature, now)
    return this.store.db.prepare('SELECT * FROM social_comments WHERE id=?').get(id)
  }

  listComments(input = {}) {
    const contentId = required(input.contentId, 'content id', 100)
    const includeAll = input.includeAll === true
    return this.store.db.prepare(includeAll ? 'SELECT * FROM social_comments WHERE content_id=? ORDER BY created_at' : "SELECT * FROM social_comments WHERE content_id=? AND status='APPROVED' ORDER BY created_at").all(contentId)
  }

  moderateComment(input = {}) {
    const id = required(input.commentId, 'comment id', 100)
    const status = text(input.status, '', 20)
    if (!['APPROVED', 'REJECTED'].includes(status)) throw new Error('unsupported moderation status')
    const comment = this.store.db.prepare('SELECT * FROM social_comments WHERE id=?').get(id)
    if (!comment) throw new Error('comment not found')
    const content = this.store.db.prepare('SELECT * FROM social_contents WHERE id=?').get(comment.content_id)
    const channel = this.store.db.prepare('SELECT * FROM social_channels WHERE id=?').get(content.channel_id)
    const owner = this.store.db.prepare('SELECT id FROM social_identities ORDER BY created_at LIMIT 1').get()
    if (!owner || channel.identity_id !== owner.id) throw new Error('only the channel owner can moderate comments')
    this.store.db.prepare('UPDATE social_comments SET status=?,moderated_at=? WHERE id=?').run(status, Date.now(), id)
    return this.store.db.prepare('SELECT * FROM social_comments WHERE id=?').get(id)
  }

  async createConversation(input = {}) {
    const identity = await this.ensure()
    const kind = text(input.kind, 'PRIVATE', 20)
    if (!['PRIVATE', 'BOT'].includes(kind)) throw new Error('unsupported conversation kind')
    const peerIdentity = kind === 'BOT' ? `bot:${required(input.botId, 'bot id', 100)}` : required(input.peerIdentity, 'peer identity', 1000)
    const peerName = text(input.peerName, '', 120)
    const botId = kind === 'BOT' ? text(input.botId, '', 100) : null
    if (botId) {
      const bot = this.store.db.prepare('SELECT * FROM social_bots WHERE id=? AND revoked_at IS NULL').get(botId)
      if (!bot) throw new Error('bot not found')
    }
    const now = Date.now()
    const id = randomUUID()
    this.store.transaction(() => {
      this.store.db.prepare('INSERT INTO social_chat_conversations(id,kind,peer_identity,peer_name,bot_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(id, kind, peerIdentity, peerName, botId, now, now)
      this.store.db.prepare('INSERT INTO social_chat_members(conversation_id,identity_id,display_name,joined_at) VALUES(?,?,?,?)').run(id, identity.id, identity.display_name, now)
      if (peerIdentity !== identity.id) this.store.db.prepare('INSERT INTO social_chat_members(conversation_id,identity_id,display_name,joined_at) VALUES(?,?,?,?)').run(id, peerIdentity, peerName, now)
    })
    return this.store.db.prepare('SELECT * FROM social_chat_conversations WHERE id=?').get(id)
  }

  listConversations() {
    return this.store.db.prepare('SELECT * FROM social_chat_conversations ORDER BY updated_at DESC').all()
  }

  async sendMessage(input = {}) {
    const identity = await this.ensure()
    const conversationId = required(input.conversationId, 'conversation id', 100)
    const conversation = this.store.db.prepare('SELECT * FROM social_chat_conversations WHERE id=?').get(conversationId)
    if (!conversation) throw new Error('conversation not found')
    const membership = this.store.db.prepare('SELECT * FROM social_chat_members WHERE conversation_id=? AND identity_id=?').get(conversationId, identity.id)
    if (!membership) throw new Error('not a conversation member')
    const body = required(input.body, 'message', 20000)
    const last = this.store.db.prepare('SELECT sender_sequence,event_hash FROM social_chat_messages WHERE conversation_id=? AND sender_identity=? ORDER BY sender_sequence DESC LIMIT 1').get(conversationId, identity.id)
    const senderSequence = (last?.sender_sequence || 0) + 1
    const previousEventHash = last?.event_hash || null
    const now = Date.now()
    const id = randomUUID()
    const payload = { type: 'Message', id, conversationId, senderIdentity: identity.id, senderSequence, previousEventHash, body, createdAt: now }
    const signature = this.signPayload(payload)
    const hash = eventHash(payload)
    this.store.transaction(() => {
      this.store.db.prepare('INSERT INTO social_chat_messages(id,conversation_id,sender_identity,sender_sequence,body,previous_event_hash,event_hash,signature,created_at,acked_at) VALUES(?,?,?,?,?,?,?,?,?,NULL)').run(id, conversationId, identity.id, senderSequence, body, previousEventHash, hash, signature, now)
      this.store.db.prepare('UPDATE social_chat_conversations SET updated_at=? WHERE id=?').run(now, conversationId)
      this.store.db.prepare('INSERT INTO social_outbox(id,kind,aggregate_id,payload_json,event_hash,signature,created_at,sent_at) VALUES(?,?,?,?,?,?,?,NULL)').run(randomUUID(), 'Message', conversationId, canonical(payload), hash, signature, now)
    })
    return this.store.db.prepare('SELECT * FROM social_chat_messages WHERE id=?').get(id)
  }

  listMessages(input = {}) {
    const conversationId = required(input.conversationId, 'conversation id', 100)
    return this.store.db.prepare('SELECT * FROM social_chat_messages WHERE conversation_id=? ORDER BY created_at,sender_sequence').all(conversationId)
  }

  ackMessage(input = {}) {
    const messageId = required(input.messageId, 'message id', 100)
    const identityId = required(input.identityId, 'identity id', 1000)
    const message = this.store.db.prepare('SELECT * FROM social_chat_messages WHERE id=?').get(messageId)
    if (!message) throw new Error('message not found')
    const now = Date.now()
    this.store.transaction(() => {
      this.store.db.prepare('INSERT INTO social_chat_receipts(message_id,identity_id,acked_at) VALUES(?,?,?) ON CONFLICT(message_id,identity_id) DO UPDATE SET acked_at=excluded.acked_at').run(messageId, identityId, now)
      if (message.sender_identity === identityId) this.store.db.prepare('UPDATE social_chat_messages SET acked_at=? WHERE id=?').run(now, messageId)
    })
    return { acked: true, messageId, identityId }
  }

  botManifest(input = {}, identity, botId, createdAt) {
    const name = required(input.name, 'bot name', 80)
    const description = text(input.description, '', 1000)
    const visibility = text(input.visibility, 'PRIVATE', 20)
    if (!BOT_VISIBILITIES.has(visibility)) throw new Error('unsupported bot visibility')
    const capabilities = Array.isArray(input.capabilities) ? [...new Set(input.capabilities.map((value) => text(value, '', 50)))] : []
    if (capabilities.some((value) => !BOT_CAPABILITIES.has(value))) throw new Error('unsupported bot capability')
    const knowledgeScope = Array.isArray(input.knowledgeScope) ? input.knowledgeScope.map((value) => text(value, '', 100)).filter(Boolean).slice(0, 20) : []
    const tokenBudget = Number.isInteger(input.tokenBudget) && input.tokenBudget > 0 ? Math.min(input.tokenBudget, 1_000_000) : 10000
    return { id: botId, name, description, visibility, ownerIdentity: identity.id, publicKey: identity.public_key, capabilities, knowledgeScope, tokenBudget, createdAt }
  }

  async createBot(input = {}) {
    const identity = await this.ensure()
    const now = Date.now()
    const id = randomUUID()
    const manifest = this.botManifest(input, identity, id, now)
    const signature = this.signPayload(manifest)
    this.store.transaction(() => {
      this.store.db.prepare('INSERT INTO social_bots(id,owner_identity,public_key,name,description,visibility,manifest_json,signature,installed,created_at,updated_at,revoked_at) VALUES(?,?,?,?,?,?,?,?,0,?,?,NULL)').run(id, identity.id, identity.public_key, manifest.name, manifest.description, manifest.visibility, canonical(manifest), signature, now, now)
      this.store.db.prepare('INSERT INTO bot_grants(id,bot_id,grantee_identity,capabilities_json,knowledge_scope_json,token_budget,status,created_at,revoked_at) VALUES(?,?,?,?,?,?,\'ACTIVE\',?,NULL)').run(randomUUID(), id, identity.id, canonical(manifest.capabilities), canonical(manifest.knowledgeScope), manifest.tokenBudget, now)
    })
    return this.store.db.prepare('SELECT * FROM social_bots WHERE id=?').get(id)
  }

  async updateBot(input = {}) {
    const identity = await this.ensure()
    const bot = this.store.db.prepare('SELECT * FROM social_bots WHERE id=? AND revoked_at IS NULL').get(required(input.botId, 'bot id', 100))
    if (!bot || bot.owner_identity !== identity.id || bot.installed) throw new Error('bot cannot be updated')
    const manifest = this.botManifest({ ...parseJson(bot.manifest_json, {}), ...input }, identity, bot.id, bot.created_at)
    const signature = this.signPayload(manifest)
    this.store.db.prepare('UPDATE social_bots SET name=?,description=?,visibility=?,manifest_json=?,signature=?,updated_at=? WHERE id=?').run(manifest.name, manifest.description, manifest.visibility, canonical(manifest), signature, Date.now(), bot.id)
    return this.store.db.prepare('SELECT * FROM social_bots WHERE id=?').get(bot.id)
  }

  revokeBot(input = {}) {
    const id = required(input.botId, 'bot id', 100)
    const bot = this.store.db.prepare('SELECT * FROM social_bots WHERE id=?').get(id)
    if (!bot) throw new Error('bot not found')
    this.store.transaction(() => {
      this.store.db.prepare('UPDATE social_bots SET revoked_at=?,updated_at=? WHERE id=?').run(Date.now(), Date.now(), id)
      this.store.db.prepare("UPDATE bot_grants SET status='REVOKED',revoked_at=? WHERE bot_id=? AND status='ACTIVE'").run(Date.now(), id)
    })
    return { revoked: true, id }
  }

  async installBot(input = {}) {
    const manifest = parseJson(required(input.manifest, 'manifest', 100000), null)
    if (!manifest || typeof manifest !== 'object') throw new Error('invalid bot manifest')
    const publicKey = required(manifest.publicKey ?? input.publicKey, 'bot public key', 1000)
    const signature = required(input.signature, 'bot signature', 2000)
    if (!this.verifyPayload(publicKey, manifest, signature)) throw new Error('invalid bot signature')
    if (required(manifest.id, 'bot id', 100) !== text(manifest.id, '', 100)) throw new Error('invalid bot id')
    const existing = this.store.db.prepare('SELECT * FROM social_bots WHERE id=?').get(manifest.id)
    if (existing) {
      if (existing.public_key !== publicKey || existing.manifest_json !== canonical(manifest)) throw new Error('bot identity or manifest mismatch')
      return existing
    }
    const now = Date.now()
    const visibility = text(manifest.visibility, 'PRIVATE', 20)
    if (!BOT_VISIBILITIES.has(visibility)) throw new Error('unsupported bot visibility')
    const knowledgeScope = Array.isArray(manifest.knowledgeScope) ? manifest.knowledgeScope.map((value) => text(value, '', 100)).filter(Boolean).slice(0, 20) : []
    const tokenBudget = Number.isInteger(manifest.tokenBudget) && manifest.tokenBudget > 0 ? Math.min(manifest.tokenBudget, 1_000_000) : 10000
    const storedManifest = { ...manifest, visibility, knowledgeScope, tokenBudget }
    if (!this.verifyPayload(publicKey, storedManifest, signature)) throw new Error('invalid normalized bot signature')
    const capabilities = Array.isArray(storedManifest.capabilities) ? storedManifest.capabilities.map((value) => text(value, '', 50)) : []
    if (capabilities.some((value) => !BOT_CAPABILITIES.has(value))) throw new Error('unsupported bot capability')
    this.store.db.prepare('INSERT INTO social_bots(id,owner_identity,public_key,name,description,visibility,manifest_json,signature,installed,created_at,updated_at,revoked_at) VALUES(?,?,?,?,?,?,?,?,1,?,?,NULL)').run(storedManifest.id, text(storedManifest.ownerIdentity, '', 1000), publicKey, required(storedManifest.name, 'bot name', 80), text(storedManifest.description, '', 1000), visibility, canonical(storedManifest), signature, now, now)
    return this.store.db.prepare('SELECT * FROM social_bots WHERE id=?').get(manifest.id)
  }

  listBots() {
    return this.store.db.prepare('SELECT * FROM social_bots WHERE revoked_at IS NULL ORDER BY updated_at DESC').all()
  }

  async grantBot(input = {}) {
    const identity = await this.ensure()
    const botId = required(input.botId, 'bot id', 100)
    const bot = this.store.db.prepare('SELECT * FROM social_bots WHERE id=? AND revoked_at IS NULL').get(botId)
    if (!bot) throw new Error('bot not found')
    const capabilities = Array.isArray(input.capabilities) ? [...new Set(input.capabilities.map((value) => text(value, '', 50)))] : []
    if (capabilities.some((value) => !BOT_CAPABILITIES.has(value))) throw new Error('unsupported bot capability')
    const declared = parseJson(bot.manifest_json, {}).capabilities
    if (!Array.isArray(declared) || capabilities.some((value) => !declared.includes(value))) throw new Error('bot capability is not declared in its manifest')
    const knowledgeScope = Array.isArray(input.knowledgeScope) ? input.knowledgeScope.map((value) => text(value, '', 100)).filter(Boolean).slice(0, 20) : []
    const tokenBudget = Number.isInteger(input.tokenBudget) && input.tokenBudget > 0 ? Math.min(input.tokenBudget, 1_000_000) : 10000
    const now = Date.now()
    const id = randomUUID()
    this.store.transaction(() => {
      this.store.db.prepare("UPDATE bot_grants SET status='REVOKED',revoked_at=? WHERE bot_id=? AND grantee_identity=? AND status='ACTIVE'").run(now, botId, identity.id)
      this.store.db.prepare('INSERT INTO bot_grants(id,bot_id,grantee_identity,capabilities_json,knowledge_scope_json,token_budget,status,created_at,revoked_at) VALUES(?,?,?,?,?,?,\'ACTIVE\',?,NULL)').run(id, botId, identity.id, canonical(capabilities), canonical(knowledgeScope), tokenBudget, now)
    })
    return this.store.db.prepare('SELECT * FROM bot_grants WHERE id=?').get(id)
  }

  authorizeBotAction(input = {}) {
    const botId = required(input.botId, 'bot id', 100)
    const action = required(input.action, 'action', 100)
    const target = text(input.target, '', 1000)
    const bot = this.store.db.prepare('SELECT * FROM social_bots WHERE id=? AND revoked_at IS NULL').get(botId)
    if (!bot) throw new Error('bot not found')
    const grant = this.store.db.prepare("SELECT * FROM bot_grants WHERE bot_id=? AND status='ACTIVE' ORDER BY created_at DESC LIMIT 1").get(botId)
    if (!grant) throw new Error('bot has no active grant')
    const capabilities = parseJson(grant.capabilities_json, [])
    if (!capabilities.includes(action) && !capabilities.includes('*')) throw new Error('bot capability is not granted')
    const sensitive = !SAFE_BOT_ACTIONS.has(action)
    const confirmation = text(input.confirmation, '', 300)
    const status = sensitive && confirmation !== `ALLOW:${botId}:${action}` ? 'PENDING' : 'APPROVED'
    const id = randomUUID()
    const now = Date.now()
    this.store.db.prepare('INSERT INTO bot_actions(id,bot_id,conversation_id,action,target,status,detail_json,created_at,decided_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id, botId, text(input.conversationId, '', 100) || null, action, target, status, canonical({ confirmationRequired: sensitive }), now, status === 'APPROVED' ? now : null)
    return { id, status, confirmation: status === 'PENDING' ? `ALLOW:${botId}:${action}` : null }
  }

  decideBotAction(input = {}) {
    const id = required(input.actionId, 'action id', 100)
    const approve = input.approve === true
    const action = this.store.db.prepare('SELECT * FROM bot_actions WHERE id=?').get(id)
    if (!action || action.status !== 'PENDING') throw new Error('pending action not found')
    this.store.db.prepare('UPDATE bot_actions SET status=?,decided_at=? WHERE id=?').run(approve ? 'APPROVED' : 'DENIED', Date.now(), id)
    return this.store.db.prepare('SELECT * FROM bot_actions WHERE id=?').get(id)
  }

  listBotActions() {
    return this.store.db.prepare('SELECT * FROM bot_actions ORDER BY created_at DESC').all()
  }

  async dispatch(action, input = {}) {
    await this.ensure()
    switch (action) {
      case 'status': return this.status()
      case 'profile-update': return this.updateProfile(input)
      case 'channel-create': return this.createChannel(input)
      case 'channel-update': return this.updateChannel(input)
      case 'channel-list': return this.listChannels()
      case 'content-create': return this.createContent(input)
      case 'content-update': return this.updateContent(input)
      case 'content-delete': return this.deleteContent(input)
      case 'content-list': return this.listContents(input)
      case 'content-get': return this.getContent(input)
      case 'subscribe': return this.subscribe(input)
      case 'unsubscribe': return this.unsubscribe(input)
      case 'subscription-list': return this.listSubscriptions()
      case 'subscription-sync': return this.syncSubscription(input)
      case 'remote-content-list': return this.listRemoteContents(input)
      case 'feed-export': return this.exportPublicFeed()
      case 'comment-create': return this.createComment(input)
      case 'comment-list': return this.listComments(input)
      case 'comment-moderate': return this.moderateComment(input)
      case 'conversation-create': return this.createConversation(input)
      case 'conversation-list': return this.listConversations()
      case 'message-send': return this.sendMessage(input)
      case 'message-list': return this.listMessages(input)
      case 'message-ack': return this.ackMessage(input)
      case 'bot-create': return this.createBot(input)
      case 'bot-update': return this.updateBot(input)
      case 'bot-revoke': return this.revokeBot(input)
      case 'bot-install': return this.installBot(input)
      case 'bot-list': return this.listBots()
      case 'bot-grant': return this.grantBot(input)
      case 'bot-authorize': return this.authorizeBotAction(input)
      case 'bot-action-decide': return this.decideBotAction(input)
      case 'bot-action-list': return this.listBotActions()
      default: throw new Error('unknown social action')
    }
  }
}
