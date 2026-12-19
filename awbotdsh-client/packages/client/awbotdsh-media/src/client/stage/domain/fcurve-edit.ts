/**
 * F-Curve 编辑（纯函数）：对一条曲线做增删改、手柄调整与区间缩放/平移。
 *
 * 语义：
 * - 所有函数不可变：返回新曲线，入参永不修改；无实际变化时返回原曲线。
 * - 关键帧始终按帧号升序；同帧冲突时后写入者覆盖（与 {@link sortedKeypoints} 一致）。
 * - `index` 指排序后的下标：越界、非整数或空曲线时安全返回原曲线。
 * - 手柄随所属关键帧移动/缩放/平移，保持相对位置。
 * - 非有限数值（NaN/Infinity）一律视为非法，返回原曲线。
 *
 * 只依赖契约类型与 {@link sortedKeypoints}，宿主与浏览器共用。
 */

import type {
  StageFCurve,
  StageFCurveInterpolation,
  StageFCurveKeypoint,
  StageHandle,
} from '../../../contract/stage.ts'
import { sortedKeypoints } from './fcurve.ts'

/** 数值是否可用（排除 NaN 与 ±Infinity）。 */
const usable = (...values: readonly number[]): boolean => values.every(value => Number.isFinite(value))

/** 用新的关键帧列表重建曲线；按帧去重排序后落盘为规范形态。 */
function withKeypoints(curve: StageFCurve, keypoints: readonly StageFCurveKeypoint[]): StageFCurve {
  const byFrame = new Map<number, StageFCurveKeypoint>()
  for (const key of keypoints) {
    if (!usable(key.frame, key.value)) continue
    byFrame.set(key.frame, key)
  }
  return { ...curve, keypoints: [...byFrame.values()].sort((a, b) => a.frame - b.frame) }
}

/** 取排序后下标处关键帧；越界返回 undefined。 */
function keyAt(curve: StageFCurve, index: number): StageFCurveKeypoint | undefined {
  if (!Number.isInteger(index) || index < 0) return undefined
  return sortedKeypoints(curve)[index]
}

/** 是否落在闭区间内。 */
const inRange = (frame: number, startFrame: number, endFrame: number): boolean =>
  frame >= Math.min(startFrame, endFrame) && frame <= Math.max(startFrame, endFrame)

/**
 * 插入关键帧；同帧已有关键帧时整条覆盖。
 *
 * @param curve - 原曲线（不修改）。
 * @param keypoint - 新关键帧；帧号或值非有限时返回原曲线。
 * @returns 按帧排序后的新曲线。
 */
export function insertKeypoint(curve: StageFCurve, keypoint: StageFCurveKeypoint): StageFCurve {
  if (!usable(keypoint.frame, keypoint.value)) return curve
  const keys = sortedKeypoints(curve).filter(key => key.frame !== keypoint.frame)
  return withKeypoints(curve, [...keys, keypoint])
}

/**
 * 移动关键帧到目标帧并改写数值；目标帧已有其他关键帧时被覆盖。
 *
 * @param curve - 原曲线。
 * @param index - 排序后的下标。
 * @param frame - 目标帧号。
 * @param value - 新数值。
 * @returns 新曲线；下标越界或数值非法时返回原曲线。
 */
export function moveKeypoint(curve: StageFCurve, index: number, frame: number, value: number): StageFCurve {
  const source = keyAt(curve, index)
  if (!source || !usable(frame, value)) return curve
  const keys = sortedKeypoints(curve).filter((_, at) => at !== index)
  const delta = frame - source.frame
  const moved: StageFCurveKeypoint = {
    ...source,
    frame,
    value,
    ...(source.handleLeft ? { handleLeft: { frame: source.handleLeft.frame + delta, value: source.handleLeft.value } } : {}),
    ...(source.handleRight ? { handleRight: { frame: source.handleRight.frame + delta, value: source.handleRight.value } } : {}),
  }
  return withKeypoints(curve, [...keys.filter(key => key.frame !== frame), moved])
}

/**
 * 设置关键帧插值。
 *
 * @param curve - 原曲线。
 * @param index - 排序后的下标。
 * @param interpolation - 新插值方式。
 * @returns 新曲线；下标越界时返回原曲线。
 */
export function setKeypointInterpolation(curve: StageFCurve, index: number, interpolation: StageFCurveInterpolation): StageFCurve {
  if (!keyAt(curve, index)) return curve
  const keys = sortedKeypoints(curve).map((key, at) => (at === index ? { ...key, interpolation } : key))
  return withKeypoints(curve, keys)
}

/**
 * 设置关键帧一侧的贝塞尔手柄。
 *
 * @param curve - 原曲线。
 * @param index - 排序后的下标。
 * @param side - `left` 为入段手柄，`right` 为出段手柄。
 * @param handle - 手柄坐标（帧/值同一坐标系）。
 * @returns 新曲线；下标越界或手柄坐标非法时返回原曲线。
 */
export function setHandle(curve: StageFCurve, index: number, side: 'left' | 'right', handle: StageHandle): StageFCurve {
  if (!keyAt(curve, index) || !usable(handle.frame, handle.value)) return curve
  const keys = sortedKeypoints(curve).map((key, at) => (at === index
    ? { ...key, ...(side === 'left' ? { handleLeft: { frame: handle.frame, value: handle.value } } : { handleRight: { frame: handle.frame, value: handle.value } }) }
    : key))
  return withKeypoints(curve, keys)
}

/**
 * 删除关键帧。
 *
 * @param curve - 原曲线。
 * @param index - 排序后的下标。
 * @returns 新曲线（可能为空曲线）；下标越界时返回原曲线。
 */
export function deleteKeypoint(curve: StageFCurve, index: number): StageFCurve {
  if (!keyAt(curve, index)) return curve
  return withKeypoints(curve, sortedKeypoints(curve).filter((_, at) => at !== index))
}

/** 缩放区间内的一帧：帧围绕区间起点成比例，值按乘数缩放。 */
const scaleFrame = (frame: number, startFrame: number, frameFactor: number): number => startFrame + (frame - startFrame) * frameFactor

const scaleHandle = (handle: StageHandle | undefined, startFrame: number, frameFactor: number, valueFactor: number): StageHandle | undefined =>
  handle ? { frame: scaleFrame(handle.frame, startFrame, frameFactor), value: handle.value * valueFactor } : undefined

/**
 * 缩放 `[startFrame, endFrame]` 内的关键帧（含手柄），区间外保持不变。
 *
 * 帧以区间起点为原点按 `frameFactor` 缩放，值（与手柄纵向）按 `valueFactor` 缩放。
 *
 * @param curve - 原曲线。
 * @param startFrame - 区间起点（包含）。
 * @param endFrame - 区间终点（包含；小于起点时自动交换）。
 * @param frameFactor - 帧方向比例；须为正有限数。
 * @param valueFactor - 值方向比例；须为有限数。
 * @returns 新曲线；参数非法或没有关键帧落在区间内时返回原曲线。
 */
export function scaleKeyRange(
  curve: StageFCurve,
  startFrame: number,
  endFrame: number,
  frameFactor: number,
  valueFactor: number,
): StageFCurve {
  if (!usable(startFrame, endFrame, frameFactor, valueFactor) || frameFactor <= 0) return curve
  const origin = Math.min(startFrame, endFrame)
  const end = Math.max(startFrame, endFrame)
  let touched = false
  const keys = sortedKeypoints(curve).map((key) => {
    if (!inRange(key.frame, origin, end)) return key
    touched = true
    const handleLeft = scaleHandle(key.handleLeft, origin, frameFactor, valueFactor)
    const handleRight = scaleHandle(key.handleRight, origin, frameFactor, valueFactor)
    return {
      ...key,
      frame: scaleFrame(key.frame, origin, frameFactor),
      value: key.value * valueFactor,
      ...(handleLeft ? { handleLeft } : {}),
      ...(handleRight ? { handleRight } : {}),
    }
  })
  return touched ? withKeypoints(curve, keys) : curve
}

/**
 * 平移 `[startFrame, endFrame]` 内的关键帧（含手柄），区间外保持不变。
 *
 * @param curve - 原曲线。
 * @param startFrame - 区间起点（包含）。
 * @param endFrame - 区间终点（包含；小于起点时自动交换）。
 * @param deltaFrames - 帧偏移量；可为负。
 * @returns 新曲线；参数非法或没有关键帧落在区间内时返回原曲线。
 */
export function shiftKeyRange(curve: StageFCurve, startFrame: number, endFrame: number, deltaFrames: number): StageFCurve {
  if (!usable(startFrame, endFrame, deltaFrames)) return curve
  const origin = Math.min(startFrame, endFrame)
  const end = Math.max(startFrame, endFrame)
  let touched = false
  const shift = (handle: StageHandle | undefined): StageHandle | undefined =>
    handle ? { frame: handle.frame + deltaFrames, value: handle.value } : undefined
  const keys = sortedKeypoints(curve).map((key) => {
    if (!inRange(key.frame, origin, end)) return key
    touched = true
    const handleLeft = shift(key.handleLeft)
    const handleRight = shift(key.handleRight)
    return {
      ...key,
      frame: key.frame + deltaFrames,
      ...(handleLeft ? { handleLeft } : {}),
      ...(handleRight ? { handleRight } : {}),
    }
  })
  return touched ? withKeypoints(curve, keys) : curve
}
