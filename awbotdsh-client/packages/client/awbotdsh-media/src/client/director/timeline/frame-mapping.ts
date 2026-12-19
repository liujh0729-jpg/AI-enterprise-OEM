/**
 * 时间轴编辑器的帧↔像素换算（纯函数）。
 *
 * 所有时间轴编辑器（Dope Sheet、曲线编辑器、序列器、NLA、标记点）
 * 共用同一套视口参数：`zoom` 是每帧像素数，`scroll` 是左边缘的帧号。
 */

/** 时间轴视口：缩放与平移。 */
export interface TimeView {
  /** 每帧像素数；越大越放大。 */
  readonly zoom: number
  /** 左边缘对应的帧号（可为小数，拖动更顺滑）。 */
  readonly scroll: number
}

/** 默认视口：每帧 8 像素，从第 0 帧开始。 */
export const DEFAULT_TIME_VIEW: TimeView = { zoom: 8, scroll: 0 }
const MIN_ZOOM = 1
const MAX_ZOOM = 200

/** 帧号 → 像素 x（相对时间轴内容起点）。 */
export function frameToX(view: TimeView, frame: number): number {
  return (frame - view.scroll) * view.zoom
}

/** 像素 x → 帧号。 */
export function xToFrame(view: TimeView, x: number): number {
  return x / view.zoom + view.scroll
}

/** 像素 x → 对齐到整帧的帧号。 */
export function xToFrameSnapped(view: TimeView, x: number): number {
  return Math.round(xToFrame(view, x))
}

/** 缩放（以光标处帧为锚点，保持光标下的帧不动）。 */
export function zoomAt(view: TimeView, x: number, factor: number): TimeView {
  const anchorFrame = xToFrame(view, x)
  const zoomLevel = clamp(view.zoom * factor, MIN_ZOOM, MAX_ZOOM)
  return { zoom: zoomLevel, scroll: anchorFrame - x / zoomLevel }
}

/** 水平平移（像素）。 */
export function panBy(view: TimeView, deltaPx: number): TimeView {
  return { ...view, scroll: Math.max(0, view.scroll - deltaPx / view.zoom) }
}

/** 把整个范围装进给定宽度。 */
export function fitRange(widthPx: number, start: number, end: number): TimeView {
  const span = Math.max(1, end - start)
  const zoomLevel = clamp(widthPx / span, MIN_ZOOM, MAX_ZOOM)
  return { zoom: zoomLevel, scroll: Math.max(0, start) }
}

/** 两点之间的矩形（用于框选，屏幕坐标）。 */
export interface SelectionRect {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

export function rectFromPoints(ax: number, ay: number, bx: number, by: number): SelectionRect {
  return { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) }
}

export function rectContainsPoint(rect: SelectionRect, x: number, y: number): boolean {
  return x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1
}

/** 关键帧命中：点在菱形关键帧的热区内（以像素中心为准，半径 r）。 */
export function hitKeyframe(rect: SelectionRect, view: TimeView, frame: number, rowCenterY: number, radius = 6): boolean {
  const x = frameToX(view, frame)
  return rectContainsPoint(rect, x, rowCenterY) || (Math.abs(x - rect.x0) <= radius && Math.abs(rowCenterY - rect.y0) <= radius)
}

/** 区间框选：返回与矩形相交的关键帧帧号。 */
export function keysInRect(rect: SelectionRect, view: TimeView, keys: readonly { readonly frame: number; readonly y: number }[]): number[] {
  return keys
    .filter(key => {
      const x = frameToX(view, key.frame)
      return x >= rect.x0 && x <= rect.x1 && key.y >= rect.y0 && key.y <= rect.y1
    })
    .map(key => key.frame)
}

/**
 * 时间刻度：按当前缩放挑一个「好看」的步长（1/2/5/10/…/帧或秒），
 * 保证刻度间距不少于 `minPx` 像素。
 */
export function tickStep(view: TimeView, fps: number, minPx = 40): { readonly stepFrames: number; readonly majorEvery: number } {
  const candidates = [1, 2, 5, 10, 12, 15, 20, 24, 25, 30, 50, 60, 100, 120, 150, 300, 600]
  const minFrames = minPx / view.zoom
  const stepFrames = candidates.find(candidate => candidate >= minFrames) ?? candidates[candidates.length - 1] ?? 600
  // 每 5 个小刻度标一次秒数。
  const majorEvery = Math.max(1, Math.round(fps / Math.max(1, stepFrames)) * 5)
  return { stepFrames, majorEvery }
}

/** 生成可见范围内的刻度位置（帧号）。 */
export function visibleTicks(view: TimeView, widthPx: number, stepFrames: number): number[] {
  const first = Math.max(0, Math.floor(view.scroll / stepFrames) * stepFrames)
  const last = xToFrame(view, widthPx)
  const ticks: number[] = []
  for (let frame = first; frame <= last; frame += stepFrames) ticks.push(frame)
  return ticks
}

/** 数值钳制。 */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
