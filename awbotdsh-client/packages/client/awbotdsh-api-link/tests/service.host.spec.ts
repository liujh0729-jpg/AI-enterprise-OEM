/**
 * 一次调用的行为断言：POST 不自动重提、成本口径、游标提醒、Key 永不回显、设置写入。
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MediaApiService } from '../src/media-api/service.ts'
import { API_PLAZA_KEY_REF } from '../src/media-api/plaza.ts'
import type { ChannelSource, MediaOperation, MediaTransport, MediaTransportResponse } from '../src/media-api/types.ts'

const EK = `ek_${'a'.repeat(40)}`
const SK = `sk-${'b'.repeat(48)}`
let home = ''
let previousHome: string | undefined
const spawned: MediaApiService[] = []

interface QueuedResponse {
  status: number
  body: unknown
  headers?: Record<string, string>
  attempts?: number
  throwWith?: Error
}

interface Harness {
  service: MediaApiService
  calls: Array<{ baseUrl: string; path: string; body: Record<string, unknown>; operation: MediaOperation; keyRef: string }>
  ctx: Context
  mutations: Array<[string, string]>
}

function harness(responses: QueuedResponse[], settings: { enabled?: boolean; billing?: 'points' | 'awcoin'; showCost?: boolean } = {}): Harness {
  const values: Record<string, string> = { [API_PLAZA_KEY_REF]: EK, AIPDD_API_KEY: SK }
  const ctx = new Context()
  const mutations: Array<[string, string]> = []
  ctx.provide('credentials', {
    resolve: async (ref: string) => (values[ref] === undefined ? undefined : { value: values[ref], source: 'file' }),
    describe: async (ref: string) => ({ configured: values[ref] !== undefined, masked: 'sk-****bbbb', writable: true }),
    set: async () => undefined,
    unset: async () => undefined,
  } as never)
  ctx.provide('settings', {
    mutate: vi.fn(async (ns: string, ops: unknown) => { mutations.push([ns, JSON.stringify(ops)]) }),
  } as never)
  const calls: Harness['calls'] = []
  let index = 0
  const transport: MediaTransport = {
    post: async (source: ChannelSource, path: string, body: Record<string, unknown>, _signal: AbortSignal, operation: MediaOperation) => {
      const next = responses[Math.min(index, responses.length - 1)] as QueuedResponse
      index += 1
      calls.push({ baseUrl: source.baseUrl, path, body, operation, keyRef: source.keyRef })
      if (next.throwWith !== undefined) throw next.throwWith
      const text = typeof next.body === 'string' ? next.body : JSON.stringify(next.body)
      const response = {
        status: next.status,
        json: async () => next.body,
        text: async () => text,
        header: (name: string) => next.headers?.[name.toLowerCase()] ?? '',
        attempts: next.attempts ?? 1,
      } satisfies MediaTransportResponse
      return response
    },
  }
  const service = new MediaApiService(ctx, {
    enabled: () => settings.enabled ?? true,
    billing: () => settings.billing ?? 'points',
    showCost: () => settings.showCost ?? true,
    write: async (key, value) => { mutations.push(['awbotdsh-api-link', JSON.stringify([{ op: 'set', path: [key], value }])]) },
  }, transport)
  spawned.push(service)
  return { service, calls, ctx, mutations }
}

async function seedPlaza(): Promise<void> {
  await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
  await writeFile(join(home, 'awbotdsh-link', 'link.json'), JSON.stringify({
    baseUrl: 'https://platform.test', userToken: 'user-token', token: 'bot-token', siteName: '测试站',
  }), 'utf8')
  const directory = join(home, 'awbotdsh-media-api')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'plaza.json'), JSON.stringify({
    paired: true, enabled: true, baseUrl: 'https://platform.test/v1', reason: '',
    keyConfigured: true, masked: 'ek_****aaaa', syncedAt: new Date().toISOString(),
  }), 'utf8')
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-media-api-service-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
})

beforeEach(async () => {
  // 平台与上游账户服务的只读探测在状态报告里会跑到；按 URL 分流，断言不依赖真实网络。
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = String(input)
    if (url.includes('/api/public/awbotdsh/session')) {
      return new Response(JSON.stringify({ ok: true, points: { balance: 320 } }), { status: 200 })
    }
    return new Response(JSON.stringify({ code: 0, data: { awcoin: 88 } }), { status: 200 })
  }))
  await seedPlaza()
})

afterAll(() => {
  // 还原而非删除：同一进程里后续 spec 仍需要测试专用目录，绝不能退回真实用户目录。
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
})

afterEach(async () => {
  vi.unstubAllGlobals()
  // 调用台账是落盘写入，先等它收尾再删目录，避免 Windows 上的 ENOTEMPTY 竞争。
  await Promise.all(spawned.map(async (service) => { await service.dispose() }))
  spawned.length = 0
  await rm(join(home, 'awbotdsh-media-api'), { recursive: true, force: true, maxRetries: 10, retryDelay: 30 })
})

const success = { status: 200, body: { request_id: 'req-1', data: { items: [{ note_id: 'n-1', title: '夏日' }] }, next_cursor: 'cursor-2' } }
const signal = new AbortController().signal

describe('media call execution', () => {
  it('posts the mapped body to the platform gateway once and reports the billed points', async () => {
    const { service, calls } = harness([{ ...success, headers: { 'x-points-cost': '12', 'x-task-id': 'task-9' } }])
    const result = await service.call('media_search', 'xhs', 'search', { platform: 'xhs', keyword: '夏日穿搭' }, undefined, signal)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ baseUrl: 'https://platform.test/v1', path: '/media/xhs/search', body: { keyword: '夏日穿搭' }, keyRef: API_PLAZA_KEY_REF })
    expect(result).toMatchObject({
      channel: 'points', request_id: 'req-1', next_cursor: 'cursor-2', item_count: 1, empty_result: false,
      task_id: 'task-9', cost_note: '本次消耗 12 积分（通道：平台积分）；续页会再计一次',
    })
    expect(result.paging_notice).toContain('续页会再扣一次')
    expect(result.items).toEqual([{ note_id: 'n-1', title: '夏日', content_id: 'n-1' }])
  })

  it('states one billed call when the platform returns no price', async () => {
    const { service } = harness([success])
    const result = await service.call('media_search', 'dy', 'search', { platform: 'dy', keyword: '海边' }, undefined, signal)
    expect(result.channel).toBe('points')
    expect(result.cost_note).toContain('通道：平台积分')
    expect(result.cost_note).toContain('续页会再计一次')
  })

  it('routes awcoin traffic to the upstream gateway and labels the cost honestly', async () => {
    const { service, calls } = harness([success])
    const result = await service.call('media_search', 'wx', 'search', { platform: 'wx', keyword: '周报', type: 'account' }, 'awcoin', signal)
    expect(calls[0]).toMatchObject({ baseUrl: 'https://api.aipdd.work/v1', path: '/media/wx/search', body: { keyword: '周报', type: 'account' }, keyRef: 'AIPDD_API_KEY' })
    expect(result.cost_note).toBe('本次由上游按次扣费（通道：AIPDD 直连，平台不经手）；续页会再计一次')
    expect(result.endpoint).toBe('https://api.aipdd.work/v1/media/wx/search')
  })

  it('says an empty result still bills once', async () => {
    const { service } = harness([{ status: 200, body: { request_id: 'req-2', data: { items: [] } } }])
    const result = await service.call('media_search', 'xhs', 'search', { platform: 'xhs', keyword: '冷门词' }, undefined, signal)
    expect(result).toMatchObject({ item_count: 0, empty_result: true, next_cursor: '', paging_notice: '' })
    expect(result.cost_note).toContain('空结果同样计一次')
  })

  it('never re-sends a POST that the network dropped', async () => {
    const { service, calls } = harness([{ status: 200, body: {}, throwWith: new Error('socket hang up') }])
    await expect(service.call('media_post', 'xhs', 'detail', { platform: 'xhs', id: 'n-1' }, undefined, signal))
      .rejects.toThrow('socket hang up')
    expect(calls).toHaveLength(1)
    const dropped = service.recentCalls()[0]
    expect(dropped?.status).toBe('failed')
    expect(dropped?.note).toContain('不要直接重提')
  })

  it('surfaces a possible 502 charge and refuses to guess success', async () => {
    const { service, calls } = harness([{ status: 502, body: { error: { message: 'upstream failed', type: 'upstream_error', code: 'UPSTREAM', param: null } } }])
    const error = await service.call('media_comments', 'dy', 'comments', { platform: 'dy', id: '7123' }, undefined, signal)
      .then(() => null, (reason: unknown) => reason as Error)
    expect(calls).toHaveLength(1)
    expect(error?.message).toContain('HTTP 502')
    expect(error?.message).toContain('严禁自动重提')
    expect(error?.message).toContain('upstream failed · type=upstream_error')
    expect(service.recentCalls()[0]).toMatchObject({ status: 'failed', attempts: 1 })
  })

  it('discloses a single backoff re-send when the transport reports two attempts', async () => {
    const { service } = harness([{ status: 429, body: { error: { message: 'rate limited' } }, attempts: 2 }])
    const error = await service.call('media_search', 'xhs', 'search', { platform: 'xhs', keyword: '热点' }, undefined, signal)
      .then(() => null, (reason: unknown) => reason as Error)
    expect(error?.message).toContain('已按退避重提 1 次')
    expect(error?.message).toContain('上游限流')
  })

  it('reports a 402 without inventing a fallback channel', async () => {
    const { service, calls } = harness([{ status: 402, body: { error: { message: 'insufficient points' } } }])
    await expect(service.call('media_search', 'xhs', 'search', { platform: 'xhs', keyword: 'a' }, 'points', signal))
      .rejects.toThrow('余额不足')
    expect(calls).toHaveLength(1)
  })

  it('keeps the response data verbatim for a detail call', async () => {
    const { service } = harness([{ status: 200, body: { request_id: 'req-3', data: { title: '一篇公众号文章', content: { comment_id: 'c-9' } } } }])
    const result = await service.call('media_post', 'wx', 'detail', { platform: 'wx', url: 'https://mp.weixin.qq.com/s/abc' }, undefined, signal)
    expect(result.data).toEqual({ title: '一篇公众号文章', content: { comment_id: 'c-9' } })
    expect(result.items).toBeUndefined()
    expect(result.dialect.notices.join('')).toContain('只认 mp.weixin.qq.com')
  })

  it('never returns a plaintext key in the result, the call log or an error', async () => {
    const { service, calls } = harness([{ status: 500, body: { error: { message: 'internal gateway error' } } }])
    const error = await service.call('media_search', 'xhs', 'search', { platform: 'xhs', keyword: 'a' }, undefined, signal)
      .then(() => null, (reason: unknown) => reason as Error)
    expect(error?.message).toContain('HTTP 500')
    const dumped = `${JSON.stringify(calls)}${JSON.stringify(service.recentCalls())}${String(error?.message)}`
    expect(dumped).not.toContain(EK)
    expect(dumped).not.toContain(SK)
    expect(dumped).not.toContain('user-token')
    const status = await service.status(false)
    expect(JSON.stringify(status)).not.toContain(EK)
    expect(JSON.stringify(status)).not.toContain(SK)
    expect(JSON.stringify(status)).toContain('****')
  })

  it('hides the cost line when showCost is off', async () => {
    const { service } = harness([success], { showCost: false })
    const result = await service.call('media_search', 'xhs', 'search', { platform: 'xhs', keyword: 'a' }, undefined, signal)
    expect(result.cost_note).toBe('')
  })

  it('records every billed call with its channel for the settings panel', async () => {
    const { service } = harness([success, { status: 200, body: { request_id: 'req-4', data: { aweme_list: [{ aweme_id: '1' }, { aweme_id: '2' }] } } }])
    await service.call('media_search', 'xhs', 'search', { platform: 'xhs', keyword: 'a' }, undefined, signal)
    const paged = await service.call('media_account_posts', 'dy', 'account_list', { platform: 'dy', accountId: 'MS4w', cursor: 'c-1' }, 'awcoin', signal)
    expect(paged.item_count).toBe(2)
    const [latest] = service.recentCalls()
    expect(latest).toMatchObject({ tool: 'media_account_posts', channel: 'awcoin', status: 'success', paged: true, request_id: 'req-4' })
    expect(service.recentCalls()[1]).toMatchObject({ tool: 'media_search', status: 'success', paged: false })
  })
})

describe('settings writes', () => {
  it('writes the three settings into the merged entry namespace', async () => {
    const { service, mutations } = harness([success])
    await service.setSetting('billing', 'awcoin')
    await service.setSetting('enabled', false)
    await service.setSetting('showCost', false)
    expect(mutations).toEqual([
      ['awbotdsh-api-link', '[{"op":"set","path":["billing"],"value":"awcoin"}]'],
      ['awbotdsh-api-link', '[{"op":"set","path":["enabled"],"value":false}]'],
      ['awbotdsh-api-link', '[{"op":"set","path":["showCost"],"value":false}]'],
    ])
  })

  it('rejects an unknown key or an out-of-range value before writing', async () => {
    const { service, mutations } = harness([success])
    await expect(service.setSetting('channel', 'points')).rejects.toThrow('未知设置项')
    await expect(service.setSetting('billing', 'free')).rejects.toThrow('通道偏好只接受')
    await expect(service.setSetting('enabled', 'yes')).rejects.toThrow('enabled 只接受 true 或 false')
    expect(mutations).toHaveLength(0)
  })
})

describe('status report', () => {
  it('reports both channels with balances and never a key', async () => {
    const { service } = harness([success])
    const status = await service.status(false)
    expect(status).toMatchObject({ enabled: true, preference: 'points', resolved: 'points', showCost: true, catalogUrl: 'https://platform.test/api-plaza' })
    const [points, awcoin] = status.channels
    expect(points).toMatchObject({ available: true, baseUrl: 'https://platform.test/v1', masked: 'ek_****aaaa', balanceSource: '/api/public/awbotdsh/session' })
    expect(awcoin).toMatchObject({ available: true, keyConfigured: true, balance: 88, credentialRef: 'AIPDD_API_KEY' })
    expect(JSON.stringify(status)).not.toContain(EK)
  })

  it('degrades only the channel whose address is invalid, and still fails a real call', async () => {
    process.env.AWBOTDSH_MEDIA_AWCOIN_BASE_URL = 'ftp://nope.test'
    try {
      const { service } = harness([success])
      const status = await service.status(false)
      expect(status.channels[1]).toMatchObject({ available: false, baseUrl: '', reason: '地址配置无效' })
      expect(status.channels[0]?.available).toBe(true)
      await expect(service.call('media_search', 'wx', 'search', { platform: 'wx', keyword: '周报' }, 'awcoin', signal))
        .rejects.toThrow('不是合法的 http(s) 地址')
    } finally {
      delete process.env.AWBOTDSH_MEDIA_AWCOIN_BASE_URL
    }
  })

  it('keeps an unavailable points channel visible with its guidance', async () => {
    await writeFile(join(home, 'awbotdsh-media-api', 'plaza.json'), JSON.stringify({
      paired: true, enabled: false, baseUrl: '', reason: '平台已关闭 API 广场', keyConfigured: true, masked: 'ek_****aaaa', syncedAt: '',
    }), 'utf8')
    const { service } = harness([success])
    const status = await service.status(false)
    expect(status.channels[0]).toMatchObject({ available: false, reason: '平台已关闭 API 广场' })
    expect(status.channels[1]?.available).toBe(true)
  })
})

describe('discovered interfaces', () => {
  it('calls a platform-discovered interface on the catalog path through the same billing ledger', async () => {
    const { service, calls } = harness([{ status: 200, body: { organic_results: [{ title: 'a' }, { title: 'b' }] } }])
    const result = await service.callDiscovered(
      'media_api_google_search',
      { templateKey: 'google:search', method: 'GET', platform: 'google', operation: 'search', path: '/v1/google/search', name: 'Google', billingUnit: 'call', priceRmb: 0.1, unitPoints: 1 },
      { q: '周末徒步' },
      undefined,
      new AbortController().signal,
    )
    // 通道 baseUrl 已含 /v1，工具路径去掉网关前缀后直发。
    expect(calls[0]).toMatchObject({ path: '/google/search', body: { q: '周末徒步' } })
    expect(result).toMatchObject({ platform: 'google', item_count: 2, empty_result: false })
  })
})
