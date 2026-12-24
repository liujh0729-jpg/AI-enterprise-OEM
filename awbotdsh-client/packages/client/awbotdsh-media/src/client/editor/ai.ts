/**
 * 编辑器侧 AI 适配：模型的显式解析 + 任务提交/等待的薄封装。
 *
 * 网络全部走 `../api`（唯一 fetch 出口在 `http.ts`）；这里只保留编辑器语义：
 * 模型解析顺序、任务终态到可展示错误的映射、结果文件到编辑器图层的数据形状。
 * 任务等待优先 `subscribeJobEvents`（SSE），环境不支持或失败时自动降级到轮询。
 */
import { TOOLS_WORKSPACE_ID } from '../toolbox/workspace.js'
import { subscribeJobEvents, type JobEventSnapshot } from '../tasks.js'
import {
  cancelTool,
  fetchModelCatalog,
  fetchToolTask,
  NO_MODEL_DEFAULTS,
  mediaUrlOf as mediaUrlOfRow,
  submitTool,
  toolStatusOfJobStatus,
  toolTaskSnapshot,
  uploadToolFile,
  type HostModelCatalog,
  type ImageModelCatalog,
  type ImageModelDefaults,
  type ToolModelCatalog,
  type ToolTaskStatus,
  type UploadedFile,
} from '../api/index.js'

export { NO_MODEL_DEFAULTS, fetchHostModelCatalog, fetchImageModelDefaults } from '../api/index.js'
export type {
  HostModelCatalog,
  HostModelProvider,
  ImageModelCatalog,
  ImageModelDefaults,
  UploadedFile,
} from '../api/index.js'

export type AiTaskStatus = ToolTaskStatus

/**
 * Image tool kinds the editor's 「AI图像工具」 panel submits. They are the host
 * toolbox kinds behind the SDK's submit call; the panel's catalogue in
 * `ai-tools.ts` renames this union for its own use.
 */
export type AiImageToolKind =
  | 'image-generate'
  | 'image-edit'
  | 'image-watermark'
  | 'image-restore'
  | 'image-smart-erase'
  | 'image-layer-split'
  | 'image-cutout'
  | 'image-expand'
  | 'image-face-swap'
  | 'image-outfit'
  | 'image-inpaint'
  | 'image-style'
  | 'image-bg-replace'
  | 'image-colorize'
  | 'image-product-shot'
  | 'image-id-photo'
  | 'image-sketch-to-image'
  | 'image-expression'
  | 'image-text-translate'

/** 编辑器观察到的任务快照：只关心状态、进度、结果与错误。 */
export interface AiTask {
  id: string
  status: AiTaskStatus
  progress?: { done: number; total: number; label: string }
  result?: unknown
  error?: string
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 读取工具页与编辑器共用的图片模型目录。
 * @throws ApiError 目录接口不可用时。
 */
export async function fetchImageModels(): Promise<ToolModelCatalog> {
  return fetchModelCatalog()
}

/**
 * Image model an AI task should carry, in the toolbox's priority:
 * explicit pick → creation default → host default → catalog default.
 *
 * A default the catalog does not list is skipped, so a stale setting cannot pin
 * a model the provider no longer offers. An explicit pick survives a catalog
 * that failed to load, because the user just chose it.
 *
 * There is deliberately no "first catalog entry" fallback: an unresolved model
 * returns an empty string so the panel can point at 设置 → 模型 instead of
 * silently submitting a model the user never chose.
 * @param explicit - model id chosen in the editor picker; empty means "follow settings".
 * @param catalog - the image model catalog the picker shows, when loaded.
 * @param defaults - creation and host defaults; empty on their own.
 * @returns the model id to submit, or an empty string when nothing is resolved.
 */
export function resolveImageModel(
  explicit: string,
  catalog: ImageModelCatalog | null | undefined,
  defaults: ImageModelDefaults = NO_MODEL_DEFAULTS,
): string {
  const listed = (catalog?.image ?? []).map(option => option.id)
  const candidates = [
    text(explicit),
    text(defaults.creation),
    text(defaults.host),
    text(catalog?.defaults?.image),
  ]
  return candidates.find(
    candidate => candidate !== '' && (listed.length === 0 || listed.includes(candidate)),
  ) ?? ''
}

/** Why the panel is showing a given model. */
export type AiModelSource = 'picked' | 'creation' | 'host' | 'catalog' | 'auto'

/** What a model picker value looks like; the editor refuses secrets before submitting. */
export type AiModelValueProblem = 'looks-like-api-key' | 'not-in-catalog'

/**
 * Check a model value before it is sent to the gateway.
 *
 * A value that looks like an API key (`sk-…`, or any long token with no
 * provider/model separator) is never a valid model id: sending it produces a
 * gateway call that stalls until timeout, so the panel blocks it up front
 * instead. A value that is not in a loaded catalog is reported too, because
 * the picker only lists models the host actually configured.
 * @param value - model id, or empty to follow settings defaults.
 * @param catalog - image model ids loaded from the host, when available.
 * @returns the problem, or null when the value may be submitted.
 */
export function aiModelValueProblem(
  value: string,
  catalog?: readonly { readonly id: string }[] | null,
): AiModelValueProblem | null {
  const raw = value.trim()
  if (raw === '') return null
  // 形如 API Key（sk- 前缀，或 32 位以上的十六进制/字母数字串且不含分隔符）。
  if (/^sk-/i.test(raw) || (/^[A-Za-z0-9_-]{32,}$/.test(raw) && !/[|/:]/.test(raw))) return 'looks-like-api-key'
  if (catalog !== undefined && catalog !== null && catalog.length > 0
    && !catalog.some(option => option.id === raw)) return 'not-in-catalog'
  return null
}

/** Resolved model, its display name and the channel it routes through. */
export interface AiModelInfo {
  /** Model id submitted with the task; empty means the host decides. */
  readonly model: string
  /** Catalog display name, falling back to the id. */
  readonly modelName: string
  /** Provider/channel name, or the default selection's provider. */
  readonly provider: string
  readonly source: AiModelSource
}

/**
 * Resolve what the AI panel should report, in the same priority the task uses
 * (explicit pick → creation default → host default → catalog default).
 * A model the image catalog does not list is skipped, matching
 * {@link resolveImageModel}; the provider comes from the host model directory.
 * No catalog entry is ever picked for the user: an unresolved model reads as
 * empty with source `auto` and no channel, which the panel turns into a
 * 设置 → 模型 prompt.
 * @param input - picker value, image catalog, defaults and optional host catalog.
 */
export function describeAiModel(input: {
  explicit: string
  imageCatalog: ImageModelCatalog | null | undefined
  defaults: ImageModelDefaults
  hostCatalog?: HostModelCatalog | null
}): AiModelInfo {
  const listed = input.imageCatalog?.image ?? []
  const ids = listed.map(option => option.id)
  const candidates: Array<[AiModelSource, string]> = [
    ['picked', text(input.explicit)],
    ['creation', text(input.defaults.creation)],
    ['host', text(input.defaults.host)],
    ['catalog', text(input.imageCatalog?.defaults?.image)],
  ]
  const chosen = candidates.find(([, id]) => id !== '' && (ids.length === 0 || ids.includes(id)))
  const model = chosen ? chosen[1] : ''
  const source: AiModelSource = chosen ? chosen[0] : 'auto'
  const option = listed.find(item => item.id === model)
  const providerRow = input.hostCatalog?.providers.find(row => row.models.some(item => item.id === model))
  const provider = model
    ? providerRow?.name || providerRow?.id || input.hostCatalog?.defaultSelection?.provider || ''
    : ''
  return { model, modelName: option?.name || model, provider, source }
}

/**
 * Upload one editor canvas (or mask) into the hidden tools workspace.
 * @param blob - PNG/JPEG encoded canvas.
 * @param name - display file name with extension.
 */
export async function uploadCanvas(blob: Blob, name: string): Promise<UploadedFile> {
  return uploadToolFile(TOOLS_WORKSPACE_ID, blob, name)
}

/**
 * Submit one image tool task in the hidden tools workspace.
 * @param kind - toolbox kind the panel maps the capability to.
 * @param input - tool input built by `buildAiToolInput`.
 * @throws ApiError 提交失败时。
 */
export async function submitAiTask(
  kind: AiImageToolKind,
  input: Readonly<Record<string, unknown>>,
): Promise<AiTask> {
  return submitTool(TOOLS_WORKSPACE_ID, kind, input)
}

/** Total time one AI task may run before the editor gives up. */
const TASK_TIMEOUT_MS = 10 * 60 * 1000

/** Delay between two snapshots when the transport falls back to polling. */
const POLL_INTERVAL_MS = 1500

/** Pacing, cancellation and observation seams for {@link waitAiTask}. */
export interface WaitAiTaskOptions {
  /** Total wait before giving up; the running task is cancelled best-effort. */
  readonly timeoutMs?: number
  /** Fallback poll interval when SSE is unavailable. */
  readonly intervalMs?: number
  /** Stops the wait; the running task is cancelled best-effort. */
  readonly signal?: AbortSignal
  /** Called with every observed task, including the terminal one. */
  readonly onProgress?: (task: AiTask) => void
}

function abortReason(signal: AbortSignal | undefined): Error {
  return signal?.reason instanceof Error ? signal.reason : new Error('AI task cancelled')
}

/** 事件快照 → 编辑器观察到的任务；SSE 只带进度文本，不带结果行。 */
function aiTaskOfSnapshot(taskId: string, snapshot: JobEventSnapshot): AiTask {
  const label = snapshot.progress.trim()
  return {
    id: taskId,
    status: toolStatusOfJobStatus(snapshot.status),
    ...(label === '' ? {} : { progress: { done: 0, total: 0, label } }),
    ...(snapshot.error === undefined ? {} : { error: snapshot.error.message }),
  }
}

/**
 * Ask the host to cancel a tool task. Failures are ignored: the caller already
 * has its own timeout or cancellation result to report.
 * @param taskId - task id returned by {@link submitAiTask}.
 */
export async function cancelAiTask(taskId: string): Promise<void> {
  try {
    await cancelTool(taskId)
  } catch {
    // 取消失败不改变调用方已经得到的超时/取消结论。
  }
}

/**
 * Wait for one AI task to reach a terminal state.
 *
 * 传输只有 `tasks.ts` 一份：优先 `subscribeJobEvents`（SSE，`/jobs/{id}/events`），
 * 浏览器不支持、连接打不开或断开时它自己降级为轮询 `GET /tools/task`；本函数
 * 不再持有轮询循环，只保留一个等待截止时间。这里把“超时/取消/失败”翻译成编辑器
 * 要展示的结论，并保证超时或取消时请求宿主取消任务；终态只处理一次。
 * @param taskId - task id returned by {@link submitAiTask}.
 * @param options - pacing, cancellation and progress sink.
 * @returns the finished task.
 */
export async function waitAiTask(taskId: string, options: WaitAiTaskOptions = {}): Promise<AiTask> {
  const intervalMs = options.intervalMs ?? POLL_INTERVAL_MS
  // 已经取消的调用方不订阅任何通道，只把取消传给宿主。
  if (options.signal?.aborted === true) {
    await cancelAiTask(taskId)
    throw abortReason(options.signal)
  }
  return new Promise<AiTask>((resolve, reject) => {
    /** 已经交付过终态；后到的快照与重复终态一律丢弃。 */
    let settled = false
    /** `settled` 只在 `fail()` / `finish()` 里写入；闭包写入逃过静态分析，守卫经读函数。 */
    const isSettled = (): boolean => settled
    /** 最近一次完整任务行；SSE 不带结果，终态时用它或补读一次。 */
    let last: AiTask | null = null
    let deadline: ReturnType<typeof setTimeout> | null = null
    let stopStream: () => void = () => undefined

    const release = (): void => {
      if (deadline !== null) {
        clearTimeout(deadline)
        deadline = null
      }
      options.signal?.removeEventListener('abort', onAbort)
      stopStream()
    }
    /** 结束等待；`cancelHost` 只在超时与取消时请求宿主取消运行中的任务。 */
    const fail = (error: Error, cancelHost: boolean): void => {
      if (settled) return
      settled = true
      release()
      if (cancelHost) void cancelAiTask(taskId)
      reject(error)
    }
    const onAbort = (): void => { fail(abortReason(options.signal), true) }
    const finish = (task: AiTask): void => {
      if (settled) return
      if (task.status === 'done') {
        settled = true
        release()
        resolve(task)
        return
      }
      const reason = task.error || (task.status === 'failed' ? 'AI task failed' : 'AI task cancelled')
      fail(new Error(`任务 ${taskId}（${task.status === 'failed' ? '失败' : '已取消'}）：${reason}`), false)
    }
    /** 终态快照可能不带结果行：本地已有同状态的行就直接用，否则补读一次。 */
    const finishTerminal = async (snapshot: JobEventSnapshot): Promise<void> => {
      if (settled) return
      const status = toolStatusOfJobStatus(snapshot.status)
      if (last !== null && last.status === status) {
        finish(last)
        return
      }
      let task: AiTask
      try {
        task = await fetchToolTask(taskId)
      } catch {
        task = aiTaskOfSnapshot(taskId, snapshot)
      }
      if (isSettled()) return
      finish(task)
    }

    options.signal?.addEventListener('abort', onAbort, { once: true })
    // 唯一的定时器是等待截止时间；轮询节拍由 `tasks.ts` 的降级通道自己管理。
    const timeoutMs = options.timeoutMs ?? TASK_TIMEOUT_MS
    deadline = setTimeout(() => {
      deadline = null
      const minutes = Math.max(1, Math.round(timeoutMs / 60_000))
      const lastLabel = last?.progress?.label.trim() ?? ''
      const lastStatus = last?.status ?? 'unknown'
      // 说清四件事：哪个任务、等了多久、最后看到什么状态、下一步能做什么；保留英文 "timed out" 便于检索。
      fail(new Error(
        `AI task timed out：任务 ${taskId} 超过 ${minutes} 分钟仍未完成，已请求取消。`
        + `最后观察到：状态 ${lastStatus}${lastLabel ? `，进度「${lastLabel}」` : ''}。`
        + '可能是模型排队或上游响应慢：可重试一次，或在工具箱「任务」里查看任务日志；若持续超时请换一个响应更快的图像模型。',
      ), true)
    }, timeoutMs)
    stopStream = subscribeJobEvents(taskId, {
      poll: async (signal) => {
        const task = await fetchToolTask(taskId, { signal })
        last = task
        return toolTaskSnapshot(task)
      },
      pollIntervalMs: intervalMs,
      onUpdate: (snapshot) => {
        if (settled) return
        const status = toolStatusOfJobStatus(snapshot.status)
        options.onProgress?.(last !== null && last.status === status ? last : aiTaskOfSnapshot(taskId, snapshot))
      },
      onTerminal: (snapshot) => { void finishTerminal(snapshot) },
      // 单次读取失败不影响后续重试：降级通道会继续，直到终态、超时或取消。
      onError: () => undefined,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  })
}

/** Read the image files a tool task produced. */
export function resultImages(task: AiTask): UploadedFile[] {
  if (typeof task.result !== 'object' || task.result === null || Array.isArray(task.result)) return []
  const raw = (task.result as Record<string, unknown>).images
  const rows = Array.isArray(raw) ? raw : []
  const files: UploadedFile[] = []
  for (const row of rows) {
    if (typeof row === 'string' && row) {
      files.push({ relative: row, url: '', name: basename(row), bytes: 0 })
      continue
    }
    if (typeof row !== 'object' || row === null || Array.isArray(row)) continue
    const entry = row as Record<string, unknown>
    const relative = typeof entry.relative === 'string' ? entry.relative : ''
    const url = typeof entry.url === 'string' ? entry.url : ''
    if (!relative && !url) continue
    files.push({
      relative,
      url,
      name: typeof entry.name === 'string' && entry.name ? entry.name : basename(relative || url),
      bytes: typeof entry.bytes === 'number' ? entry.bytes : 0,
    })
  }
  return files
}

/** Resolve one result file to a same-origin media URL the browser can load. */
export function mediaUrlOf(file: UploadedFile): string {
  return mediaUrlOfRow(TOOLS_WORKSPACE_ID, file)
}

function basename(value: string): string {
  const withoutQuery = value.split('?')[0] ?? ''
  const clean = withoutQuery.split('#')[0] ?? ''
  return clean.split(/[\\/]/).pop() || 'result.png'
}
