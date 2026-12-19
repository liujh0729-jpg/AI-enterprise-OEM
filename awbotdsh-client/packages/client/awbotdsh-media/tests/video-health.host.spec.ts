import { describe, expect, it } from 'vitest'
import { parseRankItems } from '../src/toolbox/impl/rank-board.js'
import { frameLuma, riskFromStats, statsFromFrames } from '../src/toolbox/impl/video-health.js'

/** 生成 count 个同色 RGBA 像素。 */
function solid(r: number, g: number, b: number, count = 16): Uint8Array {
  const out = new Uint8Array(count * 4)
  for (let index = 0; index < count; index += 1) {
    out[index * 4] = r
    out[index * 4 + 1] = g
    out[index * 4 + 2] = b
    out[index * 4 + 3] = 255
  }
  return out
}

describe('排名板条目解析', () => {
  it('按「标签 | 等级 | 备注」解析，缺省等级为 C', () => {
    expect(parseRankItems('工具 A | S | 全能\n工具 B\n\n---\n| A |')).toEqual([
      { label: '工具 A', tier: 'S', note: '全能' },
      { label: '工具 B', tier: 'C' },
    ])
  })

  it('忽略分隔线与空标签，最多 12 条', () => {
    expect(parseRankItems('')).toEqual([])
    expect(parseRankItems(Array.from({ length: 20 }, (_, i) => `条目${i}`).join('\n'))).toHaveLength(12)
  })
})

describe('灰度统计', () => {
  it('纯色帧标准差为 0，均值等于该色灰度', () => {
    const { luma, stddev } = frameLuma(solid(255, 255, 255))
    expect(luma).toBeCloseTo(255, 5)
    expect(stddev).toBeCloseTo(0, 5)
  })

  it('绿比红蓝对亮度贡献更大（Rec.601）', () => {
    expect(frameLuma(solid(0, 255, 0)).luma).toBeGreaterThan(frameLuma(solid(255, 0, 0)).luma)
    expect(frameLuma(solid(0, 0, 0)).luma).toBe(0)
  })

  it('黑白交替的帧方差大于纯色帧', () => {
    const mixed = new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255])
    expect(frameLuma(mixed).stddev).toBeGreaterThan(frameLuma(solid(128, 128, 128)).stddev)
  })

  it('空像素返回零值', () => {
    expect(frameLuma(new Uint8Array())).toEqual({ luma: 0, stddev: 0 })
    expect(statsFromFrames([])).toEqual([])
  })
})

describe('PPT 化风险粗估', () => {
  it('画面单调（亮度几乎不变、低方差）时风险升高', () => {
    const flat = Array.from({ length: 20 }, () => ({ luma: 128, stddev: 2 }))
    expect(riskFromStats(flat)).not.toHaveLength(0)
    expect(riskFromStats(flat).every(scene => scene.textOnly === true)).toBe(true)
  })

  it('有运动、高方差时不算纯文字场景', () => {
    const lively = Array.from({ length: 20 }, (_, index) => ({ luma: 40 + index * 9, stddev: 45 }))
    expect(riskFromStats(lively).every(scene => scene.textOnly !== true)).toBe(true)
    expect(riskFromStats([])).toEqual([])
  })

  it('逐帧统计与灰度均值一致', () => {
    const frames = [solid(0, 0, 0), solid(200, 200, 200)]
    expect(statsFromFrames(frames)).toEqual(frames.map(frame => frameLuma(frame)))
  })
})
