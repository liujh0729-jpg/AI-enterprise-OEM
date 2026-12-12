import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalPoints } from '../lib/local-points.js'
import { LocalPet } from '../lib/local-pet.js'
import { PetAgent } from '../lib/pet-agent.js'
import { createLocalServer } from '../lib/http.js'

const adapter = { pet: { chat: async function* () { yield { type: 'delta', text: '收到' }; yield { type: 'delta', text: '，主人' }; yield { type: 'usage', usage: { input: 3, output: 2 } } } } }

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-pet-http-'))
  const store = new Store(path.join(dir, 'data'))
  const localAuth = new LocalAuth(store)
  const localContent = new LocalContent(store, localAuth)
  const localPoints = new LocalPoints(store, localAuth)
  const pet = new LocalPet(store, localAuth, { adapter, points: localPoints })
  const runtime = { open: true, store, localAuth, localContent, localPoints, localPet: pet, adapter, capabilities: {}, address: () => '::1', room: { status: {} }, files: { descriptor: () => ({}), pathFor: async () => '' }, sourceDir: dir }
  runtime.petAgent = new PetAgent(pet, runtime)
  const server = await createLocalServer(runtime, { host: '::1', port: 0 })
  const port = server.address().port
  store.setSetting('port', String(port))
  t.after(() => { server.closeAllConnections?.(); server.close() })
  t.after(async () => { runtime.petAgent.shutdown(); store.close(); await rm(dir, { recursive: true, force: true }) })
  const base = `http://[::1]:${port}`
  const owner = localAuth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const member = localAuth.createMember(owner.id, { username: 'member', password: 'member-pass-123' })
  return { store, localAuth, pet, runtime, base, owner, member }
}
async function call(base, route, options = {}) {
  return fetch(`${base}${route}`, { ...options, headers: { host: new URL(base).host, ...(options.headers || {}) } })
}
async function login(base, username, password) {
  const response = await call(base, '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) })
  const body = await response.json()
  const cookie = response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
  return { cookie, csrf: body.csrf }
}
const write = (auth, body = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', cookie: auth.cookie, 'x-csrf-token': auth.csrf }, body: JSON.stringify(body) })
const read = (auth) => ({ headers: { cookie: auth.cookie } })

test('pet is off by default and owner can wake it up through admin settings', async (t) => {
  const f = await fixture(t)
  const owner = await login(f.base, 'owner', 'owner-pass-123')
  const hidden = await call(f.base, '/api/pet/status', read(owner))
  assert.equal(hidden.status, 409)
  let response = await call(f.base, '/api/admin/pet/settings', write(owner, { enabled: true }))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).enabled, true)
  response = await call(f.base, '/api/pet/status', read(owner))
  assert.equal(response.status, 200)
  const status = await response.json()
  assert.equal(status.state, 'IDLE')
  assert.equal(status.capabilities.chat, true)
})

test('admin routes require owner session and CSRF', async (t) => {
  const f = await fixture(t)
  const member = await login(f.base, 'member', 'member-pass-123')
  let response = await call(f.base, '/api/admin/pet/summary', read(member))
  assert.equal(response.status, 403)
  const owner = await login(f.base, 'owner', 'owner-pass-123')
  response = await call(f.base, '/api/admin/pet/settings', { method: 'POST', headers: { 'content-type': 'application/json', cookie: owner.cookie }, body: '{"enabled":true}' })
  assert.equal(response.status, 400)
  assert.match((await response.json()).error, /CSRF/)
})

test('member chat is blocked until owner opens it, then runs and persists', async (t) => {
  const f = await fixture(t)
  const owner = await login(f.base, 'owner', 'owner-pass-123')
  await call(f.base, '/api/admin/pet/settings', write(owner, { enabled: true }))
  const created = await (await call(f.base, '/api/admin/pet/personas', write(owner, { name: '小灵' }))).json()
  assert.equal(created.name, '小灵')

  const member = await login(f.base, 'member', 'member-pass-123')
  let response = await call(f.base, '/api/pet/threads', read(member))
  assert.equal(response.status, 403)
  assert.equal((await response.json()).error, 'PET_MEMBER_LOCKED')

  await call(f.base, '/api/admin/pet/settings', write(owner, { enabled: true, memberAccess: true }))
  const thread = await (await call(f.base, '/api/pet/threads', write(member, { personaId: created.id }))).json()
  response = await call(f.base, `/api/pet/threads/${thread.id}/messages`, write(member, { body: '在吗' }))
  assert.equal(response.status, 202)
  const accepted = await response.json()
  assert.equal(accepted.accepted, true)

  let messages = []
  for (let i = 0; i < 50; i += 1) {
    messages = (await (await call(f.base, `/api/pet/threads/${thread.id}/messages`, read(member))).json()).list
    if (messages.some((message) => message.role === 'ASSISTANT' && message.body.includes('主人'))) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.equal(messages.find((message) => message.role === 'USER').body, '在吗')
  const assistant = messages.find((message) => message.role === 'ASSISTANT')
  assert.equal(assistant.body, '收到，主人')
})

test('SSE stream announces ready and pushes the assistant reply', async (t) => {
  const f = await fixture(t)
  const owner = await login(f.base, 'owner', 'owner-pass-123')
  await call(f.base, '/api/admin/pet/settings', write(owner, { enabled: true }))
  await call(f.base, '/api/admin/pet/personas', write(owner, { name: '小灵' }))
  const thread = await (await call(f.base, '/api/pet/threads', write(owner))).json()
  const controller = new AbortController()
  t.after(() => controller.abort())
  const stream = await call(f.base, `/api/pet/threads/${thread.id}/stream`, { headers: { cookie: owner.cookie }, signal: controller.signal })
  assert.equal(stream.headers.get('content-type').startsWith('text/event-stream'), true)
  await call(f.base, `/api/pet/threads/${thread.id}/messages`, write(owner, { body: '你好' }))
  const reader = stream.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const deadline = Date.now() + 4000
  while (Date.now() < deadline && !buffer.includes('收到，主人')) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
  }
  controller.abort()
  assert.match(buffer, /event: ready/)
  assert.match(buffer, /收到，主人/)
})

test('R3 approval is created, disclosed and only granted once per action', async (t) => {
  const f = await fixture(t)
  const owner = await login(f.base, 'owner', 'owner-pass-123')
  await call(f.base, '/api/admin/pet/settings', write(owner, { enabled: true }))
  const persona = await (await call(f.base, '/api/admin/pet/personas', write(owner, { name: '小目', role: 'WATCHER' }))).json()
  const thread = await (await call(f.base, '/api/pet/threads', write(owner, { personaId: persona.id }))).json()
  const run = f.pet.startRun({ id: f.owner.id, role: 'OWNER' }, thread.id, { riskPeak: 'R3' }).run
  const approval = f.pet.createApproval(run.id, { tool: 'cua.click', risk: 'R3', summary: '点一下', disclosure: '点击「发布」' })
  const list = (await (await call(f.base, '/api/pet/approvals', read(owner))).json()).list
  assert.equal(list[0].disclosure, '点击「发布」')
  assert.equal(list[0].grantable, false)
  const decided = await (await call(f.base, `/api/pet/approvals/${approval.id}`, write(owner, { decision: 'APPROVE' }))).json()
  assert.equal(decided.state, 'APPROVED')
  const denied = await (await call(f.base, `/api/admin/pet/grants`, write(owner, { personaId: persona.id, tool: 'cua.click', risk: 'R3' })))
  assert.equal(denied.status, 400)
})

test('cancel endpoint stops a running turn', async (t) => {
  const f = await fixture(t)
  const owner = await login(f.base, 'owner', 'owner-pass-123')
  await call(f.base, '/api/admin/pet/settings', write(owner, { enabled: true }))
  await call(f.base, '/api/admin/pet/personas', write(owner, { name: '小灵' }))
  const thread = await (await call(f.base, '/api/pet/threads', write(owner))).json()
  const run = f.pet.startRun({ id: f.owner.id, role: 'OWNER' }, thread.id, {}).run
  const response = await call(f.base, `/api/pet/runs/${run.id}`, write(owner))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).status, 'CANCELLED')
})

test('visit admin endpoints list bots and decide pending actions', async (t) => {
  const f = await fixture(t)
  const owner = await login(f.base, 'owner', 'owner-pass-123')
  let revoked = null; let decided = null
  f.runtime.social = async (action, input) => {
    if (action === 'bot-list') return [{ id: 'bot-1', name: '远儿·出访', visibility: 'PUBLIC', installed: 0, created_at: 1 }]
    if (action === 'bot-action-list') return [{ id: 'act-1', bot_id: 'bot-1', action: 'chat.draft', target: 'visitor:1', status: 'PENDING', created_at: 2 }]
    if (action === 'bot-revoke') { revoked = input.botId; return { revoked: true } }
    if (action === 'bot-action-decide') { decided = input; return { id: input.actionId, status: input.approve ? 'APPROVED' : 'DENIED' } }
    throw new Error('unexpected ' + action)
  }
  let response = await call(f.base, '/api/admin/pet/visit', read(owner))
  const visit = await response.json()
  assert.equal(visit.bots[0].name, '远儿·出访')
  assert.equal(visit.actions[0].status, 'PENDING')
  await call(f.base, '/api/admin/pet/visit/revoke', write(owner, { botId: 'bot-1' }))
  assert.equal(revoked, 'bot-1')
  await call(f.base, '/api/admin/pet/visit/decide', write(owner, { actionId: 'act-1', approve: true }))
  assert.deepEqual(decided, { actionId: 'act-1', approve: true })
})

test('sky probe reports unbound and bound platform honestly', async (t) => {
  const f = await fixture(t)
  const owner = await login(f.base, 'owner', 'owner-pass-123')
  let response = await call(f.base, '/api/admin/pet/sky-probe', write(owner))
  assert.deepEqual(await response.json(), { bound: false, ok: false, error: 'PET_SKY_NOT_BOUND' })
  let called = null
  f.runtime.adapter.pet.skyClient = { call: async (op, args) => { called = [op, args]; return { ok: false, error: 'HTTP 401' } } }
  response = await call(f.base, '/api/admin/pet/sky-probe', write(owner))
  const bound = await response.json()
  assert.equal(bound.bound, true)
  assert.equal(bound.ok, false)
  assert.match(bound.error, /401/)
  assert.deepEqual(called, ['get_match_status', { matchRunId: 'probe' }])
})
