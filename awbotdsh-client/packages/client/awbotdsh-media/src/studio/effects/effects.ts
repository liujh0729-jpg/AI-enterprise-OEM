/**
 * 视频特效与转场（纯函数）：参数模型、参数校验与转场混合权重。
 *
 * 参考 OpenReel `effects/` 与转场定义：每个特效有稳定的 id、参数声明
 * （范围/默认/单位），校验时把任意输入收敛成合法参数；转场用进度 t 计算
 * A/B 两段素材的混合权重，交给合成端执行。
 */

export interface EffectParam {
  readonly key: string
  readonly label: string
  readonly min: number
  readonly max: number
  readonly default: number
}

export interface EffectDefinition {
  readonly id: string
  readonly name: string
  readonly params: readonly EffectParam[]
}

/** 内置特效：与参考的常用集合对齐，参数都归一化到可测范围。 */
export const BUILTIN_EFFECTS: readonly EffectDefinition[] = [
  { id: 'brightness', name: '亮度', params: [{ key: 'amount', label: '强度', min: -1, max: 1, default: 0 }] },
  { id: 'contrast', name: '对比度', params: [{ key: 'amount', label: '强度', min: -1, max: 1, default: 0 }] },
  { id: 'saturation', name: '饱和度', params: [{ key: 'amount', label: '强度', min: -1, max: 1, default: 0 }] },
  { id: 'blur', name: '模糊', params: [{ key: 'radius', label: '半径', min: 0, max: 40, default: 0 }] },
  { id: 'sharpen', name: '锐化', params: [{ key: 'amount', label: '强度', min: 0, max: 2, default: 0.5 }] },
  { id: 'glow', name: '辉光', params: [{ key: 'amount', label: '强度', min: 0, max: 1, default: 0.3 }, { key: 'radius', label: '半径', min: 0, max: 30, default: 8 }] },
  { id: 'vignette', name: '暗角', params: [{ key: 'amount', label: '强度', min: 0, max: 1, default: 0.3 }] },
  { id: 'grain', name: '颗粒', params: [{ key: 'amount', label: '强度', min: 0, max: 1, default: 0.18 }] },
  { id: 'chroma-key', name: '抠像', params: [{ key: 'similarity', label: '容差', min: 0, max: 1, default: 0.4 }, { key: 'smoothness', label: '羽化', min: 0, max: 1, default: 0.1 }] },
]

export function effectById(id: string): EffectDefinition | undefined {
  return BUILTIN_EFFECTS.find(effect => effect.id === id)
}

/**
 * 校验并收敛参数：未知键丢弃、缺省补默认、超界钳制、非数值用默认。
 */
export function normalizeEffectParams(definition: EffectDefinition, input: Readonly<Record<string, unknown>>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const param of definition.params) {
    const raw = Number(input[param.key])
    out[param.key] = Number.isFinite(raw) ? Math.min(param.max, Math.max(param.min, raw)) : param.default
  }
  return out
}

/** 特效是否产生可见变化：全部参数等于默认值时无效果。 */
export function effectIsActive(definition: EffectDefinition, params: Readonly<Record<string, number>>): boolean {
  return definition.params.some(param => (params[param.key] ?? param.default) !== param.default)
}

// ── 转场 ────────────────────────────────────────────────────

export type TransitionKind = 'crossfade' | 'dip-to-black' | 'dip-to-white' | 'wipe-left' | 'wipe-right' | 'slide-up' | 'slide-down'

export const TRANSITIONS: readonly TransitionKind[] = ['crossfade', 'dip-to-black', 'dip-to-white', 'wipe-left', 'wipe-right', 'slide-up', 'slide-down']

/** 转场权重。 */
export interface TransitionWeights {
  /** 前一段（A）的可见权重 0..1。 */
  a: number
  /** 后一段（B）的可见权重 0..1。 */
  b: number
  /** 中间遮罩的不透明度 0..1（dip 类转场在中点达到 1）。 */
  veil: number
  /** 遮罩颜色。 */
  veilColor: 'black' | 'white'
}

/**
 * 转场权重。
 *
 * - crossfade：线性交叉淡入淡出；
 * - dip-to-black/white：先淡出到纯色，再淡入；
 * - wipe/slide：硬边切换（几何遮罩由渲染端实现），这里给出前后段权重。
 * @param kind - 转场类型。
 * @param progress - 0..1，越界钳制。
 */
export function transitionWeights(kind: TransitionKind, progress: number): TransitionWeights {
  const t = Math.min(1, Math.max(0, progress))
  if (kind === 'dip-to-black' || kind === 'dip-to-white') {
    // 前半段 A 淡出到遮罩，后半段遮罩淡出到 B。
    const first = t < 0.5
    const veil = first ? t * 2 : (1 - t) * 2
    return { a: first ? 1 - t * 2 : 0, b: first ? 0 : (t - 0.5) * 2, veil, veilColor: kind === 'dip-to-black' ? 'black' : 'white' }
  }
  if (kind === 'crossfade') return { a: 1 - t, b: t, veil: 0, veilColor: 'black' }
  // wipe/slide：硬切，在 50% 处切换。
  return { a: t < 0.5 ? 1 : 0, b: t < 0.5 ? 0 : 1, veil: 0, veilColor: 'black' }
}

/** 转场最大时长：不超过两段素材中较短者的一半。 */
export function clampTransitionDuration(requestedSec: number, leftSec: number, rightSec: number): number {
  const limit = Math.max(0, Math.min(leftSec, rightSec) / 2)
  return Math.min(limit, Math.max(0, requestedSec))
}
