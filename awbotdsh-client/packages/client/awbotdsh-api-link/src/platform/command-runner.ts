/**
 * 手机下发的指令在本机 Agent 工作区执行：受理去重、工作区解析、进度节流与终态回传。
 *
 * - 工作区只能来自 `workspaceRegistry`：带 `workspaceId` 时未登记就拒绝，不接受任意路径；
 *   没带时取最近更新的工作区，一个工作区都没有时按无 cwd 执行。
 * - 执行是无人值守的：权限预设 workspace-write、`approval/policy` 为 never，由沙箱兜底。
 * - 同一「来源 + commandId」只执行一次；进度约 1 秒一条（每条约 200 字），终态回 done / failed / canceled。
 * - 任务板留一条来源「手机」的记录，随执行状态推进；超过 10 分钟按 failed 收口。
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { strOf } from '../narrow.js'
import type { TaskBoard, TaskStatus } from './task-board.js'

/** 执行端状态（与手机端共用）：queued 只在受理瞬间出现。 */
export type CommandStatus = 'queued' | 'running' | 'blocked' | 'done' | 'failed' | 'canceled'

/** 指令编号：来源端生成，两端共同作为幂等键。 */
export const COMMAND_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/
/** 单条指令正文上限。 */
export const COMMAND_TEXT_MAX = 4000
/** 单条进度上限：手机按行展示，长文留给终态结果。 */
export const COMMAND_PROGRESS_MAX = 200
/** 进度节流间隔。 */
export const COMMAND_PROGRESS_INTERVAL_MS = 1000
/** 无人值守执行上限：超时按 failed 收口。 */
export const COMMAND_TIMEOUT_MS = 10 * 60 * 1000
/** 结果正文上限。 */
const RESULT_TEXT_MAX = 8000
/** 任务板一行说明上限（面板只展示前 80 字）。 */
const BOARD_DETAIL_MAX = 500
/** 幂等记录的保留条数：已结束的先进先出，执行中的不丢。 */
const COMMAND_HISTORY_MAX = 200
/** 已结束状态：不再接受进度或状态改写。 */
const FINISHED: readonly CommandStatus[] = ['done', 'failed', 'canceled']
/** 幂等记录落盘的文件名：重启后仍认得哪些指令已经执行过。 */
const COMMAND_LEDGER = 'commands.json'
/** 重启时未结束的指令按这个原因收口。 */
const INTERRUPTED_TEXT = '主机重启，指令已中断'
/** 手机可以回报的状态：running / blocked 是执行中，其余为终态。 */
const REPORT_STATUSES: readonly CommandStatus[] = ['running', 'blocked', 'done', 'failed', 'canceled']

/**
 * 把手机回报的状态收成执行端状态。
 * @param value - 线上原值。
 * @returns 认识的状态，或 undefined（调用方回明确错误）。
 */
export function reportStatusOf(value: unknown): CommandStatus | undefined {
  return REPORT_STATUSES.find(status => status === value)
}

/**
 * 执行端状态映射到任务板状态。
 * @param status - 执行端状态。
 * @returns 任务板状态：手机等待审批记为「已暂停」。
 */
export function boardStatusOf(status: CommandStatus): TaskStatus {
  return status === 'blocked' ? 'paused' : status
}

/** 一条待执行的手机指令。 */
export interface CommandRequest {
  /** 指令来源手机的 peerId。 */
  peerId: string
  /** 来源端生成的指令编号，同时是幂等键。 */
  commandId: string
  /** 用户原文。 */
  text: string
  /** 目标工作区编号：只能命中本机工作区登记表里的记录。 */
  workspaceId?: string
}

/** 受理结果：任务板编号与（创建成功后才有）会话编号。 */
export interface CommandAccepted {
  taskId: string
  sessionId?: string
}

/** 直连轮询看到的执行状态。 */
export interface CommandView {
  status: CommandStatus
  /** 最近一条进度（最多 COMMAND_PROGRESS_MAX 字）。 */
  progress: string
  /** 终态结果；执行中不出现。 */
  result?: string
  taskId: string
  sessionId?: string
}

/** 手机回报电脑下发任务的进度或终态。 */
export interface PhoneTaskReport {
  /** 回报手机；来源无法确定时为空串。 */
  peerId: string
  /** 电脑下发时使用的消息编号。 */
  taskId: string
  status: CommandStatus
  progress?: string
  text?: string
}

export interface CommandRunnerOptions {
  /** 宿主上下文：只经 `ctx.get` 读可选服务（agents / workspaceRegistry / permissionPresets）。 */
  ctx: Context
  /** 任务板：每条指令留一条来源「手机」的记录。 */
  board: TaskBoard
  /** 进度回传：直连 `/direct/command-status` 是同一份数据的兜底。 */
  onProgress?: (commandId: string, text: string) => void
  /** 终端回传：手机据此结束这条指令。 */
  onResult?: (commandId: string, status: CommandStatus, text: string, sessionId: string) => void
  /** 任务板上的手机名：来源显示「手机 · 名称」；取不到时只写「手机」。 */
  peerName?: (peerId: string) => string
  /** 这台电脑当前的模型选择：手机指令建 Agent 时必须有 provider/model。 */
  agentOptions?: () => Promise<{ provider: string; model: string } | undefined>
  logger?: { info: (message: string) => void; warn: (message: string) => void }
}

/** 一条指令的运行记录；受理后一直保留，重投按它去重。 */
interface CommandEntry {
  peerId: string
  commandId: string
  taskId: string
  status: CommandStatus
  progress: string
  result?: string
  sessionId?: string
  controller: AbortController
  agent?: JsonRecord | undefined
  canceled: boolean
  timedOut: boolean
  startedAt: number
}

/** 工作区登记表的一行：这里只用得到编号、目录与更新时间。 */
interface WorkspaceRow {
  id: string
  path: string
  updatedAt: string
}

/** 会话回合结束的原因；只认本项目用到的字段。 */
interface TurnReason {
  kind?: string
  error?: { message?: unknown; code?: unknown }
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function recordOf(value: unknown): JsonRecord {
  return isRecord(value) ? value : {}
}

function textOf(value: unknown): string {
  return strOf(value).trim()
}

/**
 * 取记录里一个可调用成员并绑定接收者：`agents.create` 等读 `this.ctx`，
 * 脱开原对象调用会丢接收者。
 * @param record - 已收口的记录。
 * @param name - 成员名。
 * @returns 可调用形式；成员不是函数时为 undefined。
 */
function methodOf(record: JsonRecord, name: string): ((...args: unknown[]) => unknown) | undefined {
  const value = record[name]
  return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(record) : undefined
}

/** 消息内容里的文本块拼成一段文字。 */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is JsonRecord => isRecord(block) && block.type === 'text')
    .map(block => strOf(block.text))
    .join('')
}

/**
 * 把 turn/end 的原因收口成 TurnReason。
 * @param value - 事件里的原始 reason 成员。
 * @returns 带 kind 与 error 成员的原因；非对象应答为 null。
 */
function turnReasonOf(value: unknown): TurnReason | null {
  if (!isRecord(value)) return null
  return {
    kind: textOf(value.kind),
    error: { message: recordOf(value.error).message, code: recordOf(value.error).code },
  }
}

/** 未正常结束时的原因文案。 */
function reasonText(reason: TurnReason | null): string {
  if (reason?.kind === 'error') return [textOf(reason.error?.code), textOf(reason.error?.message)].filter(Boolean).join('：') || '执行失败'
  if (reason?.kind) return `执行未完成：${reason.kind}`
  return '执行未返回结果'
}

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 手机指令执行器。实例由插件的 apply 创建，插件停用时 `dispose()`。
 */
export class CommandRunner {
  /** 幂等记录：键是「来源 peerId + commandId」。 */
  private readonly entries = new Map<string, CommandEntry>()
  /** 台账落盘串行化：并发状态变化不会互相覆盖。 */
  private saving: Promise<void> = Promise.resolve()

  constructor(private readonly options: CommandRunnerOptions) {
    this.restore()
  }

  /**
   * 等本次台账落盘结束；测试与停用路径用来确认文件已写完。
   * @returns 落盘完成的 promise。
   */
  async idle(): Promise<void> {
    await this.saving
  }

  /** 指令台账路径：与手机直连台账同一个 DSH_HOME。 */
  private file(): string {
    return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'awbotdsh-link', COMMAND_LEDGER)
  }

  /**
   * 读回上一次运行的台账：已完成的指令继续用于去重；没结束的按中断收口，
   * 不让手机看到一条永远“执行中”的指令。
   */
  private restore(): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.file(), 'utf8'))
    } catch {
      return
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.commands)) return
    let interrupted = false
    for (const raw of parsed.commands) {
      if (!isRecord(raw)) continue
      const peerId = textOf(raw.peerId)
      const commandId = textOf(raw.commandId)
      const taskId = textOf(raw.taskId)
      if (!peerId || !COMMAND_ID_PATTERN.test(commandId) || !taskId) continue
      const status = textOf(raw.status) as CommandStatus
      if (![...FINISHED, 'queued', 'running', 'blocked'].includes(status)) continue
      const entry: CommandEntry = {
        peerId,
        commandId,
        taskId,
        status,
        progress: '',
        ...(typeof raw.result === 'string' ? { result: raw.result } : {}),
        ...(textOf(raw.sessionId) ? { sessionId: textOf(raw.sessionId) } : {}),
        controller: new AbortController(),
        canceled: false,
        timedOut: false,
        startedAt: Number(raw.startedAt) || Date.now(),
      }
      if (!FINISHED.includes(status)) {
        entry.status = 'failed'
        entry.result = INTERRUPTED_TEXT
        interrupted = true
        try {
          this.options.board.update(taskId, { status: 'failed', detail: INTERRUPTED_TEXT })
        } catch {
          // 任务板里没有这条（已清理）：只保留台账结论。
        }
      }
      this.entries.set(entryKey(peerId, commandId), entry)
    }
    this.prune()
    if (interrupted) this.save()
  }

  /** 台账落盘：只写去重需要的字段，进度不落盘（避免每秒写文件）。 */
  private save(): void {
    const rows = [...this.entries.values()].map(entry => ({
      peerId: entry.peerId,
      commandId: entry.commandId,
      taskId: entry.taskId,
      status: entry.status,
      ...(entry.result !== undefined ? { result: entry.result } : {}),
      ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
      startedAt: entry.startedAt,
    }))
    const file = this.file()
    this.saving = this.saving.then(async () => {
      await mkdir(dirname(file), { recursive: true })
      const temp = `${file}.${String(process.pid)}.tmp`
      await writeFile(temp, JSON.stringify({ commands: rows }), { mode: 0o600 })
      await rename(temp, file)
    }).catch((error: unknown) => {
      this.options.logger?.warn(`手机指令台账写入失败：${failureText(error)}`)
    })
  }

  /**
   * 受理一条手机指令：校验、按来源去重、登记任务板，随后在后台执行。
   * @param request - 来源手机、指令编号、原文与可选目标工作区。
   * @returns 任务板编号，以及创建会话后才有、这里通常为空的会话编号。
   * @throws 指令编号或正文不合法、目标工作区未登记、没有可用 Agent 服务时。
   */
  submit(request: CommandRequest): CommandAccepted {
    const commandId = request.commandId.trim()
    if (!COMMAND_ID_PATTERN.test(commandId)) throw new Error('指令编号格式不正确：需 8–64 位字母、数字、点、下划线或连字符')
    const text = request.text.trim()
    if (!text) throw new Error('指令不能为空')
    if (text.length > COMMAND_TEXT_MAX) throw new Error(`指令不能超过 ${COMMAND_TEXT_MAX} 字`)
    const peerId = request.peerId.trim()
    const key = `${peerId}|${commandId}`
    const existing = this.entries.get(key)
    if (existing) {
      // 同一来源重投不重复执行：把当前进度或结果补发给重投的手机。
      this.options.logger?.info(`手机指令重复投递：${commandId} 沿用任务 ${existing.taskId}`)
      this.replay(existing)
      return acceptedOf(existing)
    }
    // 工作区与 Agent 服务都先同步确认：拒绝就当面回给手机，不留悬空任务。
    const cwd = this.workspacePath(request.workspaceId)
    const agents = this.agents()
    const name = this.options.peerName?.(peerId).trim() || ''
    const task = this.options.board.create({ title: text.slice(0, 60), detail: text, sourceLabel: name ? `手机 · ${name}` : '手机' })
    const entry: CommandEntry = {
      peerId,
      commandId,
      taskId: task.id,
      status: 'queued',
      progress: '',
      controller: new AbortController(),
      canceled: false,
      timedOut: false,
      startedAt: Date.now(),
    }
    this.entries.set(key, entry)
    this.prune()
    this.save()
    void this.run(entry, text, cwd, agents).catch((error: unknown) => {
      this.options.logger?.warn(`手机指令 ${commandId} 执行异常：${failureText(error)}`)
      this.settle(entry, 'failed', failureText(error))
    })
    this.options.logger?.info(`手机指令已受理：${commandId} 任务 ${task.id}${cwd ? `，工作区 ${cwd}` : '，无工作区'}`)
    return acceptedOf(entry)
  }

  /**
   * 直连轮询看到的执行状态。
   * @param peerId - 来源手机。
   * @param commandId - 指令编号。
   * @returns 状态快照；未知指令返回 null（调用方回明确错误）。
   */
  status(peerId: string, commandId: string): CommandView | null {
    const entry = this.entries.get(entryKey(peerId, commandId))
    if (!entry) return null
    return {
      status: entry.status,
      progress: entry.progress,
      ...(entry.result !== undefined ? { result: entry.result } : {}),
      taskId: entry.taskId,
      ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
    }
  }

  /**
   * 取消一条未完成的指令。
   * @param peerId - 来源手机。
   * @param commandId - 指令编号。
   * @returns 是否真的取消了一条执行中的指令。
   */
  cancel(peerId: string, commandId: string): boolean {
    const entry = this.entries.get(entryKey(peerId, commandId))
    if (!entry || FINISHED.includes(entry.status)) return false
    entry.canceled = true
    this.cancelAgent(entry)
    entry.controller.abort()
    this.save()
    return true
  }

  /** 插件停用：结束所有未完成的指令，并丢掉幂等记录。 */
  dispose(): void {
    for (const entry of this.entries.values()) {
      if (FINISHED.includes(entry.status)) continue
      entry.canceled = true
      this.cancelAgent(entry)
      entry.controller.abort()
    }
    this.entries.clear()
  }

  /** 重投补偿：已结束补发终态，执行中补发最近一条进度。 */
  private replay(entry: CommandEntry): void {
    if (entry.result !== undefined && FINISHED.includes(entry.status)) {
      this.options.onResult?.(entry.commandId, entry.status, entry.result, entry.sessionId ?? '')
      return
    }
    if (entry.progress) this.options.onProgress?.(entry.commandId, entry.progress)
  }

  /**
   * 目标工作区目录：编号只能命中 `workspaceRegistry`。
   * 未指定时取最近更新的工作区；一个工作区都没有时返回 undefined（无 cwd 执行）。
   * @param raw - 手机带来的 `workspaceId`。
   * @returns 工作区目录，或 undefined。
   * @throws 指定的工作区未登记或没有可用目录时。
   */
  private workspacePath(raw: unknown): string | undefined {
    const wanted = textOf(raw)
    if (wanted) {
      const registry: unknown = this.options.ctx.get('workspaceRegistry')
      const byId = isRecord(registry) ? rowOf(methodOf(registry, 'get')?.(wanted)) : null
      const hit = byId ?? this.workspaces().find(row => row.id === wanted) ?? null
      if (!hit) throw new Error(`工作区不存在：${wanted.slice(0, 64)}`)
      if (!hit.path) throw new Error(`工作区没有可用目录：${wanted.slice(0, 64)}`)
      return hit.path
    }
    const [newest] = this.workspaces().sort((left, right) => (Date.parse(right.updatedAt) || 0) - (Date.parse(left.updatedAt) || 0))
    return newest?.path || undefined
  }

  /** 本机工作区登记表：没有该服务时为空表。 */
  private workspaces(): WorkspaceRow[] {
    const registry: unknown = this.options.ctx.get('workspaceRegistry')
    if (!isRecord(registry)) return []
    const list = methodOf(registry, 'list')?.()
    if (!Array.isArray(list)) return []
    return list.map(rowOf).filter((row): row is WorkspaceRow => row !== null)
  }

  /** Agent 服务：缺失时明确失败，不静默跳过。 */
  private agents(): JsonRecord {
    const agents: unknown = this.options.ctx.get('agents')
    if (!isRecord(agents) || typeof agents.create !== 'function') throw new Error('当前 DSH 没有可用的 Agent 服务')
    return agents
  }

  /** 幂等记录只保留最近的若干条：已结束的先进先出。 */
  private prune(): void {
    if (this.entries.size <= COMMAND_HISTORY_MAX) return
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= COMMAND_HISTORY_MAX) return
      if (FINISHED.includes(entry.status)) this.entries.delete(key)
    }
  }

  /**
   * 在目标工作区执行一条指令：创建会话、订阅文本增量、等待回合结束后回传终态。
   * @param entry - 这条指令的运行记录。
   * @param text - 用户原文。
   * @param cwd - 目标工作区目录；没有工作区时为 undefined。
   * @param agents - 已确认可用的 Agent 服务。
   */
  private async run(entry: CommandEntry, text: string, cwd: string | undefined, agents: JsonRecord): Promise<void> {
    const ctx = this.options.ctx
    const cleanups: Array<() => void> = []
    let timer: ReturnType<typeof setTimeout> | null = null
    let flushTimer: ReturnType<typeof setTimeout> | null = null
    let pending = ''
    let finalText = ''
    let turnReason: TurnReason | null = null
    // 只在事件回调里赋值：用函数读取，避免 TypeScript 在 await 之后把变量收窄成 null。
    const reason = (): TurnReason | null => turnReason
    const pendingFlush = (): ReturnType<typeof setTimeout> | null => flushTimer
    try {
      entry.status = 'running'
      this.options.board.update(entry.taskId, { status: 'running' })
      const sessionId = `session-${randomUUID()}`
      // 与平台任务同一口径：平台模型授权优先，其次电脑当前默认选择。
      const selection = this.options.agentOptions ? await this.options.agentOptions().catch(() => undefined) : undefined
      if (this.options.agentOptions && (!selection?.provider || !selection.model)) {
        throw new Error('这台电脑还没有可用的模型选择：请先在电脑端配置模型后再下发指令')
      }
      const agentOptions = selection?.provider && selection.model
        ? { provider: selection.provider, model: selection.model }
        : undefined
      // agents.create 读 this.ctx：必须保留服务作为接收者。
      const createAgent = (agents.create as (options: Record<string, unknown>) => Promise<unknown>).bind(agents)
      const create = (directory: string | undefined): Promise<unknown> => createAgent({
        sessionId,
        ...(directory ? { meta: { cwd: directory } } : {}),
        ...(agentOptions ? { agentOptions } : {}),
        signal: entry.controller.signal,
        ...(agentOptions ? {
          setup: (_agentCtx: unknown, raw: unknown) => {
            try {
              const agent = recordOf(raw)
              const select = methodOf(recordOf(agent.model), 'select')
              select?.(agentOptions)
            } catch {
              /* 模型服务尚未就绪时沿用默认选择 */
            }
          },
        } : {}),
      })
      let handle: unknown
      let lastError: unknown
      // 工作区目录被删掉时退回无 cwd 执行：手机不受本机目录状态影响。
      for (const directory of cwd ? [cwd, undefined] : [undefined]) {
        try {
          handle = await create(directory)
          break
        } catch (error: unknown) {
          lastError = error
          if (directory) this.options.logger?.warn(`手机指令 ${entry.commandId} 在 ${directory} 建会话失败，改为无工作区执行：${failureText(error)}`)
        }
      }
      if (handle === undefined) throw lastError instanceof Error ? lastError : new Error(failureText(lastError) || '无法创建 Agent 会话')
      const handleRow = recordOf(handle)
      const agent = recordOf(handleRow.agent)
      const agentSession = recordOf(agent.session)
      entry.agent = agent
      entry.sessionId = textOf(agentSession.id) || textOf(handleRow.sessionId) || sessionId
      try {
        const presets: unknown = ctx.get('permissionPresets')
        if (isRecord(presets)) methodOf(presets, 'set')?.(agent.session, 'workspace-write')
        // 无人值守：审批开着会永远等不到人，一律 never，靠沙箱边界兜底。
        methodOf(agentSession, 'append')?.('approval/policy', { policy: 'never' })
      } catch {
        // 权限服务不可用时沿用会话默认
      }
      timer = setTimeout(() => {
        entry.timedOut = true
        this.cancelAgent(entry)
      }, COMMAND_TIMEOUT_MS)
      /** 发一段进度：每条最多 COMMAND_PROGRESS_MAX 字，剩余留到下一次。 */
      const flush = (): void => {
        if (!pending) return
        const chunk = pending.slice(0, COMMAND_PROGRESS_MAX)
        pending = pending.slice(chunk.length)
        entry.progress = chunk
        this.options.onProgress?.(entry.commandId, chunk)
      }
      const schedule = (): void => {
        if (flushTimer) return
        flushTimer = setTimeout(() => {
          flushTimer = null
          flush()
          if (pending) schedule()
        }, COMMAND_PROGRESS_INTERVAL_MS)
      }
      cleanups.push(ctx.on('agent/assistant-stream', (payload: unknown) => {
        const row = recordOf(payload)
        if (row.agent !== agent.session || recordOf(row.frame).type !== 'chunk') return
        const chunk = recordOf(recordOf(row.frame).chunk)
        if (chunk.type === 'text-delta' && chunk.text) {
          pending += strOf(chunk.text)
          schedule()
        }
      }))
      cleanups.push(ctx.on('session/event', (session: unknown, event: unknown) => {
        if (session !== agent.session) return
        const row = recordOf(event)
        const data = recordOf(row.data)
        if (row.type === 'assistant/message') {
          finalText = contentText(recordOf(data.message).content) || finalText
        } else if (row.type === 'tool/call') {
          pending += `\n• ${textOf(data.name) || '工具'}\n`
          schedule()
        } else if (row.type === 'turn/end') {
          turnReason = turnReasonOf(data.reason)
        }
      }))
      const followup = methodOf(agent, 'followup')
      if (!followup) throw new Error('当前 DSH 的 Agent 不支持追加消息')
      followup({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text }],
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
      const tail = pendingFlush()
      if (tail) {
        clearTimeout(tail)
        flushTimer = null
      }
      flush()
      try {
        const sessions: unknown = ctx.get('sessions')
        if (isRecord(sessions) && typeof sessions.flush === 'function') await (sessions.flush as (target: unknown) => Promise<void>)(agent.session)
      } catch {
        // 落盘失败不影响回执：会话日志随后台写入
      }
      const canceled = !entry.timedOut && (entry.canceled || reason()?.kind === 'aborted')
      if (entry.timedOut) this.settle(entry, 'failed', `执行超时（${String(COMMAND_TIMEOUT_MS / 60_000)} 分钟）`)
      else if (canceled) this.settle(entry, 'canceled', '已取消')
      else if (reason()?.kind !== 'completed') this.settle(entry, 'failed', reasonText(reason()))
      else this.settle(entry, 'done', finalText || entry.progress)
    } catch (error: unknown) {
      this.settle(entry, entry.canceled ? 'canceled' : 'failed', entry.canceled ? '已取消' : failureText(error))
    } finally {
      if (timer) clearTimeout(timer)
      const tailFlush = pendingFlush()
      if (tailFlush) clearTimeout(tailFlush)
      for (const off of cleanups) {
        try {
          off()
        } catch {
          // 订阅已释放
        }
      }
      entry.agent = undefined
    }
  }

  /**
   * 写终态：任务板与手机回传同时收口，重复调用只认第一次。
   * @param entry - 这条指令的运行记录。
   * @param status - done / canceled / failed。
   * @param text - 结果正文；失败时是原因。
   */
  private settle(entry: CommandEntry, status: CommandStatus, text: string): void {
    if (FINISHED.includes(entry.status)) return
    entry.status = status
    entry.result = text.slice(0, RESULT_TEXT_MAX)
    this.save()
    const detail = entry.result.slice(0, BOARD_DETAIL_MAX)
    this.options.board.update(entry.taskId, {
      status: boardStatusOf(status),
      detail: detail || (status === 'done' ? '已完成' : status === 'canceled' ? '已取消' : '执行失败'),
    })
    this.options.onResult?.(entry.commandId, status, entry.result, entry.sessionId ?? '')
    this.options.logger?.info(`手机指令 ${entry.commandId} ${status}（${String(Date.now() - entry.startedAt)}ms）`)
  }

  private cancelAgent(entry: CommandEntry): void {
    try {
      if (entry.agent) methodOf(entry.agent, 'cancel')?.({ kind: 'user' })
    } catch {
      // 已结束的 Agent 不需要再取消
    }
  }
}

function entryKey(peerId: string, commandId: string): string {
  return `${peerId}|${commandId}`
}

function acceptedOf(entry: CommandEntry): CommandAccepted {
  return { taskId: entry.taskId, ...(entry.sessionId ? { sessionId: entry.sessionId } : {}) }
}

/** 工作区登记表的一行；编号为空的行按没有处理。 */
function rowOf(raw: unknown): WorkspaceRow | null {
  const row = recordOf(raw)
  const id = textOf(row.id)
  if (!id) return null
  return { id, path: textOf(row.path), updatedAt: textOf(row.updatedAt) }
}
