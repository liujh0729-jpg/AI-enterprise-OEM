/* oxlint-disable typescript/no-confusing-void-expression -- 路由处理器以 return 提前结束；send 写响应并返回 void */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { open, lstat, readFile, realpath, mkdir, writeFile, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { createPanelHost, readJsonBody } from '@aipdd/dsh-awbotdsh-host-kit'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { isP2PError } from './bigdata/errors.ts'
import type { InsightScope } from './types.ts'
import type { InsightService } from './service.ts'
import type { InsightAnalysisService } from './analysis-service.ts'
import type { CorpusScope } from './corpus/constants.ts'
import type { CorpusService } from './corpus/service.ts'
import { dailyAction } from './daily/routes.ts'
import { imageMime, imageStore } from './daily/artifacts.ts'
import {
  digestOfBytes, findWorkspaceImport, recordWorkspaceImport, removeWorkspaceImport, type WorkspaceImportKind,
} from './daily/workspace-imports.ts'
import { assetAction } from './asset-analysis/routes.ts'
import type { AssetAssistService } from './asset-analysis/assist.ts'
import type { DailyService } from './daily/service.ts'
import type { IntelService } from './intel/service.ts'
import type { ProspectService } from './prospect/service.ts'
import { mailAction, type MailWiring } from './mail/mail-wiring.ts'
import { pluginRoot } from './settings.ts'
import { MeetingService } from './meeting/service.ts'
import type { MeetingAssistant } from './meeting/assistant.ts'
import { readMediaText } from './awb-marketing/creatorhub/media-text.ts'
import { assistantAction, meetingAction, meetingErrorBody, registerMeetingGuestRoutes } from './meeting/routes.ts'
import { feishuAction, feishuErrorBody, type FeishuService } from './feishu/public.ts'
import type { FeishuProductRouteService } from './feishu/routes.ts'

const MAX_BODY = 4 * 1024 * 1024
/** 工作区文件导入上限：与文档模型的最大的请求体同级，避免一次读入超大文件。 */
const MAX_WORKSPACE_IMPORT = 64 * 1024 * 1024
const GENERIC_ERROR = '请求处理失败，请稍后重试'
const ERRNO_TEXT: Record<string, string> = {
  ENOENT: '文件不存在或不可读',
  ENOTDIR: '文件不存在或不可读',
  EACCES: '文件不存在或不可读',
  EPERM: '文件不存在或不可读',
  EISDIR: '目标不是文件',
  EMFILE: '文件打开过多，请稍后重试',
  ENFILE: '文件打开过多，请稍后重试',
  ENOSPC: '磁盘空间不足',
}
type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

const host = createPanelHost({
  packageRoot: new URL('../', import.meta.url),
  staticFiles: ['panel.css', 'dist/locales.js', 'dist/ui-icons.js', 'dist/analysis-views.js', 'dist/word-editor.js', 'dist/excel-editor.js', 'dist/ppt-editor.js', 'dist/prototype-canvas.js', 'dist/artifact-image.js', 'dist/artifact-preview.js', 'dist/creation-views.js', 'dist/daily-views.js', 'dist/prototype-views.js', 'dist/meeting-views.js', 'dist/asset-views.js', 'dist/collect-views.js', 'dist/app.js', 'icon.svg'],
  csp: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'",
})
const { staticFiles: STATIC_FILES } = host
// 面板宿主方法按对象成员声明，解构会丢失 this 归属；包一层箭头函数保持原调用行为。
const send = (res: ServerResponse, status: number, body: unknown): void => host.sendJson(res, status, body)
const sendFile = (res: ServerResponse, status: number, type: string, body: string | Buffer, disposition?: string): void =>
  host.sendFile(res, status, type, body, disposition)

function readBody (req: IncomingMessage, limit = MAX_BODY): Promise<Record<string, unknown>> {
  return readJsonBody(req, limit, reason => Object.assign(
    new Error(reason === 'overflow' ? `请求内容超过 ${String(Math.round(limit / 1024 / 1024))}MB` : '请求 JSON 无效'),
    { code: 'BAD_REQUEST' },
  ))
}

/** 错误码：文件系统的 errno 或业务错误自带的 code；其它得到空串。 */
function errorCode (error: unknown): string {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
  return typeof code === 'string' ? code : ''
}

/**
 * 错误对外的短文案：errno 按固定中文提示映射；业务错误（带非 errno 的 code 或中文文案）
 * 保留原文；其余视为未知异常返回 null，由调用方给通用文案并只把细节写日志。
 * @param error - 捕获到的异常。
 * @returns 可回给调用方的文案，或 null 表示不应暴露细节。
 */
function errorText (error: unknown): string | null {
  const code = errorCode(error)
  const known = ERRNO_TEXT[code]
  if (known) return known
  if (!(error instanceof Error)) return null
  const message = error.message.trim()
  if (!message || message.length > 200 || /[\\/]/.test(message)) return null
  if (error instanceof RangeError) return message
  if (code && !/^E[A-Z0-9]+$/.test(code)) return message
  return /[\u4e00-\u9fff]/.test(message) ? message : null
}

/** 统一的错误响应：可行动错误回原文，未知异常回通用文案并记录细节。 */
function sendError (ctx: Context, res: ServerResponse, status: number, error: unknown): void {
  const text = errorText(error)
  if (text === null) ctx.logger.warn(`智慧分析请求失败：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  send(res, status, { error: text ?? GENERIC_ERROR })
}

function readRawBody (req: IncomingMessage, limit: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      reject(error)
      req.destroy()
    }
    req.on('data', (chunk: Buffer) => {
      if (settled) return
      total += chunk.length
      if (total > limit) {
        fail(new Error(`请求体超过 ${limit} 字节上限`))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(new Uint8Array(Buffer.concat(chunks)))
    })
    req.on('error', (error: Error) => fail(error))
  })
}

interface WorkspaceFilesLike {
  scopeOf(sessionId: string, signal?: AbortSignal): Promise<{ workspaceRoot?: string } | undefined>
  list?(scope: unknown, path: string, signal: AbortSignal): Promise<{
    path: string
    entries: Array<{ name: string; type: 'file' | 'directory' | 'other'; size?: number }>
    truncated: boolean
  }>
  read?(scope: unknown, path: string, range: { offset?: number; limit?: number }, signal: AbortSignal): Promise<{
    text: string
    lines: number
    eof: boolean
    bytes?: number
  }>
}

/** 路径段解码：畸形百分号编码返回空串，由业务层报「名称无效」，不让 URIError 逃出 handler。 */
function safeDecode (value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return ''
  }
}

function scopeParam (value: string | null): InsightScope {
  return value === 'trend' ? 'trend' : 'hotspot'
}

function num (value: string | null): number {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

function numeric (value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : 0
  return Number.isFinite(parsed) ? parsed : 0
}

/** 图片/缩略图类资源的 CSP：不放行任何脚本，也不允许加载本插件之外的资源。 */
const RESOURCE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:"
/** 预览页最多登记这么多段内联脚本哈希；多出来的脚本一律不放行。 */
const PREVIEW_SCRIPT_LIMIT = 8

/**
 * 预览页的 CSP：默认全禁，只放行内联样式与本插件/数据 URI 图片；
 * 只有渲染器自己标记 `data-proto-fixed` 的内联脚本按内容哈希登记，
 * 文档里其它任何脚本（含模板带入的）都不会被放行。
 * @param html - 即将返回的原型预览页。
 * @returns 该响应专用的 content-security-policy 值。
 */
function previewCsp (html: string): string {
  const hashes: string[] = []
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gu)) {
    if (!/\bdata-proto-fixed\b/u.test(match[1] ?? '')) continue
    const source = match[2] ?? ''
    if (!source || hashes.length >= PREVIEW_SCRIPT_LIMIT) continue
    hashes.push(`'sha256-${createHash('sha256').update(source, 'utf8').digest('base64')}'`)
  }
  return `${RESOURCE_CSP}${hashes.length ? `; script-src ${hashes.join(' ')}` : ''}`
}

/**
 * 演示放映页的 CSP：在预览页基础上放行 https 外链的 iframe，供「嵌入」帧使用；
 * 脚本仍按哈希登记，页面自身的翻页脚本之外一律不放行。
 * @param html - 即将返回的放映页。
 * @returns 该响应专用的 content-security-policy 值。
 */
function presentationCsp (html: string): string {
  return `${previewCsp(html)}; frame-src https:`
}

/** 图片/缩略图类资源：固定禁脚本与外部资源，避免 SVG 作为同源文档执行。 */
function sendResource (res: ServerResponse, type: string, body: string | Buffer): void {
  res.writeHead(200, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': RESOURCE_CSP,
  })
  res.end(body)
}

/**
 * 是否为绝对路径：`path.isAbsolute` 在 Windows 上覆盖盘符（`C:\...` / `C:/...`）与 UNC（`\\server\share`），
 * 在 POSIX 上覆盖 `/...`。
 */
function isAbsolutePath (value: string): boolean {
  return isAbsolute(value)
}

/** 工作区文件按扩展名对应的 AI 文档类型；不支持时返回 null。 */
function workspaceImportKind (extension: string): WorkspaceImportKind | null {
  if (extension === 'md' || extension === 'markdown' || extension === 'txt'
    || extension === 'html' || extension === 'htm' || extension === 'docx' || extension === 'pdf') return 'word'
  if (extension === 'xlsx' || extension === 'xls' || extension === 'csv') return 'excel'
  if (extension === 'json' || extension === 'pptx') return 'ppt'
  return null
}

/** 文档对象上的数字 id（Word / Excel / PPT 都是 `{ id: number }`）。 */
function workspaceDocumentId (_kind: WorkspaceImportKind, doc: unknown): number {
  const id = doc && typeof doc === 'object' ? (doc as { id?: unknown }).id : undefined
  return Math.floor(Number(id) || 0)
}

/** 从「已有登记」里取一份文档；文档已被删除时返回 null。 */
function workspaceDocumentOf (daily: DailyService, kind: WorkspaceImportKind, docId: number): unknown {
  if (docId <= 0) return null
  try {
    if (kind === 'word') return daily.word.get(docId)
    if (kind === 'excel') return daily.excel.get(docId)
    return daily.ppt.get(docId)
  } catch {
    return null
  }
}

/** 来源登记里仍指向一份现存文档时返回登记，否则清掉过期登记并返回 null。 */
async function existingWorkspaceDocument (
  daily: DailyService, kind: WorkspaceImportKind, sourcePath: string,
): Promise<{ docId: number; digest: string } | null> {
  const entry = await findWorkspaceImport(kind, sourcePath)
  if (entry === null) return null
  if (workspaceDocumentOf(daily, kind, entry.docId) === null) {
    await removeWorkspaceImport(kind, sourcePath).catch(() => undefined)
    return null
  }
  return { docId: entry.docId, digest: entry.digest }
}

interface WorkspaceImportInput {
  bytes: Buffer
  title: string
  raw: string
  filename: string
}

/** 新建一份 AI 文档并从工作区文件导入内容。 */
async function createWorkspaceDocument (
  daily: DailyService, kind: WorkspaceImportKind, extension: string, input: WorkspaceImportInput,
): Promise<unknown> {
  const bytes = new Uint8Array(input.bytes)
  if (kind === 'word') {
    const doc = await daily.word.create({ title: input.title })
    if (extension === 'docx') return daily.word.importDocx(doc.id, { bytes })
    if (extension === 'pdf') return daily.word.importPdf(doc.id, { bytes })
    return daily.word.importText(doc.id, { text: input.raw, format: extension === 'html' || extension === 'htm' ? 'html' : 'markdown' })
  }
  if (kind === 'excel') {
    if (extension === 'csv') return daily.excel.importCsv({ bytes, filename: input.filename })
    return daily.excel.importXlsx({ bytes, filename: input.filename })
  }
  if (extension === 'json') return daily.ppt.importJson(input.raw)
  return daily.ppt.importPptx({ bytes, title: input.title })
}

/** 把工作区文件的新内容重新导入到已有 AI 文档上（保留文档 id）。 */
async function reimportWorkspaceDocument (
  daily: DailyService, kind: WorkspaceImportKind, docId: number, extension: string, input: WorkspaceImportInput,
): Promise<unknown> {
  const bytes = new Uint8Array(input.bytes)
  if (kind === 'word') {
    if (extension === 'docx') return daily.word.importDocx(docId, { bytes })
    if (extension === 'pdf') return daily.word.importPdf(docId, { bytes })
    return daily.word.importText(docId, { text: input.raw, format: extension === 'html' || extension === 'htm' ? 'html' : 'markdown' })
  }
  if (kind === 'excel') {
    if (extension === 'csv') return daily.excel.replaceCsv(docId, { bytes, filename: input.filename })
    return daily.excel.replaceXlsx(docId, { bytes, filename: input.filename })
  }
  if (extension === 'json') return daily.ppt.replaceJson(docId, input.raw)
  return daily.ppt.replacePptx(docId, { bytes, title: input.title })
}

export function registerRoutes (
  ctx: Context,
  service: InsightService,
  intel?: IntelService,
  corpus?: CorpusService,
  prospect?: ProspectService,
  analyses?: InsightAnalysisService,
  daily?: DailyService,
  mail?: MailWiring,
  meeting?: MeetingService,
  assetAssist?: AssetAssistService,
  feishu?: FeishuService,
  feishuProducts?: FeishuProductRouteService,
  meetingAssistant?: MeetingAssistant,
): void {
  const guard = (res: ServerResponse, peer: Peer): boolean => {
    if (host.isOwner(peer)) return true
    send(res, 403, { error: '仅宿主所有者可访问「智慧分析」' })
    return false
  }

  const panel: Handler = async (req, res, peer) => {
    if (!guard(res, peer)) return
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, { error: '不支持的方法' })
      return
    }
    await host.sendPanel(res, req.method === 'HEAD')
  }

  const statics: WebRoute[] = STATIC_FILES.map(name => ({
    kind: 'exact',
    path: `/intelligent-work/${name}`,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (!guard(res, peer)) return
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        send(res, 405, { error: '不支持的方法' })
        return
      }
      if (!await host.sendStatic(res, name, req.method === 'HEAD')) {
        send(res, 404, { error: '资源不存在' })
      }
    },
  }))

  // 文件下载：标书导出（Markdown / Word）、PPT 导出（PPTX / Markdown）与本地表 CSV 是字节流，不走 JSON 动作分发。
  const download: WebRoute | null = daily
    ? {
      kind: 'prefix',
      path: '/api/intelligent-work/daily/download',
      auth: 'required',
      handler: async (req, res, peer) => {
        if (!guard(res, peer)) return
        if (req.method !== 'GET') {
          send(res, 405, { error: '不支持的方法' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://local')
        const what = url.searchParams.get('what') ?? ''
        if (what === 'native-download') {
          // 原生图类型渲染结果：只允许导出目录内的普通文件，拒绝路径穿越。
          const file = url.searchParams.get('file') ?? ''
          const exportsDir = join(pluginRoot(), 'flowcharts', 'exports')
          const target = resolve(exportsDir, file)
          if (!file || !target.startsWith(exportsDir + sep) || !target.endsWith('.html')) {
            send(res, 404, { error: '文件不存在' })
            return
          }
          const info = await stat(target).catch(() => null)
          if (!info?.isFile()) {
            send(res, 404, { error: '文件不存在' })
            return
          }
          return sendFile(res, 200, 'text/html; charset=utf-8', await readFile(target), `inline; filename*=UTF-8''${encodeURIComponent(target.split(sep).pop() ?? 'diagram.html')}`)
        }
        const id = num(url.searchParams.get('id'))
        const idText = url.searchParams.get('id') ?? ''
        try {
          if (what === 'bid') {
            const exported = daily.bid.export(id, url.searchParams.get('format') ?? 'markdown')
            const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
            return sendFile(res, 200, exported.type, bytes, `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`)
          }
          if (what === 'bid-review') {
            const exported = daily.bid.exportReview(id, url.searchParams.get('format') ?? 'markdown')
            const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
            return sendFile(res, 200, exported.type, bytes, `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`)
          }
          if (what === 'tender-review') {
            const exported = daily.tenderReview.export(id, url.searchParams.get('format') ?? 'markdown')
            const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
            return sendFile(res, 200, exported.type, bytes, `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`)
          }
          if (what === 'research') {
            const exported = daily.research.export(id, url.searchParams.get('format') ?? 'markdown')
            const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
            return sendFile(res, 200, exported.type, bytes, `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`)
          }
          if (what === 'word') {
            const exported = url.searchParams.get('patch') === '1'
              ? await daily.word.exportPatched(id)
              : daily.word.export(id, url.searchParams.get('format') ?? 'docx')
            const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
            return sendFile(res, 200, exported.type, bytes, `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`)
          }
          if (what === 'excel') {
            const exported = url.searchParams.get('format') === 'csv'
              ? daily.excel.exportCsv(id, url.searchParams.get('sheet') ?? undefined)
              : url.searchParams.get('patch') === '1'
                ? await daily.excel.exportPatched(id)
                : daily.excel.exportXlsx(id)
            const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
            return sendFile(res, 200, exported.type, bytes, `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`)
          }
          if (what === 'table') {
            const exported = daily.local.exportCsv(id)
            return sendFile(res, 200, 'text/csv; charset=utf-8', Buffer.from(exported.body, 'utf8'), `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`)
          }
          if (what === 'ppt') {
            const exported = url.searchParams.get('patch') === '1'
              ? await daily.ppt.exportPatched(id)
              : daily.ppt.export(id, url.searchParams.get('format') ?? 'pptx')
            const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
            return sendFile(res, 200, exported.type, bytes, `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`)
          }
          if (what === 'flowchart') {
            const format = (url.searchParams.get('format') ?? 'svg') as never
            const exported = await daily.flowchart.export(idText, format, {
              ...(url.searchParams.get('scale') ? { scale: num(url.searchParams.get('scale')) } : {}),
              ...(url.searchParams.get('background') ? { background: url.searchParams.get('background') as never } : {}),
            })
            const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
            return sendFile(res, 200, exported.type, bytes, `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`)
          }
          if (what === 'mindmap') {
            const format = (url.searchParams.get('format') ?? 'md') as never
            const exported = await daily.mindmap.export(idText, format, {
              ...(url.searchParams.get('sheet') ? { sheetId: url.searchParams.get('sheet') as string } : {}),
              ...(url.searchParams.get('scale') ? { scale: num(url.searchParams.get('scale')) } : {}),
              ...(url.searchParams.get('background') ? { background: url.searchParams.get('background') as never } : {}),
              ...(url.searchParams.get('pageSize') ? { pageSize: url.searchParams.get('pageSize') as never } : {}),
              ...(url.searchParams.get('orientation') ? { orientation: url.searchParams.get('orientation') as never } : {}),
            })
            const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
            return sendFile(res, 200, exported.type, bytes, `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`)
          }
          if (what === 'prototype') {
            const format = (url.searchParams.get('format') ?? 'html') as never
            const exported = await daily.prototype.export(idText, format, {
              ...(url.searchParams.get('page') ? { pageId: url.searchParams.get('page') as string } : {}),
              ...(url.searchParams.get('scale') ? { scale: num(url.searchParams.get('scale')) } : {}),
              ...(url.searchParams.get('background') === 'theme' ? { background: 'theme' as const } : url.searchParams.get('background') === 'white' ? { background: 'white' as const } : {}),
              ...(url.searchParams.get('pageSize') ? { pageSize: url.searchParams.get('pageSize') as never } : {}),
              ...(url.searchParams.get('orientation') ? { orientation: url.searchParams.get('orientation') as never } : {}),
            })
            const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
            return sendFile(res, 200, exported.type, bytes, `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`)
          }
          if (what === 'pdf') {
            const { record, bytes } = await daily.pdf.bytes(id)
            // 默认作为附件下载；产物工作台的 iframe 预览用 disposition=inline 让浏览器直接展示。
            const disposition = url.searchParams.get('disposition') === 'inline' ? 'inline' : 'attachment'
            return sendFile(res, 200, 'application/pdf', Buffer.from(bytes), `${disposition}; filename*=UTF-8''${encodeURIComponent(record.name)}`)
          }
          if (what === 'image') {
            const store = await imageStore()
            const { record, bytes } = await store.bytes(idText)
            const type = imageMime(record.ext)
            const disposition = `inline; filename*=UTF-8''${encodeURIComponent(record.name)}`
            // 图片既作预览（inline）也作下载。SVG 是同源可执行文档：与缩略图一样附加禁脚本的 CSP。
            if (type === 'image/svg+xml') {
              res.writeHead(200, {
                'content-type': type,
                'cache-control': 'no-store',
                'x-content-type-options': 'nosniff',
                'content-security-policy': RESOURCE_CSP,
                'content-disposition': disposition,
              })
              res.end(Buffer.from(bytes))
              return
            }
            return sendFile(res, 200, type, Buffer.from(bytes), disposition)
          }
          send(res, 404, { error: '资源不存在' })
        } catch (error) {
          sendError(ctx, res, 400, error)
        }
      },
    }
    : null

  const mindmapAsset: WebRoute | null = daily
    ? {
      kind: 'prefix',
      path: '/api/intelligent-work/daily/mindmap/asset',
      auth: 'required',
      handler: async (req, res, peer) => {
        if (!guard(res, peer)) return
        if (req.method !== 'GET') {
          send(res, 405, { error: '不支持的方法' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://local')
        const id = url.searchParams.get('id') ?? ''
        const suffix = safeDecode(url.pathname.slice('/api/intelligent-work/daily/mindmap/asset/'.length))
        // 两种写法等价：/mindmap/asset/<name>?id= 与 /mindmap/asset?id=&name=。
        const name = suffix.replace(/^\/+/, '') || (url.searchParams.get('name') ?? '')
        try {
          const file = await daily.mindmap.assetFile(id, name)
          const bytes = await readFile(file.path)
          sendResource(res, file.type, bytes)
        } catch (error) {
          sendError(ctx, res, 404, error)
        }
      },
    }
    : null

  // 原型预览与资源：iframe 同源加载；只返回本插件生成/保存的 HTML 与图片。
  const prototypePreview: WebRoute | null = daily
    ? {
      kind: 'exact',
      path: '/api/intelligent-work/daily/prototype/preview',
      auth: 'required',
      handler: async (req, res, peer) => {
        if (!guard(res, peer)) return
        if (req.method !== 'GET') {
          send(res, 405, { error: '不支持的方法' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://local')
        try {
          const html = await daily.prototype.previewHtml(
            url.searchParams.get('id') ?? '',
            url.searchParams.get('page') ?? undefined,
          )
          // 预览页在 iframe 里同源加载：CSP 单独写，避免沿用面板的宽松策略。
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
            'content-security-policy': previewCsp(html),
          })
          res.end(Buffer.from(html, 'utf8'))
        } catch (error) {
          sendError(ctx, res, 404, error)
        }
      },
    }
    : null

  // 演示画布放映页：自包含 HTML，帧内容在请求时解析；与原型预览一样单独收紧 CSP。
  const presentationPage: WebRoute | null = daily
    ? {
      kind: 'exact',
      path: '/api/intelligent-work/daily/presentation/present',
      auth: 'required',
      handler: async (req, res, peer) => {
        if (!guard(res, peer)) return
        if (req.method !== 'GET') {
          send(res, 405, { error: '不支持的方法' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://local')
        try {
          const id = num(url.searchParams.get('id'))
          const frameId = url.searchParams.get('frame') ?? ''
          const html = await (frameId ? daily.presentation.framePreviewHtml(id, frameId) : daily.presentation.presentHtml(id))
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
            'content-security-policy': presentationCsp(html),
          })
          res.end(Buffer.from(html, 'utf8'))
        } catch (error) {
          sendError(ctx, res, 404, error)
        }
      },
    }
    : null

  const prototypeThumbnail: WebRoute | null = daily    ? {
      kind: 'exact',
      path: '/api/intelligent-work/daily/prototype/thumbnail',
      auth: 'required',
      handler: async (req, res, peer) => {
        if (!guard(res, peer)) return
        if (req.method !== 'GET') {
          send(res, 405, { error: '不支持的方法' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://local')
        try {
          const svg = await daily.prototype.thumbnailSvg(url.searchParams.get('id') ?? '')
          // SVG 直接打开时也是可执行文档：明确禁止脚本与外部资源。
          res.writeHead(200, {
            'content-type': 'image/svg+xml; charset=utf-8',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'content-security-policy': RESOURCE_CSP,
          })
          res.end(Buffer.from(svg, 'utf8'))
        } catch (error) {
          sendError(ctx, res, 404, error)
        }
      },
    }
    : null

  const prototypeAsset: WebRoute | null = daily
    ? {
      kind: 'prefix',
      path: '/api/intelligent-work/daily/prototype/asset',
      auth: 'required',
      handler: async (req, res, peer) => {
        if (!guard(res, peer)) return
        if (req.method !== 'GET') {
          send(res, 405, { error: '不支持的方法' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://local')
        const id = url.searchParams.get('id') ?? ''
        const name = safeDecode(url.pathname.slice('/api/intelligent-work/daily/prototype/asset/'.length))
        try {
          const file = await daily.prototype.assetFile(id, name)
          res.writeHead(200, {
            'content-type': file.type,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'content-security-policy': RESOURCE_CSP,
          })
          res.end(await readFile(file.path))
        } catch (error) {
          sendError(ctx, res, 404, error)
        }
      },
    }
    : null

  // 编程截图预览：只允许读取插件自己的 code-artifacts 目录，避免任意文件读取。
  const memoFile: WebRoute | null = daily
    ? {
      kind: 'prefix',
      path: '/api/intelligent-work/daily/memo-file',
      auth: 'required',
      handler: async (req, res, peer) => {
        if (!guard(res, peer)) return
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          send(res, 405, { error: '不支持的方法' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://local')
        try {
          const info = daily.memos.file(num(url.searchParams.get('id')))
          const bytes = await readFile(info.path)
          const image = info.kind === 'image' && info.mime.startsWith('image/')
          res.writeHead(200, {
            'content-type': image ? info.mime : 'application/octet-stream',
            'content-length': String(bytes.length),
            'content-disposition': `${image ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(info.name)}`,
            'cache-control': 'private, max-age=31536000, immutable',
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:",
          })
          res.end(req.method === 'HEAD' ? undefined : bytes)
        } catch (error) {
          sendError(ctx, res, 404, error)
        }
      },
    }
    : null

  const codeArtifact: WebRoute | null = daily
    ? {
      kind: 'prefix',
      path: '/api/intelligent-work/daily/code-artifact',
      auth: 'required',
      handler: (req, res, peer) => {
        if (!guard(res, peer)) return
        if (req.method !== 'GET') {
          send(res, 405, { error: '不支持的方法' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://local')
        const raw = url.searchParams.get('path') ?? ''
        void (async () => {
          try {
            const root = await realpath(join(pluginRoot(), 'code-artifacts'))
            const target = await realpath(raw)
            const inside = target === root || target.startsWith(root.endsWith(sep) ? root : root + sep)
            if (!inside) throw new Error('只能读取编程产物目录里的文件')
            const extension = (target.split('.').pop() || '').toLowerCase()
            const type = extension === 'png'
              ? 'image/png'
              : extension === 'jpg' || extension === 'jpeg'
                ? 'image/jpeg'
                : extension === 'webp'
                  ? 'image/webp'
                  : ''
            if (!type) throw new Error('只支持预览图片产物')
            // realpath 只证明路径落在目录内：同卷硬链接会指向目录外的同一 inode，
            // 因此再核一次 lstat 与打开句柄的 dev/ino，并要求目标不是链接文件。
            const handle = await open(target, 'r')
            let bytes: Buffer
            try {
              const opened = await handle.stat()
              const linked = await lstat(target)
              if (!opened.isFile() || opened.dev !== linked.dev || opened.ino !== linked.ino) {
                throw new Error('编程产物文件在校验期间发生变化')
              }
              if (linked.nlink > 1) throw new Error('只能读取未建立硬链接的文件')
              bytes = await handle.readFile()
            } finally {
              await handle.close()
            }
            sendFile(res, 200, type, bytes, `inline; filename*=UTF-8''${encodeURIComponent(target.split(/[\\/]/).pop() || 'image')}`)
          } catch (error) {
            sendError(ctx, res, 400, error)
          }
        })()
      },
    }
    : null

  const flowchartAsset: WebRoute | null = daily
    ? {
      kind: 'prefix',
      path: '/api/intelligent-work/daily/flowchart/asset',
      auth: 'required',
      handler: async (req, res, peer) => {
        if (!guard(res, peer)) return
        if (req.method !== 'GET') {
          send(res, 405, { error: '不支持的方法' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://local')
        const id = url.searchParams.get('id') ?? ''
        const name = safeDecode(url.pathname.slice('/api/intelligent-work/daily/flowchart/asset/'.length))
        try {
          const file = await daily.flowchart.assetFile(id, name)
          const bytes = await readFile(file.path)
          sendResource(res, file.type, bytes)
        } catch (error) {
          sendError(ctx, res, 404, error)
        }
      },
    }
    : null

  const api: WebRoute = {
    kind: 'prefix',
    path: '/api/intelligent-work',
    auth: 'required',
    handler: async (req, res, peer) => {
      const reply = (status: number, body: unknown): void => { send(res, status, body) }
      try {
        if (!guard(res, peer)) return
        const url = new URL(req.url ?? '/', 'http://local')
        const action = url.pathname.slice('/api/intelligent-work'.length).replace(/^\/+/, '')
        if (req.method === 'GET') {
          if (daily && action.startsWith('daily/')) {
            return reply(200, await dailyAction(daily, 'GET', action.slice('daily/'.length), {}, url.searchParams))
          }
          if (meeting && action.startsWith('meeting/')) {
            try {
              return reply(200, await meetingAction(meeting, 'GET', action.slice('meeting/'.length), {}))
            } catch (error) {
              const shaped = meetingErrorBody(error)
              return reply(shaped.status, shaped.body)
            }
          }
          if (meetingAssistant && action.startsWith('minutes/')) {
            try {
              return reply(200, assistantAction(meetingAssistant, 'GET', action, {}))
            } catch (error) {
              const shaped = meetingErrorBody(error)
              return reply(shaped.status, shaped.body)
            }
          }
          if (feishu && action.startsWith('feishu/')) {
            try {
              return reply(200, await feishuAction(feishu, 'GET', action.slice('feishu/'.length), {}, url.searchParams))
            } catch (error) {
              const shaped = feishuErrorBody(error)
              return reply(shaped.status, shaped.body)
            }
          }
          if (action === '' || action === 'state') return reply(200, await service.state(scopeParam(url.searchParams.get('scope')), num(url.searchParams.get('days'))))
          if (action === 'models') return reply(200, await service.models())
          if (action === 'analysis') return reply(200, await service.analysis(scopeParam(url.searchParams.get('scope')), num(url.searchParams.get('days'))))
          if (action === 'hotspot') {
            return reply(200, await service.hotspotDetail('hotspot', url.searchParams.get('name') ?? '', num(url.searchParams.get('days'))))
          }
          if (action === 'items') {
            return reply(200, await service.listItems(scopeParam(url.searchParams.get('scope')), {
              limit: url.searchParams.get('limit'),
              offset: url.searchParams.get('offset'),
              search: url.searchParams.get('search'),
              sourceId: url.searchParams.get('sourceId'),
              runId: url.searchParams.get('runId'),
            }))
          }
          if (action === 'reports') return reply(200, service.listReports(scopeParam(url.searchParams.get('scope'))))
          if (action === 'report') {
            const report = service.getReport(num(url.searchParams.get('id')))
            return reply(200, report)
          }
          if (action === 'export') {
            const exported = service.exportData(scopeParam(url.searchParams.get('scope')), url.searchParams.get('format') ?? 'csv')
            return sendFile(res, 200, exported.type, exported.body, `attachment; filename="${exported.filename}"`)
          }
          if (intel) {
            if (action === 'intel/status') return reply(200, intel.status())
            if (action === 'intel/digest') return reply(200, intel.digest())
            if (action === 'intel/favorites') return reply(200, intel.favorites())
            if (action === 'intel/feed') {
              return reply(200, intel.feed({
                q: url.searchParams.get('q') ?? undefined,
                platform: url.searchParams.get('platform') ?? undefined,
                tag: url.searchParams.get('tag') ?? undefined,
                days: url.searchParams.get('days') ?? undefined,
                minLikes: url.searchParams.get('minLikes') ?? undefined,
                sort: url.searchParams.get('sort') ?? undefined,
                favoritesOnly: url.searchParams.get('favoritesOnly') ?? undefined,
                offset: url.searchParams.get('offset') ?? undefined,
                limit: url.searchParams.get('limit') ?? undefined,
              }))
            }
            if (action === 'intel/creators') {
              return reply(200, intel.creators({
                q: url.searchParams.get('q') ?? undefined,
                platform: url.searchParams.get('platform') ?? undefined,
                sort: url.searchParams.get('sort') ?? undefined,
                favoritesOnly: url.searchParams.get('favoritesOnly') ?? undefined,
                page: url.searchParams.get('page') ?? undefined,
                pageSize: url.searchParams.get('pageSize') ?? undefined,
              }))
            }
          }
          if (corpus && action === 'corpus/status') return reply(200, corpus.status())
          if (prospect && action === 'prospect/state') return reply(200, prospect.state())
          if (analyses && action === 'fde/analyses') return reply(200, analyses.list('fde'))
          if (analyses && action === 'consulting/analyses') return reply(200, analyses.list('consulting'))
          if (analyses && (action === 'fde/analysis' || action === 'consulting/analysis')) {
            return reply(200, analyses.detail(num(url.searchParams.get('id'))))
          }
          return reply(404, { error: '接口不存在' })
        }
        if (req.method !== 'POST') {
          reply(405, { error: '不支持的方法' })
          return
        }
        if (daily && action === 'daily/excel/import-upload') {
          const bytes = await readRawBody(req, 20 * 1024 * 1024)
          const filename = url.searchParams.get('filename') ?? ''
          if (/\.csv$/i.test(filename)) {
            return reply(200, await daily.excel.importCsv({
              bytes,
              filename,
              title: url.searchParams.get('title') ?? '',
            }))
          }
          return reply(200, await daily.excel.importXlsx({
            bytes,
            filename,
            title: url.searchParams.get('title') ?? '',
          }))
        }
        // 文档模型里可能内嵌图片（base64），PPT / Word 的写入动作要放宽到与图片上限匹配的大小。
  const largeBody = action === 'daily/mindmap/import' || action === 'daily/prototype/replace' || action === 'daily/prototype/import-package'
    || action === 'media/transcribe' || action === 'daily/image/save'
    ? 70 * 1024 * 1024
          : action === 'daily/memos/attachment/add'
            // 10MB 附件 base64 约 13.4MB，留出 JSON 包装与文件名余量。
            ? 16 * 1024 * 1024
            : action === 'daily/mindmap/image'
              // 5MB 图片的 base64 约 6.7MB，留出 JSON 包装余量。
              ? 8 * 1024 * 1024
              : action === 'daily/ppt/slide/update' || action === 'daily/ppt/import' || action === 'daily/word/block/insert' || action === 'daily/word/block/update'
                ? 32 * 1024 * 1024
                : MAX_BODY
        const body = await readBody(req, largeBody)
        // 会议录音转写：音频以 base64 随 JSON 送入，上限与附件一致。
        if (action === 'media/transcribe') {
          const audio = typeof body.audio === 'string' ? body.audio : ''
          if (!audio) return reply(400, { error: '缺少录音内容：请先录音或上传音频' })
          let bytes: Buffer
          try {
            bytes = Buffer.from(audio, 'base64')
          } catch {
            return reply(400, { error: '录音内容不是合法的 base64' })
          }
          if (!bytes.length) return reply(400, { error: '录音为空' })
          if (bytes.length > 16 * 1024 * 1024) return reply(413, { error: '录音超过 16MB 上限：请分段转写' })
          const filename = typeof body.filename === 'string' && body.filename.trim() ? body.filename.trim().slice(0, 120) : 'meeting-recording.webm'
          try {
            const text = await readMediaText(ctx, { name: filename, bytes, kind: 'audio' })
            return reply(200, { text })
          } catch (error) {
            return reply(502, { error: error instanceof Error ? error.message : String(error) })
          }
        }
        if (daily && (action === 'daily/workspace/list' || action === 'daily/workspace/read')) {
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
          const workspace = ctx.get('workspaceFiles') as WorkspaceFilesLike | undefined
          const scope = sessionId && workspace ? await workspace.scopeOf(sessionId) : undefined
          if (!scope || !workspace) return reply(400, { error: '会话工作区不可用' })
          const target = typeof body.path === 'string' ? body.path : ''
          if (action === 'daily/workspace/list') {
            if (!workspace.list) return reply(400, { error: '会话工作区不支持目录读取' })
            const listing = await workspace.list(scope, target, AbortSignal.timeout(8000))
            return reply(200, { path: listing.path, entries: listing.entries, truncated: listing.truncated })
          }
          if (!workspace.read) return reply(400, { error: '会话工作区不支持文件读取' })
          const offset = Math.max(1, Math.floor(Number(body.offset) || 1))
          const limit = Math.min(400, Math.max(1, Math.floor(Number(body.limit) || 400)))
          const page = await workspace.read(scope, target, { offset, limit }, AbortSignal.timeout(8000))
          return reply(200, { path: target, text: page.text, lines: page.lines, eof: page.eof, bytes: page.bytes })
        }
        if (daily && action === 'daily/export-to-workspace') {
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
          const workspace = ctx.get('workspaceFiles') as WorkspaceFilesLike | undefined
          const scope = sessionId && workspace ? await workspace.scopeOf(sessionId) : undefined
          if (!scope || !scope.workspaceRoot) return reply(400, { error: '会话工作区不可用' })
          const what = body.what === 'word' ? 'word' : body.what === 'excel' ? 'excel' : body.what === 'ppt' ? 'ppt'
            : body.what === 'pdf' ? 'pdf' : body.what === 'mindmap' ? 'mindmap' : body.what === 'flowchart' ? 'flowchart'
              : body.what === 'prototype' ? 'prototype' : body.what === 'image' ? 'image' : ''
          if (!what) return reply(400, { error: '不支持的导出类型' })
          const id = numeric(body.id)
          const idText = typeof body.id === 'string' ? body.id : String(id)
          let exported: { filename: string; type: string; body: string | Uint8Array }
          if (what === 'word') exported = daily.word.export(id, 'docx')
          else if (what === 'excel') exported = daily.excel.exportXlsx(id)
          else if (what === 'ppt') exported = daily.ppt.export(id, 'pptx')
          else if (what === 'pdf') {
            const { record, bytes } = await daily.pdf.bytes(id)
            exported = { filename: record.name, type: 'application/pdf', body: bytes }
          } else if (what === 'mindmap') exported = await daily.mindmap.export(idText, 'xmind')
          else if (what === 'flowchart') exported = await daily.flowchart.export(idText, 'html')
          else if (what === 'prototype') exported = await daily.prototype.export(idText, 'html')
          else {
            const { record, bytes } = await (await imageStore()).bytes(idText)
            exported = { filename: record.name, type: imageMime(record.ext), body: bytes }
          }
          const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
          const directory = join(scope.workspaceRoot, 'ai-docs')
          await mkdir(directory, { recursive: true })
          const name = `${what}-${idText}-${basename(exported.filename).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')}`
          await writeFile(join(directory, name), bytes, { mode: 0o600 })
          return reply(200, { path: `ai-docs/${name}`, name, bytes: bytes.length })
        }
        if (daily && action === 'daily/import-workspace') {
          // Agent 生成的文件在工作区里：按扩展名读入对应工具，返回可直接打开的项目。
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
          const workspace = ctx.get('workspaceFiles') as WorkspaceFilesLike | undefined
          const scope = sessionId && workspace ? await workspace.scopeOf(sessionId) : undefined
          if (!scope || !scope.workspaceRoot) return reply(400, { error: '会话工作区不可用' })
          const rawPath = typeof body.path === 'string' ? body.path.trim() : ''
          if (!rawPath) return reply(400, { error: '缺少文件路径' })
          const root = await realpath(scope.workspaceRoot)
          // 面板传来的路径可能是工作区相对路径（如 ai-docs/a.docx），也可能是绝对路径
          // （dsh-resource://file/session/<id>/<absolute path> 与工具栏 absolutePath）；两者都按工作区根校验。
          const candidate = isAbsolutePath(rawPath) ? rawPath : join(root, rawPath.replace(/^[/\\]+/, ''))
          const target = await realpath(candidate).catch(() => '')
          // 逐段比较，避免子串式前缀误判（/ws 与 /ws-other）。
          const normalized = process.platform === 'win32' ? target.toLowerCase() : target
          const base = process.platform === 'win32' ? root.toLowerCase() : root
          if (!target || (normalized !== base.replace(/[\\/]+$/, '') && !normalized.startsWith(base.replace(/[\\/]+$/, '') + sep))) {
            return reply(400, { error: '文件不在会话工作区内' })
          }
          const info = await stat(target).catch(() => null)
          if (!info?.isFile()) return reply(400, { error: '文件不存在或不是普通文件' })
          if (info.size > MAX_WORKSPACE_IMPORT) {
            return reply(400, { error: `文件超过 ${String(MAX_WORKSPACE_IMPORT / 1024 / 1024)}MB 导入上限，请先拆分或压缩` })
          }
          const extension = extname(target).toLowerCase().replace('.', '')
          const title = basename(target, extname(target)).slice(0, 200)
          const bytes = await readFile(target)
          const kind = workspaceImportKind(extension)
          if (!kind) {
            // PPT 旧版二进制格式需要专用解析器：如实拒绝并建议另存为 .pptx；其它类型提示可支持的格式。
            const suffix = extension ? '.' + extension : '无扩展名'
            if (extension === 'ppt') {
              throw new Error('暂不能在 AI PPT 中打开 .ppt：请用「Office 原生预览」，或将 PPT 另存为 .pptx 后再导入')
            }
            throw new Error(`暂不支持在 AI 编辑器中打开 ${suffix}：支持 Word（.md/.markdown/.txt/.html/.htm/.docx/.pdf）、Excel（.xlsx/.xls/.csv）、PPT（.pptx/.json）`)
          }
          const digest = digestOfBytes(bytes)
          const existing = await existingWorkspaceDocument(daily, kind, target)
          if (existing !== null) {
            if (existing.digest === digest) {
              // 文件没变：直接打开上次导入的 AI 文档继续编辑，不新建。
              const doc = workspaceDocumentOf(daily, kind, existing.docId)
              if (doc !== null) return reply(200, { what: kind, doc, reused: true, updated: false })
            } else {
              // 文件内容变了：在原文档上重新导入（保留文档 id），再更新登记。
              try {
                const doc = await reimportWorkspaceDocument(daily, kind, existing.docId, extension, {
                  bytes, title, raw: bytes.toString('utf8'), filename: basename(target),
                })
                await recordWorkspaceImport(kind, target, existing.docId, digest).catch((error: unknown) => {
                  ctx.logger.warn(`记录工作区导入来源失败：${error instanceof Error ? error.message : String(error)}`)
                })
                return reply(200, { what: kind, doc, reused: true, updated: true })
              } catch (error) {
                // 原文档已不存在（被删除）时清掉过期登记，走新建。
                if (workspaceDocumentOf(daily, kind, existing.docId) === null) {
                  await removeWorkspaceImport(kind, target).catch(() => undefined)
                } else {
                  throw error
                }
              }
            }
          }
          const doc = await createWorkspaceDocument(daily, kind, extension, {
            bytes, title, raw: bytes.toString('utf8'), filename: basename(target),
          })
          const id = workspaceDocumentId(kind, doc)
          if (id > 0) {
            await recordWorkspaceImport(kind, target, id, digest).catch((error: unknown) => {
              ctx.logger.warn(`记录工作区导入来源失败：${error instanceof Error ? error.message : String(error)}`)
            })
          }
          return reply(200, { what: kind, doc, reused: false, updated: false })
        }
        if (daily && action === 'daily/sync-asset') {
          // 导出当前文档到会话工作区，再交给平台的数字资产上传接口（设备绑定时才可用）。
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
          const workspace = ctx.get('workspaceFiles') as WorkspaceFilesLike | undefined
          const scope = sessionId && workspace ? await workspace.scopeOf(sessionId) : undefined
          if (!scope || !scope.workspaceRoot) return reply(400, { error: '会话工作区不可用' })
          const platformAssets = ctx.get('awbotdshPlatformAssets') as { upload(input: { path: string; filename?: string; name?: string; type?: string }): Promise<{ id: number; url: string }> } | undefined
          if (!platformAssets) return reply(400, { error: '数字资产服务不可用：请在插件管理中启用 awbotdsh-api-link' })
          const what = body.what === 'word' ? 'word' : body.what === 'excel' ? 'excel' : 'ppt'
          const id = numeric(body.id)
          const exported = what === 'word'
            ? daily.word.export(id, 'docx')
            : what === 'excel'
              ? daily.excel.exportXlsx(id)
              : daily.ppt.export(id, 'pptx')
          const bytes = typeof exported.body === 'string' ? Buffer.from(exported.body, 'utf8') : Buffer.from(exported.body)
          const directory = join(scope.workspaceRoot, 'ai-docs')
          await mkdir(directory, { recursive: true })
          const name = `${what}-${id}-${basename(exported.filename).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')}`
          const target = join(directory, name)
          await writeFile(target, bytes, { mode: 0o600 })
          const uploaded = await platformAssets.upload({ path: target, filename: name, type: 'file' })
          return reply(200, { path: `ai-docs/${name}`, name, bytes: bytes.length, assetId: uploaded.id, url: uploaded.url })
        }
        if (meeting && action.startsWith('meeting/')) {
          try {
            return reply(200, await meetingAction(meeting, 'POST', action.slice('meeting/'.length), body))
          } catch (error) {
            const shaped = meetingErrorBody(error)
            return reply(shaped.status, shaped.body)
          }
        }
        if (meetingAssistant && action.startsWith('minutes/')) {
          try {            // Word 导出返回字节，其余动作返回 JSON。
            if (action === 'minutes/export') {
              const exported = meetingAssistant.exportWord(body.id)
              res.writeHead(200, {
                'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
                'cache-control': 'no-store',
              })
              res.end(exported.bytes)
              return
            }
            return reply(200, await assistantAction(meetingAssistant, 'POST', action, body))
          } catch (error) {
            const shaped = meetingErrorBody(error)
            return reply(shaped.status, shaped.body)
          }
        }
        if (feishu && action.startsWith('feishu/')) {
          try {
            return reply(200, await feishuAction(feishu, 'POST', action.slice('feishu/'.length), body, url.searchParams, feishuProducts))
          } catch (error) {
            const shaped = feishuErrorBody(error)
            return reply(shaped.status, shaped.body)
          }
        }
        if (action.startsWith('asset/')) {
          // AI 分析入口：提示词 + 素材走模型；其余仍是确定性计算。
          if (action === 'asset/assist') {
            if (!assetAssist) return reply(503, { error: '资产 AI 分析暂不可用：模型网关未就绪' })
            return reply(200, await assetAssist.assist(body))
          }
          return reply(200, await assetAction(action.slice('asset/'.length), body))
        }
        if (daily && action.startsWith('daily/')) {
          return reply(200, await dailyAction(daily, 'POST', action.slice('daily/'.length), body, url.searchParams))
        }
        const scope = scopeParam(typeof body.scope === 'string' ? body.scope : url.searchParams.get('scope'))
        if (mail && action === 'mail') return reply(200, await mailAction(mail, typeof body.mailAction === 'string' ? body.mailAction : '', body))
        if (action === 'settings') return reply(200, await service.updateSettings(body))
        if (action === 'source/save') return reply(200, await service.saveSource(body))
        if (action === 'source/remove') return reply(200, await service.removeSource(scope, numeric(body.id)))
        if (action === 'subscription/save') return reply(200, await service.saveSubscription(body))
        if (action === 'subscription/toggle') {
          return reply(200, await service.toggleSubscription(scope, numeric(body.id), body.enabled === true))
        }
        if (action === 'subscription/remove') return reply(200, await service.removeSubscription(scope, numeric(body.id)))
        if (action === 'collect') {
          const result = await service.collectNow(scope, numeric(body.sourceId) || undefined, numeric(body.subscriptionId) || undefined)
          // 采集即入共享队列（只入本机收件箱；是否上传由回流开关决定）
          if (corpus) void corpus.contribute(scope).catch(() => undefined)
          return reply(200, result)
        }
        if (action === 'import') {
          const result = await service.importText(scope, body)
          if (corpus) void corpus.contribute(scope).catch(() => undefined)
          return reply(200, result)
        }
        if (action === 'import-url') {
          const result = await service.importUrl(scope, body)
          if (corpus) void corpus.contribute(scope).catch(() => undefined)
          return reply(200, result)
        }
        if (action === 'report/generate') return reply(200, await service.generateReport(scope, body))
        // 时尚趋势分析 AI 研判：统一基于用户自采/导入的商品数据与主动发起的模型调用。
        if (action === 'trend/research') return reply(200, await service.trend.research(body))
        if (action === 'trend/vision-analysis') return reply(200, await service.trend.visionAnalysis(body))
        if (action === 'trend/brand-analysis') return reply(200, await service.trend.brandAnalysis(body))
        if (action === 'trend/report-analysis') return reply(200, await service.trend.reportAnalysis(body))
        if (action === 'trend/report-compare') return reply(200, await service.trend.reportCompare(body))
        if (action === 'trend/derive') return reply(200, await service.trend.derive(body))
        if (action === 'trend/display-plan') return reply(200, await service.trend.displayPlan(body))
        if (action === 'trend/write-back') return reply(200, await service.trend.writeBack(body))
        if (intel && action === 'intel/favorite') {
          const kind = body.kind === 'creator' ? 'creator' : 'content'
          const id = typeof body.id === 'string' || typeof body.id === 'number' ? String(body.id) : ''
          return reply(200, await intel.toggleFavorite(kind, id, body.favorite === true))
        }
        if (corpus && (action === 'corpus/contribute' || action === 'corpus/sync')) {
          const raw = typeof body.scope === 'string' ? body.scope : url.searchParams.get('scope')
          const target: CorpusScope = raw === 'trend' ? 'trend' : 'hotspot'
          return reply(200, action === 'corpus/contribute' ? await corpus.contribute(target) : await corpus.sync(target))
        }
        if (prospect && action === 'prospect/mine') return reply(200, await prospect.mine(body))
        if (prospect && action === 'prospect/save') return reply(200, await prospect.save(body))
        if (prospect && action === 'prospect/score') return reply(200, await prospect.score(body))
        if (prospect && action === 'prospect/outreach') return reply(200, await prospect.outreach(body))
        if (prospect && action === 'prospect/update') return reply(200, await prospect.update(body))
        if (prospect && action === 'prospect/remove') return reply(200, await prospect.remove(body))
        if (analyses && action === 'fde/analyze') return reply(200, await analyses.fdeAnalyze(body))
        if (analyses && action === 'consulting/analyze') return reply(200, await analyses.consultingAnalyze(body))
        if (analyses && (action === 'fde/remove' || action === 'consulting/remove')) {
          return reply(200, await analyses.remove(numeric(body.id)))
        }
        return reply(404, { error: '接口不存在' })
      } catch (error) {
        if (isP2PError(error)) {
          reply(400, { error: `${error.message} ${error.guidance('zh')}`, code: error.code })
          return
        }
        const text = errorText(error)
        if (text === null) ctx.logger.warn(`智慧分析请求失败：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
        reply(400, { error: text ?? GENERIC_ERROR })
      }
    },
  }

  const routes: WebRoute[] = [
    { kind: 'exact', path: '/intelligent-work', auth: 'required', handler: panel },
    { kind: 'exact', path: '/intelligent-work/daily', auth: 'required', handler: panel },
    ...statics,
    ...download ? [download] : [],
    ...mindmapAsset ? [mindmapAsset] : [],
    ...flowchartAsset ? [flowchartAsset] : [],
    ...prototypePreview ? [prototypePreview] : [],
    ...presentationPage ? [presentationPage] : [],
    ...prototypeThumbnail ? [prototypeThumbnail] : [],
    ...prototypeAsset ? [prototypeAsset] : [],
    ...memoFile ? [memoFile] : [],
    ...codeArtifact ? [codeArtifact] : [],
    api,
  ]
  for (const route of routes) ctx.effect(() => ctx.webServer.register(route))
  if (meeting) registerMeetingGuestRoutes(ctx, meeting)
}
