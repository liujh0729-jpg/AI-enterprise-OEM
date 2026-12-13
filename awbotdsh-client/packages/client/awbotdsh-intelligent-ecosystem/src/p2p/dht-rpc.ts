const RPC_TIMEOUT_MS = 4000

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/**
 * DHT 的 HTTP RPC：`POST {endpoint}/p2p/dht/<method>`（info 为 GET）。
 * 调用方必须已校验 endpoint 是合法 http(s) 地址；这里只负责传输与超时。
 */
export function httpDhtRpc(fetchImpl: typeof fetch = fetch): (endpoint: string, method: string, body: unknown) => Promise<unknown> {
  return async (endpoint, method, body) => {
    const base = endpoint.replace(/\/+$/, '')
    const path = `/p2p/dht/${encodeURIComponent(method)}`
    const response = method === 'info'
      ? await fetchImpl(`${base}${path}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(RPC_TIMEOUT_MS) })
      : await fetchImpl(`${base}${path}`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      })
    if (!response.ok) throw new Error(`DHT ${method} HTTP ${response.status}`)
    return recordOf(await response.json())
  }
}
