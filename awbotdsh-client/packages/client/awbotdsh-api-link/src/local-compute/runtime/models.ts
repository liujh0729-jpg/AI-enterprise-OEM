/**
 * Ollama 模型管理：列表、拉取与删除都直接调本机 Ollama 的 HTTP 接口。
 *
 * - 只连回环地址；模型名是外部输入，按字符白名单校验后才进入请求。
 * - 拉取是长任务：调用方传中止信号，插件停用时能尽快停止。
 * - 模型文件归 Ollama 自己管理，本插件不搬动、不缓存模型权重。
 */
import { assertLoopbackUrl } from '../environment/probe.js'

/** 一行的模型信息：名称、大小与修改时间。 */
export interface OllamaModel {
  readonly name: string
  readonly sizeBytes?: number
  readonly modifiedAt?: string
}

/** 拉取模型的名目：只允许 Ollama 认可的字符。 */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/

/**
 * 校验并规范化模型名。
 * @param raw - 用户输入的模型名，例如 `qwen2.5:0.5b`。
 * @returns 去空白后的模型名。
 * @throws 名称不合法时。
 */
export function normalizeModelName(raw: string): string {
  const name = raw.trim()
  if (!MODEL_NAME.test(name)) throw new Error('模型名不合法：只允许字母、数字与 . _ : / -')
  return name
}

/**
 * 列出已安装模型。
 * @param rawUrl - Ollama 地址。
 * @param signal - 可选中止信号。
 * @returns 模型列表；Ollama 不在线时抛错。
 */
export async function listOllamaModels(rawUrl: string, signal?: AbortSignal | undefined): Promise<OllamaModel[]> {
  const base = assertLoopbackUrl(rawUrl)
  const response = await fetch(`${base}/api/tags`, { signal: signal ?? null, redirect: 'manual' })
  if (!response.ok) throw new Error(`Ollama 返回 HTTP ${response.status}`)
  const body: unknown = await response.json()
  const rows = body && typeof body === 'object' && Array.isArray((body as { models?: unknown }).models)
    ? (body as { models: unknown[] }).models
    : []
  return rows.flatMap((entry): OllamaModel[] => {
    if (!entry || typeof entry !== 'object') return []
    const row = entry as Record<string, unknown>
    const name = typeof row.name === 'string' ? row.name : ''
    if (!name) return []
    return [{
      name,
      ...(typeof row.size === 'number' ? { sizeBytes: row.size } : {}),
      ...(typeof row.modified_at === 'string' ? { modifiedAt: row.modified_at } : {}),
    }]
  })
}

/** 拉取进度：已完成字节 / 总字节，或只有阶段文案。 */
export interface PullProgress {
  readonly status: string
  readonly completed?: number
  readonly total?: number
}

/**
 * 拉取（安装）一个模型；已存在时 Ollama 只做增量校验。
 *
 * 使用流式响应（Ollama 每行一个 JSON），逐行解析进度并回调；
 * 中止后已下载的分层由 Ollama 保留，下次继续。
 * @param rawUrl - Ollama 地址。
 * @param rawName - 模型名。
 * @param onProgress - 进度回调。
 * @param signal - 中止信号。
 * @returns 最终状态文本。
 */
export async function pullOllamaModel(
  rawUrl: string,
  rawName: string,
  onProgress?: ((progress: PullProgress) => void) | undefined,
  signal?: AbortSignal | undefined,
): Promise<string> {
  const base = assertLoopbackUrl(rawUrl)
  const name = normalizeModelName(rawName)
  const response = await fetch(`${base}/api/pull`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: name, stream: true }),
    ...(signal ? { signal } : {}),
  })
  if (!response.ok || !response.body) throw new Error(`Ollama 返回 HTTP ${response.status}`)
  let lastStatus = 'success'
  let buffer = ''
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += Buffer.from(chunk).toString('utf8')
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.trim()) continue
      try {
        const row = JSON.parse(line) as { status?: unknown; completed?: unknown; total?: unknown }
        if (typeof row.status === 'string') lastStatus = row.status
        onProgress?.({
          status: lastStatus,
          ...(typeof row.completed === 'number' ? { completed: row.completed } : {}),
          ...(typeof row.total === 'number' ? { total: row.total } : {}),
        })
      } catch (error) {
        // 半行或非 JSON 行（JSON 解析失败）：忽略，继续读下一行。
        void error
      }
    }
  }
  return lastStatus
}

/**
 * 删除一个模型。
 * @param rawUrl - Ollama 地址。
 * @param rawName - 模型名。
 */
export async function removeOllamaModel(rawUrl: string, rawName: string): Promise<void> {
  const base = assertLoopbackUrl(rawUrl)
  const name = normalizeModelName(rawName)
  const response = await fetch(`${base}/api/delete`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: name }),
  })
  if (!response.ok) throw new Error(`Ollama 返回 HTTP ${response.status}`)
}
