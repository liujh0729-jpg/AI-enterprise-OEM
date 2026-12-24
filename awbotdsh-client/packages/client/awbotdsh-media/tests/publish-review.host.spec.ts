import { describe, expect, it } from 'vitest'
import { reviewPublish } from '../src/pipeline/publish-review.js'
import { parseLayoutLines } from '../src/toolbox/impl/publish-review.js'

describe('发布前检查', () => {
  it('超长文案报字数错误，含利益诱导报合规错误', () => {
    const result = reviewPublish({
      script: '评论区扣 1 就送你一台手机，' + repeated(1000),
      targetSeconds: 10, orientation: 'vertical', lines: [], shotDurations: [],
    })
    expect(result.passed).toBe(false)
    expect(result.issues.some(issue => issue.area === '字数' && issue.severity === 'error')).toBe(true)
    expect(result.issues.some(issue => issue.area === '合规')).toBe(true)
  })

  it('短文案在预算内、带 AI 标识且无诱导时通过', () => {
    const result = reviewPublish({
      script: '今天我们用三步把一段杂乱的口播剪成一条能发的短视频。',
      targetSeconds: 30, orientation: 'vertical',
      lines: [{ text: '标题', fontSize: 72 }, { text: '副标题', fontSize: 36 }],
      shotDurations: [5],
      aiLabel: { enabled: true, mode: 'overlay', durationSec: 3, text: 'AI 辅助生成' },
    })
    expect(result.passed).toBe(true)
    expect(result.issues.some(issue => issue.area === '分镜')).toBe(true)
  })

  it('未配置 AI 标识或含私域导流时报合规错误', () => {
    const noLabel = reviewPublish({ script: '正常文案。', targetSeconds: 30, orientation: 'vertical', lines: [], shotDurations: [] })
    expect(noLabel.passed).toBe(false)
    expect(noLabel.issues.some(issue => issue.message.includes('AI 标识'))).toBe(true)
    const leak = reviewPublish({
      script: '加我微信 abcdef123 领取。', targetSeconds: 30, orientation: 'vertical', lines: [], shotDurations: [],
      aiLabel: { enabled: true, mode: 'overlay', durationSec: 3, text: 'AI 辅助生成' },
    })
    expect(leak.issues.some(issue => issue.message.includes('私域导流'))).toBe(true)
  })

  it('版式：超宽行、孤字与字号过多会被提示', () => {
    const result = reviewPublish({
      script: '正常文案。',
      targetSeconds: 30, orientation: 'vertical',
      lines: [
        { text: '这一行非常非常长，长到一定超过竖屏的安全区宽度，因为中文字符每个都很宽', fontSize: 64 },
        { text: '多字号', fontSize: 8 },
        { text: '一', fontSize: 64 },
      ],
      shotDurations: [],
    })
    const layout = result.issues.filter(issue => issue.area === '版式')
    expect(layout.some(issue => issue.message.includes('行宽'))).toBe(true)
    expect(layout.some(issue => issue.message.includes('孤字'))).toBe(true)
  })

  it('给题材时返回风格建议', () => {
    const result = reviewPublish({ script: '教程内容。', targetSeconds: 30, orientation: 'vertical', lines: [], shotDurations: [], topic: 'tutorial' })
    expect(result.style?.topic).toBeTruthy()
  })

  it('版面行解析：字号|文案 与纯文案', () => {
    expect(parseLayoutLines('72|标题\n纯文本')).toEqual([{ fontSize: 72, text: '标题' }, { fontSize: 48, text: '纯文本' }])
  })
})

function repeated(count: number): string {
  return '这是一段用来测试字数预算的普通口播文案。'.repeat(Math.ceil(count / 20)).slice(0, count)
}
