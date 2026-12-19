/**
 * 画面方向判定：是否横倒（侧放）以及需要旋转多少度。
 *
 * 移植自 MoneyPrinterTurbo（MIT）app/services/video_orientation.py 的判定策略：
 * 逐帧测量方向、至少三帧一致才判为横倒、方向冲突或正值时保留原样（保护倾斜镜头与混剪）。
 * 模型推理部分不移植，这里接受调用方给出的每帧方向置信度分布。
 */

/** 单帧方向测量：0/90/180/270 度的置信度（0-1）。 */
export type DirectionScores = Readonly<Record<0 | 90 | 180 | 270, number>>

/** 判定结果。 */
export interface OrientationVerdict {
  /** 需要应用的旋转角度：0 表示不旋转，90/270 表示横倒。 */
  readonly rotate: 0 | 90 | 180 | 270
  /** 是否判为横倒（需要旋转 90 或 270）。 */
  readonly sideways: boolean
  /** 简短中文说明。 */
  readonly reason: string
}

/** 单帧的方向与置信度。 */
export interface FrameDirection {
  readonly direction: 0 | 90 | 180 | 270
  readonly confidence: number
}

/** 严格阈值：置信度达到它且方向距直角 20 度内才接受。 */
export const STRICT_CONFIDENCE = 0.738

/**
 * 把原始角度分数吸附到最近的直角，并计算围绕直角的置信度。
 * @param scores - 0/90/180/270 的置信度。
 * @returns 吸附后的直角与围绕它 ±20 度的累计置信度。
 */
export function snapDirection(scores: DirectionScores): FrameDirection {
  const entries = ([0, 90, 180, 270] as const).map(angle => [angle, Math.max(0, scores[angle])] as const)
  let best: 0 | 90 | 180 | 270 = 0
  let bestScore = -1
  for (const [angle, score] of entries) {
    if (score > bestScore) {
      best = angle
      bestScore = score
    }
  }
  // 围绕直角的置信度：自身加上相邻两档的四分之一（±20 度落在相邻两格之内）。
  const neighbours: Record<0 | 90 | 180 | 270, readonly (0 | 90 | 180 | 270)[]> = {
    0: [270, 90],
    90: [0, 180],
    180: [90, 270],
    270: [180, 0],
  }
  const spread = neighbours[best].reduce<number>((sum, angle) => sum + Math.max(0, scores[angle]) * 0.25, 0)
  const confidence = Math.min(1, bestScore + spread)
  return { direction: best, confidence }
}

/**
 * 依据多帧测量判定是否需要旋转。
 * @param frames - 每帧的方向与置信度（来自 snapDirection）。
 * @returns 判定；横倒需要至少三帧一致、方向为 90 或 270、且没有冲突。
 */
export function judgeOrientation(frames: readonly FrameDirection[]): OrientationVerdict {
  let direction: 0 | 90 | 180 | 270 | null = null
  let matching = 0
  for (const frame of frames) {
    if (frame.confidence < STRICT_CONFIDENCE) continue
    if (!(frame.direction === 90 || frame.direction === 270)) {
      // 清晰地看到正向（0/180）：保留原样。
      return { rotate: 0, sideways: false, reason: '画面方向正常，不旋转' }
    }
    if (direction !== null && direction !== frame.direction) {
      // 方向互相矛盾：可能是倾斜镜头或混剪，保留原样。
      return { rotate: 0, sideways: false, reason: '多帧方向互相矛盾，保留原样' }
    }
    direction = frame.direction
    matching += 1
  }
  if (direction !== null && matching >= 3) {
    return { rotate: direction, sideways: true, reason: `至少 ${String(matching)} 帧一致横倒，旋转 ${String(direction)} 度` }
  }
  return { rotate: 0, sideways: false, reason: '证据不足，保留原样' }
}

/** ffmpeg 的顺时针旋转变换：用于把横倒画面转正。 */
export function rotationFilter(rotate: 0 | 90 | 180 | 270): string {
  // 顺时针旋转角度 = 需要转正的度数；transpose 的 2 个变体覆盖 90/270。
  if (rotate === 90) return 'transpose=1'
  if (rotate === 180) return 'hflip,vflip'
  if (rotate === 270) return 'transpose=2'
  return ''
}
