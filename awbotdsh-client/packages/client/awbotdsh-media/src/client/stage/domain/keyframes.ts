/**
 * 3D 导演台关键帧操作与镜头工作流（纯函数）。
 *
 * 与 MONOFORM 的时间轴语义一致：
 * - 相机轨与每个角色轨分别记录；同一帧写入即替换。
 * - 关键帧可选中、移动（拖到目标帧，冲突覆盖）、复制/粘贴、切换插值。
 * - 切换镜头前先把当前活动状态固化回镜头列表（含缩略图 Artifact id）。
 */

import type {
  StageActor,
  StageActorKeyframe,
  StageCamera,
  StageCameraKeyframe,
  StageDocument,
  StageInterpolation,
  StageShot,
} from '../../../contract/stage.ts'
import type { ArtifactId } from '../../../contract/ids.ts'

function withActiveShot(document: StageDocument, update: (shot: StageShot) => StageShot): StageDocument {
  return {
    ...document,
    shots: document.shots.map(shot => (shot.id === document.activeShotId ? update(shot) : shot)),
    updatedAt: new Date().toISOString(),
  }
}

/** 插入或替换一帧相机关键帧，保持按帧排序。 */
export function putCameraKeyframe(shot: StageShot, key: StageCameraKeyframe): StageShot {
  const cameraTrack = [...shot.cameraTrack.filter(item => item.frame !== key.frame), key].sort((a, b) => a.frame - b.frame)
  return { ...shot, cameraTrack }
}

/** 从当前相机状态记录一帧；已有同帧关键帧时保留其插值。 */
export function captureCameraKeyframe(shot: StageShot, frame: number, camera: StageCamera, interpolation?: StageInterpolation): StageShot {
  const existing = shot.cameraTrack.find(item => item.frame === frame)
  return putCameraKeyframe(shot, {
    frame,
    interpolation: interpolation ?? existing?.interpolation ?? 'smooth',
    position: camera.position,
    rotation: camera.rotation,
    focalLength: camera.focalLength,
  })
}

/** 插入或替换一帧角色关键帧。 */
export function putActorKeyframe(shot: StageShot, actorId: string, key: StageActorKeyframe): StageShot {
  const track = [...(shot.actorTracks[actorId] ?? []).filter(item => item.frame !== key.frame), key].sort((a, b) => a.frame - b.frame)
  return { ...shot, actorTracks: { ...shot.actorTracks, [actorId]: track } }
}

/** 从角色当前状态记录一帧。 */
export function captureActorKeyframe(shot: StageShot, actor: StageActor, frame: number): StageShot {
  if (actor.kind !== 'humanoid') return shot
  const existing = (shot.actorTracks[actor.id] ?? []).find(item => item.frame === frame)
  const pose = actor.pose
  return putActorKeyframe(shot, actor.id, {
    frame,
    interpolation: existing?.interpolation ?? 'smooth',
    position: actor.position,
    rotation: actor.rotation,
    scale: actor.scale,
    pose: pose?.clip ?? 'idle',
    poseTime: pose?.phase ?? 0,
    continuousMotion: pose?.continuousMotion ?? false,
    rigRoot: pose?.rigRoot ?? [0, 0, 0],
    joints: pose?.joints ?? {},
  })
}

export type KeyframeRef = { readonly kind: 'camera'; readonly frame: number } | { readonly kind: 'actor'; readonly trackId: string; readonly frame: number }

/** 删除一帧；角色轨删空时移除整条轨道。 */
export function deleteKeyframe(shot: StageShot, ref: KeyframeRef): StageShot {
  if (ref.kind === 'camera') {
    return { ...shot, cameraTrack: shot.cameraTrack.filter(key => key.frame !== ref.frame) }
  }
  const remaining = (shot.actorTracks[ref.trackId] ?? []).filter(key => key.frame !== ref.frame)
  const actorTracks = remaining.length
    ? { ...shot.actorTracks, [ref.trackId]: remaining }
    : Object.fromEntries(Object.entries(shot.actorTracks).filter(([id]) => id !== ref.trackId))
  return { ...shot, actorTracks }
}

/** 移动到目标帧；目标帧已有键时覆盖。 */
export function moveKeyframe(shot: StageShot, ref: KeyframeRef, toFrame: number): StageShot {
  const frame = Math.max(0, Math.round(toFrame))
  if (ref.kind === 'camera') {
    const source = shot.cameraTrack.find(key => key.frame === ref.frame)
    if (!source) return shot
    const cameraTrack = [...shot.cameraTrack.filter(key => key.frame !== ref.frame && key.frame !== frame), { ...source, frame }]
      .sort((a, b) => a.frame - b.frame)
    return { ...shot, cameraTrack }
  }
  const track = shot.actorTracks[ref.trackId] ?? []
  const source = track.find(key => key.frame === ref.frame)
  if (!source) return shot
  const moved = [...track.filter(key => key.frame !== ref.frame && key.frame !== frame), { ...source, frame }]
    .sort((a, b) => a.frame - b.frame)
  return { ...shot, actorTracks: { ...shot.actorTracks, [ref.trackId]: moved } }
}

/** 更改选中关键帧的插值。 */
export function setKeyframeInterpolation(shot: StageShot, ref: KeyframeRef, interpolation: StageInterpolation): StageShot {
  if (ref.kind === 'camera') {
    return { ...shot, cameraTrack: shot.cameraTrack.map(key => (key.frame === ref.frame ? { ...key, interpolation } : key)) }
  }
  const track = shot.actorTracks[ref.trackId] ?? []
  const updated = track.map(key => (key.frame === ref.frame ? { ...key, interpolation } : key))
  return { ...shot, actorTracks: { ...shot.actorTracks, [ref.trackId]: updated } }
}

/** 复制出来的关键帧剪贴板项。 */
export type KeyframeClipboard = { readonly kind: 'camera'; readonly key: StageCameraKeyframe } | { readonly kind: 'actor'; readonly key: StageActorKeyframe }

export function copyKeyframe(shot: StageShot, ref: KeyframeRef): KeyframeClipboard | null {
  if (ref.kind === 'camera') {
    const key = shot.cameraTrack.find(item => item.frame === ref.frame)
    return key ? { kind: 'camera', key: structuredClone(key) } : null
  }
  const key = (shot.actorTracks[ref.trackId] ?? []).find(item => item.frame === ref.frame)
  return key ? { kind: 'actor', key: structuredClone(key) } : null
}

/** 粘贴到当前帧；角色轨需要显式目标角色。 */
export function pasteKeyframe(shot: StageShot, clipboard: KeyframeClipboard, frame: number, actorId?: string): StageShot {
  if (clipboard.kind === 'camera') return putCameraKeyframe(shot, { ...clipboard.key, frame })
  if (!actorId) return shot
  return putActorKeyframe(shot, actorId, { ...clipboard.key, frame })
}

/** 全部关键帧的最大帧号；时长校验用。 */
export function maxKeyframeFrame(shot: StageShot): number {
  const frames = [
    ...shot.cameraTrack.map(key => key.frame),
    ...Object.values(shot.actorTracks).flatMap(track => track.map(key => key.frame)),
  ]
  return Math.max(0, ...frames)
}

/**
 * 修改时间轴：缩短后容不下最后关键帧时拒绝并给出所需时长（对齐参考实现的保护）。
 */
export function applyTimeline(
  shot: StageShot,
  next: Partial<{ fps: number; durationSeconds: number; loopPlayback: boolean }>,
): { readonly ok: true; readonly shot: StageShot } | { readonly ok: false; readonly requiredSeconds: number } {
  const fps = next.fps ?? shot.timeline.fps
  const durationSeconds = next.durationSeconds ?? shot.timeline.durationSeconds
  const lastFrame = maxKeyframeFrame(shot)
  if (fps * durationSeconds < lastFrame) {
    return { ok: false, requiredSeconds: Math.max(1, Math.ceil(lastFrame / fps)) }
  }
  return { ok: true, shot: { ...shot, timeline: { fps: fps as StageShot['timeline']['fps'], durationSeconds, loopPlayback: next.loopPlayback ?? shot.timeline.loopPlayback } } }
}

/**
 * 切换镜头：先把当前镜头的最新状态（以及缩略图）写回，再切到目标。
 *
 * 调用方传入的是已包含最新编辑的文档；缩略图是导出后的 Artifact id。
 */
export function switchShotPersisting(document: StageDocument, shotId: string, thumbnailArtifactId?: ArtifactId): StageDocument {
  const shots = document.shots.map(shot => (shot.id === document.activeShotId && thumbnailArtifactId
    ? { ...shot, thumbnailArtifactId }
    : shot))
  if (!shots.some(shot => shot.id === shotId)) return { ...document, shots }
  return { ...document, shots, activeShotId: shotId, updatedAt: new Date().toISOString() }
}

export { withActiveShot }
