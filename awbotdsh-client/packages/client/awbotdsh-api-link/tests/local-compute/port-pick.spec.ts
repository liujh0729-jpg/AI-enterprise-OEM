import { createServer, type Server } from 'node:net'
import { describe, expect, it } from 'vitest'
import { isPortFree, pickPort } from '../../src/local-compute/runtime/port-pick.js'

/** 占住一个随机端口，验证优先级会跳过被占用的候选。 */
function occupy(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolve({ server, port })
    })
  })
}

describe('端口选择（移植自参考实现）', () => {
  it('configured 被占用时依次退到 lastHealthy 与 preferred', async () => {
    const held = await occupy()
    const free = await occupy()
    const freePort = free.port
    await new Promise<void>((resolve) => free.server.close(() => resolve()))
    try {
      expect(await isPortFree(held.port)).toBe(false)
      const picked = await pickPort({ configured: held.port, lastHealthy: freePort, preferredPorts: [freePort] })
      expect(picked).toBe(freePort)
    } finally {
      await new Promise<void>((resolve) => held.server.close(() => resolve()))
    }
  })

  it('优先使用 configured', async () => {
    const held = await occupy()
    const port = held.port
    await new Promise<void>((resolve) => held.server.close(() => resolve()))
    expect(await pickPort({ configured: port })).toBe(port)
  })
})
