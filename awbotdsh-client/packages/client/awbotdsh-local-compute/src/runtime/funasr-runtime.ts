/**
 * FunASR sidecar 运行时协调：移植自 AIPDD `aipdd-local-service/src/funasr_runtime.rs`。
 *
 * 只连回环地址、不走代理；每个端点有各自的超时：
 * 健康 3s、心跳 30s、能力 5s、预检 30s。
 */

/** 默认地址与服务标识。 */
export const FUNASR_BASE_URL = 'http://127.0.0.1:8741'
export const FUNASR_SERVICE_ID = 'funasr-python'
export const FUNASR_ADAPTER_CODE = 'funasr_python'

/** 去掉末尾斜杠。 */
function trimSlash(url: string): string {
  return url.replace(/\/+$/, '')
}

/** 地址为空时用默认值。 */
function baseUrlOrDefault(baseUrl?: string): string {
  const value = (baseUrl ?? '').trim()
  return value || FUNASR_BASE_URL
}

interface GetJsonOptions {
  readonly baseUrl?: string | undefined
  readonly path: string
  readonly timeoutMs: number
  /** 测试注入：默认使用全局 fetch。 */
  readonly fetch?: typeof fetch
}

/** GET 一个 JSON 端点；非 2xx 或解析失败都抛错。 */
export async function getJson(options: GetJsonOptions): Promise<unknown> {
  const doFetch = options.fetch ?? fetch
  const response = await doFetch(`${trimSlash(baseUrlOrDefault(options.baseUrl))}${options.path}`, {
    signal: AbortSignal.timeout(options.timeoutMs),
    redirect: 'manual',
  })
  if (!response.ok) throw new Error(`${options.path} 返回 HTTP ${response.status}`)
  return response.json()
}

/** `GET /health`（3 秒超时）。 */
export function fetchHealth(baseUrl?: string): Promise<unknown> {
  return getJson({ baseUrl, path: '/health', timeoutMs: 3_000 })
}

/** `GET /heartbeat`（30 秒超时）。 */
export function fetchHeartbeat(baseUrl?: string): Promise<unknown> {
  return getJson({ baseUrl, path: '/heartbeat', timeoutMs: 30_000 })
}

/** `GET /capabilities`（5 秒超时）。 */
export function fetchCapabilities(baseUrl?: string): Promise<unknown> {
  return getJson({ baseUrl, path: '/capabilities', timeoutMs: 5_000 })
}

/** `GET /preflight`（30 秒超时）。 */
export function fetchPreflight(baseUrl?: string): Promise<unknown> {
  return getJson({ baseUrl, path: '/preflight', timeoutMs: 30_000 })
}

/**
 * `POST /preflight`：按能力码与目标做一次预检。
 * @param baseUrl - 服务地址。
 * @param capabilityCodes - 要预检的能力码；空表示全部。
 * @param target - 预检目标（模型、设备等）。
 * @param runtimeOptions - 运行时选项。
 * @returns 预检结果。
 */
export async function runPreflight(
  baseUrl: string | undefined,
  capabilityCodes: string[] | undefined,
  target: unknown,
  runtimeOptions: unknown,
): Promise<unknown> {
  const response = await fetch(`${trimSlash(baseUrlOrDefault(baseUrl))}/preflight`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ capabilityCodes, target, runtimeOptions }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`/preflight 返回 HTTP ${response.status}`)
  return response.json()
}
