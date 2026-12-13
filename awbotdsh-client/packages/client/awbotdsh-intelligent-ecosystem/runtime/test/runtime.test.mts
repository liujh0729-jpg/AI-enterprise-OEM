import test from 'node:test'
import assert from 'node:assert/strict'
import { Runtime } from '../lib/runtime.js'

test('visibility changes come from the platform and revoke local sessions', async () => {
  const runtime = new Runtime()
  const settings = new Map([['visibility', 'PUBLIC'], ['visibility_version', '1']])
  const statements = []
  runtime.store = {
    setSetting: (key, value) => settings.set(key, value),
    db: { prepare: (sql) => ({ run: () => statements.push(sql) }) },
  }
  runtime.platform = {
    setVisibility: async (value) => {
      assert.equal(value, 'FRIENDS')
      return { visibility: value, visibilityVersion: 2 }
    },
  }
  assert.deepEqual(await runtime.setVisibility('FRIENDS'), {
    visibility: 'FRIENDS',
    visibilityVersion: 2,
  })
  assert.equal(settings.get('visibility'), 'FRIENDS')
  assert.equal(settings.get('visibility_version'), 2)
  assert.deepEqual(statements, ['DELETE FROM local_sessions'])
  await assert.rejects(runtime.setVisibility('EVERYONE'), /unsupported visibility/)
})

test('mode-specific media stop cannot stop a different active session', async () => {
  const runtime = new Runtime()
  runtime.room = { active: { mode: 'CALL' }, stop: async () => ({ stopped: true }) }
  await assert.rejects(runtime.stopMedia('LIVE'), /current media mode is CALL/)
  assert.deepEqual(await runtime.stopMedia('CALL'), { stopped: true })
})

test('bind code redemption and social notification use the connected AIworkin platform', async () => {
  const requests = []
  const runtime = new Runtime()
  runtime.open = true
  runtime.address = () => '2001:db8::1'
  runtime.store = {
    get: () => 'world-1',
    setting: (key, fallback) => key === 'port' ? '17630' : key === 'name' ? '测试世界' : fallback,
  }
  const bindings = []
  runtime.localAuth = {
    bindAiworkin: (id, binding) => { bindings.push([id, binding]); return { id, aiworkinUserId: binding?.userId || null } },
  }
  runtime.localPlatform = {
    redeemBindCode: async (body) => {
      requests.push(['redeem', body])
      return { userId: 'account-1', username: 'Alice', displayName: 'Alice', bindProof: 'proof-1', proofExpiresAt: Date.now() + 60_000 }
    },
    notifySocial: async (body) => { requests.push(['notify', body]); return { ok: true } },
  }
  const user = await runtime.bindAiworkin({ id: 'member-1', displayName: 'Alice' }, 'ABCD-EFGH-JKLM')
  assert.equal(user.aiworkinUserId, 'account-1')
  await runtime.notifySocial({ eventType: 'DIRECT_MESSAGE', eventId: 'message-1', actorName: 'Bob', path: 'chat/message-1', targetType: 'MEMBER', targetUserId: 'account-1', targetMemberId: 'member-1', targetProof: 'proof-1' })
  assert.deepEqual(requests.map(([kind]) => kind), ['redeem', 'notify'])
  assert.deepEqual(requests[0][1], { code: 'ABCD-EFGH-JKLM', worldId: 'world-1', memberUserId: 'member-1', memberName: 'Alice' })
  assert.equal(bindings.length, 1)
  assert.equal(bindings[0][0], 'member-1')
  assert.equal(bindings[0][1].userId, 'account-1')
  assert.equal(bindings[0][1].bindProof, 'proof-1')
  assert.equal(typeof bindings[0][1].proofExpiresAt, 'number')
  assert.deepEqual(requests[1][1], {
    worldId: 'world-1', worldName: '测试世界', eventType: 'DIRECT_MESSAGE', eventId: 'message-1',
    targetType: 'MEMBER', targetUserId: 'account-1', targetMemberId: 'member-1', targetProof: 'proof-1',
    actorName: 'Bob', url: 'http://[2001:db8::1]:17630/chat/message-1',
  })
})

test('member AI chat sends the bind proof and stores the conversation locally', async () => {
  const runtime = new Runtime()
  const appended = []
  let captured = null
  runtime.store = { get: (key) => key === 'world_id' ? 'world-1' : null }
  runtime.localAuth = {
    userById: () => ({ id: 'member-1', aiworkin_user_id: 'account-1', aiworkin_bind_proof: 'proof-1' }),
  }
  runtime.localAi = {
    buildContext: (user, scopes) => [{ kind: 'content:blog', title: '计划', text: scopes.chats ? '含私聊' : '公开内容' }],
    meta: (items) => ({ items: items.length, chars: items.reduce((sum, item) => sum + item.text.length, 0) }),
    createSession: () => 'session-1',
    append: (sessionId, role, body) => appended.push([sessionId, role, body]),
    deleteSession: () => {},
  }
  runtime.localPlatform = {
    aiChat: async (body) => {
      captured = body
      return { text: '总结好了', usage: { chargedAwcoin: 3 } }
    },
  }
  const result = await runtime.aiChat({ id: 'member-1' }, { task: 'SUMMARY', message: '总结一下', scopes: { chats: true } })
  assert.equal(result.sessionId, 'session-1')
  assert.equal(result.text, '总结好了')
  assert.deepEqual(result.usage, { chargedAwcoin: 3 })
  assert.deepEqual(result.context, { items: 1, chars: 3 })
  assert.equal(captured.worldId, 'world-1')
  assert.equal(captured.memberUserId, 'member-1')
  assert.equal(captured.proof, 'proof-1')
  assert.equal(captured.task, 'SUMMARY')
  assert.deepEqual(captured.messages, [{ role: 'user', content: '总结一下' }])
  assert.match(captured.operationId, /^[a-f0-9]{32}$/)
  assert.deepEqual(appended, [
    ['session-1', 'USER', '总结一下'],
    ['session-1', 'ASSISTANT', '总结好了'],
  ])
})

test('owner imports AIworkin articles once and can polish content', async () => {
  const runtime = new Runtime()
  const seen = new Set()
  runtime.store = {
    get: (key) => key === 'world_id' ? 'world-1' : null,
    db: {
      prepare: () => ({
        get: (id) => seen.has(id) ? { content_id: 'content-1' } : undefined,
        run: (id) => seen.add(id),
      }),
    },
  }
  const created = []
  runtime.localContent = {
    create: (ownerId, input) => { const row = { id: `content-${created.length + 1}`, ...input }; created.push(row); return row },
  }
  let contentBody = null
  runtime.localPlatform = {
    ownerArticles: async () => ({
      list: [{ id: 'article-1', title: '标题', body: '<p>正文</p>', visibility: 'PUBLIC' }],
    }),
    aiContent: async (body) => { contentBody = body; return { text: '润色结果', usage: { chargedAwcoin: 2 } } },
  }
  const first = await runtime.importAiworkinArticles({ id: 'owner-1', role: 'OWNER' })
  assert.equal(first.imported, 1)
  assert.equal(first.skipped, 0)
  assert.equal(created[0].title, '标题')
  const second = await runtime.importAiworkinArticles({ id: 'owner-1', role: 'OWNER' })
  assert.equal(second.imported, 0)
  assert.equal(second.skipped, 1)
  const polished = await runtime.aiContent({ id: 'owner-1', role: 'OWNER' }, { task: 'POLISH', text: '原文' })
  assert.equal(polished.text, '润色结果')
  assert.equal(contentBody.task, 'POLISH')
  assert.equal(contentBody.text, '原文')
  assert.equal(contentBody.worldId, 'world-1')
  assert.match(contentBody.operationId, /^[a-f0-9]{32}$/)
  await assert.rejects(
    runtime.importAiworkinArticles({ id: 'member-1', role: 'MEMBER' }),
    /仅主人/,
  )
})

test('world event sync stores events and advances the local cursor', async () => {
  const runtime = new Runtime()
  const settings = new Map()
  const stored = []
  runtime.store = {
    get: (key) => key === 'world_id' ? 'world-1' : settings.get(key) || null,
    set: (key, value) => settings.set(key, value),
  }
  runtime.localEvents = {
    upsertMany: (list) => { stored.push(...list); return list.length },
  }
  runtime.localPlatform = {
    worldEvents: async (worldId, after) => ({ list: [{ id: 'event-1', title: '公告', publishedAt: 3000 }], nextCursor: 3000 }),
  }
  const result = await runtime.syncWorldEvents()
  assert.deepEqual(result, { added: 1, nextCursor: 3000 })
  assert.equal(settings.get('world_events_cursor'), 3000)
  assert.equal(stored[0].id, 'event-1')
})

test('member AI requires a bound AIworkin identity', async () => {
  const runtime = new Runtime()
  runtime.store = { get: () => 'world-1' }
  runtime.localAuth = { userById: () => ({ id: 'member-1', aiworkin_user_id: null, aiworkin_bind_proof: null }) }
  await assert.rejects(runtime.aiChat({ id: 'member-1' }, { message: 'hi' }), /绑定 AIworkin/)
})


