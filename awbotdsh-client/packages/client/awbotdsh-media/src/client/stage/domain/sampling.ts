/**
 * 3D 导演台采样：关键帧插值与逐帧取值（纯函数）。
 *
 * 编辑预览与导出循环调用同一组函数，保证所见即所得。
 * 插值语义（对齐 MONOFORM 参考实现）：
 * - `hold` 保持左关键帧值；`linear` 原样；默认 `smooth` 用 smoothstep 缓动。
 * - 插值属性属于区间的**左关键帧**。
 * - 角度分量沿最短弧插值，避免 359° → 1° 绕一整圈。
 */

import type {
  StageActor,
  StageActorKeyframe,
  StageAnimation,
  StageCamera,
  StageCameraKeyframe,
  StageFCurve,
  StageInterpolation,
  StageShot,
  Vec3,
} from '../../../contract/stage.ts'
import { evaluateFCurve, keypointFrames, toStageInterpolation } from './fcurve.ts'

export const vec3 = (value: Vec3): Vec3 => [value[0], value[1], value[2]]

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

/** 最短弧角度插值：把 b-a 归一化到 (-π, π] 再线性。 */
export const lerpAngle = (a: number, b: number, t: number): number =>
  a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t

export const ease = (t: number): number => t * t * (3 - 2 * t)

export const normalizeInterpolation = (value: unknown): StageInterpolation =>
  value === 'linear' || value === 'hold' ? value : 'smooth'

/** 区间插值权重：由左关键帧的插值属性决定。 */
export function segmentAmount(left: { readonly interpolation?: StageInterpolation } | undefined, amount: number): number {
  if (left?.interpolation === 'hold') return 0
  if (left?.interpolation === 'linear') return amount
  return ease(amount)
}

const lerpVec3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
]

const lerpAngleVec3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
  lerpAngle(a[0], b[0], t),
  lerpAngle(a[1], b[1], t),
  lerpAngle(a[2], b[2], t),
]

/** 按帧号排序后的副本；同帧重复时后者覆盖。 */
function sortedKeys<K extends { readonly frame: number }>(keys: readonly K[]): K[] {
  const byFrame = new Map<number, K>()
  for (const key of keys) byFrame.set(key.frame, key)
  return [...byFrame.values()].sort((a, b) => a.frame - b.frame)
}

/**
 * 相机逐帧采样。
 *
 * 空轨道返回给定相机；早于/晚于首尾关键帧时钳制到端点；位置与焦距线性，
 * 旋转沿最短弧。画幅不随时间变化，由调用方传入。
 */
export function sampleCamera(
  track: readonly StageCameraKeyframe[],
  frame: number,
  fallback: StageCamera,
): StageCamera {
  const keys = sortedKeys(track)
  const first = keys[0]
  if (!first) return fallback
  const exact = keys.find(key => key.frame === frame)
  if (exact) return { ...fallback, position: vec3(exact.position), rotation: vec3(exact.rotation), focalLength: exact.focalLength }
  if (frame <= first.frame) {
    return { ...fallback, position: vec3(first.position), rotation: vec3(first.rotation), focalLength: first.focalLength }
  }
  const last = keys[keys.length - 1] ?? first
  if (frame >= last.frame) {
    return { ...fallback, position: vec3(last.position), rotation: vec3(last.rotation), focalLength: last.focalLength }
  }
  const rightIndex = keys.findIndex(key => key.frame >= frame)
  const left = keys[rightIndex - 1] ?? first
  const right = keys[rightIndex] ?? last
  const t = segmentAmount(left, (frame - left.frame) / Math.max(1, right.frame - left.frame))
  return {
    ...fallback,
    position: lerpVec3(left.position, right.position, t),
    rotation: lerpAngleVec3(left.rotation, right.rotation, t),
    focalLength: lerp(left.focalLength, right.focalLength, t),
  }
}

/** 采样后的角色快照：变换与姿态都已插值。 */
export interface ActorSnapshot {
  readonly position: Vec3
  readonly rotation: Vec3
  readonly scale: Vec3
  readonly pose: string
  readonly poseTime: number
  readonly continuousMotion: boolean
  readonly rigRoot: Vec3
  readonly joints: Readonly<Record<string, Vec3>>
  /** 当前动作段起点帧；连续循环动作据此累计相位。 */
  readonly motionStartFrame: number
}

const jointsLerp = (
  a: Readonly<Record<string, Vec3>>,
  b: Readonly<Record<string, Vec3>>,
  t: number,
): Record<string, Vec3> => {
  const out: Record<string, Vec3> = {}
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const left = a[id] ?? [0, 0, 0]
    const right = b[id] ?? [0, 0, 0]
    out[id] = lerpVec3(left, right, t)
  }
  return out
}

/** 同帧合并、排序，并钳制到 [0, maxFrame]。 */
export function clampKeyframes<K extends { readonly frame: number }>(keys: readonly K[], maxFrame: number): K[] {
  return sortedKeys(keys.map(key => ({ ...key, frame: Math.min(maxFrame, Math.max(0, Math.round(key.frame))) })))
}

/** 与 v1 关键帧一致的插值：v2 的 constant/linear/bezier 映射回 hold/linear/smooth。 */
export function interpolationOf(curve: StageFCurve, frame: number): StageInterpolation {
  let kind = curve.keypoints?.[0]?.interpolation ?? 'linear'
  for (const key of [...(curve.keypoints ?? [])].sort((a, b) => a.frame - b.frame)) {
    if (key.frame > frame) break
    kind = key.interpolation
  }
  return toStageInterpolation(kind)
}

/**
 * 从 v2 文档的动画派生 v1 轨道（文档没有对应 Action 时返回 undefined）。
 *
 * v2 的 F-Curve 是唯一真源；UI 与导出仍按 v1 轨道消费，所以这里把同一份
 * 动画数据投影回轨道形状，采样结果与 F-Curve 求值一致。
 */
export function cameraTrackFromAnimation(animation: StageAnimation | undefined, shot: StageShot): StageCameraKeyframe[] | undefined {
  const action = animation?.actions[`camera:${shot.id}`]
  if (!action || action.fcurves.length === 0) return undefined
  const curveOf = (path: string, index: number): StageFCurve | undefined =>
    action.fcurves.find(curve => curve.dataPath === path && (curve.index ?? 0) === index)
  const curves = [
    curveOf('location', 0), curveOf('location', 1), curveOf('location', 2),
    curveOf('rotation_euler', 0), curveOf('rotation_euler', 1), curveOf('rotation_euler', 2),
    curveOf('lens', 0),
  ]
  const present = curves.filter((curve): curve is StageFCurve => Boolean(curve))
  if (present.length === 0) return undefined
  const frames = keypointFrames(present)
  const at = (curve: StageFCurve | undefined, frame: number, fallback: number): number =>
    curve ? evaluateFCurve(curve, frame) : fallback
  return frames.map((frame) => ({
    frame,
    interpolation: interpolationOf(curves[0] ?? present[0] as StageFCurve, frame),
    position: [at(curves[0], frame, 0), at(curves[1], frame, 0), at(curves[2], frame, 0)] as Vec3,
    rotation: [at(curves[3], frame, 0), at(curves[4], frame, 0), at(curves[5], frame, 0)] as Vec3,
    focalLength: at(curves[6], frame, shot.camera.focalLength),
  }))
}

/** 从 v2 文档的动画派生某个角色的轨道（没有对应 Action 时返回 undefined）。 */
export function actorTrackFromAnimation(animation: StageAnimation | undefined, actorId: string): StageActorKeyframe[] | undefined {
  const action = animation?.actions[`armature:${actorId}`]
  if (!action || action.fcurves.length === 0) return undefined
  const curveOf = (path: string, index?: number): StageFCurve | undefined =>
    action.fcurves.find(curve => curve.dataPath === path && (index === undefined || (curve.index ?? 0) === index))
  const transform = [
    curveOf('location', 0), curveOf('location', 1), curveOf('location', 2),
    curveOf('rotation_euler', 0), curveOf('rotation_euler', 1), curveOf('rotation_euler', 2),
    curveOf('scale', 0), curveOf('scale', 1), curveOf('scale', 2),
    curveOf('pose.bones.root.location', 0), curveOf('pose.bones.root.location', 1), curveOf('pose.bones.root.location', 2),
  ]
  const phase = curveOf('pose.phase')
  const continuous = curveOf('pose.continuousMotion')
  const joints = [...new Set(action.fcurves
    .map(curve => /^pose\.bones\.(.+)\.rotation_euler$/u.exec(curve.dataPath)?.[1])
    .filter((joint): joint is string => Boolean(joint)))]
  const present = action.fcurves.filter(curve => curve.keypoints.length > 0)
  if (present.length === 0) return undefined
  const frames = keypointFrames(present)
  const at = (curve: StageFCurve | undefined, frame: number, fallback: number): number =>
    curve ? evaluateFCurve(curve, frame) : fallback
  return frames.map((frame) => {
    const jointRecord: Record<string, Vec3> = {}
    for (const joint of joints) {
      jointRecord[joint] = [
        at(curveOf(`pose.bones.${joint}.rotation_euler`, 0), frame, 0),
        at(curveOf(`pose.bones.${joint}.rotation_euler`, 1), frame, 0),
        at(curveOf(`pose.bones.${joint}.rotation_euler`, 2), frame, 0),
      ]
    }
    const clipCurves = action.fcurves.filter(curve => curve.dataPath.startsWith('pose.clip['))
    let pose = 'idle'
    for (const curve of clipCurves) {
      if (evaluateFCurve(curve, frame) >= 0.5) {
        pose = /^pose\.clip\["(.*)"\]$/u.exec(curve.dataPath)?.[1] ?? curve.dataPath
        break
      }
    }
    return {
      frame,
      interpolation: interpolationOf(transform[0] ?? present[0] as StageFCurve, frame),
      position: [at(transform[0], frame, 0), at(transform[1], frame, 0), at(transform[2], frame, 0)] as Vec3,
      rotation: [at(transform[3], frame, 0), at(transform[4], frame, 0), at(transform[5], frame, 0)] as Vec3,
      scale: [at(transform[6], frame, 1), at(transform[7], frame, 1), at(transform[8], frame, 1)] as Vec3,
      pose,
      poseTime: at(phase, frame, 0),
      continuousMotion: at(continuous, frame, 0) >= 0.5,
      rigRoot: [at(transform[9], frame, 0), at(transform[10], frame, 0), at(transform[11], frame, 0)] as Vec3,
      joints: jointRecord,
    }
  })
}

/**
 * 角色逐帧采样。
 *
 * 关键帧带有完整姿态快照。同动作状态（pose 与循环开关相同）的连续关键帧
 * 构成一个动作段；段内打开 continuousMotion 的循环动作，其相位按
 * `poseTime + (frame - 段起点)/循环时长` 推进。位置/缩放线性，旋转最短弧，
 * 关节增量线性。
 */
export function sampleActor(
  actor: StageActor,
  track: readonly StageActorKeyframe[],
  frame: number,
  fps: number,
  clipDurationOf: (clip: string) => number | undefined,
): ActorSnapshot {
  const base: ActorSnapshot = {
    position: vec3(actor.position),
    rotation: vec3(actor.rotation),
    scale: vec3(actor.scale),
    pose: actor.pose?.clip ?? 'idle',
    poseTime: actor.pose?.phase ?? 0,
    continuousMotion: actor.pose?.continuousMotion ?? false,
    rigRoot: actor.pose?.rigRoot ?? [0, 0, 0],
    joints: actor.pose?.joints ?? {},
    motionStartFrame: 0,
  }
  const keys = sortedKeys(track)
  const firstKey = keys[0]
  if (!firstKey) return base

  const motionEnabled = (key: StageActorKeyframe): boolean =>
    key.continuousMotion && (clipDurationOf(key.pose) ?? 0) > 0
  const sameState = (left: StageActorKeyframe, right: StageActorKeyframe): boolean =>
    left.pose === right.pose && motionEnabled(left) === motionEnabled(right)
  /** 从 key 向前回溯到同状态区间的起点帧。 */
  const stateStartFrame = (key: StageActorKeyframe): number => {
    let index = keys.indexOf(key)
    while (index > 0) {
      const previous = keys[index - 1]
      const current = keys[index]
      if (!previous || !current || !sameState(previous, current)) break
      index -= 1
    }
    return keys[index]?.frame ?? key.frame
  }
  const apply = (key: StageActorKeyframe): ActorSnapshot => {
    const start = stateStartFrame(key)
    const continuous = motionEnabled(key)
    const duration = clipDurationOf(key.pose)
    const advanced = continuous && duration
      ? ((key.poseTime + Math.max(0, frame - start) / fps / duration) % 1 + 1) % 1
      : key.poseTime
    return {
      position: vec3(key.position),
      rotation: vec3(key.rotation),
      scale: vec3(key.scale),
      pose: key.pose,
      poseTime: advanced,
      continuousMotion: continuous,
      rigRoot: vec3(key.rigRoot),
      joints: key.joints,
      motionStartFrame: start,
    }
  }

  const exact = keys.find(key => key.frame === frame)
  if (exact) return apply(exact)
  if (frame <= firstKey.frame) return apply(firstKey)
  const last = keys[keys.length - 1] ?? firstKey
  if (frame >= last.frame) return apply(last)
  const rightIndex = keys.findIndex(key => key.frame >= frame)
  const left = keys[rightIndex - 1] ?? firstKey
  const right = keys[rightIndex] ?? last
  const t = segmentAmount(left, (frame - left.frame) / Math.max(1, right.frame - left.frame))
  // 姿态取左关键帧的动作段（动作切换发生在关键帧处，不做跨动作插值）。
  const poseSide = apply(left)
  return {
    position: lerpVec3(left.position, right.position, t),
    rotation: lerpAngleVec3(left.rotation, right.rotation, t),
    scale: lerpVec3(left.scale, right.scale, t),
    pose: poseSide.pose,
    poseTime: poseSide.poseTime,
    continuousMotion: poseSide.continuousMotion,
    rigRoot: lerpVec3(left.rigRoot, right.rigRoot, t),
    joints: jointsLerp(left.joints, right.joints, t),
    motionStartFrame: poseSide.motionStartFrame,
  }
}
