import { randomUUID } from 'node:crypto'

const KINDS = new Set(['like', 'love', 'haha', 'wow', 'sad', 'care', 'custom'])
const RANK = { PUBLIC: 0, FOLLOWERS: 1, FRIENDS: 2 }

function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function now() { return Date.now() }

export class LocalFeed {
  constructor(store, auth, content) {
    this.store = store
    this.auth = auth
    this.content = content
  }
  owner() { return this.auth.owner() }
  viewerId(viewer) { return viewer?.id || null }

  canSeeShare(viewer, row) {
    if (!row) return false
    if (!this.content.canReadContent(this.store.db.prepare('SELECT * FROM contents WHERE id=?').get(row.content_id), viewer)) return false
    const visibility = row.visibility || 'PUBLIC'
    if (visibility === 'PUBLIC') return true
    if (!viewer) return false
    if (!this.owner()) return false
    if (visibility === 'FOLLOWERS') return this.content.follows(viewer.id, this.owner().id) || row.world_user_id === viewer.id
    if (visibility === 'FRIENDS') return this.content.friends(viewer.id, this.owner().id) || row.world_user_id === viewer.id
    return false
  }

  reactionCounts(contentId) {
    return this.store.db.prepare('SELECT kind,COUNT(*) AS n FROM content_reactions WHERE content_id=? GROUP BY kind').all(contentId)
  }
  reactions(contentId, viewerId) {
    const counts = {}
    for (const row of this.reactionCounts(contentId)) counts[row.kind] = row.n
    const mine = viewerId ? this.store.db.prepare('SELECT kind FROM content_reactions WHERE content_id=? AND world_user_id=?').get(contentId, viewerId)?.kind || null : null
    return { counts, mine, total: Object.values(counts).reduce((sum, n) => sum + n, 0) }
  }
  listReactions(contentId, limit = 30) {
    return this.store.db.prepare('SELECT r.kind, u.display_name, u.username FROM content_reactions r JOIN world_users u ON u.id=r.world_user_id WHERE r.content_id=? ORDER BY r.created_at DESC LIMIT ?')
      .all(contentId, Math.max(1, Math.min(100, limit))).map((row) => ({ kind: row.kind, name: row.display_name || row.username }))
  }
  comments(contentId) { return this.store.db.prepare('SELECT COUNT(*) AS n FROM content_comments WHERE content_id=?').get(contentId)?.n || 0 }
  shares(contentId) { return this.store.db.prepare('SELECT COUNT(*) AS n FROM content_shares WHERE content_id=?').get(contentId)?.n || 0 }
  savedFlag(contentId, viewerId) {
    return !!viewerId && !!this.store.db.prepare('SELECT 1 FROM content_saves WHERE content_id=? AND world_user_id=?').get(contentId, viewerId)
  }
  hidden(contentId, viewerId) {
    return !!viewerId && !!this.store.db.prepare('SELECT 1 FROM content_hidden WHERE content_id=? AND world_user_id=? AND until_at>?').get(contentId, viewerId, now())
  }

  react(viewer, contentId, kind) {
    if (!viewer) throw new Error('登录后才能回应')
    const content = this.store.db.prepare('SELECT * FROM contents WHERE id=?').get(contentId)
    if (!this.content.canReadContent(content, viewer)) throw new Error('内容不存在或无权访问')
    const existing = this.store.db.prepare('SELECT kind FROM content_reactions WHERE content_id=? AND world_user_id=?').get(contentId, viewer.id)
    if (!kind) {
      if (existing) this.store.db.prepare('DELETE FROM content_reactions WHERE content_id=? AND world_user_id=?').run(contentId, viewer.id)
    } else {
      const normalized = String(kind).toLowerCase()
      if (!KINDS.has(normalized)) throw new Error('不支持的回应')
      if (existing && existing.kind === normalized) this.store.db.prepare('DELETE FROM content_reactions WHERE content_id=? AND world_user_id=?').run(contentId, viewer.id)
      else this.store.db.prepare('INSERT INTO content_reactions(content_id,world_user_id,kind,created_at) VALUES(?,?,?,?) ON CONFLICT(content_id,world_user_id) DO UPDATE SET kind=excluded.kind').run(contentId, viewer.id, normalized, now())
    }
    return this.reactions(contentId, viewer.id)
  }

  save(viewer, contentId, wanted = true) {
    if (!viewer) throw new Error('登录后才能收藏')
    const content = this.store.db.prepare('SELECT * FROM contents WHERE id=?').get(contentId)
    if (!this.content.canReadContent(content, viewer)) throw new Error('内容不存在或无权访问')
    if (wanted) this.store.db.prepare('INSERT OR IGNORE INTO content_saves(content_id,world_user_id,created_at) VALUES(?,?,?)').run(contentId, viewer.id, now())
    else this.store.db.prepare('DELETE FROM content_saves WHERE content_id=? AND world_user_id=?').run(contentId, viewer.id)
    return { saved: this.savedFlag(contentId, viewer.id) }
  }
  saved(viewer) {
    if (!viewer) return []
    const rows = this.store.db.prepare('SELECT c.* FROM content_saves s JOIN contents c ON c.id=s.content_id WHERE s.world_user_id=? ORDER BY s.created_at DESC LIMIT 100').all(viewer.id)
    return rows.filter((row) => this.content.canReadContent(row, viewer)).map((row) => this.post(row, viewer))
  }

  share(viewer, contentId, input = {}) {
    if (!viewer) throw new Error('登录后才能转发')
    const content = this.store.db.prepare('SELECT * FROM contents WHERE id=?').get(contentId)
    if (!this.content.canReadContent(content, viewer)) throw new Error('内容不存在或无权访问')
    const requested = text(input.visibility, 16).toUpperCase() || 'PUBLIC'
    if (!(requested in RANK)) throw new Error('不支持的可见性')
    const original = content.visibility in RANK ? content.visibility : 'PUBLIC'
    const visibility = RANK[requested] < RANK[original] ? original : requested
    const id = randomUUID()
    this.store.db.prepare('INSERT INTO content_shares(id,content_id,world_user_id,body,visibility,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, contentId, viewer.id, text(input.body, 280), visibility, now())
    return { id, contentId, visibility, at: now() }
  }

  report(viewer, contentId, reason) {
    if (!viewer) throw new Error('登录后才能举报')
    const id = randomUUID()
    this.store.db.prepare('INSERT INTO content_reports(id,content_id,reporter_id,reason,status,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, contentId, viewer.id, text(reason, 500) || '未填写', 'OPEN', now())
    return { id, status: 'OPEN' }
  }
  hide(viewer, contentId, days = 7) {
    if (!viewer) throw new Error('登录后才能隐藏')
    this.store.db.prepare('INSERT INTO content_hidden(content_id,world_user_id,until_at) VALUES(?,?,?) ON CONFLICT(content_id,world_user_id) DO UPDATE SET until_at=excluded.until_at')
      .run(contentId, viewer.id, now() + Math.max(1, Math.min(30, days)) * 24 * 60 * 60 * 1000)
    return { hidden: true }
  }
  reports() { return this.store.db.prepare('SELECT * FROM content_reports ORDER BY created_at DESC LIMIT 200').all() }
  resolveReport(id, status) {
    const value = ['RESOLVED', 'DISMISSED'].includes(status) ? status : 'RESOLVED'
    this.store.db.prepare('UPDATE content_reports SET status=? WHERE id=?').run(value, String(id))
    return { id, status: value }
  }

  post(row, viewer) {
    const viewerId = this.viewerId(viewer)
    const reactions = this.reactions(row.id, viewerId)
    return {
      type: 'post', id: row.id, createdAt: row.updated_at || row.created_at,
      author: this.owner() ? (this.owner().display_name || this.owner().username) : '主人',
      content: { kind: row.kind, title: row.title, excerpt: String(row.body || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240), visibility: row.visibility },
      counts: { reactions: reactions.total, comments: this.comments(row.id), shares: this.shares(row.id) },
      reactions: reactions.counts, mine: { reaction: reactions.mine, saved: this.savedFlag(row.id, viewerId) },
      pinned: !!row.pinned,
    }
  }

  feed(viewer, options = {}) {
    const limit = Math.max(1, Math.min(50, Number(options.limit) || 20))
    const sort = (options.sort || this.meta().feedSort) === 'hot' ? 'hot' : 'time'
    const rawBefore = String(options.before ?? '')
    const [beforeAt, beforeId] = rawBefore.includes(':') ? [Number(rawBefore.split(':')[0]) || Number.MAX_SAFE_INTEGER, rawBefore.split(':')[1] || ''] : [Number(rawBefore) || Number.MAX_SAFE_INTEGER, '']
    const isBefore = (ts, id) => ts < beforeAt || (ts === beforeAt && (!beforeId || String(id) < beforeId))
    const types = options.type ? String(options.type).split(',') : ['post', 'share']
    const items = []
    if (types.includes('post')) {
      const rows = this.store.db.prepare("SELECT * FROM contents WHERE status='PUBLISHED' AND deleted_at IS NULL ORDER BY COALESCE(updated_at,created_at) DESC, id DESC LIMIT 500").all()
      for (const row of rows) {
        if (!this.content.canReadContent(row, viewer)) continue
        if (this.hidden(row.id, this.viewerId(viewer))) continue
        const item = this.post(row, viewer)
        if (isBefore(item.createdAt, item.id)) items.push(item)
      }
    }
    if (types.includes('share')) {
      const rows = this.store.db.prepare('SELECT * FROM content_shares ORDER BY created_at DESC, id DESC LIMIT 300').all()
      for (const row of rows) {
        if (!isBefore(row.created_at, row.id) || row.created_at <= 0) continue
        if (!this.canSeeShare(viewer, row)) continue
        const original = this.store.db.prepare('SELECT * FROM contents WHERE id=?').get(row.content_id)
        const author = this.store.db.prepare('SELECT display_name,username FROM world_users WHERE id=?').get(row.world_user_id)
        items.push({
          type: 'share', id: row.id, createdAt: row.created_at, author: author?.display_name || author?.username || '成员',
          body: row.body, visibility: row.visibility,
          ref: { id: original.id, kind: original.kind, title: original.title },
          counts: { reactions: this.reactions(row.id, this.viewerId(viewer)).total, comments: 0, shares: 0 },
          reactions: this.reactions(row.id, this.viewerId(viewer)).counts, mine: { reaction: this.reactions(row.id, this.viewerId(viewer)).mine, saved: false },
        })
      }
    }
    if (sort === 'hot') {
      const at = now()
      for (const item of items) {
        const counts = item.counts || {}
        const base = (counts.reactions || 0) * 2 + (counts.comments || 0) * 3 + (counts.shares || 0) * 4
        item.score = base * Math.pow(0.5, Math.max(0, at - item.createdAt) / 3_600_000 / 12)
      }
    }
    items.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (sort === 'hot' ? (b.score || 0) - (a.score || 0) : b.createdAt - a.createdAt))
    const sliced = items.slice(0, limit)
    const last = sliced[sliced.length - 1]
    return { items: sliced, sort, nextBefore: sort === 'time' && sliced.length === limit && last ? `${last.createdAt}:${last.id}` : null }
  }

  reels(viewer, options = {}) {
    const limit = Math.max(1, Math.min(30, Number(options.limit) || 12))
    const before = Number(options.before) || Number.MAX_SAFE_INTEGER
    const rows = this.store.db.prepare("SELECT * FROM contents WHERE kind='video' AND status='PUBLISHED' AND deleted_at IS NULL ORDER BY COALESCE(updated_at,created_at) DESC, id DESC LIMIT 200").all()
    const items = []
    for (const row of rows) {
      if (!this.content.canReadContent(row, viewer)) continue
      const at = row.updated_at || row.created_at
      if (at >= before) continue
      const asset = this.store.db.prepare('SELECT file_id FROM content_assets WHERE content_id=? ORDER BY position LIMIT 1').get(row.id)
      if (!asset) continue
      const file = this.store.db.prepare('SELECT id,mime,size FROM files WHERE id=?').get(asset.file_id)
      if (!file || !String(file.mime || '').startsWith('video/')) continue
      const media = this.store.db.prepare('SELECT duration FROM media_files WHERE file_id=?').get(file.id)
      items.push({ id: row.id, title: row.title, excerpt: String(row.body || '').slice(0, 160), createdAt: at, fileId: file.id, mime: file.mime, size: file.size, duration: media?.duration || null })
      if (items.length >= limit) break
    }
    return { items, nextBefore: items.length === limit ? items[items.length - 1].createdAt : null }
  }

  addStory(viewer, input = {}) {
    if (!viewer) throw new Error('登录后才能发布故事')
    const caption = text(input.caption, 280)
    const mediaFileId = text(input.mediaFileId, 80) || null
    if (mediaFileId && !this.store.db.prepare('SELECT 1 FROM files WHERE id=?').get(mediaFileId)) throw new Error('配图不存在')
    if (!caption && !mediaFileId) throw new Error('故事需要一张图或一句话')
    if (this.store.setting('world_stories_enabled', '1') !== '1') throw new Error('故事未开启')
    const visibility = ['PUBLIC', 'FOLLOWERS', 'FRIENDS'].includes(String(input.visibility || '').toUpperCase()) ? String(input.visibility).toUpperCase() : 'FRIENDS'
    const id = randomUUID()
    const at = now()
    this.store.db.prepare('INSERT INTO stories(id,world_user_id,media_file_id,caption,visibility,expires_at,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(id, viewer.id, mediaFileId, caption, visibility, at + 24 * 60 * 60 * 1000, at)
    return { id, expiresAt: at + 24 * 60 * 60 * 1000 }
  }
  stories(viewer) {
    const rows = this.store.db.prepare('SELECT * FROM stories WHERE expires_at>? ORDER BY created_at DESC LIMIT 50').all(now())
    return rows.filter((row) => {
      if (row.visibility === 'PUBLIC') return true
      if (!viewer) return false
      if (row.world_user_id === viewer.id) return true
      if (!this.owner()) return false
      return row.visibility === 'FOLLOWERS' ? this.content.follows(viewer.id, this.owner().id) : this.content.friends(viewer.id, this.owner().id)
    }).map((row) => ({ id: row.id, caption: row.caption, mediaFileId: row.media_file_id, visibility: row.visibility, expiresAt: row.expires_at, createdAt: row.created_at }))
  }
  cleanupStories() { return this.store.db.prepare('DELETE FROM stories WHERE expires_at<=?').run(now())?.changes || 0 }

  meta() {
    return {
      preset: this.store.setting('world_preset', 'SNS'),
      template: this.store.setting('world_template', 'social'),
      density: this.store.setting('world_density', 'comfortable'),
      width: this.store.setting('world_width', 'narrow'),
      themeSet: JSON.parse(this.store.setting('world_theme_set', '["forest","ocean","sunset","midnight"]') || '[]'),
      feedSort: this.store.setting('world_feed_sort', 'time'),
      storiesEnabled: this.store.setting('world_stories_enabled', '1') === '1',
      reactionCustom: this.store.setting('reaction_custom_label', '抱抱'),
      searchable: this.store.setting('world_searchable', '1') === '1',
      discover: {
        dht: this.store.setting('dht_enabled', '1') === '1', index: this.store.setting('search_enabled', '1') === '1',
        platformCard: this.store.setting('platform_card_enabled', '0') === '1', anonymous: this.store.setting('require_login_for_read', '0') !== '1',
      },
    }
  }
}
