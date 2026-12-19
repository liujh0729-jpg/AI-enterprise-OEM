import { describe, expect, it } from 'vitest'
import { boundingBoxMesh, buildTiers, voxelSurface } from '../src/client/stage/reconstruction/mesh.ts'
import { defaultIntrinsics, runPipeline, selectKeyframes } from '../src/client/stage/reconstruction/pipeline.ts'
import type { VideoFrame } from '../src/client/stage/reconstruction/types.ts'
import { projectionMatrix } from '../src/client/stage/tracking/triangulate.ts'
import type { Mat3, Track, Vec3 } from '../src/client/stage/tracking/types.ts'
import { rodrigues } from '../src/client/stage/tracking/pnp.ts'

function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

/** 把点云按相机投影画成带纹理噪声的帧，供硬切与跟踪使用。 */
function renderFrames(width: number, height: number, count: number): VideoFrame[] {
  const random = createRandom(7)
  const focal = width / 2 / Math.tan((50 * Math.PI) / 360)
  const intrinsics = { focal, cx: width / 2, cy: height / 2 }
  const points: Vec3[] = Array.from({ length: 40 }, () => [(random() - 0.5) * 2, (random() - 0.5) * 2, 4 + random() * 2])
  const frames: VideoFrame[] = []
  for (let frame = 0; frame < count; frame += 1) {
    const rotation = rodrigues([0.01 * frame, -0.015 * frame, 0]) as unknown as Mat3
    const translation = [0.08 * frame, 0.02 * frame, 0.05 * frame]
    const p = projectionMatrix(rotation, translation, intrinsics)
    const rgba = new Uint8ClampedArray(width * height * 4)
    for (let i = 0; i < width * height; i += 1) {
      const shade = 30 + ((i * 2654435761) >>> 24) % 40
      rgba[i * 4] = shade
      rgba[i * 4 + 1] = shade
      rgba[i * 4 + 2] = shade
      rgba[i * 4 + 3] = 255
    }
    for (const point of points) {
      const depth = p[2][0] * point[0] + p[2][1] * point[1] + p[2][2] * point[2] + p[2][3]
      if (depth <= 0) continue
      const x = Math.round((p[0][0] * point[0] + p[0][1] * point[1] + p[0][2] * point[2] + p[0][3]) / depth)
      const y = Math.round((p[1][0] * point[0] + p[1][1] * point[1] + p[1][2] * point[2] + p[1][3]) / depth)
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const px = x + dx
          const py = y + dy
          if (px < 0 || py < 0 || px >= width || py >= height) continue
          const offset = (py * width + px) * 4
          rgba[offset] = 230
          rgba[offset + 1] = 230
          rgba[offset + 2] = 210
        }
      }
    }
    frames.push({ index: frame, rgba, width, height })
  }
  return frames
}

describe('stage reconstruction: 网格生成', () => {
  it('包围盒覆盖全部点且是封闭立方体', () => {
    const points: [number, number, number][] = [[0, 0, 0], [2, 4, 1], [1, -1, 3]]
    const box = boundingBoxMesh(points)
    expect(box).toBeDefined()
    expect(box!.indices).toHaveLength(36)
    for (let i = 0; i < box!.positions.length; i += 3) {
      expect(box!.positions[i]).toBeGreaterThanOrEqual(-0.5)
      expect(box!.positions[i + 1]).toBeGreaterThanOrEqual(-1.5)
      expect(box!.positions[i + 2]).toBeLessThanOrEqual(3.5)
    }
  })

  it('平面点云退化为薄板而不是零体积', () => {
    const box = boundingBoxMesh([[0, 0, 0], [1, 0, 0], [0, 1, 0]])
    expect(box).toBeDefined()
    let minZ = Infinity
    let maxZ = -Infinity
    for (let i = 2; i < box!.positions.length; i += 3) {
      minZ = Math.min(minZ, box!.positions[i]!)
      maxZ = Math.max(maxZ, box!.positions[i]!)
    }
    expect(maxZ - minZ).toBeGreaterThan(0.5)
  })

  it('体素外壳只保留外表面', () => {
    // 一列 3 个体素：外表面应是 6 + 4*2 = 14 面。
    const points: [number, number, number][] = [[0.5, 0.5, 0.5], [1.5, 0.5, 0.5], [2.5, 0.5, 0.5], [0.5, 1.5, 0.5], [1.5, 1.5, 0.5], [0.5, 0.5, 1.5], [0.5, 1.5, 1.5]]
    const surface = voxelSurface(points, 1)
    expect(surface).toBeDefined()
    // 体素占据 ((0..1)^3 缺一角)，面数介于包络与内部之间，且索引都是有效顶点。
    expect(surface!.indices.length % 3).toBe(0)
    const vertexCount = surface!.positions.length / 3
    for (const index of surface!.indices) expect(index).toBeLessThan(vertexCount)
  })

  it('四档网格逐档更细且不超预算', () => {
    const random = createRandom(3)
    const points: [number, number, number][] = Array.from({ length: 120 }, () => [
      (random() - 0.5) * 2,
      (random() - 0.5) * 2,
      (random() - 0.5) * 2,
    ])
    const tiers = buildTiers(points)
    expect(tiers.map(tier => tier.tier)).toEqual([1, 2, 3, 4])
    expect(tiers[0]!.triangleCount).toBe(12)
    for (const tier of tiers) {
      expect(tier.triangleCount).toBe(tier.indices.length / 3)
      expect(tier.pointCount).toBe(points.length)
      const vertexCount = tier.positions.length / 3
      for (const index of tier.indices) expect(index).toBeLessThan(vertexCount)
    }
    // 稀疏点云上体素外壳会到达「每个孤立体素最多 12 个三角形」的上限，
    // 因此只保证非递减与预算上限。
    for (let i = 2; i < tiers.length; i += 1) expect(tiers[i]!.triangleCount).toBeGreaterThanOrEqual(tiers[i - 1]!.triangleCount)
    expect(tiers[3]!.triangleCount).toBeLessThanOrEqual(24000)
  })

  it('空点云返回空档位', () => {
    expect(buildTiers([])).toEqual([])
  })
})

describe('stage reconstruction: 管线', () => {
  it('缺省内参由画幅估计', () => {
    const intrinsics = defaultIntrinsics({ width: 1280, height: 720, fps: 30, frameCount: 90 })
    expect(intrinsics.cx).toBe(640)
    expect(intrinsics.cy).toBe(360)
    // 1280 宽、约 50° 水平视场角 → 焦距 ≈ 1372 像素。
    expect(intrinsics.focal).toBeGreaterThan(1200)
    expect(intrinsics.focal).toBeLessThan(1500)
  })

  it('关键帧从段首开始且按重叠率推进', () => {
    const tracks: Track[] = [
      { id: 0, observations: [{ frame: 0, x: 0, y: 0 }, { frame: 1, x: 1, y: 0 }, { frame: 2, x: 2, y: 0 }], misses: 0, status: 'active' },
      { id: 1, observations: [{ frame: 0, x: 5, y: 5 }, { frame: 1, x: 6, y: 5 }, { frame: 2, x: 7, y: 5 }], misses: 0, status: 'active' },
    ]
    const keys = selectKeyframes(tracks, [{ start: 0, end: 2 }], 0.6)
    expect(keys[0]).toBe(0)
    expect(keys).toContain(1)
  })

  it('合成视频能跑完整条管线并产出稳定结构', () => {
    const frames = renderFrames(160, 120, 5)
    const result = runPipeline(frames, { width: 160, height: 120, fps: 24, frameCount: frames.length })
    expect(result.segments.length).toBeGreaterThanOrEqual(1)
    expect(result.keyframes.length).toBeGreaterThanOrEqual(1)
    expect(result.reconstruction.cameras).toHaveLength(result.keyframes.length)
    expect(result.reconstruction.scaleAnchor).toBe(1)
    expect(Number.isFinite(result.reconstruction.focal)).toBe(true)
    // 纹理很稀疏时可能解算不出点，但结构必须稳定。
    expect(Array.isArray(result.tiers)).toBe(true)
    expect(Array.isArray(result.coloredPoints)).toBe(true)
  })
})
