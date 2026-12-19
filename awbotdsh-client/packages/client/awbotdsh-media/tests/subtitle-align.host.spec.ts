import { describe, expect, it } from 'vitest'
import {
  correctSubtitle,
  formatSrt,
  levenshteinDistance,
  normalizeScript,
  parseSrt,
  secondsToSrtTime,
  similarity,
} from '../src/pipeline/subtitle-align.ts'

describe('编辑距离与相似度', () => {
  it('基本编辑距离', () => {
    expect(levenshteinDistance('kitten', 'sitting')).toBe(3)
    expect(levenshteinDistance('', 'abc')).toBe(3)
    expect(levenshteinDistance('abc', 'abc')).toBe(0)
  })

  it('相似度大小写折叠，空串视为完全相同', () => {
    expect(similarity('Hello', 'hello')).toBe(1)
    expect(similarity('', '')).toBe(1)
    expect(similarity('abc', 'abd')).toBeCloseTo(2 / 3, 5)
  })

  it('中文与扩展字符按码点处理', () => {
    expect(levenshteinDistance('今天天气', '今天天汽')).toBe(1)
  })
})

describe('时间码', () => {
  it('先取整毫秒再拆分，不出现 60 秒', () => {
    expect(secondsToSrtTime(59.9999)).toBe('00:01:00,000')
    expect(secondsToSrtTime(3723.456)).toBe('01:02:03,456')
  })
})

describe('SRT 解析与序列化', () => {
  const srt = '1\n00:00:00,000 --> 00:00:02,000\n你好\n\n2\n00:00:02,000 --> 00:00:04,000\n世界\n'
  it('解析成条目并跳过坏块', () => {
    expect(parseSrt(`${srt}\n3\nnot a timing line\n噪音\n`)).toHaveLength(2)
  })
  it('序列化后可再次解析', () => {
    const items = parseSrt(srt)
    expect(parseSrt(formatSrt(items))).toEqual(items)
  })
})

describe('稿件预处理', () => {
  it('去掉分隔线、纯符号行与下划线', () => {
    expect(normalizeScript('第一行\n---\n* * *\n第二_行\n')).toEqual(['第一行', '第二行'])
  })
})

describe('字幕对齐校正', () => {
  it('一行 cue 装了两行稿件时切分并保留时间', () => {
    // 第二行 cue 实际包含「第二句。第三句开头」，应被切开。
    const srt = [
      '1', '00:00:00,000 --> 00:00:02,000', '第一句。', '',
      '2', '00:00:02,000 --> 00:00:06,000', '第二句。第三句的开', '',
      '3', '00:00:06,000 --> 00:00:09,000', '头继续说完。',
    ].join('\n')
    const script = '第一句。\n第二句。\n第三句的开头继续说完。'
    const corrected = correctSubtitle(srt, script)
    expect(corrected).not.toBeNull()
    const items = parseSrt(corrected!)
    expect(items).toHaveLength(3)
    expect(items[2]?.[2]).toBe('第三句的开头继续说完。')
    // 切点时间落在原 cue 内。
    expect(items[1]?.[1]).toMatch(/^00:00:0[2-6]/u)
  })

  it('字幕已与稿件一致时返回 null（不改动）', () => {
    const srt = '1\n00:00:00,000 --> 00:00:02,000\n第一句\n\n2\n00:00:02,000 --> 00:00:04,000\n第二句\n'
    expect(correctSubtitle(srt, '第一句\n第二句')).toBeNull()
  })

  it('cue 不够分时保留原字幕', () => {
    const srt = '1\n00:00:00,000 --> 00:00:02,000\n只有一句\n'
    expect(correctSubtitle(srt, '第一句\n第二句\n第三句')).toBeNull()
  })

  it('空输入返回 null', () => {
    expect(correctSubtitle('', '稿件')).toBeNull()
    expect(correctSubtitle('1\n00:00:00,000 --> 00:00:01,000\n文本\n', '')).toBeNull()
  })

  it('关闭切分时只做整 cue 对齐', () => {
    const srt = [
      '1', '00:00:00,000 --> 00:00:02,000', '第一句', '',
      '2', '00:00:02,000 --> 00:00:04,000', '第二句 多出来的字',
    ].join('\n')
    const corrected = correctSubtitle(srt, '第一句\n第二句', { cutCues: false })
    expect(corrected).not.toBeNull()
    expect(parseSrt(corrected!)[1]?.[2]).toBe('第二句')
  })
})
