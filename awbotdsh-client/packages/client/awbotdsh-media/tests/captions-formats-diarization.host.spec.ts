import { describe, expect, it } from 'vitest'
import {
  parseCueBlocks, parseSbv, parseScc, parseStl, parseStamp, parseTtml,
  stamp, toSbv, toSrt, toVtt,
} from '../src/studio/captions/formats.ts'
import { applySpeakers, assignSpeakers, cosine, labelCue, speakerProfiles } from '../src/studio/captions/diarization.ts'

describe('caption formats', () => {
  const srt = '1\n00:00:01,000 --> 00:00:03,500\n第一句\n\n2\n00:00:04,000 --> 00:00:06,000\n第二句\n第二行\n'

  it('round-trips SRT', () => {
    const cues = parseCueBlocks(srt)
    expect(cues).toHaveLength(2)
    expect(cues[0]).toMatchObject({ startSec: 1, endSec: 3.5, text: '第一句' })
    expect(cues[1]?.text).toBe('第二句\n第二行')
    expect(toSrt(cues)).toContain('00:00:01,000 --> 00:00:03,500')
  })

  it('parses WebVTT and serializes back', () => {
    const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000 align:start\n你好\n'
    const cues = parseCueBlocks(vtt, 'vtt')
    expect(cues[0]).toMatchObject({ startSec: 1, endSec: 2, text: '你好' })
    expect(toVtt(cues)).toMatch(/^WEBVTT\n\n00:00:01\.000 --> 00:00:02\.000/u)
  })

  it('parses YouTube SBV', () => {
    const cues = parseSbv('0:00:01.000,0:00:03.000\n第一行\n\n0:00:04.000,0:00:05.500\n第二行\n')
    expect(cues.map(cue => [cue.startSec, cue.endSec, cue.text])).toEqual([[1, 3, '第一行'], [4, 5.5, '第二行']])
    expect(toSbv(cues)).toContain('0:00:01.000,0:00:03.000')
  })

  it('parses TTML paragraphs', () => {
    const ttml = '<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="00:00:02.500" end="00:00:04.000">Hello <span>world</span></p></div></body></tt>'
    expect(parseTtml(ttml)).toEqual([expect.objectContaining({ startSec: 2.5, endSec: 4, text: 'Hello world' })])
  })

  it('parses EBU STL binary TTI blocks', () => {
    const bytes = new Uint8Array(1024 + 128 * 2)
    bytes[1023] = 25 // 帧率
    // 第一块：2 秒 → 4 秒，文本 "HELLO"
    bytes[1024 + 3] = 0xfe
    bytes.set([0, 0, 2, 0], 1024 + 5)
    bytes.set([0, 0, 4, 0], 1024 + 9)
    bytes.set(Array.from('HELLO', char => char.charCodeAt(0)), 1024 + 16)
    bytes[1024 + 21] = 0x8f
    // 第二块保持未使用（0xff）
    bytes[1024 + 128 + 3] = 0xff
    const cues = parseStl(bytes)
    expect(cues).toEqual([expect.objectContaining({ startSec: 2, endSec: 4, text: 'HELLO' })])
  })

  it('parses SCC time-coded lines into timestamped cues', () => {
    const cues = parseScc('Scenarist_SCC V1.0\n\n00:00:01:00\t9420 9420 9470 4845 4c4c 4f\n')
    expect(cues[0]?.startSec).toBeCloseTo(1)
    expect(cues[0]?.text).toContain('SCC')
  })

  it('parses and prints time stamps', () => {
    expect(parseStamp('01:02:03,500')).toBeCloseTo(3723.5)
    expect(parseStamp('bad')).toBeNull()
    expect(stamp(3723.5)).toBe('01:02:03,500')
  })
})

describe('speaker diarization', () => {
  const vector = (...values: number[]): number[] => {
    const norm = Math.hypot(...values)
    return values.map(value => value / norm)
  }

  it('computes cosine similarity', () => {
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1)
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0)
    expect(cosine([0, 0], [1, 0])).toBe(0)
  })

  it('clusters alternating speakers and numbers by first appearance', () => {
    const A = vector(1, 0.1)
    const B = vector(0.1, 1)
    const segments = [
      { startSec: 0, endSec: 1, embedding: B },
      { startSec: 1, endSec: 2, embedding: A },
      { startSec: 2, endSec: 3, embedding: B },
      { startSec: 3, endSec: 4, embedding: A },
    ]
    const result = assignSpeakers(segments)
    expect(result.map(item => item.speaker)).toEqual([1, 2, 1, 2])
  })

  it('keeps distinct adjacent segments apart under a strict threshold', () => {
    const result = assignSpeakers([
      { startSec: 0, endSec: 1, embedding: vector(1, 0.1) },
      { startSec: 1, endSec: 2, embedding: vector(0.2, 1) },
    ], 0.95)
    expect(new Set(result.map(item => item.speaker)).size).toBe(2)
  })

  it('builds bounded speaker profiles and labels cues', () => {
    expect(speakerProfiles(3).map(profile => profile.name)).toEqual(['说话人 1', '说话人 2', '说话人 3'])
    expect(speakerProfiles(99)).toHaveLength(12)
    expect(labelCue(2, ' 台词 ')).toBe('[说话人 2] 台词')
    expect(labelCue(2, '')).toBe('')
  })
})

describe('说话人落到字幕行', () => {
  const cues = [
    { id: '1', startSec: 0, endSec: 2, text: '你好' },
    { id: '2', startSec: 2, endSec: 4, text: '在的' },
    { id: '3', startSec: 4, endSec: 6, text: '继续' },
  ]

  it('prefix 模式按时间中点匹配说话人并加前缀', () => {
    const { cues: labeled, speakers } = applySpeakers(cues, [
      { startSec: 0, endSec: 3, speaker: 1 },
      { startSec: 3, endSec: 6, speaker: 2 },
    ], 'prefix')
    expect(labeled.map(cue => cue.text)).toEqual(['[说话人 1] 你好', '[说话人 2] 在的', '[说话人 2] 继续'])
    expect(speakers.map(profile => profile.name)).toEqual(['说话人 1', '说话人 2'])
  })

  it('none 模式只返回编号，不改文本', () => {
    const { cues: labeled } = applySpeakers(cues, [{ startSec: 0, endSec: 6, speaker: 3 }], 'none')
    expect(labeled.every(cue => cue.speaker === 3)).toBe(true)
    expect(labeled[0]?.text).toBe('你好')
  })

  it('区间不覆盖时落到最后一个区间', () => {
    const { cues: labeled } = applySpeakers(cues, [{ startSec: 0, endSec: 1, speaker: 2 }], 'none')
    expect(labeled.at(-1)?.speaker).toBe(2)
  })
})
