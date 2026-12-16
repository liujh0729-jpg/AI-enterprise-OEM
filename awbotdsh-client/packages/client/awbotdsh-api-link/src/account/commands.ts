/**
 * Platform command channel: heartbeat, queue, and unattended Agent execution.
 *
 * The platform sends commands through the heartbeat. Each command runs in a
 * fresh DSH session with the platform model grant (when present), no approval
 * prompts, and progress/result receipts back to the platform. Task-board rows
 * mirror the same lifecycle so the user can see and cancel the work.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { readJsonFile, statePath } from '../core/fs.ts'
import { failureDetail, isRecord, methodOf, recordOf, strOf, stringOf, textBlocksOf } from '../core/json.ts'
import type { TaskBoard } from '../tasks/board.ts'
import type { ModelChannelSync } from '../models/channels.ts'
import type { AccountStore } from './store.ts'

export type PlatformCommand = {
  commandCode: string
  kind?: string
  title?: string
  instruction?: string
  cwd?: string
  mode?: string
  timeoutSec?: number
}

type RunningCommand = {
  controller: AbortController
  canceled: boolean
  timedOut: boolean
  agent?: AgentInstance | undefined
}

type AgentInstance = {
  model?: { select?: (options: { provider: string; model: string }) => void }
  session?: {
    id?: unknown
    seq?: number
    meta?: { cwd?: unknown }
    header?: { cwd?: unknown }
    append?: (type: string, data: unknown) => void
  }
  status?: string
  cancel?: (reason: { kind: string }) => void
  whenIdle?: () => Promise<void>
  followup?: (message: {
    id: string
    role: string
    content: Array<{ type: string; text: string }>
    source: { kind: string }
  }) => void
}

/** Fields this plugin reads from a turn/end reason. */
interface TurnReason {
  kind?: string
  error?: { message?: unknown; code?: unknown }
}

function turnReasonOf(value: unknown): TurnReason | null {
  if (!isRecord(value)) return null
  const kind = strOf(value.kind)
  const error = recordOf(value.error)
  return {
    ...(kind ? { kind } : {}),
    error: { message: error.message, code: error.code },
  }
}

async function browserCaps(): Promise<{ windows: Array<Record<string, unknown>>; defaultId: string }> {
  try {
    const raw = recordOf(await readJsonFile(statePath('awbotdsh-browser', 'profiles.json')))
    const rows: unknown[] = Array.isArray(raw.profiles) ? raw.profiles : []
    const list = rows.slice(0, 200).map((p) => {
      const row = recordOf(p)
      return {
        id: stringOf(row.id),
        name: stringOf(row.name),
        groupName: stringOf(row.groupName),
        kernelVersion: '',
        lastOpenAt: row.lastOpenAt || null,
      }
    }).filter(p => p.id)
    return { windows: list, defaultId: stringOf(raw.agentProfileId) }
  } catch {
    return { windows: [], defaultId: '' }
  }
}

export interface PlatformCommandsOptions {
  account: AccountStore
  models: ModelChannelSync
  board: TaskBoard
  /** Plugin context that carries agents/settings/sessions; null before injection. */
  ctx: () => Context | null
  logger: { info(message: string): void; warn(message: string): void }
}

export class PlatformCommands {
  private queue: PlatformCommand[] = []
  private draining = false
  private active = new Map<string, RunningCommand>()
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly options: PlatformCommandsOptions) {}

  /** Start the heartbeat when the account already has a host token. */
  start(): void {
    if (this.options.account.paired) this.startHeartbeat()
  }

  startHeartbeat(): void {
    if (this.heartbeatTimer) return
    this.heartbeatTimer = setInterval(() => void this.heartbeat(), 5000)
    void this.heartbeat()
  }

  stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
  }

  /** Stop timers and cancel every in-flight/queued command. */
  stopAll(): void {
    this.stopHeartbeat()
    this.cancel([...this.active.keys(), ...this.queue.map(row => row.commandCode)])
  }

  private async heartbeat(): Promise<void> {
    const session = this.options.account.session()
    if (!session.hostToken) return
    void this.options.models.sync(false)
    try {
      const data = await this.options.account.call('/api/public/awbotdsh/heartbeat', {
        method: 'POST',
        headers: { 'x-bot-token': session.hostToken },
        body: JSON.stringify({
          clientVersion: '0.3.0',
          platform: process.platform,
          caps: { client: { channel: 'awbotdsh', version: '0.3.0' }, agent: { fingerprint: await browserCaps() } },
        }),
      }, false)
      if (data.modelGrant || data.grantUnchanged === false) {
        const grant = recordOf(data.modelGrant)
        if (grant.baseUrl && grant.model) {
          await this.options.models.saveGrant(grant)
          await this.options.models.applyGrant(grant)
        }
        if (data.grantUnchanged === false) void this.options.models.sync(true)
      }
      const commands: unknown[] = Array.isArray(data.commands) ? data.commands : []
      if (commands.length) this.enqueue(commands.map(command => recordOf(command) as PlatformCommand))
      if (Array.isArray(data.stop)) this.cancel(data.stop.map(code => stringOf(code)))
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : ''
      if (message.includes('配对已失效')) this.stopHeartbeat()
    }
  }

  private enqueue(commands: PlatformCommand[]): void {
    const session = this.options.account.session()
    for (const command of commands) {
      if (!command.commandCode) continue
      if (this.active.has(command.commandCode) || this.queue.some(row => row.commandCode === command.commandCode)) continue
      this.queue.push(command)
      this.options.board.syncPlatform({
        commandCode: command.commandCode,
        title: stringOf(command.title) || stringOf(command.instruction).slice(0, 60) || '平台任务',
        hostName: session.hostName,
        status: 'queued',
      })
    }
    void this.drain()
  }

  private cancel(codes: string[]): void {
    for (const code of codes) {
      const index = this.queue.findIndex(row => row.commandCode === code)
      if (index >= 0) {
        const [command] = this.queue.splice(index, 1)
        if (command) void this.finish(command, { ok: false, canceled: true, errorMessage: '已取消' })
        continue
      }
      const entry = this.active.get(code)
      if (!entry || entry.canceled) continue
      entry.canceled = true
      try {
        entry.agent?.cancel?.({ kind: 'user' })
      } catch {
        /* Already finished. */
      }
      entry.controller.abort()
    }
  }

  /** User closed a platform task in the task board. */
  cancelPlatform(commandCode: string): void {
    this.cancel([commandCode])
  }

  /**
   * 用户在本地面板把一条云端任务标记完成/失败时，把结论回写平台（/result 按 commandCode 幂等）。
   * 与执行结束的 finish 走同一接口；正在本机执行的任务不回写，避免与执行结果互相覆盖。
   * @param commandCode - 平台指令编号。
   * @param status - 本地终态：done 或 failed。
   * @param text - 可选说明。
   */
  async reportPlatformOutcome(commandCode: string, status: 'done' | 'failed', text = ''): Promise<void> {
    const code = commandCode.trim()
    if (!code || this.active.has(code) || this.queue.some(row => row.commandCode === code)) return
    const session = this.options.account.session()
    if (!session.hostToken) return
    await this.options.account.call('/api/public/awbotdsh/result', {
      method: 'POST',
      headers: { 'x-bot-token': session.hostToken },
      body: JSON.stringify({
        commandCode: code,
        ok: status === 'done',
        canceled: false,
        text: text.slice(0, 20_000),
        errorMessage: status === 'failed' ? (text.slice(0, 500) || '本机标记失败') : '',
        failReason: status === 'failed' ? 'LOCAL_MARK' : 'LOCAL_DONE',
      }),
    }, false).catch(() => undefined)
  }

  private async drain(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      while (this.queue.length) {
        const command = this.queue.shift()
        if (!command) continue
        await this.execute(command)
      }
    } finally {
      this.draining = false
      if (this.queue.length) void this.drain()
    }
  }

  private async sendProgress(commandCode: string, text: string, sessionId: string): Promise<boolean> {
    if (!text) return false
    const session = this.options.account.session()
    try {
      const data = await this.options.account.call('/api/public/awbotdsh/progress', {
        method: 'POST',
        headers: { 'x-bot-token': session.hostToken },
        body: JSON.stringify({ commandCode, text: text.slice(0, 4000), acpSessionId: sessionId }),
      }, false)
      return data.cancelRequested === true
    } catch {
      return false
    }
  }

  private async finish(command: PlatformCommand, outcome: {
    ok: boolean
    canceled?: boolean
    text?: string
    errorMessage?: string
    failReason?: string
    workspace?: string
    sessionId?: string
  }): Promise<void> {
    const session = this.options.account.session()
    await this.options.account.call('/api/public/awbotdsh/result', {
      method: 'POST',
      headers: { 'x-bot-token': session.hostToken },
      body: JSON.stringify({
        commandCode: command.commandCode,
        ok: outcome.ok,
        canceled: outcome.canceled === true,
        text: stringOf(outcome.text).slice(0, 20000),
        errorMessage: stringOf(outcome.errorMessage).slice(0, 500),
        failReason: stringOf(outcome.failReason).slice(0, 64),
        acpSessionId: stringOf(outcome.sessionId).slice(0, 80),
        effectiveWorkspace: stringOf(outcome.workspace).slice(0, 300),
      }),
    }, false).catch(() => undefined)
    this.options.board.syncPlatform({
      commandCode: command.commandCode,
      title: stringOf(command.title) || '平台任务',
      hostName: session.hostName,
      status: outcome.canceled ? 'canceled' : outcome.ok ? 'done' : 'failed',
      detail: outcome.canceled ? '已取消' : outcome.ok ? '' : stringOf(outcome.errorMessage),
    })
  }

  /** Execute one command in a fresh DSH session. */
  private async execute(command: PlatformCommand): Promise<void> {
    const ctx = this.options.ctx()
    const entry: RunningCommand = { controller: new AbortController(), canceled: false, timedOut: false }
    this.active.set(command.commandCode, entry)
    const session = this.options.account.session()
    this.options.board.syncPlatform({
      commandCode: command.commandCode,
      title: stringOf(command.title) || '平台任务',
      hostName: session.hostName,
      status: 'running',
    })
    const cleanups: Array<() => void> = []
    let timer: ReturnType<typeof setTimeout> | null = null
    let flushTimer: ReturnType<typeof setTimeout> | null = null
    let sessionId = ''
    let workspace = stringOf(command.cwd)
    let progress = ''
    let finalText = ''
    let turnReason: TurnReason | null = null
    const reason = (): TurnReason | null => turnReason
    const pendingFlush = (): ReturnType<typeof setTimeout> | null => flushTimer
    try {
      if (!ctx) throw new Error('DSH 宿主上下文不可用')
      const agents: unknown = ctx.get('agents')
      if (!isRecord(agents) || typeof agents.create !== 'function') throw new Error('当前 DSH 没有可用的 Agent 服务')
      let selection: { provider?: string; model?: string } | undefined
      try {
        const defaults: unknown = ctx.get('agentDefaultModel')
        const currentSelection = isRecord(defaults) ? methodOf(defaults, 'currentSelection') : undefined
        if (currentSelection) {
          const raw = recordOf(currentSelection())
          const provider = strOf(raw.provider)
          const model = strOf(raw.model)
          selection = { ...(provider ? { provider } : {}), ...(model ? { model } : {}) }
        }
      } catch {
        selection = undefined
      }
      const agentOptions = selection?.provider && selection.model
        ? { provider: selection.provider, model: selection.model }
        : undefined
      const createAgent = (agents.create as (options: Record<string, unknown>) => Promise<unknown>).bind(agents)
      const create = (cwd: string | undefined, withModel: boolean): Promise<unknown> => createAgent({
        sessionId: `session-${randomUUID()}`,
        ...(cwd ? { meta: { cwd } } : {}),
        ...(withModel && agentOptions ? { agentOptions } : {}),
        signal: entry.controller.signal,
        setup: (_agentCtx: unknown, raw: unknown) => {
          try {
            const agent = recordOf(raw)
            const model = recordOf(agent.model)
            const select = methodOf(model, 'select')
            if (withModel && agentOptions && select) select(agentOptions)
          } catch {
            /* The platform provider may not be written yet; use the default model. */
          }
        },
      })
      sessionId = `session-${randomUUID()}`
      let handle: unknown
      const attempts: Array<{ cwd?: string; withModel: boolean }> = [
        ...(workspace ? [{ cwd: workspace, withModel: Boolean(agentOptions) }] : []),
        { withModel: Boolean(agentOptions) },
        ...(agentOptions ? [{ withModel: false }] : []),
      ]
      let lastError: unknown
      for (const attempt of attempts) {
        try {
          handle = await create(attempt.cwd, attempt.withModel)
          break
        } catch (error: unknown) {
          lastError = error
        }
      }
      if (!handle) throw lastError instanceof Error ? lastError : new Error(stringOf(lastError) || '无法创建 Agent 会话')
      const handleRow = recordOf(handle)
      const agent = recordOf(handleRow.agent)
      const agentSession = recordOf(agent.session)
      sessionId = stringOf(agentSession.id) || stringOf(handleRow.sessionId) || sessionId
      entry.agent = agent
      workspace = workspace || stringOf(recordOf(agentSession.meta).cwd) || stringOf(recordOf(agentSession.header).cwd)
      try {
        const presets: unknown = ctx.get('permissionPresets')
        const preset = command.mode === 'allow-all' ? 'danger-full-access'
          : command.mode === 'deny' ? 'read-only' : 'workspace-write'
        if (isRecord(presets)) methodOf(presets, 'set')?.(agent.session, preset)
        methodOf(agentSession, 'append')?.('approval/policy', { policy: 'never' })
      } catch {
        /* Permission service unavailable: keep the session default. */
      }
      const cancelAgent = (): void => {
        try {
          methodOf(agent, 'cancel')?.({ kind: 'user' })
        } catch {
          /* Already finished. */
        }
      }
      const timeoutSec = Math.max(10, Number(command.timeoutSec) || 600)
      timer = setTimeout(() => {
        entry.timedOut = true
        cancelAgent()
      }, timeoutSec * 1000)
      const flush = async (force = false): Promise<void> => {
        const chunk = progress
        if (!chunk) return
        progress = ''
        const cancelRequested = await this.sendProgress(command.commandCode, chunk, sessionId)
        if (cancelRequested && !entry.canceled) {
          entry.canceled = true
          cancelAgent()
        }
        if (force) await Promise.resolve()
      }
      const schedule = (): void => {
        if (flushTimer) return
        flushTimer = setTimeout(() => {
          flushTimer = null
          void flush()
        }, 700)
      }
      const offStream = ctx.on('agent/assistant-stream', (payload: unknown) => {
        const row = recordOf(payload)
        if (row.agent !== agent.session || recordOf(row.frame).type !== 'chunk') return
        const chunk = recordOf(recordOf(row.frame).chunk)
        if (chunk.type === 'text-delta' && chunk.text) {
          progress += stringOf(chunk.text)
          schedule()
        }
      })
      if (typeof offStream === 'function') cleanups.push(() => { (offStream as () => void)() })
      const offSession = ctx.on('session/event', (agentSessionValue: unknown, event: unknown) => {
        if (agentSessionValue !== agent.session) return
        const row = recordOf(event)
        const data = recordOf(row.data)
        if (row.type === 'assistant/message') {
          finalText = textBlocksOf(recordOf(data.message).content) || finalText
        } else if (row.type === 'tool/call') {
          progress += `\n• ${stringOf(data.name) || '工具'}\n`
          schedule()
        } else if (row.type === 'turn/end') {
          turnReason = turnReasonOf(data.reason)
        }
      })
      if (typeof offSession === 'function') cleanups.push(() => { (offSession as () => void)() })
      if (await this.sendProgress(command.commandCode, `${stringOf(command.title) || '平台指令'}：开始执行\n`, sessionId)) {
        entry.canceled = true
        cancelAgent()
      }
      const followup = methodOf(agent, 'followup')
      if (!followup) throw new Error('当前 DSH 的 Agent 不支持追加消息')
      followup({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: stringOf(command.instruction) }],
        source: { kind: 'user' },
      })
      const subagents: unknown = ctx.get('subagents')
      const waitForTreeWork = isRecord(subagents) ? methodOf(subagents, 'waitForTreeWork') : undefined
      for (;;) {
        const whenIdle = methodOf(agent, 'whenIdle')
        if (!whenIdle) break
        await whenIdle()
        const idleSeq = agentSession.seq
        const treeBusy = waitForTreeWork ? Boolean(await waitForTreeWork(agent)) : false
        if (!treeBusy && agent.status === 'idle' && agentSession.seq === idleSeq) break
      }
      const pending = pendingFlush()
      if (pending) {
        clearTimeout(pending)
        flushTimer = null
      }
      await flush()
      try {
        const sessions: unknown = ctx.get('sessions')
        if (isRecord(sessions) && typeof sessions.flush === 'function') await (sessions.flush as (target: unknown) => Promise<void>)(agent.session)
      } catch {
        /* Persistence failure does not block the receipt. */
      }
      const canceled = !entry.timedOut && (entry.canceled || reason()?.kind === 'aborted')
      const ok = !canceled && reason()?.kind === 'completed'
      let errorMessage = ''
      if (!ok && !canceled) {
        errorMessage = entry.timedOut
          ? `执行超时（${timeoutSec} 秒）`
          : reason()?.kind === 'error'
            ? [stringOf(reason()?.error?.code), stringOf(reason()?.error?.message)].filter(Boolean).join('：') || '执行失败'
            : reason()?.kind
              ? `执行未完成：${reason()?.kind}`
              : '执行未返回结果'
      }
      await this.finish(command, {
        ok,
        canceled,
        text: finalText || progress,
        errorMessage,
        failReason: entry.timedOut
          ? 'TIMEOUT'
          : canceled
            ? 'CANCELED'
            : reason()?.kind === 'error' ? stringOf(reason()?.error?.code) : '',
        workspace,
        sessionId,
      })
    } catch (error: unknown) {
      await this.finish(command, {
        ok: false,
        canceled: entry.canceled,
        text: finalText,
        errorMessage: failureDetail(error) || '执行失败',
        failReason: entry.timedOut ? 'TIMEOUT' : entry.canceled ? 'CANCELED' : '',
        workspace,
        sessionId,
      })
    } finally {
      if (timer) clearTimeout(timer)
      const tailFlush = pendingFlush()
      if (tailFlush) clearTimeout(tailFlush)
      for (const off of cleanups) {
        try {
          off()
        } catch {
          /* Subscription already released. */
        }
      }
      entry.agent = undefined
      this.active.delete(command.commandCode)
    }
  }
}
