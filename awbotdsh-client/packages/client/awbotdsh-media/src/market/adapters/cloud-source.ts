/**
 * Comfy Cloud 工作流来源：用用户自己的 API Key 读云端已保存工作流。
 *
 * 端点（与 OEM 后端一致，v1 鉴权头 `X-API-Key`）：
 *   - `GET /api/userdata?dir=workflows&recurse=true&split=false&full_info=true` 列出云端工作流；
 *     目录不存在时 Cloud 返回 404，等价于「还没有云端工作流」，按空列表处理（与 ComfyUI 官方前端
 *     `listUserDataFullInfo` 一致）；
 *   - `GET /api/userdata/{path}` 读取正文。
 * Key 只在这条请求里出现，不写日志、不回显。
 */
import { MAX_WORKFLOW_BYTES, WORKFLOWS_DIR, parseFileList, titleOfPath, type MarketSourcePort, type WorkflowDocument, type WorkflowFile } from './workflow-files.js'
import { encodeUserDataPath } from './local-source.js'

/** 官方 Comfy Cloud 地址；可被配置覆盖（例如自建代理）。 */
export const DEFAULT_COMFY_CLOUD_ORIGIN = 'https://cloud.comfy.org'

export interface CloudSourceOptions {
  /** 用户保存的 Comfy Cloud API Key（调用方从凭据服务取出）。 */
  readonly apiKey: string
  readonly origin?: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

export class CloudWorkflowSource implements MarketSourcePort {
  private readonly origin: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(private readonly options: CloudSourceOptions) {
    this.origin = (options.origin || DEFAULT_COMFY_CLOUD_ORIGIN).replace(/\/+$/, '')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? 30000
  }

  /** 一次带 Key 的请求；401 提示 Key 无效，429 提示订阅。 */
  private async request(path: string, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const res = await this.fetchImpl(`${this.origin}${path}`, {
      headers: { 'X-API-Key': this.options.apiKey, accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (res.status === 401 || res.status === 429) {
      await res.body?.cancel().catch(() => undefined)
      if (res.status === 401) throw new Error('Comfy Cloud API Key 无效或已过期：请在设置里重新填写')
      throw new Error('Comfy Cloud 订阅额度不足或套餐不含 API 访问：请检查订阅后重试')
    }
    return res
  }

  async list(signal?: AbortSignal): Promise<WorkflowFile[]> {
    const dir = WORKFLOWS_DIR.replace(/\/+$/u, '')
    const query = new URLSearchParams({ dir, recurse: 'true', split: 'false', full_info: 'true' })
    const res = await this.request(`/api/userdata?${query.toString()}`, signal)
    // 404 = 云端还没有 workflows 目录（新账号或从未在云端保存过工作流），视为空列表。
    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined)
      return []
    }
    if (!res.ok) throw new Error(`读取云端工作流列表失败（HTTP ${res.status}）`)
    return parseFileList(await res.json().catch(() => null))
  }

  async read(path: string, signal?: AbortSignal): Promise<WorkflowDocument> {
    const res = await this.request(`/api/userdata/${encodeUserDataPath(path)}`, signal)
    if (!res.ok) throw new Error(`读取云端工作流失败（HTTP ${res.status}）：${path}`)
    const text = await res.text()
    if (text.length > MAX_WORKFLOW_BYTES) throw new Error(`工作流文件超过 ${MAX_WORKFLOW_BYTES} 字节上限：${path}`)
    let graph: unknown
    try {
      graph = JSON.parse(text)
    } catch {
      throw new Error(`工作流不是合法 JSON：${path}`)
    }
    if (!graph || typeof graph !== 'object' || Array.isArray(graph)) throw new Error(`工作流内容不是 JSON 对象：${path}`)
    return { path, title: titleOfPath(path), graph: graph as Record<string, unknown> }
  }
}

/**
 * 用 Key 探活：拉一次云端工作流列表，成功即认为 Key 可用。
 * @param options - Key 与地址。
 * @returns 是否可用与错误文案（可用时为空串）。
 */
export async function probeCloudKey(options: CloudSourceOptions): Promise<{ ok: boolean; error: string }> {
  const key = options.apiKey.trim()
  if (key.length < 8 || /\s/u.test(key)) return { ok: false, error: 'Key 不能为空、不含空白字符，长度至少 8 位' }
  try {
    await new CloudWorkflowSource({ ...options, apiKey: key }).list()
    return { ok: true, error: '' }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
