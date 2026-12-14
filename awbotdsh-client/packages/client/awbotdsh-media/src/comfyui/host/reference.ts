import { randomUUID } from 'node:crypto'
import type { UploadRuntime } from './contracts.js'
import { httpFetch } from './io.js'

/** One attached reference image as the session log records it. */
interface AttachmentLike {
  attachmentId: string
  mediaType: string
  [key: string]: unknown
}

interface ReferenceMessage {
  role: string
  content?: Array<{ type: string; attachment?: AttachmentLike }>
}

interface ReferenceSession { deriveMessages(): ReferenceMessage[] }

export function referenceImages(session: ReferenceSession): AttachmentLike[] {
  const found = new Map<string, AttachmentLike>()
  for (const message of session.deriveMessages()) {
    if (message.role !== 'user') continue
    for (const part of message.content || []) if (part.type === 'image' && part.attachment) {
      found.delete(part.attachment.attachmentId)
      found.set(part.attachment.attachmentId, part.attachment)
    }
  }
  return [...found.values()].reverse()
}
const UPLOAD_MIME = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
/** The cheap refusals, apart from the upload so a doomed call never claims the canvas write
 *  lease: an attachment that cannot be an image should fail before it locks the graph. */
export function assertUploadable(mediaType: string, bytes: Buffer | Uint8Array): void {
  if (!UPLOAD_MIME.includes(mediaType)) throw new Error('只支持 PNG、JPEG、WebP、GIF 参考图')
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('参考图需要在 1 字节到 20 MB 之间')
}

interface MultipartInput { filename: string; mime: string; bytes: Buffer | Uint8Array; fields: Record<string, string> }

// The multipart body is assembled by hand, and neither `FormData` nor `Blob` is touched.
// Measured on this machine: another plugin in the same process replaces `globalThis.fetch` with
// its own bundled undici (`@opencode2dsh/dsh-plugin` installer: `globalThis.fetch = moduleFetch`),
// while `globalThis.FormData` stays Node's. A Request whose body is a FormData from a *different*
// implementation than the fetch that sends it loses its boundary and is sent as
// `content-type: text/plain;charset=UTF-8`; ComfyUI's `image_upload()` then sees no `image` field
// and answers a bare 400 with an empty body — which is exactly what every reference-image upload
// on this box did, in both the dataBase64 and the attachment path, while the same bytes through a
// matched pair returned 200. Owning the bytes makes the call independent of whatever the process
// globals have been edited into.
const multipartBody = ({ filename, mime, bytes, fields }: MultipartInput): { boundary: string; body: Buffer } => {
  const boundary = '----dshComfyBoundary' + randomUUID().replace(/-/g, '')
  const head = (text: string): Buffer => Buffer.from(text, 'utf8')
  const parts: Buffer[] = []
  for (const [name, value] of Object.entries(fields)) {
    parts.push(head(`--${boundary}\r\ncontent-disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  }
  parts.push(head(`--${boundary}\r\ncontent-disposition: form-data; name="image"; filename="${filename}"\r\ncontent-type: ${mime}\r\n\r\n`))
  parts.push(Buffer.from(bytes))
  parts.push(head(`\r\n--${boundary}--\r\n`))
  return { boundary, body: Buffer.concat(parts) }
}

/** Arguments uploadImage accepts from either the dsh attachment path or a standalone MCP client. */
export interface UploadImageArgs {
  sessionId: string
  clientId?: string
  nodeId?: string
  widget?: string
  mediaType: string
  bytes?: Buffer | Uint8Array
  dataBase64?: string
}

export async function uploadImage(runtime: UploadRuntime, args: UploadImageArgs, signal?: AbortSignal): Promise<Record<string, unknown>> {
  if (args.nodeId) {
    const data = await runtime.command(args.sessionId, 'list_nodes', {}, signal, args.clientId) as { nodes?: Array<{ id: string; widgets?: Array<{ name: string }> }> }
    if (!data.nodes?.some(node => node.id === String(args.nodeId) && node.widgets?.some(widget => widget.name === (args.widget || 'image'))))
      throw new Error('目标图片参数不存在，请先 list_nodes 获取准确 nodeId/widget')
  }
  const mime = args.mediaType
  const bytes: Buffer = args.bytes ? Buffer.from(args.bytes) : Buffer.from(args.dataBase64 || '', 'base64')
  assertUploadable(mime, bytes)
  const extension = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' } as Record<string, string>)[mime]
  const filename = 'dsh-' + randomUUID() + '.' + extension
  const { boundary, body } = multipartBody({ filename, mime, bytes, fields: { type: 'input', overwrite: 'false' } })
  const response = await httpFetch(runtime.url + '/upload/image', { method: 'POST',
    headers: { 'content-type': 'multipart/form-data; boundary=' + boundary, 'content-length': String(body.length) },
    body: new Uint8Array(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000) })
  // A non-2xx body carries the reason (a path outside the input dir, an unsupported extension), and
  // a bare "400" with nothing else is what sent this whole feature into a retry loop during the
  // review; keep whatever the server actually said.
  if (!response.ok) throw new Error('参考图上传失败：' + response.status + ' ' + (await response.text().catch(() => '')).slice(0, 200))
  const file = await response.json() as { name?: unknown; subfolder?: string; type?: string }
  if (typeof file.name !== 'string' || /[\\/]/.test(file.name)) throw new Error('ComfyUI 返回了无效的图片名称')
  const value = (file.subfolder ? file.subfolder + '/' : '') + file.name
  let binding: unknown, bindingError: string | undefined
  if (args.nodeId) {
    try { binding = await runtime.command(args.sessionId, 'bind_image', { nodeId: args.nodeId, widget: args.widget || 'image', value }, signal, args.clientId) }
    catch (error) { bindingError = '图片已上传，但绑定失败：' + (error instanceof Error ? error.message : String(error)) + '。请使用 widgetValue 修正节点，不要重复上传。' }
  }
  return { uploaded: true, filename: file.name, subfolder: file.subfolder || '', type: file.type || 'input',
    widgetValue: value, ...(binding ? { binding } : {}), ...(bindingError ? { bindingError } : {}), ...(!args.nodeId ? { message: '已上传；使用 update_nodes 将 widgetValue 填入目标图片节点，或指定 nodeId 上传并绑定。' } : {}) }
}
