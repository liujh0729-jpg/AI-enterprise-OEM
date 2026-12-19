/**
 * 确定性随机、程序化噪声与无缝循环时间。
 *
 * 移植思路来自 pixelcore（MIT，© 2026 Shikhar）的 core/rng.js 与 core/period.js：
 * 所有程序化生成必须走可复现的随机源（绝不用 Math.random），循环动画的每个运动都必须是
 * 时间的纯函数且在一个周期内重复整数次，循环接缝才无缝。独立实现。
 */

/** 带便捷方法的确定性随机源。 */
export interface Rng {
  /** [0, 1)。 */
  (): number
  /** [lo, hi) 浮点。 */
  range(lo: number, hi: number): number
  /** [lo, hi] 整数。 */
  int(lo: number, hi: number): number
  /** 以概率 p 为真。 */
  chance(p: number): boolean
  /** 从数组里取一个。 */
  pick<T>(items: readonly T[]): T
  /** [-1, 1)。 */
  signed(): number
  /** 派生独立的子序列：加一个消费者不会改变其他消费者拿到的数。 */
  fork(salt?: number): Rng
}

/**
 * mulberry32 随机源：同一 seed 永远同一序列。
 * @param seed - 任意 32 位整数种子。
 */
export function makeRng(seed: number): Rng {
  let state = seed | 0
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const rng = next as Rng
  return Object.assign(rng, {
    range: (lo: number, hi: number): number => lo + (hi - lo) * next(),
    int: (lo: number, hi: number): number => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p: number): boolean => next() < p,
    pick: <T>(items: readonly T[]): T => {
      const item = items[Math.floor(next() * items.length)]
      if (item === undefined) throw new Error('pick 的数组不能为空')
      return item
    },
    signed: (): number => next() * 2 - 1,
    fork: (salt = 0): Rng => makeRng((Math.imul(state ^ 0x9e3779b9, 0x85ebca6b) + salt * 0xc2b2ae35) >>> 0),
  })
}

/**
 * 二维整数坐标哈希 → [0, 1)，负坐标同样稳定。
 * 用于按世界坐标取纹理，不依赖绘制顺序。
 */
export function hash2(x: number, y: number, seed = 0): number {
  let h = (Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1)) >>> 0
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0
  h = (h ^ (h >>> 15)) >>> 0
  // 混合后取低 24 位：低位分布更均匀，避免 (0,0) 这类小坐标恰好落在极值上。
  return ((h & 0xffffff) + 0.5) / 0x1000000
}

/** FNV-1a 字符串哈希 → uint32（从名字/ID 派生种子）。 */
export function hashString(value: string): number {
  let hash = 0x811c9dc5
  for (const char of value) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** 平滑一维值噪声：[0, 1)。 */
export function valueNoise1(x: number, seed = 0): number {
  const i = Math.floor(x)
  const f = x - i
  const u = f * f * (3 - 2 * f)
  return hash2(i, 0, seed) * (1 - u) + hash2(i + 1, 0, seed) * u
}

/** 二维值噪声：[0, 1)。 */
export function valueNoise2(x: number, y: number, seed = 0): number {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const fx = x - xi
  const fy = y - yi
  const ux = fx * fx * (3 - 2 * fx)
  const uy = fy * fy * (3 - 2 * fy)
  const a = hash2(xi, yi, seed)
  const b = hash2(xi + 1, yi, seed)
  const c = hash2(xi, yi + 1, seed)
  const d = hash2(xi + 1, yi + 1, seed)
  return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy
}

/**
 * 分形布朗运动：多层值噪声叠加，用于云、地形、颗粒。
 * @param octaves - 层数（1-8）。
 * @param lacunarity - 每层频率倍数（默认 2）。
 * @param gain - 每层振幅衰减（默认 0.5）。
 * @returns 归一化到 [0, 1)。
 */
export function fbm2(x: number, y: number, octaves = 4, seed = 0, lacunarity = 2, gain = 0.5): number {
  let amplitude = 1
  let frequency = 1
  let sum = 0
  let norm = 0
  const count = Math.max(1, Math.min(8, Math.round(octaves)))
  for (let octave = 0; octave < count; octave += 1) {
    sum += amplitude * valueNoise2(x * frequency, y * frequency, seed + octave)
    norm += amplitude
    amplitude *= gain
    frequency *= lacunarity
  }
  return norm > 0 ? sum / norm : 0
}

/** 把 t 绕回 [0, T)。 */
export function loopT(t: number, period: number): number {
  if (!(period > 0)) return t
  return t - Math.floor(t / period) * period
}

/** 0..1 锯齿波：每个周期 n 个完整循环（n 四舍五入，保证接缝对齐）。 */
export function cycle01(t: number, period: number, n = 1, phase = 0): number {
  const k = Math.round(n)
  const value = (period > 0 ? (k * t) / period : 0) + phase
  return value - Math.floor(value)
}

/** 正弦波：每个周期 n 个完整循环，输出 -1..1。 */
export function wave(t: number, period: number, n = 1, phase = 0): number {
  return Math.sin(Math.PI * 2 * cycle01(t, period, n, phase))
}

/** 方波：每个循环的前 width（0-1）为 1，其余为 0。 */
export function pulse(t: number, period: number, n = 1, phase = 0, width = 0.5): number {
  return cycle01(t, period, n, phase) < width ? 1 : 0
}

/**
 * 把给定的周期吸附到能整除 T 的最近周期。
 * 用于让每秒 24 次的闪烁在一个 10 秒循环里正好 240 次，接缝才不会跳。
 * @param p - 期望周期。
 * @param T - 循环总长。
 */
export function snapPeriod(p: number, T: number): number {
  if (!(p > 0) || !(T > 0)) return p
  const cycles = Math.max(1, Math.round(T / p))
  return T / cycles
}
