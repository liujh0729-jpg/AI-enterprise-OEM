import { describe, expect, it } from 'vitest'
import {
  accountActivity,
  accountCandidates,
  accountProfileUrl,
  extractMetrics,
  mediaCodeOf,
  mediaDistributionCodes,
  pickNumber,
  voiceSummary,
} from '../../src/awb-marketing/media-bridge.ts'

describe('marketing media bridge', () => {
  it('maps only the covered distribution platforms', () => {
    expect(mediaCodeOf('xiaohongshu')).toBe('xhs')
    expect(mediaCodeOf('Douyin')).toBe('dy')
    expect(mediaCodeOf('weixin')).toBe('wx')
    expect(mediaCodeOf('weibo')).toBeNull()
    expect(mediaDistributionCodes()).toEqual(['xiaohongshu', 'douyin', 'weixin'])
  })

  it('extracts metrics from detail data and nested stats', () => {
    expect(extractMetrics({ data: { liked_count: '1.2万', comment_count: 8, view_count: 300 } }))
      .toEqual({ views: 300, likes: 12_000, comments: 8, shares: null })
    expect(extractMetrics({ interact_info: { liked_count: 5 }, read_num: 100 }))
      .toMatchObject({ likes: 5, views: 100 })
    expect(extractMetrics(null)).toEqual({ views: null, likes: null, comments: null, shares: null })
    expect(pickNumber({ a: { b: { c: 1 } } }, ['c'], 1)).toBeNull()
  })

  it('derives account candidates with profile links and dedupes', () => {
    const rows = accountCandidates({
      items: [
        { note_id: 'n1', user: { user_id: 'u1', nickname: '小A' }, title: '笔记一' },
        { note_id: 'n2', user: { user_id: 'u1', nickname: '小A' } },
        { note_id: 'n3' },
      ],
    }, 'xhs', 5)
    expect(rows).toEqual([{
      platform: 'xhs',
      platformLabel: '小红书',
      accountId: 'u1',
      name: '小A',
      profileUrl: 'https://www.xiaohongshu.com/user/profile/u1',
      sampleTitle: '笔记一',
    }])
    expect(accountCandidates({ data: { articles: [{ username: 'gh_1', nickname: '品牌号' }] } }, 'wx', 5)[0])
      .toMatchObject({ accountId: 'gh_1', profileUrl: '' })
    expect(accountCandidates({ items: 'nope' as never }, 'dy', 5)).toEqual([])
  })

  it('builds profile URLs only where a stable public page exists', () => {
    expect(accountProfileUrl('xhs', 'u1')).toBe('https://www.xiaohongshu.com/user/profile/u1')
    expect(accountProfileUrl('dy', 's1')).toBe('https://www.douyin.com/user/s1')
    expect(accountProfileUrl('wx', 'gh_1')).toBe('')
    expect(accountProfileUrl('wx', '')).toBe('')
  })

  it('summarizes brand voice across search results', () => {
    const summary = voiceSummary({
      items: [
        { note_id: 'n1', title: '品牌口碑一', liked_count: 10, comment_count: 2, view_count: 100 },
        { note_id: 'n2', title: '品牌口碑二', liked_count: '1.2万', comment_count: 3 },
      ],
    }, 'xhs', 1)
    expect(summary).toMatchObject({ posts: 2, totalLikes: 12_010, totalComments: 5, totalViews: 100 })
    expect(summary.top).toHaveLength(1)
    expect(summary.top[0]).toMatchObject({ title: '品牌口碑二', url: 'https://www.xiaohongshu.com/explore/n2', likes: 12_000 })
  })

  it('summarizes account posts for verification', () => {
    const result = accountActivity({
      items: [
        { title: '作品一', publish_time: 1_700_000_000, liked_count: 5, comment_count: 2 },
        { title: '作品二', publish_time: 1_700_100_000, digg_count: '1.2万', comments_count: 3 },
      ],
      cost_note: '本次消耗 1 积分',
    }, 10)
    expect(result).toMatchObject({ posts: 2, totalLikes: 12_005, totalComments: 5, samples: ['作品一', '作品二'] })
    expect(result.latestAt).toBe(new Date(1_700_100_000_000).toISOString())
    expect(result.costNote).toContain('积分')
    expect(result.warning).toBe('')
    const empty = accountActivity({ items: [] })
    expect(empty.posts).toBe(0)
    expect(empty.warning).toContain('未编造')
  })
})
