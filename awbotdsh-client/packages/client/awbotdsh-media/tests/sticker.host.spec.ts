import { describe, expect, it } from 'vitest'
import { planCommentStickers, renderStickerHtml, revealEmojiPlan } from '../src/pipeline/sticker.ts'

describe('评论贴纸规划', () => {
  const comments = [{ text: '第一条', likes: 10 }, { text: '第二条', likes: 500 }, { text: '第三条', likes: 2000 }]

  it('按错峰依次出现，左右交替', () => {
    const plan = planCommentStickers(comments, { startSec: 1, staggerSec: 0.5 })
    expect(plan.map(item => item.enterSec)).toEqual([1, 1.5, 2])
    expect(plan.map(item => item.lane)).toEqual([0, 1, 0])
  })

  it('点赞越多缩放越大（对数）', () => {
    const plan = planCommentStickers(comments)
    expect(plan[2]!.scale).toBeGreaterThan(plan[1]!.scale)
    expect(plan[1]!.scale).toBeGreaterThan(plan[0]!.scale)
    expect(plan[0]!.scale).toBeGreaterThanOrEqual(0.85)
    expect(plan[2]!.scale).toBeLessThanOrEqual(1.3)
  })

  it('同屏超过上限时最早的被顶掉', () => {
    const plan = planCommentStickers(
      Array.from({ length: 6 }, (_, index) => ({ text: `c${index}` })),
      { staggerSec: 1, maxVisible: 3, holdSec: 100 },
    )
    expect(plan[0]!.exitSec).toBeLessThan(plan[0]!.enterSec + 100)
    expect(plan[5]!.exitSec - plan[5]!.enterSec).toBeCloseTo(100, 5)
  })

  it('作者缺省与默认值', () => {
    const plan = planCommentStickers([{ text: 'x' }])
    expect(plan[0]).toMatchObject({ author: '观众', likes: 0 })
  })
})

describe('表情揭示', () => {
  it('按时间排序、循环取表情、重复时刻只留一次', () => {
    const plan = revealEmojiPlan({ cues: [3, 1, 1, 2], emojis: ['😀', '🔥'] })
    expect(plan.map(item => item.at)).toEqual([1, 2, 3])
    expect(plan.map(item => item.emoji)).toEqual(['😀', '🔥', '😀'])
  })

  it('空表情池返回空数组', () => {
    expect(revealEmojiPlan({ cues: [1], emojis: [] })).toEqual([])
  })
})

describe('贴纸 HTML', () => {
  it('转义用户文本，脚本无法注入', () => {
    const html = renderStickerHtml(planCommentStickers([{ text: '<script>alert(1)</script>', author: '<b>x</b>' }]))
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('&lt;b&gt;')
  })

  it('深浅主题使用不同底色', () => {
    const sticker = planCommentStickers([{ text: 'hi' }])
    expect(renderStickerHtml(sticker, { width: 1080, height: 1920, theme: 'dark' })).toContain('rgba(28,27,34')
    expect(renderStickerHtml(sticker, { width: 1080, height: 1920, theme: 'light' })).toContain('rgba(255,255,255')
  })

  it('每个贴纸都写进 HTML，画布尺寸进入样式', () => {
    const html = renderStickerHtml(planCommentStickers([{ text: 'A' }, { text: 'B' }]), { width: 720, height: 1280 })
    expect(html.match(/class="sticker"/g)).toHaveLength(2)
    expect(html).toContain('width:720px;height:1280px')
  })
})
