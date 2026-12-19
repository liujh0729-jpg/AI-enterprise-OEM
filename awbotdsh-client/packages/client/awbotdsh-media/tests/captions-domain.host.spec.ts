import { describe, expect, it } from 'vitest'
import type { CaptionCue } from '../src/studio/captions/qc.ts'
import { checkCaptions, groupIssues, wordCount } from '../src/studio/captions/qc.ts'
import { resegmentCaptions } from '../src/studio/captions/resegment.ts'

const cue = (id: string, startSec: number, endSec: number, text: string): CaptionCue => ({ id, startSec, endSec, text })

describe('caption QC', () => {
  it('passes a well-formed cue', () => {
    expect(checkCaptions([cue('a', 0, 2, '你好世界')])).toEqual([])
  })

  it('flags fast reading speed and long lines', () => {
    const issues = checkCaptions([cue('a', 0, 1, '这是一条非常非常长的字幕文字超过十七字每秒的上限，而且这一行本身就超过了每行四十二个字的上限要求')])
    const kinds = issues.map(issue => issue.kind)
    expect(kinds).toContain('cps')
    expect(kinds).toContain('line-length')
  })

  it('flags short and long durations', () => {
    expect(checkCaptions([cue('a', 0, 0.2, '短')]).map(issue => issue.kind)).toContain('min-duration')
    expect(checkCaptions([cue('a', 0, 9, '很长的时间')]).map(issue => issue.kind)).toContain('max-duration')
  })

  it('flags overlaps and short gaps between sorted cues', () => {
    const overlap = checkCaptions([cue('a', 0, 3, '第一条'), cue('b', 2.5, 5, '第二条')])
    expect(overlap.map(issue => issue.kind)).toContain('overlap')
    const gap = checkCaptions([cue('b', 2.01, 4, '第二条'), cue('a', 0, 2, '第一条')])
    expect(gap.map(issue => issue.kind)).toContain('min-gap')
  })

  it('flags empty text and too many lines', () => {
    expect(checkCaptions([cue('a', 0, 1, '  ')]).map(issue => issue.kind)).toEqual(['empty'])
    expect(checkCaptions([cue('a', 0, 3, '一\n二\n三')]).map(issue => issue.kind)).toContain('line-count')
  })

  it('counts CJK by character and Latin by word', () => {
    expect(wordCount('你好世界')).toBe(4)
    expect(wordCount('hello brave world')).toBe(3)
    expect(wordCount('你好 hello world')).toBe(4)
  })

  it('groups issues by cue', () => {
    const grouped = groupIssues(checkCaptions([cue('a', 0, 0.2, '短')]))
    expect([...grouped.keys()]).toEqual(['a'])
  })
})

describe('caption resegment', () => {
  it('leaves compliant cues untouched', () => {
    const input = [cue('a', 0, 3, '正常长度的一句话')]
    expect(resegmentCaptions(input)).toEqual(input)
  })

  it('borrows silence before splitting when possible', () => {
    // 1 秒内 22 字读不完；后面有 3 秒静音可借，借完即可容纳。
    const input = [cue('a', 0, 1, '这是一段需要更多更多时间来读完的超长字幕'), cue('b', 4, 6, '下一条')]
    const out = resegmentCaptions(input)
    expect(out[0]?.id).toBe('a')
    expect(out[0]?.endSec).toBeGreaterThan(1)
    expect(out[0]?.endSec).toBeLessThanOrEqual(4)
  })

  it('splits long text into ordered parts sharing the span', () => {
    const long = '第一句话很长。第二句话也很长。第三句话依然很长。第四句话还是长。第五句也很长。第六句还是长。'
    const out = resegmentCaptions([cue('a', 0, 2, long)])
    expect(out.length).toBeGreaterThan(1)
    expect(out.map(item => item.id)).toEqual(out.map((_item, index) => `a-${index + 1}`))
    expect(out[0]?.startSec).toBe(0)
    expect(out.at(-1)?.endSec).toBe(2)
    for (let index = 1; index < out.length; index += 1) {
      expect(out[index]?.startSec).toBeCloseTo(out[index - 1]?.endSec ?? NaN)
    }
    expect(out.map(item => item.text).join('')).toBe(long)
  })

  it('splits when the whole cue is too long and keeps each part readable', () => {
    // 128 字 8.5 秒：整体超过 7 秒上限且超版面，拆成 2 段后每段都可读。
    const out = resegmentCaptions([cue('a', 0, 8.5, '这是一个需要重分段的超长字幕内容'.repeat(8))])
    expect(out.length).toBeGreaterThan(1)
    for (const item of out) {
      const duration = item.endSec - item.startSec
      expect(item.text.length / Math.max(0.001, duration)).toBeLessThanOrEqual(17.5)
      expect(duration).toBeLessThanOrEqual(7)
    }
  })
})
