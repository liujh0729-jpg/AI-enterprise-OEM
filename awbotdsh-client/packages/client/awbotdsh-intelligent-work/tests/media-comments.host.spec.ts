import { describe, expect, it, vi } from 'vitest'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolExecutionToken, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { analyzeComments, commentSignalTools } from '../src/media-comments.ts'
import { InsightService } from '../src/service.ts'

function runContext(signal: AbortSignal): ToolRunContext {
  return {
    callId: 'call-media-comments' as ToolCallId,
    rootCallId: 'call-media-comments' as ToolCallId,
    name: 'media_comments',
    arguments: {},
    signal,
    token: Symbol('media-comments') as ToolExecutionToken,
    deferContext() {},
    concludeTurn() {},
  }
}

/** 本用例断言里实际读取的评论分析返回字段。 */
interface CommentsResult {
  platform: string
  total: number
  costNote: string
  notices: string[]
}

/** 原型替身：只声明本规格注入的 ctx 读取面与被调方法，Object.create 的返回在此收敛一次。 */
interface StubbedService {
  ctx: { get(name: string): unknown }
  analyzeComments(input: {
    platform: unknown
    id?: unknown
    url?: unknown
    cursor?: unknown
    signal?: AbortSignal
  }): Promise<CommentsResult>
}

function stubService(get: (name: string) => unknown): StubbedService {
  const service = Object.create(InsightService.prototype) as StubbedService
  service.ctx = { get }
  return service
}

describe('comment signal analysis', () => {
  it('counts demand words, questions and sorts top comments by likes', () => {
    const result = analyzeComments({
      items: [
        { text: '求链接，多少钱？', liked_count: '1.2万' },
        { text: '这个颜色很好看', likes: 3 },
        { content: '适合干皮吗', comment_count: 0 },
      ],
    })
    expect(result.total).toBe(3)
    expect(result.withDemand).toBe(2)
    expect(result.questions).toBe(2)
    expect(result.demandRate).toBeCloseTo(66.7, 1)
    expect(result.demandKeywords[0]).toMatchObject({ word: '求链接', count: 1 })
    expect(result.top[0]).toMatchObject({ text: '求链接，多少钱？', likes: 12_000 })
    expect(result.notices.join('')).toContain('精选评论')
  })

  it('returns zeroed statistics for empty or malformed replies', () => {
    expect(analyzeComments(null)).toMatchObject({ total: 0, withDemand: 0, demandRate: 0, top: [] })
    expect(analyzeComments({ items: 'nope' })).toMatchObject({ total: 0 })
  })
})

describe('comment signal tool and service', () => {
  const bridge = (reply: unknown) => ({ call: vi.fn(async () => reply) })

  it('routes the tool through the service', async () => {
    const analyze = vi.fn(async (_input: {
      platform: unknown
      id?: unknown
      url?: unknown
      cursor?: unknown
      signal?: AbortSignal
    }) => ({ total: 1 }))
    const tool = commentSignalTools({ analyzeComments: analyze })[0]!
    const output = await tool.execute({ platform: 'dy', id: 'a1' }, runContext(new AbortController().signal))
    // vitest 的 expect.any 返回 any 标记，收敛成断言目标的参数类型后再进入对象字面量。
    const signalMatcher = expect.any(AbortSignal) as AbortSignal
    expect(analyze).toHaveBeenCalledWith({ platform: 'dy', id: 'a1', url: undefined, cursor: undefined, signal: signalMatcher })
    expect(output).toEqual({ total: 1 })
  })

  it('calls media_comments with id/url/cursor and merges dialect notices', async () => {
    const api = bridge({
      items: [{ text: '求同款', liked_count: 2 }],
      cost_note: '本次消耗 1 积分',
      dialect: { notices: ['抖音评论只认 aweme_id'] },
    })
    const service = stubService(() => api)
    const result = await service.analyzeComments({ platform: '抖音', id: 'a1', cursor: 'c1', signal: new AbortController().signal })
    expect(api.call).toHaveBeenCalledWith('media_comments', 'dy', 'comments', { id: 'a1', cursor: 'c1' }, undefined, expect.any(AbortSignal))
    expect(result).toMatchObject({ platform: 'dy', total: 1, costNote: '本次消耗 1 积分' })
    expect(result.notices.join('')).toContain('aweme_id')
  })

  it('rejects missing capability, platform, or locator', async () => {
    const withBridge = (reply: unknown): StubbedService => stubService(() => bridge(reply))
    const missing = stubService(() => undefined)
    await expect(missing.analyzeComments({ platform: 'xhs', id: 'n1' })).rejects.toThrow('媒体接口不可用')
    await expect(withBridge({ items: [] }).analyzeComments({ platform: 'weibo', id: 'n1' })).rejects.toThrow('xhs / dy / wx')
    await expect(withBridge({ items: [] }).analyzeComments({ platform: 'xhs' })).rejects.toThrow('id 或 url')
  })
})
