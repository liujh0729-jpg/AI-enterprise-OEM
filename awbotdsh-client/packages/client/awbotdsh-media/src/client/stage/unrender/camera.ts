/**
 * 针孔相机：像素 ↔ 相机射线 ↔ 世界点。
 *
 * 移植自 Unrender（MIT，见 README）。约定与 Blender 相机一致：
 * 相机局部坐标 +X 向右、+Y 向下、+Z 向前（-Z 是视线方向时由调用方翻转），
 * 图像坐标原点在左上角，像素坐标指向像素中心。
 * `cameraToWorld` 是行主序 4×4（或至少 3×4）的相机到世界变换。
 */

/** 行主序矩阵：3×4 或 4×4，按行拍平。 */
export type Matrix = readonly number[]

/** 针孔相机参数；宽高用于画幅相关的换算。 */
export interface PinholeCamera {
  /** 水平焦距（像素）。 */
  readonly fx: number
  /** 垂直焦距；缺省等于 fx（方形像素）。 */
  readonly fy?: number
  /** 主点 x（像素，左上原点）。 */
  readonly cx: number
  /** 主点 y（像素）。 */
  readonly cy: number
  /** 相机到世界变换（行主序 3×4 或 4×4）。 */
  readonly cameraToWorld: Matrix
  readonly width: number
  readonly height: number
}

/** 焦距的垂直分量：方形像素时等于水平焦距。 */
export function focalY(camera: PinholeCamera): number {
  return camera.fy ?? camera.fx
}

/** 由 35mm 等效镜头毫米数与传感器宽（默认 36mm）求水平焦距（像素）：fx = lens·W/sensor。 */
export function focalFromLens(lensMm: number, sensorWidthMm: number, widthPx: number): number {
  return (lensMm * widthPx) / Math.max(1e-9, sensorWidthMm)
}

/** 由水平焦距与图像宽求水平视场角（度）。 */
export function horizontalFovDegrees(fx: number, widthPx: number): number {
  return (2 * Math.atan(widthPx / (2 * Math.max(1e-9, fx))) * 180) / Math.PI
}

/** 由垂直焦距与图像高求垂直视场角（度）。 */
export function verticalFovDegrees(fy: number, heightPx: number): number {
  return (2 * Math.atan(heightPx / (2 * Math.max(1e-9, fy))) * 180) / Math.PI
}

/**
 * 由 35mm 等效焦距与画幅求垂直视场角（度），等价于 Blender 的传感器水平适配。
 *
 * @param focalLength 镜头毫米数
 * @param aspect 画幅宽高比（宽/高）
 * @param sensorWidthMm 传感器宽，默认 36
 */
export function verticalFovFromLens(focalLength: number, aspect: number, sensorWidthMm = 36): number {
  const sensorHeight = sensorWidthMm / Math.max(1e-9, aspect)
  return (2 * Math.atan(sensorHeight / (2 * Math.max(1e-9, focalLength))) * 180) / Math.PI
}

/**
 * 像素中心 → 世界方向（每单位轴向深度）。
 *
 * @param camera 相机
 * @param pixels 像素中心坐标数组，交错 x/y
 * @returns 世界方向数组，每个像素一个三元组
 */
export function pixelRays(camera: PinholeCamera, pixels: readonly number[]): number[] {
  const fy = focalY(camera)
  const rotation = rotationOf(camera.cameraToWorld)
  const [r0, r1, r2, r3, r4, r5, r6, r7, r8] = rotation as [number, number, number, number, number, number, number, number, number]
  const out: number[] = []
  for (let i = 0; i + 1 < pixels.length; i += 2) {
    const u = (pixels[i] ?? 0) + 0.5
    const v = (pixels[i + 1] ?? 0) + 0.5
    const lx = (u - camera.cx) / camera.fx
    const ly = (camera.cy - v) / fy
    const lz = -1
    out.push(r0 * lx + r1 * ly + r2 * lz, r3 * lx + r4 * ly + r5 * lz, r6 * lx + r7 * ly + r8 * lz)
  }
  return out
}

/**
 * 像素 + 深度 → 世界坐标。
 *
 * @param camera 相机
 * @param pixels 像素中心坐标，交错 x/y
 * @param depths 每个像素的轴向深度（正数），或单一标量
 * @returns 世界坐标，交错 x/y/z
 */
export function unproject(camera: PinholeCamera, pixels: readonly number[], depths: number | readonly number[]): number[] {
  const rays = pixelRays(camera, pixels)
  const [ox, oy, oz] = [camera.cameraToWorld[3] ?? 0, camera.cameraToWorld[7] ?? 0, camera.cameraToWorld[11] ?? 0]
  const out: number[] = []
  const count = pixels.length / 2
  for (let i = 0; i < count; i += 1) {
    const depth = typeof depths === 'number' ? depths : depths[i] ?? 0
    if (!(depth > 0)) throw new Error('深度必须为正数')
    out.push(
      ox + (rays[i * 3] ?? 0) * depth,
      oy + (rays[i * 3 + 1] ?? 0) * depth,
      oz + (rays[i * 3 + 2] ?? 0) * depth,
    )
  }
  return out
}

/**
 * 世界点 → 像素中心。
 *
 * @param camera 相机
 * @param points 世界坐标，交错 x/y/z
 * @returns 像素中心坐标；相机后方的点返回 null（该点位置为 null）
 */
export function projectPoints(camera: PinholeCamera, points: readonly number[]): (number[] | null)[] {
  const worldToCamera = invertRigid(camera.cameraToWorld)
  const fy = focalY(camera)
  const out: (number[] | null)[] = []
  for (let i = 0; i + 2 < points.length; i += 3) {
    const p = [points[i] ?? 0, points[i + 1] ?? 0, points[i + 2] ?? 0]
    const local = applyRigid(worldToCamera, p)
    if (!(local[2] < 0)) {
      out.push(null)
      continue
    }
    out.push([
      (local[0] / -local[2]) * camera.fx + camera.cx - 0.5,
      // 相机 +Y 朝下，像素 y 也朝下：与原实现 `xy * [fx, -fx]` 一致再回加主点。
      -(local[1] / -local[2]) * fy + camera.cy - 0.5,
    ])
  }
  return out
}

/** 相机到世界矩阵的 3×3 旋转部分（行主序）。
 * 4×4 时取前 3 行前 3 列；3×4 时取前 3 行前 3 列。
 */
function rotationOf(matrix: Matrix): number[] {
  return [
    matrix[0] ?? 1, matrix[1] ?? 0, matrix[2] ?? 0,
    matrix[4] ?? 0, matrix[5] ?? 1, matrix[6] ?? 0,
    matrix[8] ?? 0, matrix[9] ?? 0, matrix[10] ?? 1,
  ]
}

/**
 * 刚体变换求逆（旋转转置 + 平移）。
 *
 * @param matrix 行主序 3×4 或 4×4 相机到世界矩阵
 * @returns 世界到相机矩阵，行主序 3×4（12 个数）
 */
export function invertRigid(matrix: Matrix): number[] {
  const r = rotationOf(matrix)
  // 旋转矩阵的转置（世界 → 相机），再对平移取负。
  const [r0, r1, r2, r3, r4, r5, r6, r7, r8] = r as [number, number, number, number, number, number, number, number, number]
  const [tx, ty, tz] = [matrix[3] ?? 0, matrix[7] ?? 0, matrix[11] ?? 0]
  const invT: [number, number, number] = [
    -(r0 * tx + r3 * ty + r6 * tz),
    -(r1 * tx + r4 * ty + r7 * tz),
    -(r2 * tx + r5 * ty + r8 * tz),
  ]
  return [r0, r3, r6, invT[0], r1, r4, r7, invT[1], r2, r5, r8, invT[2]]
}

/** 3×4 变换作用于点。 */
function applyRigid(matrix: readonly number[], point: readonly number[]): [number, number, number] {
  const [x, y, z] = [point[0] ?? 0, point[1] ?? 0, point[2] ?? 0]
  return [
    (matrix[0] ?? 0) * x + (matrix[1] ?? 0) * y + (matrix[2] ?? 0) * z + (matrix[3] ?? 0),
    (matrix[4] ?? 0) * x + (matrix[5] ?? 0) * y + (matrix[6] ?? 0) * z + (matrix[7] ?? 0),
    (matrix[8] ?? 0) * x + (matrix[9] ?? 0) * y + (matrix[10] ?? 0) * z + (matrix[11] ?? 0),
  ]
}

/**
 * 3×3 内参矩阵：K = [[fx, 0, cx], [0, fy, cy], [0, 0, 1]]（行主序 9 个数）。
 *
 * @param camera 相机
 */
export function intrinsicMatrix(camera: PinholeCamera): number[] {
  return [camera.fx, 0, camera.cx, 0, focalY(camera), camera.cy, 0, 0, 1]
}

/**
 * 从内参矩阵拆出相机（相机到世界取单位阵时）。
 *
 * @param k 行主序 3×3 内参
 * @param width 图像宽
 * @param height 图像高
 */
export function cameraFromIntrinsic(k: readonly number[], width: number, height: number): PinholeCamera {
  return {
    fx: k[0] ?? 1,
    fy: k[4] ?? k[0] ?? 1,
    cx: k[2] ?? width / 2,
    cy: k[5] ?? height / 2,
    cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    width,
    height,
  }
}
