import { describe, expect, it } from 'vitest'
import { alignBeats, assertSpeakable, cleanForTts, estimateSpeechSeconds, MIN_SPEAKABLE_CHARS, splitSentences } from '../src/pipeline/tts-prep.js'

describe('TTS 文案清洗', () => {
  it('去掉标签、Markdown、链接与装饰符号并计数', () => {
    const result = cleanForTts('今天聊 #话题 **重点** 看这个 https://example.com 内容 | 真的很好')
    expect(result.text).not.toContain('#话题')
    expect(result.text).not.toContain('**')
    expect(result.text).not.toContain('https://')
    expect(result.text).not.toContain('|')
    expect(result.removed['话题标签']).toBe(1)
    expect(result.removed['URL']).toBe(1)
  })

  it('清洗后过短时明确报错', () => {
    const result = cleanForTts('#话题 #另一个')
    expect([...result.text].length).toBeLessThan(MIN_SPEAKABLE_CHARS)
    expect(() => assertSpeakable(result)).toThrow(/过短/u)
    expect(assertSpeakable(cleanForTts('这是一段足够长、可以正常朗读的中文口播文案内容。'))).toContain('口播')
  })
})

describe('时长对齐', () => {
  it('按实际时长线性重排分镜边界', () => {
    const result = alignBeats([5, 10, 20], 24)
    expect(result.beats).toEqual([6, 12, 24])
    expect(result.driftSec).toBe(4)
    expect(result.needsRework).toBe(true)
  })

  it('小偏差不要求返工', () => {
    const result = alignBeats([5, 10, 20], 20.5)
    expect(result.needsRework).toBe(false)
  })

  it('非法输入原样返回', () => {
    expect(alignBeats([5, 10], 0)).toEqual({ beats: [5, 10], driftSec: 0, needsRework: false })
  })

  it('估算时长与切句', () => {
    expect(estimateSpeechSeconds('一'.repeat(48))).toBeCloseTo(10)
    expect(splitSentences('第一句。第二句！', 80)).toEqual(['第一句。', '第二句！'])
    const long = '字'.repeat(200)
    expect(splitSentences(long, 80).every(part => [...part].length <= 80)).toBe(true)
  })
})
