import { describe, expect, it } from 'vitest'
import { buildPyramid, toGray } from '../src/client/stage/tracking/gray.ts'
import { detectCorners } from '../src/client/stage/tracking/corners.ts'
import { trackPointForwardBackward } from '../src/client/stage/tracking/klt.ts'
import { TrackManager } from '../src/client/stage/tracking/tracks.ts'
import { detectShotCut, segmentShots } from '../src/client/stage/tracking/shot-cut.ts'
import { selectKeyframe, trackOverlap } from '../src/client/stage/tracking/camera-solve.ts'
import type { GrayImage, Track } from '../src/client/stage/tracking/types.ts'

/** 确定性伪随机数（LCG），测试可复现。 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

/** 生成平滑随机纹理的灰度图：粗网格随机值双线性放大，低频结构利于 KLT。 */
function texturedImage(width: number, height: number, seed: number): GrayImage {
  const random = createRandom(seed)
  const cell = 8
  const gw = Math.ceil(width / cell) + 1
  const gh = Math.ceil(height / cell) + 1
  const grid = Float32Array.from({ length: gw * gh }, () => random() * 255)
  const data = new Float32Array(width * height)
  for (let y = 0; y < height; y += 1) {
    const gy = y / cell
    const y0 = Math.floor(gy)
    const wy = gy - y0
    for (let x = 0; x < width; x += 1) {
      const gx = x / cell
      const x0 = Math.floor(gx)
      const wx = gx - x0
      const top = (grid[y0 * gw + x0] ?? 0) * (1 - wx) + (grid[y0 * gw + x0 + 1] ?? 0) * wx
      const bottom = (grid[(y0 + 1) * gw + x0] ?? 0) * (1 - wx) + (grid[(y0 + 1) * gw + x0 + 1] ?? 0) * wx
      data[y * width + x] = top * (1 - wy) + bottom * wy
    }
  }
  return { data, width, height }
}

/** 平移图像（像素向下取整），越界部分填 0。 */
function translate(image: GrayImage, dx: number, dy: number): GrayImage {
  const data = new Float32Array(image.width * image.height)
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const sx = x - dx
      const sy = y - dy
      if (sx < 0 || sy < 0 || sx >= image.width || sy >= image.height) continue
      data[y * image.width + x] = image.data[sy * image.width + sx] ?? 0
    }
  }
  return { data, width: image.width, height: image.height }
}

describe('stage tracking: 灰度与金字塔', () => {
  it('RGBA 转灰度并保留尺寸', () => {
    const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 255])
    const gray = toGray(rgba, 2, 2)
    expect(gray.width).toBe(2)
    expect(gray.height).toBe(2)
    expect(gray.data[0]).toBeCloseTo(0.299 * 255, 3)
    expect(gray.data[1]).toBeCloseTo(0.587 * 255, 3)
    expect(gray.data[2]).toBeCloseTo(0.114 * 255, 3)
    expect(gray.data[3]).toBe(0)
  })

  it('金字塔层数减半且不低于 1 层', () => {
    const pyramid = buildPyramid(texturedImage(64, 48, 1), 4)
    expect(pyramid.levels).toHaveLength(4)
    expect(pyramid.levels[0]?.width).toBe(64)
    expect(pyramid.levels[1]?.width).toBe(32)
    expect(pyramid.levels[2]?.width).toBe(16)
    expect(pyramid.levels[3]?.width).toBe(8)
    expect(buildPyramid(texturedImage(8, 8, 2), 4).levels.length).toBeGreaterThanOrEqual(1)
  })
})

describe('stage tracking: 角点与光流', () => {
  it('角点数量受限且间距满足约束', () => {
    const image = texturedImage(96, 96, 3)
    const corners = detectCorners(image, { maxCorners: 40, minDistance: 6 })
    const count = corners.points.length / 2
    expect(count).toBeGreaterThan(5)
    expect(count).toBeLessThanOrEqual(40)
    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        const dx = (corners.points[i * 2] ?? 0) - (corners.points[j * 2] ?? 0)
        const dy = (corners.points[i * 2 + 1] ?? 0) - (corners.points[j * 2 + 1] ?? 0)
        expect(dx * dx + dy * dy).toBeGreaterThanOrEqual(36 - 1e-9)
      }
    }
  })

  it('多帧平移下光流轨迹稳定', () => {
    const base = texturedImage(120, 100, 4)
    const corners = detectCorners(base, { maxCorners: 30, minDistance: 8 })
    const manager = new TrackManager({ maxMisses: 2, minTrackLength: 3 })
    let previous = buildPyramid(base, 3)
    let frame = 0
    const offsets: [number, number][] = [[2, 1], [3, 2], [4, 2], [5, 3]]
    const initial = corners
    manager.step(frame, Array.from({ length: 0 }, () => ({ ok: false, point: [0, 0] as const })), initial)
    for (const [dx, dy] of offsets) {
      frame += 1
      const current = translate(base, dx, dy)
      const pyramid = buildPyramid(current, 3)
      const active = manager.tracks.filter(track => track.status === 'active')
      const results = active.map(track => {
        const last = track.observations[track.observations.length - 1]
        if (!last) return { ok: false, point: [0, 0] as const, fbError: 0 }
        const result = trackPointForwardBackward(previous, pyramid, [last.x, last.y], { halfWindow: 7, maxIterations: 20 }, 1.5)
        return { ok: result.ok, point: result.point, fbError: result.fbError }
      })
      manager.step(frame, results, detectCorners(current, { maxCorners: 30, minDistance: 8 }))
      previous = pyramid
    }
    const survivors = manager.tracks.filter(track => track.observations.length >= 4)
    expect(survivors.length).toBeGreaterThanOrEqual(4)
    for (const track of survivors) {
      const first = track.observations[0]!
      const last = track.observations[track.observations.length - 1]!
      // 整体位移应接近累计平移（5,3）；整数像素硬平移不是带限信号，
      // 纹理周期为 8 像素，多帧累积允许每帧约 0.5 像素的估计误差。
      expect(Math.abs(last.x - first.x - 5)).toBeLessThan(2.5)
      expect(Math.abs(last.y - first.y - 3)).toBeLessThan(2.5)
    }
  })

  it('轨迹丢失后退役', () => {
    const manager = new TrackManager({ maxMisses: 2 })
    manager.step(0, [], { points: new Float32Array([10, 10]), scores: new Float32Array([1]) })
    manager.step(1, [{ ok: false, point: [0, 0] }], { points: new Float32Array(0), scores: new Float32Array(0) })
    expect(manager.tracks[0]?.status).toBe('lost')
    manager.step(2, [{ ok: false, point: [0, 0] }], { points: new Float32Array(0), scores: new Float32Array(0) })
    expect(manager.tracks[0]?.status).toBe('retired')
    expect(manager.prune()).toBe(1)
  })
})

describe('stage tracking: 硬切与关键帧', () => {
  it('不同画面判定为切，相同画面不切', () => {
    const bright = texturedImage(64, 64, 5)
    const dark: GrayImage = { data: bright.data.map(value => value * 0.05), width: 64, height: 64 }
    expect(detectShotCut(bright, bright).cut).toBe(false)
    const cut = detectShotCut(bright, dark, { histogramThreshold: 0.35 })
    expect(cut.histogramDiff).toBeGreaterThan(0.5)
    expect(cut.cut).toBe(true)
    // 简单平移不应被当成硬切。
    expect(detectShotCut(bright, translate(bright, 3, 2)).cut).toBe(false)
  })

  it('相位相关峰值在同画面平移时更高', () => {
    const bright = texturedImage(32, 32, 6)
    const shifted = translate(bright, 2, 1)
    const other = texturedImage(32, 32, 7)
    const withShift = detectShotCut(bright, shifted, { usePhaseCorrelation: true, histogramThreshold: 0 })
    const withOther = detectShotCut(bright, other, { usePhaseCorrelation: true, histogramThreshold: 0 })
    expect(withShift.correlation).toBeGreaterThan(withOther.correlation)
  })

  it('分段与关键帧选择按重叠率', () => {
    const imageA = texturedImage(48, 48, 8)
    const imageB: GrayImage = { data: imageA.data.map(() => 255), width: 48, height: 48 }
    expect(segmentShots([imageA, imageA, imageB, imageB])).toHaveLength(2)
    const track = (id: number, frames: number[]): Track => ({
      id,
      observations: frames.map(frame => ({ frame, x: 0, y: 0 })),
      misses: 0,
      status: 'active',
    })
    const tracks = [track(0, [0, 1, 2]), track(1, [0, 1]), track(2, [0, 3]), track(3, [4])]
    expect(trackOverlap(tracks, 0, 1)).toBe(1)
    // 帧 3 只有 1 条轨迹，其中 1 条与帧 0 共享：1 / min(3, 1) = 1。
    expect(trackOverlap(tracks, 0, 3)).toBe(1)
    expect(trackOverlap(tracks, 1, 2)).toBe(1)
    expect(trackOverlap(tracks, 0, 4)).toBe(0)
    expect(trackOverlap(tracks, 2, 3)).toBe(0)
    expect(selectKeyframe(tracks, [1, 2, 3], 0, { minOverlap: 0.6 })).toBe(1)
    expect(selectKeyframe(tracks, [4], 0, { minOverlap: 0.6 })).toBeUndefined()
  })
})
