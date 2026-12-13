import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

test('MCP exposes callable visibility and host media tools', async (t) => {
  const calls = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    calls.push({
      path: req.url,
      method: req.method,
      token: req.headers['x-awbot-session-token'],
      body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null,
    })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const dir = await mkdtemp(path.join(tmpdir(), 'small-mcp-'))
  await mkdir(path.join(dir, 'keys'))
  await writeFile(path.join(dir, 'keys', 'control-session'), 'control-token')
  // MCP 入口是 TS 源码：子进程用 tsx 的 ESM 钩子启动。
  const child = spawn(process.execPath, ['--import', 'tsx/esm', fileURLToPath(new URL('../mcp/index.ts', import.meta.url))], {
    env: {
      ...process.env,
      AWBOT_SMALL_WORLD_DATA_DIR: dir,
      AWBOT_SMALL_WORLD_CONTROL_URL: `http://127.0.0.1:${server.address().port}`,
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const reader = createInterface({ input: child.stdout })
  const pending = new Map()
  reader.on('line', (line) => {
    const message = JSON.parse(line)
    pending.get(message.id)?.(message)
    pending.delete(message.id)
  })
  const call = (id, method, params = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`MCP timeout: ${method}`)), 5000)
    pending.set(id, (message) => {
      clearTimeout(timer)
      if (message.error) reject(new Error(message.error.message))
      else resolve(message.result)
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  t.after(async () => {
    child.stdin.end()
    child.kill()
    reader.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  const listed = JSON.parse((await call(1, 'tools/list')).content[0].text)
  const requiredTools = [
    'small_world.status', 'small_world.open', 'small_world.close', 'small_world.visibility.set',
    'small_world.content.create', 'small_world.content.update', 'small_world.asset.import',
    'small_world.channel.manage', 'small_world.chat.list', 'small_world.live.start', 'small_world.live.stop',
    'small_world.call.start', 'small_world.meeting.start', 'small_world.network.diagnose',
    'small_world.network.plan_fix', 'small_world.network.apply_fix', 'small_world.backup.create',
    'small_world.backup.restore', 'small_world.source.export', 'small_world.media.start',
    'small_world.media.join', 'small_world.media.stop',
  ]
  for (const name of requiredTools) assert.ok(listed.tools.some((tool) => tool.name === name), name)
  const invocations = [
    ['small_world.visibility.set', { visibility: 'FOLLOWERS' }],
    ['small_world.content.create', { kind: 'blog', title: 'Local' }],
    ['small_world.content.update', { id: 'content', body: 'Updated' }],
    ['small_world.asset.import', { sourcePath: 'C:\\local\\asset.txt' }],
    ['small_world.channel.manage', { action: 'create', name: 'Channel' }],
    ['small_world.chat.list', { threadId: 'thread' }],
    ['small_world.live.start', { title: 'Live', bitrateKbps: 4000 }],
    ['small_world.live.stop', {}],
    ['small_world.call.start', { participantUserId: 'peer' }],
    ['small_world.meeting.start', { participantUserIds: ['peer'] }],
    ['small_world.source.export', { destination: 'C:\\export' }],
    ['small_world.network.diagnose', {}],
    ['small_world.network.plan_fix', { action: 'enable_ipv6' }],
    ['small_world.network.apply_fix', { previewId: 'preview', confirmation: 'APPLY:preview' }],
    ['small_world.media.start', { mode: 'MEETING', options: { title: 'Meeting' } }],
    ['small_world.media.join', { meetingId: 'meeting', options: {} }],
    ['small_world.media.stop', {}],
  ]
  for (const [index, [name, args]] of invocations.entries()) await call(index + 2, 'tools/call', { name, arguments: args })
  assert.deepEqual(calls.map(({ path, method, body }) => ({ path, method, body })), [
    { path: '/api/control/visibility', method: 'POST', body: { visibility: 'FOLLOWERS' } },
    { path: '/api/control/contents', method: 'POST', body: { kind: 'blog', title: 'Local' } },
    { path: '/api/control/contents/update', method: 'POST', body: { id: 'content', body: 'Updated' } },
    { path: '/api/control/assets/import', method: 'POST', body: { sourcePath: 'C:\\local\\asset.txt' } },
    { path: '/api/control/channels/manage', method: 'POST', body: { action: 'create', name: 'Channel' } },
    { path: '/api/control/chats?threadId=thread', method: 'GET', body: null },
    { path: '/api/control/media/start', method: 'POST', body: { mode: 'LIVE', options: { title: 'Live', bitrateKbps: 4000 } } },
    { path: '/api/control/media/stop', method: 'POST', body: { mode: 'LIVE' } },
    { path: '/api/control/media/start', method: 'POST', body: { mode: 'CALL', options: { participants: ['peer'] } } },
    { path: '/api/control/media/start', method: 'POST', body: { mode: 'MEETING', options: { participants: ['peer'] } } },
    { path: '/api/control/source/export', method: 'POST', body: { destination: 'C:\\export' } },
    { path: '/api/control/network', method: 'GET', body: null },
    { path: '/api/control/network/preview', method: 'POST', body: { action: 'enable_ipv6' } },
    { path: '/api/control/network/apply', method: 'POST', body: { previewId: 'preview', confirmation: 'APPLY:preview' } },
    { path: '/api/control/media/start', method: 'POST', body: { mode: 'MEETING', options: { title: 'Meeting' } } },
    { path: '/api/control/media/join', method: 'POST', body: { meetingId: 'meeting', options: {} } },
    { path: '/api/control/media/stop', method: 'POST', body: {} },
  ])
  assert.ok(calls.every((entry) => entry.token === 'control-token'))
})
