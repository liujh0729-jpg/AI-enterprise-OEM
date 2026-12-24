/**
 * 拼接布局：把多段素材按顺序或空间并排/画中画拼成一条。
 *
 * 复用 `pipeline/stitch` 的 ffmpeg 参数构造：顺序拼接支持硬切、交叉淡化与黑场过渡；
 * 空间布局支持左右并排、上下堆叠与画中画。执行器负责探测各段真实时长后调用。
 */
import { stitchArgs, type SpatialLayout, type StitchPlan, type Transition } from './stitch.ts'

/** 空间布局的中文名。 */
export const LAYOUT_LABELS: Readonly<Record<SpatialLayout, string>> = {
  'side-by-side': '左右并排',
  stacked: '上下堆叠',
  pip: '画中画',
}

/** 顺序拼接的过渡中文名。 */
export const TRANSITION_LABELS: Readonly<Record<Transition, string>> = {
  cut: '硬切',
  crossfade: '交叉淡化',
  fade: '黑场过渡',
}

/**
 * 构造拼接计划：顺序模式用转场，空间模式用布局。
 * @param options - 模式、转场、布局、画布与各段时长。
 * @returns 完整的 StitchPlan。
 */
export function buildStitchPlan(options: {
  readonly mode: 'sequential' | 'spatial'
  readonly transition?: Transition
  readonly transitionSec?: number
  readonly layout?: SpatialLayout
  readonly width: number
  readonly height: number
  readonly pipScale?: number
  readonly segmentSecs?: readonly number[]
}): StitchPlan {
  const width = Math.max(16, Math.round(options.width / 2) * 2)
  const height = Math.max(16, Math.round(options.height / 2) * 2)
  return {
    mode: options.mode,
    transition: options.transition ?? 'cut',
    transitionSec: Math.max(0.1, options.transitionSec ?? 0.5),
    layout: options.layout ?? 'side-by-side',
    width,
    height,
    pipScale: Math.min(1, Math.max(0.1, options.pipScale ?? 0.4)),
    ...(options.segmentSecs === undefined ? {} : { segmentSecs: options.segmentSecs }),
  }
}

/** 拼接参数 + 输出文件路径。 */
export function stitchCommand(inputs: readonly string[], plan: StitchPlan, target: string): string[] {
  const { args } = stitchArgs(inputs, plan)
  return [...args, '-y', target]
}
