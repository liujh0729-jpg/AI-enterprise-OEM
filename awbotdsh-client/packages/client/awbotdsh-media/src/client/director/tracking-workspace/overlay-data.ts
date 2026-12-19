/**
 * 跟踪结果的界面投影（纯函数）。
 *
 * 把 `StageReconstruction.analysis` 整理成能直接画在视频预览上的叠加元素：
 * 指定帧的跟踪点、相机路径、关键帧与可播放的时间点。不依赖 DOM。
 */

import type { StageReconstruction } from '../../../contract/stage.ts'

/** 视频尺度下的一个跟踪点（像素）。 */
export interface TrackDot {
  readonly trackId: string
  readonly x: number
  readonly y: number
}

/** 一段相机路径（世界坐标折线）。 */
export type CameraPath = readonly (readonly [number, number, number])[]

/**
 * 某一帧上的跟踪点。
 *
 * @param reconstruction 重建结果
 * @param frame 帧号
 * @returns 该帧的全部轨迹观测
 */
export function trackDotsAtFrame(reconstruction: StageReconstruction | undefined, frame: number): TrackDot[] {
  const tracks = reconstruction?.analysis.tracks ?? []
  const dots: TrackDot[] = []
  for (const point of tracks) {
    if (point.frame === frame) dots.push({ trackId: point.trackId, x: point.x, y: point.y })
  }
  return dots
}

/**
 * 已解算相机的世界路径（按帧排序）。
 *
 * @param reconstruction 重建结果
 */
export function cameraPath(reconstruction: StageReconstruction | undefined): CameraPath {
  const solves = reconstruction?.analysis.cameraSolves ?? []
  return [...solves].sort((a, b) => a.frame - b.frame).map(solve => solve.position)
}

/**
 * 关键帧列表（去重升序）。
 *
 * @param reconstruction 重建结果
 */
export function keyframeList(reconstruction: StageReconstruction | undefined): number[] {
  return [...new Set(reconstruction?.analysis.keyframes ?? [])].sort((a, b) => a - b)
}

/**
 * 给定帧在视频里的播放时间（秒）。
 *
 * @param frame 帧号
 * @param fps 帧率
 */
export function frameTime(frame: number, fps: number): number {
  return Math.max(0, frame) / Math.max(1, fps)
}

/**
 * 从 8 位 RGBA 帧数据取样某像素的亮度（0..255）；越界返回 0。
 *
 * @param rgba 交错 RGBA
 * @param width 宽
 * @param x 像素 x
 * @param y 像素 y
 */
export function lumaAt(rgba: ArrayLike<number>, width: number, x: number, y: number): number {
  const offset = (Math.round(y) * width + Math.round(x)) * 4
  const r = rgba[offset] ?? 0
  const g = rgba[offset + 1] ?? 0
  const b = rgba[offset + 2] ?? 0
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * 参考帧与渲染帧的并排对比摘要（给界面的文字）。
 *
 * @param mae 平均绝对误差（0..1）
 * @param iou 剪影 IoU（0..1）或 null
 */
export function compareSummaryText(mae: number, iou: number | null): string {
  const maeText = `MAE ${(mae * 255).toFixed(1)}`
  const iouText = iou === null ? '' : ` · IoU ${iou.toFixed(3)}`
  return `${maeText}${iouText}`
}
