/**
 * 知识库维护工具：把面板里已有的维护动作（导入重试/取消、编辑、重建索引、目录整理与回滚、
 * 元数据补全、别名、设置、会话生成、工具目录、待落库忽略）补成 Agent 可调用的一个工具，
 * 注册后随 /mcp 自动暴露。所有动作只走普通参数（不使用 IncomingMessage 上传通道）。
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { KnowledgeService } from './service.js'
import { validateAliases } from './query-rewrite.js'
import { reorganize, rollbackReorganize } from './storage-reorganize.js'
import { atomic } from './store.js'
import { record, strOf, text } from './narrow.js'
import { redacted } from './knowledge-prompts.js'

/** 单次输出上限：结果一律截断成有界纯文本，避免整库内容灌进上下文。 */
const OUTPUT_LIMIT = 8000
const ACTIONS = ['import_retry', 'import_cancel', 'edit', 'rebuild', 'storage_reorganize', 'storage_rollback',
  'metadata_start', 'metadata_cancel', 'aliases_save', 'settings_update', 'generate', 'generate_cancel',
  'tool_save', 'tool_remove', 'tool_detect', 'pending_dismiss'] as const
/** 无条件需要确认的不可逆或高代价动作。 */
const NEEDS_CONFIRM = new Set(['rebuild', 'storage_rollback', 'tool_remove'])

/** 某动作在给定参数下是否要求 confirm=true；storage_reorganize 仅 preview=false 时需要。 */
function needsConfirm(action: string, payload?: Record<string, unknown>): boolean {
  if (NEEDS_CONFIRM.has(action)) return true
  return action === 'storage_reorganize' && payload?.preview === false
}

const description = '维护本地知识库（导入/编辑/索引/存储/元数据/别名/设置/生成/工具目录/待落库）。'
  + 'action 必填；id 按动作传任务、导入、知识、会话、工具或待落库 ID；编辑用 title/body/expected（expected 为读取时的 updatedAt）；'
  + '复杂参数放 payloadJson（JSON 对象），例如 aliases_save 传 {"别名":["同义词"]}、settings_update 传 {"mode":"export"}、'
  + 'storage_reorganize 传 {"preview":false}、tool_save 传工具字段、generate 传 {"mode":"ai"}、edit 可带 tags/project/visibility。'
  + 'rebuild、storage_rollback、storage_reorganize(preview=false) 与 tool_remove 不可逆或会改动大量文件，必须先得到用户明确授权再传 confirm=true。'
  + '英文: Maintain the local knowledge base (import retry/cancel, edit, rebuild, storage reorganize/rollback, metadata jobs, aliases, settings, generation, tool catalog, pending dismissal). '
  + 'action is required; pass ids through id; put complex bodies in payloadJson, e.g. aliases_save {"alias":["synonym"]}, settings_update {"mode":"export"}, storage_reorganize {"preview":false}. '
  + 'rebuild, storage_rollback, storage_reorganize with preview=false and tool_remove are irreversible or touch many files: obtain explicit user authorization first, then pass confirm=true. '
  + 'Example: {"action":"import_retry","id":"<import job id>"}.'

function payloadOf(value: unknown): Record<string, unknown> {
  const raw = strOf(value).trim()
  if (!raw) return {}
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { throw new Error('payloadJson 不是合法 JSON') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('payloadJson 必须是 JSON 对象')
  return record(parsed)
}

/** 有界纯文本输出：脱敏、转义尖括号，超长截断。 */
function bounded(value: unknown): string {
  const escapes: Record<string, string> = { '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' }
  let out: string
  try { out = JSON.stringify(value) ?? 'null' } catch { out = String(value) }
  out = redacted(out).replace(/[<>&]/g, ch => escapes[ch] ?? ch)
  return out.length > OUTPUT_LIMIT ? out.slice(0, OUTPUT_LIMIT) + '…[truncated]' : out
}

export function knowledgeAdminTools(service: KnowledgeService) {
  const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] }
  return [defineTool({
    name: 'knowledge_admin',
    description,
    parameters: {
      action: { type: 'string', required: true, enum: [...ACTIONS], description: '要执行的知识库维护动作' },
      id: { type: 'string', description: '目标 ID：导入任务、知识、会话、生成任务、工具或待落库会话' },
      title: { type: 'string', description: 'edit：新标题（留空保持原值）' },
      body: { type: 'string', description: 'edit：新正文（Markdown）' },
      expected: { type: 'string', description: 'edit：读取时的 updatedAt，用于并发校验；不一致会拒绝保存' },
      archived: { type: 'boolean', description: 'edit：true 归档，false 取消归档' },
      payloadJson: { type: 'string', description: '动作参数的 JSON 对象，如 {"preview":false} 或 {"mode":"export"}' },
    },
    output,
    execute: async (args: Record<string, unknown>) => {
      const action = strOf(args.action)
      if (!(ACTIONS as readonly string[]).includes(action)) throw new Error('未知知识库维护动作：' + (action || '(空)'))
      const id = strOf(args.id)
      const payload = payloadOf(args.payloadJson)
      if (needsConfirm(action, payload) && payload.confirm !== true) throw new Error(action + ' 需要用户明确授权：确认后传 payloadJson {"confirm":true}')
      const needId = (): string => { if (!id) throw new Error(action + ' 需要 id'); return id }
      const store = service.store
      switch (action) {
        case 'import_retry': return bounded(await service.imports.retry(needId()))
        case 'import_cancel': return bounded(service.imports.cancel(needId()))
        case 'edit': {
          const body = args.body
          const title = args.title
          if (typeof body !== 'string' || typeof title !== 'string') throw new Error('edit 需要 title 与 body 字符串')
          const expected = text(args.expected)
          const next = await service.mutations.run(async () => {
            const entry = await store.edit(needId(), body, title, expected, args.archived === true)
            const patch: Partial<typeof entry> = {}
            if (payload.tags !== undefined) patch.tags = Array.isArray(payload.tags) ? payload.tags.map(tag => text(tag).trim()).filter(Boolean).slice(0, 12) : text(payload.tags).split(/[,，]/).map(tag => tag.trim()).filter(Boolean).slice(0, 12)
            if (payload.project !== undefined) patch.project = text(payload.project).trim()
            if (payload.visibility !== undefined) patch.visibility = text(payload.visibility) === 'public' ? 'public' : 'private'
            if (Object.keys(patch).length) { Object.assign(entry, patch); entry.updatedAt = new Date().toISOString(); await store.save(entry) }
            return entry
          })
          return bounded({ id: next.id, title: next.title, archived: next.archived, updatedAt: next.updatedAt })
        }
        case 'rebuild': {
          if (service.imports.busy) throw new Error('请等待文件导入完成')
          if (service.jobs.some(job => ['running', 'queued'].includes(job.status))) throw new Error('请等待落库完成后重建索引')
          const result = await service.mutations.run(() => store.rebuild())
          return bounded({ count: result.count, warnings: result.warnings.slice(0, 20), warningTotal: result.warnings.length })
        }
        case 'storage_reorganize': {
          if (service.imports.busy || service.jobs.some(job => ['running', 'queued'].includes(job.status)) || service.metadataJobs.status === 'running') throw new Error('请等待后台任务结束')
          const preview = payload.preview !== false
          const result = await service.mutations.run(() => reorganize(store, preview))
          return bounded({ preview: result.preview, moved: result.moved.slice(0, 50), movedTotal: result.moved.length, backup: record(result).backup })
        }
        case 'storage_rollback': {
          if (service.imports.busy || service.jobs.some(job => ['running', 'queued'].includes(job.status)) || service.metadataJobs.status === 'running') throw new Error('请等待后台任务结束')
          return bounded(await service.mutations.run(() => rollbackReorganize(store)))
        }
        case 'metadata_start': {
          if (service.imports.busy) throw new Error('请等待文件导入完成')
          service.metadataJobs.start()
          return bounded({ ok: true, status: service.metadataJobs.status })
        }
        case 'metadata_cancel': {
          service.metadataJobs.cancel()
          return bounded({ ok: true, status: service.metadataJobs.status })
        }
        case 'aliases_save': {
          const aliases = validateAliases(payload)
          await service.mutations.run(() => atomic(store.local('.awbotdsh-kb/aliases.json'), JSON.stringify(aliases, null, 2)))
          return bounded({ ok: true, groups: Object.keys(aliases).length })
        }
        case 'settings_update': {
          if (!Object.keys(payload).length) throw new Error('settings_update 需要在 payloadJson 里提供设置字段')
          return bounded(await service.updateSettings(payload))
        }
        case 'generate': {
          const mode = strOf(payload.mode)
          if (mode && !['ai', 'export'].includes(mode)) throw new Error('generate 的 mode 只接受 ai / export')
          const job = await service.generate(needId(), mode ? mode as 'ai' | 'export' : undefined)
          return bounded({ id: job.id, status: job.status, stage: job.stage, sessionId: job.sessionId })
        }
        case 'generate_cancel': return bounded(service.cancel(needId()))
        case 'tool_save': {
          if (!Object.keys(payload).length) throw new Error('tool_save 需要在 payloadJson 里提供工具字段（如 name/category/path）')
          return bounded(await service.mutations.run(() => store.saveTool(payload)))
        }
        case 'tool_remove': {
          await service.mutations.run(() => store.removeTool(needId()))
          return bounded({ ok: true, id })
        }
        case 'tool_detect': return bounded(await service.mutations.run(() => service.detect(needId())))
        case 'pending_dismiss': {
          await service.mutations.run(async () => { Reflect.deleteProperty(service.pending, needId()); await service.persistPending() })
          return bounded({ ok: true, id })
        }
        default: throw new Error('未知知识库维护动作：' + action)
      }
    },
  })]
}

/** 供测试与调用方判断某动作是否属于需确认的破坏性动作；storage_reorganize 传入 payload 判断 preview。 */
export function knowledgeAdminNeedsConfirm(action: string, payload?: Record<string, unknown>): boolean {
  return needsConfirm(action, payload)
}
