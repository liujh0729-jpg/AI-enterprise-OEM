import { describe, expect, it } from 'vitest'
import { assertCaptionLegibility, cuesOf, sentences } from '../src/toolbox/impl/caption-polish.js'

describe('字幕一键成片：文本处理', () => {
  it('按中文标点切句并保留标点', () => {
    expect(sentences('大家好。今天讲三点！第一点？')).toEqual(['大家好。', '今天讲三点！', '第一点？'])
    expect(sentences('  \n  ')).toEqual([])
  })

  it('SRT 文本按时间轴解析，不重新均分', () => {
    const srt = '1\n00:00:00,000 --> 00:00:02,500\n第一句\n\n2\n00:00:02,500 --> 00:00:05,000\n第二句\n'
    const cues = cuesOf({ text: srt }, 5)
    expect(cues).toEqual([
      { startSec: 0, endSec: 2.5, text: '第一句' },
      { startSec: 2.5, endSec: 5, text: '第二句' },
    ])
  })

  it('纯文本按句均分时长', () => {
    const cues = cuesOf({ text: '一二。三四。' }, 6)
    expect(cues.map(cue => cue.text)).toEqual(['一二。', '三四。'])
    expect(cues[0]?.startSec).toBe(0)
    expect(cues[1]?.startSec).toBe(3)
  })

  it('烧录前预检配色：白字黑边通过，相近色直接失败', () => {
    expect(assertCaptionLegibility('#FFFFFF', '#000000').ratio).toBeGreaterThan(4.5)
    expect(() => assertCaptionLegibility('#CCCCCC', '#DDDDDD')).toThrow(/不可读/u)
  })
})
