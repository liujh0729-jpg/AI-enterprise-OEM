/**
 * 「AI 处理」桥：宿主侧工具与右栏功能页之间的往返通道。
 *
 * 没有 WebSocket 依赖：页面在同一个源上 `fetch` 挂起等待指令（长轮询），
 * 工具把 observe/act 指令投进同一通道并等待结果。通道按 (会话, 页面种类)
 * 区分，多个页面同时打开时互不越界。
 */
import type { AiSurfaceRequest, AiSurfaceResult } from './contract.ts'

export type { AiSurfaceRequest, AiSurfaceResult } from './contract.ts'

/** 投递给页面的一条指令。 */
export interface AiSurfaceCommand {
  readonly id: string
  readonly request: AiSurfaceRequest
}

/** 长轮询挂起上限：超过后返回空指令，页面立即重新挂起。 */
export const POLL_HOLD_MS = 10_000
/** 单条指令的等待上限。 */
export const COMMAND_TIMEOUT_MS = 45_000

interface Inflight {
  readonly resolve: (result: AiSurfaceResult) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface Channel {
  readonly pending: AiSurfaceCommand[]
  readonly waiters: Array<(command: AiSurfaceCommand | null) => void>
  readonly inflight: Map<string, Inflight>
  /** 最近一次 observe 返回的快照 id；act 带快照校验时据此拒绝陈旧操作。 */
  lastSnapshotId?: string
}

/** 通道键：会话与页面种类共同确定一个页面。 */
const channelKey = (sessionId: string, kind: string): string => `${sessionId}\u0000${kind}`

/** 双向桥。两边都是普通异步调用，可以被单元测试直接驱动。 */
export class AiSurfaceBridge {
  readonly #channels = new Map<string, Channel>()
  #sequence = 0

  #nextId(): string {
    return `cmd-${Date.now().toString(36)}-${(this.#sequence++).toString(36)}`
  }

  /** 页面是否已在长轮询（即右栏里真的挂载了这个页面）。 */
  has(sessionId: string, kind: string): boolean {
    return this.#channels.has(channelKey(sessionId, kind))
  }

  /** 某会话里已挂载的页面种类。 */
  kinds(sessionId: string): readonly string[] {
    return [...this.#channels.keys()]
      .filter(key => key.startsWith(`${sessionId}\u0000`))
      .map(key => key.slice(sessionId.length + 1))
  }

  /**
   * 页面挂起等待下一条指令；没有指令时在 {@link POLL_HOLD_MS} 后返回 null。
   * 第一次挂起即注册该页面通道。
   */
  poll(sessionId: string, kind: string): Promise<AiSurfaceCommand | null> {
    const channel = this.#channel(sessionId, kind)
    const next = channel.pending.shift()
    if (next !== undefined) return Promise.resolve(next)
    return new Promise(resolve => {
      // 指令到达时清掉挂起定时器，避免唤醒后 timer 空转到超时（release 亦同）。
      const waiter = (command: AiSurfaceCommand | null): void => {
        clearTimeout(timer)
        resolve(command)
      }
      const timer = setTimeout(() => {
        const index = channel.waiters.indexOf(waiter)
        if (index >= 0) { channel.waiters.splice(index, 1); resolve(null) }
      }, POLL_HOLD_MS)
      channel.waiters.push(waiter)
    })
  }

  /** 页面回报一条指令的结果。未知指令被忽略（重复上报是幂等的）。 */
  settle(sessionId: string, kind: string, commandId: string, result: AiSurfaceResult): void {
    const channel = this.#channels.get(channelKey(sessionId, kind))
    const entry = channel?.inflight.get(commandId)
    if (channel === undefined || entry === undefined) return
    clearTimeout(entry.timer)
    channel.inflight.delete(commandId)
    entry.resolve(result)
  }

  /** 页面卸载：结算所有未完成指令，并移除通道。 */
  release(sessionId: string, kind: string): void {
    const key = channelKey(sessionId, kind)
    const channel = this.#channels.get(key)
    if (channel === undefined) return
    this.#channels.delete(key)
    for (const waiter of channel.waiters.splice(0)) waiter(null)
    for (const [id, entry] of channel.inflight) {
      clearTimeout(entry.timer)
      entry.resolve({ error: 'the page closed before answering' })
      channel.inflight.delete(id)
    }
    channel.pending.length = 0
  }

  /** 插件卸载：释放全部通道。 */
  dispose(): void {
    for (const key of [...this.#channels.keys()]) {
      const [sessionId, kind] = key.split('\u0000') as [string, string]
      this.release(sessionId, kind)
    }
  }

  /**
   * 向页面投递一条指令并等待结果。
   * @param sessionId - 发起工具的会话。
   * @param request - 观察或动作。
   * @param signal - 工具取消信号。
   * @param snapshotId - 动作附带的观察快照 id；与最近一次 observe 不一致时拒绝。
   * @returns 页面结果；没有页面、超时、取消或快照陈旧时给出可读错误。
   */
  dispatch(sessionId: string, request: AiSurfaceRequest, signal?: AbortSignal, snapshotId?: string): Promise<AiSurfaceResult> {
    if (signal?.aborted) return Promise.resolve({ error: 'the request was cancelled' })
    const channel = this.#channels.get(channelKey(sessionId, request.kind))
    if (channel === undefined) {
      return Promise.resolve({ error: 'no AI Agent page is open in this session; open one with its AI Agent button first' })
    }
    if (snapshotId !== undefined && channel.lastSnapshotId !== snapshotId) {
      return Promise.resolve({ error: 'snapshot is stale; observe the page again before acting' })
    }
    const command: AiSurfaceCommand = { id: this.#nextId(), request }
    return new Promise(resolve => {
      let settled = false
      const withdraw = (result: AiSurfaceResult): void => {
        if (settled) return
        settled = true
        // 撤回要同时清掉 inflight 与尚未取走的 pending：只清 inflight 会让页面
        // 之后取到这条已失败的指令并执行，产生工具侧已报错的"幽灵动作"。
        channel.inflight.delete(command.id)
        clearTimeout(timer)
        const queued = channel.pending.indexOf(command)
        if (queued >= 0) channel.pending.splice(queued, 1)
        signal?.removeEventListener('abort', onAbort)
        if (result.observation?.snapshotId !== undefined) channel.lastSnapshotId = result.observation.snapshotId
        resolve(result)
      }
      const onAbort = (): void => { withdraw({ error: 'the request was cancelled' }) }
      const timer = setTimeout(() => withdraw({ error: 'the page did not answer in time' }), COMMAND_TIMEOUT_MS)
      channel.inflight.set(command.id, { resolve: withdraw, timer })
      signal?.addEventListener('abort', onAbort, { once: true })
      const waiter = channel.waiters.shift()
      if (waiter !== undefined) waiter(command)
      else channel.pending.push(command)
    })
  }

  #channel(sessionId: string, kind: string): Channel {
    const key = channelKey(sessionId, kind)
    let channel = this.#channels.get(key)
    if (channel === undefined) {
      channel = { pending: [], waiters: [], inflight: new Map() }
      this.#channels.set(key, channel)
    }
    return channel
  }
}
