import { describe, expect, it } from 'vitest'
import {
  parseCaptions, parseCueBlocks, parseStamp, toSrt,
} from '../src/studio/captions/formats.ts'
import { checkCaptions, wordCount } from '../src/studio/captions/qc.ts'
import { resegmentCaptions } from '../src/studio/captions/resegment.ts'

describe('parseCaptions format sniffing', () => {
  it('detects TTML from the XML header', () => {
    const ttml = '<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml"><body><p begin="00:00:02.500" end="00:00:04.000">Hello</p></body></tt>'
    const cues = parseCaptions(ttml)
    expect(cues).toHaveLength(1)
    expect(cues[0]?.startSec).toBe(2.5)
  })

  it('detects WebVTT from the header', () => {
    const cues = parseCaptions('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n你好\n')
    expect(cues).toHaveLength(1)
    expect(cues[0]?.startSec).toBe(1)
  })

  it('detects SBV time lines', () => {
    const cues = parseCaptions('0:00:01.000,0:00:03.000\n第一行\n')
    expect(cues).toHaveLength(1)
    expect(cues[0]?.startSec).toBe(1)
  })

  it('detects SCC from the Scenarist header', () => {
    const cues = parseCaptions('Scenarist_SCC V1.0\n\n00:00:01:00\t9420 9420 9470\n')
    expect(cues).toHaveLength(1)
    expect(cues[0]?.startSec).toBe(1)
  })

  it('falls back to SRT', () => {
    const cues = parseCaptions('1\n00:00:01,000 --> 00:00:03,000\nHi\n')
    expect(cues).toHaveLength(1)
    expect(cues[0]?.startSec).toBe(1)
  })
})

describe('SRT round-trip', () => {
  it('keeps times and text through toSrt and back', () => {
    const input = '1\n00:00:01,000 --> 00:00:03,500\n第一句\n\n2\n00:00:04,000 --> 00:00:06,250\n第二句\n第二行\n'
    const first = parseCueBlocks(input)
    const second = parseCueBlocks(toSrt(first))
    expect(second.map(cue => [cue.startSec, cue.endSec, cue.text]))
      .toEqual(first.map(cue => [cue.startSec, cue.endSec, cue.text]))
  })
})

describe('tolerant parsing', () => {
  it('parses CRLF input', () => {
    const cues = parseCueBlocks('1\r\n00:00:01,000 --> 00:00:02,000\r\n你好\r\n')
    expect(cues).toHaveLength(1)
    expect(cues[0]?.text).toBe('你好')
  })

  it('keeps out-of-order blocks in input order', () => {
    const cues = parseCueBlocks('2\n00:00:04,000 --> 00:00:05,000\n后\n\n1\n00:00:01,000 --> 00:00:02,000\n前')
    expect(cues).toHaveLength(2)
    expect(cues[0]?.startSec).toBe(4)
    expect(cues[1]?.startSec).toBe(1)
  })

  it('skips blocks without a time line', () => {
    const cues = parseCueBlocks('1\n没有时间\n\n2\n00:00:01,000 --> 00:00:02,000\n你好')
    expect(cues).toHaveLength(1)
    expect(cues[0]?.text).toBe('你好')
  })

  it('skips blocks whose end is not after the start', () => {
    const cues = parseCueBlocks('00:00:05,000 --> 00:00:02,000\ntext\n\n00:00:01,000 --> 00:00:01,000\nsame')
    expect(cues).toHaveLength(0)
  })

  it('skips blocks with empty text', () => {
    const cues = parseCueBlocks('00:00:01,000 --> 00:00:02,000\n\n00:00:03,000 --> 00:00:04,000\nok')
    expect(cues).toHaveLength(1)
    expect(cues[0]?.text).toBe('ok')
  })
})

describe('parseStamp', () => {
  it('reads a stamp with hours', () => {
    expect(parseStamp('01:02:03,500')).toBeCloseTo(3723.5)
  })

  it('reads a stamp without hours', () => {
    expect(parseStamp('02:03.500')).toBeCloseTo(123.5)
  })

  it('returns null for invalid input', () => {
    expect(parseStamp('bad')).toBeNull()
    expect(parseStamp('00:01')).toBeNull()
  })
})

describe('checkCaptions', () => {
  const kinds = (cues: Parameters<typeof checkCaptions>[0]): string[] => checkCaptions(cues).map(issue => issue.kind)

  it('flags too many lines', () => {
    expect(kinds([{ id: 'a', startSec: 0, endSec: 2, text: 'a\nb\nc' }])).toEqual(['line-count'])
  })

  it('flags a too-long line', () => {
    expect(kinds([{ id: 'a', startSec: 0, endSec: 3.5, text: 'x'.repeat(50) }])).toEqual(['line-length'])
  })

  it('flags a too-high reading speed', () => {
    expect(kinds([{ id: 'a', startSec: 0, endSec: 1, text: 'x'.repeat(20) }])).toEqual(['cps'])
  })

  it('flags a too-short gap', () => {
    expect(kinds([
      { id: 'a', startSec: 0, endSec: 1, text: 'aa' },
      { id: 'b', startSec: 1.01, endSec: 2, text: 'bb' },
    ])).toEqual(['min-gap'])
  })

  it('flags overlapping cues', () => {
    expect(kinds([
      { id: 'a', startSec: 0, endSec: 1.5, text: 'aa' },
      { id: 'b', startSec: 1, endSec: 2, text: 'bb' },
    ])).toEqual(['overlap'])
  })

  it('returns no issues for compliant cues', () => {
    expect(checkCaptions([
      { id: 'a', startSec: 0, endSec: 2, text: 'hello' },
      { id: 'b', startSec: 2.5, endSec: 4.5, text: 'world' },
    ])).toEqual([])
  })
})

describe('resegmentCaptions', () => {
  it('returns a compliant cue unchanged', () => {
    const cue = { id: 'a', startSec: 0, endSec: 2, text: 'hello' }
    expect(resegmentCaptions([cue])).toEqual([cue])
  })

  it('splits an over-long cue while keeping the span and the text', () => {
    const text = 'a'.repeat(100)
    const result = resegmentCaptions([{ id: 'b', startSec: 0, endSec: 7, text }])
    expect(result.length).toBeGreaterThan(1)
    expect(result[0]?.startSec).toBe(0)
    expect(result.at(-1)?.endSec).toBe(7)
    expect(result.map(cue => cue.text).join('')).toBe(text)
    expect(result.map(cue => cue.id)).toEqual(result.map((_, index) => `b-${index + 1}`))
  })
})

describe('wordCount', () => {
  it('counts Chinese by character', () => {
    expect(wordCount('你好世界')).toBe(4)
  })

  it('counts English by word', () => {
    expect(wordCount('hello world')).toBe(2)
  })

  it('counts mixed text', () => {
    expect(wordCount('你好 world 再见')).toBe(5)
  })
})
