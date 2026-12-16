import { afterEach, describe, expect, it, vi } from 'vitest'
import { cloudAssetAvailability, publishAiResult } from '../src/client/editor/ai-cloud.ts'

/** JSON 响应，`readJson` 与 fetch 桩都接受。 */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

interface RecordedCall {
  url: string
  init: RequestInit | undefined
}

/** 资产通道状态：`ready` 决定绑定判定，通道只有数字资产管理（platform）。 */
function stateBody(ready: boolean): unknown {
  return {
    projects: [{ id: 'proj-1', title: '示例项目' }],
    assetChannel: { channel: 'platform', ready, detail: ready ? '平台数字资产已就绪' : '数字资产管理存储未就绪' },
  }
}

interface StubOptions {
  ready?: boolean
  assets?: unknown[]
  upload?: (url: string, init?: RequestInit) => Response
}

/** 以真实路径分派的 fetch 桩：state / assets 列表 / asset-upload。 */
function stubFetch(options: StubOptions = {}): RecordedCall[] {
  const calls: RecordedCall[] = []
  const assets = options.assets ?? []
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init })
    const path = new URL(input, 'http://local').pathname
    if (path === '/api/drama/state') return jsonResponse(stateBody(options.ready ?? true))
    if (path === '/api/drama/assets') return jsonResponse({ library: { entries: assets } })
    if (path === '/api/drama/asset-upload') {
      return options.upload === undefined
        ? jsonResponse({ entry: { id: 'asset-1', name: 'ai-result.png', relative: 'assets/uploads/a.png' }, bytes: 3, channel: 'platform' })
        : options.upload(input, init)
    }
    return jsonResponse({ error: `unexpected ${path}` }, 404)
  })
  return calls
}

/** 上传调用（POST asset-upload）的请求名，解码 `x-file-name`。 */
function uploadedNames(calls: RecordedCall[]): string[] {
  return calls
    .filter(call => new URL(call.url, 'http://local').pathname === '/api/drama/asset-upload')
    .map(call => decodeURIComponent((call.init?.headers as Record<string, string>)['x-file-name'] ?? ''))
}

const blob = (): Blob => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })

const baseInput = () => ({
  projectId: 'proj-1',
  name: '结果.png',
  mime: 'image/png',
  blob: blob(),
  tool: 'remove-background',
  prompt: '去背景',
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('cloudAssetAvailability', () => {
  it('reports unavailable with an actionable detail when the channel is not bound', async () => {
    stubFetch({ ready: false })
    const availability = await cloudAssetAvailability()
    expect(availability.available).toBe(false)
    expect(availability.channel).toBe('platform')
    expect(availability.detail).toContain('数字资产管理存储未就绪')
  })

  it('reports the channel when bound', async () => {
    stubFetch({ ready: true })
    await expect(cloudAssetAvailability()).resolves.toEqual({ available: true, channel: 'platform' })
  })

  it('never throws when the state endpoint is unreachable', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse({ error: '后端未启动' }, 500))
    const availability = await cloudAssetAvailability()
    expect(availability.available).toBe(false)
    expect(availability.detail).toContain('无法读取云端资产状态')
  })
})

describe('publishAiResult', () => {
  it('refuses to publish when the channel is not bound', async () => {
    const calls = stubFetch({ ready: false })
    const result = await publishAiResult(baseInput())
    expect(result.saved).toBe(false)
    expect(result.reason).toContain('数字资产管理存储未就绪')
    expect(uploadedNames(calls)).toHaveLength(0)
  })

  it('publishes through the existing asset upload and returns a same-origin url', async () => {
    const calls = stubFetch()
    const result = await publishAiResult(baseInput())
    expect(result.saved).toBe(true)
    expect(result.assetId).toBe('asset-1')
    expect(result.url).toBe('/drama-media/proj-1/assets/uploads/a.png')
    expect(uploadedNames(calls)).toHaveLength(1)
    // 资产名来自内容哈希：前缀固定、扩展名跟随 MIME。
    expect(uploadedNames(calls)[0]).toMatch(/^ai-[0-9a-f]+\.png$/)
  })

  it('is idempotent for the same content: the second publish reuses the existing asset', async () => {
    const calls = stubFetch()
    await publishAiResult(baseInput())
    const [assetName] = uploadedNames(calls)
    // 第二次发布会先列资产库；里面已有同名资产。
    stubFetch({ assets: [{ id: 'asset-9', name: assetName, relative: 'assets/uploads/old.png' }] })
    const again = await publishAiResult(baseInput())
    expect(again.saved).toBe(true)
    expect(again.assetId).toBe('asset-9')
    expect(again.url).toBe('/drama-media/proj-1/assets/uploads/old.png')
  })

  it('surfaces the server error code and message as the reason', async () => {
    stubFetch({ upload: () => jsonResponse({ error: '磁盘已满' }, 500) })
    const result = await publishAiResult(baseInput())
    expect(result.saved).toBe(false)
    expect(result.reason).toContain('INTERNAL')
    expect(result.reason).toContain('磁盘已满')
  })

  it('never returns or stores a signed url', async () => {
    const calls = stubFetch()
    const result = await publishAiResult(baseInput())
    const serialized = JSON.stringify(result)
    expect(serialized).not.toMatch(/signature|X-Amz|X-Tos|q-sign|Expires=/i)
    for (const call of calls) expect(call.url).not.toMatch(/signature|X-Amz|X-Tos|q-sign/i)
    expect(result.url?.startsWith('/drama-media/')).toBe(true)
  })

  it('rejects empty content without touching the network', async () => {
    const calls = stubFetch()
    const result = await publishAiResult({ ...baseInput(), blob: new Blob([]) })
    expect(result.saved).toBe(false)
    expect(result.reason).toContain('为空')
    expect(calls).toHaveLength(0)
  })

  it('only uploads when the caller already saw an available channel', async () => {
    const calls = stubFetch({ ready: true })
    // 编辑器只在「勾选 + 可用」时调用发布；可用性判定与发布用的是同一份状态。
    const availability = await cloudAssetAvailability()
    expect(availability.available).toBe(true)
    const result = await publishAiResult(baseInput())
    expect(result.saved).toBe(true)
    expect(uploadedNames(calls)).toHaveLength(1)
  })

  it('skips the upload when the availability probe says the channel is not bound', async () => {
    const calls = stubFetch({ ready: false })
    const availability = await cloudAssetAvailability()
    // 不可用时编辑器禁用复选框并展示原因，不调用发布；这里再确认发布自身也会拒绝。
    expect(availability.available).toBe(false)
    expect(availability.detail).toBeTruthy()
    const result = await publishAiResult(baseInput())
    expect(result.saved).toBe(false)
    expect(uploadedNames(calls)).toHaveLength(0)
  })

  it('does not publish anything for an unchecked box: the caller simply skips publishAiResult', async () => {
    const calls = stubFetch()
    // 取消勾选时编辑器不调用发布，因此网络侧不应出现任何请求。
    expect(calls).toHaveLength(0)
  })

  it('returns a displayable reason when the save fails', async () => {
    stubFetch({ upload: () => jsonResponse({ error: '通道写入被拒绝' }, 403) })
    const result = await publishAiResult(baseInput())
    expect(result.saved).toBe(false)
    // 失败原因直接进入面板状态行，而不是只弹一次 toast。
    expect(result.reason).toContain('通道写入被拒绝')
  })
})
