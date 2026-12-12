import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalPoints } from '../lib/local-points.js'
import { LocalSocial } from '../lib/local-social.js'
import { LocalAi } from '../lib/local-ai.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-ai-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const content = new LocalContent(store, auth)
  const points = new LocalPoints(store, auth)
  const social = new LocalSocial(store, auth, content, points)
  const ai = new LocalAi(store, auth, social)
  t.after(async () => { try { store.db.close() } catch {} ; await rm(dir, { recursive: true, force: true }) })
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  store.setSetting('registration_mode', 'OPEN')
  const member = auth.register({ username: 'alice', password: 'alice-pass-123', displayName: 'Alice' })
  store.db.prepare("INSERT INTO contents(id,kind,title,body,visibility,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
    .run(randomUUID(), 'blog', '公开计划', '本周发布计划', 'PUBLIC', Date.now(), Date.now())
  return { store, auth, content, points, social, ai, owner, member }
}

test('AI context defaults to public world content and excludes chats until opted in', async (t) => {
  const f = await fixture(t)
  const viewer = { id: f.member.id, role: 'MEMBER', username: 'alice', display_name: 'Alice' }
  const thread = f.social.openDirect(viewer, f.owner.id)
  f.social.sendDirect(viewer, thread.id, '这是私聊内容')
  const defaults = f.ai.buildContext(viewer, {})
  assert.ok(defaults.some((item) => item.text.includes('本周发布计划')))
  assert.ok(!defaults.some((item) => item.kind === 'chat:direct'))
  const optedIn = f.ai.buildContext(viewer, { chats: true })
  const chat = optedIn.find((item) => item.kind === 'chat:direct')
  assert.ok(chat)
  assert.ok(chat.text.includes('这是私聊内容'))
  assert.ok(f.ai.meta(optedIn).chars <= 12000)
})

test('AI sessions stay scoped to the owning member', async (t) => {
  const f = await fixture(t)
  const viewer = { id: f.member.id, role: 'MEMBER', username: 'alice', display_name: 'Alice' }
  const sessionId = f.ai.createSession(viewer, 'SUMMARY', '总结私聊')
  f.ai.append(sessionId, 'USER', '总结一下')
  f.ai.append(sessionId, 'ASSISTANT', '好的')
  assert.deepEqual(f.ai.sessions(viewer).map((row) => row.id), [sessionId])
  const detail = f.ai.session(viewer, sessionId)
  assert.deepEqual(detail.messages.map((item) => item.role), ['user', 'assistant'])
  assert.throws(() => f.ai.session({ id: f.owner.id }, sessionId), /AI 会话不存在/)
  f.ai.deleteSession(viewer, sessionId)
  assert.deepEqual(f.ai.sessions(viewer), [])
})
