import type { Entry } from './types.js'
import type { KnowledgeService } from './service.js'
import { recallOptions } from './recall-options.js'
import { recallTemplate } from './recall-template.js'
import { redacted } from './knowledge-prompts.js'
import { randomUUID } from 'node:crypto'
import { list, messageOf, num, record as readRecord, records, strOf, text } from './narrow.js'

export interface RecallCandidate { id: string; score: number }
export interface RecallInput { sessionId: string; messageId: string; seq: number; query: string; cwd: string; recent: string[] }
export type RecallSearch = (input: RecallInput, signal: AbortSignal) => Promise<RecallCandidate[]>
export interface RecallRecord {
  id: string
  sessionId: string
  messageId: string
  seq: number
  at: string
  query: string
  reason: string
  entryIds: string[]
  injected: boolean
  latencyMs: number
  missedSteps?: number
  citedIds?: string[]
  mode?: string
  candidateLimit?: number
}
interface Cached {
  input: RecallInput
  root: string
  revision: number
  controller: AbortController
  ready: boolean
  rows: RecallCandidate[]
  started: number
  record: RecallRecord
  timer?: ReturnType<typeof setTimeout>
}
/** 宿主 section 回调传入的会话上下文里本文件读取的部分（与同包 persona.ts 口径一致）。 */
interface RecallSectionContext { agent?: { session?: { id?: string } } }
/** 宿主 systemPrompt 服务的最小面：宿主值经 ctx.get 无类型声明，先按本包接口收窄。 */
interface SystemPromptProvider {
  section?(spec: {
    name: string
    order: number
    interpolate: boolean
    text: (context: RecallSectionContext) => string
  }): () => void
}
/** 消息正文只取 text 块文本；非字符串且非数组的内容按空文本处理。 */
function messageQuery(content: unknown): string {
  if (typeof content === 'string') return content
  return list(content).map(readRecord).filter(block => block.type === 'text').map(block => text(block.text)).join('\n')
}

export class RecallService {
  search: RecallSearch = () => Promise.resolve([])
  records: RecallRecord[] = []
  private cache = new Map<string, Cached>()
  private active = new Map<string, string>()
  private queues = new Map<string, Record<string, unknown[] | undefined>>()
  private recent = new Map<string, string[]>()
  private provider?: SystemPromptProvider
  private unregister?: () => void
  private available = false
  constructor(private owner: KnowledgeService) {}
  options() { return recallOptions(this.owner.settings.recall) }
  get mode() {
    const requested = this.options().mode
    return requested === 'inject' && !this.available ? 'hint' : requested
  }
  get warning() { return this.options().mode === 'inject' && !this.available ? '宿主注入能力不可用，已降级为仅提示' : '' }
  setProvider(provider: SystemPromptProvider | undefined) {
    this.provider = provider
    this.configure()
    return () => { if (this.provider === provider) { this.provider = undefined; this.configure() } }
  }
  configure() {
    try { this.unregister?.() } catch { /* A disappearing host must not break settings. */ }
    this.unregister = undefined
    const provider = this.provider
    this.available = typeof provider?.section === 'function'
    this.clear()
    if (!this.available || !provider || this.options().mode === 'off') return
    try {
      this.unregister = provider.section?.({ name: 'kb:recall', order: 10300, interpolate: false,
        text: (context) => {
          try { return this.section(strOf(context.agent?.session?.id)) }
          catch { return '' }
        } })
    } catch { this.available = false }
  }
  clear() {
    for (const value of this.cache.values()) value.controller.abort()
    this.cache.clear(); this.active.clear(); this.queues.clear(); this.recent.clear()
  }
  dispose() {
    this.clear()
    try { this.unregister?.() } catch { /* Host teardown can remove the provider first. */ }
    this.unregister = undefined
  }
  private key(sessionId: string, messageId: string) { return sessionId + '\0' + messageId }
  private changed(cached: Cached) {
    this.owner.recallLog.schedule(cached.root, cached.record)
    if (cached.record.injected) this.owner.graphActivity.emit(cached.root, 'inject', cached.record.entryIds, cached.record.id)
  }
  event(session: unknown, event: unknown) {
    if (this.options().mode === 'off') return
    const source = readRecord(session)
    const change = readRecord(event)
    const id = text(source.id)
    const type = text(change.type)
    if (type === 'agent/inbox/spliced') {
      const splice = readRecord(change.data)
      const insertedRaw = splice.inserted
      const queues = this.queues.get(id) || { 'next-turn': [], 'next-step': [] }
      this.queues.set(id, queues)
      const queue = queues[text(splice.target)]
      if (!queue || !Array.isArray(insertedRaw)) return
      const inserted = records(insertedRaw)
      const removed = queue.splice(num(splice.start), num(splice.removedCount) || 0, ...inserted)
      if (text(splice.outcome) === 'canceled') {
        for (const message of removed) this.cache.get(this.key(id, text(readRecord(message).id)))?.controller.abort()
      } else if (removed.length) {
        const claimed = removed.filter(message => readRecord(readRecord(message).source).kind === 'user').at(-1)
        if (claimed) this.active.set(id, text(readRecord(claimed).id))
      }
      for (const message of inserted) {
        if (readRecord(message.source).kind !== 'user') continue
        const input: RecallInput = { sessionId: id, messageId: text(message.id), seq: num(change.seq),
          query: messageQuery(message.content), cwd: strOf(readRecord(source.header).cwd), recent: this.recent.get(id) || [] }
        this.prepare(input)
      }
    } else if (type === 'user/message' && readRecord(readRecord(change.data).source).kind === 'user') {
      const data = readRecord(change.data)
      const messageId = text(data.id)
      const seq = num(change.seq)
      const cached = this.cache.get(this.key(id, messageId))
      if (cached) {
        cached.input.seq = seq
        cached.record.seq = seq
        this.active.set(id, messageId)
        this.recent.set(id, [...(this.recent.get(id) || []), cached.input.query.slice(0, 600)].slice(-2))
        this.changed(cached)
      }
    } else if (type === 'assistant/message') {
      const cached = this.cache.get(this.key(id, this.active.get(id) || ''))
      if (!cached) return
      const citedText = JSON.stringify(readRecord(readRecord(change.data).message).content || [])
      cached.record.citedIds = [...new Set([...(cached.record.citedIds || []),
        ...cached.record.entryIds.filter(entryId => citedText.includes(entryId) || citedText.includes(entryId.slice(0, 8)))])]
      this.changed(cached)
    } else if (type === 'turn/end') {
      const cached = this.cache.get(this.key(id, this.active.get(id) || ''))
      if (cached) this.changed(cached)
    }
  }
  prepare(input: RecallInput) {
    const options = this.options()
    if (options.mode === 'off') return
    const key = this.key(input.sessionId, input.messageId)
    this.cache.get(key)?.controller.abort()
    const record: RecallRecord = { id: `recall-${Date.now()}-${randomUUID()}`, sessionId: input.sessionId,
      messageId: input.messageId, seq: input.seq, at: new Date().toISOString(), query: redacted(input.query.slice(0, 2000)),
      reason: this.mode === 'inject' && !options.acknowledged ? 'privacy_pending' : 'pending', entryIds: [], injected: false, latencyMs: 0 }
    const cached: Cached = { input: { ...input, query: redacted(input.query.slice(0, 4000)) },
      root: this.owner.store.root, revision: this.owner.store.revision,
      controller: new AbortController(), ready: false, rows: [], started: performance.now(), record }
    this.cache.set(key, cached)
    this.records.unshift(record)
    this.records.length = Math.min(500, this.records.length)
    this.changed(cached)
    if (this.cache.size > 100) {
      const oldest = this.cache.keys().next().value
      if (oldest !== undefined) { this.cache.get(oldest)?.controller.abort(); this.cache.delete(oldest) }
    }
    if (record.reason === 'privacy_pending') return
    cached.timer = setTimeout(() => {
      if (!cached.ready && !cached.controller.signal.aborted) {
        record.reason = 'timeout'; record.latencyMs = performance.now() - cached.started
        cached.controller.abort()
        this.changed(cached)
      }
    }, 200)
    cached.controller.signal.addEventListener('abort', () => { clearTimeout(cached.timer) }, { once: true })
    void Promise.resolve().then(() => this.search(cached.input, cached.controller.signal)).then((rows) => {
      clearTimeout(cached.timer)
      if (cached.controller.signal.aborted || this.cache.get(key) !== cached || cached.root !== this.owner.store.root
        || cached.revision !== this.owner.store.revision) return
      if (performance.now() - cached.started > 200) {
        record.reason = 'timeout'; record.latencyMs = performance.now() - cached.started; cached.controller.abort(); this.changed(cached); return
      }
      cached.rows = rows
      cached.ready = true
      record.reason = rows.length ? 'ready' : 'no_match'
      record.latencyMs = performance.now() - cached.started
      record.entryIds = this.allowed(cached).map(entry => entry.id)
      record.mode = this.owner.recallSearch.lastPolicy.mode
      record.candidateLimit = this.owner.recallSearch.lastPolicy.limit
      this.changed(cached)
    }).catch((error: unknown) => {
      clearTimeout(cached.timer)
      if (!cached.controller.signal.aborted) {
        const failure = readRecord(error)
        const name = text(failure.name)
        record.reason = name === 'RecallTimeout' ? text(failure.reason) || 'timeout' : name === 'RecallSkip' ? messageOf(error) : 'error'
        record.latencyMs = performance.now() - cached.started
        if (failure.policy !== undefined && failure.policy !== null) {
          const policy = readRecord(failure.policy)
          if (policy.mode !== undefined) record.mode = text(policy.mode)
          if (policy.limit !== undefined) record.candidateLimit = num(policy.limit)
        }
        this.changed(cached)
      }
    })
  }
  private allowed(cached: Cached): Entry[] {
    const options = this.options()
    return cached.rows.filter(row => row.score >= options.threshold).flatMap((row) => {
      const entry = this.owner.store.entries.get(row.id)
      if (!entry || entry.archived || entry.invalidAt) return []
      if (options.blockedEntries.includes(entry.id) || options.blockedProjects.includes(entry.project)) return []
      return [entry]
    }).slice(0, options.count)
  }
  section(sessionId: string) {
    // Synchronous host boundary: no I/O, waiting, model call, or search is allowed here.
    if (this.mode !== 'inject' || !this.options().acknowledged) return ''
    const cached = this.cache.get(this.key(sessionId, this.active.get(sessionId) || ''))
    if (!cached || cached.root !== this.owner.store.root || cached.revision !== this.owner.store.revision || cached.controller.signal.aborted) return ''
    if (!cached.ready) {
      if (['pending', 'not_ready'].includes(cached.record.reason)) cached.record.reason = 'not_ready'
      cached.record.missedSteps = (cached.record.missedSteps || 0) + 1
      this.changed(cached)
      return ''
    }
    const result = recallTemplate(this.allowed(cached), this.options().characters)
    cached.record.entryIds = result.ids
    cached.record.injected = !!result.text
    cached.record.reason = result.text ? 'injected' : cached.rows.length ? 'below_threshold' : 'no_match'
    this.changed(cached)
    return result.text
  }
}
