/**
 * 参考画面与渲染画面的对比测量。
 *
 * 移植自 Unrender `review/image/{compare,silhouette,residuals}.py` 的度量部分（MIT，见 README）。
 * 只有指标与数据结构是纯函数；并排图、热力图等面板绘制留给界面层。
 * 输入都是同一网格上的 RGBA typed array（宽高一致，左上原点）。
 */

/** 一张 RGBA 图像（0..255）。 */
export interface Image {
  readonly data: Uint8ClampedArray | Uint8Array
  readonly width: number
  readonly height: number
}

/** 对比指标：均以 0..1 归一。 */
export interface CompareMetrics {
  /** 平均绝对误差。 */
  readonly mae: number
  /** 均方误差。 */
  readonly mse: number
  /** 峰值信噪比（dB），完全一致时为 Infinity。 */
  readonly psnr: number
  /** 剪影 IoU；任一侧没有提供剪影时为 null。 */
  readonly iou: number | null
  /** 剪影交并像素数。 */
  readonly intersection: number
  readonly union: number
}

/** 对比输入：参考与渲染，以及可选的二值剪影（每像素 0/非 0）。 */
export interface CompareInput {
  readonly reference: Image
  readonly render: Image
  /** 参考剪影；与 renderMask 同时给出时才计算 IoU。 */
  readonly referenceMask?: Uint8Array
  readonly renderMask?: Uint8Array
  /** 剪影对齐到图像网格的最小阈值，默认 1（非 0 即前景）。 */
  readonly maskThreshold?: number
}

/** 检查两张图同尺寸。 */
export function assertSameGrid(a: Image, b: Image): void {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`图像尺寸不一致：${a.width}×${a.height} vs ${b.width}×${b.height}`)
  }
}

/** 像素均值：RGB 三通道平均（alpha 忽略）。 */
function meanRgb(image: Image, index: number): number {
  const offset = index * 4
  return ((image.data[offset] ?? 0) + (image.data[offset + 1] ?? 0) + (image.data[offset + 2] ?? 0)) / 3
}

/**
 * 对比两张图：MAE、MSE、PSNR 与剪影 IoU。
 *
 * @param input 参考、渲染与可选剪影
 * @returns 指标；值域 0..1（IoU 也是）
 */
export function compareImages(input: CompareInput): CompareMetrics {
  const { reference, render } = input
  assertSameGrid(reference, render)
  const count = reference.width * reference.height
  let absolute = 0
  let squared = 0
  for (let index = 0; index < count; index += 1) {
    const offset = index * 4
    for (let channel = 0; channel < 3; channel += 1) {
      const delta = ((reference.data[offset + channel] ?? 0) - (render.data[offset + channel] ?? 0)) / 255
      absolute += Math.abs(delta)
      squared += delta * delta
    }
  }
  const mae = absolute / (count * 3)
  const mse = squared / (count * 3)
  const psnr = mse === 0 ? Number.POSITIVE_INFINITY : 10 * Math.log10(1 / mse)

  let iou: number | null = null
  let intersection = 0
  let union = 0
  if (input.referenceMask && input.renderMask) {
    const threshold = input.maskThreshold ?? 1
    for (let index = 0; index < count; index += 1) {
      const inRef = (input.referenceMask[index] ?? 0) >= threshold
      const inRender = (input.renderMask[index] ?? 0) >= threshold
      if (inRef && inRender) intersection += 1
      if (inRef || inRender) union += 1
    }
    iou = union === 0 ? 0 : intersection / union
  }
  return { mae, mse, psnr, iou, intersection, union }
}

/** 二值剪影的边界量度。 */
export interface SilhouetteLandmarks {
  /** 最上、最下一行（含）。 */
  readonly top: number
  readonly bottom: number
  /** 各行宽度的最大值与所在行。 */
  readonly maxRowWidth: number
  readonly widestRow: number
  readonly widestLeft: number
  readonly widestRight: number
}

/**
 * 剪影的关键量度：上下边界、最宽行及其左右边界。
 *
 * @param mask 非 0 为前景，长度 width×height
 * @param width 图像宽
 * @param height 图像高
 * @returns 量度；剪影为空时返回 null
 */
export function maskLandmarks(mask: ArrayLike<number>, width: number, height: number): SilhouetteLandmarks | null {
  let top = -1
  let bottom = -1
  let maxRowWidth = 0
  let widestRow = 0
  let widestLeft = 0
  let widestRight = 0
  const lefts: number[] = []
  const rights: number[] = []
  for (let y = 0; y < height; y += 1) {
    let left = -1
    let right = -1
    for (let x = 0; x < width; x += 1) {
      if (!((mask[y * width + x] ?? 0) > 0)) continue
      if (left < 0) left = x
      right = x
    }
    lefts.push(left)
    rights.push(right)
    if (left < 0) continue
    if (top < 0) top = y
    bottom = y
    const rowWidth = right - left + 1
    if (rowWidth > maxRowWidth) {
      maxRowWidth = rowWidth
      widestRow = y
    }
  }
  if (top < 0) return null
  widestLeft = lefts[widestRow] ?? 0
  widestRight = rights[widestRow] ?? width - 1
  return { top, bottom, maxRowWidth, widestRow, widestLeft, widestRight }
}

/** 残差热区：固定窗口内加权残差最大的位置。 */
export interface ResidualHotspot {
  /** 窗口左上角（像素）。 */
  readonly x: number
  readonly y: number
  /** 窗口内平滑残差之和。 */
  readonly score: number
}

/**
 * 在给定掩码区域内找残差最强的固定窗口。
 *
 * @param reference 参考图
 * @param render 渲染图
 * @param window 窗口宽高（像素）
 * @param options 掩码、平滑sigma 与阈值
 * @returns 窗口位置；没有超过阈值的像素时返回 null
 */
export function findResidualHotspot(
  reference: Image,
  render: Image,
  window: { readonly width: number; readonly height: number },
  options: { readonly mask?: Uint8Array; readonly sigma?: number; readonly threshold?: number } = {},
): ResidualHotspot | null {
  assertSameGrid(reference, render)
  const { width, height } = reference
  const ww = Math.max(1, Math.round(window.width))
  const wh = Math.max(1, Math.round(window.height))
  if (ww > width || wh > height) throw new Error('窗口必须能放进图像')
  const threshold = options.threshold ?? 12 / 255
  // 残差幅度（单通道平均后的绝对值，0..1）。
  const magnitude = new Float32Array(width * height)
  for (let index = 0; index < width * height; index += 1) {
    if (options.mask && !((options.mask[index] ?? 0) > 0)) continue
    magnitude[index] = Math.abs(meanRgb(reference, index) - meanRgb(render, index)) / 255
  }
  const smoothed = boxBlur(magnitude, width, height, Math.max(1, Math.round(options.sigma ?? 3)))
  // 阈值化后用积分图求窗口和。
  const weights = new Float32Array(width * height)
  for (let index = 0; index < weights.length; index += 1) {
    weights[index] = (smoothed[index] ?? 0) >= threshold ? (smoothed[index] ?? 0) : 0
  }
  const integral = integralImage(weights, width, height)
  let best: ResidualHotspot | null = null
  for (let y = 0; y + wh <= height; y += 1) {
    for (let x = 0; x + ww <= width; x += 1) {
      const score = windowSum(integral, width, x, y, ww, wh)
      if (score > 0 && (!best || score > best.score)) best = { x, y, score }
    }
  }
  return best
}

/** 用可分离盒式滤波近似高斯模糊。 */
function boxBlur(input: Float32Array, width: number, height: number, radius: number): Float32Array {
  const horizontal = new Float32Array(input.length)
  for (let y = 0; y < height; y += 1) {
    let sum = 0
    let count = 0
    for (let x = -radius; x <= radius; x += 1) {
      if (x >= 0 && x < width) {
        sum += input[y * width + x] ?? 0
        count += 1
      }
    }
    for (let x = 0; x < width; x += 1) {
      horizontal[y * width + x] = sum / Math.max(1, count)
      const out = x - radius
      const next = x + radius + 1
      if (out >= 0 && out < width) {
        sum -= input[y * width + out] ?? 0
        count -= 1
      }
      if (next >= 0 && next < width) {
        sum += input[y * width + next] ?? 0
        count += 1
      }
    }
  }
  const output = new Float32Array(input.length)
  for (let x = 0; x < width; x += 1) {
    let sum = 0
    let count = 0
    for (let y = -radius; y <= radius; y += 1) {
      if (y >= 0 && y < height) {
        sum += horizontal[y * width + x] ?? 0
        count += 1
      }
    }
    for (let y = 0; y < height; y += 1) {
      output[y * width + x] = sum / Math.max(1, count)
      const out = y - radius
      const next = y + radius + 1
      if (out >= 0 && out < height) {
        sum -= horizontal[out * width + x] ?? 0
        count -= 1
      }
      if (next >= 0 && next < height) {
        sum += horizontal[next * width + x] ?? 0
        count += 1
      }
    }
  }
  return output
}

/** 积分图：尺寸 (width+1)×(height+1)，首行首列为 0。 */
function integralImage(values: Float32Array, width: number, height: number): Float64Array {
  const integral = new Float64Array((width + 1) * (height + 1))
  for (let y = 0; y < height; y += 1) {
    let rowSum = 0
    for (let x = 0; x < width; x += 1) {
      rowSum += values[y * width + x] ?? 0
      integral[(y + 1) * (width + 1) + (x + 1)] = (integral[y * (width + 1) + (x + 1)] ?? 0) + rowSum
    }
  }
  return integral
}

/** 积分图上取窗口和（x,y 为左上角）。 */
function windowSum(integral: Float64Array, width: number, x: number, y: number, w: number, h: number): number {
  const stride = width + 1
  const right = x + w
  const bottom = y + h
  return (
    (integral[bottom * stride + right] ?? 0)
    - (integral[y * stride + right] ?? 0)
    - (integral[bottom * stride + x] ?? 0)
    + (integral[y * stride + x] ?? 0)
  )
}

/** 帧间闪烁：区域平均亮度的二阶差分 RMS（8 位灰阶）。 */
export interface FlickerResult {
  /** 逐帧区域平均亮度。 */
  readonly meanTrace: readonly number[]
  /** 二阶差分（以中间帧为准）。 */
  readonly secondDifference: readonly number[]
  /** 二阶差分的 RMS。 */
  readonly rmsSecondDifference: number
}

/**
 * 测量相邻帧在固定区域内的亮度抖动。
 *
 * @param grayFrames 至少 3 帧同尺寸灰度图（0..255）
 * @param mask 非 0 为测量区域，长度 width×height
 * @returns 平均亮度轨迹与二阶差分 RMS
 */
export function regionMeanFlicker(grayFrames: readonly ArrayLike<number>[], mask: ArrayLike<number>): FlickerResult {
  if (grayFrames.length < 3) throw new Error('二阶差分至少需要三帧')
  const trace = grayFrames.map((frame) => {
    let sum = 0
    let count = 0
    for (let index = 0; index < mask.length; index += 1) {
      if (!((mask[index] ?? 0) > 0)) continue
      sum += frame[index] ?? 0
      count += 1
    }
    if (count === 0) throw new Error('测量区域为空')
    return sum / count
  })
  const differences: number[] = []
  for (let index = 1; index + 1 < trace.length; index += 1) {
    differences.push((trace[index + 1] ?? 0) - 2 * (trace[index] ?? 0) + (trace[index - 1] ?? 0))
  }
  const rms = Math.sqrt(differences.reduce((sum, value) => sum + value * value, 0) / Math.max(1, differences.length))
  return { meanTrace: trace, secondDifference: differences, rmsSecondDifference: rms }
}
