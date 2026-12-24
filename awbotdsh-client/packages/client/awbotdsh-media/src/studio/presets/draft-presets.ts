/**
 * 调色 / 特效预设 → 草稿片段参数（纯函数）。
 *
 * 把 `studio/color` 的调色参数与 `studio/effects` 的特效参数换算成草稿片段
 * 可表达的字段（关键帧、转场、蒙版、动画），不能直接表达的部分明确列出，
 * 由调用方提示用户到剪映里做。
 */

import type { Keyframe, Mask, TextAnimation, Transition } from '../../tools/aipddcut/types.ts'
import type { CurvePoint } from '../color/grade.ts'

/** HSL 调整参数（与 `adjustHsl` 的入参一致）。 */
export interface HslAdjust {
  readonly hueShift: number
  readonly saturationScale: number
  readonly lightnessDelta: number
}

/** 片段可写字段的子集（与 `ClipPatch` 一致）。 */
export interface ClipPreset {
  readonly scale?: number
  readonly transformX?: number
  readonly transformY?: number
  readonly rotation?: number
  readonly volume?: number
  readonly fadeInMs?: number
  readonly fadeOutMs?: number
  readonly keyframes?: readonly Keyframe[]
  readonly transition?: Transition
  readonly mask?: Mask
}

/** 套用调色后的结果：能写进草稿的字段 + 需要用户在剪映里完成的项。 */
export interface GradePresetResult {
  readonly patch: ClipPreset
  /** 草稿格式不支持的项，写成可读说明。 */
  readonly unsupported: string[]
}

/**
 * 调色参数 → 片段补丁。
 *
 * 草稿片段没有颜色调整字段，所以可表达的是：
 * - 曝光（lift/gamma/gain 合成的亮度变化）→ 通过关键帧的 opacity 近似；
 * - 暗角 → 圆形蒙版（羽化）。
 * 其余（LUT、曲线、HSL）写进 `unsupported`，如实告知。
 */
export function gradeToClipPreset(
  grade: { curves?: readonly CurvePoint[]; hsl?: HslAdjust; exposure?: number; vignette?: number },
  clipDurationMs: number,
): GradePresetResult {
  const patch: Record<string, unknown> = {}
  const unsupported: string[] = []
  if (grade.exposure !== undefined && grade.exposure !== 0) {
    // 曝光偏移换算成 0..1 的不透明度倍率，用首尾两个关键帧表达。
    const opacity = Math.min(1, Math.max(0.2, 1 + grade.exposure))
    const keys: Keyframe[] = [
      { atMs: 0, opacity },
      { atMs: Math.max(1, clipDurationMs), opacity },
    ]
    patch.keyframes = keys
  }
  if (grade.vignette !== undefined && grade.vignette > 0) {
    const feather = Math.min(1, grade.vignette)
    patch.mask = {
      effectId: 'mask-circle',
      resourceId: 'mask-circle',
      name: '圆形暗角',
      shape: 'circle',
      centerX: 0.5,
      centerY: 0.5,
      width: 1.4,
      height: 1.4,
      feather,
    } satisfies Mask
  }
  if (grade.curves) unsupported.push('曲线：剪映草稿不支持，请导出后手动调色')
  if (grade.hsl) unsupported.push('HSL：剪映草稿不支持，请导出后手动调色')
  return { patch: patch, unsupported }
}

/**
 * 转场参数 → 草稿转场。
 * @param kind - 我们的转场类型。
 * @param durationSec - 期望时长（会被两段素材的一半钳制，由调用方传入）。
 */
export function transitionToDraft(kind: string, durationSec: number): Transition | undefined {
  const durationMs = Math.max(100, Math.round(durationSec * 1000))
  if (kind === 'crossfade') return { type: 'dissolve', durationMs }
  if (kind === 'dip-to-black' || kind === 'dip-to-white') return { type: 'fade', durationMs }
  if (kind.startsWith('wipe')) return { type: 'wipe', durationMs }
  if (kind.startsWith('slide')) return { type: 'slide', durationMs }
  return undefined
}

/** 文字动效 → 草稿动画：名字映射到剪映自带资源的约定 id。 */
const ANIMATION_RESOURCE: Readonly<Record<string, { in: string; out: string }>> = {
  typewriter: { in: 'text-typewriter-in', out: 'text-fade-out' },
  fade: { in: 'text-fade-in', out: 'text-fade-out' },
  'slide-up': { in: 'text-slide-up-in', out: 'text-slide-down-out' },
  'slide-down': { in: 'text-slide-down-in', out: 'text-slide-up-out' },
  'slide-left': { in: 'text-slide-left-in', out: 'text-slide-right-out' },
  'slide-right': { in: 'text-slide-right-in', out: 'text-slide-left-out' },
  pop: { in: 'text-pop-in', out: 'text-pop-out' },
  bounce: { in: 'text-bounce-in', out: 'text-fade-out' },
  elastic: { in: 'text-elastic-in', out: 'text-fade-out' },
  glitch: { in: 'text-glitch-in', out: 'text-glitch-out' },
}

/**
 * 文字动效 → 入/出场动画。
 * @param animation - 我们的动画名。
 * @param durationMs - 动画时长。
 * @returns 入/出场动画；未知动画返回 undefined。
 */
export function textAnimationToDraft(animation: string, durationMs: number): { in?: TextAnimation; out?: TextAnimation } | undefined {
  const names = ANIMATION_RESOURCE[animation]
  if (!names) return undefined
  return {
    in: { effectId: names.in, resourceId: names.in, name: names.in, durationMs },
    out: { effectId: names.out, resourceId: names.out, name: names.out, durationMs },
  }
}
