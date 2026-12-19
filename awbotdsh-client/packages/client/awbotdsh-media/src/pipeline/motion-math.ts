/**
 * 运动数学：物理弹簧、阻尼回落、错峰与运动派生信号。
 *
 * 移植自 video-shotcraft（Apache-2.0）assets/lib/helpers/motion.ts 与
 * demos/_fixtures/Look.tsx 的 springAt / stagger 思路，并按帧确定性独立实现。
 * 所有函数都是帧号的纯函数，同一帧永远得到同一结果，可安全用于逐帧渲染。
 */

/** 弹簧参数。 */
export interface SpringConfig {
  /** 刚度，越大越快。 */
  readonly stiffness?: number
  /** 阻尼，越小回弹越多。 */
  readonly damping?: number
  /** 质量。 */
  readonly mass?: number
}

/** 默认弹簧：利落不拖沓。 */
export const DEFAULT_SPRING: Required<SpringConfig> = { stiffness: 170, damping: 18, mass: 1 }

/**
 * 解析式阻尼弹簧：从 0 出发到 1 的阶跃响应。
 * 用解析解而非逐帧迭代，任意帧号都能直接求值（可跳帧、可并行渲染）。
 * @param frames - 距弹簧起始的帧数（可为负，负值返回 0）。
 * @param config - 弹簧参数。
 * @returns 0-1 附近的响应值；欠阻尼时会越过 1 再回落。
 */
export function springValue(frames: number, config: SpringConfig = {}): number {
  if (frames <= 0) return 0
  const { stiffness, damping, mass } = { ...DEFAULT_SPRING, ...config }
  const omega0 = Math.sqrt(stiffness / mass)
  const zeta = damping / (2 * Math.sqrt(stiffness * mass))
  const t = frames / 30
  if (zeta < 1) {
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta)
    const envelope = Math.exp(-zeta * omega0 * t)
    return 1 - envelope * (Math.cos(omegaD * t) + (zeta * omega0 / omegaD) * Math.sin(omegaD * t))
  }
  // 临界 / 过阻尼：单调逼近 1。
  return 1 - Math.exp(-omega0 * t) * (1 + omega0 * t)
}

/**
 * 错峰起点：n 个元素中的第 i 个延迟多少帧。
 * @param index - 元素序号。
 * @param count - 总元素数。
 * @param span - 总跨度（帧）。
 * @param ease - 分布函数（默认线性；先密后疏可用缓出）。
 */
export function stagger(index: number, count: number, span: number, ease: (t: number) => number = t => t): number {
  if (count <= 1) return 0
  return ease(index / (count - 1)) * span
}

/**
 * 阻尼回落：撞击后的回弹尾巴，随时间衰减到 0。
 * @param frames - 撞击后的帧数，非正返回 0。
 * @param freq - 频率（每帧周期数，约 0.1）。
 * @param damping - 每帧衰减（约 0.15）。
 * @returns 带符号的偏移系数，乘以峰值幅度使用。
 */
export function dampedSettle(frames: number, freq = 0.1, damping = 0.15): number {
  if (frames <= 0) return 0
  return Math.exp(-damping * frames) * Math.sin(2 * Math.PI * freq * frames)
}

/**
 * 纯轨迹的中心差分求速度与方向。
 * @param posAt - 帧号 → 位置。
 * @param frame - 当前帧。
 * @param dt - 差分半径（帧）。
 */
export function velocityAt(
  posAt: (frame: number) => { x: number; y: number },
  frame: number,
  dt = 0.5,
): { vx: number; vy: number; speed: number; direction: number } {
  const before = posAt(frame - dt)
  const after = posAt(frame + dt)
  const vx = (after.x - before.x) / (2 * dt)
  const vy = (after.y - before.y) / (2 * dt)
  return { vx, vy, speed: Math.hypot(vx, vy), direction: Math.atan2(vy, vx) }
}

/**
 * 拖尾：不保存状态，直接取主轨迹在 `delayFrames` 之前的值。
 * 多层拖尾（影子、残影）就是不同延迟与幅度的组合。
 */
export function lagged<T>(stateAt: (frame: number) => T, frame: number, delayFrames: number): T {
  return stateAt(frame - delayFrames)
}

/** 确定性伪随机数（mulberry32）：同一 seed 永远同一序列。 */
export function mulberry32(seed: number): () => number {
  let a = seed | 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 缓动函数。 */
export const EASE = {
  linear: (t: number): number => t,
  in: (t: number): number => t * t * t,
  out: (t: number): number => 1 - (1 - t) ** 3,
  inOut: (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
} as const
