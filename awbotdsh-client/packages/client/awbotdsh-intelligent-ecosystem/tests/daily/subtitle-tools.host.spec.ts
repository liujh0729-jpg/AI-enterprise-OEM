import { describe, expect, it } from 'vitest'
import { convertSubtitles, detectSubtitleFormat, parseSubtitles, toAss, toSrt, toVtt } from '../../src/daily/office/subtitle-tools.ts'

const srt = [
  '1', '00:00:01,000 --> 00:00:03,500', '第一句字幕', '',
  '2', '00:00:04,000 --> 00:00:06,250', '第二句', '跨两行', '',
].join('\n')

const vtt = [
  'WEBVTT', '',
  '00:01.000 --> 00:03.500', '第一句字幕', '',
  '00:04.000 --> 00:06.250', '第二句', '跨两行', '',
].join('\n')

const ass = [
  '[Script Info]', 'ScriptType: v4.00+', '',
  '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  'Dialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,{\\b1}第一句字幕',
  'Dialogue: 0,0:00:04.00,0:00:06.25,Default,,0,0,0,,第二句\\N跨两行',
].join('\n')

describe('subtitle tools', () => {
  it('detects each format', () => {
    expect(detectSubtitleFormat(srt)).toBe('srt')
    expect(detectSubtitleFormat(vtt)).toBe('vtt')
    expect(detectSubtitleFormat(ass)).toBe('ass')
  })

  it('parses SRT, VTT and ASS to the same timeline', () => {
    const fromSrt = parseSubtitles(srt).cues
    const fromVtt = parseSubtitles(vtt).cues
    const fromAss = parseSubtitles(ass).cues
    expect(fromSrt).toEqual([
      { start: 1000, end: 3500, text: '第一句字幕' },
      { start: 4000, end: 6250, text: '第二句\n跨两行' },
    ])
    expect(fromVtt).toEqual(fromSrt)
    expect(fromAss).toEqual(fromSrt)
  })

  it('round-trips SRT → VTT → ASS → SRT', () => {
    const vttOut = convertSubtitles(srt, 'vtt')
    expect(vttOut.text.startsWith('WEBVTT')).toBe(true)
    const assOut = convertSubtitles(vttOut.text, 'ass')
    expect(assOut.text).toContain('Dialogue: 0,0:00:01.00,0:00:03.50')
    const back = convertSubtitles(assOut.text, 'srt')
    expect(back.cues).toEqual(parseSubtitles(srt).cues)
    expect(back.text).toBe(toSrt(parseSubtitles(srt).cues))
  })

  it('formats each output format directly', () => {
    const cues = parseSubtitles(srt).cues
    expect(toVtt(cues)).toContain('00:00:01.000 --> 00:00:03.500')
    expect(toAss(cues)).toContain('[Events]')
    expect(toSrt(cues).split('\n')[0]).toBe('1')
  })

  it('sorts cues and clamps negative durations', () => {
    const result = convertSubtitles('1\n00:00:05,000 --> 00:00:04,000\n后\n\n2\n00:00:01,000 --> 00:00:02,000\n前\n', 'srt')
    expect(result.cues.map(cue => cue.text)).toEqual(['前', '后'])
    expect(result.cues[1]?.end).toBe(5000)
  })

  it('rejects empty input', () => {
    expect(() => convertSubtitles('没有时间轴', 'srt')).toThrow('没有解析出任何字幕条目')
  })
})
