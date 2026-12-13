import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { OnlineKb } from '../../src/knowledge/online-kb.ts'

function startServer() {
  const seen: string[] = []
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local')
    seen.push(`${url.pathname} ${req.headers.authorization || ''}`)
    const send = (body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (req.headers.authorization !== 'Bearer user-token') { res.writeHead(401); res.end('{}'); return }
    if (url.pathname === '/api/backend/enterprise/kb/spaces') return send({ code: 0, message: '', data: [{ id: 7, name: '团队空间' }] })
    if (url.pathname === '/api/backend/enterprise/kb/search') return send({ code: 0, message: '', data: { hits: [{ pageId: 1, title: '命中' }], modes: ['keyword'], total: 1 } })
    if (url.pathname === '/api/backend/enterprise/kb/ask') return send({ code: 0, message: '', data: { answer: '答案', citations: [], mode: 'extractive', savedPageId: 0 } })
    if (url.pathname === '/api/backend/enterprise/kb-service/manifest') return send({ code: 0, message: '', data: {
      topics: [{ id: 1, name: '产品知识', systems: [{ id: 2, name: '入门体系', items: [{ id: 3, title: '手册', fileName: 'guide.txt' }] }] }],
    } })
    if (url.pathname === '/api/backend/enterprise/kb-service/items/3/file') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('platform knowledge')
      return
    }
    res.writeHead(404); res.end('{}')
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}`, seen })))
}

async function bind(base: string, userToken = 'user-token') {
  const home = process.env.DSH_HOME
  await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
  await writeFile(join(home, 'awbotdsh-link', 'link.json'), JSON.stringify({ baseUrl: base, username: 'u1', userToken, token: 'bot-token' }), 'utf8')
}

test('线上知识库：设备绑定、开关、空间与检索问答', async () => {
  const home = await mkdtemp(join(tmpdir(), 'awbotdsh-kb-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const { server, base, seen } = await startServer()
  try {
    const kb = new OnlineKb(home)
    await kb.init()

    const unbound = await kb.status()
    assert.equal(unbound.connected, false)
    await assert.rejects(() => kb.listSpaces(), /设备尚未绑定/)

    await bind(base)
    const status = await kb.status()
    assert.equal(status.connected, true)
    assert.equal(status.username, 'u1')
    assert.equal(status.bound, true)

    await assert.rejects(() => kb.search('发票'), /未开启/)
    await kb.save({ enabled: true })
    const searched = await kb.search('发票', 5)
    assert.equal(searched.spaceId, 7)
    assert.equal(searched.result.total, 1)
    const asked = await kb.ask('怎么报销？')
    assert.equal(asked.result.answer, '答案')
    assert.ok(seen.every((line) => line.includes('Bearer user-token')), '所有平台请求都使用设备绑定令牌')

    const persisted = await readFile(join(home, 'awbotdsh-kb', 'online.json'), 'utf8')
    assert.equal(persisted.includes('user-token'), false, '令牌不应写入 online.json')

    const downloaded = await kb.downloadServices()
    assert.equal(downloaded.serviceStats.topics, 1)
    assert.equal(downloaded.serviceStats.systems, 1)
    assert.equal(downloaded.serviceStats.items, 1)
    const file = await readFile(join(home, 'awbotdsh-kb', 'services', '产品知识', '入门体系', 'guide.txt'), 'utf8')
    assert.equal(file, 'platform knowledge')

    await bind(base, 'expired-token')
    await assert.rejects(() => kb.listSpaces(), /设备绑定已失效/)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    server.close()
    await rm(home, { recursive: true, force: true })
  }
})

test('同步知识库：平台提炼失败时指明是平台 AI 模型问题', async () => {
  const home = await mkdtemp(join(tmpdir(), 'awbotdsh-kb-sync-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://local')
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (req.headers.authorization !== 'Bearer user-token') return send(401, {})
    if (url.pathname === '/api/backend/enterprise/kb/spaces') return send(200, { code: 0, message: '', data: [{ id: 7, name: '空间' }] })
    if (url.pathname === '/api/backend/enterprise/kb/consolidate') return send(500, { code: 50001, message: '模型未正常完成：error' })
    send(404, {})
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await bind(base)
    const kb = new OnlineKb(home)
    await kb.init()
    await assert.rejects(
      () => kb.sync(),
      (error: Error) => /平台记忆提炼失败/.test(error.message)
        && /AI 模型配置/.test(error.message)
        && /模型未正常完成：error/.test(error.message),
    )
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    server.close()
    await rm(home, { recursive: true, force: true })
  }
})
