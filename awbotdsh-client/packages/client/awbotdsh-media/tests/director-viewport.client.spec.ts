import { describe, expect, it } from 'vitest'
import {
  beginAxisDrag, dragTransform, nextSelection, rayFromCamera, rectContains, rectFromPoints, screenToNdc, snapValue,
} from '../src/client/director/viewport/gizmo.ts'
import {
  aabbCenter, aabbOf, aabbRadius, focus, frontView, localView, orbit, orbitPosition, pan, topView, zoom,
  type OrbitState,
} from '../src/client/director/viewport/navigation.ts'
import { framePercent, planVideoSync, referenceLayout, referenceTime, safeRects, frameRect } from '../src/client/director/viewport/overlay.ts'
import { horizontalFovDegrees, verticalFovDegrees, verticalFovFromLens } from '../src/client/stage/unrender/camera.ts'
import {
  boxCorners, boxesInRect, boxesIntersect, hoverTarget, pickTopmost, projectBox, projectPoint,
  type PickCandidate, type Vec3,
} from '../src/client/director/viewport/picking.ts'

const VIEW: OrbitState = { target: [0, 1, 0], azimuth: 0.4, elevation: 0.3, distance: 8 }

describe('viewport: gizmo 纯函数', () => {
  it('屏幕坐标转 NDC', () => {
    expect(screenToNdc(0, 0, 100, 50)).toEqual([-1, 1])
    expect(screenToNdc(100, 50, 100, 50)).toEqual([1, -1])
    expect(screenToNdc(50, 25, 100, 50)).toEqual([0, 0])
  })

  it('由相机生成射线', () => {
    const ray = rayFromCamera([0, 0, 5], [0, 0], 50, 1)
    expect(ray.origin).toEqual([0, 0, 5])
    // 屏幕中心射线大致朝 -z。
    expect(ray.direction[2]).toBeLessThan(0)
  })

  it('轴向拖拽沿轴移动', () => {
    const ray = rayFromCamera([0, 0, 5], [0.1, 0], 50, 1)
    const begun = beginAxisDrag(ray, [0, 0, 0], [1, 0, 0])
    expect(begun).not.toBeNull()
    if (!begun) return
    const moved = dragTransform(rayFromCamera([0.2, 0, 5], [0.1, 0], 50, 1), {
      mode: 'translate',
      axis: 'x',
      start: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      drag: begun,
      snap: 0,
    })
    expect(moved.position[0]).not.toBe(0)
    expect(moved.position[1]).toBe(0)
    expect(moved.position[2]).toBe(0)
  })

  it('吸附到整数倍', () => {
    expect(snapValue(0.26, 0.5)).toBe(0.5)
    expect(snapValue(0.24, 0.5)).toBe(0)
    expect(snapValue(1.2, 0)).toBe(1.2)
  })

  it('多选语义', () => {
    expect(nextSelection(['a'], 'b', false)).toEqual(['b'])
    expect(nextSelection(['a'], 'b', true)).toEqual(['a', 'b'])
    expect(nextSelection(['a', 'b'], 'b', true)).toEqual(['a'])
  })

  it('框选命中', () => {
    const rect = rectFromPoints(10, 10, 2, 4)
    expect(rectContains(rect, 5, 5)).toBe(true)
    expect(rectContains(rect, 50, 5)).toBe(false)
  })
})

describe('viewport: 导航数学', () => {
  it('环绕不改变目标与距离', () => {
    const next = orbit(VIEW, 30, 10)
    expect(next.target).toEqual(VIEW.target)
    expect(next.distance).toBeCloseTo(VIEW.distance, 6)
    expect(next.azimuth).not.toBe(VIEW.azimuth)
  })

  it('缩放与平移', () => {
    expect(zoom(VIEW, 100).distance).toBeGreaterThan(VIEW.distance)
    expect(zoom(VIEW, -100).distance).toBeLessThan(VIEW.distance)
    const panned = pan(VIEW, 20, 0)
    expect(panned.distance).toBeCloseTo(VIEW.distance, 6)
    expect(panned.target).not.toEqual(VIEW.target)
  })

  it('环绕位置在球面上', () => {
    const position = orbitPosition(VIEW)
    const dx = position[0] - VIEW.target[0]
    const dy = position[1] - VIEW.target[1]
    const dz = position[2] - VIEW.target[2]
    expect(Math.hypot(dx, dy, dz)).toBeCloseTo(VIEW.distance, 4)
  })

  it('标准视图与聚焦', () => {
    expect(frontView(VIEW).azimuth).toBeCloseTo(0, 6)
    expect(topView(VIEW).elevation).toBeGreaterThan(1)
    const focused = focus(VIEW, [2, 0, 0], 3)
    expect(focused.target).toEqual([2, 0, 0])
    expect(focused.distance).toBeGreaterThanOrEqual(3)
  })

  it('包围盒与局部视图', () => {
    const box = aabbOf([[0, 0, 0], [2, 4, 6]])
    expect(box).toEqual({ min: [0, 0, 0], max: [2, 4, 6] })
    expect(aabbCenter(box!)).toEqual([1, 2, 3])
    expect(aabbRadius(box!)).toBeGreaterThan(0)
    expect(localView(VIEW, [])).toBeNull()
    expect(localView(VIEW, [[1, 1, 1]])).not.toBeNull()
  })
})

describe('viewport: 叠层', () => {
  it('画框按比例适配', () => {
    const percent = framePercent({ width: 1600, height: 800 }, 16 / 9)
    // 容器比画框更宽：高度占满、左右居中留边。
    expect(percent.top).toBeCloseTo(0, 3)
    expect(percent.height).toBeCloseTo(100, 3)
    expect(percent.left).toBeGreaterThan(0)
    expect(percent.width).toBeLessThan(100)
    expect(percent.left * 2 + percent.width).toBeCloseTo(100, 3)
  })

  it('安全框内缩', () => {
    const frame = frameRect({ width: 160, height: 90 }, 16 / 9)
    const safe = safeRects(frame)
    expect(safe.action.width).toBeLessThan(frame.width)
    expect(safe.title.width).toBeLessThan(safe.action.width)
  })

  it('参考素材布局与逐帧同步', () => {
    const layout = referenceLayout({ left: 0, top: 0, width: 100, height: 50 }, { scale: 2, x: 0, y: 0, opacity: 1.5 })
    expect(layout.width).toBe(200)
    expect(layout.opacity).toBe(1)
    expect(referenceTime(24, 24)).toBeCloseTo(1, 6)
    expect(referenceTime(48, 24, 1.5)).toBeLessThan(1.5)
    const plan = planVideoSync(30, 30, 2, true, { duration: 10 })
    expect(plan.seekTo).not.toBeNull()
  })
})

describe('viewport: 拾取纯函数', () => {
  // 简单透视：w = -z（相机在原点朝 -Z），x/y 直接按 w 归一。
  const PERSPECTIVE: number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0]
  const VIEWPORT = { width: 200, height: 100 }
  const CENTER_CORNER: Vec3 = [0, 0, -5]

  const candidate = (id: string, x: number, y: number, width: number, height: number, depth: number): PickCandidate =>
    ({ id, box: { x, y, width, height }, depth })

  it('包围盒角点：轴对齐盒展开为 8 个角点', () => {
    const corners = boxCorners([-1, -1, -5], [1, 1, -5])
    expect(corners).toHaveLength(8)
    expect(corners).toContainEqual([-1, -1, -5])
    expect(corners).toContainEqual([1, 1, -5])
  })

  it('投影：相机前方点得到 NDC 与深度', () => {
    const projected = projectPoint(CENTER_CORNER, PERSPECTIVE)
    expect(projected).not.toBeNull()
    expect(projected!.x).toBeCloseTo(0, 6)
    expect(projected!.y).toBeCloseTo(0, 6)
    expect(projected!.w).toBeCloseTo(5, 6)
  })

  it('投影：相机后方（w <= 0）返回 null，且不产生非有限值', () => {
    expect(projectPoint([0, 0, 5], PERSPECTIVE)).toBeNull()
    expect(projectPoint([0, 0, 0], PERSPECTIVE)).toBeNull()
    expect(projectPoint([0, 0, -1], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toBeNull()
  })

  it('projectBox：角点映射到屏幕包围盒', () => {
    const corners = boxCorners([-1, -1, -6], [1, 1, -4])
    const box = projectBox(corners, PERSPECTIVE, VIEWPORT)
    expect(box).not.toBeNull()
    // 最近的角 z=-4 投影最大：ndc ±0.25 → 屏幕 75..125、37.5..62.5。
    expect(box!.x).toBeCloseTo(75, 6)
    expect(box!.width).toBeCloseTo(50, 6)
    expect(box!.y).toBeCloseTo(37.5, 6)
    expect(box!.height).toBeCloseTo(25, 6)
  })

  it('projectBox：全部角点在相机后方时剔除为 null，部分可见时只用可见角点', () => {
    expect(projectBox(boxCorners([-1, -1, 4], [1, 1, 6]), PERSPECTIVE, VIEWPORT)).toBeNull()
    const mixed = projectBox(boxCorners([-1, -1, -2], [1, 1, 2]), PERSPECTIVE, VIEWPORT)
    expect(mixed).not.toBeNull()
    // z=+2 的角点被剔除，只剩 z=-2 的投影（ndc ±0.5 → 屏幕 50..150）。
    expect(mixed!.x).toBeCloseTo(50, 6)
    expect(mixed!.width).toBeCloseTo(100, 6)
  })

  it('pickTopmost：命中时取深度最小者，盒外返回 undefined', () => {
    const candidates = [candidate('far', 0, 0, 100, 100, 9), candidate('near', 0, 0, 100, 100, 2), candidate('mid', 0, 0, 100, 100, 5)]
    expect(pickTopmost(candidates, 10, 10)).toBe('near')
    expect(pickTopmost(candidates, 500, 500)).toBeUndefined()
  })

  it('pickTopmost：空候选返回 undefined，边界点算命中', () => {
    expect(pickTopmost([], 0, 0)).toBeUndefined()
    expect(pickTopmost([candidate('a', 10, 10, 20, 20, 1)], 10, 30)).toBe('a')
    expect(pickTopmost([candidate('a', 10, 10, 20, 20, 1)], 9.9, 20)).toBeUndefined()
  })

  it('深度排序稳定：同深度按 id 排序', () => {
    const same = [candidate('b', 0, 0, 10, 10, 1), candidate('a', 0, 0, 10, 10, 1), candidate('c', 0, 0, 10, 10, 0)]
    expect(pickTopmost(same, 5, 5)).toBe('c')
    expect(boxesInRect(same, { x: 0, y: 0, width: 10, height: 10 })).toEqual(['c', 'a', 'b'])
  })

  it('hoverTarget 与点选取同一个最前对象', () => {
    const candidates = [candidate('x', 0, 0, 50, 50, 4), candidate('y', 0, 0, 50, 50, 1)]
    expect(hoverTarget(candidates, 25, 25)).toBe('y')
    expect(hoverTarget(candidates, 80, 80)).toBeUndefined()
  })

  it('boxesInRect：相交与包含都算命中，按深度排序', () => {
    const candidates = [
      candidate('partial', 90, 0, 50, 20, 3),
      candidate('inside', 10, 10, 10, 10, 1),
      candidate('outside', 500, 500, 10, 10, 0),
      candidate('containsRect', 0, 0, 400, 400, 2),
    ]
    const ids = boxesInRect(candidates, { x: 5, y: 5, width: 100, height: 20 })
    expect(ids).toEqual(['inside', 'containsRect', 'partial'])
    expect(boxesInRect(candidates, { x: 600, y: 600, width: 1, height: 1 })).toEqual([])
    expect(boxesInRect([], { x: 0, y: 0, width: 10, height: 10 })).toEqual([])
  })

  it('boxesIntersect：贴边算相交，分离不算', () => {
    expect(boxesIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 5, width: 10, height: 10 })).toBe(true)
    expect(boxesIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 10.1, y: 0, width: 10, height: 10 })).toBe(false)
  })
})

describe('viewport: 镜头视场角（unrender 相机数学）', () => {
  it('35mm 镜头在 16:9 画幅下小于 50mm 镜头', () => {
    const wide = verticalFovFromLens(35, 16 / 9)
    const tele = verticalFovFromLens(50, 16 / 9)
    expect(wide).toBeGreaterThan(tele)
    // 35mm 全画幅 16:9 的垂直视角约 30°。
    expect(wide).toBeGreaterThan(25)
    expect(wide).toBeLessThan(35)
  })

  it('方形画幅的垂直视角大于宽画幅', () => {
    expect(verticalFovFromLens(35, 1)).toBeGreaterThan(verticalFovFromLens(35, 2.39))
  })

  it('水平/垂直视场角与焦距互逆', () => {
    const width = 1920
    const height = 1080
    const fx = 1200
    const fov = horizontalFovDegrees(fx, width)
    expect(fx).toBeCloseTo(width / 2 / Math.tan((fov * Math.PI) / 360), 6)
    const vfov = verticalFovDegrees(fx, height)
    expect(vfov).toBeLessThan(fov)
  })
})
