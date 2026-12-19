/**
 * 曝光、白平衡与色调响应的拟合。
 *
 * 移植自 Unrender `camera/develop/{response,channel,luminance}.py` 的拟合部分（MIT，见 README）。
 * 输入是已配准的线性 RGB 渲染与参考 sRGB，以及在图上取的色块样本。
 * 迭代次数固定，结果可复现（同输入同输出）。
 */

/** Rec.709 亮度权重。 */
export const LUMA: readonly [number, number, number] = [0.2126, 0.7152, 0.0722]

/** 线性值 → sRGB 编码（0..1）。 */
export function srgbEncode(value: number): number {
  const v = Math.max(0, Math.min(1, value))
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055
}

/** sRGB 编码 → 线性值。 */
export function srgbDecode(value: number): number {
  const v = Math.max(0, Math.min(1, value))
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
}

/** 一个取样色块：参考与渲染的 xyxy 像素框（左上角闭、右下角开），与族名。 */
export interface ColorChip {
  readonly box: readonly [number, number, number, number]
  /** 同族色块在拟合时权重均衡（场景里多出的同类样本不会压过其他族）。 */
  readonly family?: string
  /** 训练/留出标记：false 的色块只用于评估。 */
  readonly train?: boolean
}

/** 线性 RGB 图像。 */
export interface LinearImage {
  readonly data: Float32Array
  readonly width: number
  readonly height: number
}

/** 参考 sRGB 图像（0..255）。 */
export interface SrgbImage {
  readonly data: Uint8ClampedArray | Uint8Array
  readonly width: number
  readonly height: number
}

/** 初始配置与拟合选项。 */
export interface ResponseConfig {
  /** 模型：逐通道曲线或亮度曲线。 */
  readonly model: 'channel_curve' | 'luminance_curve'
  /** 曝光 EV 初值。 */
  readonly exposureEv?: number
  /** 白平衡 RGB 增益。 */
  readonly whiteBalance: readonly [number, number, number]
  /** 饱和度初值。 */
  readonly saturation?: number
  /** 是否拟合曝光 EV。 */
  readonly fitExposure?: boolean
  /** 单调曲线的输入/输出节点（至少 3 个，严格递增）。 */
  readonly curveIn: readonly number[]
  readonly curveOut: readonly number[]
  /** 可动的节点下标；默认除两端外全部。 */
  readonly freeKnots?: readonly number[]
  /** 曝光锚点下标；默认离中灰最近的节点。 */
  readonly anchorIndex?: number
  /** 节点最大位移。 */
  readonly maxKnotShift?: number
}

/** 拟合结果：参数与各色块的误差（8 位码值）。 */
export interface ResponseFit {
  readonly exposureEv: number
  readonly whiteBalance: readonly [number, number, number]
  readonly saturation: number
  readonly curveIn: readonly number[]
  readonly curveOut: readonly number[]
  /** 训练色块平均误差（8 位码值）。 */
  readonly fitMae: number
  /** 留出色块平均误差。 */
  readonly holdoutMae: number
  /** 每个色块的误差。 */
  readonly chipsMae: readonly number[]
}

/** 取数组元素，越界时回退（避免非空断言）。 */
function at(values: readonly number[], index: number, fallback = 0): number {
  const value = values[index]
  return value === undefined ? fallback : value
}

/**
 * PCHIP 单调插值（Fritsch–Carlson），与 SciPy `PchipInterpolator` 同算法。
 *
 * @param xs 严格递增的横坐标
 * @param ys 纵坐标
 * @returns 求值函数；x 越界时钳制到端点值
 */
export function pchip(xs: readonly number[], ys: readonly number[]): (x: number) => number {
  const n = xs.length
  if (n !== ys.length || n < 2) throw new Error('PCHIP 需要至少两个同长度的节点')
  const h: number[] = []
  const delta: number[] = []
  for (let i = 0; i < n - 1; i += 1) {
    const step = at(xs, i + 1) - at(xs, i)
    if (!(step > 0)) throw new Error('PCHIP 横坐标必须严格递增')
    h.push(step)
    delta.push((at(ys, i + 1) - at(ys, i)) / step)
  }
  const d: number[] = new Array<number>(n).fill(0)
  // 内部导数：加权调和平均，符号变化处为 0。
  for (let i = 1; i < n - 1; i += 1) {
    const d0 = at(delta, i - 1)
    const d1 = at(delta, i)
    if (d0 * d1 <= 0) {
      d[i] = 0
    } else {
      const w1 = 2 * at(h, i) + at(h, i - 1)
      const w2 = at(h, i) + 2 * at(h, i - 1)
      d[i] = (w1 + w2) / (w1 / d0 + w2 / d1)
    }
  }
  d[0] = endpointSlope(at(h, 0, 1), at(h, 1, at(h, 0, 1)), at(delta, 0), at(delta, 1, at(delta, 0)))
  d[n - 1] = endpointSlope(
    at(h, n - 2, 1),
    at(h, n - 3, at(h, n - 2, 1)),
    at(delta, n - 2),
    at(delta, n - 3, at(delta, n - 2)),
  )
  return (x: number): number => {
    if (x <= at(xs, 0)) return at(ys, 0)
    if (x >= at(xs, n - 1)) return at(ys, n - 1)
    let i = 0
    while (i < n - 2 && x > at(xs, i + 1)) i += 1
    const step = at(h, i, 1)
    const t = (x - at(xs, i)) / step
    const t2 = t * t
    const t3 = t2 * t
    return (
      (2 * t3 - 3 * t2 + 1) * at(ys, i)
      + (t3 - 2 * t2 + t) * step * at(d, i)
      + (-2 * t3 + 3 * t2) * at(ys, i + 1)
      + (t3 - t2) * step * at(d, i + 1)
    )
  }
}

/** 端点导数：单侧三点公式，限幅保证单调。 */
function endpointSlope(h0: number, h1: number, delta0: number, delta1: number): number {
  let d = ((2 * h0 + h1) * delta0 - h0 * delta1) / (h0 + h1)
  if (Math.sign(d) !== Math.sign(delta0)) d = 0
  else if (Math.sign(delta0) !== Math.sign(delta1) && Math.abs(d) > 3 * Math.abs(delta0)) d = 3 * delta0
  return d
}

/** 色块中位数取样：每个色块每通道取中位数。 */
export function sampleBoxesMedian(image: LinearImage | SrgbImage, chips: readonly ColorChip[], channels = 3): number[][] {
  return chips.map((chip) => {
    const x0 = Math.round(at(chip.box, 0))
    const y0 = Math.round(at(chip.box, 1))
    const x1 = Math.round(at(chip.box, 2))
    const y1 = Math.round(at(chip.box, 3))
    const left = Math.max(0, Math.min(image.width - 1, x0))
    const right = Math.max(left + 1, Math.min(image.width, x1))
    const top = Math.max(0, Math.min(image.height - 1, y0))
    const bottom = Math.max(top + 1, Math.min(image.height, y1))
    const values: number[][] = [[], [], []]
    for (let y = top; y < bottom; y += 1) {
      for (let x = left; x < right; x += 1) {
        const offset = (y * image.width + x) * 4
        for (let channel = 0; channel < Math.min(3, channels); channel += 1) {
          values[channel]?.push(image.data[offset + channel] ?? 0)
        }
      }
    }
    return values.map((list) => {
      list.sort((a, b) => a - b)
      return list.length ? at(list, Math.floor(list.length / 2)) : 0
    })
  })
}

/** 参考色块：0..1 的 sRGB 值。 */
function chipReference(reference: SrgbImage, chips: readonly ColorChip[]): number[][] {
  return sampleBoxesMedian(reference, chips).map(rgb => rgb.map(value => value / 255))
}

interface CurveEvaluator {
  readonly input: readonly number[]
  readonly curveValues: readonly number[]
  readonly evaluate: (x: number) => number
}

interface Tuning {
  readonly exposureEv: number
  readonly whiteBalance: readonly [number, number, number]
  readonly saturation: number
}

/** 参数 + 曲线 → 预测的 sRGB 色块值（0..1）。 */
function predict(rgb: readonly number[][], tuning: Tuning, curve: CurveEvaluator): number[][] {
  const gain = 2 ** tuning.exposureEv
  const last = at(curve.input, curve.input.length - 1, 1)
  return rgb.map((value) => {
    const encoded = [0, 1, 2].map(channel => srgbEncode(at(value, channel) * at(tuning.whiteBalance, channel, 1) * gain))
    const luma = at(encoded, 0) * at(LUMA, 0) + at(encoded, 1) * at(LUMA, 1) + at(encoded, 2) * at(LUMA, 2)
    const mapped = curve.evaluate(Math.max(at(curve.input, 0), Math.min(last, luma)))
    return [0, 1, 2].map(channel => Math.max(0, Math.min(1, mapped + tuning.saturation * (at(encoded, channel) - luma))))
  })
}

/** 数值雅可比 + 高斯-牛顿（带简单阻尼）。 */
function leastSquares(
  initial: readonly number[],
  bounds: readonly (readonly [number, number])[],
  residualOf: (values: readonly number[]) => number[],
): number[] {
  const clampTo = (value: number, index: number): number => {
    const bound = bounds[index]
    return Math.max(bound?.[0] ?? -Infinity, Math.min(bound?.[1] ?? Infinity, value))
  }
  let values = initial.map((value, index) => clampTo(value, index))
  let lambda = 1e-3
  let cost = sumSquares(residualOf(values))
  for (let iteration = 0; iteration < 40; iteration += 1) {
    const base = residualOf(values)
    const step = 1e-4
    const columns = values.map((_, index) => {
      const shifted = [...values]
      shifted[index] = at(shifted, index) + step
      const residuals = residualOf(shifted)
      return residuals.map((value, i) => (value - at(base, i)) / step)
    })
    const normal = values.map((_, row) => values.map((__, column) =>
      (columns[row] ?? []).reduce((sum, value, i) => sum + value * at(columns[column] ?? [], i), 0)))
    const rhs = values.map((_, row) => -(columns[row] ?? []).reduce((sum, value, i) => sum + value * at(base, i), 0))
    for (let i = 0; i < normal.length; i += 1) {
      const row = normal[i]
      if (!row) continue
      row[i] = at(row, i, 1) + lambda * at(row, i, 1)
    }
    const delta = solveLinear(normal, rhs)
    if (!delta) break
    const candidate = values.map((value, index) => clampTo(value + at(delta, index), index))
    const candidateCost = sumSquares(residualOf(candidate))
    if (candidateCost < cost) {
      const improvement = cost - candidateCost
      values = candidate
      cost = candidateCost
      lambda = Math.max(1e-9, lambda * 0.3)
      if (improvement < 1e-14 || Math.hypot(...delta) < 1e-10) break
    } else {
      lambda *= 5
      if (lambda > 1e8) break
    }
  }
  return values
}

function sumSquares(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value * value, 0)
}

/** 高斯消元解 A x = b（部分主元）。 */
function solveLinear(a: readonly (readonly number[])[], b: readonly number[]): number[] | undefined {
  const n = b.length
  const matrix: number[][] = a.map((row, i) => [...row, at(b, i)])
  for (let column = 0; column < n; column += 1) {
    let pivot = column
    for (let row = column + 1; row < n; row += 1) {
      if (Math.abs(at(matrix[row] ?? [], column)) > Math.abs(at(matrix[pivot] ?? [], column))) pivot = row
    }
    if (Math.abs(at(matrix[pivot] ?? [], column)) < 1e-12) return undefined
    const pivotRow = matrix[pivot]
    const currentRow = matrix[column]
    if (pivotRow && currentRow) {
      matrix[pivot] = currentRow
      matrix[column] = pivotRow
    }
    for (let row = column + 1; row < n; row += 1) {
      const target = matrix[row]
      const source = matrix[column]
      if (!target || !source) continue
      const factor = at(target, column) / (at(source, column) || 1)
      for (let k = column; k <= n; k += 1) target[k] = at(target, k) - factor * at(source, k)
    }
  }
  const solution = new Array<number>(n).fill(0)
  for (let row = n - 1; row >= 0; row -= 1) {
    const line = matrix[row] ?? []
    let sum = at(line, n)
    for (let k = row + 1; k < n; k += 1) sum -= at(line, k) * at(solution, k)
    solution[row] = sum / (at(line, row) || 1)
  }
  return solution
}

/** 参数集：曝光、红/蓝增益、饱和度与曲线节点。 */
interface Parameters {
  readonly exposureEv: number
  readonly red: number
  readonly blue: number
  readonly saturation: number
  readonly knots: readonly number[]
}

/**
 * 拟合曝光、白平衡（红/蓝）与单调响应曲线。
 *
 * 两阶段：先拟合曝光与白平衡（曲线固定），再放开曲线内节点与饱和度；每一阶段都以留出误差挑选变体
 * （若给了留出色块）。曲线端点固定，内节点限制在相邻节点的中点之间以保证单调。
 *
 * @param linear 已配准的线性 RGB 渲染
 * @param reference 已配准的参考 sRGB（0..255）
 * @param chips 色块
 * @param config 初始配置
 * @returns 拟合参数与误差
 */
export function fitResponse(linear: LinearImage, reference: SrgbImage, chips: readonly ColorChip[], config: ResponseConfig): ResponseFit {
  if (linear.width !== reference.width || linear.height !== reference.height) throw new Error('渲染与参考必须在同一网格上')
  const raw = sampleBoxesMedian(linear, chips)
  const goal = chipReference(reference, chips)
  const train = chips.map(chip => chip.train !== false)
  const families = chips.map(chip => chip.family ?? 'default')
  const weights = families.map(family => Math.sqrt(4 / families.filter(item => item === family).length))

  const count = config.curveIn.length
  if (count !== config.curveOut.length || count < 3) throw new Error('曲线节点需要至少三个同长度的值')
  for (let i = 1; i < count; i += 1) {
    if (!(at(config.curveIn, i) > at(config.curveIn, i - 1))) throw new Error('曲线输入节点必须严格递增')
    if (!(at(config.curveOut, i) > at(config.curveOut, i - 1))) throw new Error('曲线输出节点必须严格递增')
  }
  const free = config.freeKnots ?? config.curveOut.map((_, index) => index).slice(1, -1)
  const anchor = config.anchorIndex ?? nearestIndex(config.curveIn, 0.46)
  const maxShift = config.maxKnotShift ?? 0.045
  const fitExposure = config.fitExposure !== false
  if (fitExposure && !(anchor > 0 && anchor < count - 1)) throw new Error('拟合曝光需要内部色调锚点')

  const initial: Parameters = {
    exposureEv: config.exposureEv ?? 0,
    red: config.whiteBalance[0],
    blue: config.whiteBalance[2],
    saturation: config.saturation ?? 1,
    knots: [...config.curveOut],
  }
  const moving = free.filter(index => !(fitExposure && index === anchor) && index > 0 && index < count - 1)

  const evaluate = (parameters: Parameters, withCurve: boolean): number[][] => {
    const curveValues = withCurve ? parameters.knots : [...config.curveOut]
    const curve = pchip(config.curveIn, curveValues)
    const tuning: Tuning = {
      exposureEv: parameters.exposureEv,
      whiteBalance: [parameters.red, config.whiteBalance[1], parameters.blue],
      saturation: parameters.saturation,
    }
    return predict(raw, tuning, { input: config.curveIn, curveValues, evaluate: curve })
  }

  const errorOf = (parameters: Parameters, withCurve: boolean): number[] => {
    const predicted = evaluate(parameters, withCurve)
    const data: number[] = []
    predicted.forEach((rgb, i) => {
      if (!train[i]) return
      const weight = at(weights, i, 1)
      rgb.forEach((value, channel) => data.push((value - at(goal[i] ?? [], channel)) * weight))
    })
    // 先验：参数不要离初值太远；曲线节点保持平滑。
    data.push(
      (parameters.red - initial.red) * 0.14,
      (parameters.blue - initial.blue) * 0.14,
      (parameters.exposureEv - initial.exposureEv) * 0.02,
    )
    if (withCurve) {
      data.push((parameters.saturation - initial.saturation) * 0.06)
      for (const index of moving) data.push((at(parameters.knots, index) - at(initial.knots, index)) * 0.58)
      for (let i = 1; i + 1 < moving.length; i += 1) {
        const second = at(parameters.knots, at(moving, i + 1))
          - 2 * at(parameters.knots, at(moving, i))
          + at(parameters.knots, at(moving, i - 1))
        data.push(second * 1.1)
      }
    }
    return data
  }

  const meanAbs = (parameters: Parameters, withCurve: boolean): { fit: number; holdout: number; chipsMae: number[] } => {
    const predicted = evaluate(parameters, withCurve)
    const errors = predicted.map((rgb, i) =>
      255 * rgb.reduce((sum, value, channel) => sum + Math.abs(value - at(goal[i] ?? [], channel)), 0) / 3)
    const fitList = errors.filter((_, i) => train[i])
    const holdList = errors.filter((_, i) => !train[i])
    const mean = (list: number[]): number => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0)
    return {
      fit: mean(fitList),
      holdout: holdList.length ? mean(holdList) : mean(fitList),
      chipsMae: errors,
    }
  }

  // 阶段一：曝光 + 白平衡。
  const keysOne: ('exposureEv' | 'red' | 'blue')[] = [...(fitExposure ? (['exposureEv'] as const) : []), 'red', 'blue']
  const boundsOne: Record<string, readonly [number, number]> = { exposureEv: [-2, 2], red: [0.5, 2], blue: [0.5, 2] }
  const solvedOne = leastSquares(
    keysOne.map(key => initial[key]),
    keysOne.map(key => boundsOne[key] ?? [-Infinity, Infinity]),
    (resolved) => {
      const parameters: Parameters = {
        ...initial,
        exposureEv: fitExposure ? at(resolved, keysOne.indexOf('exposureEv'), initial.exposureEv) : initial.exposureEv,
        red: at(resolved, keysOne.indexOf('red'), initial.red),
        blue: at(resolved, keysOne.indexOf('blue'), initial.blue),
      }
      return errorOf(parameters, false)
    },
  )
  const afterOne: Parameters = {
    ...initial,
    exposureEv: fitExposure ? at(solvedOne, keysOne.indexOf('exposureEv'), initial.exposureEv) : initial.exposureEv,
    red: at(solvedOne, keysOne.indexOf('red'), initial.red),
    blue: at(solvedOne, keysOne.indexOf('blue'), initial.blue),
  }

  // 阶段二：曲线内节点 + 饱和度。
  const limitsTwo: [number, number][] = [
    ...moving.map((index) => {
      const center = at(initial.knots, index)
      const left = (at(initial.knots, index - 1) + center) / 2
      const right = (center + at(initial.knots, index + 1)) / 2
      return [Math.max(center - maxShift, left), Math.min(center + maxShift, right)] as [number, number]
    }),
    [0.5, 1.6],
  ]
  const startTwo = [...moving.map(index => at(afterOne.knots, index)), afterOne.saturation]
  const solvedTwo = leastSquares(startTwo, limitsTwo, (resolved) => {
    const knots = [...afterOne.knots]
    moving.forEach((index, i) => { knots[index] = at(resolved, i, at(afterOne.knots, index)) })
    return errorOf({ ...afterOne, knots, saturation: at(resolved, moving.length, afterOne.saturation) }, true)
  })
  const knotsTwo = [...afterOne.knots]
  moving.forEach((index, i) => { knotsTwo[index] = at(solvedTwo, i, at(afterOne.knots, index)) })
  const afterTwo: Parameters = { ...afterOne, knots: knotsTwo, saturation: at(solvedTwo, moving.length, afterOne.saturation) }

  const scoreOne = meanAbs(afterOne, false)
  const scoreTwo = meanAbs(afterTwo, true)
  const useCurve = scoreTwo.holdout <= scoreOne.holdout + 0.03
  const chosen = useCurve ? { parameters: afterTwo, score: scoreTwo } : { parameters: afterOne, score: scoreOne }
  return {
    exposureEv: chosen.parameters.exposureEv,
    whiteBalance: [chosen.parameters.red, config.whiteBalance[1], chosen.parameters.blue],
    saturation: chosen.parameters.saturation,
    curveIn: [...config.curveIn],
    curveOut: useCurve ? [...chosen.parameters.knots] : [...config.curveOut],
    fitMae: chosen.score.fit,
    holdoutMae: chosen.score.holdout,
    chipsMae: chosen.score.chipsMae,
  }
}

/** 最近值的下标。 */
function nearestIndex(values: readonly number[], target: number): number {
  let best = 0
  for (let i = 1; i < values.length; i += 1) {
    if (Math.abs(at(values, i) - target) < Math.abs(at(values, best) - target)) best = i
  }
  return best
}
