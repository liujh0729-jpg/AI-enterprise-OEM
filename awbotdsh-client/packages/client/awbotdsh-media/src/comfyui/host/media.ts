import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { httpFetch, readBytes, writeNewFile } from './io.js'

const videoTypes: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime' }
const imageTypes: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' }

/** A ComfyUI output descriptor: the filename/subfolder/type triple plus the producing node. */
export interface OutputFile {
  filename?: string
  subfolder?: string
  type?: string
  nodeId?: string | number | undefined
  [key: string]: unknown
}

const extensionOf = (file: OutputFile | undefined): string => String(file?.filename || '').split('.').at(-1)?.toLowerCase() ?? ''
export const videoMime = (file: OutputFile | undefined): string | undefined => videoTypes[extensionOf(file)]
const mediaMime = (file: OutputFile | undefined): string | undefined => videoMime(file) || imageTypes[extensionOf(file)]

export function outputVideos(outputs: Record<string, Record<string, unknown>> = {}): OutputFile[] {
  return Object.entries(outputs).flatMap(([nodeId, output]) =>
    (['videos', 'gifs', 'images'] as const).flatMap(key => Array.isArray(output?.[key]) ? output[key] as OutputFile[] : [])
      .filter(file => videoMime(file)) .map(file => ({ ...file, nodeId })))
}
// Compare the executed prompt, never the user's possibly edited current graph.
// Standard PreviewImage and SaveImage encode the same IMAGE input as PNG, but
// their filenames, metadata and compression differ. Unknown nodes stay visible.
export function outputImages(history: Record<string, any> | undefined, nodeId?: string): OutputFile[] {
  const outputs = history?.outputs || {}, prompt = history?.prompt?.[2] || {}
  const byNode = new Map<string, OutputFile[]>(Object.entries(outputs).map(([id, output]) => {
    const record = output as { images?: OutputFile[] }
    return [id, (Array.isArray(record?.images) ? record.images : []).filter(file => !videoMime(file)).map(file => ({ ...file, nodeId: id }))]
  }))
  const source = (id: string): string | null => {
    const link = (prompt as Record<string, { inputs?: { images?: unknown } }>)[id]?.inputs?.images
    return Array.isArray(link) && link.length === 2 && ['string', 'number'].includes(typeof link[0])
      && String(link[0]) && Number.isInteger(link[1]) && (link[1] as number) >= 0 ? JSON.stringify([String(link[0]), link[1]]) : null
  }
  const standardFiles = (files: OutputFile[], type: string): boolean => files.length > 0 && files.every(file => file.type === type && /\.png$/i.test(String(file.filename)))
  const saved = [...byNode].filter(([id, files]) => (prompt as Record<string, { class_type?: string }>)[id]?.class_type === 'SaveImage'
    && source(id) && standardFiles(files, 'output'))
  const replacements = new Map<string, OutputFile[]>()
  for (const [id, files] of byNode) {
    if ((prompt as Record<string, { class_type?: string }>)[id]?.class_type !== 'PreviewImage' || !source(id) || !standardFiles(files, 'temp')) continue
    const match = saved.find(([saveId, saveFiles]) => source(saveId) === source(id) && saveFiles.length === files.length)
    if (match) replacements.set(id, match[1])
  }
  // Explicit preview reads resolve to the matching saved batch as well, so an
  // AI inspection cannot add the same image again under its temporary filename.
  if (nodeId !== undefined) return replacements.get(String(nodeId)) || byNode.get(String(nodeId)) || []
  return [...byNode].flatMap(([id, files]) => replacements.has(id) ? [] : files)
}

/** A descriptor checked for path traversal and a known media type. */
export interface MediaDescriptor extends OutputFile {
  filename: string
  subfolder: string
  type: string
  sessionId?: string | undefined
  server?: string | undefined
  kind?: string | undefined
  promptId?: string | undefined
  /** When the URL ticket stops working; a URL can sit in history and logs, so it must not last. */
  expiresAt?: number | undefined
}

/**
 * How long a media URL stays readable. The ticket still travels in the query because `<img>` /
 * `<video>` cannot attach a header, but it is not the master token: it names one output file of one
 * session, and it dies. Task results re-sign their URLs on every publish, so fresh URLs keep coming.
 */
export const MEDIA_TICKET_TTL_MS = 60 * 60 * 1000

export function validateFile(file: MediaDescriptor): void {
  if (!mediaMime(file) || typeof file.filename !== 'string' || /[\\/\x00-\x1f]/.test(file.filename)
    || typeof file.subfolder !== 'string' || /[\x00-\x1f]/.test(file.subfolder)
    || file.subfolder.split(/[\\/]/).some(part => part === '..') || /^[\\/]|^[A-Za-z]:/.test(file.subfolder)
    || !['output', 'temp', 'input'].includes(file.type)) throw new Error('无效的 ComfyUI 视频文件')
}

/** The runtime facts VideoMedia reads: the ComfyUI origin it proxies to. */
interface MediaRuntime { url: string }

export interface DescribeInput extends OutputFile { promptId?: string }

export class VideoMedia {
  runtime: MediaRuntime
  key?: Buffer

  constructor(runtime: MediaRuntime) { this.runtime = runtime }
  async start(keyFile: string): Promise<this> {
    // 0600 and exclusive: an existing key is the same installation's key, a new one is minted once.
    await writeNewFile(keyFile, randomBytes(32)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    this.key = await readBytes(keyFile)
    if (this.key.length !== 32) throw new Error('ComfyUI 视频播放密钥无效')
    return this
  }
  sign(value: string): Buffer { return createHmac('sha256', this.key as Buffer).update(value).digest() }
  describe(file: DescribeInput, promptId: string, sessionId: string): MediaDescriptor & { url: string } {
    const descriptor: MediaDescriptor = { kind: videoMime(file) ? 'dsh-comfyui-web.video' : 'dsh-comfyui-web.image', promptId, nodeId: file.nodeId,
      filename: String(file.filename), subfolder: file.subfolder || '', type: file.type || 'output' }
    validateFile(descriptor)
    const data = Buffer.from(JSON.stringify({ ...descriptor, sessionId, server: this.runtime.url,
      expiresAt: Date.now() + MEDIA_TICKET_TTL_MS })).toString('base64url');
    return { ...descriptor, url: '/dsh-comfyui/media?ticket=' + data + '.' + this.sign(data).toString('base64url') }
  }
  verify(ticket: unknown): MediaDescriptor {
    if (typeof ticket !== 'string' || ticket.length > 8192) throw new Error('无效的视频播放链接')
    const [data, signature, extra] = ticket.split('.')
    const bytes = Buffer.from(signature || '', 'base64url')
    if (extra || bytes.length !== 32 || !timingSafeEqual(this.sign(data || ''), bytes)) throw new Error('视频播放链接校验失败')
    const file = JSON.parse(Buffer.from(data || '', 'base64url').toString()) as MediaDescriptor
    validateFile(file)
    if (!file.sessionId || file.server !== this.runtime.url) throw new Error('视频不属于当前 ComfyUI 连接')
    if (!(typeof file.expiresAt === 'number' && file.expiresAt > Date.now())) throw new Error('视频播放链接已过期')
    return file
  }
  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!['GET', 'HEAD'].includes(req.method ?? '')) { res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return }
    if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)) {
      res.writeHead(403); res.end(); return
    }
    let file: MediaDescriptor
    try { file = this.verify(new URL(req.url ?? '/', 'http://localhost').searchParams.get('ticket')) }
    catch { res.writeHead(403); res.end(); return }
    const range = req.headers.range
    if (range && !/^bytes=(\d+-\d*|-\d+)$/.test(range)) { res.writeHead(416); res.end(); return }
    const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder, type: file.type })
    const controller = new AbortController()
    const closed = (): void => { if (!res.writableEnded) controller.abort() }
    res.on('close', closed)
    const timer = setTimeout(() => controller.abort(new Error('视频读取超时')), 20000)
    try {
      const upstream = await httpFetch(this.runtime.url + '/view?' + query, { method: req.method ?? 'GET',
        headers: range ? { Range: range } : {}, signal: controller.signal })
      clearTimeout(timer)
      if (![200, 206].includes(upstream.status)) { await upstream.body?.cancel(); res.writeHead(upstream.status); res.end(); return }
      const mime = mediaMime(file) ?? 'application/octet-stream'
      const type = upstream.headers.get('content-type')?.split(';')[0]
      if (type && !type.startsWith(mime.split('/')[0] + '/') && type !== 'application/octet-stream') {
        await upstream.body?.cancel(); res.writeHead(415); res.end(); return
      }
      const headers: Record<string, string> = { 'Content-Type': mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
      for (const name of ['content-length', 'content-range', 'accept-ranges']) {
        const value = upstream.headers.get(name); if (value) headers[name] = value
      }
      res.writeHead(upstream.status, headers)
      if (req.method === 'HEAD' || !upstream.body) res.end()
      else await pipeline(Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream), res)
    } finally { clearTimeout(timer); res.off('close', closed) }
  }
}
