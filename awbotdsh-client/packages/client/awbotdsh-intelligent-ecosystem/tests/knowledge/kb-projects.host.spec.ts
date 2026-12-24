import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
  const service = await new KnowledgeService(home, fakeHost, root).init()
  return service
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

describe('知识库项目注册表', () => {
  it('初始没有任何项目，新建后列出，重复创建不重复', async () => {
    const service = await createService()
    try {
      expect(await service.listProjects()).toEqual([])
      expect(await service.createProject('项目A')).toEqual({ name: '项目A', created: true })
      expect(await service.listProjects()).toEqual(['项目A'])
      // 大小写不同也视为已存在，返回原名称且不重复写入。
      expect(await service.createProject('项目a')).toEqual({ name: '项目A', created: false })
      expect(await service.createProject('项目A')).toEqual({ name: '项目A', created: false })
      expect(await service.listProjects()).toEqual(['项目A'])
      // 空名称、超长与控制字符被拒绝。
      await expect(service.createProject('   ')).rejects.toThrow('项目名称')
      await expect(service.createProject('a'.repeat(201))).rejects.toThrow('200')
      await expect(service.createProject('项目\nA')).rejects.toThrow('控制字符')
    } finally {
      await service.dispose()
    }
  })

  it('条目使用项目后不产生重复项目；有条目时禁止删除，删除条目后可删', async () => {
    const service = await createService()
    try {
      await service.createProject('项目A')
      const entry = await service.createEntry({ title: 't', body: 'b', project: '项目A' })
      expect(await service.listProjects()).toEqual(['项目A'])
      // 未注册但出现在条目里的项目也会列出。
      await service.createEntry({ title: 't2', body: 'b2', project: '项目B' })
      expect(await service.listProjects()).toEqual(['项目A', '项目B'])
      await expect(service.deleteProject('项目A')).rejects.toThrow('项目「项目A」下还有 1 条知识：请先移动或删除这些知识再删除项目')
      await service.deleteEntry(entry.id)
      expect(await service.deleteProject('项目A')).toEqual({ name: '项目A', deleted: true })
      expect(await service.listProjects()).toEqual(['项目B'])
      // 归档条目同样计入占用。
      const archived = await service.createEntry({ title: 't3', body: 'b3', project: '归档项目' })
      await service.mutations.run(async () => {
        const next = await service.store.edit(archived.id, archived.body, archived.title, archived.updatedAt, true)
        await service.store.flush()
        return next
      })
      await expect(service.deleteProject('归档项目')).rejects.toThrow('还有 1 条知识')
    } finally {
      await service.dispose()
    }
  })

  it('state().projects 合并注册表项目，未在注册表的项目删除返回 deleted:false', async () => {
    const service = await createService()
    try {
      await service.createProject('项目A')
      const entry = await service.createEntry({ title: 't', body: 'b', project: '项目B' })
      const state = await service.state()
      expect(state.projects).toEqual(['项目A', '项目B'])
      await service.deleteEntry(entry.id)
      expect(await service.deleteProject('项目B')).toEqual({ name: '项目B', deleted: false })
      expect(await service.listProjects()).toEqual(['项目A'])
    } finally {
      await service.dispose()
    }
  })

  it('注册表写在知识目录 .awbotdsh-kb/projects.json 并跨实例持久化', async () => {
    const home = await makeDir('kb-home-')
    const root = await makeDir('kb-root-')
    const first = await new KnowledgeService(home, fakeHost, root).init()
    try {
      await first.createProject('项目A')
      await first.createProject('项目B')
      expect(first.projectsFile).toBe(path.join(root, '.awbotdsh-kb', 'projects.json'))
      expect(JSON.parse(await readFile(first.projectsFile, 'utf8'))).toEqual(['项目A', '项目B'])
    } finally {
      await first.dispose()
    }
    const second = await new KnowledgeService(home, fakeHost, root).init()
    try {
      expect(await second.listProjects()).toEqual(['项目A', '项目B'])
      expect(second.projectNames()).toEqual(['项目A', '项目B'])
    } finally {
      await second.dispose()
    }
  })

  it('损坏的注册表按空列表处理，不阻断初始化', async () => {
    const home = await makeDir('kb-home-')
    const root = await makeDir('kb-root-')
    const seed = await new KnowledgeService(home, fakeHost, root).init()
    try {
      await seed.createProject('项目A')
      await writeFile(seed.projectsFile, '{"not":"array"}', 'utf8')
    } finally {
      await seed.dispose()
    }
    const service = await new KnowledgeService(home, fakeHost, root).init()
    try {
      expect(await service.listProjects()).toEqual([])
    } finally {
      await service.dispose()
    }
  })

  it('POST project/create 与 project/delete 通过 /api/kb 路由生效', async () => {
    const service = await createService()
    try {
      const routes = setupRoutes(service)
      const token = await issueToken(routes)
      const api = routes.find(item => item.path === '/api/kb')
      if (!api) throw new Error('missing /api/kb route')
      const call = async (url: string, body: unknown) => {
        const out = reply()
        await api.handler(request('POST', url, token, body), out.res, { principal: { kind: 'owner' } } as Peer)
        return out
      }
      const created = await call('/api/kb/project/create', { name: '项目A' })
      expect(created.status()).toBe(200)
      expect(created.json()).toEqual({ name: '项目A', created: true })
      const duplicate = await call('/api/kb/project/create', { name: '项目A' })
      expect(duplicate.json()).toEqual({ name: '项目A', created: false })
      const state = reply()
      await api.handler(request('GET', '/api/kb/state', token), state.res, { principal: { kind: 'owner' } } as Peer)
      expect(state.json().projects).toEqual(['项目A'])
      const entry = await call('/api/kb/entry/create', { title: 't', body: 'b', project: '项目A' })
      expect(entry.status()).toBe(200)
      const blocked = await call('/api/kb/project/delete', { name: '项目A' })
      expect(blocked.status()).toBe(400)
      expect(String(blocked.json().error)).toContain('还有 1 条知识')
      const deletedEntry = await call('/api/kb/entry/delete', { id: (entry.json() as { id: string }).id })
      expect(deletedEntry.status()).toBe(200)
      const deleted = await call('/api/kb/project/delete', { name: '项目A' })
      expect(deleted.status()).toBe(200)
      expect(deleted.json()).toEqual({ name: '项目A', deleted: true })
    } finally {
      await service.dispose()
    }
  })

  it('修改知识所在项目：/api/kb/edit 可以移动条目到已有或新建项目', async () => {
    const service = await createService()
    try {
      const routes = setupRoutes(service)
      const token = await issueToken(routes)
      const api = routes.find(item => item.path === '/api/kb')
      if (!api) throw new Error('missing /api/kb route')
      const callPost = async (url: string, body: unknown) => {
        const out = reply()
        await api.handler(request('POST', url, token, body), out.res, { principal: { kind: 'owner' } } as Peer)
        return out
      }
      const entry = (await callPost('/api/kb/entry/create', { title: '报价口径', body: '标准版 12 万', project: '项目A' })).json() as { id: string; updatedAt: string }
      await callPost('/api/kb/project/create', { name: '项目B' })
      // 移动到已有项目 B。
      const moved = await callPost('/api/kb/edit', { id: entry.id, title: '报价口径', body: '标准版 12 万', expected: entry.updatedAt, project: '项目B' })
      expect(moved.status()).toBe(200)
      expect((moved.json() as { project: string }).project).toBe('项目B')
      // 项目A 只是条目上的项目、未登记注册表：条目移走后不再出现；项目B 已在注册表。
      expect(await service.listProjects()).toEqual(['项目B'])
      expect([...service.store.entries.values()].find(item => item.id === entry.id)?.project).toBe('项目B')
      // 新建项目 C 后再移动过去。
      await callPost('/api/kb/project/create', { name: '项目C' })
      const movedAgain = await callPost('/api/kb/edit', { id: entry.id, title: '报价口径', body: '标准版 12 万', expected: (moved.json() as { updatedAt: string }).updatedAt, project: '项目C' })
      expect(movedAgain.status()).toBe(200)
      expect((movedAgain.json() as { project: string }).project).toBe('项目C')
      expect([...service.store.entries.values()].find(item => item.id === entry.id)?.project).toBe('项目C')
    } finally {
      await service.dispose()
    }
  })
})
