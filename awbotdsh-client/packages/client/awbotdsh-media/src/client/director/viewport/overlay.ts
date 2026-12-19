/**
 * 视口叠加层绘制 helper（纯函数）：画框 / 安全框比例、参考视频逐帧同步、
 * 网格与坐标轴刻度、统计信息文本。
 *
 * 只算几何与数值，不创建 DOM；组件拿到结果后写 style 或画到 canvas。
 */

export interface FrameSize {
  readonly width: number
  readonly height: number
}

/** 画幅字符串 → 宽高比；`custom:W:H` 取两段数值，非法时回退 16:9。 */
export function aspectOf(aspect: string): number {
  const custom = aspect.match(/^custom:([0-9.]+):([0-9.]+)$/u)
  if (custom) {
    const w = Number(custom[1])
    const h = Number(custom[2])
    return w > 0 && h > 0 ? w / h : 16 / 9
  }
  const parts = aspect.split(':').map(Number)
  return parts.length === 2 && parts[0]! > 0 && parts[1]! > 0 ? parts[0]! / parts[1]! : 16 / 9
}

/** 在容器内按比例内接画框（留边距），居中。 */
export function fitFrame(container: FrameSize, aspect: number, padding = 0): FrameSize & { left: number; top: number } {
  const width = Math.max(1, container.width - padding * 2)
  const height = Math.max(1, container.height - padding * 2)
  const ratio = aspect > 0 ? aspect : 16 / 9
  const fitted = width / height > ratio
    ? { width: height * ratio, height }
    : { width, height: width / ratio }
  return {
    width: fitted.width,
    height: fitted.height,
    left: (container.width - fitted.width) / 2,
    top: (container.height - fitted.height) / 2,
  }
}

/** 画框矩形（相对容器左上角，像素）。 */
export interface FrameRect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export function frameRect(container: FrameSize, aspect: number, padding = 0): FrameRect {
  const fitted = fitFrame(container, aspect, padding)
  return { left: fitted.left, top: fitted.top, width: fitted.width, height: fitted.height }
}

/** 画框比例（占容器宽高的百分比），供 CSS 叠加层使用。 */
export function framePercent(container: FrameSize, aspect: number): FrameRect {
  const rect = frameRect(container, aspect)
  return {
    left: (rect.left / Math.max(1, container.width)) * 100,
    top: (rect.top / Math.max(1, container.height)) * 100,
    width: (rect.width / Math.max(1, container.width)) * 100,
    height: (rect.height / Math.max(1, container.height)) * 100,
  }
}

/** 安全框：动作安全（90%）与标题安全（80%），以及十字中心线。 */
export const SAFE_AREA = { action: 0.9, title: 0.8 } as const

export function safeRects(frame: FrameRect): { action: FrameRect; title: FrameRect } {
  const inset = (ratio: number): FrameRect => ({
    left: frame.left + (frame.width * (1 - ratio)) / 2,
    top: frame.top + (frame.height * (1 - ratio)) / 2,
    width: frame.width * ratio,
    height: frame.height * ratio,
  })
  return { action: inset(SAFE_AREA.action), title: inset(SAFE_AREA.title) }
}

/** 画框内的三分线（2 横 2 竖）位置，百分比。 */
export function thirdsLines(): { vertical: readonly number[]; horizontal: readonly number[] } {
  return { vertical: [100 / 3, 200 / 3], horizontal: [100 / 3, 200 / 3] }
}

/**
 * 参考视频/图片叠加的位置尺寸：按 `scale` 缩放画框，`x`/`y` 是画框宽高的百分比偏移，
 * `opacity` 直接给透明度。
 */
export function referenceLayout(
  frame: FrameRect,
  reference: { readonly scale: number; readonly x: number; readonly y: number; readonly opacity: number },
): FrameRect & { opacity: number } {
  const scale = Math.max(0.05, reference.scale)
  const width = frame.width * scale
  const height = frame.height * scale
  return {
    left: frame.left + (frame.width - width) / 2 + (frame.width * reference.x) / 100,
    top: frame.top + (frame.height - height) / 2 + (frame.height * reference.y) / 100,
    width,
    height,
    opacity: Math.min(1, Math.max(0, reference.opacity)),
  }
}

/** 参考素材逐帧同步：视频按帧号换算时间（秒），图片恒为 0。 */
export function referenceTime(frame: number, fps: number, durationSeconds?: number): number {
  const time = frame / Math.max(1, fps)
  return durationSeconds === undefined ? time : Math.min(Math.max(0, durationSeconds - 1e-3), time)
}

/** 视频元素需要的同步动作：目标时间差超过阈值才 seek，避免每帧都跳。 */
export interface VideoSyncPlan {
  readonly seekTo: number | null
  readonly play: boolean
}

export function planVideoSync(
  frame: number,
  fps: number,
  currentTime: number,
  paused: boolean,
  options: { readonly playing?: boolean; readonly duration?: number; readonly seekThreshold?: number } = {},
): VideoSyncPlan {
  const target = referenceTime(frame, fps, options.duration)
  const threshold = options.seekThreshold ?? 1 / Math.max(1, fps) / 2
  const drift = Math.abs(currentTime - target)
  const seekTo = drift > threshold ? target : null
  // 播放中若视频暂停且没有明显漂移，则让它继续播放；暂停时始终暂停。
  const play = options.playing === true && (paused || seekTo !== null)
  return { seekTo, play }
}

/** 网格线：以相机平移为单位的可变密度，避免远处线过密。 */
export interface GridPlan {
  readonly step: number
  readonly majorEvery: number
  readonly extent: number
}

const GRID_BASE_STEPS: readonly number[] = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100]

/** 根据可视高度挑一档网格间距：屏幕上的线间距保持在 12~120 像素。 */
export function gridPlan(viewHeightWorld: number, pixels: number, extent = 60): GridPlan {
  const target = Math.max(1e-6, viewHeightWorld / Math.max(1, pixels) * 24)
  let step = GRID_BASE_STEPS[GRID_BASE_STEPS.length - 1]!
  for (const candidate of GRID_BASE_STEPS) {
    if (candidate >= target) {
      step = candidate
      break
    }
  }
  return { step, majorEvery: step === 0.1 ? 10 : 5, extent }
}

/** 坐标轴颜色：X 红、Y 绿、Z 蓝（与 Blender 一致）。 */
export const AXIS_COLORS = { x: '#e0605a', y: '#7ec25a', z: '#5a8fe0' } as const

export type AxisName = keyof typeof AXIS_COLORS

/** 轴端点（世界单位）与标签。 */
export function axisTicks(length = 1): ReadonlyArray<{ axis: AxisName; end: readonly [number, number, number]; color: string }> {
  return [
    { axis: 'x', end: [length, 0, 0], color: AXIS_COLORS.x },
    { axis: 'y', end: [0, length, 0], color: AXIS_COLORS.y },
    { axis: 'z', end: [0, 0, length], color: AXIS_COLORS.z },
  ]
}

/** 统计信息：对象数、选中数、三角面数与帧号。 */
export interface ViewportStats {
  readonly objects: number
  readonly selected: number
  readonly triangles?: number
  readonly frame?: number
  readonly fps?: number
}

export function statsText(stats: ViewportStats): string {
  const parts = [
    `对象 ${stats.objects}`,
    `选中 ${stats.selected}`,
  ]
  if (stats.triangles !== undefined) parts.push(`三角面 ${stats.triangles}`)
  if (stats.frame !== undefined) parts.push(`帧 ${stats.frame}`)
  if (stats.fps !== undefined) parts.push(`${stats.fps}fps`)
  return parts.join(' · ')
}

/** 框选命中：对象屏幕包围盒与选择矩形相交即算选中。 */
export function rectIntersects(a: FrameRect, b: FrameRect): boolean {
  return a.left <= b.left + b.width && b.left <= a.left + a.width
    && a.top <= b.top + b.height && b.top <= a.top + a.height
}
