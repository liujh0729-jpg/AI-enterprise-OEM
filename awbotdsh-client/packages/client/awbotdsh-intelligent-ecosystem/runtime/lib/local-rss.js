import { randomUUID } from 'node:crypto'
import { randomToken, tokenHash, tokenHint } from './local-security.js'

function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function now() { return Date.now() }
function esc(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}
function xmlDate(value) { return new Date(Number(value) || Date.now()).toUTCString() }
function stripHtml(value) { return String(value || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 500) }
function imageMime(value) { return /^image\/(png|jpe?g|gif|webp|avif)$/i.test(String(value || '')) }

export class LocalRss {
  constructor(store, auth, content, baseUrl) {
    this.store = store; this.auth = auth; this.content = content; this.baseUrl = baseUrl
  }
  enabled() { return String(this.store.setting('rss_enabled', '0')) === '1' }
  publicEnabled() { return this.enabled() && String(this.store.setting('rss_public_enabled', '0')) === '1' }
  passwordEnabled() { return String(this.store.setting('access_password_enabled', '0')) === '1' }
  includeImages() { return String(this.store.setting('rss_include_images', '1')) === '1' }
  limit() { return Math.max(1, Math.min(Number(this.store.setting('rss_item_limit', '50')) || 50, 100)) }
  fullText() { return this.store.setting('rss_content_mode', 'SUMMARY') === 'FULL' }
  owner() { return this.auth.owner() }
  base() { return String(this.baseUrl() || '').replace(/\/$/, '') }

  createToken(ownerId, input = {}) {
    const owner = this.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可创建 RSS Token')
    const feedType = text(input.feedType, 16).toUpperCase() || 'WORLD'
    if (!['WORLD', 'BLOG', 'ALBUM', 'MYSTERY'].includes(feedType)) throw new Error('不支持的 Feed 类型')
    const scope = text(input.scope, 16).toUpperCase() || 'OWNER'
    if (!['OWNER', 'FOLLOWERS', 'FRIENDS', 'MYSTERY'].includes(scope)) throw new Error('不支持的 Token 范围')
    const feedId = input.feedId ? text(input.feedId, 80) : null
    if (feedType === 'MYSTERY' && !feedId) throw new Error('秘境 Feed 必须指定秘境 ID')
    let worldUserId = null
    if (scope !== 'OWNER') {
      const user = this.auth.userById(input.worldUserId)
      if (!user || user.role !== 'MEMBER' || user.status !== 'ACTIVE') throw new Error('Token 必须绑定有效成员')
      if (scope === 'MYSTERY' && !this.store.db.prepare("SELECT 1 FROM mystery_members WHERE mystery_id=? AND world_user_id=? AND status='ACTIVE'").get(feedId, user.id)) throw new Error('该成员未加入秘境')
      worldUserId = user.id
    }
    const token = randomToken(32); const at = now(); const id = randomUUID()
    const expiresAt = Number(input.expiresAt) > at ? Number(input.expiresAt) : null
    this.store.db.prepare('INSERT INTO rss_tokens(id,token_hash,token_hint,world_user_id,feed_type,feed_id,scope,label,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(id, tokenHash(token), tokenHint(), worldUserId, feedType, feedId, scope, text(input.label, 80), expiresAt, at)
    return { id, token, tokenHint: this.store.db.prepare('SELECT token_hint FROM rss_tokens WHERE id=?').get(id).token_hint, feedType, feedId, scope, expiresAt, url: this.feedUrl(feedType, feedId, token) }
  }
  tokens() {
    return this.store.db.prepare('SELECT id,token_hint,world_user_id,feed_type,feed_id,scope,label,expires_at,last_access_at,revoked_at,created_at FROM rss_tokens ORDER BY created_at DESC').all()
  }
  revokeToken(ownerId, id) {
    const owner = this.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可撤销 RSS Token')
    this.store.db.prepare('UPDATE rss_tokens SET revoked_at=? WHERE id=?').run(now(), id)
    return { revoked: true, id }
  }
  resolveToken(token) {
    if (!token) return null
    const owner = this.owner(); if (!owner) return null
    const row = this.store.db.prepare('SELECT * FROM rss_tokens WHERE token_hash=?').get(tokenHash(token))
    if (!row || row.revoked_at || (row.expires_at && row.expires_at <= now())) return null
    const user = row.world_user_id ? this.auth.userById(row.world_user_id) : null
    if (row.scope !== 'OWNER' && (!user || user.status !== 'ACTIVE')) return null
    if (row.scope === 'FOLLOWERS' && !this.content.follows(user.id, owner.id)) return null
    if (row.scope === 'FRIENDS' && !this.content.friends(user.id, owner.id)) return null
    if (row.scope === 'MYSTERY') {
      if (!row.feed_id) return null
      const mystery = this.store.db.prepare('SELECT * FROM mysteries WHERE id=?').get(row.feed_id)
      if (!mystery || mystery.status !== 'OPEN') return null
      if (!this.store.db.prepare("SELECT 1 FROM mystery_members WHERE mystery_id=? AND world_user_id=? AND status='ACTIVE'").get(row.feed_id, user.id)) return null
    }
    this.store.db.prepare('UPDATE rss_tokens SET last_access_at=? WHERE id=?').run(now(), row.id)
    return { token: row, user: user || owner }
  }
  feedUrl(type, id, token) {
    const base = this.base()
    if (token) return `${base}/rss/subscribe/${encodeURIComponent(token)}.xml`
    if (type === 'WORLD') return `${base}/rss.xml`
    if (type === 'BLOG') return `${base}/rss/blog.xml`
    if (type === 'ALBUM') return `${base}/rss/album.xml`
    if (type === 'MYSTERY' && id) return `${base}/rss/mystery/${encodeURIComponent(id)}.xml`
    return `${base}/rss.xml`
  }
  items(type, viewer, id = null) {
    if (type === 'MYSTERY') return this.mysteryItems(viewer, id)
    const kinds = type === 'BLOG' ? ['blog'] : type === 'ALBUM' ? ['gallery', 'video'] : ['blog', 'page', 'gallery', 'video']
    const rows = []
    for (const kind of kinds) rows.push(...this.content.list(kind, viewer, 100))
    return rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, this.limit())
  }
  mysteryItems(viewer, mysteryId) {
    const rows = this.store.db.prepare("SELECT p.*, g.name AS group_name, m.name AS mystery_name FROM mystery_group_posts p JOIN mystery_groups g ON g.id=p.group_id JOIN mysteries m ON m.id=g.mystery_id WHERE m.status='OPEN' AND p.status='VISIBLE' AND (? IS NULL OR m.id=?) ORDER BY p.created_at DESC LIMIT ?").all(mysteryId || null, mysteryId || null, this.limit())
    return rows.filter((row) => {
      if (!viewer) return false
      if (viewer.role === 'OWNER') return true
      return !!this.store.db.prepare("SELECT 1 FROM mystery_members WHERE mystery_id=? AND world_user_id=? AND status='ACTIVE'").get(row.mystery_id, viewer.id)
    }).map((row) => ({ id: row.id, kind: 'mystery', title: row.title || row.group_name, body: row.body, updatedAt: row.updated_at }))
  }
  assets(contentId) {
    return this.store.db.prepare('SELECT f.id,f.mime,f.size FROM content_assets ca JOIN files f ON f.id=ca.file_id WHERE ca.content_id=? AND ca.position>=0 ORDER BY ca.position LIMIT 4').all(contentId).filter((row) => imageMime(row.mime))
  }
  mediaUrl(token, contentId, fileId) {
    const base = this.base()
    return token
      ? `${base}/rss/media/${encodeURIComponent(token)}/${encodeURIComponent(contentId)}/${encodeURIComponent(fileId)}`
      : `${base}/rss/media/public/${encodeURIComponent(contentId)}/${encodeURIComponent(fileId)}`
  }
  itemXml(row, link, token = null) {
    const summary = stripHtml(row.body)
    const description = this.fullText() ? String(row.body || '') : summary
    let media = ''
    if (this.includeImages() && row.kind !== 'mystery') {
      for (const asset of this.assets(row.id)) {
        const url = esc(this.mediaUrl(token, row.id, asset.id))
        media += `<enclosure url="${url}" type="${esc(asset.mime)}" length="${Number(asset.size) || 0}"/><media:content url="${url}" type="${esc(asset.mime)}" medium="image"/><media:thumbnail url="${url}"/>`
      }
    }
    return `<item><title>${esc(row.title)}</title><link>${esc(`${link}#${encodeURIComponent(row.id)}`)}</link><guid isPermaLink="false">${esc(`${this.store.get('world_id')}:${row.kind}:${row.id}`)}</guid><pubDate>${xmlDate(row.updatedAt)}</pubDate><description>${esc(description)}</description>${this.fullText() ? `<content:encoded><![CDATA[${String(row.body || '').replace(/]]>/g, ']]]]><![CDATA[>')}]]></content:encoded>` : ''}${media}</item>`
  }
  feedXml(rows, title, link, options = {}) {
    const items = rows.map((row) => this.itemXml(row, link, options.token || null)).join('')
    return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>${esc(title)}</title><link>${esc(link)}</link><description>${esc(title)}</description><language>zh-cn</language><lastBuildDate>${xmlDate(now())}</lastBuildDate><ttl>60</ttl>${items}</channel></rss>`
  }
  generate(type, viewer, id = null, options = {}) {
    const title = text(this.store.setting('name', '小世界'), 80)
    const rows = this.items(type, viewer, id)
    const suffix = type === 'BLOG' ? '博客' : type === 'ALBUM' ? '相册' : type === 'MYSTERY' ? '秘境' : '世界'
    return this.feedXml(rows, `${title} · ${suffix}`, `${this.base()}/`, options)
  }
  lastModified(type, viewer, id = null) {
    const rows = this.items(type, viewer, id)
    return rows.reduce((max, row) => Math.max(max, Number(row.updatedAt) || 0), 0)
  }
  clientFeeds(viewer) {
    return ['WORLD', 'BLOG', 'ALBUM', 'MYSTERY'].map((type) => ({ type, title: type, url: this.feedUrl(type) }))
  }
  ownItems(viewer, type, id = null) {
    if (!viewer) throw new Error('请先登录')
    const feedKey = `own:${type}:${id || ''}`
    return this.items(type, viewer, id).map((row) => {
      const state = this.store.db.prepare('SELECT read_at,starred_at FROM rss_read_state WHERE world_user_id=? AND feed_key=? AND item_guid=?').get(viewer.id, feedKey, row.id)
      return { id: row.id, kind: row.kind, title: row.title, summary: stripHtml(row.body).slice(0, 300), updatedAt: row.updatedAt, readAt: state?.read_at || null, starredAt: state?.starred_at || null }
    })
  }
  markOwnRead(viewer, type, id, itemId, read = true, starred = false) {
    if (!viewer) throw new Error('请先登录')
    const feedKey = `own:${text(type, 16).toUpperCase()}:${text(id, 80)}`
    const exists = this.items(text(type, 16).toUpperCase(), viewer, id || null).some((row) => row.id === itemId)
    if (!exists) throw new Error('条目不存在')
    this.store.db.prepare('INSERT INTO rss_read_state(world_user_id,feed_key,item_guid,read_at,starred_at) VALUES(?,?,?,?,?) ON CONFLICT(world_user_id,feed_key,item_guid) DO UPDATE SET read_at=excluded.read_at,starred_at=excluded.starred_at')
      .run(viewer.id, feedKey, text(itemId, 120), read ? now() : null, starred ? now() : null)
    return { ok: true }
  }
}