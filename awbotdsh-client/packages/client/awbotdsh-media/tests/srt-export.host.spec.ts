import { describe, expect, it } from 'vitest'
import { formatSrtTime, tidyCues, toSrt } from '../src/pipeline/srt-export.ts'

describe('SRT 时间码', () => {
  it('先取整毫秒再拆分，进位不丢', () => {
    expect(formatSrtTime(1.9996)).toBe('00:00:02,000')
    expect(formatSrtTime(59.9999)).toBe('00:01:00,000')
    expect(formatSrtTime(3723.456)).toBe('01:02:03,456')
  })

  it('负数按 0，小时可超过两位', () => {
    expect(formatSrtTime(-3)).toBe('00:00:00,000')
    expect(formatSrtTime(36_000)).toBe('10:00:00,000')
  })
})

describe('cue 整理', () => {
  it('排序并裁掉与前一条的重叠', () => {
    const { cues } = tidyCues([
      { start: 2, end: 5, text: 'B' },
      { start: 0, end: 3, text: 'A' },
    ])
    expect(cues).toEqual([
      { start: 0, end: 2, text: 'A' },
      { start: 2, end: 5, text: 'B' },
    ])
  })

  it('完全重叠时丢弃前一条并给出警告', () => {
    const { cues, warnings } = tidyCues([
      { start: 0, end: 0.0005, text: '极短' },
      { start: 0, end: 2, text: '长' },
    ])
    expect(cues).toEqual([{ start: 0, end: 2, text: '长' }])
    expect(warnings.length).toBeGreaterThan(0)
  })

  it('零长度 cue 被丢弃并警告', () => {
    const { cues, warnings } = tidyCues([{ start: 1, end: 1, text: '空的' }, { start: 2, end: 3, text: '好' }])
    expect(cues).toHaveLength(1)
    expect(warnings[0]).toContain('零长度')
  })

  it('不重叠时原样保留', () => {
    const input = [{ start: 0, end: 1, text: 'A' }, { start: 1, end: 2, text: 'B' }]
    expect(tidyCues(input).cues).toEqual(input)
  })
})

describe('导出', () => {
  it('输出标准 SRT 并按序编号', () => {
    const { srt } = toSrt([
      { start: 3, end: 4, text: ' 第二条 ' },
      { start: 1, end: 2, text: '第一条' },
    ])
    expect(srt).toBe('1\n00:00:01,000 --> 00:00:02,000\n第一条\n\n2\n00:00:03,000 --> 00:00:04,000\n第二条\n')
  })

  it('关闭整理时保留重叠原样', () => {
    const { srt } = toSrt([{ start: 0, end: 3, text: 'A' }, { start: 2, end: 5, text: 'B' }], { tidy: false })
    expect(srt).toContain('00:00:00,000 --> 00:00:03,000')
    expect(srt).toContain('00:00:02,000 --> 00:00:05,000')
  })

  it('空输入导出空串', () => {
    expect(toSrt([]).srt).toBe('')
  })
})
