/**
 * Approval, wait-queue and self-wake tools, plus the host service faces they back.
 *
 * The tools are thin: they read a proposed call, park or answer a prompt, or book a
 * wake-up. Every rule lives in the owning module (`risk.ts`, `review-facts.ts`,
 * `wait-queue.ts`, `self-wake.ts`), so a tool description only has to say what the
 * model may ask for.
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { strOf } from '../core/json.ts'
import { classifyToolRisk, RISK_CLASSES, type RiskClass, type ToolRiskMetadata } from './risk.ts'
import { reviewFacts, type ReviewFactsInput } from './review-facts.ts'
import type { ProvenanceLedger } from './provenance.ts'
import type { WaitQueue } from './wait-queue.ts'
import type { SelfWakeStore } from '../self-wake.ts'
/** Host service `awbotdshApproval`: the reviewer's pure inputs for a proposed call. */
export interface ApprovalHostService {
  /** Risk class of a tool name. */
  risk(name: string, metadata?: ToolRiskMetadata): RiskClass
  /** Fixed-vocabulary fact lines for a proposed call. */
  facts(input: ReviewFactsInput): string[]
  /** What this session wrote or downloaded. */
  provenance: ProvenanceLedger
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Risk, facts and provenance for approval review. */
    awbotdshApproval: ApprovalHostService
    /** Durable self-wake records. */
    awbotdshSelfWake: SelfWakeStore
  }
}

/** What the tool group reads from the assembly. */
export interface ApprovalToolDeps {
  /** Durable wait queue for parked prompts. */
  queue: WaitQueue
  /** Self-wake record store. */
  wake: SelfWakeStore
  /** Provenance ledger, read by the facts tool. */
  provenance: ProvenanceLedger
}

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/** Bounded JSON text with markup characters escaped, like the other tool groups. */
function escaped(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character).slice(0, 24_000)
}

/** A finite non-negative number, or 0. */
function secondsOf(value: unknown): number {
  const seconds = Number(value)
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0
}

/**
 * Approval, queue and self-wake tool definitions.
 * @param deps - the queue, wake store and provenance ledger of this process.
 * @returns the definitions for `ctx.tools.register`.
 */
export function approvalTools(deps: ApprovalToolDeps): ToolDefinition[] {
  const { queue, wake, provenance } = deps
  return [
    defineTool({
      name: 'awbotdsh_approval_facts',
      description: 'Compute fixed-vocabulary facts for a PROPOSED tool call before it runs: its risk class, whether each target path is inside the workspace, and whether this session already wrote or downloaded those files. The facts contain no file contents and no other untrusted text; use them to decide whether a call needs a person. 中文：在工具真正执行前，为一个「拟执行」的调用计算固定词汇的事实：风险类别、目标路径在工作区内还是外、本会话是否已经写过或下载过这些文件。事实里不含文件内容或其它不可信文本，用来判断这次调用是否需要人工确认。',
      parameters: {
        tool_name: { type: 'string' as const, required: true, description: 'The tool that would run (write, bash, web_fetch, mcp__server__tool…).' },
        target_paths: { type: 'array' as const, items: { type: 'string' as const }, description: 'Paths the call names, as written; relative paths are read against workspace_root.' },
        workspace_root: { type: 'string' as const, description: 'Absolute workspace root; omit when unknown (targets are then reported as unknown).' },
        session_id: { type: 'string' as const, description: 'Session whose provenance to include; defaults to this call\'s own session.' },
        risk: { type: 'string' as const, enum: [...RISK_CLASSES], description: 'Override the risk class; by default it is classified from tool_name.' },
      },
      output,
      timeoutMs: 15_000,
      execute: async (args: Record<string, unknown>, exec) => {
        const toolName = strOf(args.tool_name)
        if (!toolName) return escaped({ ok: false, error: '需要 tool_name。' })
        const riskArg = strOf(args.risk)
        const riskClass: RiskClass = (RISK_CLASSES as readonly string[]).includes(riskArg) ? riskArg as RiskClass : classifyToolRisk(toolName)
        // The caller's session is the default; an explicit id lets one session ask about another.
        const sessionId = strOf(args.session_id) || strOf(exec.agent?.id)
        const entries = sessionId ? provenance.list(sessionId) : []
        const targets = Array.isArray(args.target_paths) ? args.target_paths.filter((path): path is string => typeof path === 'string') : []
        const facts = reviewFacts({
          toolName,
          riskClass,
          ...(targets.length > 0 ? { targetPaths: targets } : {}),
          ...(strOf(args.workspace_root) ? { workspaceRoot: strOf(args.workspace_root) } : {}),
          ...(entries.length > 0 ? {
            provenance: {
              written: entries.filter(entry => entry.kind === 'written').map(entry => entry.path),
              downloaded: entries.filter(entry => entry.kind === 'downloaded').map(entry => entry.path),
            },
          } : {}),
        })
        return facts.join('\n')
      },
    }),
    defineTool({
      name: 'awbotdsh_approval_queue',
      description: 'List, park or answer durable approval/question items. Parked items survive a restart and are answered exactly once: the first answer wins and repeats are no-ops. Use it when a decision must come from the user (or another surface) rather than from you. 中文：查看、挂起或回答持久化的审批/问题项。挂起的项在重启后仍在，且只会被回答一次：第一个回答生效，重复回答无效。当决定必须来自用户（或另一个界面）而不是自己拍板时使用。',
      parameters: {
        action: { type: 'string' as const, required: true, enum: ['list', 'park', 'answer'], description: 'list shows pending items; park creates one (optionally waiting); answer resolves one.' },
        kind: { type: 'string' as const, description: 'For park: what is being waited for, e.g. approval or question. Default approval.' },
        payload: { type: 'json' as const, description: 'For park: JSON data shown to whoever answers (never secrets).' },
        id: { type: 'string' as const, description: 'For answer: the item id returned by park or list.' },
        value: { type: 'json' as const, description: 'For answer: the answer, e.g. "allow", "deny" or answer text.' },
        wait_seconds: { type: 'number' as const, description: 'For park: after parking, wait up to this many seconds for an answer (max 300). Omit to return at once.' },
      },
      output,
      timeoutMs: 330_000,
      execute: async (args: Record<string, unknown>, exec) => {
        const action = strOf(args.action)
        if (action === 'list') return escaped({ ok: true, items: queue.list().map(item => ({ id: item.id, kind: item.kind, createdAt: item.createdAt, payload: item.payload })) })
        if (action === 'park') {
          const item = queue.create(strOf(args.kind) || 'approval', args.payload ?? null)
          const seconds = Math.min(secondsOf(args.wait_seconds), 300)
          if (seconds === 0) return escaped({ ok: true, id: item.id, waiting: false })
          let answered = false
          const waiting = queue.wait(item.id).then((value) => { answered = true; return value })
          const timeout = new Promise<undefined>((resolve) => {
            const timer = setTimeout(() => resolve(undefined), seconds * 1000)
            exec.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(undefined) }, { once: true })
          })
          const value = await Promise.race([waiting, timeout])
          return escaped(answered ? { ok: true, id: item.id, waiting: false, answered: true, value } : { ok: true, id: item.id, waiting: true })
        }
        if (action === 'answer') {
          const id = strOf(args.id)
          if (!id) return escaped({ ok: false, error: '需要 id。' })
          return escaped({ ok: queue.answer(id, args.value ?? null), id })
        }
        return escaped({ ok: false, error: `不支持的 action：${action}` })
      },
    }),
    defineTool({
      name: 'awbotdsh_self_wake',
      description: 'Book a wake-up for this session so it can suspend and be re-invoked later: after a delay (sleep_for), at an absolute time (sleep_until) or when a background job completes (wake_on). It only records the wake-up; end your turn after booking it, the scheduler starts a new turn when it is due. 中文：为本会话登记一次唤醒，让它先挂起、之后再被叫醒：延时后（sleep_for）、到某个时刻（sleep_until）或后台作业完成时（wake_on）。这里只登记唤醒，登记完就结束本轮；到期时调度器会开启新一轮。',
      parameters: {
        action: { type: 'string' as const, required: true, enum: ['sleep_for', 'sleep_until', 'wake_on', 'cancel', 'list'], description: 'What to book, cancel or inspect.' },
        seconds: { type: 'number' as const, description: 'For sleep_for: positive delay in seconds.' },
        until: { type: 'string' as const, description: 'For sleep_until: ISO-8601 time (bare timestamps are read as local time).' },
        job_id: { type: 'string' as const, description: 'For wake_on: the background job to wait for.' },
        id: { type: 'string' as const, description: 'For cancel: the wake id.' },
      },
      output,
      timeoutMs: 15_000,
      execute: async (args: Record<string, unknown>) => {
        const action = strOf(args.action)
        switch (action) {
          case 'sleep_for': {
            const seconds = Number(args.seconds)
            if (!Number.isFinite(seconds) || seconds <= 0) return escaped({ ok: false, error: 'sleep_for 需要正数秒。' })
            return escaped({ ok: true, ...wake.sleepFor(seconds), next: '本轮到此结束；到期会开启新一轮。' })
          }
          case 'sleep_until': {
            const when = new Date(strOf(args.until))
            if (Number.isNaN(when.getTime())) return escaped({ ok: false, error: 'until 需要 ISO-8601 时间。' })
            return escaped({ ok: true, ...wake.sleepUntil(when), next: '本轮到此结束；到期会开启新一轮。' })
          }
          case 'wake_on': {
            const jobId = strOf(args.job_id)
            if (!jobId) return escaped({ ok: false, error: 'wake_on 需要 job_id。' })
            return escaped({ ok: true, ...wake.wakeOn(jobId) })
          }
          case 'cancel': {
            const id = strOf(args.id)
            if (!id) return escaped({ ok: false, error: 'cancel 需要 id。' })
            return escaped({ ok: wake.cancel(id), id })
          }
          case 'list': {
            return escaped({ ok: true, wakes: wake.list(), due: wake.due(new Date()).map(record => record.id) })
          }
          default:
            return escaped({ ok: false, error: `不支持的 action：${action}` })
        }
      },
    }),
  ]
}
