import { describe, expect, it } from 'vitest'
import { judgeOrientation, rotationFilter, snapDirection, STRICT_CONFIDENCE } from '../src/pipeline/orientation.ts'

const scores = (overrides: Partial<Record<0 | 90 | 180 | 270, number>> = {}) => ({ 0: 0.1, 90: 0.1, 180: 0.1, 270: 0.1, ...overrides })

describe('方向吸附', () => {
  it('取最高置信度的直角', () => {
    expect(snapDirection(scores({ 270: 0.9 }))).toMatchObject({ direction: 270 })
    expect(snapDirection(scores({ 0: 0.8 })).direction).toBe(0)
  })

  it('置信度有上限 1', () => {
    expect(snapDirection({ 0: 1, 90: 1, 180: 1, 270: 1 }).confidence).toBeLessThanOrEqual(1)
  })
})

describe('横倒判定', () => {
  it('至少三帧一致横倒才旋转', () => {
    const frames = [{ direction: 90 as const, confidence: 0.9 }, { direction: 90 as const, confidence: 0.9 }, { direction: 90 as const, confidence: 0.9 }]
    expect(judgeOrientation(frames)).toMatchObject({ rotate: 90, sideways: true })
  })

  it('不足三帧时保留原样', () => {
    expect(judgeOrientation([{ direction: 90, confidence: 0.9 }, { direction: 90, confidence: 0.9 }])).toMatchObject({ rotate: 0, sideways: false })
  })

  it('低置信度帧被忽略', () => {
    const low = { direction: 90 as const, confidence: STRICT_CONFIDENCE - 0.1 }
    expect(judgeOrientation([low, low, low]).sideways).toBe(false)
  })

  it('方向冲突或正值时保留原样', () => {
    expect(judgeOrientation([{ direction: 90, confidence: 0.9 }, { direction: 270, confidence: 0.9 }, { direction: 90, confidence: 0.9 }]).sideways).toBe(false)
    expect(judgeOrientation([{ direction: 0, confidence: 0.9 }, { direction: 90, confidence: 0.9 }, { direction: 90, confidence: 0.9 }]).sideways).toBe(false)
  })
})

describe('旋转滤镜', () => {
  it('每个角度给出对应 ffmpeg 滤镜', () => {
    expect(rotationFilter(0)).toBe('')
    expect(rotationFilter(90)).toBe('transpose=1')
    expect(rotationFilter(180)).toBe('hflip,vflip')
    expect(rotationFilter(270)).toBe('transpose=2')
  })
})
