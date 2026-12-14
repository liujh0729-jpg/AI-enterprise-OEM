import { describe, expect, it, vi } from 'vitest'
import { ConnectionsClient, ConnectionsError } from '../../src/awb-marketing/connections.ts'
import { DataForSeoClient } from '../../src/awb-marketing/dataforseo.ts'
import { SerpApiClient, SerpApiError } from '../../src/awb-marketing/serp.ts'
import { WechatMpClient } from '../../src/awb-marketing/wechat.ts'
import { pushWechatCustomerService, pushWecom } from '../../src/awb-marketing/objection.ts'

/** 最小响应桩：统一出站出口只读 status/ok/headers/text。 */
function stub (status: number, body: string, contentType = 'application/json'): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? contentType : null },
    text: async () => body,
  } as unknown as Response
}

function json (payload: unknown, status = 200): Response {
  return stub(status, JSON.stringify(payload))
}

/** 永不返回、只在超时信号上失败，用来验证时限仍然生效。 */
function hanging () {
  return vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => { reject(new Error('aborted')) })
  }))
}

describe('marketing clients through the outbound net', () => {
  it('maps SerpAPI failures to the existing SERPAPI_* codes', async () => {
    const key = async () => 'sk-test'
    const unauthorized = new SerpApiClient({ resolveKey: key, fetchImpl: vi.fn<typeof fetch>(async () => json({ error: 'Invalid API key' }, 401)) })
    await expect(unauthorized.search('代运营')).rejects.toMatchObject({
      code: 'SERPAPI_401',
      message: 'Invalid API key',
      guidance: expect.stringContaining('SerpAPI Key 无效') as string,
    })

    const notJson = new SerpApiClient({ resolveKey: key, fetchImpl: vi.fn<typeof fetch>(async () => stub(200, '<html>gateway</html>')) })
    await expect(notJson.search('代运营')).rejects.toMatchObject({ code: 'SERPAPI_INVALID_RESPONSE' })

    const array = new SerpApiClient({ resolveKey: key, fetchImpl: vi.fn<typeof fetch>(async () => json([{ link: 'https://example.com' }])) })
    await expect(array.search('代运营')).rejects.toMatchObject({ code: 'SERPAPI_INVALID_RESPONSE' })

    const unreachable = new SerpApiClient({ resolveKey: key, fetchImpl: hanging(), timeoutMs: 10 })
    await expect(unreachable.search('代运营')).rejects.toMatchObject({ code: 'SERPAPI_UNREACHABLE' })
  })

  it('keeps SerpAPI payload parsing for successful searches', async () => {
    const client = new SerpApiClient({
      resolveKey: async () => 'sk-test',
      fetchImpl: vi.fn<typeof fetch>(async () => json({
        answer: '摘要',
        organic_results: [{ title: '官网', link: 'https://example.com', snippet: '公开资料' }],
      })),
    })
    await expect(client.search('代运营')).resolves.toEqual({
      answer: '摘要',
      sources: [{ title: '官网', url: 'https://example.com', snippet: '公开资料' }],
    })
  })

  it('refuses a private or plain-http SerpAPI endpoint without sending the key', async () => {
    for (const endpoint of ['http://serpapi.com/search.json', 'https://10.0.0.8/search.json']) {
      const fetchImpl = vi.fn<typeof fetch>(async () => json({}))
      const client = new SerpApiClient({ resolveKey: async () => 'sk-test', endpoint, fetchImpl })
      await expect(client.search('代运营')).rejects.toBeInstanceOf(SerpApiError)
      expect(fetchImpl).not.toHaveBeenCalled()
    }
  })

  it('maps DataForSEO failures to the existing DATAFORSEO_* codes', async () => {
    const credentials = { resolveLogin: async () => 'login', resolvePassword: async () => 'secret' }
    const unauthorized = new DataForSeoClient({
      ...credentials,
      fetchImpl: vi.fn<typeof fetch>(async () => json({ status_message: 'unauthorized' }, 401)),
    })
    await expect(unauthorized.keywordOverview(['seo'])).rejects.toMatchObject({
      code: 'DATAFORSEO_401',
      guidance: expect.stringContaining('凭据无效') as string,
    })

    const notJson = new DataForSeoClient({ ...credentials, fetchImpl: vi.fn<typeof fetch>(async () => stub(200, 'not json', 'text/plain')) })
    await expect(notJson.keywordOverview(['seo'])).rejects.toMatchObject({ code: 'DATAFORSEO_INVALID_RESPONSE' })

    const unreachable = new DataForSeoClient({ ...credentials, fetchImpl: hanging(), timeoutMs: 10 })
    await expect(unreachable.keywordOverview(['seo'])).rejects.toMatchObject({ code: 'DATAFORSEO_UNREACHABLE' })
  })

  it('parses DataForSEO keyword rows on success', async () => {
    const client = new DataForSeoClient({
      resolveLogin: async () => 'login',
      resolvePassword: async () => 'secret',
      fetchImpl: vi.fn<typeof fetch>(async () => json({
        tasks: [{ result: [{ keyword: 'seo', search_volume: 1200, cpc: 1.5, competition_index: 42 }] }],
      })),
    })
    await expect(client.keywordOverview(['seo'])).resolves.toEqual([
      { keyword: 'seo', volume: 1200, cpc: 1.5, difficulty: 42, intent: '' },
    ])
  })

  it('keeps WeChat errcode mapping and rejects non-JSON answers', async () => {
    const badCredential = new WechatMpClient({ fetchImpl: vi.fn<typeof fetch>(async () => json({ errcode: 40001, errmsg: 'invalid credential' })) })
    await expect(badCredential.accessToken('wx1', 'secret')).rejects.toMatchObject({
      code: 'WECHAT_40001',
      message: expect.stringContaining('invalid credential') as string,
      guidance: expect.stringContaining('AppID / AppSecret 无效') as string,
    })

    const ipBlocked = new WechatMpClient({ fetchImpl: vi.fn<typeof fetch>(async () => json({ errcode: 40164, errmsg: 'invalid ip' })) })
    await expect(ipBlocked.accessToken('wx1', 'secret')).rejects.toMatchObject({
      code: 'WECHAT_40164',
      guidance: expect.stringContaining('IP 白名单') as string,
    })

    const notJson = new WechatMpClient({ fetchImpl: vi.fn<typeof fetch>(async () => stub(200, '<html>gateway</html>')) })
    await expect(notJson.accessToken('wx1', 'secret')).rejects.toMatchObject({ code: 'WECHAT_INVALID_RESPONSE' })

    const httpError = new WechatMpClient({ fetchImpl: vi.fn<typeof fetch>(async () => stub(502, 'bad gateway', 'text/plain')) })
    await expect(httpError.accessToken('wx1', 'secret')).rejects.toMatchObject({ code: 'WECHAT_INVALID_RESPONSE' })

    const unreachable = new WechatMpClient({ fetchImpl: hanging(), timeoutMs: 10 })
    await expect(unreachable.accessToken('wx1', 'secret')).rejects.toMatchObject({ code: 'WECHAT_UNREACHABLE' })
  })

  it('keeps AIworkin status mapping and refuses non-https base URLs', async () => {
    const forbidden = new ConnectionsClient({
      resolveKey: async () => 'key',
      fetchImpl: vi.fn<typeof fetch>(async () => json({ message: 'no permission' }, 403)),
    })
    await expect(forbidden.locations()).rejects.toMatchObject({
      code: 'AIWORKIN_403',
      message: expect.stringContaining('拒绝访问') as string,
      guidance: expect.stringContaining('AIPDD API Key') as string,
    })

    const businessError = new ConnectionsClient({
      resolveKey: async () => 'key',
      fetchImpl: vi.fn<typeof fetch>(async () => json({ code: 40021, message: '筛选条件不支持' })),
    })
    await expect(businessError.locations()).rejects.toMatchObject({ code: 'AIWORKIN_40021', message: '筛选条件不支持' })

    const notJson = new ConnectionsClient({
      resolveKey: async () => 'key',
      fetchImpl: vi.fn<typeof fetch>(async () => stub(200, '<html>gateway</html>')),
    })
    await expect(notJson.locations()).rejects.toMatchObject({ code: 'AIWORKIN_INVALID_RESPONSE' })

    const fetchImpl = vi.fn<typeof fetch>(async () => json([]))
    const insecure = new ConnectionsClient({
      resolveKey: async () => 'key',
      baseUrl: () => 'http://127.0.0.1:8080',
      fetchImpl,
    })
    let failure: unknown
    try {
      await insecure.locations()
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(ConnectionsError)
    expect(failure).toMatchObject({ code: 'AIWORKIN_BASE_URL_INVALID' })
    expect(fetchImpl).not.toHaveBeenCalled()

    const unreachable = new ConnectionsClient({ resolveKey: async () => 'key', fetchImpl: hanging(), timeoutMs: 10 })
    await expect(unreachable.locations()).rejects.toMatchObject({ code: 'AIWORKIN_UNREACHABLE' })
  })

  it('keeps unwrapping the AIworkin envelope on success', async () => {
    const client = new ConnectionsClient({
      resolveKey: async () => 'key',
      fetchImpl: vi.fn<typeof fetch>(async () => json({
        code: 0,
        data: [{ value: '浙江', label: '浙江', children: [{ value: '杭州', label: '杭州' }] }],
      })),
    })
    await expect(client.locations()).resolves.toEqual([
      { value: '浙江', label: '浙江', children: [{ value: '杭州', label: '杭州' }] },
    ])
  })

  it('keeps push ok/note semantics for WeCom and WeChat customer service', async () => {
    const webhook = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc'
    const accepted = await pushWecom(webhook, '标题', '正文', vi.fn<typeof fetch>(async () => json({ errcode: 0 })))
    expect(accepted).toEqual({ ok: true, note: '已推送到企业微信群' })

    const rejectedByUpstream = await pushWecom(webhook, '标题', '正文', vi.fn<typeof fetch>(async () => json({ errcode: 93000, errmsg: 'invalid webhook url' })))
    expect(rejectedByUpstream.ok).toBe(false)
    expect(rejectedByUpstream.note).toContain('invalid webhook url')

    const httpFailure = await pushWecom(webhook, '标题', '正文', vi.fn<typeof fetch>(async () => json({ errcode: 45009, errmsg: 'api freq out of limit' }, 500)))
    expect(httpFailure).toMatchObject({ ok: false, note: expect.stringContaining('api freq out of limit') as string })

    const nonJson = await pushWecom(webhook, '标题', '正文', vi.fn<typeof fetch>(async () => stub(200, '<html>gateway</html>')))
    expect(nonJson.ok).toBe(false)
    expect(nonJson.note).toContain('非 JSON')

    const customerOk = await pushWechatCustomerService('token', 'openid', '正文', vi.fn<typeof fetch>(async () => json({ errcode: 0 })))
    expect(customerOk).toEqual({ ok: true, note: '已通过公众号客服消息发送' })

    const outsideWindow = await pushWechatCustomerService('token', 'openid', '正文', vi.fn<typeof fetch>(async () => json({ errcode: 45015, errmsg: 'response out of time limit' })))
    expect(outsideWindow.ok).toBe(false)
    expect(outsideWindow.note).toContain('48 小时')
  })

  it('never falls back to the global fetch when a client is given one', async () => {
    const globalFetch = vi.fn()
    vi.stubGlobal('fetch', globalFetch)
    try {
      const client = new SerpApiClient({
        resolveKey: async () => 'sk-test',
        fetchImpl: vi.fn<typeof fetch>(async () => json({ answer: 'A', organic_results: [] })),
      })
      await client.search('代运营')
      expect(globalFetch).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
