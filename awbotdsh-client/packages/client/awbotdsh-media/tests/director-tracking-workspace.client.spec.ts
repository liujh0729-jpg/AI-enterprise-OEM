import { describe, expect, it } from 'vitest'
import { rgbHex, rotationEulerOf, tierStats, toStageReconstruction } from '../src/client/director/tracking-workspace/convert.ts'
import type { PipelineResult } from '../src/client/stage/reconstruction/types.ts'
import type { ReconstructionResult, Mat3 } from '../src/client/stage/tracking/types.ts'
import { rodrigues } from '../src/client/stage/tracking/pnp.ts'

function fakeReconstruction(): ReconstructionResult {
  const identity: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]
  return {
    cameras: [
      { frame: 0, rotation: identity, translation: [0, 0, 0], focal: 800, k1: 0, k2: 0, registered: true, reprojectionError: 0.5 },
      { frame: 1, rotation: identity, translation: [0.2, 0, 0], focal: 800, k1: 0, k2: 0, registered: false, reprojectionError: Infinity },
    ],
    points: [
      { xyz: [0, 1, 5], color: [200, 100, 50], observations: [{ frame: 0, x: 10, y: 20 }, { frame: 1, x: 12, y: 20 }] },
    ],
    focal: 800,
    reprojectionError: 0.5,
    scaleAnchor: 1,
    keyframes: [0, 1],
    segments: [{ start: 0, end: 1 }],
  }
}

function fakePipeline(): PipelineResult {
  return {
    segments: [{ start: 0, end: 1 }, { start: 2, end: 3 }],
    keyframes: [0, 1],
    reconstruction: { ...fakeReconstruction(), segments: [{ start: 0, end: 1 }, { start: 2, end: 3 }] },
    tiers: [
      { tier: 1, name: '基础代理', positions: new Float32Array(24), indices: new Uint32Array(36), triangleCount: 12, pointCount: 1 },
      { tier: 2, name: '粗模', positions: new Float32Array(24), indices: new Uint32Array(72), triangleCount: 24, pointCount: 1 },
    ],
    coloredPoints: [{ xyz: [0, 1, 5], color: [200, 100, 50] }],
  }
}

describe('tracking workspace: 结果转换', () => {
  it('颜色转换为十六进制', () => {
    expect(rgbHex([255, 0, 128])).toBe('#ff0080')
    expect(rgbHex([300, -5, 16])).toBe('#ff0010')
  })

  it('旋转矩阵转欧拉角', () => {
    const angle = 0.3
    const rotation = rodrigues([angle, 0, 0]) as unknown as Mat3
    const [x, y, z] = rotationEulerOf(rotation)
    expect(x).toBeCloseTo(angle, 5)
    expect(y).toBeCloseTo(0, 5)
    expect(z).toBeCloseTo(0, 5)
    const identity = rotationEulerOf([1, 0, 0, 0, 1, 0, 0, 0, 1])
    expect(identity).toEqual([0, 0, 0])
  })

  it('管线结果转契约重建结构', () => {
    const converted = toStageReconstruction({ assetId: 'asset-1' as never, width: 640, height: 360, fps: 30, durationSeconds: 2 }, fakePipeline())
    expect(converted.sourceAssetId).toBe('asset-1')
    expect(converted.analysis.keyframes).toEqual([0, 1])
    // 只有注册成功的相机进入解算结果。
    expect(converted.analysis.cameraSolves).toHaveLength(1)
    expect(converted.analysis.cameraSolves[0]!.frame).toBe(0)
    expect(converted.analysis.sparsePoints).toHaveLength(1)
    expect(converted.analysis.sparsePoints[0]!.color).toBe('#c86432')
    expect(converted.analysis.tracks).toHaveLength(2)
    // 段首之后的切点进入 shotCuts（第二段从第 2 帧开始）。
    expect(converted.analysis.shotCuts).toEqual([{ frame: 2 }])
    expect(converted.tiers.filter(tier => tier.enabled).map(tier => tier.tier)).toEqual([1, 2])
    expect(converted.tiers[3]!.enabled).toBe(false)
  })

  it('档位统计', () => {
    expect(tierStats([{ tier: 1, name: '基础代理', positions: new Float32Array(), indices: new Uint32Array(), triangleCount: 12, pointCount: 0 }])).toEqual([{ tier: 1, name: '基础代理', triangleCount: 12 }])
  })
})
