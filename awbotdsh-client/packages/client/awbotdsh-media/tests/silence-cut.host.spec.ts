/** 静音剪除：只测解析、收缩、补集与 atempo 拆链等纯逻辑，不调用 ffmpeg。 */
import { describe, expect, it } from 'vitest'
import {
  atempoFactors,
  clampSpans,
  keepSpans,
  mergeSpans,
  parseSilencedetect,
  shrinkSilence,
  speedPlan,
} from '../src/toolbox/impl/silence-cut.js'

/** 拼接一段贴近 ffmpeg 真实格式的 silencedetect 日志。 */
function log(...lines: string[]): string {
  return lines.map(line => `[silencedetect @ 0000dead] ${line}`).join('\n')
}

describe('解析 silencedetect 输出', () => {
  it('成对的 silence_start / silence_end 解析成区间', () => {
    const stderr = log(
      'silence_start: 1.234',
      'silence_end: 2.567 | silence_duration: 1.333',
      'silence_start: 5',
      'silence_end: 6.5',
    )
    expect(parseSilencedetect(stderr, 10)).toEqual([
      { start: 1.234, end: 2.567 },
      { start: 5, end: 6.5 },
    ])
  })

  it('结尾未闭合的静音用总时长补齐', () => {
    expect(parseSilencedetect(log('silence_start: 8.2'), 10)).toEqual([{ start: 8.2, end: 10 }])
  })

  it('总时长未知时丢弃未闭合区间，不猜结尾', () => {
    expect(parseSilencedetect(log('silence_start: 8.2'), 0)).toEqual([])
  })

  it('没有静音行时返回空数组', () => {
    expect(parseSilencedetect('frame=  120 fps=30 q=-0.0 size=N/A time=00:00:04.00', 4)).toEqual([])
  })

  it('越界、倒序与重复区间被裁剪合并', () => {
    const stderr = log(
      'silence_start: -0.5',
      'silence_end: 1.2',
      'silence_start: 1.1',
      'silence_end: 1.5',
      'silence_start: 9',
      'silence_end: 12',
    )
    expect(parseSilencedetect(stderr, 10)).toEqual([
      { start: 0, end: 1.5 },
      { start: 9, end: 10 },
    ])
  })

  it('相邻两个 start 时前一个按后一个起点闭合，随后合并', () => {
    const stderr = log('silence_start: 1', 'silence_start: 3', 'silence_end: 4')
    expect(parseSilencedetect(stderr, 8)).toEqual([{ start: 1, end: 4 }])
  })
})

describe('区间裁剪与合并', () => {
  it('clampSpans 丢弃空区间与非法数字', () => {
    expect(clampSpans([
      { start: 2, end: 2 },
      { start: Number.NaN, end: 3 },
      { start: 5, end: 3 },
    ], 10)).toEqual([])
  })

  it('总时长无效时返回空列表', () => {
    expect(clampSpans([{ start: 0, end: 1 }], Number.NaN)).toEqual([])
  })

  it('mergeSpans 合并重叠与首尾相接', () => {
    expect(mergeSpans([
      { start: 4, end: 6 },
      { start: 1, end: 2 },
      { start: 2, end: 3.5 },
    ])).toEqual([
      { start: 1, end: 3.5 },
      { start: 4, end: 6 },
    ])
  })
})

describe('收缩两侧缓冲', () => {
  it('每侧让出 padding', () => {
    expect(shrinkSilence([{ start: 1, end: 3 }], 0.2, 10)).toEqual([{ start: 1.2, end: 2.8 }])
  })

  it('短于两倍 padding 的静音整段消失', () => {
    expect(shrinkSilence([{ start: 1, end: 1.15 }], 0.1, 10)).toEqual([])
  })

  it('收缩后相接的区间重新合并', () => {
    expect(shrinkSilence([{ start: 1, end: 2 }, { start: 2, end: 3 }], 0, 10)).toEqual([{ start: 1, end: 3 }])
  })
})

describe('保留区间（静音补集）', () => {
  it('取补集并保留头尾', () => {
    expect(keepSpans(10, [{ start: 2, end: 4 }, { start: 7, end: 8 }])).toEqual([
      { start: 0, end: 2 },
      { start: 4, end: 7 },
      { start: 8, end: 10 },
    ])
  })

  it('整段静音时没有保留区间', () => {
    expect(keepSpans(5, [{ start: 0, end: 5 }])).toEqual([])
  })

  it('保留区间会先裁剪越界的静音', () => {
    expect(keepSpans(5, [{ start: -1, end: 2 }, { start: 4, end: 99 }])).toEqual([
      { start: 2, end: 4 },
    ])
  })

  it('总时长无效时返回空列表', () => {
    expect(keepSpans(0, [{ start: 1, end: 2 }])).toEqual([])
  })
})

describe('atempo 拆链', () => {
  it('2 倍以内保持单级', () => {
    expect(atempoFactors(1.5)).toEqual([1.5])
    expect(atempoFactors(2)).toEqual([2])
  })

  it('超过 2 倍拆成多级且乘积等于目标', () => {
    const factors = atempoFactors(2.5)
    expect(factors.length).toBeGreaterThan(1)
    expect(factors.every(value => value >= 0.5 && value <= 2)).toBe(true)
    expect(factors.reduce((acc, value) => acc * value, 1)).toBeCloseTo(2.5, 3)
  })

  it('8 倍拆成三级以上且每级合法', () => {
    const factors = atempoFactors(8)
    expect(factors.every(value => value >= 0.5 && value <= 2)).toBe(true)
    expect(factors.reduce((acc, value) => acc * value, 1)).toBeCloseTo(8, 3)
  })

  it('非法倍速回退为 1，过慢倍速收到单级下限', () => {
    expect(atempoFactors(Number.NaN)).toEqual([1])
    expect(atempoFactors(0)).toEqual([1])
    expect(atempoFactors(0.25)).toEqual([0.5])
  })
})

describe('加速时间轴', () => {
  it('静音段按倍速、其余原速，首尾补齐', () => {
    expect(speedPlan(10, [{ start: 2, end: 4 }], 2)).toEqual([
      { start: 0, end: 2, speed: 1 },
      { start: 2, end: 4, speed: 2 },
      { start: 4, end: 10, speed: 1 },
    ])
  })

  it('倍速不合法时退化为原速', () => {
    expect(speedPlan(5, [{ start: 1, end: 2 }], 1)).toEqual([
      { start: 0, end: 1, speed: 1 },
      { start: 1, end: 2, speed: 1 },
      { start: 2, end: 5, speed: 1 },
    ])
  })

  it('总时长无效时返回空计划', () => {
    expect(speedPlan(0, [{ start: 1, end: 2 }], 3)).toEqual([])
  })
})
