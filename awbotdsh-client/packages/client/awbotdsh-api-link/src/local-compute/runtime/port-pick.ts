/**
 * 端口选择与占用处理：移植自 AIPDD 本地服务的端口优先级与终止规则。
 *
 * 优先级：configured → lastHealthy → preferredPorts → 18000..18999 池。
 * 只终止自己托管的进程（按 pid），不做全局 taskkill 兜底。
 */
import { createServer } from 'node:net'

/** 端口池区间（与参考实现一致）。 */
export const PORT_POOL_START = 18000
export const PORT_POOL_END = 18999

/** 选择端口的输入。 */
export interface PortPickInput {
  /** 用户显式配置的端口。 */
  readonly configured?: number | null
  /** 上次健康检查通过的端口。 */
  readonly lastHealthy?: number | null
  /** profile 的偏好端口列表。 */
  readonly preferredPorts?: readonly number[]
}

/**
 * 在 127.0.0.1 上测试端口是否可绑定。
 * @param port - 端口号。
 * @returns 可用为 true。
 */
export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => server.close(() => resolve(true)))
    server.listen(port, '127.0.0.1')
  })
}

/**
 * 按优先级选出第一个可用的端口。
 * @param input - 配置、上次健康与偏好端口。
 * @returns 可用端口；全部被占用时抛错。
 */
export async function pickPort(input: PortPickInput): Promise<number> {
  const candidates: number[] = []
  const push = (port: number | null | undefined): void => {
    if (typeof port === 'number' && port > 0 && port < 65_536 && !candidates.includes(port)) candidates.push(port)
  }
  push(input.configured)
  push(input.lastHealthy)
  for (const port of input.preferredPorts ?? []) push(port)
  for (const port of candidates) {
    if (await isPortFree(port)) return port
  }
  for (let port = PORT_POOL_START; port <= PORT_POOL_END; port += 1) {
    if (await isPortFree(port)) return port
  }
  throw new Error('没有可用端口（18000-18999 全部被占用）')
}
