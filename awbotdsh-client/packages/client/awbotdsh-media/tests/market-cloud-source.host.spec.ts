/**
 * Comfy Cloud 工作流来源：
 * - 列表请求对齐 ComfyUI 官方前端（dir=workflows、recurse=true、split=false、full_info=true）并带 X-API-Key；
 * - 云端还没有 workflows 目录时返回 404，必须视为空列表而不是失败（官方前端同样把 404 当 []），
 *   否则保存 Key 后的探活也会误报「读取云端工作流列表失败（HTTP 404）」；
 * - 401 / 429 / 500 仍给出明确可操作的错误，`probeCloudKey` 据此判断 Key 是否可用。
 */
import { describe, expect, it } from 'vitest'
import { CloudWorkflowSource, probeCloudKey } from '../src/market/adapters/cloud-source.ts'

interface FetchCall {
  readonly url: string
  readonly headers: Record<string, string>
}

function fakeFetch(status: number, body: string, calls: FetchCall[] = []): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push({
      url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    })
    return new Response(body, {
      status,
      headers: { 'content-type': status === 404 ? 'text/plain' : 'application/json' },
    })
  }
}

describe('Comfy Cloud 工作流来源', () => {
  it('云端没有 workflows 目录（HTTP 404）时返回空列表，并携带正确的参数与 Key 头', async () => {
    const calls: FetchCall[] = []
    const source = new CloudWorkflowSource({
      apiKey: 'eyJ-test-key',
      origin: 'https://cloud.comfy.org',
      fetchImpl: fakeFetch(404, 'File Not found', calls),
    })
    await expect(source.list()).resolves.toEqual([])
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://cloud.comfy.org/api/userdata?dir=workflows&recurse=true&split=false&full_info=true')
    expect(calls[0]?.headers['x-api-key']).toBe('eyJ-test-key')
  })

  it('Cloud 返回 full_info 列表时解析出路径、标题、大小与修改时间', async () => {
    const payload = JSON.stringify([
      { path: 'workflows/咖啡.json', size: 128, modified: 1764556800 },
      { path: 'workflows/sub/夜景.json', size: 64, modified: 1764556900 },
    ])
    const source = new CloudWorkflowSource({
      apiKey: 'eyJ-test-key',
      fetchImpl: fakeFetch(200, payload),
    })
    const files = await source.list()
    expect(files.map(file => file.path)).toEqual(['workflows/咖啡.json', 'workflows/sub/夜景.json'])
    expect(files[0]).toMatchObject({ title: '咖啡', bytes: 128 })
    expect(files[0]?.modified).toMatch(/^202\d-/)
  })

  it('401 / 429 / 500 给出明确错误，不把失败当成空列表', async () => {
    const unauthorized = new CloudWorkflowSource({ apiKey: 'eyJ-test-key', fetchImpl: fakeFetch(401, '{"code":"UNAUTHORIZED"}') })
    await expect(unauthorized.list()).rejects.toThrow('Comfy Cloud API Key 无效或已过期：请在设置里重新填写')
    const throttled = new CloudWorkflowSource({ apiKey: 'eyJ-test-key', fetchImpl: fakeFetch(429, '{}') })
    await expect(throttled.list()).rejects.toThrow('Comfy Cloud 订阅额度不足或套餐不含 API 访问：请检查订阅后重试')
    const broken = new CloudWorkflowSource({ apiKey: 'eyJ-test-key', fetchImpl: fakeFetch(500, '{}') })
    await expect(broken.list()).rejects.toThrow('读取云端工作流列表失败（HTTP 500）')
  })

  it('探活：云端无目录（404）视为 Key 可用，401 给出 Key 无效原因，过短 Key 不发请求', async () => {
    const calls: FetchCall[] = []
    await expect(probeCloudKey({ apiKey: 'eyJ-test-key', fetchImpl: fakeFetch(404, 'File not found', calls) }))
      .resolves.toEqual({ ok: true, error: '' })
    expect(calls).toHaveLength(1)
    await expect(probeCloudKey({ apiKey: 'eyJ-test-key', fetchImpl: fakeFetch(401, '{}') }))
      .resolves.toEqual({ ok: false, error: 'Comfy Cloud API Key 无效或已过期：请在设置里重新填写' })
    const shortCalls: FetchCall[] = []
    const short = await probeCloudKey({ apiKey: 'short', fetchImpl: fakeFetch(200, '[]', shortCalls) })
    expect(short.ok).toBe(false)
    expect(short.error).toContain('至少 8 位')
    expect(shortCalls).toEqual([])
  })

  it('读取云端工作流正文：路径逐段编码，404 给出带路径的错误', async () => {
    const calls: FetchCall[] = []
    const ok = new CloudWorkflowSource({
      apiKey: 'eyJ-test-key',
      fetchImpl: fakeFetch(200, JSON.stringify({ nodes: [], links: [] }), calls),
    })
    const doc = await ok.read('workflows/我的 工作#1.json')
    expect(doc.title).toBe('我的 工作#1')
    expect(doc.graph).toEqual({ nodes: [], links: [] })
    expect(calls[0]?.url).toBe('https://cloud.comfy.org/api/userdata/workflows/%E6%88%91%E7%9A%84%20%E5%B7%A5%E4%BD%9C%231.json')

    const missing = new CloudWorkflowSource({ apiKey: 'eyJ-test-key', fetchImpl: fakeFetch(404, 'File Not found') })
    await expect(missing.read('workflows/missing.json'))
      .rejects.toThrow('读取云端工作流失败（HTTP 404）：workflows/missing.json')
  })
})
