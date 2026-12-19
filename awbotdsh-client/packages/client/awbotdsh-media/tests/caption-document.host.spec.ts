import { describe, expect, it } from 'vitest'
import {
  assertCaptionDocument,
  assertCaptionTiming,
  documentFromText,
  fromSrtCues,
  screenCaptions,
} from '../src/pipeline/caption-document.ts'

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
