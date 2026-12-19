/**
 * 多轨拼接布局：顺序拼接、交叉淡化转场与空间并排布局。
 *
 * 设计借鉴 OpenMontage（AGPLv3）tools/video/video_stitch.py 的能力划分
 * （顺序 / 转场 / 空间），按 ffmpeg filter 规格独立实现。
 */

/** 转场类型。 */
export type Transition = 'cut' | 'crossfade' | 'fade'

/** 空间布局。 */
export type SpatialLayout = 'side-by-side' | 'stacked' | 'pip'

/** 一段输入素材。 */
export interface StitchSegment {
  /** 文件绝对路径。 */
  readonly path: string
  readonly durationSec?: number
}

/** 拼接计划。 */
export interface StitchPlan {
  readonly mode: 'sequential' | 'spatial'
  readonly transition: Transition
  /** 转场时长（秒），仅 crossfade/fade 有意义。 */
  readonly transitionSec: number
  readonly layout: SpatialLayout
  /** 输出画布。 */
  readonly width: number
  readonly height: number
  /** PIP 布局中内嵌画面的缩放比例（0-1）。 */
  readonly pipScale: number
  /** 各段时长（秒）；有值时 xfade 偏移按真实时长累加，缺省按 5 秒估。 */
  readonly segmentSecs?: readonly number[]
}

/** 默认计划。 */
export const DEFAULT_STITCH_PLAN: StitchPlan = {
  mode: 'sequential',
  transition: 'cut',
  transitionSec: 0.5,
  layout: 'side-by-side',
  width: 1080,
  height: 1920,
  pipScale: 0.4,
}

/**
 * 构造 ffmpeg 参数：按计划生成 filter_complex 与输出参数。
 * @param inputs - 输入素材路径（2 段以上）。
 * @param plan - 拼接计划。
 * @returns `{ args, videoLabel }`；args 不含最终输出文件。
 */
export function stitchArgs(inputs: readonly string[], plan: StitchPlan = DEFAULT_STITCH_PLAN): { args: string[]; filter: string } {
  if (inputs.length < 2) throw new Error('拼接至少需要两段素材')
  const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)
  const width = even(plan.width)
  const height = even(plan.height)
  const inputArgs = inputs.flatMap(path => ['-i', path])
  if (plan.mode === 'spatial') return spatialArgs(inputs, plan, inputArgs, width, height)
  const { transition, transitionSec } = plan
  const filters: string[] = inputs.map((_, index) => `[${index}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1[v${index}]`)
  let last = '[v0]'
  let offset = 0
  for (let index = 1; index < inputs.length; index += 1) {
    const next = `[x${index}]`
    if (transition === 'cut') {
      filters.push(`${last}[v${index}]concat=n=2:v=1:a=0${next}`)
    } else {
      const fade = transition === 'crossfade' ? 'fade' : 'fadeblack'
      const duration = Math.max(0.1, transitionSec)
      filters.push(`${last}[v${index}]xfade=transition=${fade}:duration=${duration}:offset=${offset.toFixed(3)}${next}`)
    }
    offset += Math.max(durationFloor(plan, index), 0) - (transition === 'cut' ? 0 : Math.max(0.1, transitionSec))
    last = next
  }
  return { args: [...inputArgs, '-filter_complex', filters.join(';'), '-map', last, '-pix_fmt', 'yuv420p'], filter: filters.join(';') }
}

/** 第 index 段的时长下限：有真实时长用真实值，否则按 5 秒估。 */
function durationFloor(plan: StitchPlan, index: number): number {
  const real = plan.segmentSecs?.[index - 1]
  return typeof real === 'number' && Number.isFinite(real) && real > 0 ? real : 5
}

function spatialArgs(
  inputs: readonly string[],
  plan: StitchPlan,
  inputArgs: string[],
  width: number,
  height: number,
): { args: string[]; filter: string } {
  const pair = inputs.slice(0, 2)
  const filters: string[] = pair.map((_, index) => `[${index}:v]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1[s${index}]`)
  if (plan.layout === 'side-by-side') {
    const half = width / 2
    filters.push(`[s0]scale=${half}:${height}[a0]`, `[s1]scale=${half}:${height}[a1]`, '[a0][a1]hstack=inputs=2[v]')
  } else if (plan.layout === 'stacked') {
    const half = height / 2
    filters.push(`[s0]scale=${width}:${half}[a0]`, `[s1]scale=${width}:${half}[a1]`, '[a0][a1]vstack=inputs=2[v]')
  } else {
    const scale = Math.min(1, Math.max(0.1, plan.pipScale))
    const pipW = Math.round((width * scale) / 2) * 2
    const pipH = Math.round((height * scale) / 2) * 2
    filters.push(`[s1]scale=${pipW}:${pipH}[pip]`, '[s0][pip]overlay=W-w-40:H-h-40[v]')
  }
  return { args: [...inputArgs.slice(0, 4), '-filter_complex', filters.join(';'), '-map', '[v]', '-pix_fmt', 'yuv420p'], filter: filters.join(';') }
}
