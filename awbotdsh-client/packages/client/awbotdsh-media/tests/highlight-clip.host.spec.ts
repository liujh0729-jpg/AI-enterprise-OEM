import { describe, expect, it } from 'vitest'
import { chunkCues, clipSrtFor, fallbackCandidates, parseScoreReply } from '../src/toolbox/impl/highlight-clip.js'

const cues = [
  { start: 0, end: 2, text: '大家好。' },
  { start: 2, end: 4, text: '今天讲三点。' },
  { start: 5.5, end: 8, text: '第一点是为什么？' },
  { start: 8, end: 12, text: '第二点很关键！' },
  { start: 13, end: 20, text: '最后总结一下。' },
]

describe('cue 分块', () => {
  it('每块跨度不超过上限', () => {
    const chunks = chunkCues(cues, 10)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      const first = chunk[0]!
      const last = chunk[chunk.length - 1]!
      expect(last.start - first.start).toBeLessThanOrEqual(10 + 2)
    }
    expect(chunks.flat()).toHaveLength(cues.length)
  })

  it('空输入与非法上限', () => {
    expect(chunkCues([], 10)).toEqual([])
    expect(chunkCues(cues, Number.NaN)).toHaveLength(1)
  })
})

describe('兜底候选', () => {
  it('按停顿与句末标点切段并排序', () => {
    const result = fallbackCandidates(cues, { gapSec: 1.2 })
    expect(result.length).toBeGreaterThan(0)
    expect(result).toEqual([...result].sort((a, b) => b.score - a.score))
    for (const item of result) expect(item.end).toBeGreaterThan(item.start)
  })

  it('钩子词加分', () => {
    const plain = fallbackCandidates([{ start: 0, end: 10, text: '普通的一句话。' }])
    const hook = fallbackCandidates([{ start: 0, end: 10, text: '为什么？其实很关键！' }])
    expect(hook[0]!.score).toBeGreaterThan(plain[0]!.score)
    expect(hook[0]!.reason).toContain('钩子')
  })

  it('过短的段被丢弃，空输入返回空数组', () => {
    expect(fallbackCandidates([{ start: 0, end: 1, text: '太短。' }])).toEqual([])
    expect(fallbackCandidates([])).toEqual([])
  })
})

describe('评分回复解析', () => {
  it('容忍 json 围栏与多余文字', () => {
    const raw = '这是分析：\n```json\n[{"start":1,"end":9,"score":0.8,"reason":"观点完整"}]\n```\n结束'
    expect(parseScoreReply(raw)).toEqual([{ start: 1, end: 9, score: 0.8, reason: '观点完整' }])
  })

  it('接受 {clips:[...]} 包装，夹取分数，丢弃缺字段条目', () => {
    const raw = '{"clips":[{"start":0,"end":5,"score":3},{"start":2,"endSec":8},{"end":3}]}'
    expect(parseScoreReply(raw)).toEqual([
      { start: 0, end: 5, score: 1 },
      { start: 2, end: 8, score: 0 },
    ])
  })

  it('坏回复返回空数组', () => {
    expect(parseScoreReply('不是 JSON')).toEqual([])
    expect(parseScoreReply('')).toEqual([])
    expect(parseScoreReply('{"clips":"oops"}')).toEqual([])
  })
})

describe('SRT 裁切', () => {
  const srt = [
    '1', '00:00:00,000 --> 00:00:02,000', '第一句', '',
    '2', '00:00:02,000 --> 00:00:06,000', '第二句', '',
    '3', '00:00:06,000 --> 00:00:09,000', '第三句',
  ].join('\n')

  it('跨界 cue 被截断并重定基准到 0', () => {
    const clipped = clipSrtFor(srt, 1, 5)
    const blocks = clipped.trim().split(/\n{2,}/)
    expect(blocks[0]).toBe('1\n00:00:00,000 --> 00:00:01,000\n第一句')
    expect(blocks[1]).toBe('2\n00:00:01,000 --> 00:00:04,000\n第二句')
    expect(clipped).not.toContain('第三句')
  })

  it('完全在外或过短的 cue 被丢弃', () => {
    expect(clipSrtFor(srt, 2.01, 2.02)).toBe('')
    expect(clipSrtFor(srt, 20, 30)).toBe('')
  })
})
