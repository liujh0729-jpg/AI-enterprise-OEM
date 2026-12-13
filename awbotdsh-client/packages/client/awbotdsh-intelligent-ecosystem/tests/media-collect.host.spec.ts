import { describe, expect, it } from 'vitest'
import {
  collectFromMedia,
  mediaContentUrl,
  mediaItemToContent,
  mediaPlatformOf,
  pickMetric,
  type MediaApiBridge,
} from '../src/media-collect.ts'

describe('media platform mapping', () => {
  it('maps the three covered platforms from keys and Chinese labels', () => {
    expect(mediaPlatformOf('xiaohongshu')).toBe('xhs')
    expect(mediaPlatformOf('小红书')).toBe('xhs')
    expect(mediaPlatformOf(' Douyin ')).toBe('dy')
    expect(mediaPlatformOf('weixin')).toBe('wx')
    expect(mediaPlatformOf('公众号')).toBe('wx')
    expect(mediaPlatformOf('weibo')).toBeNull()
    expect(mediaPlatformOf('')).toBeNull()
  })

  it('builds content URLs only for platforms that have one', () => {
    expect(mediaContentUrl('xhs', 'abc')).toBe('https://www.xiaohongshu.com/explore/abc')
    expect(mediaContentUrl('dy', '123')).toBe('https://www.douyin.com/video/123')
    expect(mediaContentUrl('wx', 'abc')).toBe('')
    expect(mediaContentUrl('xhs', '')).toBe('')
  })
})

describe('metric extraction', () => {
  it('finds numbers at top level and nested objects', () => {
    expect(pickMetric({ liked_count: 12 }, ['liked_count'])).toBe(12)
    expect(pickMetric({ interact_info: { liked_count: '1.2万' } }, ['liked_count'])).toBe(12_000)
    expect(pickMetric({ a: { b: { c: { like_count: 3 } } } }, ['like_count'])).toBe(3)
    expect(pickMetric({ like_count: -1 }, ['like_count'])).toBeNull()
    expect(pickMetric(null, ['like_count'])).toBeNull()
    expect(pickMetric({ like_count: '很多' }, ['like_count'])).toBeNull()
    expect(pickMetric({ a: { b: { c: { d: { like_count: 3 } } } } }, ['like_count'], 1)).toBeNull()
  })
})

describe('media item normalization', () => {
  it('flattens nested cards and keeps engagement values', () => {
    const row = mediaItemToContent({
      note_id: 'n-1',
      note_card: {
        display_title: '秋冬护肤步骤',
        user: { nickname: '小A' },
        interact_info: { liked_count: '1.2万', comment_count: 8, collected_count: 30 },
      },
      create_time: 1_700_000_000,
    }, 'xhs', 'xiaohongshu')
    expect(row).toMatchObject({
      title: '秋冬护肤步骤',
      url: 'https://www.xiaohongshu.com/explore/n-1',
      platform: 'xiaohongshu',
      author: '小A',
      likes: 12_000,
      comments: 8,
    })
    expect(row?.publishedAt).not.toBe('')
  })

  it('returns null when neither title nor url can be derived', () => {
    expect(mediaItemToContent({}, 'xhs', 'xiaohongshu')).toBeNull()
  })
})

describe('collectFromMedia', () => {
  const api = (reply: unknown): MediaApiBridge & { calls: unknown[][] } => {
    const calls: unknown[][] = []
    return {
      calls,
      call: async (...args: unknown[]) => {
        calls.push(args)
        return reply
      },
    }
  }

  it('caps rows and passes the platform code to media_search', async () => {
    const bridge = api({ items: [{ title: 'A', url: 'https://x/1' }, { title: 'B', url: 'https://x/2' }] })
    const rows = await collectFromMedia(bridge, { platform: '公众号', keyword: ' 品牌 ', limit: 1 })
    expect(rows).toHaveLength(1)
    expect(bridge.calls[0]?.[0]).toBe('media_search')
    expect(bridge.calls[0]?.[1]).toBe('wx')
    expect(bridge.calls[0]?.[3]).toEqual({ keyword: '品牌' })
  })

  it('returns an empty list for unsupported platforms, blank keywords, or malformed replies', async () => {
    expect(await collectFromMedia(api({ items: [] }), { platform: 'weibo', keyword: 'x' })).toEqual([])
    expect(await collectFromMedia(api({ items: [] }), { platform: 'xhs', keyword: '  ' })).toEqual([])
    expect(await collectFromMedia(api(null), { platform: 'xhs', keyword: '护肤' })).toEqual([])
    expect(await collectFromMedia(api({ items: 'nope' }), { platform: 'xhs', keyword: '护肤' })).toEqual([])
  })
})
