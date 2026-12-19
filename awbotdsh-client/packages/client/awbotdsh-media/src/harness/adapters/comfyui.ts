/**
 * ComfyUI 适配器：一个本地 ComfyUI 服务的 HTTP 客户端，以及给 agent 用的工具定义。
 *
 * ComfyUI（默认 http://127.0.0.1:8188）是一个节点式图像/视频生成服务：
 * 提交 API 格式的工作流图，轮询队列与历史，最后按输出文件取回产物。
 * 端口沿用 CLI-Anything（Apache-2.0，HKUDS）comfyui harness 的能力划分，重写为 TS：
 * - 传输可注入（测试用假的 `transport`，产品用全局 fetch），本模块不 import 任何网络库；
 * - 每个请求都带超时，调用方的 `signal` 与之合并，取消能穿透到 fetch；
 * - 非 2xx 保留服务端自己的话（有界截断），连接被拒映射为 `app-not-running`；
 * - 工具输出一律有界：节点信息只回摘要，不回整份 `object_info`。
 *
 * @module harness/adapters/comfyui
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { HarnessError, boundedText } from '../output.js'
import { jsonObject, nonEmptyString } from '../validate.js'

/** 一个输出文件（图片/视频/音频）在 ComfyUI 上的位置。 */
export interface ComfyOutputFile {
  /** 产出它的节点 id。 */
  readonly node: string
  readonly filename: string
  readonly subfolder: string
  /** `output`（已保存产物）或 `temp`（预览）。 */
  readonly type: string
}

/** 一次请求的可选控制：调用方的取消信号与单请求超时。 */
export interface ComfyRequestOptions {
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

/** 传输层：与 fetch 同形，测试注入假实现。 */
export type ComfyTransport = (url: string, init: RequestInit) => Promise<Response>

/** 客户端选项。 */
export interface ComfyUiClientOptions {
  /** 服务地址，例如 `http://127.0.0.1:8188`（末尾斜杠会被去掉）。 */
  readonly origin?: string
  /** 可注入的传输；缺省用全局 fetch。 */
  readonly transport?: ComfyTransport
  /** 单请求默认超时（毫秒），默认 20 秒。 */
  readonly timeoutMs?: number
  /** 客户端 id，提交任务时用于追踪；缺省随机生成一次并复用。 */
  readonly clientId?: string
}

/** 有界摘要里的一个节点输入。 */
export interface ComfyNodeInputSummary {
  readonly name: string
  /** `required` / `optional` / `hidden`。 */
  readonly section: string
  /** 输入类型（字符串，或类型列表的首项）。 */
  readonly type: string
  /** 枚举型输入的可选值（有界）。 */
  readonly options?: readonly string[]
  readonly default?: unknown
}

/** 一个有界节点摘要。 */
export interface ComfyNodeSummary {
  readonly class: string
  readonly category?: string
  readonly displayName?: string
  readonly inputs: readonly ComfyNodeInputSummary[]
  /** 还有多少个输入因上限被省略。 */
  readonly omittedInputs: number
}

/** 队列状态摘要。 */
export interface ComfyQueueState {
  readonly running: number
  readonly pending: number
  /** 正在运行与排队中的 prompt id（有界）。 */
  readonly runningIds: readonly string[]
  readonly pendingIds: readonly string[]
}

/** 系统状态摘要。 */
export interface ComfySystemStats {
  readonly comfyuiVersion?: string
  readonly devices: readonly {
    readonly name: string
    readonly type?: string
    readonly vramTotalMiB?: number
    readonly vramFreeMiB?: number
  }[]
  readonly pythonVersion?: string
}

/** 一个节点搜索命中。 */
export interface ComfyNodeMatch {
  readonly class: string
  readonly displayName?: string
  readonly category?: string
  readonly inputCount: number
}

/** 执行结果（历史里的一次完成记录）。 */
export interface ComfyPromptResult {
  readonly promptId: string
  readonly status: string
  readonly completed: boolean
  readonly outputs: readonly ComfyOutputFile[]
  /** 执行失败时的错误摘要（ComfyUI 的 execution_error）。 */
  readonly error?: string
}

const DEFAULT_ORIGIN = 'http://127.0.0.1:8188'
const DEFAULT_TIMEOUT_MS = 20_000
const SERVER_TEXT_LIMIT = 1_500
const MAX_NODE_INPUTS = 40
const MAX_ENUM_OPTIONS = 24
const MAX_SEARCH_MATCHES = 20
const MAX_QUEUE_IDS = 10

/** 服务端返回的 JSON 可能是任意值；收窄成记录。 */
function asRecord (value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** 读取一个可能缺失的字符串字段。 */
function textField (record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** 截断一段服务端文本（保留开头，标注总长）。 */
function serverText (text: string): string {
  const trimmed = text.trim()
  return trimmed.length > SERVER_TEXT_LIMIT ? `${trimmed.slice(0, SERVER_TEXT_LIMIT)}…（共 ${String(trimmed.length)} 字符 / truncated）` : trimmed
}

/** 判断一次 fetch 失败是否是「连不上服务」。 */
function isConnectionRefused (error: unknown): boolean {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current !== null && typeof current === 'object' && !seen.has(current)) {
    seen.add(current)
    const record = current as { code?: unknown; message?: unknown; cause?: unknown }
    if (record.code === 'ECONNREFUSED' || record.code === 'ECONNRESET' || record.code === 'ENOTFOUND' || record.code === 'EHOSTUNREACH') return true
    if (typeof record.message === 'string' && /ECONNREFUSED|fetch failed|Failed to fetch|NetworkError|connection refused/i.test(record.message)) return true
    current = record.cause
  }
  return false
}

/** 把 ComfyUI 的 node_errors 渲染成一句可读的错误，指名节点与字段。 */
export function renderNodeErrors (nodeErrors: unknown): string | undefined {
  const nodes = asRecord(nodeErrors)
  const lines: string[] = []
  for (const [nodeId, value] of Object.entries(nodes)) {
    const entry = asRecord(value)
    const classType = textField(entry, 'class_type')
    const errors = Array.isArray(entry.errors) ? entry.errors : []
    for (const raw of errors) {
      const error = asRecord(raw)
      const message = textField(error, 'message') ?? textField(error, 'type') ?? '未知错误'
      const details = textField(error, 'details')
      const fieldName = textField(asRecord(error.extra_info), 'input_name') ?? textField(error, 'input_name')
      const where = [
        `节点 ${nodeId}`,
        classType === undefined ? '' : `（${classType}）`,
        fieldName === undefined ? '' : `字段 ${fieldName}`,
      ].filter(part => part !== '').join('')
      lines.push(`${where}：${message}${details === undefined ? '' : `（${details}）`}`)
    }
    if (errors.length === 0) lines.push(`节点 ${nodeId}${classType === undefined ? '' : `（${classType}）`}：工作流被拒绝`)
  }
  return lines.length === 0 ? undefined : lines.join('；')
}

/** 把节点的 `input` 规格压成有界摘要。 */
function summarizeInputs (input: Record<string, unknown>): { inputs: ComfyNodeInputSummary[]; omitted: number } {
  const inputs: ComfyNodeInputSummary[] = []
  let total = 0
  for (const section of ['required', 'optional', 'hidden'] as const) {
    const fields = asRecord(input[section])
    for (const [name, raw] of Object.entries(fields)) {
      total += 1
      if (inputs.length >= MAX_NODE_INPUTS) continue
      // 规格是 [type, options?] 数组，或 hidden 的字符串类型。
      const spec = Array.isArray(raw) ? raw : [raw]
      const typeValue = spec[0]
      // 数组型规格是「可选值列表」（下拉框），统一记为 enum，选项单独列出。
      const type = Array.isArray(typeValue) ? 'enum' : typeof typeValue === 'string' ? typeValue : 'unknown'
      const options = asRecord(spec[1])
      const choices = Array.isArray(typeValue)
        ? typeValue.filter((item): item is string => typeof item === 'string')
        : Array.isArray(options.options) ? options.options.filter((item): item is string => typeof item === 'string') : []
      inputs.push({
        name,
        section,
        type,
        ...choices.length === 0 ? {} : { options: choices.slice(0, MAX_ENUM_OPTIONS) },
        ...options.default === undefined ? {} : { default: options.default },
      })
    }
  }
  return { inputs, omitted: Math.max(0, total - inputs.length) }
}

/**
 * ComfyUI HTTP 客户端：所有请求都经 `transport`（可注入），错误统一为 {@link HarnessError}。
 */
export class ComfyUiClient {
  /** 归一化后的服务地址（无末尾斜杠）。 */
  readonly origin: string
  readonly clientId: string
  private readonly transport: ComfyTransport
  private readonly timeoutMs: number

  constructor (options: ComfyUiClientOptions = {}) {
    this.origin = (options.origin ?? DEFAULT_ORIGIN).replace(/\/+$/u, '')
    this.transport = options.transport ?? ((url, init) => fetch(url, init))
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.clientId = options.clientId ?? `dsh-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
  }

  /**
   * 一次请求的原始结果：解析 JSON，但不在非 2xx 时抛出（需要保留错误体的调用方自己判断）。
   */
  private async send (path: string, init: RequestInit = {}, options: ComfyRequestOptions = {}): Promise<{ status: number; ok: boolean; statusText: string; body: unknown; raw: string }> {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs)
    const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
    const url = `${this.origin}${path}`
    let response: Response
    try {
      response = await this.transport(url, { ...init, signal })
    } catch (error) {
      if (options.signal?.aborted === true) {
        throw new HarnessError('cancelled', '请求已取消 / request cancelled', { cause: error, retryable: false })
      }
      if (isConnectionRefused(error)) {
        throw new HarnessError('app-not-running', `连不上 ${this.origin} 的 ComfyUI 服务 / cannot connect to ComfyUI at ${this.origin}`, {
          hint: '先启动本机 ComfyUI（默认 http://127.0.0.1:8188），再重试 / start ComfyUI first',
          cause: error,
        })
      }
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new HarnessError('timeout', `请求 ${path} 超时 / request timed out`, { cause: error })
      }
      throw new HarnessError('backend-failed', `请求 ${path} 失败：${error instanceof Error ? error.message : String(error)} / request failed`, { cause: error })
    }
    const raw = await response.text()
    let body: unknown = undefined
    if (raw.trim() !== '') {
      try {
        body = JSON.parse(raw)
      } catch {
        body = raw
      }
    }
    return { status: response.status, ok: response.ok, statusText: response.statusText, body, raw }
  }

  /** 一次请求：非 2xx 保留服务端自己的话（有界），5xx 可重试。 */
  private async request (path: string, init: RequestInit = {}, options: ComfyRequestOptions = {}): Promise<unknown> {
    const { status, ok, statusText, body, raw } = await this.send(path, init, options)
    if (!ok) {
      const detail = typeof body === 'string' ? body : raw
      throw new HarnessError(
        status >= 500 ? 'backend-failed' : 'invalid-input',
        `ComfyUI ${String(status)} ${init.method ?? 'GET'} ${path}：${serverText(detail) || statusText}`,
        { retryable: status >= 500 },
      )
    }
    return body
  }

  /** 系统状态：显卡、显存与版本（有界摘要）。 */
  async stats (options: ComfyRequestOptions = {}): Promise<ComfySystemStats> {
    const body = asRecord(await this.request('/system_stats', {}, options))
    const system = asRecord(body.system)
    const devices = (Array.isArray(body.devices) ? body.devices : []).map((raw) => {
      const device = asRecord(raw)
      const vramTotal = typeof device.vram_total === 'number' ? device.vram_total : undefined
      const vramFree = typeof device.vram_free === 'number' ? device.vram_free : undefined
      return {
        name: textField(device, 'name') ?? 'unknown',
        ...textField(device, 'type') === undefined ? {} : { type: textField(device, 'type') as string },
        ...vramTotal === undefined ? {} : { vramTotalMiB: Math.round(vramTotal / 1024 / 1024) },
        ...vramFree === undefined ? {} : { vramFreeMiB: Math.round(vramFree / 1024 / 1024) },
      }
    })
    return {
      ...textField(system, 'comfyui_version') === undefined ? {} : { comfyuiVersion: textField(system, 'comfyui_version') as string },
      devices,
      ...textField(system, 'python_version') === undefined ? {} : { pythonVersion: textField(system, 'python_version') as string },
    }
  }

  /**
   * 节点清单摘要：按关键字过滤节点类，返回命中与匹配数。
   * 不返回整份 `object_info`（可能几 MB）；要看单个节点的输入用 {@link nodeInputs}。
   */
  async objectInfo (keyword?: string, options: ComfyRequestOptions = {}): Promise<{ matches: ComfyNodeMatch[]; total: number }> {
    const body = asRecord(await this.request('/object_info', {}, options))
    const needle = keyword?.trim().toLowerCase() ?? ''
    const matches: ComfyNodeMatch[] = []
    let total = 0
    for (const [className, raw] of Object.entries(body)) {
      const node = asRecord(raw)
      const displayName = textField(node, 'display_name')
      const category = textField(node, 'category')
      const haystack = `${className} ${displayName ?? ''} ${category ?? ''}`.toLowerCase()
      if (needle !== '' && !haystack.includes(needle)) continue
      total += 1
      if (matches.length >= MAX_SEARCH_MATCHES) continue
      matches.push({
        class: className,
        ...displayName === undefined ? {} : { displayName },
        ...category === undefined ? {} : { category },
        inputCount: Object.keys(asRecord(node.input)).length,
      })
    }
    return { matches, total }
  }

  /** 单个节点类的输入规格（有界：最多 40 个输入、每个枚举 24 个选项）。 */
  async nodeInputs (className: string, options: ComfyRequestOptions = {}): Promise<ComfyNodeSummary> {
    const name = nonEmptyString(className, 'class', { maxLength: 200 })
    const body = asRecord(await this.request(`/object_info/${encodeURIComponent(name)}`, {}, options))
    const node = asRecord(body[name])
    if (Object.keys(node).length === 0) {
      throw new HarnessError('not-found', `没有节点类 ${name} / unknown node class`, {
        hint: '先用 comfyui_nodes 搜索可用的节点类 / search available node classes first',
      })
    }
    const { inputs, omitted } = summarizeInputs(asRecord(node.input))
    return {
      class: name,
      ...textField(node, 'category') === undefined ? {} : { category: textField(node, 'category') as string },
      ...textField(node, 'display_name') === undefined ? {} : { displayName: textField(node, 'display_name') as string },
      inputs,
      omittedInputs: omitted,
    }
  }

  /**
   * 提交一个 API 格式的工作流图。
   * @param graph - 节点图（`{ [nodeId]: { class_type, inputs } }`）。
   * @param clientId - 可选客户端 id，缺省用实例的。
   * @returns prompt id 与队列序号。
   */
  async queuePrompt (graph: Record<string, unknown>, clientId?: string, options: ComfyRequestOptions = {}): Promise<{ promptId: string; number: number; clientId: string }> {
    if (Object.keys(graph).length === 0) {
      throw new HarnessError('invalid-input', '工作流为空 / cannot queue an empty workflow', {
        hint: 'workflow 必须是 API 格式的节点图对象 / workflow must be an API-format graph object',
      })
    }
    const id = clientId ?? this.clientId
    const { ok, status, statusText, body, raw } = await this.send('/prompt', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: graph, client_id: id }),
    }, options)
    const reply = asRecord(body)
    const nodeErrors = renderNodeErrors(reply.node_errors)
    if (!ok || reply.error !== undefined || nodeErrors !== undefined) {
      const errorValue = asRecord(reply.error)
      const message = textField(errorValue, 'message') ?? textField(errorValue, 'type')
      const details = textField(errorValue, 'details')
      throw new HarnessError(
        'invalid-input',
        boundedText([
          `ComfyUI 拒绝了工作流 / workflow rejected${ok ? '' : `（HTTP ${String(status)} ${statusText}）`}${message === undefined ? '' : `：${message}${details === undefined ? '' : `（${details}）`}`}`,
          ...nodeErrors === undefined ? [] : [nodeErrors],
          ...ok || nodeErrors !== undefined || message !== undefined ? [] : [serverText(raw)],
        ].join('\n'), 2_000),
        { hint: '按提示修改对应节点的字段后重试 / fix the named node fields and retry' },
      )
    }
    const promptId = textField(reply, 'prompt_id')
    if (promptId === undefined) {
      throw new HarnessError('backend-failed', 'ComfyUI 没有返回 prompt_id / no prompt_id in response')
    }
    return { promptId, number: typeof reply.number === 'number' ? reply.number : 0, clientId: id }
  }

  /** 队列状态：运行中与等待中的数量与 id（有界）。 */
  async queueState (options: ComfyRequestOptions = {}): Promise<ComfyQueueState> {
    const body = asRecord(await this.request('/queue', {}, options))
    const ids = (list: unknown): string[] => (Array.isArray(list) ? list : [])
      .map(item => Array.isArray(item) && typeof item[1] === 'string' ? item[1] : undefined)
      .filter((id): id is string => id !== undefined)
    const runningIds = ids(body.queue_running)
    const pendingIds = ids(body.queue_pending)
    return {
      running: runningIds.length,
      pending: pendingIds.length,
      runningIds: runningIds.slice(0, MAX_QUEUE_IDS),
      pendingIds: pendingIds.slice(0, MAX_QUEUE_IDS),
    }
  }

  /** 打断当前正在执行的任务。 */
  async interrupt (options: ComfyRequestOptions = {}): Promise<void> {
    await this.request('/interrupt', { method: 'POST' }, options)
  }

  /** 删除排队中的任务（按 prompt id），或清空整个待执行队列。 */
  async cancel (promptIds: readonly string[] | 'all', options: ComfyRequestOptions = {}): Promise<void> {
    const body = promptIds === 'all' ? { clear: true } : { delete: [...promptIds] }
    await this.request('/queue', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, options)
  }

  /** 一个 prompt 的历史记录（未出现在历史里时为 undefined）。 */
  async history (promptId: string, options: ComfyRequestOptions = {}): Promise<ComfyPromptResult | undefined> {
    const id = nonEmptyString(promptId, 'promptId', { maxLength: 200 })
    const body = asRecord(await this.request(`/history/${encodeURIComponent(id)}`, {}, options))
    const entry = asRecord(body[id])
    if (Object.keys(entry).length === 0) return undefined
    const status = asRecord(entry.status)
    const messages = Array.isArray(status.messages) ? status.messages : []
    const executionError = messages
      .map(message => Array.isArray(message) ? message : [])
      .find(message => message[0] === 'execution_error')
    const errorInfo = asRecord(executionError?.[1])
    const outputs = this.formatOutputs(entry.outputs)
    return {
      promptId: id,
      status: textField(status, 'status_str') ?? 'unknown',
      completed: status.completed === true,
      outputs,
      ...errorInfo === undefined ? {} : {
        error: [
          textField(errorInfo, 'exception_message') ?? textField(errorInfo, 'node_type') ?? 'execution error',
          textField(errorInfo, 'node_id') === undefined ? '' : `（节点 ${textField(errorInfo, 'node_id') as string}）`,
        ].join(''),
      },
    }
  }

  /**
   * 轮询历史直到 prompt 出现。
   * @param promptId - 要等待的 prompt id。
   * @param options - 超时、间隔与取消信号。
   * @returns 完成记录（可能带执行错误）。
   */
  async pollHistory (promptId: string, options: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {}): Promise<ComfyPromptResult> {
    const timeoutMs = options.timeoutMs ?? 120_000
    const intervalMs = options.intervalMs ?? 1_000
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const result = await this.history(promptId, options.signal === undefined ? {} : { signal: options.signal })
      // ComfyUI 在完成前也会写入 history 条目（status_str 非 success 且未完成）；错误条目仍然返回给调用方判断。
      if (result !== undefined && (result.completed || result.status === 'error' || result.error !== undefined)) return result
      if (Date.now() >= deadline) {
        throw new HarnessError('timeout', `等待 ${promptId} 超过 ${String(timeoutMs)} 毫秒仍未完成 / prompt did not finish in time`, {
          hint: '用 comfyui_queue 查看队列，或 comfyui_outputs 稍后重试 / check the queue and retry later',
        })
      }
      await sleep(intervalMs, options.signal)
    }
  }

  /** 一个 prompt 的输出文件列表。 */
  async outputs (promptId: string, options: ComfyRequestOptions = {}): Promise<ComfyOutputFile[]> {
    const history = await this.history(promptId, options)
    if (history === undefined) {
      throw new HarnessError('not-found', `历史里没有 ${promptId} / prompt not in history`, {
        hint: 'prompt_id 来自 comfyui_run 的返回；任务可能仍在队列中 / the prompt may still be queued',
      })
    }
    return [...history.outputs]
  }

  /** 取回一个输出文件的 URL（`/view?filename=…&subfolder=…&type=…`）。 */
  viewUrl (file: ComfyOutputFile): string {
    const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder, type: file.type })
    return `${this.origin}/view?${query.toString()}`
  }

  /** 上传一张输入图片（multipart，用 FormData 拼装，无额外依赖）。 */
  async uploadImage (name: string, bytes: Uint8Array | Blob, options: { subfolder?: string; overwrite?: boolean } & ComfyRequestOptions = {}): Promise<unknown> {
    const filename = nonEmptyString(name, 'name', { maxLength: 240 })
    const form = new FormData()
    const blob = bytes instanceof Blob ? bytes : new Blob([bytes as BlobPart], { type: guessMimeType(filename) })
    form.append('image', blob, filename)
    if (options.subfolder !== undefined) form.append('subfolder', options.subfolder)
    form.append('overwrite', options.overwrite === true ? 'true' : 'false')
    return await this.request('/upload/image', { method: 'POST', body: form }, options)
  }

  /** 把 history 的 outputs 摊平成文件列表。 */
  private formatOutputs (raw: unknown): ComfyOutputFile[] {
    const files: ComfyOutputFile[] = []
    for (const [node, value] of Object.entries(asRecord(raw))) {
      const entry = asRecord(value)
      for (const list of Object.values(entry)) {
        if (!Array.isArray(list)) continue
        for (const item of list) {
          const file = asRecord(item)
          const filename = textField(file, 'filename')
          if (filename === undefined) continue
          files.push({
            node,
            filename,
            subfolder: textField(file, 'subfolder') ?? '',
            type: textField(file, 'type') ?? 'output',
          })
        }
      }
    }
    return files
  }
}

/** 按扩展名猜 MIME（上传图片用）。 */
function guessMimeType (name: string): string {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm', wav: 'audio/wav', mp3: 'audio/mpeg' } as Record<string, string>)[extension] ?? 'application/octet-stream'
}

/** 可取消的等待。 */
async function sleep (ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) throw new HarnessError('cancelled', '等待已取消 / wait cancelled', { retryable: false })
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); resolve() }, ms)
    const onAbort = (): void => { cleanup(); reject(new HarnessError('cancelled', '等待已取消 / wait cancelled', { retryable: false })) }
    const cleanup = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** 应用覆盖值：`overrides[nodeId][input] = value`。 */
export function applyOverrides (graph: Record<string, unknown>, overrides: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = structuredClone(graph)
  for (const [nodeId, raw] of Object.entries(overrides)) {
    const node = asRecord(next[nodeId])
    if (Object.keys(node).length === 0 || typeof next[nodeId] !== 'object' || next[nodeId] === null) {
      throw new HarnessError('invalid-input', `工作流里没有节点 ${nodeId} / node not found in workflow`, {
        hint: '节点 id 取自工作流 JSON 的键 / node ids are the keys of the workflow JSON',
      })
    }
    const inputs = { ...asRecord(node.inputs), ...asRecord(raw) }
    next[nodeId] = { ...node, inputs }
  }
  return next
}

const stringOutput = {
  schema: { type: 'string' },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
} as const

/** 把结果渲染成有界的 JSON 文本。 */
function renderJson (value: unknown): string {
  return boundedText(JSON.stringify(value, null, 2) ?? String(value))
}

interface ComfyToolOptions {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (args: Record<string, unknown>, exec: { signal: AbortSignal }) => Promise<string> | string
}

// defineTool 在运行时校验 schema；这个薄封装让每个调用点不必重复写泛型参数。
const tool = defineTool as unknown as (options: ComfyToolOptions & { output: typeof stringOutput }) => ToolDefinition

/**
 * 构造 ComfyUI 工具：状态/节点查询、提交任务、队列控制与产物读取。
 * @param client - 已配置的服务客户端（地址与传输可注入）。
 */
export function comfyuiTools (client: ComfyUiClient): ToolDefinition[] {
  return [
    tool({
      name: 'comfyui_status',
      description: '查询本机 ComfyUI 服务的状态：显卡与显存、版本，以及队列中正在运行和等待的任务数。'
        + ' Check the local ComfyUI server: GPU/VRAM, version, and how many prompts are running or pending.',
      parameters: {},
      output: stringOutput,
      async execute (_args, exec) {
        const [stats, queue] = await Promise.all([client.stats({ signal: exec.signal }), client.queueState({ signal: exec.signal })])
        return renderJson({ origin: client.origin, stats, queue })
      },
    }),
    tool({
      name: 'comfyui_nodes',
      description: '在本机 ComfyUI 里搜索节点类（按关键字，忽略大小写），或查看某个节点类有哪些输入（有界摘要）。'
        + ' Search ComfyUI node classes by keyword, or list the inputs of one node class (bounded summary).',
      parameters: {
        keyword: { type: 'string', description: '搜索关键字：节点类名、显示名或分类（可选）/ keyword matched against class, display name and category' },
        class: { type: 'string', description: '要查看输入规格的节点类名（可选）/ node class whose inputs to list' },
      },
      output: stringOutput,
      async execute (args, exec) {
        const className = typeof args.class === 'string' && args.class.trim() !== '' ? args.class : undefined
        if (className !== undefined) return renderJson(await client.nodeInputs(className, { signal: exec.signal }))
        const keyword = typeof args.keyword === 'string' ? args.keyword : undefined
        return renderJson(await client.objectInfo(keyword, { signal: exec.signal }))
      },
    }),
    tool({
      name: 'comfyui_run',
      description: '提交一个 API 格式的 ComfyUI 工作流：workflow 是完整节点图对象，或用 overrides 按节点 id 覆盖输入值。'
        + ' wait=true 时轮询到完成并返回输出文件（可能较久），否则立即返回 prompt_id，之后用 comfyui_outputs 取结果。'
        + ' Queue an API-format ComfyUI workflow; `overrides` patches inputs per node id. With wait=true it polls until done and returns output files, otherwise it returns a prompt_id for comfyui_outputs.',
      parameters: {
        workflow: { type: 'json', required: true, description: 'API 格式节点图：{ "节点id": { "class_type": "...", "inputs": {...} } } / API-format graph object' },
        overrides: { type: 'json', description: '按节点覆盖输入：{ "节点id": { "输入名": 值 } } / per-node input overrides' },
        wait: { type: 'boolean', description: '是否等待完成，默认 false / poll until completion (default false)' },
        timeoutMs: { type: 'number', description: 'wait 的等待上限毫秒，默认 120000 / wait budget in ms' },
      },
      output: stringOutput,
      async execute (args, exec) {
        const graph = jsonObject(args.workflow, 'workflow')
        const overrides = jsonObject(args.overrides, 'overrides')
        const finalGraph = Object.keys(overrides).length === 0 ? graph : applyOverrides(graph, overrides)
        const queued = await client.queuePrompt(finalGraph, undefined, { signal: exec.signal })
        if (args.wait !== true) return renderJson(queued)
        const timeoutMs = typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs) ? Math.max(1_000, args.timeoutMs) : 120_000
        const result = await client.pollHistory(queued.promptId, { timeoutMs, signal: exec.signal })
        return renderJson({
          ...queued,
          status: result.status,
          completed: result.completed,
          ...result.error === undefined ? {} : { error: result.error },
          outputs: result.outputs.map(file => ({ ...file, url: client.viewUrl(file) })),
        })
      },
    }),
    tool({
      name: 'comfyui_queue',
      description: '队列控制：查看运行/等待中的任务，打断当前任务，按 prompt id 取消排队任务，或清空等待队列。'
        + ' Queue control: inspect running/pending prompts, interrupt the current run, cancel prompts by id, or clear pending ones.',
      parameters: {
        action: { type: 'string', enum: ['state', 'interrupt', 'cancel', 'clear'], description: '默认 state / default state' },
        promptId: { type: 'string', description: 'cancel 时的 prompt id（可逗号分隔多个）/ prompt id(s), comma separated, for cancel' },
      },
      output: stringOutput,
      async execute (args, exec) {
        const action = typeof args.action === 'string' ? args.action : 'state'
        if (action === 'interrupt') {
          await client.interrupt({ signal: exec.signal })
          return '已打断当前任务 / interrupted'
        }
        if (action === 'clear') {
          await client.cancel('all', { signal: exec.signal })
          return '已清空等待队列 / pending queue cleared'
        }
        if (action === 'cancel') {
          const ids = (typeof args.promptId === 'string' ? args.promptId : '').split(',').map(id => id.trim()).filter(id => id !== '')
          if (ids.length === 0) throw new HarnessError('invalid-input', 'promptId 必填 / promptId is required for cancel')
          await client.cancel(ids, { signal: exec.signal })
          return renderJson({ cancelled: ids })
        }
        return renderJson(await client.queueState({ signal: exec.signal }))
      },
    }),
    tool({
      name: 'comfyui_outputs',
      description: '读取一个 prompt 的产物：输出文件（节点、文件名、子目录、类型）及可直接取回的 /view 地址。'
        + ' Read one prompt\'s outputs: generated files (node, filename, subfolder, type) plus fetchable /view URLs.',
      parameters: {
        promptId: { type: 'string', required: true, description: 'comfyui_run 返回的 prompt_id / prompt id returned by comfyui_run' },
      },
      output: stringOutput,
      async execute (args, exec) {
        const promptId = nonEmptyString(args.promptId, 'promptId', { maxLength: 200 })
        const result = await client.history(promptId, { signal: exec.signal })
        if (result === undefined) {
          throw new HarnessError('not-found', `历史里没有 ${promptId} / prompt not in history`, {
            hint: '任务可能仍在队列中，先用 comfyui_queue 查看 / it may still be queued; check comfyui_queue',
          })
        }
        return renderJson({
          promptId,
          status: result.status,
          completed: result.completed,
          ...result.error === undefined ? {} : { error: result.error },
          outputs: result.outputs.map(file => ({ ...file, url: client.viewUrl(file) })),
        })
      },
    }),
  ]
}
