import { describe, expect, it, vi } from 'vitest'
import { mediaPlatformOf, researchMedia } from '../src/media/media-research.ts'

const bridge = (reply: unknown) => ({ call: vi.fn(async () => reply) })

describe('drama media research', () => {
  it('maps platform keys and labels', () => {
    expect(mediaPlatformOf('xhs')).toBe('xhs')
    expect(mediaPlatformOf('小红书')).toBe('xhs')
    expect(mediaPlatformOf('Douyin')).toBe('dy')
    expect(mediaPlatformOf('weixin')).toBe('wx')
    expect(mediaPlatformOf('bilibili')).toBeNull()
  })

  it('normalizes search items with metrics and fallback URLs', async () => {
    const api = bridge({
      items: [
        { note_id: 'n1', note_card: { display_title: '婆媳短剧爆款', user: { nickname: '编剧A' }, interact_info: { liked_count: '1.2万', comment_count: 30 } } },
        { title: '无链接条目' },
      ],
      cost_note: '本次消耗 1 积分',
    })
    const result = await researchMedia(api, { platform: 'xhs', keyword: '短剧', maxResults: 5 })
    expect(result.items).toHaveLength(2)
    expect(result.items[0]).toMatchObject({
      title: '婆媳短剧爆款',
      author: '编剧A',
      url: 'https://www.xiaohongshu.com/explore/n1',
      likes: 12_000,
      comments: 30,
      contentId: 'n1',
    })
    expect(result.costNote).toContain('积分')
    expect(result.notices.join('')).toContain('按次计费')
    expect(api.call).toHaveBeenCalledWith('media_search', 'xhs', 'search', { keyword: '短剧' }, undefined, expect.any(AbortSignal))
  })

  it('caps rows and passes the billing override', async () => {
    const api = bridge({ items: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] })
    const result = await researchMedia(api, { platform: 'dy', keyword: '反转', maxResults: 2, billing: 'awcoin' })
    expect(result.items).toHaveLength(2)
    expect(api.call).toHaveBeenCalledWith('media_search', 'dy', 'search', { keyword: '反转' }, 'awcoin', expect.any(AbortSignal))
  })

  it('rejects bad input and explains a missing media plugin', async () => {
    await expect(researchMedia(undefined, { platform: 'xhs', keyword: '短剧' })).rejects.toThrow('媒体接口不可用')
    await expect(researchMedia(bridge({ items: [] }), { platform: 'weibo', keyword: '短剧' })).rejects.toThrow('xhs / dy / wx')
    await expect(researchMedia(bridge({ items: [] }), { platform: 'xhs', keyword: '  ' })).rejects.toThrow('关键词')
  })

  it('returns an empty list with cost when the upstream has no items', async () => {
    const result = await researchMedia(bridge({ items: [], cost_note: '空结果同样计一次' }), { platform: 'wx', keyword: '短剧' })
    expect(result.items).toEqual([])
    expect(result.costNote).toContain('空结果')
  })
})
