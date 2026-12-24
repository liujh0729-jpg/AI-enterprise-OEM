/**
 * 本机工具箱（Tools 上下文）的读写方法。
 *
 * 提交与轮询都返回旧适配器的任务行 {@link ToolTask}；规范任务模型是契约的
 * `Job`（`done` 对应 `succeeded`）。传输实现只有 `tasks.ts` 一份：任务跟踪优先
 * `subscribeJobEvents`（SSE），失败或环境不支持时自动降级到既有轮询；这里只负责
 * 任务语义：状态映射、终态判定、超时/取消时请求宿主取消、失败转统一错误。
 */
import type { JobStatus } from '../../contract/job.js'
import { getJson, isRecord, postBinary, postJson } from '../http.js'
import {
  POLL_INTERVAL_MS, PollStoppedError, pollTask, pollUntil, subscribeJobEvents,
  type JobEventSnapshot,
} from '../tasks.js'
import { ApiError, toApiError } from './errors.js'
import { API_PATHS } from './paths.js'
import type {
  ToolCatalog,
  ToolTask,
  ToolTaskProgress,
  ToolTaskStatus,
  UploadedFile,
} from './dto.js'

/** 终态任务不再变化。 */
const TERMINAL_STATUSES: ReadonlySet<ToolTaskStatus> = new Set<ToolTaskStatus>([
  'done',
  'failed',
  'cancelled',
])

/** 任务是否已到终态。 */
export function isTerminalToolTask(task: ToolTask): boolean {
  return TERMINAL_STATUSES.has(task.status)
}

/** 工具任务状态 → 契约任务状态：`done` 对应 `succeeded`，其余同名。 */
export function jobStatusOfToolStatus(status: ToolTaskStatus): JobStatus {
  return status === 'done' ? 'succeeded' : status
}

/** 契约任务状态 → 工具任务状态：`succeeded` 对应 `done`，其余同名。 */
export function toolStatusOfJobStatus(status: JobStatus): ToolTaskStatus {
  return status === 'succeeded' ? 'done' : status
}

/**
 * 任务行里的进度文本。任务行来自线上 JSON，终态行与旧适配器可能不带
 * `progress`；缺字段按空串处理，快照转换不能因此抛错——一次转换失败会被
 * 轮询当成“读取失败”重试，已经到终态的任务就永远收不到结论。
 */
function progressLabelOf(task: ToolTask): string {
  // 线上行不走类型检查，`progress` 按可缺省读取，而不是相信声明里的必填。
  const progress = (task as { readonly progress?: Partial<ToolTaskProgress> }).progress
  return typeof progress?.label === 'string' ? progress.label.trim() : ''
}

/** 工具任务行 → 事件快照：事件流与兜底读取共用同一形状。 */
export function toolTaskSnapshot(task: ToolTask): JobEventSnapshot {
  const error = task.status === 'failed'
    ? { code: 'JOB_FAILED', message: task.error || '任务失败', retryable: false }
    : task.status === 'cancelled'
      ? { code: 'JOB_CANCELLED', message: task.error || '任务已取消', retryable: false }
      : undefined
  return {
    jobId: task.id,
    status: jobStatusOfToolStatus(task.status),
    progress: progressLabelOf(task),
    ...(error === undefined ? {} : { error }),
  }
}

/** 一次请求的取消选项。 */
export interface RequestOptions {
  readonly signal?: AbortSignal
}

/**
 * 读取执行器目录。
 * @throws ApiError 目录接口不可用时。
 */
export async function fetchToolCatalog(): Promise<ToolCatalog> {
  try {
    const payload = await getJson<unknown>(API_PATHS.tools.catalog)
    const raw = isRecord(payload) ? payload : {}
    return {
      tools: Array.isArray(raw.tools) ? raw.tools as ToolCatalog['tools'] : [],
      groups: isRecord(raw.groups) ? raw.groups as ToolCatalog['groups'] : {},
      nav: Array.isArray(raw.nav) ? raw.nav as ToolCatalog['nav'] : [],
    }
  } catch (error) {
    throw toApiError(error)
  }
}

/**
 * 读取一个项目下的工具任务。
 * @param projectId - 任务所属项目（工具工作区见 `toolbox/workspace.ts`）。
 * @throws ApiError 列表接口不可用时。
 */
export async function fetchToolTasks(projectId: string, options: RequestOptions = {}): Promise<ToolTask[]> {
  try {
    const payload = await getJson<{ tasks?: unknown }>(API_PATHS.tools.tasks(projectId), {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    return Array.isArray(payload.tasks) ? payload.tasks as ToolTask[] : []
  } catch (error) {
    throw toApiError(error)
  }
}

/**
 * 读取一个任务的当前快照。
 *
 * 宿主 `GET /api/drama/tools/task` 返回 `{ task }`（面板的旧 JS 也是取 `payload.task`），
 * 与 `submitTool` 同一个包络约定；这里解开它，同时容忍裸任务对象，避免调用方
 * 拿到一个有 `task` 字段的对象后 `status` 永远读不到而卡在「生成中」。
 * @throws ApiError 查询失败时。
 */
export async function fetchToolTask(taskId: string, options: RequestOptions = {}): Promise<ToolTask> {
  try {
    const payload = await getJson<unknown>(API_PATHS.tools.task(taskId), {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    if (isRecord(payload) && isRecord(payload.task)) return payload.task as unknown as ToolTask
    if (!isRecord(payload) || typeof payload.id !== 'string') {
      throw new ApiError({ code: 'INVALID_REQUEST', message: `宿主没有返回工具任务：${taskId}` })
    }
    return payload as unknown as ToolTask
  } catch (error) {
    throw toApiError(error)
  }
}

/**
 * 提交一次工具执行。
 * @param projectId - 任务所属项目。
 * @param kind - 工具种类（宿主工具箱目录里的 `kind`）。
 * @param input - 表单输入；键由工具执行器定义。
 * @returns 刚创建的任务。
 * @throws ApiError 提交失败或宿主没有返回任务时。
 */
export async function submitTool(
  projectId: string,
  kind: string,
  input: Readonly<Record<string, unknown>>,
): Promise<ToolTask> {
  try {
    const payload = await postJson<{ task?: unknown }>(API_PATHS.tools.submit, { projectId, kind, input })
    if (!isRecord(payload.task) || typeof payload.task.id !== 'string') {
      throw new ApiError({ code: 'INVALID_REQUEST', message: '宿主没有返回工具任务' })
    }
    return payload.task as unknown as ToolTask
  } catch (error) {
    throw toApiError(error)
  }
}

/**
 * 请求宿主取消一个任务。
 * @throws ApiError 取消请求失败时；调用方按需忽略。
 */
export async function cancelTool(taskId: string): Promise<void> {
  try {
    await postJson<unknown>(API_PATHS.tools.cancel, { id: taskId })
  } catch (error) {
    throw toApiError(error)
  }
}

/**
 * 提示词助手：用随包的 prompt-master 规则优化草稿、生成反向词或适配平台语法。
 * @param input - 动作、草稿与可选平台/风格。
 * @returns 正向词与反向词。
 */
export async function assistToolPrompt(input: {
  action: 'optimize' | 'negative' | 'adapt'
  text: string
  platform?: string
  style?: string
}): Promise<{ prompt: string; negative: string }> {
  try {
    return await postJson<{ prompt: string; negative: string }>(API_PATHS.tools.promptAssist, input)
  } catch (error) {
    throw toApiError(error)
  }
}

/** {@link pollTool} 的配置。 */
export interface PollToolOptions {
  /** 外部取消信号。 */
  readonly signal?: AbortSignal
  /** 轮询间隔；默认与任务列表一致（2s）。 */
  readonly intervalMs?: number
  /** 等多久后放弃；省略表示一直等到终态。 */
  readonly timeoutMs?: number
  /** 每次观察到的任务，包含终态那一次。 */
  readonly onProgress?: (task: ToolTask) => void
}

/** 尽力请求宿主取消；取消失败不覆盖已经得到的结论。 */
async function requestCancel(taskId: string): Promise<void> {
  try {
    await cancelTool(taskId)
  } catch {
    // 取消是尽力而为：调用方已经有超时或取消结论。
  }
}

/**
 * 轮询一个工具任务直到终态。
 *
 * 超时或取消时先请求宿主取消任务，再抛出统一错误（`TIMEOUT` / `JOB_CANCELLED`）；
 * 单次查询失败直接抛出该错误，由调用方决定是否重试。
 * @param taskId - {@link submitTool} 返回的任务 ID。
 * @param options - 间隔、超时、取消与进度回调。
 * @returns 终态任务（`done` / `failed` / `cancelled`）。
 */
export async function pollTool(taskId: string, options: PollToolOptions = {}): Promise<ToolTask> {
  try {
    return await pollUntil<ToolTask>({
      fetch: signal => fetchToolTask(taskId, { signal }),
      isTerminal: isTerminalToolTask,
      ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.onProgress === undefined ? {} : { onData: options.onProgress }),
    })
  } catch (error) {
    if (error instanceof PollStoppedError) {
      await requestCancel(taskId)
      if (error.reason === 'timeout') {
        throw new ApiError({ code: 'TIMEOUT', message: `工具任务 ${taskId} 轮询超时` })
      }
      throw new ApiError({ code: 'JOB_CANCELLED', message: '工具任务轮询已取消' })
    }
    throw toApiError(error)
  }
}

/** {@link trackToolTasks} 的观察回调；列表变化只回调整份列表，页面不自行合并。 */
export interface TrackToolTasksHandlers {
  /** 每次任务列表变化都会回调；顺序与 `GET /tools/tasks` 一致。 */
  readonly onTasks: (tasks: readonly ToolTask[]) => void
  /** 列表读取或事件读取的单次失败；跟踪本身继续。 */
  readonly onError?: (error: unknown) => void
  /** 列表同步间隔（降级轮询），默认 {@link POLL_INTERVAL_MS}。 */
  readonly intervalMs?: number
  /** 外部取消信号；与 {@link ToolTaskTracking.stop} 等价。 */
  readonly signal?: AbortSignal
}

/** {@link trackToolTasks} 返回的句柄。 */
export interface ToolTaskTracking {
  /** 立即重新同步一次列表（提交或取消后调用）。 */
  refresh(): void
  /** 停止跟踪；重复调用无副作用，可直接用作 effect 清理。 */
  stop(): void
}

/**
 * 跟踪一个项目的工具任务列表。
 *
 * 每个进行中的任务优先订阅 `subscribeJobEvents`（SSE，`/jobs/{id}/events`）；
 * `EventSource` 不存在、连接打不开或断开时，`subscribeJobEvents` 自己会降级，
 * 这里随即停掉全部逐任务订阅、退回工具页原有的列表轮询（一次请求读全部任务）。
 * 快照只带状态与进度文本，终态时补读一次列表把结果行取全；每个任务的终态只在
 * 第一次到达时处理，重复终态直接丢弃。事件流可用时列表只在首次、任务终态与
 * `refresh()` 时重读（提交/取消后由页面调用），不再按间隔轮询。
 * @param projectId - 任务所属项目（工具工作区见 `toolbox/workspace.ts`）。
 * @param handlers - 列表回调、错误回调、间隔与取消信号。
 * @returns 刷新与停止句柄。
 */
export function trackToolTasks(projectId: string, handlers: TrackToolTasksHandlers): ToolTaskTracking {
  const control = new AbortController()
  const intervalMs = handlers.intervalMs ?? POLL_INTERVAL_MS
  /** 最近一次已知的任务行；事件只覆盖其中的状态/进度/错误。 */
  const rows = new Map<string, ToolTask>()
  /** 列表顺序；事件带来的新任务在下次列表同步时入列。 */
  const order: string[] = []
  const subscriptions = new Map<string, () => void>()
  /** 已处理过终态的任务：后到的终态与非终态都不再改动列表。 */
  const settled = new Set<string>()
  let listPoll: (() => void) | null = null
  let stopped = false
  /** 两处状态只在闭包里写入；静态分析看不到写入，守卫统一经读函数。 */
  const isStopped = (): boolean => stopped
  const hasListPoll = (): boolean => listPoll !== null

  const emit = (): void => {
    if (stopped) return
    const next: ToolTask[] = []
    for (const id of order) {
      const row = rows.get(id)
      if (row !== undefined) next.push(row)
    }
    handlers.onTasks(next)
  }

  const unsubscribe = (taskId: string): void => {
    const stop = subscriptions.get(taskId)
    if (stop === undefined) return
    subscriptions.delete(taskId)
    stop()
  }

  const stopAllSubscriptions = (): void => {
    for (const taskId of [...subscriptions.keys()]) unsubscribe(taskId)
  }

  /** 事件流不可用：停掉逐任务订阅，退回工具页原有的列表轮询。 */
  const fallbackToPoll = (): void => {
    if (stopped || listPoll !== null) return
    stopAllSubscriptions()
    listPoll = pollTask<ToolTask[]>({
      fetch: signal => fetchToolTasks(projectId, { signal }),
      onData: (list) => { syncFromList(list) },
      onError: (error) => { handlers.onError?.(error) },
      intervalMs,
      signal: control.signal,
    })
  }

  /** 终态只处理一次：关掉该任务的订阅，并补读一次列表取回结果与错误文本。 */
  const settle = (taskId: string): void => {
    if (settled.has(taskId)) return
    settled.add(taskId)
    unsubscribe(taskId)
    void readList()
  }

  /** 一帧事件快照 → 任务行：保留本地已读到的进度数字与原任务字段。 */
  const applySnapshot = (taskId: string, snapshot: JobEventSnapshot, terminal: boolean): void => {
    if (stopped || settled.has(taskId)) return
    const row = rows.get(taskId)
    if (row === undefined) {
      // 事件先于列表到达：只补一次列表，任务行缺失时不臆造。
      if (terminal) settle(taskId)
      return
    }
    const status = toolStatusOfJobStatus(snapshot.status)
    const label = snapshot.progress.trim()
    const message = snapshot.error?.message
    rows.set(taskId, {
      ...row,
      status,
      updatedAt: new Date().toISOString(),
      progress: label === '' ? row.progress : { ...row.progress, label },
      ...(message === undefined || message === '' ? {} : { error: message }),
    })
    emit()
    if (terminal) settle(taskId)
  }

  const ensureSubscription = (taskId: string): void => {
    if (stopped || listPoll !== null || subscriptions.has(taskId) || settled.has(taskId)) return
    // 浏览器没有 EventSource：直接沿用列表轮询，不先起一条必然降级的逐任务订阅。
    const ctor = (globalThis as typeof globalThis & { EventSource?: unknown }).EventSource
    if (typeof ctor !== 'function') {
      fallbackToPoll()
      return
    }
    const stop = subscribeJobEvents(taskId, {
      poll: async (signal) => {
        const task = await fetchToolTask(taskId, { signal })
        return toolTaskSnapshot(task)
      },
      pollIntervalMs: intervalMs,
      onUpdate: (snapshot) => { applySnapshot(taskId, snapshot, false) },
      onTerminal: (snapshot) => { applySnapshot(taskId, snapshot, true) },
      onFallback: () => { fallbackToPoll() },
      onError: (error) => { handlers.onError?.(error) },
      signal: control.signal,
    })
    // 同步降级（无 EventSource 或构造抛错）已切到列表轮询，这条订阅要立刻收掉。
    if (isStopped() || hasListPoll()) {
      stop()
      return
    }
    subscriptions.set(taskId, stop)
  }

  /** 服务端列表是权威：消失的任务连同订阅一起丢弃，新出现的进行中任务开始订阅。 */
  const syncFromList = (list: readonly ToolTask[]): void => {
    if (stopped) return
    const nextOrder = list.map(task => task.id)
    for (const taskId of [...rows.keys()]) {
      if (nextOrder.includes(taskId)) continue
      rows.delete(taskId)
      settled.delete(taskId)
      unsubscribe(taskId)
    }
    order.length = 0
    order.push(...nextOrder)
    for (const task of list) {
      rows.set(task.id, task)
      if (isTerminalToolTask(task)) {
        settled.add(task.id)
        unsubscribe(task.id)
      } else {
        settled.delete(task.id)
        ensureSubscription(task.id)
      }
    }
    emit()
  }

  /** 读一次完整列表；读不到时退回列表轮询，保持工具页原有的重试行为。 */
  const readList = async (): Promise<void> => {
    if (stopped) return
    try {
      syncFromList(await fetchToolTasks(projectId, { signal: control.signal }))
    } catch (error) {
      if (isStopped() || control.signal.aborted) return
      handlers.onError?.(error)
      fallbackToPoll()
    }
  }

  const stop = (): void => {
    if (stopped) return
    stopped = true
    handlers.signal?.removeEventListener('abort', stop)
    stopAllSubscriptions()
    const poll = listPoll
    listPoll = null
    poll?.()
    if (!control.signal.aborted) control.abort()
  }

  handlers.signal?.addEventListener('abort', stop, { once: true })
  if (handlers.signal?.aborted === true) {
    stop()
    return { refresh: () => undefined, stop }
  }
  // 没有 EventSource 就直接走列表轮询：它的首拍就是首次读取，不重复读一次。
  if (typeof (globalThis as typeof globalThis & { EventSource?: unknown }).EventSource !== 'function') {
    fallbackToPoll()
  } else {
    void readList()
  }
  return { refresh: () => { void readList() }, stop }
}

/**
 * 上传一个原始二进制文件（图片、视频、音频）到项目工作区。
 * @param projectId - 目标项目。
 * @param body - 文件内容。
 * @param name - 展示文件名，扩展名用于类型判断。
 * @throws ApiError 上传失败时。
 */
export async function uploadToolFile(projectId: string, body: Blob, name: string): Promise<UploadedFile> {
  try {
    return await postBinary<UploadedFile>(API_PATHS.tools.upload(projectId), body, {
      'content-type': 'application/octet-stream',
      'x-file-name': encodeURIComponent(name),
    })
  } catch (error) {
    throw toApiError(error)
  }
}
