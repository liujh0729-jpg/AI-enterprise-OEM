import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { lookup } from 'node:dns/promises'
import net from 'node:net'
import path from 'node:path'

function now() { return Date.now() }
function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function hash(value) { return createHash('sha256').update(String(value)).digest('hex') }
function decodeEntities(value) {
  return String(value || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
}
function stripCdata(value) { return String(value || '').replace(/^<!\[CDATA\[|\]\]>$/g, '') }
function sanitizeHtml(value) {
  return stripCdata(value)
    .replace(/<\s*(script|style|iframe|object|embed|form|input|button|textarea|select)[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/<img\b([^>]*)\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))([^>]*)>/gi, (match, before, _all, double, single, bare, after) => {
      const src = double || single || bare || ''
      return /^https?:\/\//i.test(src) ? `<img${before} src="${src.replace(/"/g, '&quot;')}"${after}>` : ''
    })
}
function localPart(value) { return stripCdata(value).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() }
function dateValue(value) { const parsed = Date.parse(decodeEntities(stripCdata(value))); return Number.isFinite(parsed) ? parsed : null }
function tag(block, name) {
  const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i'))
  return match ? decodeEntities(stripCdata(match[1])) : ''
}
function attr(block, name) {
  const match = block.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'))
  return match ? decodeEntities(match[2] ?? match[3] ?? '') : ''
}
function imageUrls(block, content) {
  const urls = new Set()
  for (const match of block.matchAll(/<enclosure\b[^>]*>/gi)) {
    const url = attr(match[0], 'url'); const type = attr(match[0], 'type')
    if (url && (!type || type.startsWith('image/'))) urls.add(url)
  }
  for (const match of block.matchAll(/<media:(?:content|thumbnail)\b[^>]*>/gi)) {
    const url = attr(match[0], 'url'); const type = attr(match[0], 'type')
    if (url && (!type || type.startsWith('image/'))) urls.add(url)
  }
  for (const match of String(content || '').matchAll(/<img\b[^>]*src\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
    const url = match[2] ?? match[3]; if (url) urls.add(url)
  }
  return [...urls].slice(0, 5)
}
function isPrivateIp(address) {
  if (net.isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number)
    return a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 0
  }
  if (net.isIP(address) === 6) {
    const normalized = address.toLowerCase()
    return normalized === '::1' || normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe80:')
  }
  return true
}
function charsetFrom(contentType, xml) {
  const header = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType || '')?.[1]
  const declaration = /<\?xml[^>]*encoding\s*=\s*["']([^"']+)/i.exec(xml || '')?.[1]
  return (declaration || header || 'utf-8').toLowerCase()
}
function decodeBuffer(buffer, contentType) {
  const preliminary = buffer.toString('utf8', 0, Math.min(buffer.length, 2048))
  const charset = charsetFrom(contentType, preliminary)
  try { return new TextDecoder(charset, { fatal: false }).decode(buffer) } catch { return new TextDecoder('utf-8', { fatal: false }).decode(buffer) }
}
function repairEncoding(value) {
  let result = String(value || '').normalize('NFC')
  if (/锟斤拷|ï¿½|Ã.|â€|æµ/.test(result)) {
    try {
      const repaired = Buffer.from(result, 'latin1').toString('utf8')
      if (!/锟斤拷|ï¿½|Ã.|â€|æµ/.test(repaired)) result = repaired
    } catch {}
  }
  return result.replace(/\u0000/g, '').replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/[\u200B-\u200D\u202A-\u202E\u2060\uFEFF]/g, '')
}

export class LocalReader {
  constructor(store, auth, dataDir, options = {}) {
    this.store = store; this.auth = auth; this.dataDir = path.resolve(dataDir)
    this.fetchImpl = options.fetchImpl || fetch
    this.allowPrivate = options.allowPrivate === true
    this.keyFile = path.join(this.dataDir, 'keys', 'rss-url.key')
  }
  owner() { return this.auth.owner() }
  async key() {
    try { const value = await readFile(this.keyFile); if (value.length === 32) return value } catch {}
    await mkdir(path.dirname(this.keyFile), { recursive: true, mode: 0o700 })
    const value = randomBytes(32)
    await writeFile(this.keyFile, value, { mode: 0o600 }); await chmod(this.keyFile, 0o600)
    return value
  }
  async encrypt(value) {
    const key = await this.key(); const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv)
    const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]); const tag = cipher.getAuthTag()
    return Buffer.concat([iv, tag, data])
  }
  async decrypt(value) {
    const key = await this.key(); const buffer = Buffer.from(value); const iv = buffer.subarray(0, 12); const tag = buffer.subarray(12, 28); const data = buffer.subarray(28)
    const decipher = createDecipheriv('aes-256-gcm', key, iv); decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  }
  async assertSafeUrl(value) {
    let parsed
    try { parsed = new URL(value) } catch { throw new Error('无效的订阅 URL') }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('订阅只支持 http/https')
    if (parsed.username || parsed.password) throw new Error('订阅 URL 不能包含账号密码')
    if (this.allowPrivate) return parsed.href
    if (net.isIP(parsed.hostname)) { if (isPrivateIp(parsed.hostname)) throw new Error('不允许私网/回环地址'); return parsed.href }
    const addresses = await lookup(parsed.hostname, { all: true })
    if (!addresses.length || addresses.some((row) => isPrivateIp(row.address))) throw new Error('不允许私网/回环地址')
    return parsed.href
  }
  subscriptions() {
    return this.store.db.prepare('SELECT id,title,site_url,folder,enabled,fetch_interval_minutes,last_fetch_at,last_status,last_error,created_at FROM rss_subscriptions ORDER BY created_at DESC').all()
  }
  async addSubscription(ownerId, input = {}) {
    if (!this.owner() || this.owner().id !== ownerId) throw new Error('仅主人可管理订阅')
    const url = await this.assertSafeUrl(text(input.url, 2000))
    const urlHash = hash(url)
    const encrypted = await this.encrypt(url)
    const id = randomUUID(); const at = now()
    this.store.db.prepare('INSERT INTO rss_subscriptions(id,owner_world_user_id,feed_url_ciphertext,feed_url_hash,title,site_url,folder,enabled,fetch_interval_minutes,next_fetch_at,last_status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, ownerId, encrypted, urlHash, text(input.title, 120) || url, '', text(input.folder, 80), 1, Math.max(5, Number(input.fetchIntervalMinutes) || 30), at, 'PENDING', at, at)
    return { id, title: text(input.title, 120) || url, folder: text(input.folder, 80) }
  }
  removeSubscription(ownerId, id) {
    if (!this.owner() || this.owner().id !== ownerId) throw new Error('仅主人可管理订阅')
    this.store.db.prepare('DELETE FROM rss_subscriptions WHERE id=?').run(id)
    return { deleted: true, id }
  }
  async refresh(ownerId, id) {
    if (!this.owner() || this.owner().id !== ownerId) throw new Error('仅主人可管理订阅')
    const row = this.store.db.prepare('SELECT * FROM rss_subscriptions WHERE id=?').get(id)
    if (!row) throw new Error('订阅不存在')
    const url = await this.decrypt(row.feed_url_ciphertext)
    const headers = { 'user-agent': 'AWBotDSH-SmallWorld-RSS/1.0' }
    if (row.etag) headers['if-none-match'] = row.etag
    if (row.last_modified) headers['if-modified-since'] = row.last_modified
    let response
    try {
      response = await this.fetchImpl(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(10000) })
    } catch (error) {
      this.store.db.prepare("UPDATE rss_subscriptions SET last_status='ERROR',last_error=?,last_fetch_at=?,updated_at=? WHERE id=?").run(text(error.message, 500), now(), now(), id)
      throw error
    }
    if (response.status === 304) {
      this.store.db.prepare("UPDATE rss_subscriptions SET last_status='NOT_MODIFIED',last_fetch_at=?,updated_at=? WHERE id=?").run(now(), now(), id)
      return { notModified: true }
    }
    if (!response.ok) throw new Error(`订阅返回 ${response.status}`)
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length > 2 * 1024 * 1024) throw new Error('Feed 超过 2MB')
    const xml = repairEncoding(decodeBuffer(buffer, response.headers.get('content-type') || ''))
    const feed = this.parseFeed(xml)
    const at = now()
    const pendingImages = []
    this.store.transaction(() => {
      for (const item of feed.items) {
        if (!item.title && !item.link) continue
        const itemId = randomUUID()
        const guidHash = hash(item.guid || item.link)
        this.store.db.prepare('INSERT INTO rss_subscription_items(id,subscription_id,guid,guid_hash,title,link,summary,content_html,author,encoding,encoding_repaired,text_status,published_at,fetched_at,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(subscription_id,guid_hash) DO UPDATE SET title=excluded.title,link=excluded.link,summary=excluded.summary,content_html=excluded.content_html,author=excluded.author,published_at=excluded.published_at,fetched_at=excluded.fetched_at,status=\'VISIBLE\'')
          .run(itemId, id, item.guid, guidHash, item.title.slice(0, 500), item.link, item.summary, item.content, item.author, item.encoding, item.repaired ? 1 : 0, item.repaired ? 'REPAIRED' : 'OK', item.publishedAt, at, 'VISIBLE')
        if (item.images?.length) pendingImages.push({ guidHash, images: item.images })
      }
      this.store.db.prepare("UPDATE rss_subscriptions SET title=?,site_url=?,etag=?,last_modified=?,last_fetch_at=?,last_status='OK',last_error=NULL,updated_at=? WHERE id=?").run(feed.title || row.title, feed.siteUrl || row.site_url, response.headers.get('etag') || null, response.headers.get('last-modified') || null, at, at, id)
    })
    if (this.store.setting('rss_reader_image_mode', 'THUMBNAIL') !== 'NONE') {
      for (const pending of pendingImages) await this.cacheImages(id, pending.guidHash, pending.images)
    }
    return { refreshed: true, items: feed.items.length }
  }
  parseFeed(xml) {
    const title = tag(xml, 'title')
    const siteUrl = tag(xml, 'link')
    const blocks = [...xml.matchAll(/<item\b[\s\S]*?<\/item>/gi)].map((m) => m[0])
    const atom = [...xml.matchAll(/<entry\b[\s\S]*?<\/entry>/gi)].map((m) => m[0])
    const items = (blocks.length ? blocks : atom).map((block) => {
      const rawTitle = repairEncoding(tag(block, 'title'))
      const link = tag(block, 'link') || attr(block, 'href')
      const guid = tag(block, 'guid') || tag(block, 'id') || link
      const content = sanitizeHtml(tag(block, 'content:encoded') || tag(block, 'content') || tag(block, 'description') || tag(block, 'summary'))
      const summary = localPart(tag(block, 'description') || tag(block, 'summary')).slice(0, 500)
      return { title: rawTitle, link, guid: guid || link, content, summary, author: repairEncoding(tag(block, 'author') || tag(block, 'name')), publishedAt: dateValue(tag(block, 'pubDate') || tag(block, 'updated') || tag(block, 'published')), encoding: charsetFrom('', block), repaired: rawTitle !== tag(block, 'title'), images: imageUrls(block, content) }
    })
    return { title: repairEncoding(title), siteUrl, items }
  }
  async cacheImages(subscriptionId, itemGuidHash, urls) {
    for (const value of urls.slice(0, 3)) {
      try {
        const url = await this.assertSafeUrl(value)
        const response = await this.fetchImpl(url, { headers: { 'user-agent': 'AWBotDSH-SmallWorld-RSS/1.0' }, signal: AbortSignal.timeout(10000) })
        if (!response.ok) continue
        const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
        if (!/^image\/(jpeg|png|webp|gif|avif)$/.test(mime)) continue
        const buffer = Buffer.from(await response.arrayBuffer())
        if (buffer.length > 2 * 1024 * 1024) continue
        const mediaId = randomUUID(); const ext = mime.split('/')[1].replace('jpeg', 'jpg')
        const relative = path.join('rss-media', `${mediaId}.${ext}`); const target = path.join(this.dataDir, relative)
        await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, buffer)
        this.store.db.prepare('INSERT INTO rss_media(id,subscription_id,item_guid_hash,source_url_hash,local_path,mime,width,height,bytes,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(mediaId, subscriptionId, itemGuidHash, hash(url), relative, mime, null, null, buffer.length, 'READY', now())
      } catch {}
    }
  }
  async media(id) {
    const row = this.store.db.prepare("SELECT * FROM rss_media WHERE id=? AND status='READY'").get(id)
    if (!row?.local_path) throw new Error('图片不存在')
    return { ...row, file: path.join(this.dataDir, row.local_path) }
  }
  items(ownerId, subscriptionId = null) {
    if (!this.owner() || this.owner().id !== ownerId) throw new Error('仅主人可读取订阅')
    const rows = subscriptionId
      ? this.store.db.prepare("SELECT i.*,s.title AS feed_title FROM rss_subscription_items i JOIN rss_subscriptions s ON s.id=i.subscription_id WHERE i.subscription_id=? AND i.status='VISIBLE' ORDER BY COALESCE(i.published_at,i.fetched_at) DESC LIMIT 200").all(subscriptionId)
      : this.store.db.prepare("SELECT i.*,s.title AS feed_title FROM rss_subscription_items i JOIN rss_subscriptions s ON s.id=i.subscription_id WHERE i.status='VISIBLE' ORDER BY COALESCE(i.published_at,i.fetched_at) DESC LIMIT 200").all()
    return rows.map((row) => {
      const state = this.store.db.prepare('SELECT read_at,starred_at FROM rss_read_state WHERE world_user_id=? AND feed_key=? AND item_guid=?').get(ownerId, `sub:${row.subscription_id}`, row.guid_hash)
      const images = this.store.db.prepare("SELECT id,mime,width,height,bytes FROM rss_media WHERE subscription_id=? AND item_guid_hash=? AND status='READY'").all(row.subscription_id, row.guid_hash)
      return { id: row.id, subscriptionId: row.subscription_id, feedTitle: row.feed_title, title: row.title, link: row.link, summary: row.summary, contentHtml: row.content_html, author: row.author, textStatus: row.text_status, publishedAt: row.published_at, fetchedAt: row.fetched_at, readAt: state?.read_at || null, starredAt: state?.starred_at || null, images }
    })
  }
  mark(ownerId, itemId, read = true, starred = false) {
    if (!this.owner() || this.owner().id !== ownerId) throw new Error('仅主人可读取订阅')
    const item = this.store.db.prepare('SELECT * FROM rss_subscription_items WHERE id=?').get(itemId)
    if (!item) throw new Error('条目不存在')
    this.store.db.prepare('INSERT INTO rss_read_state(world_user_id,feed_key,item_guid,read_at,starred_at) VALUES(?,?,?,?,?) ON CONFLICT(world_user_id,feed_key,item_guid) DO UPDATE SET read_at=excluded.read_at,starred_at=excluded.starred_at')
      .run(ownerId, `sub:${item.subscription_id}`, item.guid_hash, read ? now() : null, starred ? now() : null)
    return { ok: true }
  }
  opml() {
    const rows = this.store.db.prepare('SELECT id,title,folder,feed_url_ciphertext FROM rss_subscriptions').all()
    return Promise.all(rows.map(async (row) => `<outline text="${String(row.title).replace(/"/g, '&quot;')}" title="${String(row.title).replace(/"/g, '&quot;')}" type="rss" xmlUrl="${(await this.decrypt(row.feed_url_ciphertext)).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}" />`)).then((lines) => `<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>Small World Subscriptions</title></head><body>${lines.join('')}</body></opml>`)
  }
  async importOpml(ownerId, xml) {
    const matches = [...String(xml || '').matchAll(/<outline\b[^>]*xmlUrl\s*=\s*("([^"]*)"|'([^']*)')[^>]*>/gi)]
    let imported = 0
    for (const match of matches) {
      const url = decodeEntities(match[2] ?? match[3] ?? '')
      if (!url) continue
      try { await this.addSubscription(ownerId, { url }); imported += 1 } catch {}
    }
    return { imported }
  }
}