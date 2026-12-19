/**
 * 运动关键帧曲线：单调三次插值（Fritsch–Carlson），保证曲线不过冲。
 *
 * 移植自 lemo-opuscar（MIT，代码部分见其 LICENSE 第 4 条）core/lib.js 的
 * monotone / track。普通三次样条会在数据附近「甩过头」（例如 1 → 2 → 1 冲到 2.5），
 * 观感上是抖的；单调插值则保形。
 */

/** 一个标量关键帧：[时间, 值]。 */
export type Keyframe = readonly [number, number]

/** 读取关键帧的时间与值；缺项按 0。 */
function pair(key: Keyframe | undefined): [number, number] {
  if (key === undefined) throw new Error('关键帧不能为空')
  return [key[0], key[1]]
}

/** 带边界检查的取值：索引越界是编程错误，直接抛出而不是返回 undefined。 */
function at<T>(values: readonly T[], index: number): T {
  const value = values[index]
  if (value === undefined) throw new Error(`索引越界：${String(index)}`)
  return value
}

/**
 * 由关键帧生成插值函数。
 * @param keys - 至少一个关键帧，按时间升序；单帧时返回常量函数。
 * @returns t → 插值后的值；超出范围时夹取到首尾值。
 */
export function monotone(keys: readonly Keyframe[]): (t: number) => number {
  const [firstX, firstY] = pair(keys[0])
  const n = keys.length
  if (n === 1) return () => firstY
  const xs = keys.map(key => key[0])
  const ys = keys.map(key => key[1])
  const slopes: number[] = []
  for (let i = 0; i < n - 1; i += 1) slopes.push((at(ys, i + 1) - at(ys, i)) / (at(xs, i + 1) - at(xs, i)))
  const m = new Array<number>(n).fill(0)
  m[0] = at(slopes, 0)
  m[n - 1] = at(slopes, n - 2)
  for (let i = 1; i < n - 1; i += 1) {
    const before = at(slopes, i - 1)
    const after = at(slopes, i)
    m[i] = before * after <= 0 ? 0 : (before + after) / 2
  }
  for (let i = 0; i < n - 1; i += 1) {
    const slope = at(slopes, i)
    if (slope === 0) {
      m[i] = 0
      m[i + 1] = 0
      continue
    }
    // 把切线收进单调区间（Fritsch–Carlson 的圆约束 a² + b² ≤ 9）。
    const a = at(m, i) / slope
    const b = at(m, i + 1) / slope
    const s = a * a + b * b
    if (s > 9) {
      const k = 3 / Math.sqrt(s)
      m[i] = k * a * slope
      m[i + 1] = k * b * slope
    }
  }
  const lastX = at(xs, n - 1)
  const lastY = at(ys, n - 1)
  return (t: number): number => {
    if (t <= firstX) return firstY
    if (t >= lastX) return lastY
    let i = 0
    while (t > at(xs, i + 1)) i += 1
    const h = at(xs, i + 1) - at(xs, i)
    const u = (t - at(xs, i)) / h
    const u2 = u * u
    const u3 = u2 * u
    // 埃尔米特基：两端值 + 两端切线。
    const h00 = 2 * u3 - 3 * u2 + 1
    const h10 = u3 - 2 * u2 + u
    const h01 = -2 * u3 + 3 * u2
    const h11 = u3 - u2
    return h00 * at(ys, i) + h10 * h * at(m, i) + h01 * at(ys, i + 1) + h11 * h * at(m, i + 1)
  }
}

/**
 * 多维关键帧：每个关键帧的值是一个向量，逐维独立插值。
 * @param keys - `[时间, [v1, v2, ...]]`，维度必须一致。
 * @returns t → 各维插值后的向量。
 */
export function track(keys: readonly (readonly [number, readonly number[]])[]): (t: number) => number[] {
  const head = keys[0]
  if (head === undefined) throw new Error('关键帧不能为空')
  const dim = head[1].length
  if (keys.some(key => key[1].length !== dim)) throw new Error('关键帧维度不一致')
  const channels = Array.from({ length: dim }, (_, index) => monotone(keys.map(key => [key[0], key[1][index] ?? 0] as Keyframe)))
  return (t: number): number[] => channels.map(channel => channel(t))
}

/**
 * 判断采样序列是否单调（用来验证保形）。
 * @param values - 采样值。
 * @returns 单调递增、递减或恒定时为 true。
 */
export function isMonotonic(values: readonly number[]): boolean {
  if (values.length < 2) return true
  const direction = Math.sign(at(values, 1) - at(values, 0))
  if (direction === 0) return values.every(value => value === at(values, 0))
  return values.every((value, index) => index === 0 || Math.sign(value - at(values, index - 1)) !== -direction)
}
