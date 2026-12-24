import { describe, expect, it } from 'vitest'
import {
  assertCaptionDocument,
  assertCaptionTiming,
  documentFromText,
  fromSrtCues,
  screenCaptions,
  timeWords,
} from '../src/pipeline/caption-document.ts'

describe('词级时间', () => {
  it('词时间连续铺满整句，首尾对齐', () => {
    const words = timeWords('今天 聊聊 视频创作', 2, 6)
    expect(words[0]?.start).toBe(2)
    expect(words[words.length - 1]?.end).toBe(6)
    for (let index = 1; index < words.length; index += 1) {
      expect(words[index]?.start).toBeCloseTo(words[index - 1]?.end ?? 0, 10)
    }
  })

  it('长词分到更多时间（按码点长度加权）', () => {
    const words = timeWords('a extraordinary', 0, 10)
    const short = words.find(word => word.text === 'a')
    const long = words.find(word => word.text === 'extraordinary')
    expect((long?.end ?? 0) - (long?.start ?? 0)).toBeGreaterThan((short?.end ?? 0) - (short?.start ?? 0))
  })

  it('中文按字成词，表情整体保留', () => {
    expect(timeWords('你好', 0, 2).map(word => word.text)).toEqual(['你', '好'])
    expect(timeWords('太好了 😀', 0, 3).map(word => word.text)).toContain('😀')
  })

  it('空文本返回空数组，零时长也不产生负区间', () => {
    expect(timeWords('   ', 0, 3)).toEqual([])
    for (const word of timeWords('一二三', 5, 5)) expect(word.end).toBeGreaterThanOrEqual(word.start)
  })
})

describe('字幕文档模型', () => {
  it('从文本切词、成单元、成 cue', () => {
    const doc = documentFromText('d1', '今天聊聊 视频 创作 三个要点', { wordsPerUnit: 2, unitsPerCue: 2 })
    expect(doc.words[0]).toMatchObject({ text: '今', separatorBefore: '' })
    expect(doc.units).toHaveLength(6)
    expect(doc.cues).toHaveLength(3)
    expect(doc.cues[0]?.unitIds).toEqual(['u1', 'u2'])
  })

  it('中英混排都保留原文', () => {
    const doc = documentFromText('d2', 'AI caption 太好用了')
    const joined = doc.words.map(word => word.text).join('')
    expect(joined).toContain('AI')
    expect(joined).toContain('太好用了')
  })

  it('重复词、无归属词、错误引用都会被拒绝', () => {
    expect(() => assertCaptionDocument({ id: 'x', words: [{ id: 'w1', text: 'a', separatorBefore: '' }, { id: 'w1', text: 'b', separatorBefore: ' ' }], units: [{ id: 'u1', wordIds: ['w1'] }], cues: [] })).toThrow(/重复/u)
    expect(() => assertCaptionDocument({ id: 'x', words: [{ id: 'w1', text: 'a', separatorBefore: '' }], units: [{ id: 'u1', wordIds: [] }], cues: [] })).toThrow(/没有词/u)
    expect(() => assertCaptionDocument({ id: 'x', words: [{ id: 'w1', text: 'a', separatorBefore: '' }], units: [{ id: 'u1', wordIds: ['w1'] }], cues: [{ id: 'c1', unitIds: ['u9'] }] })).toThrow(/不存在的显示单元/u)
  })
})

describe('时间轴绑定', () => {
  it('SRT 转文档后能合成屏幕', () => {
    const { document, timing } = fromSrtCues('s1', [
      { text: '第一句话', start: 0, end: 2 },
      { text: 'second line here', start: 2, end: 4.5 },
    ])
    const screens = screenCaptions(document, timing)
    expect(screens).toEqual([
      { cueId: 'c1', start: 0, end: 2, text: '第一句话' },
      { cueId: 'c2', start: 2, end: 4.5, text: 'second line here' },
    ])
  })

  it('缺少单元时间时抛出完整身份路径', () => {
    const { document, timing } = fromSrtCues('s2', [{ text: 'a b', start: 0, end: 1 }])
    const broken = { documentId: timing.documentId, units: [] }
    expect(() => assertCaptionTiming(broken, document)).toThrow(/缺少单元时间/u)
    expect(() => screenCaptions(document, broken)).toThrow(/缺少单元时间/u)
  })

  it('时间轴属于其他文档时拒绝', () => {
    const { document, timing } = fromSrtCues('s3', [{ text: 'a', start: 0, end: 1 }])
    expect(() => assertCaptionTiming({ ...timing, documentId: 'other' }, document)).toThrow(/时间轴属于/u)
  })

  it('非法时间区间被拒绝', () => {
    const { document } = fromSrtCues('s4', [{ text: 'a', start: 0, end: 1 }])
    expect(() => assertCaptionTiming({ documentId: 's4', units: [{ unitId: 'c1u', start: 2, end: 1 }] }, document)).toThrow(/时间无效/u)
  })
})
