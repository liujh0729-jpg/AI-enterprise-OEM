import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createPlatformClient, PlatformError } from '../src/session/platform.js'

/**
 * 本机假平台：验证 Key 鉴权头、方法、路径与请求体，
 * 以及非 2xx 转成带状态码的 PlatformError。
 */
let server: Server
let base = ''
const seen: Array<{ method: string; url: string; auth: string | undefined; apiKey: string; body: string }> = []

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => { body += chunk.toString() })
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, apiKey: String(req.headers['x-api-key'] ?? ''), body })
      res.setHeader('content-type', 'application/json')
      // 专用错误路由：设备 d401 的心跳返回 401。
      if ((req.url ?? '').includes('d401')) { res.statusCode = 401; res.end('{}'); return }
      if (req.url === '/shared-tasks/devices') { res.end(JSON.stringify({ id: 'd1', name: 'n' })); return }
      if (req.url === '/shared-tasks/devices/task-channel') { res.end(JSON.stringify({ id: 't1', kind: 'llm' })); return }
      res.end('{}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  process.env.AIPDD_PLATFORM_BASE_URL = base
})

afterAll(async () => {
  delete process.env.AIPDD_PLATFORM_BASE_URL
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('平台客户端（真实 HTTP）', () => {
  it('每个请求都带 Key 鉴权头', async () => {
    const client = createPlatformClient('sk-test')
    const device = await client.register({
      name: 'n', machineCodeHash: 'm', nodeId: 'x', nodeSecret: 's', version: '0.1.0',
      capabilities: ['local_llm'], baseInfo: { hostname: 'h' }, runtimeInfo: { runtime: 'awbotdsh' },
      resourceSlots: [{ slotType: 'ADAPTER', resourceKey: 'local_llm', capacity: 1, usedCapacity: 0, status: 'available' }],
    })
    expect(device.id).toBe('d1')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/shared-tasks/devices', auth: 'Bearer sk-test', apiKey: 'sk-test' })
    expect(JSON.parse(seen.at(-1)?.body ?? '{}')).toMatchObject({
      name: 'n', capabilities: ['local_llm'], nodeId: 'x', machineCodeHash: 'm',
      baseInfo: { hostname: 'h' }, resourceSlots: [{ resourceKey: 'local_llm' }],
    })
  })

  it('取任务通道连接信息（取代双向流）', async () => {
    const client = createPlatformClient('sk-test')
    await expect(client.taskChannel()).resolves.toEqual({ id: 't1', kind: 'llm' })
  })

  it('心跳、任务事件、续租与取消走对应路径', async () => {
    const client = createPlatformClient('sk-test')
    await client.heartbeat('d1', true)
    await client.report({ taskId: 't1', phase: 'finished', evidenceMs: 5 })
    await client.renewLease('t1')
    await client.cancel('t1')
    expect(seen.map(row => `${row.method} ${row.url}`)).toEqual(expect.arrayContaining([
      'POST /shared-tasks/devices/d1/heartbeat',
      'POST /shared-tasks/assignments/t1/events',
      'POST /shared-tasks/assignments/t1/lease',
      'POST /shared-tasks/assignments/t1/cancel',
    ]))
    expect(JSON.parse(seen.find(row => row.url.endsWith('/heartbeat'))?.body ?? '{}')).toEqual({ accepting: true })
  })

  it('非 2xx 转成带状态码的 PlatformError', async () => {
    const client = createPlatformClient('sk-test')
    const error = await client.heartbeat('d401', false).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PlatformError)
    expect((error as PlatformError).status).toBe(401)
  })
})
