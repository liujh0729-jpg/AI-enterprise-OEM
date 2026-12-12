/**
 * 手机⇄主机消息桥：消息、指令、任务结果与设置下发都走 Remote 连接（与远程会话同一条 Noise 安全通道），
 * HTTP 加密帧仍是没上连接那台手机的兜底。
 *
 * 入站：手机调 RPC `awbot.message.send` {text}，消息落进与 `/direct/send` 相同的那条收件箱；
 * `awbot.command.submit` 在电脑工作区执行，`awbot.command.cancel` 结束未完成的指令；
 * `awbot.message.pull` / `awbot.message.ack` 是事件丢失时的兜底（拉取不清空，确认才清）；
 * `awbot.task.progress` / `awbot.task.result` 回报电脑下发到手机的任务。
 * 出站：面板「下发到手机」照旧进 outbox，同时以 `awbot.message` 事件推给已连接的手机；
 * 指令的 `awbot.command.progress` / `awbot.command.result` 事件同理。
 * 设置：手机调 RPC `awbot.settings.get` 拉本机 AIPDD Key 与模型授权，缺的字段不出现（手机保留本地值）。
 * 只读浏览：`awbot.workspace.list` / `awbot.session.list` / `awbot.session.transcript` 让已配对手机
 * 查看电脑的工作区、最近会话与会话文本，与直连三个 `/direct/*` 路由同一份读取口径，不写任何状态。
 */
import { reportStatusOf, type CommandAccepted, type CommandRequest, type CommandStatus, type CommandView, type PhoneTaskReport } from './command-runner.js'
import type { DirectLink, DirectMessage } from './direct-link.js'
import type { BrowserWorkspace } from './workspace-browser.js'

/** 手机发消息的 RPC 方法名：固定 awbot.* 命名空间，与远程会话共用一条连接。 */
export const PHONE_MESSAGE_RPC = 'awbot.message.send'
/** 主机推送手机消息的事件主题。 */
export const PHONE_MESSAGE_TOPIC = 'awbot.message'
/** 手机回报任务执行结果的 RPC 方法名（诊断用：引擎不可用等失败在这里留痕）。 */
export const PHONE_TASK_RESULT_RPC = 'awbot.task.result'
/** 手机回报任务进度的 RPC 方法名。 */
export const PHONE_TASK_PROGRESS_RPC = 'awbot.task.progress'
/** 手机拉取本机设置的 RPC 方法名：无参数，应答里只带本机确有值的字段。 */
export const PHONE_SETTINGS_RPC = 'awbot.settings.get'
/** 手机下发指令的 RPC 方法名。 */
export const PHONE_COMMAND_SUBMIT_RPC = 'awbot.command.submit'
/** 手机取消指令的 RPC 方法名。 */
export const PHONE_COMMAND_CANCEL_RPC = 'awbot.command.cancel'
/** 手机轮询指令状态的 RPC 方法名：事件丢失时从这里拿同一份进度与终态。 */
export const PHONE_COMMAND_STATUS_RPC = 'awbot.command.status'
/** 手机拉取待发消息的 RPC 方法名：只读，不清空。 */
export const PHONE_MESSAGE_PULL_RPC = 'awbot.message.pull'
/** 手机确认已收到消息的 RPC 方法名：确认后才从 outbox 清掉。 */
export const PHONE_MESSAGE_ACK_RPC = 'awbot.message.ack'
/** 主机推送指令进度的事件主题。 */
export const PHONE_COMMAND_PROGRESS_TOPIC = 'awbot.command.progress'
/** 主机推送指令终态的事件主题。 */
export const PHONE_COMMAND_RESULT_TOPIC = 'awbot.command.result'
/** 手机选择下发目标用的电脑工作区列表 RPC 方法名：无参数。 */
export const PHONE_WORKSPACE_LIST_RPC = 'awbot.workspace.list'
/** 单条消息上限：与面板输入框一致，超出直接拒收。 */
export const PHONE_MESSAGE_TEXT_MAX = 4000
/** 手机回报的进度行上限：任务板一行说明的长短。 */
const PHONE_TASK_TEXT_MAX = 200

/** 下发给手机的模型授权：字段与平台心跳写入的 `model.json` 一致。 */
/** 本机设置的下发内容：只同步 AIPDD Key；模型由手机自己选择。 */
export interface PhoneSettings {
  aipddApiKey?: string
}

/** Remote 插件在根上下文上的扩展面；成员可选，插件未就绪或版本较旧时缺项。 */
export interface RemoteExtensionControl {
  readonly registerHostRpc?: (name: string, handler: (params: unknown) => Promise<unknown>) => () => void
  readonly emitHostEvent?: (topic: string, payload: unknown) => number
}

export interface PhoneMessageBridgeOptions {
  /** 直连台账：入站消息进手机名下的收件箱，也用来校验来源手机；只有一台已配对时允许省略 peerId。 */
  link: Pick<DirectLink, 'acceptMessage' | 'list'>
  /** 惰性读 Remote 控件：Remote 插件可能比本插件晚就绪。 */
  control: () => RemoteExtensionControl | undefined
  /** 桥接失败只记日志，不影响既有 HTTP 帧路径。 */
  warn?: (message: string) => void
  /** 成功路径的日志：RPC 耗时、设置下发与消息推送。 */
  info?: (message: string) => void
  /** 本机设置读取面；未提供时 `awbot.settings.get` 只回 `{ ok: true }`。 */
  readSettings?: () => Promise<PhoneSettings | null>
  /** 指令执行端（手机 → 电脑）：受理与取消；未提供时指令 RPC 明确报未接入。 */
  command?: {
    submit: (request: CommandRequest) => CommandAccepted
    cancel: (peerId: string, commandId: string) => boolean
    status: (peerId: string, commandId: string) => CommandView | null
  }
  /** outbox 兜底读写：事件推送失败时手机拉取，确认后才由 `ack` 清。 */
  outbox?: {
    pull: (peerId: string, limit?: number) => DirectMessage[]
    ack: (peerId: string, ids: string[]) => number
  }
  /** 手机回报电脑下发任务（进度或终态）写进任务板。 */
  reportTask?: (report: PhoneTaskReport) => void
  /**
   * 手机选择下发目标用：电脑工作区列表。
   * 未提供时明确报未接入；读取面的拒绝原因原样回给手机。
   */
  browse?: {
    workspaces: () => Promise<BrowserWorkspace[]> | BrowserWorkspace[]
  }
}

/**
 * 手机消息的 Remote 侧接线。
 *
 * 连接与 HTTP 帧在同一次配对后并存：事件先到手机，outbox 仍是兜底（手机拉取后回执清除）。
 * 桥接的任何失败都只记录，面板与直连路由照旧工作。
 */
export class PhoneMessageBridge {
  private disposeRpc: Array<() => void> = []

  constructor(private readonly options: PhoneMessageBridgeOptions) {}

  /** 注册入站 RPC；Remote 控件缺注册面时保持 HTTP 帧一条路。重复调用无副作用。 */
  start(): void {
    if (this.disposeRpc.length) return
    try {
      const control = this.options.control()
      if (typeof control?.registerHostRpc !== 'function') return
      this.disposeRpc = [
        control.registerHostRpc(PHONE_MESSAGE_RPC, params => this.serve(PHONE_MESSAGE_RPC, () => this.receive(params))),
        control.registerHostRpc(PHONE_TASK_RESULT_RPC, params => this.serve(PHONE_TASK_RESULT_RPC, () => this.recordTaskResult(params))),
        control.registerHostRpc(PHONE_SETTINGS_RPC, () => this.serve(PHONE_SETTINGS_RPC, () => this.settings())),
        control.registerHostRpc(PHONE_TASK_PROGRESS_RPC, params => this.serve(PHONE_TASK_PROGRESS_RPC,
          () => this.recordTaskProgress(params))),
        control.registerHostRpc(PHONE_COMMAND_SUBMIT_RPC, params => this.serve(PHONE_COMMAND_SUBMIT_RPC, () => this.submitCommand(params))),
        control.registerHostRpc(PHONE_COMMAND_CANCEL_RPC, params => this.serve(PHONE_COMMAND_CANCEL_RPC, () => this.cancelCommand(params))),
        control.registerHostRpc(PHONE_COMMAND_STATUS_RPC, params => this.serve(PHONE_COMMAND_STATUS_RPC, () => this.commandStatus(params))),
        control.registerHostRpc(PHONE_MESSAGE_PULL_RPC, params => this.serve(PHONE_MESSAGE_PULL_RPC, () => this.pullMessages(params))),
        control.registerHostRpc(PHONE_MESSAGE_ACK_RPC, params => this.serve(PHONE_MESSAGE_ACK_RPC, () => this.ackMessages(params))),
        control.registerHostRpc(PHONE_WORKSPACE_LIST_RPC, () => this.serve(PHONE_WORKSPACE_LIST_RPC, () => this.listWorkspaces())),
      ]
      this.options.info?.(`手机消息 RPC 已注册：${String(this.disposeRpc.length)} 个方法`)
    } catch (error) {
      this.stop()
      this.options.warn?.(`手机消息 RPC 注册失败：${failureText(error)}`)
    }
  }

  /** 插件停用或 Remote 服务换实例：撤掉入站 RPC。 */
  stop(): void {
    const disposers = this.disposeRpc
    this.disposeRpc = []
    for (const dispose of disposers) {
      try {
        dispose()
      } catch (error) {
        this.options.warn?.(`手机消息 RPC 注销失败：${failureText(error)}`)
      }
    }
  }

  /** 出站：把已进 outbox 的消息推给已连接的手机；没有连接时留在 outbox 等拉取。 */
  publish(message: DirectMessage): void {
    try {
      const control = this.options.control()
      if (typeof control?.emitHostEvent !== 'function') return
      const clients = control.emitHostEvent(PHONE_MESSAGE_TOPIC, { id: message.id, at: message.at, text: message.text })
      if (clients > 0) this.options.info?.(`推送消息给已连接手机：${message.id}（${message.text.length} 字，连接 ${String(clients)} 台）`)
      else this.options.warn?.(`手机消息推送：当前没有已连接的手机，${message.id} 留在 outbox 等手机拉取`)
    } catch (error) {
      this.options.warn?.(`手机消息推送失败：${failureText(error)}`)
    }
  }

  /**
   * 出站：把指令进度推给已连接的手机。没有连接时不记 warn——执行中的进度每秒一条，
   * 手机仍可经 `/direct/command-status` 拉到同一份数据。
   * @param commandId - 指令编号。
   * @param text - 一条进度（执行端已限长）。
   */
  publishCommandProgress(commandId: string, text: string): void {
    try {
      const control = this.options.control()
      if (typeof control?.emitHostEvent !== 'function') return
      control.emitHostEvent(PHONE_COMMAND_PROGRESS_TOPIC, { commandId, text })
    } catch (error) {
      this.options.warn?.(`指令进度推送失败：${failureText(error)}`)
    }
  }

  /**
   * 出站：把指令终态推给已连接的手机；没有连接时留一行日志，手机下一次轮询会拿到同一结果。
   * @param commandId - 指令编号。
   * @param status - done / failed / canceled。
   * @param text - 结果正文；失败时是原因。
   * @param sessionId - 执行会话编号，空串表示没有。
   */
  publishCommandResult(commandId: string, status: CommandStatus, text: string, sessionId: string): void {
    try {
      const control = this.options.control()
      if (typeof control?.emitHostEvent !== 'function') return
      const payload = { commandId, status, text, ...(sessionId ? { sessionId } : {}) }
      const clients = control.emitHostEvent(PHONE_COMMAND_RESULT_TOPIC, payload)
      if (clients > 0) this.options.info?.(`推送指令结果给已连接手机：${commandId} ${status}（连接 ${String(clients)} 台）`)
      else this.options.warn?.(`指令结果推送：当前没有已连接的手机，${commandId} 结果留在直连状态查询里`)
    } catch (error) {
      this.options.warn?.(`指令结果推送失败：${failureText(error)}`)
    }
  }

  /**
   * 统一收口自定义 RPC：计时并在主机日志留一行，失败照原样抛回手机（手机据此提示原因）。
   * @param name - 方法名，日志里用来区分调用。
   * @param run - 实际处理函数，同步抛错也记失败日志。
   * @returns 处理函数的结果。
   */
  private async serve(name: string, run: () => unknown): Promise<unknown> {
    const startedAt = Date.now()
    try {
      const result = await Promise.resolve().then(run)
      this.options.info?.(`远程调用 ${name} 完成 ${Date.now() - startedAt}ms`)
      return result
    } catch (error) {
      this.options.warn?.(`远程调用 ${name} 失败 ${Date.now() - startedAt}ms：${failureText(error)}`)
      throw error
    }
  }

  /**
   * 下发本机配置：AIPDD Key 与平台模型授权都在同一条已加密连接上给手机，空值不出现。
   * 读取失败回 `{ ok: true }` 让手机保留本地值，并记一条 warn。
   * @returns `{ ok: true }` 加上本机确有值的字段。
   */
  private async settings(): Promise<{ ok: true } & PhoneSettings> {
    let values: PhoneSettings | null
    try {
      values = (await this.options.readSettings?.()) ?? null
    } catch (error) {
      this.options.warn?.(`下发本机配置给手机失败：${failureText(error)}`)
      return { ok: true }
    }
    const aipddApiKey = typeof values?.aipddApiKey === 'string' ? values.aipddApiKey.trim() : ''
    this.options.info?.(`下发本机配置给手机：AIPDD Key ${aipddApiKey ? '已配置' : '未配置'}`)
    return { ok: true, ...(aipddApiKey ? { aipddApiKey } : {}) }
  }

  /**
   * 入站处理：校验文本、认领手机、落进收件箱。
   * @param params - 线上参数，`{ text, peerId? }`。
   * @returns 已进收件箱的消息。
   */
  private receive(params: unknown): DirectMessage {
    const input = isRecord(params) ? params : {}
    const text = typeof input.text === 'string' ? input.text.trim() : ''
    if (!text) throw new Error('消息不能为空')
    if (text.length > PHONE_MESSAGE_TEXT_MAX) throw new Error(`消息不能超过 ${PHONE_MESSAGE_TEXT_MAX} 字`)
    return this.options.link.acceptMessage(this.resolvePeer(input.peerId), text)
  }

  /**
   * 手机回报电脑下发任务的终态：running / blocked 是执行中，其余是终态。
   * 任务板按消息编号更新；失败同时在主机日志留痕（引擎不可用、执行超时等）。
   * @param params - 线上参数，`{ taskId, status, text?, peerId? }`。
   * @returns 已受理的确认。
   */
  private recordTaskResult(params: unknown): { ok: true } {
    const input = isRecord(params) ? params : {}
    const status = reportStatusOf(typeof input.status === 'string' ? input.status : '')
    if (!status) throw new Error('任务结果状态无效')
    const taskId = typeof input.taskId === 'string' ? input.taskId.trim() : ''
    const text = typeof input.text === 'string' ? input.text : ''
    if (status === 'failed') {
      this.options.warn?.(`手机任务执行失败（${taskId.slice(0, 40) || '未编号'}）：${text.slice(0, 200) || '未提供原因'}`)
    }
    this.options.reportTask?.({
      peerId: this.softPeer(input.peerId),
      taskId,
      status,
      ...(text ? { text } : {}),
    })
    return { ok: true }
  }

  /**
   * 手机回报电脑下发任务的进度：写进任务板那一条记录的说明。
   * @param params - 线上参数，`{ taskId, text, peerId? }`。
   * @returns 已受理的确认。
   */
  private recordTaskProgress(params: unknown): { ok: true } {
    const input = isRecord(params) ? params : {}
    const taskId = typeof input.taskId === 'string' ? input.taskId.trim() : ''
    if (!taskId) throw new Error('缺少任务编号')
    const text = typeof input.text === 'string' ? input.text.trim() : ''
    if (!text) throw new Error('进度不能为空')
    this.options.reportTask?.({
      peerId: this.softPeer(input.peerId),
      taskId,
      status: 'running',
      progress: text.slice(0, PHONE_TASK_TEXT_MAX),
    })
    return { ok: true }
  }

  /**
   * 手机下发指令：受理即在电脑工作区执行，进度与终态以 `awbot.command.*` 事件回到手机。
   * @param params - 线上参数，`{ commandId, text, workspaceId?, peerId? }`。
   * @returns `{ ok: true, taskId, sessionId? }`。
   */
  private submitCommand(params: unknown): { ok: true; taskId: string; sessionId?: string } {
    const input = isRecord(params) ? params : {}
    const command = this.options.command
    if (!command) throw new Error('本机未接入手机指令执行')
    const workspaceId = typeof input.workspaceId === 'string' ? input.workspaceId.trim() : ''
    const accepted = command.submit({
      peerId: this.resolvePeer(input.peerId),
      commandId: typeof input.commandId === 'string' ? input.commandId.trim() : '',
      text: typeof input.text === 'string' ? input.text : '',
      ...(workspaceId ? { workspaceId } : {}),
    })
    this.options.info?.(`手机指令受理：任务 ${accepted.taskId}`)
    return { ok: true, taskId: accepted.taskId, ...(accepted.sessionId ? { sessionId: accepted.sessionId } : {}) }
  }

  /**
   * 手机轮询指令状态（事件丢失时的兜底）：与直连 `/direct/command-status` 同一份快照。
   * @param params - 线上参数，`{ commandId, peerId? }`。
   * @returns `{ ok: true }` 加上状态、进度、结果与任务/会话编号。
   */
  private commandStatus(params: unknown): { ok: true } & CommandView {
    const input = isRecord(params) ? params : {}
    const command = this.options.command
    if (!command) throw new Error('本机未接入手机指令执行')
    const commandId = typeof input.commandId === 'string' ? input.commandId.trim() : ''
    if (!commandId) throw new Error('缺少指令编号')
    const view = command.status(this.resolvePeer(input.peerId), commandId)
    if (!view) throw new Error(`指令不存在或已过期：${commandId.slice(0, 64)}`)
    return { ok: true, ...view }
  }

  /**
   * 手机取消未完成的指令；已经结束或不存在的指令按无操作处理（手机侧结果仍是 `{ ok: true }`）。
   * @param params - 线上参数，`{ commandId, peerId? }`。
   * @returns 已受理的确认。
   */
  private cancelCommand(params: unknown): { ok: true } {
    const input = isRecord(params) ? params : {}
    const command = this.options.command
    if (!command) throw new Error('本机未接入手机指令执行')
    const commandId = typeof input.commandId === 'string' ? input.commandId.trim() : ''
    if (!commandId) throw new Error('缺少指令编号')
    if (!command.cancel(this.resolvePeer(input.peerId), commandId)) {
      this.options.warn?.(`手机指令取消：${commandId} 不存在或已结束`)
    }
    return { ok: true }
  }

  /**
   * outbox 兜底：手机拉取待发消息，只读不清空。
   * @param params - 线上参数，`{ peerId?, limit? }`。
   * @returns `{ ok: true, messages }`，每条含编号、时间与正文。
   */
  private pullMessages(params: unknown): { ok: true; messages: Array<{ id: string; at: string; text: string }> } {
    const input = isRecord(params) ? params : {}
    const outbox = this.options.outbox
    if (!outbox) throw new Error('本机未接入消息队列')
    const limit = Number(input.limit)
    const messages = outbox.pull(this.resolvePeer(input.peerId), Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : undefined)
    return { ok: true, messages: messages.map(message => ({ id: message.id, at: message.at, text: message.text })) }
  }

  /**
   * outbox 兜底：手机确认已收到，确认过的消息才清。
   * @param params - 线上参数，`{ ids, peerId? }`。
   * @returns `{ ok: true, acked }`，acknowledged 条数。
   */
  private ackMessages(params: unknown): { ok: true; acked: number } {
    const input = isRecord(params) ? params : {}
    const outbox = this.options.outbox
    if (!outbox) throw new Error('本机未接入消息队列')
    const ids = Array.isArray(input.ids)
      ? input.ids.map(id => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)
      : []
    if (!ids.length) throw new Error('需要至少一条消息编号')
    return { ok: true, acked: outbox.ack(this.resolvePeer(input.peerId), ids) }
  }

  /**
   * 只读浏览：本机工作区列表，与 `/direct/workspaces` 同一份数据；只用于选择下发目标。
   * @returns `{ ok: true, workspaces }`。
   */
  private async listWorkspaces(): Promise<{ ok: true; workspaces: BrowserWorkspace[] }> {
    const browse = this.options.browse
    if (!browse) throw new Error('本机未接入手机只读浏览')
    return { ok: true, workspaces: await browse.workspaces() }
  }

  /**
   * 手机身份：优先用手机带上的 peerId；运行时没有把连接身份透给 RPC handler，
   * 所以只有一台已配对手机时按它归属，多台时拒绝猜测。
   * @param raw - `params.peerId`，可省略。
   * @returns 该消息所属的已配对手机 peerId。
   */
  private resolvePeer(raw: unknown): string {
    const peers = this.options.link.list()
    const id = typeof raw === 'string' ? raw.trim() : ''
    if (id) {
      if (!peers.some(peer => peer.id === id)) throw new Error('手机未配对或已解除')
      return id
    }
    const [only] = peers
    if (peers.length === 1 && only !== undefined) return only.id
    throw new Error('无法确定消息来源的手机')
  }

  /**
   * 回报类调用的来源：解析不到就留空，任务板按编号找任务，不因多台手机拒收回执。
   * @param raw - `params.peerId`，可省略。
   * @returns 已配对手机 peerId，或空串。
   */
  private softPeer(raw: unknown): string {
    const peers = this.options.link.list()
    const id = typeof raw === 'string' ? raw.trim() : ''
    if (id && peers.some(peer => peer.id === id)) return id
    const [only] = peers
    return peers.length === 1 && only !== undefined ? only.id : ''
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
