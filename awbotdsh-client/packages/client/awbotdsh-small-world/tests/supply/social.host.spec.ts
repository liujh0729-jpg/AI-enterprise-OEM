import { describe, expect, it, vi } from 'vitest'
import { socialPlatformOf, socialProfile } from '../../src/supply/social.ts'

const bridge = (reply: unknown) => ({ call: vi.fn(async () => reply) })

describe('supply social profile', () => {
  it('maps platform keys and labels', () => {
    expect(socialPlatformOf('xhs')).toBe('xhs')
    expect(socialPlatformOf('小红书')).toBe('xhs')
    expect(socialPlatformOf('Douyin')).toBe('dy')
    expect(socialPlatformOf('weixin')).toBe('wx')
    expect(socialPlatformOf('weibo')).toBeNull()
  })

  it('summarizes an explicitly provided account without guessing identity', async () => {
    const api = bridge({
      items: [
        { note_id: 'n1', note_card: { title: '案例一', publish_time: 1_700_000_000, interact_info: { liked_count: '1.2万', comment_count: 4 } } },
        { title: '案例二', liked_count: 6 },
      ],
      cost_note: '本次消耗 1 积分',
    })
    const result = await socialProfile(api, { platform: 'xhs', accountId: 'u1' })
    expect(result).toMatchObject({
      platform: 'xhs',
      platformLabel: '小红书',
      accountId: 'u1',
      profileUrl: 'https://www.xiaohongshu.com/user/profile/u1',
      posts: 2,
      totalLikes: 12_006,
      totalComments: 4,
      warning: '',
    })
    expect(result.samples).toEqual(['案例一', '案例二'])
    expect(result.costNote).toContain('积分')
    expect(api.call).toHaveBeenCalledWith('media_account_posts', 'xhs', 'account_list', { account_id: 'u1' }, undefined, expect.any(AbortSignal))
  })

  it('warns instead of inventing activity for empty replies', async () => {
    const result = await socialProfile(bridge({ items: [] }), { platform: 'dy', accountId: 's1' })
    expect(result).toMatchObject({ posts: 0, totalLikes: 0, warning: expect.stringContaining('未编造') as string })
    expect(result.profileUrl).toBe('https://www.douyin.com/user/s1')
  })

  it('requires a platform, an explicit account id and the media plugin', async () => {
    await expect(socialProfile(undefined, { platform: 'xhs', accountId: 'u1' })).rejects.toThrow('媒体接口不可用')
    await expect(socialProfile(bridge({}), { platform: 'weibo', accountId: 'u1' })).rejects.toThrow('xhs / dy / wx')
    await expect(socialProfile(bridge({}), { platform: 'xhs', accountId: '  ' })).rejects.toThrow('账号 ID')
  })
})
