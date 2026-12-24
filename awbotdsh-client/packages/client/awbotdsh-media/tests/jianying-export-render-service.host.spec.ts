/**
 * 剪辑文档真实导出渲染在服务层与路由层的契约：
 * - AipddCutService.aipddcutEditorAction 的 export 分支在 format 为 fcpxml 时生成真实文件并返回 rendered；
 * - format 缺失或非法时只导出剪映草稿，不返回 rendered；
 * - AipddCutService.aipddcutEditorExportFile 只放行 `<editorRoot>/exports/<documentId>/<file>` 内的单层文件名；
 * - GET aipddcut/editor/export 对非法或不存在的文件返回 404，对合法文件返回 200 并带 content-disposition。
 */
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ApiContext } from '../src/api/http.js'
import { registerAipddCutRoutes } from '../src/api/aipddcut-routes.js'
import { AipddCutService } from '../src/app/aipddcut-service.js'
import { CreationService } from '../src/service.js'
import { editorExportRoot } from '../src/tools/aipddcut/editor-render.js'
import { bindRoot } from '../src/tools/aipddcut/paths.js'
import {
  loadEditorDocument,
  saveEditorDocument,
  type EditorDocumentRecord,
} from '../src/tools/aipddcut/editor-persist.js'

let home = ''

/** 保存一份只含 1 个文字片段（text 非空）的剪辑文档。 */
async function seedEditorDocument(): Promise<EditorDocumentRecord> {
  const now = new Date().toISOString()
  const saved = await saveEditorDocument({
    id: '',
    name: '服务渲染测试',
    width: 1080,
    height: 1920,
    fps: 30,
    playheadUs: 0,
    tracks: [
      { id: 'text-1', kind: 'text', name: '文字 1', locked: false, muted: false, hidden: false },
    ],
    clips: [
      {
        id: 'clip-text',
        trackId: 'text-1',
        name: '标题',
        path: '',
        kind: 'text',
        startUs: 0,
        durationUs: 2_000_000,
        trimStartUs: 0,
        speed: 1,
        volume: 1,
        text: '成片字幕文字',
      },
    ],
    createdAt: now,
    updatedAt: now,
  })
  return loadEditorDocument(saved.id)
}

/** 原型造桩：只装配本文件用到的服务方法。 */
function makeAipddCutService(): AipddCutService {
  return Object.create(AipddCutService.prototype) as AipddCutService
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'jianying-export-render-service-'))
  process.env.DSH_HOME = home
  bindRoot('')
})

afterEach(async () => {
  delete process.env.DSH_HOME
  bindRoot('')
  await rm(home, { recursive: true, force: true })
})

describe('AipddCutService.aipddcutEditorAction：export 真实渲染', () => {
  it('format 为 fcpxml 时生成真实文件并返回 rendered 与 draftDir', async () => {
    const document = await seedEditorDocument()
    const service = makeAipddCutService()
    const result = await service.aipddcutEditorAction({
      action: 'export',
      documentId: document.id,
      install: false,
      format: 'fcpxml',
      name: '成片名',
      width: 1920,
      height: 1080,
    }) as {
      ok: boolean
      draftDir: string
      rendered: { format: string; file: string; width: number; height: number; durationUs: number; warnings: string[] }
    }
    expect(result.ok).toBe(true)
    expect(result.rendered.format).toBe('fcpxml')
    expect(result.rendered.width).toBe(1920)
    expect(result.rendered.height).toBe(1080)
    expect(result.rendered.durationUs).toBe(2_000_000)
    expect(result.rendered.warnings).toEqual([])
    expect(existsSync(result.draftDir)).toBe(true)
    expect(existsSync(result.rendered.file)).toBe(true)
    expect(result.rendered.file).toBe(join(editorExportRoot(document.id), '成片名.fcpxml'))
    expect(readFileSync(result.rendered.file, 'utf8')).toContain('成片字幕文字')
  })

  it('format 缺失或非法时只导出剪映草稿，结果中没有 rendered 键', async () => {
    const document = await seedEditorDocument()
    const service = makeAipddCutService()
    const missing = await service.aipddcutEditorAction({
      action: 'export',
      documentId: document.id,
      install: false,
      name: '无格式草稿',
    }) as Record<string, unknown>
    expect(missing.ok).toBe(true)
    expect(existsSync(String(missing.draftDir))).toBe(true)
    expect('rendered' in missing).toBe(false)

    const invalid = await service.aipddcutEditorAction({
      action: 'export',
      documentId: document.id,
      install: false,
      format: 'mov',
      name: '非法格式草稿',
    }) as Record<string, unknown>
    expect(invalid.ok).toBe(true)
    expect(existsSync(String(invalid.draftDir))).toBe(true)
    expect('rendered' in invalid).toBe(false)
  })
})

describe('AipddCutService.aipddcutEditorExportFile：导出文件路径校验', () => {
  it('合法 documentId 与单层文件名返回导出目录内的绝对路径', () => {
    const service = makeAipddCutService()
    const target = service.aipddcutEditorExportFile('vcedit-abc123', '成片.fcpxml')
    expect(target).toBe(join(editorExportRoot('vcedit-abc123'), '成片.fcpxml'))
    expect(target !== null && isAbsolute(target)).toBe(true)
    // CreationService 的代理方法返回同一结果。
    const proxy = Object.create(CreationService.prototype) as CreationService
    expect(proxy.aipddcutEditorExportFile('vcedit-abc123', '成片.fcpxml')).toBe(target)
  })

  it('非法 documentId 或含路径片段的文件名返回 null', () => {
    const service = makeAipddCutService()
    for (const documentId of ['../evil', '', 'ab', 'vcedit/abc']) {
      expect(service.aipddcutEditorExportFile(documentId, '成片.fcpxml'), documentId).toBeNull()
    }
    for (const file of ['a/b.txt', '..', 'a\\b', '.', '', 'a:b.txt']) {
      expect(service.aipddcutEditorExportFile('vcedit-abc123', file), file).toBeNull()
    }
  })
})

type GetHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void> | void

/** 一次路由请求的响应：状态码、响应头与响应体。 */
interface RouteReply {
  res: ServerResponse
  status: () => number
  headers: () => Record<string, string>
  body: () => string
}

/** 最小响应替身：记录 setHeader 与 writeHead 写入的响应头。 */
function reply(): RouteReply {
  let status = 0
  let body = ''
  const headerBag: Record<string, string> = {}
  const res = {
    headersSent: false,
    setHeader(name: string, value: string) {
      headerBag[name.toLowerCase()] = value
    },
    writeHead(code: number, headers: Record<string, string> = {}) {
      status = code
      for (const [key, value] of Object.entries(headers)) headerBag[key.toLowerCase()] = value
      return this
    },
    end(chunk?: string | Buffer) {
      body += chunk === undefined ? '' : String(chunk)
      return this
    },
  } as unknown as ServerResponse
  return { res, status: () => status, headers: () => headerBag, body: () => body }
}

/** 最小 ApiContext 替身：捕获注册的 GET handler，send 写回响应，serveStoredFile 读取真实文件。 */
function bootAipddCutRoutes(service: CreationService): {
  handler: (action: string) => GetHandler
  served: Array<{ file: string; cacheControl: string }>
} {
  const gets = new Map<string, GetHandler>()
  const served: Array<{ file: string; cacheControl: string }> = []
  const send = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(body))
  }
  const api = {
    ctx: {},
    service,
    host: {},
    send,
    text: (value: unknown) => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''),
    readBody: async () => ({}),
    serveStoredFile: async (_req: IncomingMessage, res: ServerResponse, file: string, cacheControl: string) => {
      served.push({ file, cacheControl })
      const content = await readFile(file, 'utf8')
      res.writeHead(200, { 'content-type': 'application/xml; charset=utf-8' })
      res.end(content)
    },
    servePackageFile: async () => undefined,
    nodeScriptNames: async () => [],
    serveNodeScript: async () => false,
    guardOwner: () => true,
    guardRead: () => true,
    get: (action: string, handler: GetHandler) => {
      gets.set(action, handler)
    },
    post: () => undefined,
    postJson: () => undefined,
    route: () => undefined,
    mount: () => undefined,
  } as unknown as ApiContext
  registerAipddCutRoutes(api)
  return {
    handler: (action) => {
      const found = gets.get(action)
      if (found === undefined) throw new Error(`${action} GET 未注册`)
      return found
    },
    served,
  }
}

/** 构造一次最小 GET 请求。 */
function getRequest(url: string): IncomingMessage {
  return Object.assign(Readable.from([]), { method: 'GET', url, headers: {} }) as unknown as IncomingMessage
}

describe('GET aipddcut/editor/export：下载导出文件', () => {
  it('合法文件返回 200 并带 content-disposition 与文件内容', async () => {
    const documentId = 'vcedit-route123'
    const file = '成片.fcpxml'
    const dir = editorExportRoot(documentId)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, file), '<xmeml version="5">路由字幕</xmeml>', 'utf8')

    const service = Object.create(CreationService.prototype) as CreationService
    const routes = bootAipddCutRoutes(service)
    const handler = routes.handler('aipddcut/editor/export')
    const url = new URL(
      `/api/drama/aipddcut/editor/export?documentId=${documentId}&file=${encodeURIComponent(file)}`,
      'http://local',
    )
    const response = reply()
    await handler(getRequest(url.pathname + url.search), response.res, url)
    expect(response.status()).toBe(200)
    expect(response.headers()['content-disposition']).toBe(`attachment; filename*=UTF-8''${encodeURIComponent(file)}`)
    expect(response.body()).toContain('路由字幕')
    expect(routes.served).toEqual([{ file: join(dir, file), cacheControl: 'private, no-store' }])
  })

  it('不存在或非法的文件返回 404 JSON 且不读取文件', async () => {
    const service = Object.create(CreationService.prototype) as CreationService
    const routes = bootAipddCutRoutes(service)
    const handler = routes.handler('aipddcut/editor/export')
    const cases = [
      { documentId: 'vcedit-route123', file: '不存在.fcpxml' },
      { documentId: '../evil', file: '成片.fcpxml' },
      { documentId: 'vcedit-route123', file: 'a/b.txt' },
    ]
    for (const item of cases) {
      const url = new URL(
        `/api/drama/aipddcut/editor/export?documentId=${encodeURIComponent(item.documentId)}&file=${encodeURIComponent(item.file)}`,
        'http://local',
      )
      const response = reply()
      await handler(getRequest(url.pathname + url.search), response.res, url)
      expect(response.status(), `${item.documentId}/${item.file}`).toBe(404)
      expect(JSON.parse(response.body()), `${item.documentId}/${item.file}`).toEqual({ error: '导出文件不存在' })
    }
    expect(routes.served).toEqual([])
  })
})

describe('GET aipddcut/editor/media：剪辑器预览本地媒体', () => {
  it('合法媒体绝对路径返回 200 并读取文件', async () => {
    const mediaFile = join(home, 'preview.mp4')
    await writeFile(mediaFile, 'FAKE-MP4', 'utf8')
    const service = Object.create(CreationService.prototype) as CreationService
    const routes = bootAipddCutRoutes(service)
    const handler = routes.handler('aipddcut/editor/media')
    const url = new URL(`/api/drama/aipddcut/editor/media?path=${encodeURIComponent(mediaFile)}`, 'http://local')
    const response = reply()
    await handler(getRequest(url.pathname + url.search), response.res, url)
    expect(response.status()).toBe(200)
    expect(response.body()).toBe('FAKE-MP4')
    expect(routes.served).toEqual([{ file: mediaFile, cacheControl: 'private, max-age=60' }])
  })

  it('非媒体扩展名、相对路径或缺失参数返回 404', async () => {
    const service = Object.create(CreationService.prototype) as CreationService
    const routes = bootAipddCutRoutes(service)
    const handler = routes.handler('aipddcut/editor/media')
    const cases = ['', 'relative.mp4', 'C:/tmp/notes.txt', join(home, 'missing.mp4')]
    for (const value of cases) {
      const url = new URL(`/api/drama/aipddcut/editor/media?path=${encodeURIComponent(value)}`, 'http://local')
      const response = reply()
      await handler(getRequest(url.pathname + url.search), response.res, url)
      expect(response.status(), value).toBe(404)
      expect(JSON.parse(response.body()), value).toEqual({ error: '媒体文件不存在' })
    }
    expect(routes.served).toEqual([])
  })
})
