/**
 * 产物直连路由：图片下载（/daily/download?what=image）与导出到会话工作区
 * （/daily/export-to-workspace）的 PDF / 图片分支，直接调用路由处理器而不经过 dailyAction。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { imageStore, type ImageRecord } from '../src/daily/artifacts.ts'
import { registerRoutes } from '../src/routes.ts'
import { InsightService } from '../src/service.ts'

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64')

const warnings: string[] = []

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

function peer (kind = 'owner'): Peer {
  return { principal: { kind } } as Peer
}

function reply (): {
  res: ServerResponse
  status: () => number
  headers: () => Record<string, string>
  type: () => string
  text: () => string
  bytes: () => Buffer
} {
  let status = 0
  let headers: Record<string, string> = {}
  const chunks: Buffer[] = []
  const res = {
    headersSent: false,
    writeHead (code: number, values?: Record<string, string>) {
      status = code
      headers = values ?? {}
      return this
    },
    end (chunk?: string | Buffer | Uint8Array) {
      if (chunk !== undefined) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk))
      return this
    },
  } as ServerResponse
  return {
    res,
    status: () => status,
    headers: () => headers,
    type: () => headers['content-type'] ?? '',
    text: () => Buffer.concat(chunks).toString('utf8'),
    bytes: () => Buffer.concat(chunks),
  }
}

function stubService (): InsightService {
  return Object.create(InsightService.prototype) as InsightService
}

function fakeDaily () {
  return {
    pdf: {
      bytes: vi.fn(async (_id: number) => ({ record: { name: '合同.pdf' }, bytes: new Uint8Array([37, 80, 68, 70]) })),
    },
  }
}

function routes (
  service: InsightService,
  extra?: { daily?: unknown; workspaceFiles?: unknown },
): CapturedRoute[] {
  const ctx = new Context()
  const captured: CapturedRoute[] = []
  Object.defineProperty(ctx, 'effect', { value: (fn: () => unknown) => { fn() } })
  ctx.logger.warn = (message: unknown) => { warnings.push(String(message)) }
  if (extra?.workspaceFiles) ctx.provide('workspaceFiles', extra.workspaceFiles as never)
  ctx.provide('webServer', {
    register (route: CapturedRoute) {
      captured.push(route)
      return () => {}
    },
  } as never)
  registerRoutes(
    ctx, service, undefined, undefined, undefined, undefined, extra?.daily as never, undefined, undefined, undefined,
  )
  return captured
}

function routeOf (captured: CapturedRoute[], path: string): CapturedRoute {
  const found = captured.find(route => route.path === path)
  if (!found) throw new Error(`route missing: ${path}`)
  return found
}

let root = ''
let workspace = ''
let previousHome: string | undefined
let image: ImageRecord

beforeAll(async () => {
  previousHome = process.env.DSH_HOME
  root = await mkdtemp(join(tmpdir(), 'awb-routes-'))
  workspace = await mkdtemp(join(root, 'workspace-'))
  process.env.DSH_HOME = root
  // 共享图片库在首次 imageStore() 时才读取 DSH_HOME 并实例化，必须先设好环境变量。
  const store = await imageStore()
  image = await store.save({ name: 'pic.png', base64: PNG_BASE64 })
})

afterAll(async () => {
  try {
    const store = await imageStore()
    for (const item of store.list()) await store.remove(item.id)
  } catch { /* 清理失败不影响测试结论。 */ }
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(root, { recursive: true, force: true })
})

describe('daily artifact direct routes', () => {
  it('downloads a stored image with its MIME type, and rejects unknown ids and guests', async () => {
    const captured = routes(stubService(), { daily: fakeDaily() })
    const download = routeOf(captured, '/api/intelligent-work/daily/download')

    const ok = reply()
    await download.handler(request('GET', `/api/intelligent-work/daily/download?what=image&id=${encodeURIComponent(image.id)}`), ok.res, peer())
    expect(ok.status()).toBe(200)
    expect(ok.type()).toBe('image/png')
    expect(ok.bytes().equals(PNG_BYTES)).toBe(true)
    expect(ok.headers()['content-disposition']).toContain('inline')
    expect(ok.headers()['content-disposition']).toContain('pic.png')

    const missing = reply()
    await download.handler(request('GET', '/api/intelligent-work/daily/download?what=image&id=img-missing'), missing.res, peer())
    expect(missing.status()).toBe(400)
    expect(missing.text()).toContain('图片不存在')

    const denied = reply()
    await download.handler(request('GET', `/api/intelligent-work/daily/download?what=image&id=${encodeURIComponent(image.id)}`), denied.res, peer('guest'))
    expect(denied.status()).toBe(403)
  })

  it('serves a stored PDF inline for preview and as an attachment for download', async () => {
    const captured = routes(stubService(), { daily: fakeDaily() })
    const download = routeOf(captured, '/api/intelligent-work/daily/download')

    const inline = reply()
    await download.handler(request('GET', '/api/intelligent-work/daily/download?what=pdf&id=4&disposition=inline'), inline.res, peer())
    expect(inline.status()).toBe(200)
    expect(inline.type()).toBe('application/pdf')
    expect(inline.headers()['content-disposition']).toContain('inline')
    expect(inline.headers()['x-content-type-options']).toBe('nosniff')

    const attachment = reply()
    await download.handler(request('GET', '/api/intelligent-work/daily/download?what=pdf&id=4'), attachment.res, peer())
    expect(attachment.status()).toBe(200)
    expect(attachment.headers()['content-disposition']).toContain('attachment')
  })

  it('exports a pdf artifact into the session workspace', async () => {
    const daily = fakeDaily()
    const captured = routes(stubService(), {
      daily,
      workspaceFiles: { scopeOf: async () => ({ workspaceRoot: workspace }) },
    })
    const api = routeOf(captured, '/api/intelligent-work')

    const exported = reply()
    await api.handler(request('POST', '/api/intelligent-work/daily/export-to-workspace', { sessionId: 's1', what: 'pdf', id: 4 }), exported.res, peer())
    expect(exported.status()).toBe(200)
    expect(daily.pdf.bytes).toHaveBeenCalledWith(4)
    const body = JSON.parse(exported.text()) as { path: string; name: string; bytes: number }
    expect(body.path.startsWith('ai-docs/pdf-4-')).toBe(true)
    expect(body.name).toBe('pdf-4-合同.pdf')
    expect(body.bytes).toBe(4)
    const written = await readFile(join(workspace, 'ai-docs', body.name))
    expect(Array.from(written)).toEqual([37, 80, 68, 70])
  })

  it('exports an image artifact into the session workspace using its string id', async () => {
    const captured = routes(stubService(), {
      daily: fakeDaily(),
      workspaceFiles: { scopeOf: async () => ({ workspaceRoot: workspace }) },
    })
    const api = routeOf(captured, '/api/intelligent-work')

    const exported = reply()
    await api.handler(request('POST', '/api/intelligent-work/daily/export-to-workspace', { sessionId: 's1', what: 'image', id: image.id }), exported.res, peer())
    expect(exported.status()).toBe(200)
    const body = JSON.parse(exported.text()) as { path: string; name: string; bytes: number }
    expect(body.path.startsWith(`ai-docs/image-${image.id}-`)).toBe(true)
    expect(body.name).toBe(`image-${image.id}-pic.png`)
    expect(body.bytes).toBe(PNG_BYTES.length)
    const written = await readFile(join(workspace, 'ai-docs', body.name))
    expect(written.equals(PNG_BYTES)).toBe(true)
  })

  it('rejects unsupported export types and missing workspaces', async () => {
    const captured = routes(stubService(), {
      daily: fakeDaily(),
      workspaceFiles: { scopeOf: async () => ({ workspaceRoot: workspace }) },
    })
    const api = routeOf(captured, '/api/intelligent-work')

    const unsupported = reply()
    await api.handler(request('POST', '/api/intelligent-work/daily/export-to-workspace', { sessionId: 's1', what: 'bogus', id: 4 }), unsupported.res, peer())
    expect(unsupported.status()).toBe(400)
    expect(unsupported.text()).toContain('不支持的导出类型')

    const noWorkspace = routes(stubService(), { daily: fakeDaily(), workspaceFiles: { scopeOf: async () => undefined } })
    const missing = reply()
    await routeOf(noWorkspace, '/api/intelligent-work').handler(
      request('POST', '/api/intelligent-work/daily/export-to-workspace', { sessionId: 's1', what: 'pdf', id: 4 }), missing.res, peer(),
    )
    expect(missing.status()).toBe(400)
    expect(missing.text()).toContain('会话工作区不可用')
  })
})
