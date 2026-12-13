/**
 * 小世界宿主接口：`/api/awbotdsh/small-world`。
 *
 * 读状态走 GET（返回 `status`），其余动作走 POST 的 `action` 分派（返回 `result`）。
 * 供需面板复用同一入口的 `supply:api` 约定；草稿正文可能超过默认 80KB，
 * 因此按宿主约定带上 `x-small-world-max-body: supply` 声明上限。
 */
const API = '/api/awbotdsh/small-world'

export type WorldStatus = {
  open?: boolean
  state?: string
  paired?: boolean
  ipv6?: string
  port?: number
  baseUrl?: string | null
  dataDir?: string
  lastError?: string
}

export type WorldResponse = { status?: WorldStatus; result?: unknown }

export type WorldRequest = (action?: string, input?: Record<string, unknown>) => Promise<WorldResponse>

export async function worldRequest(action?: string, input: Record<string, unknown> = {}): Promise<WorldResponse> {
  const response = await fetch(API, action
    ? {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(action === 'supply:api' ? { 'x-small-world-max-body': 'supply' } : {}),
      },
      body: JSON.stringify({ action, ...input }),
    }
    : { cache: 'no-store' })
  const data = await response.json().catch(() => ({})) as WorldResponse & { error?: string }
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`)
  return data
}
