import { describe, expect, it } from 'vitest'
import {
  cameraFromIntrinsic, focalFromLens, intrinsicMatrix, invertRigid, projectPoints, unproject, pixelRays,
} from '../src/client/stage/unrender/camera.ts'
import { fitOrientation, rotationToEuler, rotationVector } from '../src/client/stage/unrender/orientation.ts'
import { compareImages, findResidualHotspot, maskLandmarks, regionMeanFlicker } from '../src/client/stage/unrender/compare.ts'
import { fitResponse, LUMA, pchip, srgbDecode, srgbEncode } from '../src/client/stage/unrender/response.ts'
import type { ColorChip, LinearImage, SrgbImage } from '../src/client/stage/unrender/response.ts'

/** 构造 RGBA 图像。 */
function image(width: number, height: number, fill: (x: number, y: number) => [number, number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = fill(x, y)
      const offset = (y * width + x) * 4
      data[offset] = r
      data[offset + 1] = g
      data[offset + 2] = b
      data[offset + 3] = a
    }
  }
  return { data, width, height }
}

describe('unrender: 相机投影', () => {
  const camera = {
    fx: 800, fy: 800, cx: 320, cy: 240,
    // 相机位于世界原点、朝世界 -Z 看（Blender 相机约定）。
    cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    width: 640, height: 480,
  }

  it('镜头毫米数换算焦距', () => {
    expect(focalFromLens(35, 36, 1920)).toBeCloseTo(1866.67, 1)
    expect(intrinsicMatrix(camera)).toEqual([800, 0, 320, 0, 800, 240, 0, 0, 1])
    expect(cameraFromIntrinsic([800, 0, 320, 0, 800, 240, 0, 0, 1], 640, 480).fx).toBe(800)
  })

  it('像素射线与主点对齐', () => {
    // 主点像素中心 (319.5, 239.5) 的射线应沿光轴。
    const rays = pixelRays(camera, [319.5, 239.5])
    expect(rays[0]).toBeCloseTo(0, 6)
    expect(rays[1]).toBeCloseTo(0, 6)
    expect(Math.abs(rays[2] ?? 0)).toBeCloseTo(1, 6)
  })

  it('投影与反投影互逆', () => {
    const world = [0.3, -0.2, -5]
    const pixel = projectPoints(camera, world)
    expect(pixel[0]).not.toBeNull()
    const [px = 0, py = 0] = pixel[0] ?? []
    // 反投影时深度取世界点的相机轴向深度（5）。
    const back = unproject(camera, [px, py], 5)
    expect(back[0]).toBeCloseTo(world[0]!, 1)
    expect(back[1]).toBeCloseTo(world[1]!, 1)
    expect(back[2]).toBeCloseTo(world[2]!, 1)
  })

  it('相机后方的点无效，负深度报错', () => {
    expect(projectPoints(camera, [0, 0, 5])[0]).toBeNull()
    expect(() => unproject(camera, [0, 0], -1)).toThrow()
  })

  it('刚体逆变换', () => {
    const inverse = invertRigid(camera.cameraToWorld)
    // 单位变换的逆仍是单位阵。
    expect(inverse[0]).toBeCloseTo(1, 9)
    expect(inverse[3]).toBeCloseTo(0, 9)
    const offset = invertRigid([1, 0, 0, 2, 0, 1, 0, 3, 0, 0, 1, 4])
    expect(offset[3]).toBeCloseTo(-2, 9)
    expect(offset[7]).toBeCloseTo(-3, 9)
    expect(offset[11]).toBeCloseTo(-4, 9)
  })
})

describe('unrender: 朝向拟合', () => {
  it('旋转向量与欧拉角往返', () => {
    const angle = 0.4
    const matrix = rotationVector([0, angle, 0])
    const [x, y, z] = rotationToEuler(matrix)
    expect(x).toBeCloseTo(0, 5)
    expect(y).toBeCloseTo(angle, 5)
    expect(z).toBeCloseTo(0, 5)
  })

  it('从平行线段恢复旋转', () => {
    // 已知旋转：绕 y 轴 10°、x 轴 5°。
    const truth = rotationVector([0.05, 0.1, 0])
    const project = (world: readonly [number, number, number]): [number, number] => {
      const local = [
        truth[0] * world[0] + truth[1] * world[1] + truth[2] * world[2],
        truth[3] * world[0] + truth[4] * world[1] + truth[5] * world[2],
        truth[6] * world[0] + truth[7] * world[1] + truth[8] * world[2],
      ]
      const z = local[2]! - 8
      return [(local[0]! / -z) * 700 + 320, (local[1]! / -z) * 700 + 240]
    }
    // 沿某世界轴、经过给定起点的平行线段：世界坐标 origin + t·axis，
    // 这样线段所在直线才真正指向该轴的消失点。
    const line = (axis: 0 | 1 | 2, origin: readonly [number, number, number]): [number, number, number, number] => {
      const at = (t: number): [number, number, number] => {
        const point: [number, number, number] = [...origin]
        point[axis] += t
        return point
      }
      const [ax, ay] = project(at(-1))
      const [bx, by] = project(at(1))
      return [ax, ay, bx, by]
    }
    const fit = fitOrientation(
      {
        x: { segments: [line(0, [0, 0, 0]), line(0, [0, 0.5, 0.2])] },
        y: { segments: [line(1, [0, 0, 0]), line(1, [0.3, 0, 0.1])] },
      },
      [700, 0, 320, 0, 700, 240, 0, 0, 1],
      rotationVector([0.04, 0.08, 0]),
    )
    // 两轴约束下 x/y 残差在亚像素级。
    expect(fit.rmsPx.x).toBeLessThan(0.5)
    expect(fit.rmsPx.y).toBeLessThan(0.5)
    // 线段方向没有正负，消失点整体取反是等价解：按列比较方向（允许整体符号）。
    for (let column = 0; column < 3; column += 1) {
      let dot = 0
      for (let row = 0; row < 3; row += 1) dot += (fit.worldToCamera[row * 3 + column] ?? 0) * (truth[row * 3 + column] ?? 0)
      expect(Math.abs(dot)).toBeGreaterThan(0.97)
    }
  })

  it('少于两个轴时报错', () => {
    expect(() => fitOrientation({ x: { segments: [[0, 0, 10, 0]] } }, [1, 0, 0, 0, 1, 0, 0, 0, 1], [1, 0, 0, 0, 1, 0, 0, 0, 1])).toThrow()
  })
})

describe('unrender: 画面对比', () => {
  const reference = image(20, 10, x => [x * 10, 100, 100, 255])
  const same = image(20, 10, x => [x * 10, 100, 100, 255])
  const shifted = image(20, 10, x => [(x + 1) * 10, 100, 100, 255])

  it('完全一致时误差为 0、PSNR 无穷', () => {
    const metrics = compareImages({ reference, render: same })
    expect(metrics.mae).toBe(0)
    expect(metrics.mse).toBe(0)
    expect(metrics.psnr).toBe(Number.POSITIVE_INFINITY)
    expect(metrics.iou).toBeNull()
  })

  it('有差异时误差为正且有界', () => {
    const metrics = compareImages({ reference, render: shifted })
    expect(metrics.mae).toBeGreaterThan(0)
    expect(metrics.mse).toBeGreaterThan(0)
    expect(metrics.psnr).toBeLessThan(Number.POSITIVE_INFINITY)
  })

  it('剪影 IoU', () => {
    const referenceMask = new Uint8Array(200).fill(0)
    const renderMask = new Uint8Array(200).fill(0)
    for (let i = 0; i < 100; i += 1) referenceMask[i] = 1
    for (let i = 50; i < 150; i += 1) renderMask[i] = 1
    const metrics = compareImages({ reference, render: same, referenceMask, renderMask })
    expect(metrics.intersection).toBe(50)
    expect(metrics.union).toBe(150)
    expect(metrics.iou).toBeCloseTo(1 / 3, 6)
  })

  it('尺寸不一致报错', () => {
    expect(() => compareImages({ reference, render: image(10, 10, () => [0, 0, 0, 255]) })).toThrow()
  })

  it('剪影量度', () => {
    const mask = new Uint8Array(10 * 10)
    // 第 2~6 行，每行从 x=3 开始、宽度逐行 +1，但不越出图像。
    for (let y = 2; y <= 6; y += 1) {
      for (let x = 3; x <= 4 + y && x < 10; x += 1) mask[y * 10 + x] = 1
    }
    const landmarks = maskLandmarks(mask, 10, 10)
    expect(landmarks?.top).toBe(2)
    expect(landmarks?.bottom).toBe(6)
    expect(landmarks?.widestRow).toBe(5)
    expect(landmarks?.maxRowWidth).toBe(7)
    expect(maskLandmarks(new Uint8Array(100), 10, 10)).toBeNull()
  })

  it('残差热区落在差异最大的位置', () => {
    const flat = image(40, 40, () => [50, 50, 50, 255])
    const patch = image(40, 40, (x, y) => (x >= 25 && x < 32 && y >= 25 && y < 32 ? [250, 250, 250, 255] : [50, 50, 50, 255]))
    const hotspot = findResidualHotspot(flat, patch, { width: 8, height: 8 }, { sigma: 1, threshold: 0.1 })
    expect(hotspot).not.toBeNull()
    expect(hotspot!.x).toBeGreaterThanOrEqual(21)
    expect(hotspot!.x).toBeLessThanOrEqual(28)
    expect(hotspot!.y).toBeGreaterThanOrEqual(21)
  })

  it('区域闪烁测量', () => {
    const mask = new Uint8Array(4).fill(1)
    const frames = [new Uint8Array([10, 10, 10, 10]), new Uint8Array([12, 12, 12, 12]), new Uint8Array([14, 14, 14, 14])]
    const result = regionMeanFlicker(frames, mask)
    expect(result.meanTrace).toEqual([10, 12, 14])
    expect(result.secondDifference).toEqual([0])
    expect(result.rmsSecondDifference).toBe(0)
    expect(() => regionMeanFlicker(frames.slice(0, 2), mask)).toThrow()
  })
})

describe('unrender: 响应曲线', () => {
  it('sRGB 编解码互逆', () => {
    for (const value of [0, 0.1, 0.5, 0.9, 1]) expect(srgbDecode(srgbEncode(value))).toBeCloseTo(value, 9)
    expect(LUMA[0] + LUMA[1] + LUMA[2]).toBeCloseTo(1, 9)
  })

  it('PCHIP 过节点且单调', () => {
    const xs = [0, 1, 2, 3]
    const ys = [0, 0.2, 0.9, 1]
    const curve = pchip(xs, ys)
    for (let i = 0; i < xs.length; i += 1) expect(curve(xs[i]!)).toBeCloseTo(ys[i]!, 9)
    let previous = curve(0)
    for (let x = 0; x <= 3; x += 0.05) {
      const value = curve(x)
      expect(value).toBeGreaterThanOrEqual(previous - 1e-9)
      previous = value
    }
    expect(curve(-1)).toBe(0)
    expect(curve(10)).toBe(1)
  })

  it('拟合能恢复近似的曝光与曲线', () => {
    // 合成数据：线性渲染 = 参考反编码后除以 2^0.5，色块覆盖不同亮度。
    const width = 60
    const height = 40
    const chips: ColorChip[] = []
    const linearData = new Float32Array(width * height * 4)
    const refData = new Uint8ClampedArray(width * height * 4)
    const levels = [0.05, 0.15, 0.35, 0.55, 0.75, 0.95]
    levels.forEach((level, index) => {
      const x0 = (index % 3) * 20
      const y0 = Math.floor(index / 3) * 20
      chips.push({ box: [x0, y0, x0 + 20, y0 + 20], family: `f${index}` })
      for (let y = y0; y < y0 + 20; y += 1) {
        for (let x = x0; x < x0 + 20; x += 1) {
          const offset = (y * width + x) * 4
          const encoded = level
          const linear = srgbDecode(encoded) / 2 ** 0.5
          linearData[offset] = linear
          linearData[offset + 1] = linear
          linearData[offset + 2] = linear
          linearData[offset + 3] = 1
          refData[offset] = Math.round(encoded * 255)
          refData[offset + 1] = Math.round(encoded * 255)
          refData[offset + 2] = Math.round(encoded * 255)
          refData[offset + 3] = 255
        }
      }
    })
    const linear: LinearImage = { data: linearData, width, height }
    const reference: SrgbImage = { data: refData, width, height }
    const fit = fitResponse(linear, reference, chips, {
      model: 'luminance_curve',
      whiteBalance: [1, 1, 1],
      curveIn: [0, 0.25, 0.5, 0.75, 1],
      curveOut: [0, 0.25, 0.5, 0.75, 1],
      fitExposure: true,
    })
    expect(fit.exposureEv).toBeGreaterThan(0.2)
    expect(fit.exposureEv).toBeLessThan(0.8)
    expect(fit.fitMae).toBeLessThan(8)
    expect(fit.curveOut).toHaveLength(5)
  })
})
