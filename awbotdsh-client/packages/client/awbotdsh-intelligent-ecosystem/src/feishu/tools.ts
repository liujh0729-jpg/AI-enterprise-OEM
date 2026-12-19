/**
 * 飞书接入的 MCP/Agent 工具面：状态与 10 个业务域工具（im/docs/drive/base/calendar/meeting/mail/task/whiteboard）
 * 加一个受限白名单兜底工具 feishu_cli。全部延迟加载，描述中英双语；返回 JSON 安全转义并裁剪超大结果。
 *
 * 写操作遵循两层闸门：工具层把 `confirm`/`dryRun` 透传给 {@link FeishuService.runShortcut}，默认未确认返回
 * `CONFIRMATION_REQUIRED`，`dryRun=true` 让 CLI 只预览请求；`confirm=true` 才真正落库/发送。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/feishu/tools
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { isRecord, type FeishuIdentity } from './cli.ts'
import {
  FEISHU_ALLOWED_SHORTCUTS,
  FEISHU_SHORTCUT_SERVICES,
  FeishuError,
  type FeishuFlagValue,
  type FeishuOperationResult,
  type FeishuService,
  type FeishuShortcutCall,
  type FeishuShortcutService,
} from './service.ts'

type Args = Record<string, unknown>

const MAX_RESULT_CHARS = 60_000
const DOC_UPDATE_COMMANDS = ['str_replace', 'block_insert_after', 'block_replace', 'block_delete', 'block_move_after', 'block_copy_insert_after'] as const
const DRIVE_DOC_TYPES = ['docx', 'sheet', 'bitable', 'slides', 'doc', 'wiki', 'file', 'folder'] as const
const DRIVE_EXPORT_EXTENSIONS = ['docx', 'pdf', 'xlsx', 'csv', 'markdown', 'base', 'pptx'] as const
const WHITEBOARD_OUTPUT_TYPES = ['preview', 'svg', 'source', 'raw'] as const
const WHITEBOARD_INPUT_FORMATS = ['raw', 'plantuml', 'mermaid', 'svg'] as const
const RESERVED_CLI_FLAGS = new Set(['as', 'dry-run', 'format', 'yes', 'jq', 'concise'])
const FLAG_NAME_PATTERN = /^[a-z][a-z0-9-]*$/

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{
    type: 'text' as const,
    text: JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character),
  }],
}

function toJsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

/** 结果裁剪：超长时返回带标记的预览，避免把整库数据塞进对话上下文。 */
function boundResult(value: unknown): JsonValue {
  const safe = toJsonValue(value)
  const serialized = JSON.stringify(safe)
  if (serialized.length <= MAX_RESULT_CHARS) return safe
  return {
    truncated: true,
    note: `结果过长（${serialized.length} 字符），已截断为前 ${MAX_RESULT_CHARS} 字符；请缩小查询范围、减少 limit 或分页。The result was truncated; narrow the query or paginate.`,
    preview: serialized.slice(0, MAX_RESULT_CHARS),
  }
}

async function executeTool(tool: string, action: string, run: () => unknown): Promise<JsonValue> {
  try {
    return boundResult(await run())
  } catch (error) {
    if (error instanceof FeishuError) return boundResult({ tool, action, ...error.toJSON() })
    return boundResult({
      ok: false,
      tool,
      action,
      code: 'FEISHU_FAILED',
      error: error instanceof Error ? error.message : String(error),
      hint: '请稍后重试；若持续失败请检查飞书接入状态与授权',
    })
  }
}

function textOf(args: Args, key: string, max = 4000): string {
  const value = args[key]
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function requiredOf(args: Args, key: string, max = 4000): string {
  const value = textOf(args, key, max)
  if (!value) throw new FeishuError('FEISHU_INVALID_ARGUMENT', `缺少必填参数：${key}`, { hint: `请提供 ${key}` })
  return value
}

function rawOf(args: Args, key: string, max = 100_000): string {
  const value = args[key]
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function idOf(args: Args, key: string, prefix?: string, required = false): string {
  const value = required ? requiredOf(args, key, 160) : textOf(args, key, 160)
  if (!value) return ''
  if (/\s/.test(value)) throw new FeishuError('FEISHU_INVALID_ARGUMENT', `${key} 不能包含空白字符`)
  if (prefix && !value.startsWith(prefix)) {
    throw new FeishuError('FEISHU_INVALID_ARGUMENT', `${key} 格式不正确（应以 ${prefix} 开头）`, { hint: '请从飞书链接或返回值中复制对应的 ID/token' })
  }
  return value
}

function intOf(args: Args, key: string, fallback: number, min: number, max: number): number {
  const value = args[key]
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

function boolOf(args: Args, key: string): boolean {
  return args[key] === true
}

function listArg(args: Args, key: string): string[] {
  const value = args[key]
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean).slice(0, 100)
  if (typeof value === 'string') return value.split(/[,，\s]+/).map(item => item.trim()).filter(Boolean).slice(0, 100)
  return []
}

function identityArg(args: Args): FeishuIdentity | undefined {
  return args.as === 'user' || args.as === 'bot' ? args.as : undefined
}

function jsonObjectArg(args: Args, key: string, maxLength = 200_000): string {
  const raw = requiredOf(args, key, maxLength)
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) throw new Error('not an object')
  } catch {
    throw new FeishuError('FEISHU_INVALID_ARGUMENT', `${key} 必须是合法 JSON 对象`, { hint: '示例：{"Name":"Alice"}' })
  }
  return raw
}

function optionalJsonObjectArg(args: Args, key: string): string {
  const raw = textOf(args, key, 100_000)
  if (!raw) return ''
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) throw new Error('not an object')
  } catch {
    throw new FeishuError('FEISHU_INVALID_ARGUMENT', `${key} 必须是合法 JSON 对象`)
  }
  return raw
}

function enumArg<T extends string>(args: Args, key: string, allowed: readonly T[], fallback?: T): T | '' {
  const value = textOf(args, key, 60)
  if (!value) return fallback ?? ''
  if (!(allowed as readonly string[]).includes(value)) {
    throw new FeishuError('FEISHU_INVALID_ARGUMENT', `${key} 取值不支持：${value}`, { hint: `可选值：${allowed.join(', ')}` })
  }
  return value as T
}

function buildFlags(entries: Array<[string, FeishuFlagValue]>): Record<string, FeishuFlagValue> {
  const flags: Record<string, FeishuFlagValue> = {}
  for (const [name, value] of entries) {
    if (value === undefined) continue
    if (typeof value === 'string' && value.trim() === '') continue
    if (Array.isArray(value) && value.length === 0) continue
    flags[name] = value
  }
  return flags
}

function invoke(
  service: FeishuService,
  serviceName: FeishuShortcutService,
  command: string,
  args: Args,
  entries: Array<[string, FeishuFlagValue]>,
  options: { stdin?: string; action?: string } = {},
): Promise<FeishuOperationResult> {
  const identity = identityArg(args)
  const call: FeishuShortcutCall = {
    service: serviceName,
    command,
    flags: buildFlags(entries),
    action: options.action ?? `${serviceName} ${command}`,
    ...(identity ? { identity } : {}),
    ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
    ...(boolOf(args, 'confirm') ? { confirm: true } : {}),
    ...(boolOf(args, 'dryRun') ? { dryRun: true } : {}),
  }
  return service.runShortcut(call)
}

const commonWriteParams = {
  as: { type: 'string' as const, enum: ['user', 'bot'], description: '可选执行身份：user 代表用户授权身份，bot 代表应用身份；缺省用设置里的 defaultIdentity。' },
  confirm: { type: 'boolean' as const, description: '写操作确认：仅在用户明确同意后传 true；未确认时返回 CONFIRMATION_REQUIRED，不会真正写入。' },
  dryRun: { type: 'boolean' as const, description: 'true 时只让 CLI 预览请求（--dry-run），不真正写入或发送。' },
}

/**
 * 生成飞书工具箱。
 * @param service - 飞书接入服务。
 * @returns 11 个延迟加载的工具定义。
 */
export function feishuTools(service: FeishuService): ToolDefinition[] {
  return [
    defineTool({
      name: 'feishu_status',
      description: 'Read the local Feishu (Lark) integration status: CLI availability/version/source, AppID and whether AppSecret is saved (never the secret itself), login identity and scopes, user settings, pending QR/device authorization, and audit count. Use it first before any other feishu_* tool to confirm configuration and authorization. 中文：查看本机飞书接入状态：CLI 是否可用/版本/来源、AppID 与 AppSecret 是否已保存（不返回密钥）、登录身份与授权 scopes、用户设置、待完成的扫码授权与审计条数。调用其它 feishu_* 工具前先用它确认配置与授权状态。',
      parameters: {},
      output,
      deferLoading: true,
      execute: async (_args: Record<string, unknown>) => executeTool('feishu_status', 'status', async () => await service.status()),
    }),

    defineTool({
      name: 'feishu_im',
      description: 'Read and send Feishu/Lark IM messages and chats. Actions: send (needs chatId or userId plus text; write), reply (needs messageId plus text; write), search (query across messages), chats (list chats, or search chats when query is given), history (chat or direct messages by chatId/userId), download (save an image/file attachment from a message to output). Write actions need confirm=true after user approval, or dryRun=true to preview. 中文：读写飞书即时消息与群聊。动作：send（需要 chatId 或 userId 加 text，写）、reply（需要 messageId 加 text，写）、search（搜索消息）、chats（列出群聊，带 query 时搜索群聊）、history（按 chatId/userId 读取会话记录）、download（把消息里的图片/文件附件保存到 output）。写操作需在用户确认后传 confirm=true，或先传 dryRun=true 预览。',
      parameters: {
        action: { type: 'string' as const, enum: ['send', 'reply', 'search', 'chats', 'history', 'download'], required: true, description: '要执行的动作。' },
        chatId: { type: 'string' as const, description: '群聊 ID（oc_ 开头）；send/history 用。' },
        userId: { type: 'string' as const, description: '用户 open_id（ou_ 开头）；send 单聊或 history 用。' },
        messageId: { type: 'string' as const, description: '消息 ID（om_ 开头）；reply/download 用。' },
        text: { type: 'string' as const, description: 'send/reply 的纯文本内容（最多 20000 字符）。' },
        query: { type: 'string' as const, description: 'search/chats 的搜索关键词。' },
        fileKey: { type: 'string' as const, description: 'download 的资源 key（img_ 或 file_ 开头）。' },
        resourceType: { type: 'string' as const, enum: ['image', 'file'], description: 'download 的资源类型，默认 file。' },
        output: { type: 'string' as const, description: 'download 的本地保存路径。' },
        order: { type: 'string' as const, enum: ['asc', 'desc'], description: 'history 的排序方向，默认 desc。' },
        start: { type: 'string' as const, description: 'search/history 的起始时间（ISO 8601）。' },
        end: { type: 'string' as const, description: 'search/history 的结束时间（ISO 8601）。' },
        limit: { type: 'number' as const, description: '单页条数（1–50，默认 20）。' },
        pageToken: { type: 'string' as const, description: '分页游标。' },
        ...commonWriteParams,
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => executeTool('feishu_im', textOf(args, 'action', 60), async () => {
        const action = enumArg(args, 'action', ['send', 'reply', 'search', 'chats', 'history', 'download'] as const)
        if (action === 'send') {
          const chatId = idOf(args, 'chatId', 'oc_')
          const userId = idOf(args, 'userId', 'ou_')
          if (Boolean(chatId) === Boolean(userId)) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'chatId 与 userId 必须二选一', { hint: '群聊传 chatId（oc_xxx），单聊传 userId（ou_xxx）' })
          const text = requiredOf(args, 'text', 20_000)
          const entries: Array<[string, FeishuFlagValue]> = [['text', text], ['chat-id', chatId], ['user-id', userId]]
          return await invoke(service, 'im', '+messages-send', args, entries, { action: 'im/send' })
        }
        if (action === 'reply') {
          const messageId = idOf(args, 'messageId', 'om_', true)
          const text = requiredOf(args, 'text', 20_000)
          return await invoke(service, 'im', '+messages-reply', args, [['message-id', messageId], ['text', text]], { action: 'im/reply' })
        }
        if (action === 'search') {
          const entries: Array<[string, FeishuFlagValue]> = [
            ['query', textOf(args, 'query', 500)],
            ['chat-id', idOf(args, 'chatId', 'oc_')],
            ['start', textOf(args, 'start', 60)],
            ['end', textOf(args, 'end', 60)],
            ['page-size', intOf(args, 'limit', 20, 1, 50)],
            ['page-token', textOf(args, 'pageToken', 500)],
          ]
          return await invoke(service, 'im', '+messages-search', args, entries, { action: 'im/search' })
        }
        if (action === 'chats') {
          const query = textOf(args, 'query', 200)
          const pageSize = intOf(args, 'limit', 20, 1, 50)
          const command = query ? '+chat-search' : '+chat-list'
          const entries: Array<[string, FeishuFlagValue]> = query
            ? [['query', query], ['page-size', pageSize]]
            : [['page-size', pageSize]]
          return await invoke(service, 'im', command, args, entries, { action: query ? 'im/chats-search' : 'im/chats' })
        }
        if (action === 'history') {
          const chatId = idOf(args, 'chatId', 'oc_')
          const userId = idOf(args, 'userId', 'ou_')
          if (Boolean(chatId) === Boolean(userId)) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'chatId 与 userId 必须二选一')
          const order = enumArg(args, 'order', ['asc', 'desc'] as const, 'desc')
          const entries: Array<[string, FeishuFlagValue]> = [
            ['chat-id', chatId],
            ['user-id', userId],
            ['start', textOf(args, 'start', 60)],
            ['end', textOf(args, 'end', 60)],
            ['order', order],
            ['page-size', intOf(args, 'limit', 20, 1, 50)],
            ['page-token', textOf(args, 'pageToken', 500)],
          ]
          return await invoke(service, 'im', '+chat-messages-list', args, entries, { action: 'im/history' })
        }
        const messageId = idOf(args, 'messageId', 'om_', true)
        const fileKey = requiredOf(args, 'fileKey', 300)
        const type = enumArg(args, 'resourceType', ['image', 'file'] as const, 'file') || 'file'
        const entries: Array<[string, FeishuFlagValue]> = [
          ['message-id', messageId],
          ['file-key', fileKey],
          ['type', type],
          ['output', textOf(args, 'output', 1000)],
        ]
        return await invoke(service, 'im', '+messages-resources-download', args, entries, { action: 'im/download' })
      }),
    }),

    defineTool({
      name: 'feishu_docs',
      description: 'Read, create, update and search Feishu/Lark cloud documents. Actions: read (fetch a doc URL/token, optional scope/keyword/detail), create (write a Markdown or XML document with title, optional parentToken folder), update (apply a block/string edit command to an existing doc), search (search docs by keyword). create/update are writes: pass confirm=true after approval or dryRun=true to preview. 中文：读写与搜索飞书云文档。动作：read（读取文档 URL/token，可带 scope/keyword/detail）、create（用 Markdown 或 XML 创建文档，可给 title 与 parentToken 文件夹）、update（对已有文档执行块/文本替换等更新命令）、search（按关键词搜索文档）。create/update 是写操作：用户确认后传 confirm=true，或先传 dryRun=true 预览。',
      parameters: {
        action: { type: 'string' as const, enum: ['read', 'create', 'update', 'search'], required: true, description: '要执行的动作。' },
        doc: { type: 'string' as const, description: '文档 URL 或 token；read/update 必填。' },
        title: { type: 'string' as const, description: 'create 的文档标题。' },
        content: { type: 'string' as const, description: 'create/update 的正文内容（XML 或 Markdown，经 stdin 传给 CLI）。' },
        command: { type: 'string' as const, enum: [...DOC_UPDATE_COMMANDS], description: 'update 的更新指令。' },
        pattern: { type: 'string' as const, description: 'str_replace 的匹配文本。' },
        blockId: { type: 'string' as const, description: 'update 的目标 block ID。' },
        parentToken: { type: 'string' as const, description: 'create 的父文件夹或知识库节点 token。' },
        query: { type: 'string' as const, description: 'search 的关键词。' },
        format: { type: 'string' as const, enum: ['markdown', 'xml', 'im-markdown'], description: '内容/输出格式；create/update 默认 markdown，read 默认 markdown。' },
        scope: { type: 'string' as const, enum: ['outline', 'range', 'keyword', 'section'], description: 'read 的读取范围。' },
        keyword: { type: 'string' as const, description: 'read 的 keyword 范围关键词。' },
        detail: { type: 'string' as const, enum: ['simple', 'with-ids', 'full'], description: 'read 的详细度。' },
        limit: { type: 'number' as const, description: 'search 的单页条数（1–20）。' },
        ...commonWriteParams,
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => executeTool('feishu_docs', textOf(args, 'action', 60), async () => {
        const action = enumArg(args, 'action', ['read', 'create', 'update', 'search'] as const)
        if (action === 'read') {
          const doc = requiredOf(args, 'doc', 2000)
          const format = enumArg(args, 'format', ['markdown', 'xml', 'im-markdown'] as const, 'markdown')
          const entries: Array<[string, FeishuFlagValue]> = [
            ['doc', doc],
            ['doc-format', format],
            ['scope', enumArg(args, 'scope', ['outline', 'range', 'keyword', 'section'] as const)],
            ['keyword', textOf(args, 'keyword', 500)],
            ['detail', enumArg(args, 'detail', ['simple', 'with-ids', 'full'] as const)],
          ]
          return await invoke(service, 'docs', '+fetch', args, entries, { action: 'docs/read' })
        }
        if (action === 'create') {
          const title = textOf(args, 'title', 200)
          const content = rawOf(args, 'content', 512 * 1024)
          if (!title && !content.trim()) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'create 至少需要 title 或 content')
          const format = enumArg(args, 'format', ['markdown', 'xml'] as const, 'markdown') || 'markdown'
          const entries: Array<[string, FeishuFlagValue]> = [
            ['doc-format', format],
            ['title', title],
            ['parent-token', textOf(args, 'parentToken', 300)],
            ['content', content.trim() ? '-' : ''],
          ]
          return await invoke(service, 'docs', '+create', args, entries, { stdin: content, action: 'docs/create' })
        }
        if (action === 'update') {
          const doc = requiredOf(args, 'doc', 2000)
          const command = enumArg(args, 'command', DOC_UPDATE_COMMANDS, 'str_replace') || 'str_replace'
          const pattern = textOf(args, 'pattern', 4000)
          if (command === 'str_replace' && !pattern) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'str_replace 需要 pattern')
          const content = rawOf(args, 'content', 512 * 1024)
          const format = enumArg(args, 'format', ['markdown', 'xml'] as const, 'markdown') || 'markdown'
          const entries: Array<[string, FeishuFlagValue]> = [
            ['doc', doc],
            ['command', command],
            ['doc-format', format],
            ['pattern', pattern],
            ['block-id', textOf(args, 'blockId', 200)],
            ['content', command === 'block_delete' ? '' : '-'],
          ]
          return command === 'block_delete'
            ? await invoke(service, 'docs', '+update', args, entries, { action: 'docs/update' })
            : await invoke(service, 'docs', '+update', args, entries, { stdin: content, action: 'docs/update' })
        }
        const entries: Array<[string, FeishuFlagValue]> = [
          ['query', textOf(args, 'query', 300)],
          ['page-size', intOf(args, 'limit', 15, 1, 20)],
        ]
        return await invoke(service, 'docs', '+search', args, entries, { action: 'docs/search' })
      }),
    }),

    defineTool({
      name: 'feishu_drive',
      description: 'Search and manage Feishu/Lark Drive files. Actions: search (documents by query, max 30 chars), upload (local path or base64 content to Drive, write), download (file to local output path), export (doc/sheet/slides/bitable to docx/pdf/xlsx/csv/markdown/pptx), import (local file as docx/sheet/bitable/slides, write), createFolder (write), permission (get sharing/permission settings), members (list collaborators). Upload/import/createFolder are writes and need confirm=true or dryRun=true. 中文：搜索与管理飞书云空间文件。动作：search（按关键词搜索文档，关键词最多 30 字）、upload（本地路径或 base64 上传到云空间，写）、download（下载文件到本地 output）、export（导出为 docx/pdf/xlsx/csv/markdown/pptx）、import（把本地文件导入为 docx/sheet/bitable/slides，写）、createFolder（新建文件夹，写）、permission（查看分享/权限设置）、members（列出协作者）。upload/import/createFolder 是写操作，需要 confirm=true 或 dryRun=true。',
      parameters: {
        action: { type: 'string' as const, enum: ['search', 'upload', 'download', 'export', 'import', 'createFolder', 'permission', 'members'], required: true, description: '要执行的动作。' },
        query: { type: 'string' as const, description: 'search 关键词（最多 30 字）。' },
        docTypes: { type: 'string' as const, description: 'search 的文档类型过滤，逗号分隔（如 docx,sheet,bitable）。' },
        pageSize: { type: 'number' as const, description: 'search 的单页条数（1–50）。' },
        pageToken: { type: 'string' as const, description: 'search 的分页游标。' },
        path: { type: 'string' as const, description: 'upload/import 的本地文件路径。' },
        base64: { type: 'string' as const, description: 'upload 的文件内容 base64（最多 20MB；大文件请用 path）。' },
        name: { type: 'string' as const, description: 'upload/import/createFolder 的名称。' },
        mime: { type: 'string' as const, description: 'upload 的 MIME 类型（base64 上传时用于推断扩展名）。' },
        fileToken: { type: 'string' as const, description: '目标文件 token；download 用。' },
        url: { type: 'string' as const, description: '文件或文档 URL；download/export 用。' },
        wikiToken: { type: 'string' as const, description: 'Wiki 节点 token；download 用。' },
        output: { type: 'string' as const, description: 'download 的本地输出路径。' },
        overwrite: { type: 'boolean' as const, description: 'download 时覆盖已有文件。' },
        token: { type: 'string' as const, description: 'permission/members 的目标 URL 或裸 token。' },
        type: { type: 'string' as const, description: 'permission/members 的目标类型（裸 token 时必填）；import 时为 docx/sheet/bitable/slides。' },
        docType: { type: 'string' as const, enum: [...DRIVE_DOC_TYPES], description: 'export 的源文档类型（裸 token 时必填）。' },
        fileExtension: { type: 'string' as const, enum: [...DRIVE_EXPORT_EXTENSIONS], description: 'export 的导出格式。' },
        outputDir: { type: 'string' as const, description: 'export 的本地输出目录。' },
        folderToken: { type: 'string' as const, description: 'upload/import/createFolder 的目标文件夹 token。' },
        ...commonWriteParams,
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => executeTool('feishu_drive', textOf(args, 'action', 60), async () => {
        const action = enumArg(args, 'action', ['search', 'upload', 'download', 'export', 'import', 'createFolder', 'permission', 'members'] as const)
        if (action === 'search') {
          const query = textOf(args, 'query', 30)
          const entries: Array<[string, FeishuFlagValue]> = [
            ['query', query],
            ['doc-types', textOf(args, 'docTypes', 200)],
            ['page-size', intOf(args, 'pageSize', 20, 1, 50)],
            ['page-token', textOf(args, 'pageToken', 500)],
          ]
          return await invoke(service, 'drive', '+search', args, entries, { action: 'drive/search' })
        }
        if (action === 'upload') {
          const identity = identityArg(args)
          const folderToken = textOf(args, 'folderToken', 300)
          return await service.uploadFile({
            ...(textOf(args, 'path', 1000) ? { path: textOf(args, 'path', 1000) } : {}),
            ...(typeof args.base64 === 'string' && args.base64.trim() ? { base64: args.base64 } : {}),
            ...(textOf(args, 'name', 200) ? { name: textOf(args, 'name', 200) } : {}),
            ...(textOf(args, 'mime', 200) ? { mime: textOf(args, 'mime', 200) } : {}),
            ...(folderToken ? { folderToken } : {}),
            ...(identity ? { as: identity } : {}),
            ...(boolOf(args, 'confirm') ? { confirm: true } : {}),
            ...(boolOf(args, 'dryRun') ? { dryRun: true } : {}),
          })
        }
        if (action === 'download') {
          const fileToken = textOf(args, 'fileToken', 300)
          const url = textOf(args, 'url', 2000)
          const wikiToken = textOf(args, 'wikiToken', 300)
          const outputPath = requiredOf(args, 'output', 1000)
          if (!fileToken && !url && !wikiToken) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'download 需要 fileToken、url 或 wikiToken 之一')
          const entries: Array<[string, FeishuFlagValue]> = [
            ['file-token', fileToken],
            ['url', url],
            ['wiki-token', wikiToken],
            ['output', outputPath],
            ['overwrite', boolOf(args, 'overwrite') ? true : undefined],
          ]
          return await invoke(service, 'drive', '+download', args, entries, { action: 'drive/download' })
        }
        if (action === 'export') {
          const url = textOf(args, 'url', 2000)
          const token = textOf(args, 'token', 500)
          if (!url && !token) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'export 需要 url 或 token')
          const fileExtension = enumArg(args, 'fileExtension', DRIVE_EXPORT_EXTENSIONS, 'pdf') || 'pdf'
          const entries: Array<[string, FeishuFlagValue]> = [
            ['url', url],
            ['token', token],
            ['doc-type', enumArg(args, 'docType', DRIVE_DOC_TYPES)],
            ['file-extension', fileExtension],
            ['output-dir', textOf(args, 'outputDir', 1000)],
          ]
          return await invoke(service, 'drive', '+export', args, entries, { action: 'drive/export' })
        }
        if (action === 'import') {
          const file = requiredOf(args, 'path', 1000)
          const type = enumArg(args, 'type', ['docx', 'sheet', 'bitable', 'slides'] as const, 'docx') || 'docx'
          const entries: Array<[string, FeishuFlagValue]> = [
            ['file', file],
            ['type', type],
            ['folder-token', textOf(args, 'folderToken', 300)],
            ['name', textOf(args, 'name', 200)],
          ]
          return await invoke(service, 'drive', '+import', args, entries, { action: 'drive/import' })
        }
        if (action === 'createFolder') {
          const name = requiredOf(args, 'name', 200)
          const entries: Array<[string, FeishuFlagValue]> = [
            ['name', name],
            ['folder-token', textOf(args, 'folderToken', 300)],
          ]
          return await invoke(service, 'drive', '+create-folder', args, entries, { action: 'drive/create-folder' })
        }
        const token = requiredOf(args, 'token', 2000)
        const command = action === 'members' ? '+member-list' : '+permission-get-setting'
        const entries: Array<[string, FeishuFlagValue]> = [['token', token], ['type', textOf(args, 'type', 40)]]
        return await invoke(service, 'drive', command, args, entries, { action: action === 'members' ? 'drive/members' : 'drive/permission' })
      }),
    }),

    defineTool({
      name: 'feishu_base',
      description: 'Work with Feishu/Lark Base (bitable) tables, fields and records. Actions: tables (list tables), table (get one table), fields (list fields), records (list records with optional filter/sort/projection), get (get records by ID), query (keyword record search), create (batch create records, write), update (batch update records, write), upsert (create or update one record, write), delete (delete records, write). Write actions need confirm=true after approval or dryRun=true to preview. 中文：操作飞书多维表格（Base）的数据表、字段与记录。动作：tables（列出数据表）、table（查看单表）、fields（列出字段）、records（列出记录，可带筛选/排序/字段投影）、get（按记录 ID 读取）、query（关键词搜索记录）、create（批量新增记录，写）、update（批量更新记录，写）、upsert（新增或更新单条记录，写）、delete（删除记录，写）。写操作需在用户确认后传 confirm=true，或先传 dryRun=true 预览。',
      parameters: {
        action: { type: 'string' as const, enum: ['tables', 'table', 'fields', 'records', 'get', 'query', 'create', 'update', 'upsert', 'delete'], required: true, description: '要执行的动作。' },
        baseToken: { type: 'string' as const, required: true, description: '多维表格 token（bascn... 或 URL 解析出的 app token）。' },
        tableId: { type: 'string' as const, description: '数据表 ID（tbl 开头）或名称；除 tables 外大多需要。' },
        recordId: { type: 'string' as const, description: '单条记录 ID；upsert 更新时可选。' },
        recordIds: { type: 'string' as const, description: '多个记录 ID，逗号分隔；get/delete 用。' },
        fields: { type: 'string' as const, description: 'records 的字段投影，逗号分隔字段名或 ID。' },
        filterJson: { type: 'string' as const, description: 'records 的筛选 JSON，如 {"logic":"and","conditions":[["状态","intersects","进行中"]]}。' },
        sortJson: { type: 'string' as const, description: 'records 的排序 JSON，如 [{"field":"更新时间","desc":true}]。' },
        keyword: { type: 'string' as const, description: 'query 的搜索关键词。' },
        searchField: { type: 'string' as const, description: 'query 的搜索字段（名称或 ID，可逗号分隔多个）。' },
        json: { type: 'string' as const, description: 'create/update/upsert/delete/query 的请求 JSON 对象字符串。create 形如 {"create_records":[...]}；update 形如 {"update_records":{...}}；upsert 是单条字段映射 {"Name":"Alice"}。' },
        limit: { type: 'number' as const, description: 'records/query 的条数上限（1–200，默认 100/20）。' },
        offset: { type: 'number' as const, description: 'records 的分页偏移（默认 0）。' },
        ...commonWriteParams,
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => executeTool('feishu_base', textOf(args, 'action', 60), async () => {
        const action = enumArg(args, 'action', ['tables', 'table', 'fields', 'records', 'get', 'query', 'create', 'update', 'upsert', 'delete'] as const)
        const baseToken = requiredOf(args, 'baseToken', 500)
        if (action === 'tables') {
          return await invoke(service, 'base', '+table-list', args, [['base-token', baseToken]], { action: 'base/tables' })
        }
        const tableId = requiredOf(args, 'tableId', 300)
        if (action === 'table') {
          return await invoke(service, 'base', '+table-get', args, [['base-token', baseToken], ['table-id', tableId]], { action: 'base/table' })
        }
        if (action === 'fields') {
          return await invoke(service, 'base', '+field-list', args, [['base-token', baseToken], ['table-id', tableId]], { action: 'base/fields' })
        }
        if (action === 'records') {
          const entries: Array<[string, FeishuFlagValue]> = [
            ['base-token', baseToken],
            ['table-id', tableId],
            ['field-id', listArg(args, 'fields')],
            ['filter-json', optionalJsonObjectArg(args, 'filterJson')],
            ['sort-json', textOf(args, 'sortJson', 20_000)],
            ['limit', intOf(args, 'limit', 100, 1, 200)],
            ['offset', intOf(args, 'offset', 0, 0, 1_000_000)],
          ]
          return await invoke(service, 'base', '+record-list', args, entries, { action: 'base/records' })
        }
        if (action === 'get') {
          const ids = listArg(args, 'recordIds')
          if (ids.length === 0 && textOf(args, 'recordId', 200)) ids.push(textOf(args, 'recordId', 200))
          if (ids.length === 0) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'get 需要 recordId 或 recordIds')
          return await invoke(service, 'base', '+record-get', args, [['base-token', baseToken], ['table-id', tableId], ['record-id', ids]], { action: 'base/get' })
        }
        if (action === 'query') {
          const json = optionalJsonObjectArg(args, 'json')
          if (json) {
            return await invoke(service, 'base', '+record-search', args, [['base-token', baseToken], ['table-id', tableId], ['json', json]], { action: 'base/query' })
          }
          const keyword = requiredOf(args, 'keyword', 500)
          const searchFields = listArg(args, 'searchField')
          if (searchFields.length === 0) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'query 需要 searchField（或直接提供 json）')
          const entries: Array<[string, FeishuFlagValue]> = [
            ['base-token', baseToken],
            ['table-id', tableId],
            ['keyword', keyword],
            ['search-field', searchFields],
            ['limit', intOf(args, 'limit', 20, 1, 200)],
            ['offset', intOf(args, 'offset', 0, 0, 1_000_000)],
          ]
          return await invoke(service, 'base', '+record-search', args, entries, { action: 'base/query' })
        }
        if (action === 'create' || action === 'update') {
          const json = jsonObjectArg(args, 'json')
          const command = action === 'create' ? '+record-batch-create' : '+record-batch-update'
          return await invoke(service, 'base', command, args, [['base-token', baseToken], ['table-id', tableId], ['json', json]], { action: `base/${action}` })
        }
        if (action === 'upsert') {
          const json = jsonObjectArg(args, 'json')
          const entries: Array<[string, FeishuFlagValue]> = [
            ['base-token', baseToken],
            ['table-id', tableId],
            ['record-id', textOf(args, 'recordId', 200)],
            ['json', json],
          ]
          return await invoke(service, 'base', '+record-upsert', args, entries, { action: 'base/upsert' })
        }
        const ids = listArg(args, 'recordIds')
        const json = optionalJsonObjectArg(args, 'json')
        if (ids.length === 0 && !json) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'delete 需要 recordIds 或 json')
        const entries: Array<[string, FeishuFlagValue]> = [
          ['base-token', baseToken],
          ['table-id', tableId],
          ['record-id', ids],
          ['json', json],
        ]
        return await invoke(service, 'base', '+record-delete', args, entries, { action: 'base/delete' })
      }),
    }),

    defineTool({
      name: 'feishu_calendar',
      description: 'Read and manage Feishu/Lark calendar events. Actions: agenda (events in a time range), create (new event with start/end; write), update (modify an event or attendees; write), freebusy (availability in a time range), rsvp (accept/decline/tentative; write), search (search events by keyword). Times are ISO 8601. Write actions need confirm=true after approval or dryRun=true to preview. 中文：读写与管理飞书日程。动作：agenda（时间范围内的日程）、create（用起止时间新建日程，写）、update（修改日程或增删参会人，写）、freebusy（查询忙闲）、rsvp（接受/拒绝/待定回复，写）、search（按关键词搜索日程）。时间用 ISO 8601 格式。写操作需在用户确认后传 confirm=true，或先传 dryRun=true 预览。',
      parameters: {
        action: { type: 'string' as const, enum: ['agenda', 'create', 'update', 'freebusy', 'rsvp', 'search'], required: true, description: '要执行的动作。' },
        start: { type: 'string' as const, description: '开始时间（ISO 8601）；create 必填。' },
        end: { type: 'string' as const, description: '结束时间（ISO 8601）；create 必填。' },
        eventId: { type: 'string' as const, description: '日程事件 ID；update/rsvp 必填。' },
        calendarId: { type: 'string' as const, description: '日历 ID，缺省为主日历。' },
        summary: { type: 'string' as const, description: '日程标题。' },
        description: { type: 'string' as const, description: '日程描述（Markdown，经 stdin 传给 CLI）。' },
        attendeeIds: { type: 'string' as const, description: '参会人 ID，逗号分隔（ou_/oc_/omm_）。' },
        addAttendeeIds: { type: 'string' as const, description: 'update 要新增的参会人 ID，逗号分隔。' },
        removeAttendeeIds: { type: 'string' as const, description: 'update 要移除的参会人 ID，逗号分隔。' },
        rrule: { type: 'string' as const, description: '重复规则（RFC 5545）。' },
        applyTo: { type: 'string' as const, enum: ['single', 'all', 'this-and-following'], description: 'update 重复日程时的生效范围。' },
        rsvpStatus: { type: 'string' as const, enum: ['accept', 'decline', 'tentative'], description: 'rsvp 回复状态。' },
        query: { type: 'string' as const, description: 'search 的关键词。' },
        limit: { type: 'number' as const, description: 'search 的单页条数（1–30）。' },
        pageToken: { type: 'string' as const, description: 'search 的分页游标。' },
        ...commonWriteParams,
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => executeTool('feishu_calendar', textOf(args, 'action', 60), async () => {
        const action = enumArg(args, 'action', ['agenda', 'create', 'update', 'freebusy', 'rsvp', 'search'] as const)
        if (action === 'agenda') {
          const entries: Array<[string, FeishuFlagValue]> = [
            ['start', textOf(args, 'start', 60)],
            ['end', textOf(args, 'end', 60)],
            ['calendar-id', textOf(args, 'calendarId', 300)],
          ]
          return await invoke(service, 'calendar', '+agenda', args, entries, { action: 'calendar/agenda' })
        }
        if (action === 'create') {
          const start = requiredOf(args, 'start', 60)
          const end = requiredOf(args, 'end', 60)
          const description = rawOf(args, 'description', 100_000)
          const entries: Array<[string, FeishuFlagValue]> = [
            ['summary', textOf(args, 'summary', 300)],
            ['start', start],
            ['end', end],
            ['description', description.trim() ? '-' : ''],
            ['attendee-ids', listArg(args, 'attendeeIds').join(',')],
            ['calendar-id', textOf(args, 'calendarId', 300)],
            ['rrule', textOf(args, 'rrule', 1000)],
          ]
          return await invoke(service, 'calendar', '+create', args, entries, { stdin: description, action: 'calendar/create' })
        }
        if (action === 'update') {
          const eventId = requiredOf(args, 'eventId', 300)
          const description = rawOf(args, 'description', 100_000)
          const entries: Array<[string, FeishuFlagValue]> = [
            ['event-id', eventId],
            ['calendar-id', textOf(args, 'calendarId', 300)],
            ['summary', textOf(args, 'summary', 300)],
            ['description', description.trim() ? '-' : ''],
            ['start', textOf(args, 'start', 60)],
            ['end', textOf(args, 'end', 60)],
            ['add-attendee-ids', listArg(args, 'addAttendeeIds').join(',')],
            ['remove-attendee-ids', listArg(args, 'removeAttendeeIds').join(',')],
            ['rrule', textOf(args, 'rrule', 1000)],
            ['apply-to', enumArg(args, 'applyTo', ['single', 'all', 'this-and-following'] as const)],
          ]
          return await invoke(service, 'calendar', '+update', args, entries, { stdin: description, action: 'calendar/update' })
        }
        if (action === 'freebusy') {
          const entries: Array<[string, FeishuFlagValue]> = [['start', textOf(args, 'start', 60)], ['end', textOf(args, 'end', 60)]]
          return await invoke(service, 'calendar', '+freebusy', args, entries, { action: 'calendar/freebusy' })
        }
        if (action === 'rsvp') {
          const eventId = requiredOf(args, 'eventId', 300)
          const rsvpStatus = enumArg(args, 'rsvpStatus', ['accept', 'decline', 'tentative'] as const, 'accept') || 'accept'
          const entries: Array<[string, FeishuFlagValue]> = [
            ['event-id', eventId],
            ['rsvp-status', rsvpStatus],
            ['calendar-id', textOf(args, 'calendarId', 300)],
          ]
          return await invoke(service, 'calendar', '+rsvp', args, entries, { action: 'calendar/rsvp' })
        }
        const entries: Array<[string, FeishuFlagValue]> = [
          ['query', textOf(args, 'query', 300)],
          ['start', textOf(args, 'start', 60)],
          ['end', textOf(args, 'end', 60)],
          ['calendar-id', textOf(args, 'calendarId', 300)],
          ['page-size', intOf(args, 'limit', 20, 1, 30)],
          ['page-token', textOf(args, 'pageToken', 500)],
        ]
        return await invoke(service, 'calendar', '+search-event', args, entries, { action: 'calendar/search' })
      }),
    }),

    defineTool({
      name: 'feishu_meeting',
      description: 'Inspect Feishu/Lark video meetings and meeting artifacts. Actions: active (list ongoing meetings), history (search past meetings), detail (meeting details by ID), participants (participants of a meeting, via detail), notes (meeting notes/artifacts), transcript (minutes transcript by minute token), recording (recording info by meeting ID). All actions are read-only. 中文：查询飞书视频会议与会议产物。动作：active（进行中的会议）、history（搜索历史会议）、detail（按会议 ID 查详情）、participants（查询参会人，走会议详情）、notes（会议纪要/产物）、transcript（按妙记 token 读取转写）、recording（按会议 ID 查录制信息）。全部为只读动作。',
      parameters: {
        action: { type: 'string' as const, enum: ['active', 'history', 'detail', 'participants', 'notes', 'transcript', 'recording'], required: true, description: '要执行的动作。' },
        meetingId: { type: 'string' as const, description: '单个会议 ID。' },
        meetingIds: { type: 'string' as const, description: '多个会议 ID，逗号分隔。' },
        minuteToken: { type: 'string' as const, description: '妙记 token；transcript 用。' },
        minuteTokens: { type: 'string' as const, description: '多个妙记 token，逗号分隔。' },
        query: { type: 'string' as const, description: 'history 的搜索关键词。' },
        start: { type: 'string' as const, description: 'history 的开始时间（ISO 8601 或 YYYY-MM-DD）。' },
        end: { type: 'string' as const, description: 'history 的结束时间。' },
        userId: { type: 'string' as const, description: 'active 时以 bot 身份查询指定用户（open_id）。' },
        outputDir: { type: 'string' as const, description: 'notes/transcript 产物的本地输出目录。' },
        limit: { type: 'number' as const, description: 'history 的单页条数（1–30）。' },
        pageToken: { type: 'string' as const, description: 'history 的分页游标。' },
        as: commonWriteParams.as,
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => executeTool('feishu_meeting', textOf(args, 'action', 60), async () => {
        const action = enumArg(args, 'action', ['active', 'history', 'detail', 'participants', 'notes', 'transcript', 'recording'] as const)
        if (action === 'active') {
          const entries: Array<[string, FeishuFlagValue]> = [['user-id', idOf(args, 'userId', 'ou_')]]
          return await invoke(service, 'vc', '+meeting-list-active', args, entries, { action: 'meeting/active' })
        }
        if (action === 'history') {
          const entries: Array<[string, FeishuFlagValue]> = [
            ['query', textOf(args, 'query', 300)],
            ['start', textOf(args, 'start', 60)],
            ['end', textOf(args, 'end', 60)],
            ['page-size', intOf(args, 'limit', 15, 1, 30)],
            ['page-token', textOf(args, 'pageToken', 500)],
          ]
          return await invoke(service, 'vc', '+search', args, entries, { action: 'meeting/history' })
        }
        const meetingIds = listArg(args, 'meetingIds')
        if (meetingIds.length === 0 && textOf(args, 'meetingId', 200)) meetingIds.push(textOf(args, 'meetingId', 200))
        if (action === 'detail' || action === 'participants') {
          if (meetingIds.length === 0) throw new FeishuError('FEISHU_INVALID_ARGUMENT', `${action} 需要 meetingId 或 meetingIds`)
          return await invoke(service, 'vc', '+detail', args, [['meeting-ids', meetingIds.join(',')]], { action: `meeting/${action}` })
        }
        if (action === 'notes') {
          const minuteTokens = listArg(args, 'minuteTokens')
          if (minuteTokens.length === 0 && textOf(args, 'minuteToken', 200)) minuteTokens.push(textOf(args, 'minuteToken', 200))
          if (meetingIds.length === 0 && minuteTokens.length === 0) {
            throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'notes 需要 meetingId/meetingIds 或 minuteToken/minuteTokens')
          }
          const entries: Array<[string, FeishuFlagValue]> = [
            ['meeting-ids', meetingIds.join(',')],
            ['minute-tokens', minuteTokens.join(',')],
            ['output-dir', textOf(args, 'outputDir', 1000)],
          ]
          return await invoke(service, 'vc', '+notes', args, entries, { action: 'meeting/notes' })
        }
        if (action === 'transcript') {
          const minuteTokens = listArg(args, 'minuteTokens')
          if (minuteTokens.length === 0 && textOf(args, 'minuteToken', 200)) minuteTokens.push(textOf(args, 'minuteToken', 200))
          if (minuteTokens.length === 0) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'transcript 需要 minuteToken 或 minuteTokens')
          const entries: Array<[string, FeishuFlagValue]> = [
            ['minute-tokens', minuteTokens.join(',')],
            ['transcript', true],
            ['output-dir', textOf(args, 'outputDir', 1000)],
          ]
          return await invoke(service, 'minutes', '+detail', args, entries, { action: 'meeting/transcript' })
        }
        if (meetingIds.length === 0) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'recording 需要 meetingId 或 meetingIds')
        return await invoke(service, 'vc', '+recording', args, [['meeting-ids', meetingIds.join(',')]], { action: 'meeting/recording' })
      }),
    }),

    defineTool({
      name: 'feishu_mail',
      description: 'Browse and compose Feishu/Lark Mail. Actions: list (recent mails, optional folder/unreadOnly), search (full-text search with query up to 50 chars), get (read one message by messageId), send (compose a new mail; saves a draft unless send=true), reply (reply to a message; draft unless send=true), draft (create a standalone draft). send/reply/draft are writes and need confirm=true after approval or dryRun=true to preview. 中文：浏览与撰写飞书邮箱邮件。动作：list（最近邮件，可按 folder/unreadOnly 过滤）、search（全文搜索，query 最多 50 字）、get（按 messageId 读取一封邮件）、send（撰写新邮件，默认存草稿，send=true 才立即发送）、reply（回复邮件，默认草稿，send=true 才发送）、draft（创建独立草稿）。send/reply/draft 是写操作，需要用户确认后传 confirm=true，或先传 dryRun=true 预览。',
      parameters: {
        action: { type: 'string' as const, enum: ['list', 'search', 'get', 'send', 'reply', 'draft'], required: true, description: '要执行的动作。' },
        messageId: { type: 'string' as const, description: '邮件消息 ID；get/reply 必填。' },
        query: { type: 'string' as const, description: 'search 关键词（最多 50 字）。' },
        folder: { type: 'string' as const, description: 'list 的文件夹过滤（如 INBOX）。' },
        unreadOnly: { type: 'boolean' as const, description: 'list 只看未读邮件。' },
        max: { type: 'number' as const, description: 'list/search 的最大条数（1–100，默认 20）。' },
        mailbox: { type: 'string' as const, description: '邮箱地址，缺省为当前用户（me）。' },
        to: { type: 'string' as const, description: '收件人邮箱，逗号分隔。' },
        cc: { type: 'string' as const, description: '抄送邮箱，逗号分隔。' },
        bcc: { type: 'string' as const, description: '密送邮箱，逗号分隔。' },
        subject: { type: 'string' as const, description: '邮件主题；send/draft 用。' },
        body: { type: 'string' as const, description: '邮件正文（HTML 或纯文本）；send/reply/draft 用。' },
        send: { type: 'boolean' as const, description: 'send/reply 时为 true 表示立即发送（--confirm-send）；否则只存草稿。' },
        ...commonWriteParams,
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => executeTool('feishu_mail', textOf(args, 'action', 60), async () => {
        const action = enumArg(args, 'action', ['list', 'search', 'get', 'send', 'reply', 'draft'] as const)
        if (action === 'list') {
          const entries: Array<[string, FeishuFlagValue]> = [
            ['folder', textOf(args, 'folder', 100)],
            ['is-unread', boolOf(args, 'unreadOnly') ? true : undefined],
            ['max', intOf(args, 'max', 20, 1, 100)],
            ['mailbox', textOf(args, 'mailbox', 200)],
          ]
          return await invoke(service, 'mail', '+triage', args, entries, { action: 'mail/list' })
        }
        if (action === 'search') {
          const query = requiredOf(args, 'query', 50)
          const entries: Array<[string, FeishuFlagValue]> = [
            ['query', query],
            ['max', intOf(args, 'max', 20, 1, 100)],
            ['mailbox', textOf(args, 'mailbox', 200)],
          ]
          return await invoke(service, 'mail', '+triage', args, entries, { action: 'mail/search' })
        }
        if (action === 'get') {
          const messageId = requiredOf(args, 'messageId', 500)
          const entries: Array<[string, FeishuFlagValue]> = [
            ['message-id', messageId],
            ['mailbox', textOf(args, 'mailbox', 200)],
            ['html', false],
          ]
          return await invoke(service, 'mail', '+message', args, entries, { action: 'mail/get' })
        }
        const to = listArg(args, 'to')
        const cc = listArg(args, 'cc')
        const bcc = listArg(args, 'bcc')
        if (action === 'send' || action === 'draft') {
          if (to.length === 0) throw new FeishuError('FEISHU_INVALID_ARGUMENT', `${action} 需要至少一个收件人（to）`)
          const body = requiredOf(args, 'body', 100_000)
          const entries: Array<[string, FeishuFlagValue]> = [
            ['to', to],
            ['cc', cc],
            ['bcc', bcc],
            ['subject', textOf(args, 'subject', 500)],
            ['body', body],
            ['mailbox', textOf(args, 'mailbox', 200)],
          ]
          if (action === 'send') {
            entries.push(['confirm-send', boolOf(args, 'send') ? true : undefined])
            return await invoke(service, 'mail', '+send', args, entries, { action: 'mail/send' })
          }
          return await invoke(service, 'mail', '+draft-create', args, entries, { action: 'mail/draft' })
        }
        const messageId = requiredOf(args, 'messageId', 500)
        const body = requiredOf(args, 'body', 100_000)
        const entries: Array<[string, FeishuFlagValue]> = [
          ['message-id', messageId],
          ['body', body],
          ['to', to],
          ['cc', cc],
          ['bcc', bcc],
          ['mailbox', textOf(args, 'mailbox', 200)],
          ['confirm-send', boolOf(args, 'send') ? true : undefined],
        ]
        return await invoke(service, 'mail', '+reply', args, entries, { action: 'mail/reply' })
      }),
    }),

    defineTool({
      name: 'feishu_task',
      description: 'Read and manage Feishu/Lark Tasks. Actions: list (my tasks, optional query/completedOnly), search (search tasks by keyword), create (new task with summary, optional due/assignee/follower/tasklistId; write), update (change task summary/description/due; write), complete (mark done; write), reopen (reopen a completed task; write). Write actions need confirm=true after approval or dryRun=true to preview. 中文：读写与管理飞书任务。动作：list（我的任务，可按 query/completedOnly 过滤）、search（按关键词搜索任务）、create（新建任务，可带 due/assignee/follower/tasklistId，写）、update（修改任务标题/描述/截止时间，写）、complete（标记完成，写）、reopen（重新打开，写）。写操作需在用户确认后传 confirm=true，或先传 dryRun=true 预览。',
      parameters: {
        action: { type: 'string' as const, enum: ['list', 'search', 'create', 'update', 'complete', 'reopen'], required: true, description: '要执行的动作。' },
        taskId: { type: 'string' as const, description: '任务 GUID 或任务链接；update/complete/reopen 必填。' },
        query: { type: 'string' as const, description: 'list/search 的关键词。' },
        completedOnly: { type: 'boolean' as const, description: 'list/search 只看已完成任务。' },
        summary: { type: 'string' as const, description: '任务标题；create 必填，update 可选。' },
        description: { type: 'string' as const, description: '任务描述。' },
        due: { type: 'string' as const, description: '截止时间（ISO 8601 / date:YYYY-MM-DD / 相对时间如 +2d）。' },
        assignee: { type: 'string' as const, description: '负责人 open_id（ou_）或应用 ID（cli_）。' },
        follower: { type: 'string' as const, description: '关注人 open_id 或应用 ID。' },
        tasklistId: { type: 'string' as const, description: 'create 时加入的任务清单 ID 或链接。' },
        ...commonWriteParams,
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => executeTool('feishu_task', textOf(args, 'action', 60), async () => {
        const action = enumArg(args, 'action', ['list', 'search', 'create', 'update', 'complete', 'reopen'] as const)
        if (action === 'list') {
          const entries: Array<[string, FeishuFlagValue]> = [
            ['query', textOf(args, 'query', 300)],
            ['complete', boolOf(args, 'completedOnly') ? true : undefined],
          ]
          return await invoke(service, 'task', '+get-my-tasks', args, entries, { action: 'task/list' })
        }
        if (action === 'search') {
          const entries: Array<[string, FeishuFlagValue]> = [
            ['query', textOf(args, 'query', 300)],
            ['completed', boolOf(args, 'completedOnly') ? true : undefined],
            ['assignee', listArg(args, 'assignee').join(',')],
          ]
          return await invoke(service, 'task', '+search', args, entries, { action: 'task/search' })
        }
        if (action === 'create') {
          const summary = requiredOf(args, 'summary', 500)
          const entries: Array<[string, FeishuFlagValue]> = [
            ['summary', summary],
            ['description', textOf(args, 'description', 10_000)],
            ['due', textOf(args, 'due', 100)],
            ['assignee', textOf(args, 'assignee', 200)],
            ['follower', textOf(args, 'follower', 200)],
            ['tasklist-id', textOf(args, 'tasklistId', 300)],
          ]
          return await invoke(service, 'task', '+create', args, entries, { action: 'task/create' })
        }
        const taskId = requiredOf(args, 'taskId', 500)
        if (action === 'update') {
          const entries: Array<[string, FeishuFlagValue]> = [
            ['task-id', taskId],
            ['summary', textOf(args, 'summary', 500)],
            ['description', textOf(args, 'description', 10_000)],
            ['due', textOf(args, 'due', 100)],
          ]
          return await invoke(service, 'task', '+update', args, entries, { action: 'task/update' })
        }
        return await invoke(service, 'task', action === 'complete' ? '+complete' : '+reopen', args, [['task-id', taskId]], { action: `task/${action}` })
      }),
    }),

    defineTool({
      name: 'feishu_whiteboard',
      description: 'Read and edit Feishu/Lark whiteboards. Actions: get (export raw/svg/source content to stdout), export (export as preview image, svg, source or raw to output path), update (replace or overwrite whiteboard content from Mermaid/PlantUML/SVG/raw source; write). update needs confirm=true after approval or dryRun=true to preview. 中文：读写飞书画板。动作：get（把 raw/svg/source 内容输出到 stdout）、export（导出为预览图、SVG、源码或 raw 到 output 路径）、update（用 Mermaid/PlantUML/SVG/raw 内容更新画板，写）。update 需要用户确认后传 confirm=true，或先传 dryRun=true 预览。',
      parameters: {
        action: { type: 'string' as const, enum: ['get', 'export', 'update'], required: true, description: '要执行的动作。' },
        whiteboardToken: { type: 'string' as const, required: true, description: '画板 token。' },
        outputType: { type: 'string' as const, enum: [...WHITEBOARD_OUTPUT_TYPES], description: 'export 的输出类型：preview/svg/source/raw；get 默认 raw，export 默认 svg。' },
        output: { type: 'string' as const, description: 'export 的本地输出路径（preview 必填）。' },
        content: { type: 'string' as const, description: 'update 的画板内容（经 stdin 传给 --source -）。' },
        inputFormat: { type: 'string' as const, enum: [...WHITEBOARD_INPUT_FORMATS], description: 'update 的输入格式，默认 mermaid。' },
        overwrite: { type: 'boolean' as const, description: 'export 覆盖已有文件；update 时清空现有内容再写入。' },
        ...commonWriteParams,
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => executeTool('feishu_whiteboard', textOf(args, 'action', 60), async () => {
        const action = enumArg(args, 'action', ['get', 'export', 'update'] as const)
        const whiteboardToken = requiredOf(args, 'whiteboardToken', 300)
        if (action === 'get' || action === 'export') {
          const outputType = enumArg(args, 'outputType', WHITEBOARD_OUTPUT_TYPES, action === 'get' ? 'raw' : 'svg') || (action === 'get' ? 'raw' : 'svg')
          const output = textOf(args, 'output', 1000)
          if (action === 'export' && outputType === 'preview' && !output) {
            throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'export 预览图（preview）需要 output 路径')
          }
          const entries: Array<[string, FeishuFlagValue]> = [
            ['whiteboard-token', whiteboardToken],
            ['output-type', outputType],
            ['output', output],
            ['overwrite', boolOf(args, 'overwrite') ? true : undefined],
          ]
          return await invoke(service, 'whiteboard', '+export', args, entries, { action: `whiteboard/${action}` })
        }
        const content = rawOf(args, 'content', 5 * 1024 * 1024)
        if (!content.trim()) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'update 需要 content')
        const inputFormat = enumArg(args, 'inputFormat', WHITEBOARD_INPUT_FORMATS, 'mermaid') || 'mermaid'
        const entries: Array<[string, FeishuFlagValue]> = [
          ['whiteboard-token', whiteboardToken],
          ['input-format', inputFormat],
          ['overwrite', boolOf(args, 'overwrite') ? true : undefined],
          ['source', '-'],
        ]
        return await invoke(service, 'whiteboard', '+update', args, entries, { stdin: content, action: 'whiteboard/update' })
      }),
    }),

    defineTool({
      name: 'feishu_cli',
      description: 'Fallback for calling an allowlisted lark-cli shortcut that the dedicated feishu_* tools do not cover. Pass service (im/docs/drive/base/calendar/vc/minutes/mail/task/whiteboard), command (a +shortcut from the whitelist) and params as a JSON object of flags (without --). Raw api paths, unknown shortcuts and reserved flags (as/dry-run/format/yes/jq) are rejected; high-risk writes still require confirm=true or dryRun=true. 中文：兜底调用白名单内的 lark-cli shortcut（专用 feishu_* 工具未覆盖时使用）。传 service（im/docs/drive/base/calendar/vc/minutes/mail/task/whiteboard）、command（白名单里的 +shortcut）与 params（flag 名到值的 JSON 对象，不带 --）。拒绝裸 api 路径、未知 shortcut 与保留 flag（as/dry-run/format/yes/jq）；高风险写操作仍需要 confirm=true 或 dryRun=true。',
      parameters: {
        service: { type: 'string' as const, enum: [...FEISHU_SHORTCUT_SERVICES], required: true, description: 'shortcut 所属服务。' },
        command: { type: 'string' as const, required: true, description: '白名单内的 +shortcut，例如 +messages-search。' },
        params: { type: 'string' as const, description: 'flag 映射的 JSON 对象字符串，例如 {"query":"周报","page-size":10}。' },
        stdin: { type: 'string' as const, description: '可选：写入子进程 stdin 的内容（如文档正文、画板源码）。' },
        as: commonWriteParams.as,
        confirm: commonWriteParams.confirm,
        dryRun: commonWriteParams.dryRun,
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => executeTool('feishu_cli', `${textOf(args, 'service', 40)} ${textOf(args, 'command', 80)}`, async () => {
        const rawService = enumArg(args, 'service', FEISHU_SHORTCUT_SERVICES)
        if (!rawService) throw new FeishuError('FEISHU_INVALID_ARGUMENT', '缺少 service')
        const serviceName: FeishuShortcutService = rawService
        const command = requiredOf(args, 'command', 80)
        if (!/^\+[a-z][a-z0-9_-]*$/.test(command)) {
          throw new FeishuError('FEISHU_COMMAND_NOT_ALLOWED', `只接受白名单内的 +shortcut，不接受裸 api 路径：${command}`, { hint: '例如 service=im, command=+messages-search' })
        }
        if (!FEISHU_ALLOWED_SHORTCUTS[serviceName].includes(command)) {
          throw new FeishuError('FEISHU_COMMAND_NOT_ALLOWED', `shortcut 不在白名单内：${serviceName} ${command}`, { hint: `可用命令：${FEISHU_ALLOWED_SHORTCUTS[serviceName].join(', ')}` })
        }
        const paramsRaw = textOf(args, 'params', 16_000)
        const flags: Record<string, FeishuFlagValue> = {}
        if (paramsRaw) {
          let parsed: unknown
          try {
            parsed = JSON.parse(paramsRaw)
          } catch {
            throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'params 不是合法 JSON 对象')
          }
          if (!isRecord(parsed)) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'params 必须是 JSON 对象')
          const entries = Object.entries(parsed)
          if (entries.length > 40) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'params 参数过多（最多 40 个）')
          for (const [name, value] of entries) {
            if (!FLAG_NAME_PATTERN.test(name) || RESERVED_CLI_FLAGS.has(name)) {
              throw new FeishuError('FEISHU_INVALID_ARGUMENT', `不支持的参数名：${name}`, { hint: '保留参数 as/dry-run/format/yes/jq 由工具统一管理' })
            }
            if (typeof value === 'string') {
              flags[name] = value.slice(0, 8000)
            } else if (typeof value === 'number' && Number.isFinite(value)) {
              flags[name] = value
            } else if (typeof value === 'boolean') {
              flags[name] = value
            } else if (Array.isArray(value) && value.every((item): item is string => typeof item === 'string')) {
              flags[name] = value.slice(0, 100).map(item => item.slice(0, 2000))
            } else {
              throw new FeishuError('FEISHU_INVALID_ARGUMENT', `参数 ${name} 的值只能是字符串、数字、布尔或字符串数组`)
            }
          }
        }
        const identity = identityArg(args)
        const stdin = typeof args.stdin === 'string' ? args.stdin : undefined
        const call: FeishuShortcutCall = {
          service: serviceName,
          command,
          flags,
          action: `cli ${serviceName} ${command}`,
          ...(identity ? { identity } : {}),
          ...(stdin !== undefined ? { stdin } : {}),
          ...(boolOf(args, 'confirm') ? { confirm: true } : {}),
          ...(boolOf(args, 'dryRun') ? { dryRun: true } : {}),
        }
        return await service.runShortcut(call)
      }),
    }),
  ]
}

export default feishuTools
