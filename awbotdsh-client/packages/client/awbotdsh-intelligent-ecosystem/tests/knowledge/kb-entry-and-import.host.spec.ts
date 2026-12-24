import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { registerRoutes } from '../../src/knowledge/index.ts'
import { KnowledgeCenter } from '../../src/knowledge/center.ts'
import type { OnlineKb } from '../../src/knowledge/online-kb.ts'
import { KnowledgeService } from '../../src/knowledge/service.ts'
import type { Host } from '../../src/knowledge/types.ts'

const fakeHost: Host = {
  listSessions: async () => [],
  snapshot: async () => { throw new Error('测试不读取会话') },
}

const tempDirs: string[] = []

async function makeDir (prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function createService (): Promise<KnowledgeService> {
  const home = await makeDir('kb-home-')
  const root = await makeDir('kb-root-')
  return new KnowledgeService(home, fakeHost, root).init()
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

function request (method: string, url: string, token: string, body: unknown = {}): IncomingMessage {
  const source = method === 'POST' ? Readable.from([JSON.stringify(body)]) : Readable.from([])
  return Object.assign(source, { method, url, headers: { 'x-kb-token': token, 'content-type': 'application/json' } }) as unknown as IncomingMessage
}

function reply (): { res: ServerResponse; status: () => number; json: () => Record<string, unknown> } {
  let status = 0
  let body = ''
  const res = {
    headersSent: false,
    writeHead (code: number) { status = code; return this },
    end (chunk?: string) { body += chunk ?? ''; return this },
  } as ServerResponse
  return { res, status: () => status, json: () => JSON.parse(body) as Record<string, unknown> }
}

function setupRoutes (service: KnowledgeService): WebRoute[] {
  const ctx = new Context()
  const captured: WebRoute[] = []
  Object.defineProperty(ctx, 'effect', { value: (fn: () => unknown) => { fn() } })
  ctx.provide('webServer', {
    register (route: WebRoute) { captured.push(route); return () => {} },
  } as never)
  const online = {
    status: async () => ({ connected: false, enabled: false }),
    listSpaces: async () => [],
  } as unknown as OnlineKb
  const center = Object.create(KnowledgeCenter.prototype) as KnowledgeCenter
  registerRoutes(ctx, service, online, center)
  return captured
}

async function issueToken (routes: WebRoute[]): Promise<string> {
  const tokenRoute = routes.find(item => item.path === '/api/kb/token')
  if (!tokenRoute) throw new Error('missing token route')
  const out = reply()
  await tokenRoute.handler(request('GET', '/api/kb/token', ''), out.res, { principal: { kind: 'owner' } } as Peer)
  const token = out.json().token
  if (typeof token !== 'string' || !token) throw new Error('token route did not return a token')
  return token
}

const owner = { principal: { kind: 'owner' } } as Peer
const base64 = (value: string) => Buffer.from(value, 'utf8').toString('base64')

describe('知识内容详情与新建知识的项目校验', () => {
  it('GET entry 返回正文，未知 ID 返回 400 与明确错误', async () => {
    const service = await createService()
    try {
      const routes = setupRoutes(service)
      const token = await issueToken(routes)
      const api = routes.find(item => item.path === '/api/kb')
      if (!api) throw new Error('missing /api/kb route')
      const created = reply()
      await api.handler(request('POST', '/api/kb/entry/create', token, { title: '报价口径', body: '标准版 12 万', project: '项目A' }), created.res, owner)
      expect(created.status()).toBe(200)
      const id = String(created.json().id)
      const detail = reply()
      await api.handler(request('GET', '/api/kb/entry?id=' + encodeURIComponent(id), token), detail.res, owner)
      expect(detail.status()).toBe(200)
      expect(detail.json().title).toBe('报价口径')
      expect(detail.json().body).toBe('标准版 12 万')
      const missing = reply()
      await api.handler(request('GET', '/api/kb/entry?id=does-not-exist', token), missing.res, owner)
      expect(missing.status()).toBe(400)
      expect(String(missing.json().error)).toContain('知识不存在')
    } finally {
      await service.dispose()
    }
  })

  it('类型为「项目」时必须选择具体项目；其它类型可未分组', async () => {
    const service = await createService()
    try {
      const routes = setupRoutes(service)
      const token = await issueToken(routes)
      const api = routes.find(item => item.path === '/api/kb')
      if (!api) throw new Error('missing /api/kb route')
      const call = async (body: unknown) => {
        const out = reply()
        await api.handler(request('POST', '/api/kb/entry/create', token, body), out.res, owner)
        return out
      }
      const rejected = await call({ title: '无项目', body: 'b', type: 'project', project: '' })
      expect(rejected.status()).toBe(400)
      expect(String(rejected.json().error)).toContain('必须选择具体项目')
      const withProject = await call({ title: '有项目', body: 'b', type: 'project', project: '项目A' })
      expect(withProject.status()).toBe(200)
      expect(withProject.json().project).toBe('项目A')
      expect(withProject.json().type).toBe('project')
      const note = await call({ title: '笔记', body: 'b', type: 'note', project: '' })
      expect(note.status()).toBe(200)
      expect(note.json().project).toBe('')
    } finally {
      await service.dispose()
    }
  })
})

describe('导入知识库的类型与项目', () => {
  it('导入类型「项目」必须给出具体项目；统一类型与项目覆盖 frontmatter', async () => {
    const service = await createService()
    try {
      const routes = setupRoutes(service)
      const token = await issueToken(routes)
      const api = routes.find(item => item.path === '/api/kb')
      if (!api) throw new Error('missing /api/kb route')
      const call = async (body: unknown) => {
        const out = reply()
        await api.handler(request('POST', '/api/kb/import/start', token, body), out.res, owner)
        return out
      }
      const files = [{ path: 'note.md', data: base64('---\n{"type":"note","project":"旧项目"}\n---\n正文内容') }]
      const rejected = await call({ files, title: '无项目导入', type: 'project', project: '' })
      expect(rejected.status()).toBe(400)
      expect(String(rejected.json().error)).toContain('必须选择具体项目')

      const accepted = await call({ files, title: '项目导入', type: 'project', project: '项目A' })
      expect(accepted.status()).toBe(200)
      const jobId = String(accepted.json().id)
      expect(accepted.json().importType).toBe('project')
      expect(accepted.json().importProject).toBe('项目A')
      await service.imports.wait()
      const entry = [...service.store.entries.values()].find(item => item.id && item.title.includes('note'))
      expect(entry?.type).toBe('project')
      expect(entry?.project).toBe('项目A')
      const job = service.imports.jobs.find(item => item.id === jobId)
      expect(job?.status).toBe('success')
      expect(job?.entryIds.length).toBe(1)
    } finally {
      await service.dispose()
    }
  })

  it('不传类型时保持 frontmatter 推断', async () => {
    const service = await createService()
    try {
      const files = [{ path: 'method.md', data: base64('---\n{"type":"method","project":"项目B"}\n---\n方法正文') }]
      const job = await service.imports.upload(files, '默认导入')
      await service.imports.wait()
      const entry = [...service.store.entries.values()].find(item => item.project === '项目B')
      expect(entry?.type).toBe('method')
      expect(job.status).toBe('success')
    } finally {
      await service.dispose()
    }
  })
})
