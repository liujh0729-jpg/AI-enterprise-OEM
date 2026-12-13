import { randomUUID } from 'node:crypto'
import { applySensitive, sensitiveEnabled } from './sensitive.js'

function now() { return Date.now() }
function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function id(value) { const result = text(value, 100); if (!/^[a-zA-Z0-9_-]+$/.test(result)) throw new Error('无效 ID'); return result }
function pair(a, b) { return a < b ? [a, b] : [b, a] }
function dayKey() { return new Date().toISOString().slice(0, 10) }

export class LocalSocial {
  constructor(store, auth, content, points, notifier = null) { this.store = store; this.auth = auth; this.content = content; this.points = points; this.notifier = notifier }
  owner() { return this.auth.owner() }
  notify(eventType, eventId, actorName, path, target = null) {
    if (!this.notifier) return
    const targetRole = target?.role
    const boundId = target?.aiworkinUserId || target?.aiworkin_user_id || null
    const bindProof = target?.aiworkin_bind_proof || null
    let payload = { eventType, eventId, actorName, path, targetType: 'OWNER' }
    if (target && targetRole !== 'OWNER') {
      if (!boundId || !bindProof) return
      payload = { eventType, eventId, actorName, path, targetType: 'MEMBER', targetUserId: boundId, targetMemberId: target.id, targetProof: bindProof }
    }
    Promise.resolve(this.notifier(payload)).catch(() => {})
  }
  isOwner(viewer) { return !!viewer && viewer.role === 'OWNER' }
  member(viewer) { if (!viewer) throw new Error('请先登录'); return viewer }
  target(userId) { const user = this.auth.userById(userId); if (!user || user.status !== 'ACTIVE') throw new Error('用户不存在'); return user }
  filter(value, targetType, targetId, authorId) { return applySensitive(this.store, value, { targetType, targetId, authorId }).value }
  mysteryRow(mysteryId) { const row = this.store.db.prepare('SELECT * FROM mysteries WHERE id=?').get(mysteryId); if (!row) throw new Error('秘境不存在'); return row }
  requireMysteryMember(viewer, mysteryId) {
    const mystery = this.mysteryRow(mysteryId)
    if (this.isOwner(viewer)) return mystery
    this.member(viewer)
    if (mystery.status !== 'OPEN') throw new Error('秘境未开放')
    const member = this.store.db.prepare("SELECT 1 FROM mystery_members WHERE mystery_id=? AND world_user_id=? AND status='ACTIVE'").get(mysteryId, viewer.id)
    if (!member) throw new Error('请先加入秘境')
    return mystery
  }

  relation(viewerId, targetId) {
    const following = !!this.store.db.prepare('SELECT 1 FROM world_follows WHERE follower_world_user_id=? AND followee_world_user_id=?').get(viewerId, targetId)
    const friend = !!this.store.db.prepare("SELECT 1 FROM world_friendships WHERE ((user_a_id=? AND user_b_id=?) OR (user_a_id=? AND user_b_id=?)) AND status='ACTIVE'").get(viewerId, targetId, targetId, viewerId)
    const blocked = !!this.store.db.prepare('SELECT 1 FROM world_blocks WHERE (blocker_world_user_id=? AND blocked_world_user_id=?) OR (blocker_world_user_id=? AND blocked_world_user_id=?)').get(viewerId, targetId, targetId, viewerId)
    return { following, friend, blocked }
  }
  follow(viewer, targetId) {
    this.member(viewer); const target = this.target(targetId)
    if (target.id === viewer.id) throw new Error('不能关注自己')
    this.store.db.prepare('INSERT OR IGNORE INTO world_follows(follower_world_user_id,followee_world_user_id,created_at) VALUES(?,?,?)').run(viewer.id, target.id, now())
    this.notify('FOLLOW', `follow:${viewer.id}:${target.id}`, viewer.display_name || viewer.username, '/', target)
    return this.relation(viewer.id, target.id)
  }
  unfollow(viewer, targetId) { this.member(viewer); this.store.db.prepare('DELETE FROM world_follows WHERE follower_world_user_id=? AND followee_world_user_id=?').run(viewer.id, targetId); return this.relation(viewer.id, targetId) }
  following(viewer) { this.member(viewer); return this.store.db.prepare('SELECT u.id,u.username,u.display_name,u.avatar_url FROM world_follows f JOIN world_users u ON u.id=f.followee_world_user_id WHERE f.follower_world_user_id=? AND u.status=\'ACTIVE\' ORDER BY f.created_at DESC').all(viewer.id).map((u) => ({ id: u.id, username: u.username, displayName: u.display_name, avatarUrl: u.avatar_url || null })) }
  followers(viewer) { this.member(viewer); return this.store.db.prepare('SELECT u.id,u.username,u.display_name,u.avatar_url FROM world_follows f JOIN world_users u ON u.id=f.follower_world_user_id WHERE f.followee_world_user_id=? AND u.status=\'ACTIVE\' ORDER BY f.created_at DESC').all(viewer.id).map((u) => ({ id: u.id, username: u.username, displayName: u.display_name, avatarUrl: u.avatar_url || null })) }
  friendRequest(viewer, targetId) {
    this.member(viewer); const target = this.target(targetId); if (target.id === viewer.id) throw new Error('不能添加自己')
    const [a, b] = pair(viewer.id, target.id)
    const existing = this.store.db.prepare('SELECT * FROM world_friendships WHERE user_a_id=? AND user_b_id=?').get(a, b)
    if (existing?.status === 'ACTIVE') return { status: 'ACTIVE' }
    this.store.db.prepare('INSERT INTO world_friendships(user_a_id,user_b_id,status,requested_by,created_at,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(user_a_id,user_b_id) DO UPDATE SET status=\'PENDING\',requested_by=excluded.requested_by,updated_at=excluded.updated_at').run(a, b, 'PENDING', viewer.id, now(), now())
    this.notify('FRIEND_REQUEST', `friend-request:${viewer.id}:${target.id}:${Date.now()}`, viewer.display_name || viewer.username, '/', target)
    return { status: 'PENDING' }
  }
  friendAccept(viewer, targetId) {
    this.member(viewer); const [a, b] = pair(viewer.id, targetId)
    const row = this.store.db.prepare("SELECT * FROM world_friendships WHERE user_a_id=? AND user_b_id=? AND status='PENDING'").get(a, b)
    if (!row) throw new Error('好友申请不存在')
    this.store.db.prepare("UPDATE world_friendships SET status='ACTIVE',updated_at=? WHERE user_a_id=? AND user_b_id=?").run(now(), a, b)
    this.notify('FRIEND_ACCEPT', `friend-accept:${viewer.id}:${targetId}:${Date.now()}`, viewer.display_name || viewer.username, '/', this.auth.userById(targetId))
    return { status: 'ACTIVE' }
  }
  friendRemove(viewer, targetId) {
    this.member(viewer); const [a, b] = pair(viewer.id, targetId)
    this.store.db.prepare("UPDATE world_friendships SET status='REMOVED',updated_at=? WHERE user_a_id=? AND user_b_id=?").run(now(), a, b)
    return { status: 'REMOVED' }
  }
  friends(viewer) {
    this.member(viewer)
    return this.store.db.prepare("SELECT u.id,u.username,u.display_name,u.avatar_url FROM world_friendships f JOIN world_users u ON u.id=CASE WHEN f.user_a_id=? THEN f.user_b_id ELSE f.user_a_id END WHERE (f.user_a_id=? OR f.user_b_id=?) AND f.status='ACTIVE' AND u.status='ACTIVE'").all(viewer.id, viewer.id, viewer.id).map((u) => ({ id: u.id, username: u.username, displayName: u.display_name, avatarUrl: u.avatar_url || null }))
  }
  block(viewer, targetId) { this.member(viewer); if (targetId === viewer.id) throw new Error('不能拉黑自己'); this.store.db.prepare('INSERT OR IGNORE INTO world_blocks(blocker_world_user_id,blocked_world_user_id,created_at) VALUES(?,?,?)').run(viewer.id, targetId, now()); return { blocked: true } }
  unblock(viewer, targetId) { this.member(viewer); this.store.db.prepare('DELETE FROM world_blocks WHERE blocker_world_user_id=? AND blocked_world_user_id=?').run(viewer.id, targetId); return { blocked: false } }

  accounts(userId, viewer) {
    const target = this.target(userId)
    const rows = this.store.db.prepare('SELECT * FROM world_accounts WHERE world_user_id=? AND enabled=1 ORDER BY sort,created_at').all(target.id)
    return rows.filter((row) => {
      if (this.isOwner(viewer) || viewer?.id === target.id) return true
      if (row.visibility === 'PUBLIC') return true
      if (!viewer) return false
      if (row.visibility === 'FOLLOWERS') return this.relation(viewer.id, target.id).following
      if (row.visibility === 'FRIENDS') return this.relation(viewer.id, target.id).friend
      return false
    }).map((row) => ({ id: row.id, kind: row.kind, label: row.label, value: row.value, href: row.href || null, visibility: row.visibility, sort: row.sort }))
  }
  setAccount(viewer, input = {}) {
    this.member(viewer)
    const kind = text(input.kind, 24); const value = text(input.value, 500)
    if (!kind || !value) throw new Error('账号类型和值不能为空')
    const visibility = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'PRIVATE'].includes(input.visibility) ? input.visibility : 'PUBLIC'
    const rowId = input.id ? id(input.id) : randomUUID()
    this.store.db.prepare('INSERT INTO world_accounts(id,world_user_id,kind,label,value,href,visibility,enabled,sort,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,label=excluded.label,value=excluded.value,href=excluded.href,visibility=excluded.visibility,enabled=excluded.enabled,sort=excluded.sort,updated_at=excluded.updated_at')
      .run(rowId, viewer.id, kind, text(input.label, 80), value, text(input.href, 500) || null, visibility, input.enabled === false ? 0 : 1, Number(input.sort) || 0, now(), now())
    return { id: rowId }
  }
  deleteAccount(viewer, accountId) { this.member(viewer); this.store.db.prepare('DELETE FROM world_accounts WHERE id=? AND world_user_id=?').run(id(accountId), viewer.id); return { deleted: true } }
  setAccountFor(operatorId, userId, input = {}) {
    if (!this.isOwner({ id: operatorId, role: 'OWNER' })) throw new Error('仅主人可管理成员资料')
    return this.setAccount(this.target(userId), input)
  }
  removeFootprint(ownerId, footprintId) {
    if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可删除足迹')
    this.store.db.prepare("UPDATE footprints SET status='DELETED',updated_at=? WHERE id=?").run(now(), id(footprintId))
    return { deleted: true, id: footprintId }
  }

  footprints(viewer) {
    if (!this.isOwner(viewer)) throw new Error('仅主人可查看足迹')
    return this.store.db.prepare('SELECT f.*,u.display_name,u.username FROM footprints f JOIN world_users u ON u.id=f.visitor_world_user_id ORDER BY f.created_at DESC LIMIT 200').all().map((row) => ({ id: row.id, visitorId: row.visitor_world_user_id, visitorName: row.display_name || row.username, message: row.message, dayKey: row.day_key, status: row.status, createdAt: row.created_at }))
  }
  addFootprint(viewer, message) {
    if (!viewer) throw new Error('请先登录')
    if (String(this.store.setting('footprints_enabled', '1')) !== '1') throw new Error('足迹功能未开启')
    const day = dayKey(); const at = now()
    const existing = this.store.db.prepare('SELECT * FROM footprints WHERE visitor_world_user_id=? AND day_key=?').get(viewer.id, day)
    if (existing) throw new Error('今天已经留过足迹')
    const rowId = randomUUID()
    const value = this.filter(text(message, 500), 'footprint', rowId, viewer.id)
    this.store.db.prepare('INSERT INTO footprints(id,visitor_world_user_id,message,day_key,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(rowId, viewer.id, value, day, 'ACTIVE', at, at)
    return { id: rowId }
  }
  hideFootprint(ownerId, footprintId) { if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可管理足迹'); this.store.db.prepare("UPDATE footprints SET status='HIDDEN',updated_at=? WHERE id=?").run(now(), id(footprintId)); return { hidden: true } }

  rooms(viewer) {
    const rows = this.store.db.prepare("SELECT * FROM chat_rooms WHERE status='ACTIVE' ORDER BY created_at DESC").all()
    return rows.filter((room) => {
      if (this.isOwner(viewer)) return true
      if (room.visibility === 'PUBLIC_READ') return true
      if (!viewer) return false
      const member = !!this.store.db.prepare("SELECT 1 FROM chat_room_members WHERE room_id=? AND world_user_id=? AND status='ACTIVE'").get(room.id, viewer.id)
      if (room.visibility === 'MEMBERS') return member
      if (room.visibility === 'FRIENDS') return member || (room.owner_world_user_id && this.relation(viewer.id, room.owner_world_user_id).friend)
      return false
    }).map((room) => ({ id: room.id, name: room.name, roomType: room.room_type, visibility: room.visibility, status: room.status, liveSessionId: room.live_session_id || null, createdAt: room.created_at }))
  }
  createRoom(ownerId, input = {}) {
    if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可创建聊天室')
    const roomId = randomUUID()
    const name = this.filter(text(input.name, 80), 'chat_room', roomId, ownerId); if (!name) throw new Error('聊天室名称不能为空')
    const visibility = ['MEMBERS', 'FRIENDS', 'PUBLIC_READ'].includes(input.visibility) ? input.visibility : 'MEMBERS'
    const roomType = input.roomType === 'LIVE' ? 'LIVE' : 'STANDALONE'
    const at = now()
    this.store.db.prepare('INSERT INTO chat_rooms(id,name,room_type,visibility,status,owner_world_user_id,live_session_id,retention_messages,retention_days,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(roomId, name, roomType, visibility, 'ACTIVE', ownerId, text(input.liveSessionId, 120) || null, Number(input.retentionMessages) || 500, Number(input.retentionDays) || 30, at, at)
    this.store.db.prepare('INSERT INTO chat_room_members(room_id,world_user_id,role,status,joined_at) VALUES(?,?,?,?,?)').run(roomId, ownerId, 'OWNER', 'ACTIVE', at)
    return { id: roomId, name, roomType, visibility }
  }
  canReadRoom(viewer, roomId) { const room = this.store.db.prepare('SELECT * FROM chat_rooms WHERE id=?').get(roomId); if (!room) throw new Error('聊天室不存在'); if (this.isOwner(viewer)) return room; if (room.visibility === 'PUBLIC_READ') return room; if (!viewer) throw new Error('请先登录'); const member = this.store.db.prepare("SELECT 1 FROM chat_room_members WHERE room_id=? AND world_user_id=? AND status='ACTIVE'").get(roomId, viewer.id); if (room.visibility === 'MEMBERS' && !member) throw new Error('未加入聊天室'); if (room.visibility === 'FRIENDS' && !member && !(room.owner_world_user_id && this.relation(viewer.id, room.owner_world_user_id).friend)) throw new Error('无权访问'); return room }
  joinRoom(viewer, roomId) { this.member(viewer); const room = this.store.db.prepare('SELECT * FROM chat_rooms WHERE id=?').get(roomId); if (!room) throw new Error('聊天室不存在'); this.store.db.prepare("INSERT INTO chat_room_members(room_id,world_user_id,role,status,joined_at) VALUES(?,?,?,?,?) ON CONFLICT(room_id,world_user_id) DO UPDATE SET status='ACTIVE'").run(roomId, viewer.id, 'MEMBER', 'ACTIVE', now()); return { joined: true } }
  leaveRoom(viewer, roomId) { this.member(viewer); this.store.db.prepare("UPDATE chat_room_members SET status='REMOVED' WHERE room_id=? AND world_user_id=?").run(roomId, viewer.id); return { left: true } }
  messages(viewer, roomId) { this.canReadRoom(viewer, roomId); return this.store.db.prepare("SELECT m.id,m.body,m.author_world_user_id,m.created_at,u.display_name,u.username FROM chat_room_messages m JOIN world_users u ON u.id=m.author_world_user_id WHERE m.room_id=? AND m.status='VISIBLE' ORDER BY m.created_at DESC LIMIT 200").all(roomId).reverse().map((m) => ({ id: m.id, body: m.body, authorId: m.author_world_user_id, authorName: m.display_name || m.username, createdAt: m.created_at })) }
  sendMessage(viewer, roomId, body) {
    this.member(viewer); const room = this.canReadRoom(viewer, roomId)
    const membership = this.store.db.prepare('SELECT * FROM chat_room_members WHERE room_id=? AND world_user_id=?').get(roomId, viewer.id)
    if (membership?.status === 'MUTED') throw new Error('你已被禁言')
    if (room.visibility === 'PUBLIC_READ' && !membership) this.store.db.prepare("INSERT OR IGNORE INTO chat_room_members(room_id,world_user_id,role,status,joined_at) VALUES(?,?,?,?,?)").run(roomId, viewer.id, 'MEMBER', 'ACTIVE', now())
    let value = text(body, 4000); if (!value) throw new Error('消息不能为空')
    const messageId = randomUUID()
    if (sensitiveEnabled(this.store, 'sensitive_chat_enabled', '0')) value = this.filter(value, 'chat_message', messageId, viewer.id)
    this.store.db.prepare("INSERT INTO chat_room_messages(id,room_id,author_world_user_id,body,status,created_at) VALUES(?,?,?,?, 'VISIBLE',?)").run(messageId, roomId, viewer.id, value, now())
    this.pruneMessages(roomId, room)
    return { id: messageId, body: value, authorId: viewer.id, authorName: viewer.display_name || viewer.username, createdAt: now() }
  }
  pruneMessages(roomId, room) {
    const limit = Math.max(1, Number(room.retention_messages) || 500)
    this.store.db.prepare("DELETE FROM chat_room_messages WHERE room_id=? AND id NOT IN (SELECT id FROM chat_room_messages WHERE room_id=? ORDER BY created_at DESC LIMIT ?)").run(roomId, roomId, limit)
    if (room.retention_days) this.store.db.prepare('DELETE FROM chat_room_messages WHERE room_id=? AND created_at<?').run(roomId, now() - Number(room.retention_days) * 86400000)
  }
  archiveRoom(ownerId, roomId) {
    if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可归档聊天室')
    this.store.db.prepare("UPDATE chat_rooms SET status='ARCHIVED',updated_at=? WHERE id=?").run(now(), roomId)
    return { archived: true, id: roomId }
  }
  bindLiveRoom(ownerId, roomId, liveSessionId) {
    if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可绑定直播聊天室')
    const at = now(); const value = text(liveSessionId, 120) || null
    this.store.transaction(() => {
      this.store.db.prepare("UPDATE chat_rooms SET live_session_id=NULL,updated_at=? WHERE id<>? AND live_session_id IS NOT NULL").run(at, roomId)
      this.store.db.prepare("UPDATE chat_rooms SET live_session_id=?,room_type='LIVE',updated_at=? WHERE id=?").run(value, at, roomId)
    })
    return { id: roomId, liveSessionId: value }
  }
  muteMember(ownerId, roomId, userId, muted = true) {
    if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可禁言')
    this.store.db.prepare("INSERT INTO chat_room_members(room_id,world_user_id,role,status,joined_at) VALUES(?,?, 'MEMBER',?,?) ON CONFLICT(room_id,world_user_id) DO UPDATE SET status=excluded.status").run(roomId, userId, muted ? 'MUTED' : 'ACTIVE', now())
    return { roomId, userId, status: muted ? 'MUTED' : 'ACTIVE' }
  }
  activeLiveRoom() {
    return this.store.db.prepare("SELECT * FROM chat_rooms WHERE room_type='LIVE' AND status='ACTIVE' AND live_session_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1").get() || null
  }
  deleteMessage(viewer, messageId) {
    this.member(viewer); const row = this.store.db.prepare('SELECT * FROM chat_room_messages WHERE id=?').get(messageId); if (!row) throw new Error('消息不存在')
    if (!this.isOwner(viewer) && row.author_world_user_id !== viewer.id) throw new Error('无权删除')
    this.store.db.prepare("UPDATE chat_room_messages SET status='DELETED',deleted_at=? WHERE id=?").run(now(), messageId); return { deleted: true }
  }

  mystery(viewer) { const row = this.store.db.prepare('SELECT * FROM mysteries LIMIT 1').get(); if (!row) return null; if (row.status !== 'OPEN' && !this.isOwner(viewer)) return null; return { id: row.id, name: row.name, summary: row.summary, status: row.status, visibility: row.visibility, joined: this.isOwner(viewer) || (!!viewer && !!this.store.db.prepare("SELECT 1 FROM mystery_members WHERE mystery_id=? AND world_user_id=? AND status='ACTIVE'").get(row.id, viewer.id)) } }
  createMystery(ownerId, input = {}) {
    if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可创建秘境')
    if (this.store.db.prepare('SELECT 1 FROM mysteries').get()) throw new Error('每个小世界只有一个秘境')
    const mysteryId = randomUUID(); const at = now()
    const name = this.filter(text(input.name, 80) || '秘境', 'mystery', mysteryId, ownerId)
    const summary = this.filter(text(input.summary, 1000), 'mystery', mysteryId, ownerId)
    this.store.db.prepare('INSERT INTO mysteries(id,owner_world_user_id,name,summary,visibility,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(mysteryId, ownerId, name, summary, input.visibility || 'PUBLIC', 'OPEN', at, at)
    this.store.db.prepare("INSERT INTO mystery_members(mystery_id,world_user_id,role,status,joined_at) VALUES(?,?, 'OWNER','ACTIVE',?)").run(mysteryId, ownerId, at)
    return { id: mysteryId }
  }
  joinMystery(viewer, mysteryId) { this.member(viewer); const mystery = this.store.db.prepare('SELECT * FROM mysteries WHERE id=?').get(mysteryId); if (!mystery || mystery.status !== 'OPEN') throw new Error('秘境未开放'); this.store.db.prepare("INSERT INTO mystery_members(mystery_id,world_user_id,role,status,joined_at) VALUES(?,?, 'MEMBER','ACTIVE',?) ON CONFLICT(mystery_id,world_user_id) DO UPDATE SET status='ACTIVE'").run(mysteryId, viewer.id, now()); return { joined: true } }
  groups(viewer, mysteryId) { this.requireMysteryMember(viewer, mysteryId); return this.store.db.prepare("SELECT id,name,description,visibility FROM mystery_groups WHERE mystery_id=? ORDER BY created_at").all(mysteryId) }
  groupRow(groupId) { const row = this.store.db.prepare('SELECT * FROM mystery_groups WHERE id=?').get(groupId); if (!row) throw new Error('小组不存在'); return row }
  createGroup(ownerId, mysteryId, input = {}) { if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可创建小组'); const groupId = randomUUID(); const at = now(); const name = this.filter(text(input.name, 80) || '小组', 'mystery_group', groupId, ownerId); const description = this.filter(text(input.description, 1000), 'mystery_group', groupId, ownerId); this.store.db.prepare("INSERT INTO mystery_groups(id,mystery_id,name,description,visibility,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").run(groupId, mysteryId, name, description, input.visibility || 'MEMBERS', at, at); return { id: groupId } }
  posts(viewer, groupId) { const group = this.groupRow(groupId); this.requireMysteryMember(viewer, group.mystery_id); return this.store.db.prepare("SELECT p.id,p.title,p.body,p.created_at,u.display_name,u.username FROM mystery_group_posts p JOIN world_users u ON u.id=p.author_world_user_id WHERE p.group_id=? AND p.status='VISIBLE' ORDER BY p.created_at DESC LIMIT 100").all(groupId).map((p) => ({ id: p.id, title: p.title, body: p.body, authorName: p.display_name || p.username, createdAt: p.created_at })) }
  addPost(viewer, groupId, input = {}) { this.member(viewer); const group = this.groupRow(groupId); this.requireMysteryMember(viewer, group.mystery_id); const at = now(); const postId = randomUUID(); const title = this.filter(text(input.title, 200), 'mystery_post', postId, viewer.id); const body = this.filter(text(input.body, 20000), 'mystery_post', postId, viewer.id); this.store.db.prepare("INSERT INTO mystery_group_posts(id,group_id,author_world_user_id,title,body,status,created_at,updated_at) VALUES(?,?,?,?,?, 'VISIBLE',?,?)").run(postId, groupId, viewer.id, title, body, at, at); this.points.award(viewer.id, 'MYSTERY_POST', 'group', groupId); if (!this.isOwner(viewer)) this.notify('MYSTERY_POST', postId, viewer.display_name || viewer.username, `/#mystery-post-${postId}`); return { id: postId } }
  activities(viewer, mysteryId) { this.requireMysteryMember(viewer, mysteryId); return this.store.db.prepare("SELECT id,title,body,capacity,status,start_at,end_at FROM mystery_activities WHERE mystery_id=? ORDER BY start_at").all(mysteryId).map((a) => ({ id: a.id, title: a.title, body: a.body, capacity: a.capacity, status: a.status, startAt: a.start_at, endAt: a.end_at })) }
  createActivity(ownerId, mysteryId, input = {}) { if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可创建活动'); const activityId = randomUUID(); const at = now(); const title = this.filter(text(input.title, 120) || '活动', 'mystery_activity', activityId, ownerId); const body = this.filter(text(input.body, 5000), 'mystery_activity', activityId, ownerId); this.store.db.prepare("INSERT INTO mystery_activities(id,mystery_id,title,body,capacity,status,start_at,end_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)").run(activityId, mysteryId, title, body, input.capacity ? Number(input.capacity) : null, input.status === 'CLOSED' ? 'CLOSED' : 'OPEN', input.startAt || null, input.endAt || null, at, at); return { id: activityId } }
  markAttendance(ownerId, activityId, userId) {
    if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可确认到场')
    const activity = this.store.db.prepare('SELECT * FROM mystery_activities WHERE id=?').get(activityId)
    if (!activity) throw new Error('活动不存在')
    const signup = this.store.db.prepare("SELECT * FROM mystery_activity_signups WHERE activity_id=? AND world_user_id=? AND status='ACTIVE'").get(activityId, userId)
    if (!signup) throw new Error('该成员未报名')
    this.points.award(userId, 'ACTIVITY_ATTEND', 'activity', activityId)
    return { ok: true }
  }
  signup(viewer, activityId) {
    this.member(viewer)
    const activity = this.store.db.prepare('SELECT * FROM mystery_activities WHERE id=?').get(activityId)
    if (!activity || activity.status !== 'OPEN') throw new Error('活动未开放')
    this.requireMysteryMember(viewer, activity.mystery_id)
    const at = now()
    this.store.transaction(() => {
      const existing = this.store.db.prepare('SELECT * FROM mystery_activity_signups WHERE activity_id=? AND world_user_id=?').get(activityId, viewer.id)
      if (existing?.status === 'ACTIVE') return
      if (activity.capacity) {
        const count = this.store.db.prepare("SELECT COUNT(*) AS n FROM mystery_activity_signups WHERE activity_id=? AND status='ACTIVE'").get(activityId).n
        if (count >= activity.capacity) throw new Error('名额已满')
      }
      this.store.db.prepare("INSERT INTO mystery_activity_signups(activity_id,world_user_id,status,created_at,updated_at) VALUES(?,?, 'ACTIVE',?,?) ON CONFLICT(activity_id,world_user_id) DO UPDATE SET status='ACTIVE',updated_at=excluded.updated_at").run(activityId, viewer.id, at, at)
    })
    this.points.award(viewer.id, 'ACTIVITY_SIGNUP', 'activity', activityId)
    this.notify('MYSTERY_SIGNUP', `signup:${activityId}:${viewer.id}`, viewer.display_name || viewer.username, `/#activity-${activityId}`)
    return { signedUp: true }
  }
  cancelSignup(viewer, activityId) {
    this.member(viewer)
    this.store.db.prepare("UPDATE mystery_activity_signups SET status='CANCELLED',updated_at=? WHERE activity_id=? AND world_user_id=?").run(now(), activityId, viewer.id)
    return { cancelled: true }
  }
  setActivityStatus(ownerId, activityId, status) {
    if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可管理活动')
    if (!['OPEN', 'CLOSED', 'CANCELLED'].includes(status)) throw new Error('无效的活动状态')
    this.store.db.prepare('UPDATE mystery_activities SET status=?,updated_at=? WHERE id=?').run(status, now(), activityId)
    return { id: activityId, status }
  }

  directThreadFor(viewer, threadId) {
    this.member(viewer)
    const row = this.store.db.prepare('SELECT * FROM world_direct_threads WHERE id=?').get(threadId)
    if (!row) throw new Error('会话不存在')
    if (row.user_a_id !== viewer.id && row.user_b_id !== viewer.id) throw new Error('无权访问会话')
    const otherId = row.user_a_id === viewer.id ? row.user_b_id : row.user_a_id
    const other = this.auth.userById(otherId)
    if (!other || other.status !== 'ACTIVE') throw new Error('对方账号不可用')
    return { ...row, other }
  }
  directThreads(viewer) {
    this.member(viewer)
    const rows = this.store.db.prepare("SELECT t.*, u.display_name,u.username FROM world_direct_threads t JOIN world_users u ON u.id=CASE WHEN t.user_a_id=? THEN t.user_b_id ELSE t.user_a_id END WHERE (t.user_a_id=? OR t.user_b_id=?) AND u.status='ACTIVE' ORDER BY t.updated_at DESC LIMIT 100").all(viewer.id, viewer.id, viewer.id)
    return rows.map((row) => {
      const last = this.store.db.prepare("SELECT body,created_at FROM world_direct_messages WHERE thread_id=? AND status='VISIBLE' ORDER BY created_at DESC LIMIT 1").get(row.id)
      return { id: row.id, otherId: row.user_a_id === viewer.id ? row.user_b_id : row.user_a_id, otherName: row.display_name || row.username, lastMessage: last?.body || '', updatedAt: row.updated_at, createdAt: row.created_at }
    })
  }
  openDirect(viewer, targetId) {
    this.member(viewer); const target = this.target(targetId)
    if (target.id === viewer.id) throw new Error('不能和自己私聊')
    const [a, b] = pair(viewer.id, target.id); const at = now()
    const existing = this.store.db.prepare('SELECT * FROM world_direct_threads WHERE user_a_id=? AND user_b_id=?').get(a, b)
    if (existing) return { id: existing.id, otherId: target.id, otherName: target.display_name || target.username }
    const threadId = randomUUID()
    this.store.db.prepare('INSERT INTO world_direct_threads(id,user_a_id,user_b_id,created_at,updated_at) VALUES(?,?,?,?,?)').run(threadId, a, b, at, at)
    return { id: threadId, otherId: target.id, otherName: target.display_name || target.username }
  }
  directMessages(viewer, threadId) {
    const thread = this.directThreadFor(viewer, threadId)
    return this.store.db.prepare("SELECT m.id,m.body,m.author_world_user_id,m.created_at,u.display_name,u.username FROM world_direct_messages m JOIN world_users u ON u.id=m.author_world_user_id WHERE m.thread_id=? AND m.status='VISIBLE' ORDER BY m.created_at ASC LIMIT 200").all(thread.id).map((message) => ({ id: message.id, body: message.body, authorId: message.author_world_user_id, authorName: message.author_world_user_id === viewer.id ? '我' : thread.other.display_name || thread.other.username, createdAt: message.created_at }))
  }
  sendDirect(viewer, threadId, body) {
    const thread = this.directThreadFor(viewer, threadId)
    let value = text(body, 4000); if (!value) throw new Error('消息不能为空')
    const messageId = randomUUID()
    if (sensitiveEnabled(this.store, 'sensitive_chat_enabled', '0')) value = this.filter(value, 'direct_message', messageId, viewer.id)
    const at = now()
    this.store.transaction(() => {
      this.store.db.prepare("INSERT INTO world_direct_messages(id,thread_id,author_world_user_id,body,status,created_at) VALUES(?,?,?,?, 'VISIBLE',?)").run(messageId, thread.id, viewer.id, value, at)
      this.store.db.prepare('UPDATE world_direct_threads SET updated_at=? WHERE id=?').run(at, thread.id)
      this.store.db.prepare("DELETE FROM world_direct_messages WHERE thread_id=? AND id NOT IN (SELECT id FROM world_direct_messages WHERE thread_id=? ORDER BY created_at DESC LIMIT 500)").run(thread.id, thread.id)
    })
    this.notify('DIRECT_MESSAGE', messageId, viewer.display_name || viewer.username, `/#chat-direct-${thread.id}`, thread.other)
    return { id: messageId, body: value, authorId: viewer.id, authorName: '我', createdAt: at }
  }
  deleteDirectMessage(viewer, messageId) {
    this.member(viewer)
    const row = this.store.db.prepare('SELECT * FROM world_direct_messages WHERE id=?').get(messageId)
    if (!row) throw new Error('消息不存在')
    const thread = this.directThreadFor(viewer, row.thread_id)
    if (!this.isOwner(viewer) && row.author_world_user_id !== viewer.id) throw new Error('无权删除')
    this.store.db.prepare("UPDATE world_direct_messages SET status='DELETED',deleted_at=? WHERE id=?").run(now(), messageId)
    return { deleted: true, id: messageId, threadId: thread.id }
  }
  deleteGroupPost(viewer, postId) {
    this.member(viewer)
    const row = this.store.db.prepare('SELECT * FROM mystery_group_posts WHERE id=?').get(postId)
    if (!row) throw new Error('帖子不存在')
    if (!this.isOwner(viewer) && row.author_world_user_id !== viewer.id) throw new Error('无权删除')
    this.store.db.prepare("UPDATE mystery_group_posts SET status='DELETED',updated_at=? WHERE id=?").run(now(), postId)
    return { deleted: true, id: postId }
  }
  deleteGroup(ownerId, groupId) {
    if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可删除小组')
    this.store.transaction(() => {
      this.store.db.prepare('DELETE FROM mystery_group_members WHERE group_id=?').run(groupId)
      this.store.db.prepare('DELETE FROM mystery_groups WHERE id=?').run(groupId)
    })
    return { deleted: true, id: groupId }
  }
  deleteActivity(ownerId, activityId) {
    if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可删除活动')
    this.store.db.prepare("UPDATE mystery_activities SET status='CANCELLED',updated_at=? WHERE id=?").run(now(), activityId)
    return { cancelled: true, id: activityId }
  }
  updateRoom(ownerId, roomId, input = {}) {
    if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可编辑聊天室')
    const room = this.store.db.prepare('SELECT * FROM chat_rooms WHERE id=?').get(roomId)
    if (!room) throw new Error('聊天室不存在')
    const name = input.name === undefined ? room.name : this.filter(text(input.name, 80), 'chat_room', roomId, ownerId) || room.name
    const visibility = ['MEMBERS', 'FRIENDS', 'PUBLIC_READ'].includes(input.visibility) ? input.visibility : room.visibility
    this.store.db.prepare('UPDATE chat_rooms SET name=?,visibility=?,retention_messages=?,retention_days=?,updated_at=? WHERE id=?').run(name, visibility, Number(input.retentionMessages) || room.retention_messages, Number(input.retentionDays) || room.retention_days, now(), roomId)
    return { id: roomId, name, visibility }
  }
  closeRoom(ownerId, roomId) {
    if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可关闭聊天室')
    this.store.db.prepare("UPDATE chat_rooms SET status='CLOSED',updated_at=? WHERE id=?").run(now(), roomId)
    return { closed: true, id: roomId }
  }
  removeRoomMember(ownerId, roomId, userId) {
    if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可移出成员')
    this.store.db.prepare("UPDATE chat_room_members SET status='REMOVED' WHERE room_id=? AND world_user_id=?").run(roomId, userId)
    return { removed: true, roomId, userId }
  }
  sensitiveRules() { return this.store.db.prepare('SELECT id,pattern,normalized_pattern,action,replacement,enabled FROM sensitive_rules ORDER BY created_at').all() }
  addSensitiveRule(ownerId, input = {}) { if (!this.isOwner({ id: ownerId, role: 'OWNER' })) throw new Error('仅主人可管理敏感词'); const pattern = text(input.pattern, 120); if (!pattern) throw new Error('敏感词不能为空'); const ruleId = randomUUID(); this.store.db.prepare("INSERT INTO sensitive_rules(id,pattern,normalized_pattern,action,replacement,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)").run(ruleId, pattern, pattern.toLowerCase(), input.action === 'BLOCK' ? 'BLOCK' : 'MASK', text(input.replacement, 120), input.enabled === false ? 0 : 1, now(), now()); return { id: ruleId } }
  applySensitive(value) { return this.filter(value, 'manual', '', null) }
  sensitiveHits(limit = 100) {
    return this.store.db.prepare('SELECT h.*,r.pattern FROM sensitive_hits h LEFT JOIN sensitive_rules r ON r.id=h.rule_id ORDER BY h.created_at DESC LIMIT ?').all(Math.max(1, Math.min(Number(limit) || 100, 500)))
  }
}