/**
 * 本机运行时探测：Ollama 与 ComfyUI 只通过回环 HTTP 判断是否可用。
 *
 * 这里只回答「跑没跑、端口对不对」，不安装、不启动任何东西；
 * 安装与启停属于用户明确操作（见 `runtime/manage.ts`）。
 */

/** 一次探测的结果。 */
export interface ProbeResult {
  /** 配置的地址。 */
  readonly url: string
  /** 是否在线（健康检查通过）。 */
  readonly online: boolean
  /** 在线时附加的运行时信息，例如模型数量、系统信息。 */
  readonly detail?: string
}

/** 探测超时：本地服务应该秒回，超时即视为不可用。 */
const PROBE_TIMEOUT_MS = 2_000

/** 地址必须是 http/https 的回环主机，其余一律拒绝。 */
export function assertLoopbackUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('地址不是合法 URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('只支持 http/https 地址')
  if (!isLoopbackHost(url.hostname)) throw new Error('只允许连接本机回环地址')
  return url.origin
}

/**
 * 判断主机名是否回环。
 * @param host - URL 的主机名。
 * @returns `127.0.0.1`、`::1` 或 `localhost` 为 true。
 */
export function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === '[::1]' || host === '::1' || host.toLowerCase() === 'localhost'
}

async function getJson(url: string): Promise<{ ok: boolean; status: number; body: unknown }> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    redirect: 'manual',
    headers: { accept: 'application/json' },
  })
  const body: unknown = await response.json().catch((): null => null)
  return { ok: response.ok, status: response.status, body }
}

/**
 * 探测 Ollama：`GET /api/tags` 返回已安装模型列表。
 * @param rawUrl - 配置的 Ollama 地址。
 * @returns 在线状态与模型数量。
 */
export async function probeOllama(rawUrl: string): Promise<ProbeResult> {
  const base = assertLoopbackUrl(rawUrl)
  try {
    const { ok, body } = await getJson(`${base}/api/tags`)
    if (!ok) return { url: base, online: false }
    const models = (body as { models?: unknown[] } | null)?.models
    const count = Array.isArray(models) ? models.length : 0
    return { url: base, online: true, detail: `${count} 个模型` }
  } catch {
    return { url: base, online: false }
  }
}

/**
 * 探测 ComfyUI：`GET /system_stats` 是它的健康端点。
 * @param rawUrl - 配置的 ComfyUI 地址。
 * @returns 在线状态与设备信息。
 */
export async function probeComfyUI(rawUrl: string): Promise<ProbeResult> {
  const base = assertLoopbackUrl(rawUrl)
  try {
    const { ok, body } = await getJson(`${base}/system_stats`)
    if (!ok) return { url: base, online: false }
    const system = (body as { system?: { comfyui_version?: string; os?: string } } | null)?.system
    const version = system?.comfyui_version ? `ComfyUI ${system.comfyui_version}` : undefined
    return { url: base, online: true, ...(version ? { detail: version } : {}) }
  } catch {
    return { url: base, online: false }
  }
}

/**
 * 探测 FunASR：`GET /health` 是它的健康端点（与参考实现一致）。
 * @param rawUrl - 配置的 FunASR 地址。
 * @returns 在线状态。
 */
export async function probeFunasr(rawUrl: string): Promise<ProbeResult> {
  const base = assertLoopbackUrl(rawUrl)
  try {
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), redirect: 'manual' })
    return { url: base, online: response.ok }
  } catch {
    return { url: base, online: false }
  }
}

/**
 * 探测 LightX2V：`GET /v1/service/status` 是它的状态端点（与参考实现一致）。
 * @param rawUrl - 配置的 LightX2V 地址。
 * @returns 在线状态与启用的任务类型。
 */
export async function probeLightx2v(rawUrl: string): Promise<ProbeResult> {
  const base = assertLoopbackUrl(rawUrl)
  try {
    const { ok, body } = await getJson(`${base}/v1/service/status`)
    if (!ok) return { url: base, online: false }
    const enabled = (body as { enabled_task_types?: unknown } | null)?.enabled_task_types
    const count = Array.isArray(enabled) ? enabled.length : 0
    return { url: base, online: true, ...(count ? { detail: `${count} 类任务` } : {}) }
  } catch {
    return { url: base, online: false }
  }
}

/**
 * 探测 AIPDDCutAPI：服务没有独立健康端点，用 `query_draft_status` 的空查询判断可达，
 * 只要服务返回任意 HTTP 响应（非网络错误）即视为在线。
 * @param rawUrl - 配置的 AIPDDCutAPI 地址。
 * @returns 在线状态。
 */
export async function probeAipddCut(rawUrl: string): Promise<ProbeResult> {
  const base = assertLoopbackUrl(rawUrl)
  try {
    const response = await fetch(`${base}/query_draft_status`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ task_id: '' }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      redirect: 'manual',
    })
    return { url: base, online: response.status < 500 }
  } catch {
    return { url: base, online: false }
  }
}
