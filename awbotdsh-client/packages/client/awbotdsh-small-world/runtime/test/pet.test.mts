import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalPet } from '../lib/local-pet.js'
import { PetAgent } from '../lib/pet-agent.js'

async function fixture(t, adapter = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-pet-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const member = auth.createMember(owner.id, { username: 'member', password: 'member-pass-123' })
  const pet = new LocalPet(store, auth, { adapter })
  const localContent = new LocalContent(store, auth)
  const runtime = { store, localAuth: auth, localContent, adapter, localPet: pet, capabilities: {} }
  runtime.petAgent = new PetAgent(pet, runtime)
  t.after(async () => { runtime.petAgent.shutdown(); store.close(); await rm(dir, { recursive: true, force: true }) })
  pet.updateSettings(owner.id, { enabled: true })
  const viewer = (user) => ({ id: user.id, role: user.role })
  return { store, auth, owner, member, pet, runtime, viewer, asOwner: viewer(owner), asMember: viewer(member) }
}
function fakeChat(chunks, usage = { input: 12, output: 7 }) {
  return async function* () { for (const text of chunks) yield { type: 'delta', text }; yield { type: 'usage', usage } }
}

test('attribution: members cannot read other threads, owner can', async (t) => {
  const f = await fixture(t)
  const persona = f.pet.createPersona(f.owner.id, { name: '小灵' })
  const ownerThread = f.pet.ensureThread(f.asOwner, persona.id)
  f.pet.appendUser(f.asOwner, ownerThread.id, '私聊')
  assert.throws(() => f.pet.messages(f.asMember, ownerThread.id), /无权/)
  f.pet.updateSettings(f.owner.id, { memberAccess: true })
  const memberThread = f.pet.ensureThread(f.asMember, persona.id)
  assert.notEqual(memberThread.id, ownerThread.id)
  assert.equal(f.pet.listThreads(f.asMember).length, 1)
  assert.equal(f.pet.listThreads(f.asOwner).length, 2)
})

test('risk mapping is fixed and cannot be lowered by overrides', async (t) => {
  const f = await fixture(t)
  assert.equal(f.pet.riskFor('cua', 'click'), 'R3')
  assert.equal(f.pet.riskFor('awbotdsh_rpa', 'observe'), 'R1')
  assert.equal(f.pet.riskFor('awbotdsh_rpa', 'act'), 'R3')
  assert.equal(f.pet.riskFor('awbotdsh_browser', 'act'), 'R3')
  assert.equal(f.pet.riskFor('unknown_tool'), 'R2')
  const persona = f.pet.createPersona(f.owner.id, { name: '眼目', role: 'WATCHER', riskOverrides: { 'awbotdsh_rpa.screenshot': 'R2', 'cua.click': 'R1' } })
  const row = f.pet.personaRow(persona.id)
  assert.equal(f.pet.riskFor('awbotdsh_rpa', 'screenshot', row), 'R2')
  assert.equal(f.pet.riskFor('cua', 'click', row), 'R3')
})

test('R3 can never be permanently granted; R1 can', async (t) => {
  const f = await fixture(t)
  const persona = f.pet.createPersona(f.owner.id, { name: '小目' })
  assert.throws(() => f.pet.grant(f.asOwner, persona.id, { tool: 'cua.click', risk: 'R3' }), /R3/)
  assert.throws(() => f.pet.grant(f.asOwner, persona.id, { tool: 'x', risk: 'R3', decision: 'ALLOW_ALWAYS' }), /R3/)
  const result = f.pet.grant(f.asOwner, persona.id, { tool: 'awbotdsh_rpa.screenshot', risk: 'R1', scope: 'DAY' })
  assert.equal(result.grants.length, 1)
  assert.equal(f.pet.hasGrant(persona.id, 'awbotdsh_rpa.screenshot').scope, 'DAY')
  f.pet.revokeGrant(f.asOwner, persona.id, 'awbotdsh_rpa.screenshot')
  assert.equal(f.pet.hasGrant(persona.id, 'awbotdsh_rpa.screenshot'), null)
})

test('approval requires decision and expires by TTL, R3 blocked while clawed', async (t) => {
  const f = await fixture(t)
  const persona = f.pet.createPersona(f.owner.id, { name: '小灵' })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  const { run } = f.pet.startRun(f.asOwner, thread.id, { riskPeak: 'R3' })
  const approval = f.pet.createApproval(run.id, { tool: 'cua.click', risk: 'R3', summary: '点一下', disclosure: '点击「发送」' })
  assert.equal(approval.state, 'PENDING')
  assert.equal(f.pet.getRun(run.id).status, 'PENDING_APPROVAL')
  f.store.setSetting('pet_kill_switch', '1')
  assert.throws(() => f.pet.decideApproval(f.asOwner, approval.id, 'APPROVE'), /收爪/)
  f.store.setSetting('pet_kill_switch', '0')
  f.pet.db().prepare('UPDATE companion_approvals SET expires_at=? WHERE id=?').run(Date.now() - 1, approval.id)
  assert.equal(f.pet.decideApproval(f.asOwner, approval.id, 'APPROVE').state, 'EXPIRED')
})

test('quota stops a run without charging and reports HUNGRY', async (t) => {
  const f = await fixture(t)
  f.pet.updateSettings(f.owner.id, { dailyTokenBudget: 10 })
  const persona = f.pet.createPersona(f.owner.id, { name: '小灵' })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  f.pet.db().prepare('INSERT INTO companion_runs(id,thread_id,persona_id,requested_by,lane,risk_peak,steps,status,tokens_in,tokens_out,points_charged,started_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('seed', thread.id, persona.id, f.owner.id, 'GROUND', 'R0', 1, 'DONE', 5, 6, 0, Date.now())
  const started = f.pet.startRun(f.asOwner, thread.id, {})
  assert.equal(started.blocked, true)
  assert.equal(started.run.errorCode, 'PET_QUOTA_EXCEEDED')
  assert.equal(f.pet.status(f.asOwner).state, 'HUNGRY')
})

test('persona limit and kill switch on risky run', async (t) => {
  const f = await fixture(t)
  for (let i = 0; i < 5; i += 1) f.pet.createPersona(f.owner.id, { name: `p${i}` })
  assert.throws(() => f.pet.createPersona(f.owner.id, { name: 'p6' }), /最多/)
  const persona = f.pet.defaultPersona()
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  f.pet.updateSettings(f.owner.id, { killSwitch: true })
  assert.throws(() => f.pet.startRun(f.asOwner, thread.id, { riskPeak: 'R2' }), /爪子/)
  assert.equal(f.pet.startRun(f.asOwner, thread.id, { riskPeak: 'R1' }).blocked, false)
})

test('agent streams deltas, persists the assistant message and records usage', async (t) => {
  const f = await fixture(t, { pet: { chat: fakeChat(['你好', '，', '主人']) } })
  const persona = f.pet.createPersona(f.owner.id, { name: '小灵' })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  const userMessage = f.pet.appendUser(f.asOwner, thread.id, '在吗')
  const events = []
  f.pet.on((event) => { if (event.type === 'delta') events.push(event.text) })
  const result = await f.runtime.petAgent.run(f.asOwner, thread.id, userMessage)
  assert.equal(result.status, 'DONE')
  assert.equal(events.join(''), '你好，主人')
  const messages = f.pet.messages(f.asOwner, thread.id)
  const assistant = messages.at(-1)
  assert.equal(assistant.role, 'ASSISTANT')
  assert.equal(assistant.body, '你好，主人')
  const run = f.pet.getRun(result.runId)
  assert.equal(run.tokensIn, 12)
  assert.equal(run.tokensOut, 7)
  assert.equal(f.pet.status(f.asOwner).state, 'IDLE')
})

test('agent reports PET_NO_GATEWAY honestly instead of faking a reply', async (t) => {
  const f = await fixture(t)
  const persona = f.pet.createPersona(f.owner.id, { name: '小灵' })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  const userMessage = f.pet.appendUser(f.asOwner, thread.id, '在吗')
  const result = await f.runtime.petAgent.run(f.asOwner, thread.id, userMessage)
  assert.equal(result.status, 'FAILED')
  assert.equal(result.errorCode, 'PET_NO_GATEWAY')
  assert.match(f.pet.messages(f.asOwner, thread.id).at(-1).body, /PET_NO_GATEWAY/)
})

test('agent cancel aborts an in-flight reply', async (t) => {
  const slow = async function* () { yield { type: 'delta', text: '说到一半' }; await new Promise((resolve) => setTimeout(resolve, 50)); yield { type: 'delta', text: '不该出现' } }
  const f = await fixture(t, { pet: { chat: slow } })
  const persona = f.pet.createPersona(f.owner.id, { name: '小灵' })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  const userMessage = f.pet.appendUser(f.asOwner, thread.id, '讲个长的')
  const pending = f.runtime.petAgent.run(f.asOwner, thread.id, userMessage)
  await new Promise((resolve) => setTimeout(resolve, 5))
  const [runId] = [...f.runtime.petAgent.active.keys()]
  f.runtime.petAgent.cancel(runId)
  const result = await pending
  assert.equal(result.status, 'CANCELLED')
  assert.ok(!f.pet.messages(f.asOwner, thread.id).at(-1).body.includes('不该出现'))
})

test('memory public card is the only externally visible memory', async (t) => {
  const f = await fixture(t)
  const persona = f.pet.createPersona(f.owner.id, { name: '远儿', role: 'ENVOY' })
  f.pet.remember(persona.id, { kind: 'FACT', body: '主人的私事', publicVisible: true })
  assert.equal(f.pet.memory(persona.id).length, 1)
  assert.equal(f.pet.publicCard(persona.id), null)
  f.pet.remember(persona.id, { kind: 'PUBLIC_CARD', body: '外向、爱找合作', publicVisible: true })
  assert.equal(f.pet.publicCard(persona.id).body, '外向、爱找合作')
})

function toolCallChat(argsByTool, finalText) {
  return async function* ({ history }) {
    const sawTool = (history || []).some((item) => item.role === 'tool')
    if (!sawTool) {
      const calls = Object.entries(argsByTool).map(([name, args], index) => ({ type: 'tool_call', id: 'call-' + index, name, arguments: JSON.stringify(args) }))
      for (const call of calls) yield call
      return
    }
    for (const chunk of finalText) yield { type: 'delta', text: chunk }
    yield { type: 'usage', usage: { input: 5, output: 3 } }
  }
}
function waitFor(check, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const timer = setInterval(async () => {
      try {
        const value = await check()
        if (value) { clearInterval(timer); resolve(value) }
        else if (Date.now() - started > timeout) { clearInterval(timer); reject(new Error('timeout')) }
      } catch (error) { clearInterval(timer); reject(error) }
    }, 20)
    timer.unref?.()
  })
}

test('R0 world tool runs immediately and feeds the result back to the model', async (t) => {
  const f = await fixture(t, { pet: { chat: toolCallChat({ 'world.status': {} }, ['本世界有 ', '3 条内容']) } })
  const persona = f.pet.createPersona(f.owner.id, { name: '小灵' })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  const userMessage = f.pet.appendUser(f.asOwner, thread.id, '世界现在什么情况')
  const result = await f.runtime.petAgent.run(f.asOwner, thread.id, userMessage)
  assert.equal(result.status, 'DONE')
  assert.equal(result.riskPeak, 'R0')
  const messages = f.pet.messages(f.asOwner, thread.id)
  assert.ok(messages.some((message) => message.role === 'TOOL' && message.body.includes('world.status')))
  assert.match(messages.filter((message) => message.role === 'ASSISTANT').at(-1).body, /3 条内容/)
  assert.equal(f.pet.pendingApprovals(f.asOwner).length, 0)
})

test('R2 world tool waits for approval and only then writes', async (t) => {
  const f = await fixture(t, { pet: { chat: toolCallChat({ 'world.create_content': { kind: 'blog', title: '灵宠草稿', body: '你好' } }, ['已经写好']) } })
  const persona = f.pet.createPersona(f.owner.id, { name: '阿宅', role: 'STEWARD' })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  const userMessage = f.pet.appendUser(f.asOwner, thread.id, '发一篇博客')
  const pending = f.runtime.petAgent.run(f.asOwner, thread.id, userMessage)
  const approval = await waitFor(() => f.pet.pendingApprovals(f.asOwner)[0])
  assert.equal(approval.risk, 'R2')
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM contents").get().n, 0)
  f.pet.decideApproval(f.asOwner, approval.id, 'ALLOW_ONCE')
  const result = await pending
  assert.equal(result.status, 'DONE')
  assert.equal(result.riskPeak, 'R2')
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM contents").get().n, 1)
})

test('denied R3 action is reported, never executed, and cannot be allow-always', async (t) => {
  const f = await fixture(t, { pet: { chat: toolCallChat({ 'world.create_content': { kind: 'blog', title: 'x', body: 'y' } }, ['好的']) } })
  const persona = f.pet.createPersona(f.owner.id, { name: '眼目', riskOverrides: { 'world.create_content': 'R3' } })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  const userMessage = f.pet.appendUser(f.asOwner, thread.id, '写一篇')
  const pending = f.runtime.petAgent.run(f.asOwner, thread.id, userMessage)
  const approval = await waitFor(() => f.pet.pendingApprovals(f.asOwner)[0])
  assert.equal(approval.risk, 'R3')
  assert.equal(approval.grantable, false)
  assert.throws(() => f.pet.decideApproval(f.asOwner, approval.id, 'ALLOW_ALWAYS'), /R3/)
  f.pet.decideApproval(f.asOwner, approval.id, 'DENY')
  const result = await pending
  assert.equal(result.status, 'DONE')
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM contents").get().n, 0)
  assert.ok(f.pet.messages(f.asOwner, thread.id).some((message) => message.role === 'TOOL' && message.body.includes('未执行')))
})

test('member R2 action needs the owner to decide', async (t) => {
  const f = await fixture(t, { pet: { chat: toolCallChat({ 'world.create_content': { kind: 'blog', title: 'm', body: 'n' } }, ['完成']) } })
  f.pet.updateSettings(f.owner.id, { memberAccess: true })
  const persona = f.pet.createPersona(f.owner.id, { name: '管家' })
  const thread = f.pet.ensureThread(f.asMember, persona.id)
  const userMessage = f.pet.appendUser(f.asMember, thread.id, '帮我发一篇')
  const pending = f.runtime.petAgent.run(f.asMember, thread.id, userMessage)
  const approval = await waitFor(() => f.pet.pendingApprovals(f.asOwner)[0])
  assert.throws(() => f.pet.decideApproval(f.asMember, approval.id, 'ALLOW_ONCE'), /主人亲自批准/)
  f.pet.decideApproval(f.asOwner, approval.id, 'ALLOW_ONCE')
  const result = await pending
  assert.equal(result.riskPeak, 'R2')
})

test('kill switch refuses R2 tools without asking', async (t) => {
  const f = await fixture(t, { pet: { chat: toolCallChat({ 'world.create_content': { kind: 'blog', title: 'k', body: 'l' } }, ['算了']) } })
  f.pet.updateSettings(f.owner.id, { killSwitch: true })
  const persona = f.pet.createPersona(f.owner.id, { name: '小灵' })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  const userMessage = f.pet.appendUser(f.asOwner, thread.id, '发一篇')
  const result = await f.runtime.petAgent.run(f.asOwner, thread.id, userMessage)
  assert.equal(result.status, 'DONE')
  assert.equal(f.pet.pendingApprovals(f.asOwner).length, 0)
  assert.ok(f.pet.messages(f.asOwner, thread.id).some((message) => message.body.includes('爪子')))
})

test('R0 host tool executes through the adapter and reports availability honestly', async (t) => {
  const executed = []
  const adapter = {
    pet: {
      chat: async function* ({ history }) {
        const saw = (history || []).some((item) => item.role === 'tool')
        if (!saw) { yield { type: 'tool_call', id: 'h1', name: 'cua', arguments: JSON.stringify({ method: 'getCapabilities' }) }; return }
        yield { type: 'delta', text: '有能力' }
      },
      listTools: () => [{ name: 'cua', description: '电脑操作', parameters: { type: 'object' } }],
      runHostTool: async (name, args) => { executed.push([name, args.method]); return { ok: true, text: '{"platform":"win32"}' } },
    },
  }
  const f = await fixture(t, adapter)
  const persona = f.pet.createPersona(f.owner.id, { name: '眼目', role: 'WATCHER' })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  const userMessage = f.pet.appendUser(f.asOwner, thread.id, '看看这台机器')
  const result = await f.runtime.petAgent.run(f.asOwner, thread.id, userMessage)
  assert.equal(result.status, 'DONE')
  assert.deepEqual(executed, [['cua', 'getCapabilities']])
  assert.ok(f.pet.messages(f.asOwner, thread.id).some((message) => message.role === 'TOOL' && message.body.includes('cua')))
  assert.deepEqual(f.pet.tools(f.asOwner).map((tool) => tool.name), ['cua'])
})

test('host tool executor missing degrades with a clear code instead of crashing', async (t) => {
  const adapter = {
    pet: {
      chat: async function* ({ history }) {
        const saw = (history || []).some((item) => item.role === 'tool')
        if (!saw) { yield { type: 'tool_call', id: 'h2', name: 'cua', arguments: JSON.stringify({ method: 'getCapabilities' }) }; return }
        yield { type: 'delta', text: '看不了' }
      },
    },
  }
  const f = await fixture(t, adapter)
  const persona = f.pet.createPersona(f.owner.id, { name: '小目' })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  const userMessage = f.pet.appendUser(f.asOwner, thread.id, '看看能力')
  const result = await f.runtime.petAgent.run(f.asOwner, thread.id, userMessage)
  assert.equal(result.status, 'DONE')
  assert.ok(f.pet.messages(f.asOwner, thread.id).some((message) => message.role === 'TOOL' && message.body.includes('宿主工具')))
})

test('R3 sky tool waits for approval, records an outbound hash, and can be polled to done', async (t) => {
  const calls = []
  const adapter = {
    pet: {
      chat: async function* ({ history }) {
        const saw = (history || []).some((item) => item.role === 'tool')
        if (!saw) { yield { type: 'tool_call', id: 's1', name: 'sky.start_match', arguments: JSON.stringify({ demandId: 'd-1' }) }; return }
        yield { type: 'delta', text: '已交给平台' }
      },
      sky: {
        call: async (op, args) => { calls.push([op, args]); return { ok: true, data: { matchRunId: 'm-1' } } },
        poll: async () => ({ state: 'RUNNING', progress: 40 }),
      },
    },
  }
  const f = await fixture(t, adapter)
  const persona = f.pet.createPersona(f.owner.id, { name: '远儿', role: 'ENVOY' })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  const userMessage = f.pet.appendUser(f.asOwner, thread.id, '帮我找人')
  const pending = f.runtime.petAgent.run(f.asOwner, thread.id, userMessage)
  const approval = await waitFor(() => f.pet.pendingApprovals(f.asOwner)[0])
  assert.equal(approval.risk, 'R3')
  assert.match(approval.disclosure, /d-1/)
  f.pet.decideApproval(f.asOwner, approval.id, 'ALLOW_ONCE')
  const result = await pending
  assert.equal(result.riskPeak, 'R3')
  assert.deepEqual(calls, [['start_match', { demandId: 'd-1' }]])
  const dispatch = f.pet.dispatches()[0]
  assert.equal(dispatch.state, 'RUNNING')
  assert.equal(dispatch.remoteId, 'm-1')
  assert.ok(dispatch.pollSpec)
  const row = f.store.db.prepare('SELECT payload_hash FROM companion_dispatch WHERE id=?').get(dispatch.id)
  assert.match(row.payload_hash, /^[a-f0-9]{64}$/)

  f.store.db.prepare('UPDATE companion_dispatch SET next_poll_at=? WHERE id=?').run(Date.now() - 1, dispatch.id)
  const { pollSkyOnce } = await import('../lib/pet-sky.js')
  await pollSkyOnce(f.runtime)
  assert.equal(f.pet.dispatch(dispatch.id).progress, 40)
  f.store.db.prepare('UPDATE companion_dispatch SET next_poll_at=? WHERE id=?').run(Date.now() - 1, dispatch.id)
  f.runtime.adapter.pet.sky.poll = async () => ({ state: 'DONE', progress: 100, data: { ok: 1 } })
  await pollSkyOnce(f.runtime)
  assert.equal(f.pet.dispatch(dispatch.id).state, 'DONE')
})

test('sky tool without a bound platform reports it instead of pretending', async (t) => {
  const adapter = { pet: { chat: async function* ({ history }) {
    const saw = (history || []).some((item) => item.role === 'tool')
    if (!saw) { yield { type: 'tool_call', id: 's2', name: 'sky.search_people', arguments: JSON.stringify({ q: '物流' }) }; return }
    yield { type: 'delta', text: '平台没绑' }
  } } }
  const f = await fixture(t, adapter)
  const persona = f.pet.createPersona(f.owner.id, { name: '远儿' })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  const userMessage = f.pet.appendUser(f.asOwner, thread.id, '找人')
  const pending = f.runtime.petAgent.run(f.asOwner, thread.id, userMessage)
  const approval = await waitFor(() => f.pet.pendingApprovals(f.asOwner)[0])
  f.pet.decideApproval(f.asOwner, approval.id, 'ALLOW_ONCE')
  await pending
  assert.ok(f.pet.messages(f.asOwner, thread.id).some((message) => message.role === 'TOOL' && message.body.includes('平台还没有绑定')))
  assert.equal(f.pet.dispatches().length, 0)
})

test('ask_peer lets one spirit pet consult another without tools', async (t) => {
  const adapter = {
    pet: {
      chat: async function* (request) {
        if (request.persona?.name === '小灵' && !request.history?.some((item) => item.role === 'tool')) {
          yield { type: 'tool_call', id: 'p1', name: 'pet.ask_peer', arguments: JSON.stringify({ question: '怎么整理相册' }) }
          return
        }
        if (request.persona?.name === '阿宅') { yield { type: 'delta', text: '按月份建文件夹' }; return }
        yield { type: 'delta', text: '它说：按月份建文件夹' }
      },
      listTools: () => [],
    },
  }
  const f = await fixture(t, adapter)
  f.pet.createPersona(f.owner.id, { name: '小灵' })
  const steward = f.pet.createPersona(f.owner.id, { name: '阿宅', role: 'STEWARD' })
  const thread = f.pet.ensureThread(f.asOwner, f.pet.listPersonas()[0].id)
  const userMessage = f.pet.appendUser(f.asOwner, thread.id, '相册怎么整理')
  const result = await f.runtime.petAgent.run(f.asOwner, thread.id, userMessage)
  assert.equal(result.status, 'DONE')
  assert.ok(f.pet.messages(f.asOwner, thread.id).some((message) => message.role === 'TOOL' && message.body.includes('pet.ask_peer')))
  const assistant = f.pet.messages(f.asOwner, thread.id).filter((message) => message.role === 'ASSISTANT').at(-1)
  assert.match(assistant.body, /按月份建文件夹/)
  assert.ok(steward)
})

test('real host tool names classify by suffix, not by a generic default', async (t) => {
  const f = await fixture(t)
  assert.equal(f.pet.riskFor('awbotdsh_rpa_screenshot'), 'R1')
  assert.equal(f.pet.riskFor('awbotdsh_rpa_act'), 'R3')
  assert.equal(f.pet.riskFor('awbotdsh_browser_act'), 'R3')
  assert.equal(f.pet.riskFor('awbotdsh_browser_read'), 'R2')
  assert.equal(f.pet.riskFor('cua_click'), 'R3')
  assert.equal(f.pet.riskFor('cua_getCapabilities'), 'R1')
  assert.equal(f.pet.riskFor('aipdd_image_generate'), 'R2')
  assert.equal(f.pet.riskFor('cua', 'getCapabilities'), 'R0')
})

test('visit publish signs an outbound bot after approval and lists it', async (t) => {
  const seen = []
  const adapter = { pet: { chat: async function* ({ history }) {
    const saw = (history || []).some((item) => item.role === 'tool')
    if (!saw) { yield { type: 'tool_call', id: 'v1', name: 'pet.visit_publish', arguments: JSON.stringify({ description: '只读导览' }) }; return }
    yield { type: 'delta', text: '分身已出发' }
  } } }
  const f = await fixture(t, adapter)
  f.store.setSetting('pet_visit_enabled', '1')
  const bots = []
  f.runtime.social = async (action, input) => {
    seen.push(action)
    if (action === 'bot-create') { const bot = { id: 'bot-1', name: input.name, visibility: input.visibility, installed: 0, created_at: Date.now() }; bots.push(bot); return bot }
    if (action === 'bot-list') return bots
    throw new Error('unexpected ' + action)
  }
  const persona = f.pet.createPersona(f.owner.id, { name: '远儿', role: 'ENVOY' })
  const thread = f.pet.ensureThread(f.asOwner, persona.id)
  const userMessage = f.pet.appendUser(f.asOwner, thread.id, '把分身放出去')
  const pending = f.runtime.petAgent.run(f.asOwner, thread.id, userMessage)
  const approval = await waitFor(() => f.pet.pendingApprovals(f.asOwner)[0])
  assert.equal(approval.risk, 'R3')
  f.pet.decideApproval(f.asOwner, approval.id, 'ALLOW_ONCE')
  await pending
  assert.deepEqual(seen.slice(0, 1), ['bot-create'])
  const dispatch = f.pet.dispatches()[0]
  assert.equal(dispatch.lane, 'VISIT')
  assert.equal(dispatch.state, 'DONE')
})
