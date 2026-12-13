import { randomUUID } from 'node:crypto'
import { createContent as createLegacyContent, updateContent as updateLegacyContent } from './management.js'
import { applySensitive, sensitiveEnabled } from './sensitive.js'

const KINDS = new Set(['blog', 'page', 'gallery', 'video'])
const VISIBILITIES = new Set(['PUBLIC', 'FOLLOWERS', 'FRIENDS'])

function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function now() { return Date.now() }

export class LocalContent {
  constructor(store, auth) { this.store = store; this.auth = auth }
  owner() { return this.auth.owner() }
  isOwner(viewer) { return !!viewer && viewer.role === 'OWNER' }
  worldVisibility() { return this.store.setting('world_visibility', 'PUBLIC') }
  requiresLogin() { return String(this.store.setting('require_login_for_read', '0')) === '1' }

  follows(viewerId, targetId) {
    return !!this.store.db.prepare('SELECT 1 FROM world_follows WHERE follower_world_user_id=? AND followee_world_user_id=?').get(viewerId, targetId)
  }
  friends(viewerId, targetId) {
    return !!this.store.db.prepare("SELECT 1 FROM world_friendships WHERE ((user_a_id=? AND user_b_id=?) OR (user_a_id=? AND user_b_id=?)) AND status='ACTIVE'").get(viewerId, targetId, targetId, viewerId)
  }
  blocked(viewerId, targetId) {
    return !!this.store.db.prepare('SELECT 1 FROM world_blocks WHERE (blocker_world_user_id=? AND blocked_world_user_id=?) OR (blocker_world_user_id=? AND blocked_world_user_id=?)').get(viewerId, targetId, targetId, viewerId)
  }
  canReadContent(row, viewer) {
    if (!row || row.status !== 'PUBLISHED' || row.deleted_at) return false
    if (this.isOwner(viewer)) return true
    const world = this.worldVisibility()
    if (!viewer) {
      if (this.requiresLogin() || world !== 'PUBLIC') return false
    }
    const owner = this.owner()
    if (!owner) return row.visibility === 'PUBLIC' && !this.requiresLogin()
    if (viewer && this.blocked(viewer.id, owner.id)) return false
    if (viewer && world === 'FOLLOWERS' && !this.follows(viewer.id, owner.id)) return false
    if (viewer && world === 'FRIENDS' && !this.friends(viewer.id, owner.id)) return false
    if (row.visibility === 'PUBLIC') return true
    if (!viewer) return false
    if (row.visibility === 'FOLLOWERS') return this.follows(viewer.id, owner.id)
    if (row.visibility === 'FRIENDS') return this.friends(viewer.id, owner.id)
    return false
  }
  ensureContent(id) {
    const row = this.store.db.prepare('SELECT * FROM contents WHERE id=?').get(id)
    if (!row) throw new Error('内容不存在')
    return row
  }
  list(kind, viewer, limit = 50) {
    const requested = text(kind, 16).toLowerCase()
    const rows = requested && KINDS.has(requested)
      ? this.store.db.prepare("SELECT * FROM contents WHERE kind=? AND status='PUBLISHED' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT ?").all(requested, Math.max(1, Math.min(Number(limit) || 50, 100)))
      : this.store.db.prepare("SELECT * FROM contents WHERE status='PUBLISHED' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT ?").all(Math.max(1, Math.min(Number(limit) || 50, 100)))
    return rows.filter((row) => this.canReadContent(row, viewer)).map((row) => ({
      id: row.id, kind: row.kind, title: row.title, body: String(row.body || '').slice(0, 4000),
      visibility: row.visibility, createdAt: row.created_at, updatedAt: row.updated_at,
    }))
  }
  get(id, viewer) {
    const row = this.ensureContent(id)
    if (!this.canReadContent(row, viewer)) throw new Error('内容不存在或无权访问')
    return row
  }
  create(ownerId, input = {}) {
    const owner = this.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可发布内容')
    const kind = text(input.kind, 16).toLowerCase() || 'blog'
    if (!KINDS.has(kind)) throw new Error('不支持的内容类型')
    const visibility = text(input.visibility, 16).toUpperCase() || 'PUBLIC'
    if (!VISIBILITIES.has(visibility)) throw new Error('不支持的可见性')
    return createLegacyContent(this.store, { ...input, kind, visibility })
  }
  update(ownerId, input = {}) {
    const owner = this.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可修改内容')
    const row = this.ensureContent(input.id)
    if (input.visibility !== undefined) {
      const visibility = text(input.visibility, 16).toUpperCase()
      if (!VISIBILITIES.has(visibility)) throw new Error('不支持的可见性')
      input = { ...input, visibility }
    }
    return updateLegacyContent(this.store, { ...input, id: row.id })
  }
  remove(ownerId, id) {
    const owner = this.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可删除内容')
    const row = this.ensureContent(id)
    this.store.transaction(() => {
      this.store.db.prepare("UPDATE contents SET status='DELETED',deleted_at=?,updated_at=? WHERE id=?").run(now(), now(), row.id)
      this.store.db.prepare("UPDATE content_comments SET status='DELETED',deleted_at=? WHERE content_id=?").run(now(), row.id)
    })
    return { deleted: true, id: row.id }
  }
  comments(contentId, viewer) {
    const content = this.get(contentId, viewer)
    return this.store.db.prepare("SELECT id,content_id,author_world_user_id,author_name_snapshot,body,masked,status,created_at FROM content_comments WHERE content_id=? AND status='VISIBLE' ORDER BY created_at").all(content.id).map((row) => ({
      id: row.id, contentId: row.content_id, authorId: row.author_world_user_id, authorName: row.author_name_snapshot,
      body: row.body, masked: !!row.masked, createdAt: row.created_at,
    }))
  }
  addComment(viewer, contentId, body) {
    if (!viewer) throw new Error('请先登录')
    const content = this.get(contentId, viewer)
    let value = text(body, 4000)
    if (!value) throw new Error('评论不能为空')
    const id = randomUUID(); const at = now()
    let masked = false
    if (sensitiveEnabled(this.store, 'sensitive_comments_enabled', '1')) {
      const filtered = applySensitive(this.store, value, { targetType: 'comment', targetId: id, authorId: viewer.id })
      value = filtered.value
      masked = filtered.masked
    }
    this.store.db.prepare('INSERT INTO content_comments(id,content_id,author_world_user_id,author_name_snapshot,body,masked,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(id, content.id, viewer.id, viewer.display_name || viewer.username, value, masked ? 1 : 0, at, at)
    return { id, contentId: content.id, authorId: viewer.id, authorName: viewer.display_name || viewer.username, body: value, masked, createdAt: at }
  }
  deleteComment(viewer, id) {
    if (!viewer) throw new Error('请先登录')
    const row = this.store.db.prepare('SELECT * FROM content_comments WHERE id=?').get(id)
    if (!row) throw new Error('评论不存在')
    if (!this.isOwner(viewer) && row.author_world_user_id !== viewer.id) throw new Error('无权删除评论')
    this.store.db.prepare("UPDATE content_comments SET status='DELETED',deleted_at=?,updated_at=? WHERE id=?").run(now(), now(), id)
    return { deleted: true, id }
  }
  world(viewer) {
    const owner = this.owner()
    return {
      name: this.store.setting('name', '小世界'),
      owner: owner ? { id: owner.id, displayName: owner.display_name || owner.username } : null,
      visibility: this.worldVisibility(),
      requireLoginForRead: this.requiresLogin(),
      defaultLanguage: this.store.setting('default_language', 'zh-CN'),
      warning: 'HTTP 不提供 TLS 级机密性。',
      features: {
        rss: String(this.store.setting('rss_enabled', '0')) === '1',
        points: String(this.store.setting('points_enabled', '0')) === '1',
        purchase: String(this.store.setting('points_purchase_enabled', '0')) === '1',
        footprints: String(this.store.setting('footprints_enabled', '1')) === '1',
      },
      viewer: viewer ? this.auth.publicUser(viewer) : null,
    }
  }
  worldSettings() {
    return {
      name: this.store.setting('name', '小世界'),
      visibility: this.worldVisibility(),
      requireLoginForRead: this.requiresLogin(),
      registrationMode: this.store.setting('registration_mode', 'INVITE'),
      defaultLanguage: this.store.setting('default_language', 'zh-CN'),
      accessPasswordEnabled: String(this.store.setting('access_password_enabled', '0')) === '1',
      pointsEnabled: this.switch('points_enabled'),
      purchaseEnabled: this.switch('points_purchase_enabled'),
      leaderboardEnabled: this.switch('points_leaderboard_enabled', '0'),
      rssEnabled: this.switch('rss_enabled', '0'),
      rssPublicEnabled: this.switch('rss_public_enabled', '0'),
      rssIncludeImages: this.switch('rss_include_images'),
      sensitiveCommentsEnabled: this.switch('sensitive_comments_enabled'),
      sensitiveChatEnabled: this.switch('sensitive_chat_enabled', '0'),
      footprintsEnabled: this.switch('footprints_enabled'),
      liveArchiveOnEnd: this.switch('live_chat_archive_on_end', '0'),
    }
  }
  switch(key, fallback = '1') { return String(this.store.setting(key, fallback)) === '1' }
  toggle(key, value) { this.store.setSetting(key, value ? '1' : '0') }
  updateSettings(ownerId, input = {}) {
    const owner = this.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可修改设置')
    if (input.name !== undefined) {
      const name = text(input.name, 80)
      if (!name) throw new Error('世界名称不能为空')
      this.store.setSetting('name', name)
    }
    if (input.visibility !== undefined) {
      const visibility = text(input.visibility, 16).toUpperCase()
      if (!['PUBLIC', 'FOLLOWERS', 'FRIENDS'].includes(visibility)) throw new Error('不支持的可见性')
      this.store.setSetting('world_visibility', visibility)
    }
    if (input.requireLoginForRead !== undefined) this.store.setSetting('require_login_for_read', input.requireLoginForRead ? '1' : '0')
    if (input.registrationMode !== undefined) {
      if (!['CLOSED', 'INVITE', 'OPEN'].includes(input.registrationMode)) throw new Error('不支持的注册模式')
      this.store.setSetting('registration_mode', input.registrationMode)
    }
    if (input.defaultLanguage !== undefined) {
      const languages = ['zh-CN', 'en', 'vi', 'ja', 'ar', 'fr', 'es', 'ru']
      if (!languages.includes(input.defaultLanguage)) throw new Error('不支持的语言')
      this.store.setSetting('default_language', input.defaultLanguage)
    }
    const rssEnabled = input.rssEnabled === undefined ? this.switch('rss_enabled', '0') : !!input.rssEnabled
    if (input.rssPublicEnabled && !rssEnabled) throw new Error('开启公开 Feed 前需先开启 RSS 发布')
    for (const [field, key] of Object.entries({ pointsEnabled: 'points_enabled', purchaseEnabled: 'points_purchase_enabled', leaderboardEnabled: 'points_leaderboard_enabled', rssEnabled: 'rss_enabled', rssPublicEnabled: 'rss_public_enabled', rssIncludeImages: 'rss_include_images', sensitiveCommentsEnabled: 'sensitive_comments_enabled', sensitiveChatEnabled: 'sensitive_chat_enabled', footprintsEnabled: 'footprints_enabled', liveArchiveOnEnd: 'live_chat_archive_on_end' })) {
      if (input[field] !== undefined) this.toggle(key, input[field])
    }
    return this.worldSettings()
  }
}