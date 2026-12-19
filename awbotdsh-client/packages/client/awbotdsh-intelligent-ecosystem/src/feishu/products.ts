/**
 * 飞书 P0 产品打通适配层：把 Word / 随手记 / PPT / Excel 统一发布到飞书，并提供带确认门禁的通知桥接。
 *
 * 本文件只依赖下方声明的 `FeishuBridge` 结构化接口，不 import `src/feishu` 内其他尚未确定的实现；
 * 真实客户端、路由与 UI 由主控注入接线。所有函数都是纯逻辑或桥接包装：桥报错与抛异常都会收成
 * `{ ok: false, error }`，不向外抛未处理异常，也不访问网络。
 */
import { markdownFromBlocks } from '../daily/public.ts'
import type { WordDoc } from '../daily/public.ts'

/* ----------------------------------- 桥接口 ----------------------------------- */

export type FeishuIdentity = 'user' | 'bot'

/** `sendText` 的收件人与安全确认字段。 */
export interface FeishuTextTarget {
  chatId?: string
  userId?: string
  identity?: FeishuIdentity
  /** 透传给桥的确认标记；通知适配层默认 true（已由 `confirmed` 门禁把关）。 */
  confirm?: boolean
}

export interface FeishuBridgeSendTextInput extends FeishuTextTarget {
  text: string
}

export interface FeishuBridgeSendTextResult {
  ok: boolean
  url?: string
  error?: string
}

export interface FeishuBridgePublishMarkdownInput {
  title: string
  markdown: string
  folderToken?: string
}

export interface FeishuBridgePublishMarkdownResult {
  ok: boolean
  token?: string
  url?: string
  error?: string
}

export interface FeishuBridgeUploadFileInput {
  name: string
  path?: string
  base64?: string
  mime?: string
}

export interface FeishuBridgeUploadFileResult {
  ok: boolean
  token?: string
  url?: string
  error?: string
}

/**
 * 飞书结构化桥接口：由主控用真实飞书客户端（用户 / 机器人身份、文档创建、云空间上传、消息发送）实现。
 * 适配层只调用这四个方法，不依赖任何内部私有实现。
 */
export interface FeishuBridge {
  isConfigured(): Promise<boolean>
  sendText(input: FeishuBridgeSendTextInput): Promise<FeishuBridgeSendTextResult>
  publishMarkdown(input: FeishuBridgePublishMarkdownInput): Promise<FeishuBridgePublishMarkdownResult>
  uploadFile(input: FeishuBridgeUploadFileInput): Promise<FeishuBridgeUploadFileResult>
}

/* ---------------------------------- 限额常量 ---------------------------------- */

/** 飞书文档 / 通知标题上限（超出截断）。 */
export const MAX_TITLE_CHARS = 120
/** 随手记提取标题的上限。 */
export const MAX_MEMO_TITLE_CHARS = 60
/** 发布为飞书文档的 Markdown 正文上限（100k 字符，超出拒绝）。 */
export const MAX_MARKDOWN_CHARS = 100_000
/** 单条通知文本上限（超出拒绝）。 */
export const MAX_NOTIFY_CHARS = 20_000
/** 单个上传文件字节上限（与随手记附件上限一致，20 MB）。 */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024
/** 附件文件名上限，超长时保留扩展名截断主干。 */
const MAX_ATTACHMENT_NAME_CHARS = 180
const DEFAULT_DOC_TITLE = '未命名文档'
const DEFAULT_ATTACHMENT_NAME = 'attachment'

/** 飞书未配置时的可行动错误（中文 + 英文简要）。 */
export const FEISHU_NOT_CONFIGURED_ERROR = '飞书尚未配置：请先在设置里连接飞书应用 / Feishu is not configured: connect the Feishu app in settings first'
/** 发送通知前必须显式确认。 */
export const FEISHU_CONFIRM_REQUIRED_ERROR = '发送通知需要确认：请传 confirmed: true 后再发送 / Confirmation required: pass confirmed: true to send'
const MISSING_REASON_ERROR = '飞书操作失败但未返回原因 / Feishu operation failed without a reason'

/* ---------------------------------- 结果类型 ---------------------------------- */

export type FeishuPublishKind = 'doc' | 'file'

export interface FeishuPublishResult {
  ok: boolean
  kind: FeishuPublishKind
  url?: string
  token?: string
  error?: string
}

export interface FeishuNotifyResult {
  ok: boolean
  kind: 'notify'
  /** 未确认时不调用桥，返回该状态让上层走确认流程。 */
  needsConfirm?: boolean
  url?: string
  error?: string
}

/* ---------------------------------- 错误与文本工具 ---------------------------------- */

function errorText(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  if (typeof error === 'string' && error.trim()) return error.trim()
  return '未知错误 / Unknown error'
}

/** 单行清理：去控制字符、折叠空白并裁剪。 */
function cleanLine(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/** 多行清理：保留换行与制表符，去掉其余控制字符并裁剪首尾。 */
function cleanText(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
}

function cleanTitle(value: string | undefined, fallback: string, maxChars: number): string {
  const cleaned = cleanLine(value ?? '')
  if (!cleaned) return fallback
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars).trim() : cleaned
}

/**
 * 附件名清理：取路径最后一段，去掉控制字符与文件系统非法字符，防目录穿越，超长时保留扩展名截断。
 */
export function sanitizeAttachmentName(name: string, fallback: string = DEFAULT_ATTACHMENT_NAME): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? ''
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim()
  const safe = cleaned || fallback
  if (safe.length <= MAX_ATTACHMENT_NAME_CHARS) return safe
  const dot = safe.lastIndexOf('.')
  const ext = dot > 0 && safe.length - dot <= 16 ? safe.slice(dot) : ''
  const stem = ext ? safe.slice(0, dot) : safe
  return `${stem.slice(0, MAX_ATTACHMENT_NAME_CHARS - ext.length)}${ext}`
}

/* ---------------------------------- 标题提取 ---------------------------------- */

/** 去掉一行上的常见 Markdown 标记（标题、引用、列表、任务框、链接、强调与行内代码）。 */
function stripMarkdownLine(line: string): string {
  let text = line.trim()
  if (!text) return ''
  if (/^(?:`{3,}|~{3,})/.test(text)) return ''
  text = text.replace(/^#{1,6}\s*/, '')
  text = text.replace(/^>\s*/, '')
  text = text.replace(/^(?:[-*+]|\d+[.)])\s+/, '')
  text = text.replace(/^\[[ xX]\]\s+/, '')
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  text = text.replace(/[*_~`]+/g, '')
  return cleanLine(text)
}

function formatDate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function dateTitle(createdAt?: string): string {
  const raw = createdAt?.trim() ?? ''
  const isoDate = /^(\d{4}-\d{2}-\d{2})/.exec(raw)
  if (isoDate?.[1]) return isoDate[1]
  const parsed = raw ? Date.parse(raw) : Number.NaN
  if (Number.isFinite(parsed)) return formatDate(new Date(parsed))
  return formatDate(new Date())
}

/**
 * 从随手记正文提取标题：首行非空内容去掉 Markdown 标记后截取（默认最多 60 字）；
 * 正文没有可用文字时退回日期（优先 created 时间，其次当前日期）。
 */
export function memoTitle(content: string, createdAt?: string, maxChars: number = MAX_MEMO_TITLE_CHARS): string {
  for (const line of content.split(/\r?\n/)) {
    const stripped = stripMarkdownLine(line)
    if (!stripped) continue
    return stripped.length > maxChars ? stripped.slice(0, maxChars).trim() : stripped
  }
  return dateTitle(createdAt)
}

/* ---------------------------------- 内部桥调用 ---------------------------------- */

async function checkConfigured(bridge: FeishuBridge): Promise<string | undefined> {
  try {
    const configured = await bridge.isConfigured()
    return configured ? undefined : FEISHU_NOT_CONFIGURED_ERROR
  } catch (error) {
    return `无法检查飞书配置：${errorText(error)} / Failed to check Feishu configuration`
  }
}

function publishResult(
  kind: FeishuPublishKind,
  result: { ok: boolean; url?: string; token?: string; error?: string },
): FeishuPublishResult {
  if (result.ok) {
    return {
      ok: true,
      kind,
      ...(result.url ? { url: result.url } : {}),
      ...(result.token ? { token: result.token } : {}),
    }
  }
  return { ok: false, kind, error: result.error?.trim() || MISSING_REASON_ERROR }
}

/** 假设已确认配置：校验长度/标题后调用 `publishMarkdown` 并归一化结果。 */
async function sendMarkdown(
  bridge: FeishuBridge,
  input: { title: string; markdown: string; folderToken?: string },
): Promise<FeishuPublishResult> {
  const title = cleanTitle(input.title, DEFAULT_DOC_TITLE, MAX_TITLE_CHARS)
  if (input.markdown.length > MAX_MARKDOWN_CHARS) {
    return {
      ok: false,
      kind: 'doc',
      error: `Markdown 内容过长（${input.markdown.length} 字符，上限 ${MAX_MARKDOWN_CHARS}）/ Markdown is too long (${input.markdown.length} chars, limit ${MAX_MARKDOWN_CHARS})`,
    }
  }
  const payload: FeishuBridgePublishMarkdownInput = { title, markdown: input.markdown }
  const folderToken = input.folderToken?.trim()
  if (folderToken) payload.folderToken = folderToken
  try {
    const result = await bridge.publishMarkdown(payload)
    return publishResult('doc', result)
  } catch (error) {
    return { ok: false, kind: 'doc', error: errorText(error) }
  }
}

/* ---------------------------------- 文档发布适配 ---------------------------------- */

/**
 * WordDoc → Markdown 正文：复用 word-service 导出的 `markdownFromBlocks`。
 * 标题由发布函数单独传入飞书文档标题，因此正文只包含块内容，不重复标题。
 */
export function wordToMarkdown(doc: WordDoc): string {
  return markdownFromBlocks(doc.blocks)
}

export interface PublishMarkdownToDocInput {
  bridge: FeishuBridge
  title: string
  markdown: string
  folderToken?: string
}

/** 纯转换与错误包装：把 Markdown 发布为飞书文档，桥报错/异常/未配置都收敛为 `{ ok: false, error }`。 */
export async function publishMarkdownToDoc(input: PublishMarkdownToDocInput): Promise<FeishuPublishResult> {
  const configuredError = await checkConfigured(input.bridge)
  if (configuredError) return { ok: false, kind: 'doc', error: configuredError }
  return sendMarkdown(input.bridge, {
    title: input.title,
    markdown: input.markdown,
    ...(input.folderToken !== undefined ? { folderToken: input.folderToken } : {}),
  })
}

export interface PublishWordDocInput {
  doc: WordDoc
  title?: string
  folderToken?: string
  bridge: FeishuBridge
}

/** 发布 Word 文档：标题取调用方覆盖值，否则取文档标题；正文由块转 Markdown。 */
export async function publishWordDoc(input: PublishWordDocInput): Promise<FeishuPublishResult> {
  const configuredError = await checkConfigured(input.bridge)
  if (configuredError) return { ok: false, kind: 'doc', error: configuredError }
  let markdown = ''
  try {
    markdown = wordToMarkdown(input.doc)
  } catch (error) {
    return { ok: false, kind: 'doc', error: `Word 转 Markdown 失败：${errorText(error)} / Failed to convert Word document to Markdown` }
  }
  const rawTitle = input.title?.trim() ? input.title : input.doc.title
  const title = cleanTitle(rawTitle, `文档 ${input.doc.id}`, MAX_TITLE_CHARS)
  return sendMarkdown(input.bridge, {
    title,
    markdown,
    ...(input.folderToken !== undefined ? { folderToken: input.folderToken } : {}),
  })
}

/* ---------------------------------- 随手记发布适配 ---------------------------------- */

export interface FeishuMemoAttachmentRef {
  id?: number
  name?: string
  mime?: string
}

/** 发布随手记所需的最小字段（MemoView 结构兼容）。 */
export interface FeishuMemoInput {
  content: string
  createdAt?: string
  attachments?: FeishuMemoAttachmentRef[]
}

export interface FeishuAttachmentInput {
  name: string
  path?: string
  base64?: string
  mime?: string
}

export interface PublishMemoInput {
  memo: FeishuMemoInput
  bridge: FeishuBridge
  attachments?: FeishuAttachmentInput[]
  title?: string
  folderToken?: string
}

interface UploadedAttachment {
  ok: true
  markdownLine: string
}

interface FailedAttachment {
  ok: false
  error: string
}

async function uploadAttachment(bridge: FeishuBridge, attachment: FeishuAttachmentInput): Promise<UploadedAttachment | FailedAttachment> {
  const name = sanitizeAttachmentName(attachment.name, DEFAULT_ATTACHMENT_NAME)
  const path = attachment.path?.trim()
  const base64 = attachment.base64?.trim()
  if (!path && !base64) {
    return { ok: false, error: `附件「${name}」缺少文件内容（需要 path 或 base64）/ Attachment "${name}" has no path or base64 content` }
  }
  const payload: FeishuBridgeUploadFileInput = { name }
  if (path) payload.path = path
  else if (base64) payload.base64 = base64
  const mime = attachment.mime?.trim()
  if (mime) payload.mime = mime
  try {
    const result = await bridge.uploadFile(payload)
    if (!result.ok) {
      const reason = result.error?.trim() || MISSING_REASON_ERROR
      return { ok: false, error: `附件上传失败：${name}：${reason} / Attachment upload failed: ${name}` }
    }
    const label = name.replace(/[[\]]/g, '')
    if (result.url) return { ok: true, markdownLine: `- [${label}](${result.url})` }
    if (result.token) return { ok: true, markdownLine: `- ${label}（token: ${result.token}）` }
    return { ok: true, markdownLine: `- ${label}` }
  } catch (error) {
    return { ok: false, error: `附件上传失败：${name}：${errorText(error)} / Attachment upload failed: ${name}` }
  }
}

/**
 * 发布随手记：正文作为 Markdown 发布为飞书文档，标题取首行非空文字（去 Markdown 标记，最多 60 字）
 * 否则取日期；可选附件先上传再把链接追加到正文末尾。
 */
export async function publishMemo(input: PublishMemoInput): Promise<FeishuPublishResult> {
  const attachments = input.attachments ?? []
  for (const attachment of attachments) {
    if (!attachment.path?.trim() && !attachment.base64?.trim()) {
      const name = sanitizeAttachmentName(attachment.name, DEFAULT_ATTACHMENT_NAME)
      return { ok: false, kind: 'doc', error: `附件「${name}」缺少文件内容（需要 path 或 base64）/ Attachment "${name}" has no path or base64 content` }
    }
  }
  const configuredError = await checkConfigured(input.bridge)
  if (configuredError) return { ok: false, kind: 'doc', error: configuredError }
  const links: string[] = []
  for (const attachment of attachments) {
    const uploaded = await uploadAttachment(input.bridge, attachment)
    if (!uploaded.ok) return { ok: false, kind: 'doc', error: uploaded.error }
    links.push(uploaded.markdownLine)
  }
  const content = input.memo.content.trim()
  const body = links.length
    ? `${content ? `${content}\n\n` : ''}---\n\n**附件 / Attachments**\n\n${links.join('\n')}`
    : content
  const fallbackTitle = memoTitle(input.memo.content, input.memo.createdAt)
  const title = cleanTitle(input.title, fallbackTitle, MAX_TITLE_CHARS)
  return sendMarkdown(input.bridge, {
    title,
    markdown: body,
    ...(input.folderToken !== undefined ? { folderToken: input.folderToken } : {}),
  })
}

/* ---------------------------------- 通知 ---------------------------------- */

export interface NotifyFeishuInput {
  event: string
  content: string
  chatId?: string
  userId?: string
  identity?: FeishuIdentity
  /** 安全确认门禁：为 true 才真正调用桥发送（默认 false）。 */
  confirmed?: boolean
  /** 透传给桥的 confirm 标记；省略时与 confirmed 一致（true）。 */
  confirm?: boolean
}

/**
 * 发送飞书通知：文本格式 `[event] content`，默认机器人身份。
 * 必须显式传 `confirmed: true` 才会调用桥；未确认时返回 `{ ok: false, needsConfirm: true }` 且不触达桥。
 */
export async function notifyFeishu(bridge: FeishuBridge, input: NotifyFeishuInput): Promise<FeishuNotifyResult> {
  const event = cleanLine(input.event)
  if (!event) return { ok: false, kind: 'notify', error: '通知事件名不能为空 / Notification event is required' }
  const content = cleanText(input.content)
  const text = content ? `[${event}] ${content}` : `[${event}]`
  if (text.length > MAX_NOTIFY_CHARS) {
    return {
      ok: false,
      kind: 'notify',
      error: `通知内容过长（${text.length} 字符，上限 ${MAX_NOTIFY_CHARS}）/ Notification content is too long (${text.length} chars, limit ${MAX_NOTIFY_CHARS})`,
    }
  }
  if (input.confirmed !== true) {
    return { ok: false, kind: 'notify', needsConfirm: true, error: FEISHU_CONFIRM_REQUIRED_ERROR }
  }
  const configuredError = await checkConfigured(bridge)
  if (configuredError) return { ok: false, kind: 'notify', error: configuredError }
  const payload: FeishuBridgeSendTextInput = {
    text,
    identity: input.identity ?? 'bot',
    confirm: input.confirm ?? true,
  }
  const chatId = input.chatId?.trim()
  const userId = input.userId?.trim()
  if (chatId) payload.chatId = chatId
  if (userId) payload.userId = userId
  try {
    const result = await bridge.sendText(payload)
    if (result.ok) {
      return { ok: true, kind: 'notify', ...(result.url ? { url: result.url } : {}) }
    }
    return { ok: false, kind: 'notify', error: result.error?.trim() || MISSING_REASON_ERROR }
  } catch (error) {
    return { ok: false, kind: 'notify', error: errorText(error) }
  }
}

/* ---------------------------------- 产品发布（Word / 随手记 / PPT / Excel） ---------------------------------- */

export type FeishuProductKind = 'word' | 'ppt' | 'excel' | 'memo'

/** 上游导出载荷的最小结构（WordExport / PptExport / ExcelExport 均结构兼容）。 */
export interface FeishuExportFile {
  filename: string
  type: string
  body: Uint8Array | string
}

export interface FeishuWordProductAdapter {
  load(id: number): WordDoc | Promise<WordDoc>
}

export interface FeishuPptProductAdapter {
  export(id: number, format: 'pptx'): FeishuExportFile | Promise<FeishuExportFile>
}

export interface FeishuExcelProductAdapter {
  exportXlsx(id: number): FeishuExportFile | Promise<FeishuExportFile>
}

export interface FeishuMemoProductAdapter {
  load(id: number): FeishuMemoInput | Promise<FeishuMemoInput>
  attachments?(id: number): FeishuAttachmentInput[] | Promise<FeishuAttachmentInput[]>
}

export interface FeishuProductAdapters {
  word?: FeishuWordProductAdapter
  ppt?: FeishuPptProductAdapter
  excel?: FeishuExcelProductAdapter
  memo?: FeishuMemoProductAdapter
}

export interface PublishFromProductInput {
  what: FeishuProductKind
  id: number
  title?: string
  folderToken?: string
  bridge: FeishuBridge
  adapters?: FeishuProductAdapters
}

function missingAdapter(what: FeishuProductKind, kind: FeishuPublishKind): FeishuPublishResult {
  return { ok: false, kind, error: `未提供 ${what} 适配器 / No ${what} adapter provided` }
}

/** PPT / Excel 的 P0 路径：导出文件字节，转 base64 后经 `uploadFile` 上传到飞书云空间。 */
async function publishExportFile(bridge: FeishuBridge, file: FeishuExportFile, fallbackName: string): Promise<FeishuPublishResult> {
  const configuredError = await checkConfigured(bridge)
  if (configuredError) return { ok: false, kind: 'file', error: configuredError }
  const name = sanitizeAttachmentName(file.filename, fallbackName)
  const bytes = typeof file.body === 'string' ? Buffer.from(file.body, 'utf8') : Buffer.from(file.body)
  if (bytes.byteLength === 0) {
    return { ok: false, kind: 'file', error: `导出文件「${name}」为空 / Exported file "${name}" is empty` }
  }
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      kind: 'file',
      error: `文件「${name}」超过 ${MAX_UPLOAD_BYTES} 字节上限 / File "${name}" exceeds the ${MAX_UPLOAD_BYTES} byte limit`,
    }
  }
  const payload: FeishuBridgeUploadFileInput = { name, base64: bytes.toString('base64') }
  const mime = file.type.trim()
  if (mime) payload.mime = mime
  try {
    const result = await bridge.uploadFile(payload)
    return publishResult('file', result)
  } catch (error) {
    return { ok: false, kind: 'file', error: errorText(error) }
  }
}

/** 按产品类型统一发布：Word/随手记走 Markdown 文档，PPT/Excel P0 走导出文件上传。 */
export async function publishFromProduct(input: PublishFromProductInput): Promise<FeishuPublishResult> {
  const adapters = input.adapters
  const optional = {
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.folderToken !== undefined ? { folderToken: input.folderToken } : {}),
  }
  switch (input.what) {
    case 'word': {
      const adapter = adapters?.word
      if (!adapter) return missingAdapter('word', 'doc')
      try {
        const doc = await adapter.load(input.id)
        return await publishWordDoc({ doc, bridge: input.bridge, ...optional })
      } catch (error) {
        return { ok: false, kind: 'doc', error: `读取 Word 文档失败：${errorText(error)} / Failed to load Word document #${input.id}` }
      }
    }
    case 'ppt': {
      const adapter = adapters?.ppt
      if (!adapter) return missingAdapter('ppt', 'file')
      try {
        const file = await adapter.export(input.id, 'pptx')
        const fallback = cleanTitle(input.title, `presentation-${input.id}.pptx`, MAX_TITLE_CHARS)
        return await publishExportFile(input.bridge, file, fallback)
      } catch (error) {
        return { ok: false, kind: 'file', error: `导出 PPT 失败：${errorText(error)} / Failed to export presentation #${input.id}` }
      }
    }
    case 'excel': {
      const adapter = adapters?.excel
      if (!adapter) return missingAdapter('excel', 'file')
      try {
        const file = await adapter.exportXlsx(input.id)
        const fallback = cleanTitle(input.title, `workbook-${input.id}.xlsx`, MAX_TITLE_CHARS)
        return await publishExportFile(input.bridge, file, fallback)
      } catch (error) {
        return { ok: false, kind: 'file', error: `导出 Excel 失败：${errorText(error)} / Failed to export workbook #${input.id}` }
      }
    }
    case 'memo': {
      const adapter = adapters?.memo
      if (!adapter) return missingAdapter('memo', 'doc')
      try {
        const memo = await adapter.load(input.id)
        const attachments = adapter.attachments ? await adapter.attachments(input.id) : undefined
        return await publishMemo({
          memo,
          bridge: input.bridge,
          ...(attachments !== undefined ? { attachments } : {}),
          ...optional,
        })
      } catch (error) {
        return { ok: false, kind: 'doc', error: `读取随手记失败：${errorText(error)} / Failed to load memo #${input.id}` }
      }
    }
    default:
      return { ok: false, kind: 'doc', error: `不支持的产品类型：${String(input.what)} / Unsupported product kind` }
  }
}

/* ---------------------------------- 产品服务 ---------------------------------- */

/** Word 服务最小接口（WordService.get 结构兼容）。 */
export interface FeishuWordSource {
  get(id: number): WordDoc | Promise<WordDoc>
}

export interface FeishuMemoFileRecord {
  path: string
  name?: string
  mime?: string
}

/** 随手记服务最小接口（MemoService.get / MemoService.file 结构兼容）。 */
export interface FeishuMemoSource {
  get(id: number): FeishuMemoInput | Promise<FeishuMemoInput>
  file?(id: number): FeishuMemoFileRecord
}

export interface FeishuProductServiceOptions {
  bridge: FeishuBridge
  word: FeishuWordSource
  memos?: FeishuMemoSource
  /** 可选自定义通知实现（默认走 `notifyFeishu(bridge, input)`）。 */
  notify?: (input: NotifyFeishuInput) => Promise<FeishuNotifyResult>
}

export interface PublishProductByIdInput {
  id: number
  title?: string
  folderToken?: string
}

export interface PublishServiceFromProductInput extends PublishProductByIdInput {
  what: FeishuProductKind
  adapters?: FeishuProductAdapters
}

export interface FeishuProductService {
  isConfigured(): Promise<boolean>
  publishWord(input: PublishProductByIdInput): Promise<FeishuPublishResult>
  publishMemo(input: PublishProductByIdInput): Promise<FeishuPublishResult>
  publishMarkdown(input: { title: string; markdown: string; folderToken?: string }): Promise<FeishuPublishResult>
  publishFromProduct(input: PublishServiceFromProductInput): Promise<FeishuPublishResult>
  notify(input: NotifyFeishuInput): Promise<FeishuNotifyResult>
}

/**
 * 创建面向路由/UI 的产品服务和门面：主控传入真实桥与 Word / 随手记服务，
 * PPT / Excel 通过 `publishFromProduct` 的 adapters 注入。所有方法返回结果对象，不抛未处理异常。
 */
export function createFeishuProductService(options: FeishuProductServiceOptions): FeishuProductService {
  const { bridge, word, memos } = options
  const notifyImpl = options.notify ?? ((input: NotifyFeishuInput): Promise<FeishuNotifyResult> => notifyFeishu(bridge, input))

  const publishWordById = async (input: PublishProductByIdInput): Promise<FeishuPublishResult> => {
    let doc: WordDoc
    try {
      doc = await word.get(input.id)
    } catch (error) {
      return { ok: false, kind: 'doc', error: `读取 Word 文档失败：${errorText(error)} / Failed to load Word document #${input.id}` }
    }
    return publishWordDoc({
      doc,
      bridge,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.folderToken !== undefined ? { folderToken: input.folderToken } : {}),
    })
  }

  const publishMemoById = async (input: PublishProductByIdInput): Promise<FeishuPublishResult> => {
    if (!memos) return { ok: false, kind: 'doc', error: '未提供随手记服务 / Memo service is not available' }
    let memo: FeishuMemoInput
    try {
      memo = await memos.get(input.id)
    } catch (error) {
      return { ok: false, kind: 'doc', error: `读取随手记失败：${errorText(error)} / Failed to load memo #${input.id}` }
    }
    const attachments: FeishuAttachmentInput[] = []
    const refs = memo.attachments ?? []
    if (refs.length) {
      if (!memos.file) {
        return {
          ok: false,
          kind: 'doc',
          error: '无法读取随手记附件：未提供附件读取能力 / Cannot read memo attachments: attachment file reader is unavailable',
        }
      }
      try {
        for (const ref of refs) {
          if (typeof ref.id !== 'number') continue
          const file = memos.file(ref.id)
          const path = file.path.trim()
          if (!path) {
            return { ok: false, kind: 'doc', error: `随手记附件 #${ref.id} 路径为空 / Memo attachment #${ref.id} has an empty path` }
          }
          const name = file.name?.trim() || ref.name?.trim() || `attachment-${ref.id}`
          const mime = file.mime?.trim() || ref.mime?.trim()
          attachments.push({ name, path, ...(mime ? { mime } : {}) })
        }
      } catch (error) {
        return { ok: false, kind: 'doc', error: `读取随手记附件失败：${errorText(error)} / Failed to read memo attachments` }
      }
    }
    return publishMemo({
      memo,
      bridge,
      ...(attachments.length ? { attachments } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.folderToken !== undefined ? { folderToken: input.folderToken } : {}),
    })
  }

  const publishFrom = async (input: PublishServiceFromProductInput): Promise<FeishuPublishResult> => {
    if (input.what === 'word' && !input.adapters?.word) return publishWordById(input)
    if (input.what === 'memo' && !input.adapters?.memo) return publishMemoById(input)
    return publishFromProduct({
      what: input.what,
      id: input.id,
      bridge,
      ...(input.adapters ? { adapters: input.adapters } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.folderToken !== undefined ? { folderToken: input.folderToken } : {}),
    })
  }

  return {
    isConfigured: async (): Promise<boolean> => {
      try {
        return await bridge.isConfigured()
      } catch {
        return false
      }
    },
    publishWord: publishWordById,
    publishMemo: publishMemoById,
    publishMarkdown: (input: { title: string; markdown: string; folderToken?: string }): Promise<FeishuPublishResult> =>
      publishMarkdownToDoc({
        bridge,
        title: input.title,
        markdown: input.markdown,
        ...(input.folderToken !== undefined ? { folderToken: input.folderToken } : {}),
      }),
    publishFromProduct: publishFrom,
    notify: (input: NotifyFeishuInput): Promise<FeishuNotifyResult> => notifyImpl(input),
  }
}
