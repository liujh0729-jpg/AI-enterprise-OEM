/**
 * 二维画面几何：画布、视口、缩放平移与字幕安全区。
 *
 * 设计借鉴 Hypit（Apache 2.0 修改版）@hypit/spatial 的职责划分（纯几何、
 * 不拥有媒体或渲染策略），独立实现。
 */

/** 画布尺寸。 */
export interface Canvas {
  readonly width: number
  readonly height: number
}

/** 一个矩形区域（左上角原点）。 */
export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 仿射变换：缩放 + 平移。 */
export interface Affine {
  readonly scale: number
  readonly dx: number
  readonly dy: number
}

/** 字幕安全区（TikTok/Shorts 推荐：上下留出 UI 遮挡区域）。 */
export interface SafeArea {
  readonly top: number
  readonly bottom: number
  readonly side: number
  /** 安全区内可用于字幕的矩形。 */
  readonly rect: Rect
}

function positive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} 必须是正数，收到 ${value}`)
  return value
}

/** 校验并构造画布。 */
export function canvas(width: number, height: number): Canvas {
  return { width: positive(width, '画布宽'), height: positive(height, '画布高') }
}

/** 把源画面等比装进画布（contain），返回内容矩形（居中）。 */
export function contain(source: Canvas, target: Canvas): Rect {
  const scale = Math.min(target.width / source.width, target.height / source.height)
  const width = source.width * scale
  const height = source.height * scale
  return { x: (target.width - width) / 2, y: (target.height - height) / 2, width, height }
}

/** 把源画面等比铺满画布（cover），返回被裁切后可见的源区域。 */
export function coverCrop(source: Canvas, target: Canvas): Rect {
  const scale = Math.max(target.width / source.width, target.height / source.height)
  const width = target.width / scale
  const height = target.height / scale
  return { x: (source.width - width) / 2, y: (source.height - height) / 2, width, height }
}

/**
 * 以某点为中心缩放并平移的仿射变换。
 * @param focus - 缩放中心（画布坐标）。
 * @param scale - 缩放倍数（> 1 放大）。
 * @param pan - 额外平移。
 */
export function zoomAround(focus: { x: number; y: number }, scale: number, pan: { dx?: number; dy?: number } = {}): Affine {
  const s = positive(scale, '缩放倍数')
  return { scale: s, dx: focus.x * (1 - s) + (pan.dx ?? 0), dy: focus.y * (1 - s) + (pan.dy ?? 0) }
}

/** 应用仿射变换到点。 */
export function applyAffine(affine: Affine, point: { x: number; y: number }): { x: number; y: number } {
  return { x: point.x * affine.scale + affine.dx, y: point.y * affine.scale + affine.dy }
}

/** 两个仿射变换的合成：先 inner 再 outer，等价于依次应用 inner、outer。 */
export function composeAffine(outer: Affine, inner: Affine): Affine {
  return {
    scale: outer.scale * inner.scale,
    dx: outer.scale * inner.dx + outer.dx,
    dy: outer.scale * inner.dy + outer.dy,
  }
}

/**
 * 计算字幕安全区。
 * @param size - 画布。
 * @param ratio - 顶部/底部遮挡比例（相对高度）与左右边距比例（相对宽度）。
 */
export function safeArea(size: Canvas, ratio: { top?: number; bottom?: number; side?: number } = {}): SafeArea {
  const top = Math.round(size.height * clamp01(ratio.top ?? 0.08))
  const bottom = Math.round(size.height * clamp01(ratio.bottom ?? 0.18))
  const side = Math.round(size.width * clamp01(ratio.side ?? 0.06))
  const rect: Rect = { x: side, y: top, width: size.width - side * 2, height: size.height - top - bottom }
  if (rect.height <= 0 || rect.width <= 0) throw new Error('安全区为空：遮挡比例过大')
  return { top, bottom, side, rect }
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}
