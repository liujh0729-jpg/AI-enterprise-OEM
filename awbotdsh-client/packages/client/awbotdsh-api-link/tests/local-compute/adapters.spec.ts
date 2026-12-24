import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createFunasrExecutor } from '../../src/local-compute/executor/funasr.js'
import { createLightX2vExecutor } from '../../src/local-compute/executor/lightx2v.js'
import { createAipddCutExecutor } from '../../src/local-compute/executor/aipddcut.js'

/**
 * 本机假服务：模拟 FunASR、LightX2V 与 AIPDDCutAPI 的真实 HTTP 契约，
 * 覆盖请求方法、路径与轮询到终态的完整往返。
 */
let server: Server
let base = ''
let funasrPolls = 0

beforeAll(async () => {
  server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    const url = req.url ?? ''
    if (req.method === 'POST' && url === '/jobs') { res.end(JSON.stringify({ jobId: 'j1' })); return }
    if (req.method === 'GET' && url === '/jobs/j1') {
      funasrPolls += 1
      res.end(JSON.stringify(funasrPolls > 1 ? { status: 'succeeded', result: { text: '你好' } } : { status: 'running', progress: 30 }))
      return
    }
    if (req.method === 'POST' && url === '/v1/tasks/video/') { res.end(JSON.stringify({ task_id: 'v1' })); return }
    if (req.method === 'GET' && url === '/v1/tasks/v1/status') { res.end(JSON.stringify({ status: 'succeeded' })); return }
    if (req.method === 'GET' && url === '/v1/tasks/v1/result') { res.end(JSON.stringify({ outputs: ['a.mp4'] })); return }
    if (req.method === 'POST' && url === '/create_draft') { res.end(JSON.stringify({ success: true, draftId: 'd1' })); return }
    if (req.method === 'POST' && url === '/broken_op') { res.end(JSON.stringify({ success: false, message: '参数错误' })); return }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('FunASR / LightX2V / AIPDDCut 执行器（真实 HTTP）', () => {
  it('FunASR 提交、轮询到成功', async () => {
    const result = await createFunasrExecutor(base, 'out').run(
      { id: 't1', kind: 'funasr', payload: { capabilityCode: 'asr', inputs: {} } },
      new AbortController().signal,
    )
    expect(result.ok).toBe(true)
    expect(result.output).toEqual({ text: '你好' })
  })

  it('LightX2V 提交到 video 端点并读到终态', async () => {
    const result = await createLightX2vExecutor(base, 'comfyui-video').run(
      { id: 't2', kind: 'lightx2v-video', payload: { prompt: 'x' } },
      new AbortController().signal,
    )
    expect(result.ok).toBe(true)
    expect(result.output).toEqual({ outputs: ['a.mp4'] })
  })

  it('AIPDDCut 成功时返回草稿响应', async () => {
    const result = await createAipddCutExecutor(base).run(
      { id: 't3', kind: 'aipddcut', payload: { endpoint: 'create_draft', body: {} } },
      new AbortController().signal,
    )
    expect(result.ok).toBe(true)
  })

  it('AIPDDCut 业务失败（success=false）按失败返回', async () => {
    const result = await createAipddCutExecutor(base).run(
      { id: 't4', kind: 'aipddcut', payload: { endpoint: 'broken_op', body: {} } },
      new AbortController().signal,
    )
    expect(result.ok).toBe(false)
    expect(result.error).toContain('参数错误')
  })

  it('拒绝非法 endpoint', async () => {
    const result = await createAipddCutExecutor(base).run(
      { id: 't5', kind: 'aipddcut', payload: { endpoint: '../etc/passwd' } },
      new AbortController().signal,
    )
    expect(result.ok).toBe(false)
  })
})
