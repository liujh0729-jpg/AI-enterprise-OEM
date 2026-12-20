/**
 * 本机 ComfyUI 工作流来源：直接读 userdata（不需要任何 Key）。
 *
 * 端点来自 ComfyUI 自带服务：
 *   - `GET /userdata?dir=workflows/&recurse=true&full_info=true`
 *   - `GET /userdata/{path}`（逐段编码，保留子目录斜杠）
 */
import { MAX_WORKFLOW_BYTES, WORKFLOWS_DIR, parseFileList, titleOfPath, type MarketSourcePort, type WorkflowDocument, type WorkflowFile } from './workflow-files.js'

/** 只用到的请求面：与 ComfyRuntime.request 同形。 */
export interface ComfyRequester {
  request(path: string, init?: RequestInit, signal?: AbortSignal): Promise<unknown>
  fetch(path: string, init?: RequestInit): Promise<Response>
}

/** userdata 路径逐段编码：子目录的 `/` 保留，其余特殊字符转义。 */
export function encodeUserDataPath(path: string): string {
  return path.split('/').filter(Boolean).map(segment => encodeURIComponent(segment)).join('/')
}

export class LocalWorkflowSource implements MarketSourcePort {
  constructor(private readonly comfy: ComfyRequester) {}

  async list(signal?: AbortSignal): Promise<WorkflowFile[]> {
    const query = new URLSearchParams({ dir: WORKFLOWS_DIR, recurse: 'true', full_info: 'true' })
    const raw = await this.comfy.request(`/userdata?${query.toString()}`, {}, signal)
    return parseFileList(raw)
  }

  async read(path: string, signal?: AbortSignal): Promise<WorkflowDocument> {
    const res = await this.comfy.fetch(`/userdata/${encodeUserDataPath(path)}`, signal === undefined ? {} : { signal })
    if (!res.ok) throw new Error(`读取工作流失败（HTTP ${res.status}）：${path}`)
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
