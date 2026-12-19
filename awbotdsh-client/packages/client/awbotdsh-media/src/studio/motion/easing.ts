/**
 * 缓动曲线库（纯函数）。
 *
 * 参考 OpenReel 动效模块的 easing 覆盖，实现为无依赖函数：
 * - 标准 CSS 风格的三次贝塞尔（`cubicBezier`），带 Newton + 二分求解；
 * - 一组具名缓动：linear、ease 系列、quad/cubic/quart/quint/sine/expo/circ 的 in/out/inout；
 * - back / elastic / bounce 的专用函数。
 *
 * 所有函数满足 `f(0) = 0`、`f(1) = 1`（back/elastic 中途可以越界，两端仍收敛）。
 */

export const EASING_NAMES = [
  'linear',
  'ease',
  'ease-in',
  'ease-out',
  'ease-in-out',
  'quad-in',
  'quad-out',
  'quad-in-out',
  'cubic-in',
  'cubic-out',
  'cubic-in-out',
  'quart-in',
  'quart-out',
  'quart-in-out',
  'quint-in',
  'quint-out',
  'quint-in-out',
  'sine-in',
  'sine-out',
  'sine-in-out',
  'expo-in',
  'expo-out',
  'expo-in-out',
  'circ-in',
  'circ-out',
  'circ-in-out',
  'back-in',
  'back-out',
  'back-in-out',
  'elastic-out',
  'bounce-out',
] as const

export type EasingName = (typeof EASING_NAMES)[number]

export type EasingFunction = (t: number) => number

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))

/**
 * 三次贝塞尔缓动，控制点为 (0,0)、(x1,y1)、(x2,y2)、(1,1)。
 *
 * 与 CSS `cubic-bezier()` 一致：x 分量的时间参数用牛顿法求，退化时二分兜底。
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): EasingFunction {
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by
  const sampleX = (t: number): number => ((ax * t + bx) * t + cx) * t
  const sampleY = (t: number): number => ((ay * t + by) * t + cy) * t
  const slopeX = (t: number): number => (3 * ax * t + 2 * bx) * t + cx
  const solve = (x: number): number => {
    let t = x
    for (let iteration = 0; iteration < 6; iteration += 1) {
      const error = sampleX(t) - x
      if (Math.abs(error) < 1e-6) return t
      const slope = slopeX(t)
      if (Math.abs(slope) < 1e-6) break
      t -= error / slope
    }
    let low = 0
    let high = 1
    t = x
    for (let iteration = 0; iteration < 24; iteration += 1) {
      const value = sampleX(t)
      if (Math.abs(value - x) < 1e-6) break
      if (value < x) low = t
      else high = t
      t = (low + high) / 2
    }
    return t
  }
  return (t: number): number => {
    const value = clamp01(t)
    if (value === 0 || value === 1) return value
    return sampleY(solve(value))
  }
}

const power = (exponent: number, mode: 'in' | 'out' | 'in-out'): EasingFunction => (t: number): number => {
  const value = clamp01(t)
  if (mode === 'in') return value ** exponent
  if (mode === 'out') return 1 - (1 - value) ** exponent
  return value < 0.5 ? (value * 2) ** exponent / 2 : 1 - (2 - value * 2) ** exponent / 2
}

const sine = (mode: 'in' | 'out' | 'in-out'): EasingFunction => (t: number): number => {
  const value = clamp01(t)
  if (mode === 'in') return 1 - Math.cos((value * Math.PI) / 2)
  if (mode === 'out') return Math.sin((value * Math.PI) / 2)
  return -(Math.cos(Math.PI * value) - 1) / 2
}

const expo = (mode: 'in' | 'out' | 'in-out'): EasingFunction => (t: number): number => {
  const value = clamp01(t)
  if (value === 0) return 0
  if (value === 1) return 1
  if (mode === 'in') return 2 ** (10 * value - 10)
  if (mode === 'out') return 1 - 2 ** (-10 * value)
  return value < 0.5 ? 2 ** (20 * value - 10) / 2 : (2 - 2 ** (-20 * value + 10)) / 2
}

const circ = (mode: 'in' | 'out' | 'in-out'): EasingFunction => (t: number): number => {
  const value = clamp01(t)
  if (mode === 'in') return 1 - Math.sqrt(1 - value * value)
  if (mode === 'out') return Math.sqrt(1 - (value - 1) ** 2)
  return value < 0.5
    ? (1 - Math.sqrt(1 - (value * 2) ** 2)) / 2
    : (Math.sqrt(1 - (-value * 2 + 2) ** 2) + 1) / 2
}

const back = (mode: 'in' | 'out' | 'in-out'): EasingFunction => {
  const c1 = 1.70158
  const c2 = c1 * 1.525
  return (t: number): number => {
    const value = clamp01(t)
    if (mode === 'in') return (c1 + 1) * value ** 3 - c1 * value ** 2
    if (mode === 'out') return 1 + (c1 + 1) * (value - 1) ** 3 + c1 * (value - 1) ** 2
    return value < 0.5
      ? ((2 * value) ** 2 * ((c2 + 1) * 2 * value - c2)) / 2
      : ((2 * value - 2) ** 2 * ((c2 + 1) * (value * 2 - 2) + c2) + 2) / 2
  }
}

const elasticOut: EasingFunction = (t: number): number => {
  const value = clamp01(t)
  if (value === 0 || value === 1) return value
  return 2 ** (-10 * value) * Math.sin((value * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1
}

const bounceOut: EasingFunction = (t: number): number => {
  const value = clamp01(t)
  const n1 = 7.5625
  const d1 = 2.75
  if (value < 1 / d1) return n1 * value * value
  if (value < 2 / d1) return n1 * (value - 1.5 / d1) ** 2 + 0.75
  if (value < 2.5 / d1) return n1 * (value - 2.25 / d1) ** 2 + 0.9375
  return n1 * (value - 2.625 / d1) ** 2 + 0.984375
}

const EASINGS: Readonly<Record<EasingName, EasingFunction>> = {
  linear: t => clamp01(t),
  ease: cubicBezier(0.25, 0.1, 0.25, 1),
  'ease-in': cubicBezier(0.42, 0, 1, 1),
  'ease-out': cubicBezier(0, 0, 0.58, 1),
  'ease-in-out': cubicBezier(0.42, 0, 0.58, 1),
  'quad-in': power(2, 'in'),
  'quad-out': power(2, 'out'),
  'quad-in-out': power(2, 'in-out'),
  'cubic-in': power(3, 'in'),
  'cubic-out': power(3, 'out'),
  'cubic-in-out': power(3, 'in-out'),
  'quart-in': power(4, 'in'),
  'quart-out': power(4, 'out'),
  'quart-in-out': power(4, 'in-out'),
  'quint-in': power(5, 'in'),
  'quint-out': power(5, 'out'),
  'quint-in-out': power(5, 'in-out'),
  'sine-in': sine('in'),
  'sine-out': sine('out'),
  'sine-in-out': sine('in-out'),
  'expo-in': expo('in'),
  'expo-out': expo('out'),
  'expo-in-out': expo('in-out'),
  'circ-in': circ('in'),
  'circ-out': circ('out'),
  'circ-in-out': circ('in-out'),
  'back-in': back('in'),
  'back-out': back('out'),
  'back-in-out': back('in-out'),
  'elastic-out': elasticOut,
  'bounce-out': bounceOut,
}

/** 按名字取缓动；未知名字回退 linear。 */
export function easing(name: string): EasingFunction {
  return Object.hasOwn(EASINGS, name) ? EASINGS[name as EasingName] : EASINGS.linear
}

/** 在区间内插值：`from + (to - from) * f(t)`，t 先归一化到 0..1。 */
export function interpolate(from: number, to: number, t: number, curve: EasingFunction = EASINGS.linear): number {
  return from + (to - from) * curve(clamp01(t))
}
