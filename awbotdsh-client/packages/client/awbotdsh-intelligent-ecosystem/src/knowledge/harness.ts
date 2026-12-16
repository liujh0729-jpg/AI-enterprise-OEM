import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type { LlmCallConfig, MessageId, RequestMessage } from '@deepseek-ai/dsh-llm'
import { num, record, strOf, text } from './narrow.js'
import type { Host, Message, Snapshot } from './types.js'

/** 会话头部的最小可用面（宿主 sessions / sessionPersistence 未在本包声明类型）。 */
interface SessionHeaderLike { id?: string; title?: string; cwd?: string; createdAt?: number }
interface LiveSession { id: string; header: SessionHeaderLike; snapshotEvents(): unknown[] }
interface SessionsService { list(): Iterable<LiveSession>; get(id: string): LiveSession | undefined }
interface PersistedRow { header: SessionHeaderLike & { id: string } }
interface PersistenceService {
  list(): Promise<PersistedRow[]>
  open(id: string, mode: string): Promise<{
    header: SessionHeaderLike & { id: string }
    read(): Promise<{ events?: unknown[] }>
    close(): Promise<void>
  }>
}
interface AgentsService { get(id: string): { status?: string } | undefined }
interface SessionCatalogRow {
  sessionId: string
  blank?: unknown
  cwd?: string
  updatedAt?: number
  running?: boolean
  projections?: { values?: { title?: string } }
}
/** 宿主 sessionController 的最小调用面；index.ts 注入 catalog 闭包时复用。 */
export interface SessionCatalog { list(input: {}): Promise<{ items: SessionCatalogRow[] }> }

/** 消息正文只取 text 块；非数组内容按空文本处理。 */
function textContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(record).filter(block => block.type === 'text').map(block => strOf(block.text)).join('\n')
}

function message(role: 'system' | 'user', textBody: string): RequestMessage {
  const id = randomUUID() as MessageId
  return role === 'system'
    ? { id, role, content: [{ type: 'text', text: textBody }], source: { kind: 'system-prompt' } }
    : { id, role, content: [{ type: 'text', text: textBody }], source: { kind: 'user' } }
}

/** 从原始事件序列折叠出面板/整理用的会话快照。 */
export function snapshotEvents(id: string, header: SessionHeaderLike, events: unknown[]): Snapshot {
  const rows = events.map(record)
  const messages: Message[] = rows.flatMap((event) => {
    const type = text(event.type)
    if (!['user/message', 'assistant/message', 'tool/result'].includes(type)) return []
    const msg = type === 'user/message' ? record(event.data) : record(record(event.data).message)
    const textValue = textContent(msg.content)
    if (!textValue.trim()) return []
    const messageId = text(msg.id)
    return [{ seq: num(event.seq), ...(messageId ? { id: messageId } : {}), role: text(msg.role) || type.split('/')[0], text: textValue }]
  })
  const titles = rows.filter(event => text(event.type) === 'session/title')
  const modelEvents = rows.filter(event => text(event.type) === 'request/header')
  const last = record(record(record(record(modelEvents.at(-1)).data).header).config)
  const provider = text(last.provider)
  const model = text(last.model)
  const reasoning = text(last.reasoningEffort)
  const firstUser = messages.find(m => m.role === 'user')?.text.slice(0, 65)
  return {
    id,
    title: text(record(record(titles.at(-1)).data).title) || header.title || firstUser || id,
    cwd: header.cwd,
    messages,
    lastSeq: rows.length ? num(rows.at(-1)?.seq, -1) : -1,
    ...(provider && model
      ? { model: { provider, model, ...(reasoning ? { reasoningEffort: reasoning } : {}) } }
      : {}),
  }
}

export function harnessHost(ctx: Context, catalog?: () => SessionCatalog | undefined): Host {
  const cache = new Map<string, { rows: PersistedRow[]; at: number }>()
  return {
    async listSessions() {
      const controller = catalog?.()
      if (controller) {
        const result = await controller.list({})
        return result.items.filter(row => !row.blank).map(row => ({
          id: row.sessionId,
          title: row.projections?.values?.title || row.sessionId,
          ...(row.cwd === undefined ? {} : { cwd: row.cwd }),
          ...(row.updatedAt === undefined ? {} : { createdAt: row.updatedAt }),
          ...(row.running === undefined ? {} : { running: row.running }),
        }))
      }
      const sessions = ctx.get('sessions') as SessionsService
      const agents = ctx.get('agents') as AgentsService | undefined
      const live = sessions.list()
      const byId = new Map<string, { id: string; title: string; cwd?: string; createdAt?: number; running?: boolean }>()
      for (const s of live) {
        const snap = snapshotEvents(s.id, s.header, s.snapshotEvents())
        byId.set(s.id, {
          id: s.id, title: snap.title, cwd: s.header.cwd, createdAt: s.header.createdAt,
          running: agents?.get(s.id)?.status === 'running',
        })
      }
      const persistence = ctx.get('sessionPersistence') as PersistenceService
      const cached = cache.get('list')
      const stored = cached && Date.now() - cached.at < 15000 ? cached.rows : await persistence.list()
      cache.set('list', { rows: stored, at: Date.now() })
      for (const row of stored) if (!byId.has(row.header.id)) byId.set(row.header.id, {
        id: row.header.id,
        title: row.header.title || row.header.id,
        cwd: row.header.cwd,
        createdAt: row.header.createdAt,
      })
      return [...byId.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    },
    async snapshot(id) {
      let snap: Snapshot
      const sessions = ctx.get('sessions') as SessionsService
      const live = sessions.get(id)
      const persistence = ctx.get('sessionPersistence') as PersistenceService
      if (live) snap = snapshotEvents(id, live.header, live.snapshotEvents())
      else {
        const h = await persistence.open(id, 'read')
        try {
          const data = await h.read()
          snap = snapshotEvents(id, h.header, data.events ?? [])
        } finally { await h.close() }
      }
      const defaultModel = ctx.get('agentDefaultModel')
      snap.model ??= defaultModel?.currentSelection()
      return snap
    },
    async generate(snap, prompt, signal, onUsage) {
      signal = AbortSignal.any([signal, AbortSignal.timeout(120000)])
      const llm = ctx.get('llm')
      if (!llm) throw new Error('宿主模型服务不可用')
      const fallback = ctx.get('agentDefaultModel')?.currentSelection()
      let selection: Snapshot['model']
      for (const candidate of [snap.model, fallback]) {
        if (!candidate?.provider || !candidate.model) continue
        try {
          if (!llm.listProviders().some(provider => provider.id === candidate.provider)) continue
          const models = await llm.listModels(candidate.provider)
          if (!models.some(model => model.id === candidate.model)) continue
        } catch { continue }
        selection = candidate
        break
      }
      if (!selection?.provider || !selection.model) {
        const unavailable = snap.model ?? fallback
        throw new Error(unavailable?.provider && unavailable.model
          ? `知识库使用的模型不可用：${unavailable.provider}/${unavailable.model}；请在「设置 → 模型」选择已绑定凭据的模型`
          : '请先在「设置 → 模型」选择可用模型')
      }
      const messages = [
        message('system', prompt),
        message('user', JSON.stringify({ title: snap.title, messages: snap.messages })),
      ]
      const call = await llm.prepareCall({ ...selection, maxTokens: 10000 } as LlmCallConfig, signal)
      let output = ''
      let finish: { kind?: string; failure?: { message?: string; code?: string; status?: number; requestId?: string } } | undefined
      for await (const chunk of call.stream({ ...call.config, messages, tools: [], signal })) {
        signal.throwIfAborted()
        if (chunk.type === 'text-delta') output += chunk.text
        if (chunk.type === 'usage') onUsage(chunk.usage)
        if (chunk.type === 'finish') finish = chunk.reason
      }
      if (finish?.kind !== 'stop') {
        // 带上游给出的真实失败原因与任务名：只有 kind 时界面只能看到光秃秃的 error。
        const failure = finish?.failure
        const detail = failure?.message
          ? `${failure.message}${failure.status ? `（HTTP ${failure.status}）` : ''}${failure.code ? ` [${failure.code}]` : ''}`
          : finish?.kind || '流中断'
        throw new Error(`模型未正常完成：${detail}（任务 ${snap.id} · 模型 ${selection.provider}/${selection.model}）`)
      }
      if (!output.trim()) throw new Error(`模型未返回正文（任务 ${snap.id} · 模型 ${selection.provider}/${selection.model}）`)
      return output
    },
  }
}
