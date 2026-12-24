/**
 * 创作插件的 HTTP 上下文：面板宿主、静态文件与节点脚本、请求体读取、JSON 发送、
 * 媒体文件（含 Range）响应，以及 `/api/drama` 上按 action 分发的注册表。
 *
 * 面板宿主、请求体上限与媒体响应只在这里创建一次，各领域注册函数共享同一上下文；
 * 包根由入口 `routes.ts` 现算后传入，保证打包成 `lib/index.js` 后仍指向包根。
 */
import { constants } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { createPanelHost, readJsonBody } from '@aipdd/dsh-awbotdsh-host-kit'
import type { PanelHost } from '@aipdd/dsh-awbotdsh-host-kit'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { CreationService } from '../service.js'

const MAX_BODY = 12 * 1024 * 1024

/** 面板静态文件白名单；只列这些名字，路由按名字逐个注册。 */
const STATIC_FILES: readonly string[] = [
  'panel.css',
  'jianying.css',
  'jianying-editor.css',
  'locales.js',
  'core.js',
  'canvas.js',
  'config.js',
  'app.js',
  'jianying.js',
  'editor-core.js',
  'editor-ui.js',
  'jianying-inspector.js',
  'jianying-export.js',
  'jianying-editops.js',
  'editor.js',
  'events.js',
  'nodes-index.js',
  'icon.svg',
]

const PANEL_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src http: https:; connect-src 'self'; frame-ancestors 'self'"

/** 节点脚本目录：只认 `panel/nodes/` 下的单层 `.js` 文件，杜绝子目录与路径片段。 */
const NODE_SCRIPT = /^[a-z0-9][a-z0-9_-]*\.js$/

export type DramaHandler = WebRoute['handler']
export type DramaPeer = Parameters<DramaHandler>[2]

/** 一个 `/api/drama` GET 动作；`url` 已按 `http://local` 解析好。 */
export type ApiAction = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void> | void

/** 一个 `/api/drama` POST 动作；请求体按上限读取并解析后传入。 */
export type ApiBodyAction = (req: IncomingMessage, res: ServerResponse, url: URL, body: Record<string, unknown>) => Promise<void> | void

export interface ApiContext {
  readonly ctx: Context
  readonly service: CreationService
  readonly host: PanelHost
  /** `host.sendJson` 的箭头包装：脱离接收者也不会丢 `this`。 */
  readonly send: PanelHost['sendJson']
  /** 请求体是 JSON，字段可能是任意值；只把字符串、数字与布尔当作文本，其余视为空。 */
  text(value: unknown): string
  readBody(req: IncomingMessage): Promise<Record<string, unknown>>
  /** 发送一个项目内媒体文件，支持单段 Range 与 HEAD。 */
  serveStoredFile(req: IncomingMessage, res: ServerResponse, file: string, cacheControl: string): Promise<void>
  /** 发送包内相对路径的静态媒体；路径越界或文件缺失时返回 404。 */
  servePackageFile(req: IncomingMessage, res: ServerResponse, relative: string, cacheControl: string): Promise<void>
  /** 动态节点清单：只列白名单文件名；目录缺失时返回空清单。 */
  nodeScriptNames(): Promise<string[]>
  /** 发送一个节点脚本；名字不在白名单、文件不存在或不是普通文件时返回 false。 */
  serveNodeScript(res: ServerResponse, name: string, head: boolean): Promise<boolean>
  /** 仅宿主所有者可访问；非所有者时写 403 并返回 false。 */
  guardOwner(res: ServerResponse, peer: DramaPeer | undefined): boolean
  /** 只接受 GET/HEAD；其它方法写 405 并返回 false。 */
  guardRead(req: IncomingMessage, res: ServerResponse): boolean
  /** 注册一个 `/api/drama` 的 GET 动作。 */
  get(action: string, handler: ApiAction): void
  /** 注册一个 POST 动作，处理器自己消费请求体（原始上传）。 */
  post(action: string, handler: ApiAction): void
  /** 注册一个 POST 动作，处理器拿到解析后的 JSON 请求体。 */
  postJson(action: string, handler: ApiBodyAction): void
  /** 注册一条任意路由，生命周期交给 `ctx.effect`。 */
  route(route: WebRoute): void
  /** 在各领域动作登记完成后挂载 `/api/drama` 前缀路由。 */
  mount(): void
}

function mediaType(file: string): string {
  const ext = extname(file).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.mp4') return 'video/mp4'
  if (ext === '.webm') return 'video/webm'
  if (ext === '.mp3') return 'audio/mpeg'
  if (ext === '.wav') return 'audio/wav'
  if (ext === '.opus' || ext === '.ogg') return 'audio/ogg'
  if (ext === '.srt' || ext === '.md' || ext === '.txt') return 'text/plain; charset=utf-8'
  if (ext === '.json') return 'application/json; charset=utf-8'
  return 'application/octet-stream'
}

function parseRange(raw: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec((raw || '').trim())
  if (!match) return null
  const start = match[1] === '' ? Math.max(0, size - Number(match[2] || 0)) : Number(match[1])
  const end = match[1] === '' || match[2] === '' ? size - 1 : Math.min(size - 1, Number(match[2]))
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end) return null
  return { start, end }
}

async function serveStoredFile(req: IncomingMessage, res: ServerResponse, file: string, cacheControl: string): Promise<void> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const info = await handle.stat()
    const type = mediaType(file)
    const range = req.headers.range ? parseRange(req.headers.range, info.size) : null
    if (req.headers.range && !range) {
      res.writeHead(416, { 'content-range': `bytes */${info.size}` })
      res.end()
      return
    }
    if (range) {
      res.writeHead(206, {
        'content-type': type,
        'content-length': range.end - range.start + 1,
        'content-range': `bytes ${range.start}-${range.end}/${info.size}`,
        'accept-ranges': 'bytes',
        'cache-control': cacheControl,
        'x-content-type-options': 'nosniff',
      })
      if (req.method === 'HEAD') res.end()
      else await pipeline(handle.createReadStream({ start: range.start, end: range.end }), res)
      return
    }
    res.writeHead(200, {
      'content-type': type,
      'content-length': info.size,
      'accept-ranges': 'bytes',
      'cache-control': cacheControl,
      'x-content-type-options': 'nosniff',
    })
    if (req.method === 'HEAD') res.end()
    else await pipeline(handle.createReadStream(), res)
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/**
 * 创建一个注册周期内共享的 HTTP 上下文。
 * @param ctx - 插件上下文，路由注册挂到它的 effect 上。
 * @param service - 创作服务；路由只做参数搬运，业务留在服务层。
 * @param packageRoot - 包根 URL，由入口按自身位置计算后传入。
 * @returns 各领域路由注册函数共用的上下文。
 */
export function createApiContext(ctx: Context, service: CreationService, packageRoot: URL): ApiContext {
  const host = createPanelHost({ packageRoot, staticFiles: STATIC_FILES, csp: PANEL_CSP })
  const nodeScriptRoot = new URL('panel/nodes/', packageRoot)
  const send: PanelHost['sendJson'] = (res, status, body) => { host.sendJson(res, status, body) }

  const getActions = new Map<string, ApiAction>()
  const postActions = new Map<string, ApiAction>()
  const postJsonActions = new Map<string, ApiBodyAction>()

  const packageFile = (relative: string): string => {
    const target = new URL(relative, packageRoot)
    if (!target.href.startsWith(packageRoot.href)) throw new Error('资源路径越界')
    return fileURLToPath(target)
  }

  const servePackageFile = async (req: IncomingMessage, res: ServerResponse, relative: string, cacheControl: string): Promise<void> => {
    let file: string
    try {
      file = packageFile(relative)
    } catch {
      send(res, 404, { error: '资源不存在' })
      return
    }
    try {
      await serveStoredFile(req, res, file, cacheControl)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('资源不存在')
        return
      }
      throw error
    }
  }

  const route = (entry: WebRoute): void => {
    ctx.effect(() => ctx.webServer.register(entry))
  }

  const api: ApiContext = {
    ctx,
    service,
    host,
    send,
    text: (value) => {
      if (typeof value === 'string') return value
      if (typeof value === 'number' || typeof value === 'boolean') return String(value)
      return ''
    },
    readBody: req => readJsonBody(req, MAX_BODY),
    serveStoredFile,
    servePackageFile,
    nodeScriptNames: async () => {
      try {
        const names = await readdir(nodeScriptRoot)
        return names.filter(name => NODE_SCRIPT.test(name)).sort()
      } catch {
        return []
      }
    },
    serveNodeScript: async (res, name, head) => {
      if (!NODE_SCRIPT.test(name)) return false
      const handle = await open(new URL(name, nodeScriptRoot), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null)
      if (handle === null) return false
      try {
        const info = await handle.stat()
        if (!info.isFile()) return false
        const body = head ? Buffer.alloc(0) : await handle.readFile()
        res.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'content-length': head ? info.size : body.byteLength,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        })
        res.end(body)
        return true
      } catch {
        return false
      } finally {
        await handle.close().catch(() => undefined)
      }
    },
    guardOwner: (res, peer) => {
      if (peer !== undefined && host.isOwner(peer)) return true
      send(res, 403, { error: '仅宿主所有者可访问「创作」' })
      return false
    },
    guardRead: (req, res) => {
      if (req.method === 'GET' || req.method === 'HEAD') return true
      send(res, 405, { error: '不支持的方法' })
      return false
    },
    get: (action, handler) => { getActions.set(action, handler) },
    post: (action, handler) => { postActions.set(action, handler) },
    postJson: (action, handler) => { postJsonActions.set(action, handler) },
    route,
    mount: () => {
      route({
        kind: 'prefix',
        path: '/api/drama',
        auth: 'required',
        handler: async (req, res, peer) => {
          try {
            if (!api.guardOwner(res, peer)) return
            const url = new URL(req.url || '/', 'http://local')
            const action = url.pathname.slice('/api/drama'.length).replace(/^\/+/, '')
            if (req.method === 'GET') {
              const handler = getActions.get(action)
              if (handler !== undefined) { await handler(req, res, url); return }
              send(res, 404, { error: '接口不存在' }); return
            }
            if (req.method !== 'POST') { send(res, 405, { error: '不支持的方法' }); return }
            const raw = postActions.get(action)
            if (raw !== undefined) { await raw(req, res, url); return }
            const body = await api.readBody(req)
            const handler = postJsonActions.get(action)
            if (handler !== undefined) { await handler(req, res, url, body); return }
            send(res, 404, { error: '接口不存在' }); return
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            if (res.headersSent) {
              res.destroy()
              return
            }
            send(res, 400, { error: message })
          }
        },
      })
    },
  }
  return api
}
