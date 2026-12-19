/**
 * CRT / 录像带后期效果：把视觉规格参数化成 ffmpeg 滤镜串。
 *
 * 视觉规格参考 Lemo-Opuscar（MIT）core/post/crt.js 的着色器参数（扫描线、栅格、
 * 色度模糊、红移、光晕、暗角、噪点、闪烁），独立实现为 ffmpeg 滤镜组合。
 * 上游是 WebGL 着色器，这里用标准 ffmpeg 滤镜做近似；没有等价滤镜的效果在
 * 字段注释里说明。
 */

/** CRT 参数，全部 0-1（redShift 为像素数）。 */
export interface CrtPreset {
  /** 扫描线强度：暗行间隔。 */
  readonly scanlines: number
  /** RGB 荧光栅格强度。 */
  readonly grille: number
  /** 色度横向拖影（磁带色度带宽远低于亮度）。 */
  readonly chromaBleed: number
  /** 红色通道向右偏移的像素数。 */
  readonly redShift: number
  /** 高光溢出/光晕。 */
  readonly bloom: number
  /** 四角压暗。 */
  readonly vignette: number
  /** 噪点。 */
  readonly noise: number
  /** 亮度抖动。 */
  readonly flicker: number
}

/** 内置预设。 */
export const CRT_PRESETS: Readonly<Record<'vhs' | 'crt' | 'subtle', CrtPreset>> = {
  // 老式录像带：模糊、红移、噪点重，扫描线轻。
  vhs: { scanlines: 0.18, grille: 0.08, chromaBleed: 0.7, redShift: 2, bloom: 0.35, vignette: 0.3, noise: 0.35, flicker: 0.15 },
  // 显示器：扫描线与栅格明显，暗角重。
  crt: { scanlines: 0.45, grille: 0.35, chromaBleed: 0.15, redShift: 1, bloom: 0.25, vignette: 0.45, noise: 0.08, flicker: 0.06 },
  // 轻微做旧，适合口播。
  subtle: { scanlines: 0.12, grille: 0.05, chromaBleed: 0.1, redShift: 0, bloom: 0.15, vignette: 0.12, noise: 0.05, flicker: 0.02 },
}

/** 夹到 0-1；非有限值按 0。 */
const clamp01 = (value: number): number => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0)

/** 规整预设：所有字段夹取到合法范围。 */
export function normalizePreset(preset: CrtPreset): CrtPreset {
  return {
    scanlines: clamp01(preset.scanlines),
    grille: clamp01(preset.grille),
    chromaBleed: clamp01(preset.chromaBleed),
    redShift: Math.min(8, Math.max(0, Math.round(Number.isFinite(preset.redShift) ? preset.redShift : 0))),
    bloom: clamp01(preset.bloom),
    vignette: clamp01(preset.vignette),
    noise: clamp01(preset.noise),
    flicker: clamp01(preset.flicker),
  }
}

/**
 * 生成 ffmpeg 的 `-vf` 滤镜串。
 * 只使用标准滤镜（eq、noise、rgbashift、vignette、unsharp、drawgrid、fade）。
 * - 扫描线：drawgrid 画细横线，颜色透明度随 scanlines 调。
 * - 栅格：drawgrid 画竖线近似 RGB 栅格（真实着色器按子像素分色，ffmpeg 做不到）。
 * - 色度拖影：横向 boxblur 近似（真实实现只糊色度，这里整体轻微模糊）。
 * - 红移：rgbashift=rh=<px>。
 * - 光晕：unsharp 提亮边缘。
 * - 暗角：vignette。
 * - 噪点：noise。
 * - 闪烁：eq 亮度轻微变化（静态近似；逐帧闪烁需要表达式，这里用 brightness 固定偏移）。
 * @param preset - 参数（会先规整）。
 * @param frame - 画面尺寸，供 drawgrid 计算格子大小。
 * @returns 以逗号连接的滤镜串；参数全为 0 时返回空串。
 */
export function crtFilter(preset: CrtPreset, frame: { width: number; height: number } = { width: 1920, height: 1080 }): string {
  const p = normalizePreset(preset)
  const filters: string[] = []
  if (p.chromaBleed > 0) filters.push(`boxblur=luma_radius=${Math.max(1, Math.round(p.chromaBleed * 3))}:luma_power=1`)
  if (p.redShift > 0) filters.push(`rgbashift=rh=${p.redShift}:bh=-${p.redShift}`)
  if (p.bloom > 0) filters.push(`unsharp=5:5:${(p.bloom * 1.2).toFixed(2)}:5:5:0.0`)
  if (p.scanlines > 0) {
    const cell = Math.max(2, Math.round(frame.height / 240))
    filters.push(`drawgrid=width=iw:height=${cell}:thickness=1:color=black@${(p.scanlines * 0.5).toFixed(2)}`)
  }
  if (p.grille > 0) {
    const cell = Math.max(2, Math.round(frame.width / 240))
    filters.push(`drawgrid=width=${cell}:height=ih:thickness=1:color=black@${(p.grille * 0.25).toFixed(2)}`)
  }
  if (p.vignette > 0) filters.push(`vignette=angle=PI/${Math.max(2, Math.round(3 + (1 - p.vignette) * 4))}`)
  if (p.noise > 0) filters.push(`noise=alls=${Math.round(p.noise * 60)}:allf=t`)
  if (p.flicker > 0 || p.bloom > 0) {
    const brightness = (p.flicker * 0.06).toFixed(3)
    filters.push(`eq=brightness=${brightness}:contrast=${(1 + p.bloom * 0.05).toFixed(3)}:saturation=${(1 + p.chromaBleed * 0.08).toFixed(3)}`)
  }
  return filters.join(',')
}

/**
 * 开机亮线动画：从黑场淡入的时长（秒）。
 * 上游是 CRT 开机的水平亮线展开；ffmpeg 侧用 `fade=in` 近似。
 * @param durationSec - 成片时长，动画不超过其 10%。
 * @returns 淡入时长（秒，至少 0.1，最多 1）。
 */
export function powerOnFade(durationSec: number): number {
  const total = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0
  return Math.min(1, Math.max(0.1, total * 0.1))
}
