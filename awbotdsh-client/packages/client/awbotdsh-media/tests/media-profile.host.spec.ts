import { describe, expect, it } from 'vitest'
import { canvasFor, MEDIA_PROFILES, mediaProfile, mediaProfileIds, profileIssues } from '../src/pipeline/media-profile.ts'

describe('平台成片规格', () => {
  it('内置常见平台且竖屏平台是 9:16', () => {
    expect(mediaProfileIds()).toEqual(expect.arrayContaining(['douyin', 'xiaohongshu', 'shorts', 'bilibili']))
    expect(mediaProfile('douyin')).toMatchObject({ width: 1080, height: 1920, aspectRatio: '9:16' })
    expect(mediaProfile(' BILIBILI ').aspectRatio).toBe('16:9')
  })

  it('未知平台明确报错并列出可用项', () => {
    expect(() => mediaProfile('tiktok')).toThrow(/未知平台.*douyin/u)
  })

  it('超出时长与大小上限时给出中文问题', () => {
    const issues = profileIssues(MEDIA_PROFILES.shorts!, { durationSec: 240, sizeMb: 10 })
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain('180 秒')
    expect(profileIssues(MEDIA_PROFILES.bilibili!, { durationSec: 60, sizeMb: 9000 })[0]).toContain('8192 MB')
    expect(profileIssues(MEDIA_PROFILES.douyin!, { durationSec: 60, sizeMb: 10 })).toEqual([])
  })
})

describe('画布尺寸', () => {
  it('横屏固定长边为宽，竖屏固定长边为高', () => {
    expect(canvasFor('16:9', 1920)).toEqual({ width: 1920, height: 1080 })
    expect(canvasFor('9:16', 1920)).toEqual({ width: 1080, height: 1920 })
  })

  it('短边取偶数，满足 H.264 要求', () => {
    const canvas = canvasFor('4:5', 1080)
    expect(canvas.width % 2).toBe(0)
    expect(canvas.height % 2).toBe(0)
  })

  it('非法比例报错', () => {
    expect(() => canvasFor('x:y' as never)).toThrow(/无效比例/u)
  })
})
