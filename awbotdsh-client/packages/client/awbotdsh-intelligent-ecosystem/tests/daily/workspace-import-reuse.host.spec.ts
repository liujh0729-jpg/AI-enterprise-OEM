/**
 * 工作区文件导入复用：同一个会话工作区文件再次打开时复用已导入的 AI Word / PPT / Excel 文档，
 * 不重复新建；文件内容变化时在原文档上重新导入并保留文档 id；原文档被删除后清掉过期登记并新建。
 * 同时验证来源登记模块的路径规范化、读写与过期清理。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { LlmRunner } from '../../src/llm.ts'
import { DailyService } from '../../src/daily/service.ts'
import { registerRoutes } from '../../src/routes.ts'
import { InsightService } from '../../src/service.ts'
import {
  digestOfBytes, findWorkspaceImport, normalizeSourcePath, recordWorkspaceImport, removeWorkspaceImport,
  workspaceImportsFile,
} from '../../src/daily/workspace-imports.ts'

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

interface CapturedRoute {
  kind: string
  path: string
  auth?: string
  handler: Handler
}

function request (method: string, url: string, body?: unknown): IncomingMessage {
  const source = method === 'POST' ? Readable.from([JSON.stringify(body ?? {})]) : Readable.from([])
  return Object.assign(source, { method, url, headers: {} }) as IncomingMessage
}

function peer (): Peer {
  return { principal: { kind: 'owner' } } as Peer
}

function reply (): {
  res: ServerResponse
  status: () => number
  text: () => string
} {
  let status = 0
  const chunks: Buffer[] = []
  const res = {
    headersSent: false,
    writeHead (code: number) {
      status = code
      return this
    },
    end (chunk?: string | Buffer | Uint8Array) {
      if (chunk !== undefined) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk))
      return this
    },
  } as ServerResponse
  return { res, status: () => status, text: () => Buffer.concat(chunks).toString('utf8') }
}

function stubService (): InsightService {
  return Object.create(InsightService.prototype) as InsightService
}

const fakeLlm: LlmRunner = {
  catalog: async () => ({ providers: [], defaultSelection: null }),
  selection: () => ({ provider: 'p', model: 'm' }),
  complete: async () => '',
  json: async () => ({}),
}

let root = ''
let workspace = ''
let previousHome: string | undefined
let daily: DailyService
let api: CapturedRoute

async function setup (): Promise<void> {
  daily = await DailyService.create({
    llm: fakeLlm,
    web: { search: async () => ({ rows: [], warnings: [] }) } as never,
    knowledge: () => '',
    knowledgeProjects: () => [],
    skills: { list: async () => [], get: async () => undefined },
  })
  const ctx = new Context()
  const captured: CapturedRoute[] = []
  Object.defineProperty(ctx, 'effect', { value: (fn: () => unknown) => { fn() } })
  ctx.provide('workspaceFiles', { scopeOf: async () => ({ workspaceRoot: workspace }) } as never)
  ctx.provide('webServer', {
    register (route: CapturedRoute) {
      captured.push(route)
      return () => {}
    },
  } as never)
  registerRoutes(ctx, stubService(), undefined, undefined, undefined, undefined, daily)
  const found = captured.find(route => route.path === '/api/intelligent-work')
  if (!found) throw new Error('main api route missing')
  api = found
}

async function importFile (relative: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const out = reply()
  await api.handler(request('POST', '/api/intelligent-work/daily/import-workspace', { sessionId: 's1', path: relative }), out.res, peer())
  return { status: out.status(), body: JSON.parse(out.text()) as Record<string, unknown> }
}

beforeEach(async () => {
  previousHome = process.env.DSH_HOME
  root = await mkdtemp(join(tmpdir(), 'awb-workspace-import-'))
  workspace = join(root, 'workspace')
  await mkdir(workspace, { recursive: true })
  process.env.DSH_HOME = join(root, 'home')
  await setup()
})

afterEach(async () => {
  daily.dispose()
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(root, { recursive: true, force: true })
})

describe('workspace import registry', () => {
  it('normalizes source paths and stores one entry per (kind, path)', async () => {
    const file = join(workspace, '稿子.md')
    expect(normalizeSourcePath('')).toBe('')
    expect(normalizeSourcePath('   ')).toBe('')
    // 相对路径不按 process.cwd() 解析成错误的键。
    expect(normalizeSourcePath('ai-docs/report.md')).toBe('')
    expect(normalizeSourcePath('../outside.md')).toBe('')
    expect(normalizeSourcePath(file)).toBe(normalizeSourcePath(file.replace(/\//g, '\\')))
    expect(workspaceImportsFile().endsWith('workspace-imports.json')).toBe(true)

    await recordWorkspaceImport('word', file, 3, 'digest-a')
    await recordWorkspaceImport('word', file, 4, 'digest-b')
    const entry = await findWorkspaceImport('word', file)
    expect(entry).toMatchObject({ kind: 'word', docId: 4, digest: 'digest-b' })
    expect(await findWorkspaceImport('ppt', file)).toBeNull()

    const raw = JSON.parse(await readFile(workspaceImportsFile(), 'utf8')) as { version: number; items: unknown[] }
    expect(raw.version).toBe(1)
    expect(raw.items).toHaveLength(1)

    await removeWorkspaceImport('word', file)
    expect(await findWorkspaceImport('word', file)).toBeNull()
  })

  it('ignores an invalid registry file and validates entry fields', async () => {
    await writeFile(workspaceImportsFile(), '{ not json', 'utf8').catch(async () => {
      await mkdir(join(root, 'home', 'awbotdsh-ecosystem'), { recursive: true })
      await writeFile(workspaceImportsFile(), '{ not json', 'utf8')
    })
    expect(await findWorkspaceImport('word', join(workspace, 'x.md'))).toBeNull()
    await expect(recordWorkspaceImport('word', '', 1, 'd')).rejects.toThrow('来源文件路径不能为空')
    await expect(recordWorkspaceImport('word', join(workspace, 'x.md'), 0, 'd')).rejects.toThrow('AI 文档 id 无效')
  })

  it('computes the sha256 digest of file bytes', () => {
    expect(digestOfBytes(Buffer.from('hello'))).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824')
  })
})

describe('daily/import-workspace reuse', () => {
  it('reuses the same AI Word document for the same unchanged Markdown file', async () => {
    const relative = 'ai-docs/report.md'
    await mkdir(join(workspace, 'ai-docs'), { recursive: true })
    await writeFile(join(workspace, relative), '# 标题\n\n正文内容', 'utf8')

    const first = await importFile(relative)
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ what: 'word', reused: false, updated: false })
    const firstId = (first.body.doc as { id: number }).id
    expect(firstId).toBeGreaterThan(0)

    const second = await importFile(relative)
    expect(second.status).toBe(200)
    expect(second.body).toMatchObject({ what: 'word', reused: true, updated: false })
    expect((second.body.doc as { id: number }).id).toBe(firstId)
    expect(daily.word.list()).toHaveLength(1)
  })

  it('re-imports into the same document when the file content changes', async () => {
    const relative = 'ai-docs/script.md'
    await mkdir(join(workspace, 'ai-docs'), { recursive: true })
    await writeFile(join(workspace, relative), '# 第一版', 'utf8')
    const first = await importFile(relative)
    const firstId = (first.body.doc as { id: number }).id

    await writeFile(join(workspace, relative), '# 第二版\n\n新内容', 'utf8')
    const second = await importFile(relative)
    expect(second.status).toBe(200)
    expect(second.body).toMatchObject({ what: 'word', reused: true, updated: true })
    expect((second.body.doc as { id: number }).id).toBe(firstId)
    expect(daily.word.list()).toHaveLength(1)
    const text = (second.body.doc as { blocks: Array<{ runs?: Array<{ text: string }> }> }).blocks
      .flatMap(block => block.runs ?? []).map(run => run.text).join('\n')
    expect(text).toContain('第二版')
    expect(text).not.toContain('第一版')
  })

  it('reuses the same AI PPT document for a JSON deck file', async () => {
    const relative = 'ai-docs/deck.json'
    await mkdir(join(workspace, 'ai-docs'), { recursive: true })
    const deck = JSON.stringify({
      id: 1, title: '演示', styleId: 'minimal', audience: '', width: 1280, height: 720,
      slides: [{ id: 's1', kind: 'cover', title: '封面', elements: [] }], createdAt: '', updatedAt: '',
    })
    await writeFile(join(workspace, relative), deck, 'utf8')
    const first = await importFile(relative)
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ what: 'ppt', reused: false })
    const firstId = (first.body.doc as { id: number }).id
    expect(firstId).toBeGreaterThan(0)

    const second = await importFile(relative)
    expect(second.body).toMatchObject({ what: 'ppt', reused: true, updated: false })
    expect((second.body.doc as { id: number }).id).toBe(firstId)
    expect(daily.ppt.list()).toHaveLength(1)
  })

  it('reuses the same AI Excel document for a CSV file', async () => {
    const relative = 'data.csv'
    await writeFile(join(workspace, relative), 'name,value\na,1\nb,2', 'utf8')
    const first = await importFile(relative)
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ what: 'excel', reused: false })
    const firstId = (first.body.doc as { id: number }).id
    expect(firstId).toBeGreaterThan(0)

    const second = await importFile(relative)
    expect(second.body).toMatchObject({ what: 'excel', reused: true, updated: false })
    expect((second.body.doc as { id: number }).id).toBe(firstId)
    expect(daily.excel.list()).toHaveLength(1)

    await writeFile(join(workspace, relative), 'name,value\nc,3', 'utf8')
    const third = await importFile(relative)
    expect(third.body).toMatchObject({ what: 'excel', reused: true, updated: true })
    expect((third.body.doc as { id: number }).id).toBe(firstId)
    expect(daily.excel.list()).toHaveLength(1)
  })

  it('creates a new document when the previously imported one was deleted', async () => {
    const relative = 'ai-docs/gone.md'
    await mkdir(join(workspace, 'ai-docs'), { recursive: true })
    await writeFile(join(workspace, relative), '# 临时', 'utf8')
    const first = await importFile(relative)
    const firstId = (first.body.doc as { id: number }).id
    await daily.word.remove(firstId)

    const second = await importFile(relative)
    expect(second.status).toBe(200)
    expect(second.body).toMatchObject({ what: 'word', reused: false })
    expect((second.body.doc as { id: number }).id).not.toBe(firstId)
    expect(daily.word.list()).toHaveLength(1)
  })

  it('accepts an absolute path inside the workspace and reuses the same document', async () => {
    const relative = 'ai-docs/abs.md'
    await mkdir(join(workspace, 'ai-docs'), { recursive: true })
    const absolute = join(workspace, relative)
    await writeFile(absolute, '# 绝对路径\n\n正文', 'utf8')
    const first = await importFile(absolute)
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ what: 'word', reused: false })
    const firstId = (first.body.doc as { id: number }).id
    const second = await importFile(absolute.replace(/\\/g, '/'))
    expect(second.status).toBe(200)
    expect(second.body).toMatchObject({ what: 'word', reused: true, updated: false })
    expect((second.body.doc as { id: number }).id).toBe(firstId)
    expect(daily.word.list()).toHaveLength(1)
  })

  it('rejects an absolute path outside the workspace', async () => {
    const outside = join(root, 'outside.md')
    await writeFile(outside, '# 外部文件', 'utf8')
    const out = await importFile(outside)
    expect(out.status).toBe(400)
    expect(out.body.error).toBe('文件不在会话工作区内')
  })

  it('rejects relative path traversal that escapes the workspace', async () => {
    await writeFile(join(root, 'outside.md'), '# 外部文件', 'utf8')
    const out = await importFile('../outside.md')
    expect(out.status).toBe(400)
    expect(out.body.error).toBe('文件不在会话工作区内')
  })

  it('rejects an unsupported extension with an actionable error', async () => {
    await writeFile(join(workspace, 'a.ppt'), 'legacy', 'utf8')
    const out = await importFile('a.ppt')
    expect(out.status).toBe(400)
    expect(String(out.body.error)).toContain('暂不能在 AI PPT 中打开 .ppt')
  })
})
