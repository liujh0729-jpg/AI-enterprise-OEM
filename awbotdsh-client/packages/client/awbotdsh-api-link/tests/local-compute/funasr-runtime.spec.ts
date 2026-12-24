import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fetchCapabilities, fetchHealth, fetchHeartbeat, runPreflight } from '../../src/local-compute/runtime/funasr-runtime.js'

/** 本机假 FunASR：验证各端点的路径、方法与请求体。 */
let server: Server
let base = ''
let preflightBody = ''

beforeAll(async () => {
  server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/health') { res.end(JSON.stringify({ ok: true })); return }
    if (req.url === '/heartbeat') { res.end(JSON.stringify({ status: 'alive' })); return }
    if (req.url === '/capabilities') { res.end(JSON.stringify({ capabilities: ['asr'] })); return }
    if (req.url === '/preflight' && req.method === 'POST') {
      let body = ''
      req.on('data', (chunk: Buffer) => { body += chunk.toString() })
      req.on('end', () => { preflightBody = body; res.end(JSON.stringify({ ready: true })) })
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('FunASR 运行时（移植自参考实现）', () => {
  it('健康、心跳与能力端点', async () => {
    await expect(fetchHealth(base)).resolves.toEqual({ ok: true })
    await expect(fetchHeartbeat(base)).resolves.toEqual({ status: 'alive' })
    await expect(fetchCapabilities(base)).resolves.toEqual({ capabilities: ['asr'] })
  })

  it('预检把能力码与选项放进请求体', async () => {
    await expect(runPreflight(base, ['asr'], { model: 'x' }, { device: 'cpu' })).resolves.toEqual({ ready: true })
    expect(JSON.parse(preflightBody)).toEqual({ capabilityCodes: ['asr'], target: { model: 'x' }, runtimeOptions: { device: 'cpu' } })
  })

  it('非 2xx 抛错', async () => {
    await expect(getJsonMissing(base)).rejects.toThrow('404')
  })
})

async function getJsonMissing(url: string): Promise<unknown> {
  const { getJson } = await import('../../src/local-compute/runtime/funasr-runtime.js')
  return getJson({ baseUrl: url, path: '/missing', timeoutMs: 1_000 })
}
