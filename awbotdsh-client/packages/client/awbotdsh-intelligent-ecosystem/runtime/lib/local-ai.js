import { randomUUID } from 'node:crypto'

const MAX_CONTEXT_CHARS = 12000
const MAX_CONTENT_ITEMS = 5
const MAX_CHAT_THREADS = 3
const MAX_ROOM_ITEMS = 3
const MAX_MESSAGES_PER_SCOPE = 20

function now() { return Date.now() }
function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function plain(value, max) { return text(String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '), max) }
function id(value) { const result = text(value, 100); if (!/^[a-zA-Z0-9_-]+$/.test(result)) throw new Error('无效 ID'); return result }

export class LocalAi {
  constructor(store, auth, social) { this.store = store; this.auth = auth; this.social = social }

  buildContext(viewer, scopes = {}) {
    const items = []
    if (scopes.worldPublic !== false) {
      const rows = this.store.db.prepare("SELECT kind,title,body FROM contents WHERE status='PUBLISHED' AND deleted_at IS NULL AND visibility='PUBLIC' ORDER BY updated_at DESC LIMIT ?").all(MAX_CONTENT_ITEMS)
      for (const row of rows) items.push({ kind: `content:${row.kind}`, title: plain(row.title, 120), text: plain(row.body, 600) })
    }
    if (scopes.myPosts !== false) {
      const rows = this.store.db.prepare("SELECT p.title,p.body FROM mystery_group_posts p JOIN mystery_groups g ON g.id=p.group_id JOIN mystery_members m ON m.mystery_id=g.mystery_id AND m.world_user_id=? AND m.status='ACTIVE' WHERE p.author_world_user_id=? AND p.status='VISIBLE' ORDER BY p.created_at DESC LIMIT 10").all(viewer.id, viewer.id)
      for (const row of rows) items.push({ kind: 'mystery:mine', title: plain(row.title, 120), text: plain(row.body, 800) })
    }
    if (scopes.chats === true) {
      const threads = this.store.db.prepare('SELECT id FROM world_direct_threads WHERE user_a_id=? OR user_b_id=? ORDER BY updated_at DESC LIMIT ?').all(viewer.id, viewer.id, MAX_CHAT_THREADS)
      for (const thread of threads) {
        const rows = this.store.db.prepare("SELECT m.body,u.display_name,u.username FROM world_direct_messages m JOIN world_users u ON u.id=m.author_world_user_id WHERE m.thread_id=? AND m.status='VISIBLE' ORDER BY m.created_at DESC LIMIT ?").all(thread.id, MAX_MESSAGES_PER_SCOPE).reverse()
        const body = rows.map((row) => `${row.display_name || row.username}: ${plain(row.body, 300)}`).join('\n')
        if (body) items.push({ kind: 'chat:direct', title: '私聊', text: body })
      }
    }
    if (scopes.rooms === true) {
      const rooms = this.social.rooms(viewer).slice(0, MAX_ROOM_ITEMS)
      for (const room of rooms) {
        const rows = this.social.messages(viewer, room.id).slice(-MAX_MESSAGES_PER_SCOPE)
        const body = rows.map((row) => `${row.authorName}: ${plain(row.body, 300)}`).join('\n')
        if (body) items.push({ kind: 'chat:room', title: plain(room.name, 80), text: body })
      }
    }
    const bounded = []
    let total = 0
    for (const item of items) {
      if (!item.text) continue
      const remaining = MAX_CONTEXT_CHARS - total
      if (remaining <= 0) break
      const value = { ...item, text: item.text.slice(0, remaining) }
      bounded.push(value)
      total += value.text.length
    }
    return bounded
  }

  meta(items) {
    return { items: items.length, chars: items.reduce((sum, item) => sum + item.text.length, 0) }
  }

  createSession(viewer, task, title) {
    const sessionId = randomUUID(); const at = now()
    this.store.db.prepare('INSERT INTO ai_sessions(id,world_user_id,task,title,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .run(sessionId, viewer.id, text(task, 20).toUpperCase() || 'CHAT', text(title, 80), at, at)
    return sessionId
  }

  append(sessionId, role, body) {
    const messageId = randomUUID(); const at = now()
    this.store.transaction(() => {
      this.store.db.prepare('INSERT INTO ai_messages(id,session_id,role,body,created_at) VALUES(?,?,?,?,?)').run(messageId, sessionId, role === 'ASSISTANT' ? 'ASSISTANT' : 'USER', text(body, 20000), at)
      this.store.db.prepare('UPDATE ai_sessions SET updated_at=? WHERE id=?').run(at, sessionId)
    })
    return messageId
  }

  sessions(viewer) {
    return this.store.db.prepare('SELECT id,task,title,created_at,updated_at FROM ai_sessions WHERE world_user_id=? ORDER BY updated_at DESC LIMIT 100').all(viewer.id)
      .map((row) => ({ id: row.id, task: row.task, title: row.title, createdAt: row.created_at, updatedAt: row.updated_at }))
  }

  session(viewer, sessionId) {
    const row = this.store.db.prepare('SELECT * FROM ai_sessions WHERE id=? AND world_user_id=?').get(id(sessionId), viewer.id)
    if (!row) throw new Error('AI 会话不存在')
    const messages = this.store.db.prepare('SELECT id,role,body,created_at FROM ai_messages WHERE session_id=? ORDER BY created_at').all(row.id)
      .map((item) => ({ id: item.id, role: item.role === 'ASSISTANT' ? 'assistant' : 'user', body: item.body, createdAt: item.created_at }))
    return { id: row.id, task: row.task, title: row.title, createdAt: row.created_at, updatedAt: row.updated_at, messages }
  }

  deleteSession(viewer, sessionId) {
    this.store.db.prepare('DELETE FROM ai_sessions WHERE id=? AND world_user_id=?').run(id(sessionId), viewer.id)
    return { deleted: true }
  }
}
