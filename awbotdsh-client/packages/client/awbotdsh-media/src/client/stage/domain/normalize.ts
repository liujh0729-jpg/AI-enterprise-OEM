/**
 * 3D 导演台文档规范化：边界处补齐默认、钳制范围、去重排序。
 *
 * 所有入口（HTTP、工具、读盘）都必须经过 normalizeStageDocument，
 * 与 MONOFORM 的 normalizeProjectData 同一思路：坏数据不抛异常，落到安全默认。
 */

import {
  STAGE_DURATION_RANGE,
  STAGE_FOCAL_RANGE,
  STAGE_FPS_OPTIONS,
  STAGE_MAX_SHOTS,
  STAGE_SCHEMA_VERSION,
} from '../../../contract/stage.ts'
import type {
  StageActor,
  StageActorKeyframe,
  StageCamera,
  StageCameraKeyframe,
  StageDocument,
  StageFps,
  StageId,
  StageLighting,
  StagePose,
  StageReference,
  StageShot,
  StageTimeline,
  Vec3,
} from '../../../contract/stage.ts'
import type { ProjectId } from '../../../contract/ids.ts'
import type { AssetId, ArtifactId } from '../../../contract/ids.ts'
import { clampKeyframes, normalizeInterpolation } from './sampling.ts'

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

const finite = (value: unknown, fallback: number): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

const vec3Of = (value: unknown, fallback: Vec3): Vec3 =>
  Array.isArray(value) && value.length >= 3
    ? [finite(value[0], fallback[0]), finite(value[1], fallback[1]), finite(value[2], fallback[2])]
    : [fallback[0], fallback[1], fallback[2]]

const colorOf = (value: unknown, fallback: string): string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback

const textOf = (value: unknown, fallback: string, max = 80): string =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback

export const DEFAULT_TIMELINE: StageTimeline = { fps: 24, durationSeconds: 15, loopPlayback: false }

export const DEFAULT_LIGHTING: StageLighting = {
  ambientIntensity: 1.35,
  keyIntensity: 2.8,
  fillIntensity: 1.1,
  keyAzimuth: 39,
  keyElevation: 51,
  exposure: 0.9,
  ambientColor: '#f7f1e6',
  keyColor: '#fff6e8',
  fillColor: '#a9c2c6',
}

export const DEFAULT_CAMERA: StageCamera = {
  position: [7.4, 4.6, 8.2],
  rotation: [-0.33, 0.734, 0],
  focalLength: 42,
  aspectRatio: '16:9',
}

export function normalizeTimeline(value: unknown): StageTimeline {
  const input = (value ?? {}) as Partial<Record<keyof StageTimeline, unknown>>
  const rawFps = Number(input.fps)
  const fps = STAGE_FPS_OPTIONS.includes(rawFps as StageFps) ? (rawFps as StageFps) : DEFAULT_TIMELINE.fps
  const durationSeconds = clamp(
    Math.round(finite(input.durationSeconds, DEFAULT_TIMELINE.durationSeconds)),
    STAGE_DURATION_RANGE.min,
    STAGE_DURATION_RANGE.max,
  )
  return { fps, durationSeconds, loopPlayback: Boolean(input.loopPlayback) }
}

export function normalizeLighting(value: unknown): StageLighting {
  const input = (value ?? {}) as Partial<Record<keyof StageLighting, unknown>>
  return {
    ambientIntensity: clamp(finite(input.ambientIntensity, DEFAULT_LIGHTING.ambientIntensity), 0, 3),
    keyIntensity: clamp(finite(input.keyIntensity, DEFAULT_LIGHTING.keyIntensity), 0, 6),
    fillIntensity: clamp(finite(input.fillIntensity, DEFAULT_LIGHTING.fillIntensity), 0, 4),
    keyAzimuth: clamp(finite(input.keyAzimuth, DEFAULT_LIGHTING.keyAzimuth), -180, 180),
    keyElevation: clamp(finite(input.keyElevation, DEFAULT_LIGHTING.keyElevation), 5, 85),
    exposure: clamp(finite(input.exposure, DEFAULT_LIGHTING.exposure), 0.25, 1.75),
    ambientColor: colorOf(input.ambientColor, DEFAULT_LIGHTING.ambientColor),
    keyColor: colorOf(input.keyColor, DEFAULT_LIGHTING.keyColor),
    fillColor: colorOf(input.fillColor, DEFAULT_LIGHTING.fillColor),
  }
}

export function normalizeCamera(value: unknown): StageCamera {
  const input = (value ?? {}) as Partial<Record<keyof StageCamera, unknown>>
  const aspect = typeof input.aspectRatio === 'string' && input.aspectRatio ? input.aspectRatio : DEFAULT_CAMERA.aspectRatio
  return {
    position: vec3Of(input.position, DEFAULT_CAMERA.position),
    rotation: vec3Of(input.rotation, DEFAULT_CAMERA.rotation),
    focalLength: clamp(finite(input.focalLength, DEFAULT_CAMERA.focalLength), STAGE_FOCAL_RANGE.min, STAGE_FOCAL_RANGE.max),
    aspectRatio: aspect,
  }
}

export function normalizeReference(value: unknown): StageReference | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageReference, unknown>>
  if (typeof input.assetId !== 'string' || !input.assetId) return undefined
  return {
    assetId: input.assetId as AssetId,
    opacity: clamp(finite(input.opacity, 0.45), 0.1, 1),
    scale: clamp(finite(input.scale, 1), 0.25, 2),
    x: clamp(finite(input.x, 0), -75, 75),
    y: clamp(finite(input.y, 0), -75, 75),
    visible: input.visible !== false,
    includeInExport: input.includeInExport === true,
  }
}

export function normalizePose(value: unknown): StagePose {
  const input = (value ?? {}) as Partial<Record<keyof StagePose, unknown>>
  const joints: Record<string, Vec3> = {}
  if (input.joints && typeof input.joints === 'object') {
    for (const [id, rotation] of Object.entries(input.joints as Record<string, unknown>)) {
      joints[id] = vec3Of(rotation, [0, 0, 0])
    }
  }
  return {
    clip: typeof input.clip === 'string' && input.clip ? input.clip : null,
    phase: clamp(finite(input.phase, 0), 0, 1),
    continuousMotion: Boolean(input.continuousMotion),
    rigRoot: vec3Of(input.rigRoot, [0, 0, 0]),
    joints,
  }
}

export function normalizeActor(value: unknown): StageActor | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageActor, unknown>>
  if (typeof input.id !== 'string' || !input.id) return undefined
  const kind = input.kind === 'humanoid' || input.kind === 'model' || input.kind === 'primitive' ? input.kind : 'primitive'
  const actor: StageActor = {
    id: input.id,
    name: textOf(input.name, input.id),
    kind,
    position: vec3Of(input.position, [0, 0, 0]),
    rotation: vec3Of(input.rotation, [0, 0, 0]),
    scale: vec3Of(input.scale, [1, 1, 1]),
    color: colorOf(input.color, '#e8e3d8'),
    ...(input.locked === true ? { locked: true } : {}),
    ...(input.hidden === true ? { hidden: true } : {}),
  }
  const withKind: StageActor = kind === 'humanoid'
    ? { ...actor, bodyType: input.bodyType === 'tall' || input.bodyType === 'broad' || input.bodyType === 'female' || input.bodyType === 'male' ? input.bodyType : 'standard', pose: normalizePose(input.pose) }
    : kind === 'primitive'
      ? { ...actor, primitive: input.primitive === 'sphere' || input.primitive === 'cylinder' || input.primitive === 'cone' || input.primitive === 'plane' ? input.primitive : 'box' }
      : actor
  if (kind === 'model' && input.modelRef && typeof input.modelRef === 'object') {
    const ref = input.modelRef as { type?: unknown; assetId?: unknown; name?: unknown; file?: unknown }
    if (ref.type === 'asset' && typeof ref.assetId === 'string') return { ...withKind, modelRef: { type: 'asset', assetId: ref.assetId as AssetId } }
    if (ref.type === 'builtin' && typeof ref.name === 'string') return { ...withKind, modelRef: { type: 'builtin', name: ref.name } }
    if (ref.type === 'file' && typeof ref.file === 'string') return { ...withKind, modelRef: { type: 'file', file: ref.file } }
  }
  return withKind
}

export function normalizeCameraKeyframe(value: unknown): StageCameraKeyframe | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageCameraKeyframe, unknown>>
  return {
    frame: Math.max(0, Math.round(finite(input.frame, 0))),
    interpolation: normalizeInterpolation(input.interpolation),
    position: vec3Of(input.position, DEFAULT_CAMERA.position),
    rotation: vec3Of(input.rotation, DEFAULT_CAMERA.rotation),
    focalLength: clamp(finite(input.focalLength, DEFAULT_CAMERA.focalLength), STAGE_FOCAL_RANGE.min, STAGE_FOCAL_RANGE.max),
  }
}

export function normalizeActorKeyframe(value: unknown): StageActorKeyframe | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageActorKeyframe, unknown>>
  const joints: Record<string, Vec3> = {}
  if (input.joints && typeof input.joints === 'object') {
    for (const [id, rotation] of Object.entries(input.joints as Record<string, unknown>)) joints[id] = vec3Of(rotation, [0, 0, 0])
  }
  return {
    frame: Math.max(0, Math.round(finite(input.frame, 0))),
    interpolation: normalizeInterpolation(input.interpolation),
    position: vec3Of(input.position, [0, 0, 0]),
    rotation: vec3Of(input.rotation, [0, 0, 0]),
    scale: vec3Of(input.scale, [1, 1, 1]),
    pose: typeof input.pose === 'string' && input.pose ? input.pose : 'idle',
    poseTime: clamp(finite(input.poseTime, 0), 0, 1),
    continuousMotion: Boolean(input.continuousMotion),
    rigRoot: vec3Of(input.rigRoot, [0, 0, 0]),
    joints,
  }
}

export function normalizeShot(value: unknown, fallbackId: string): StageShot | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageShot, unknown>>
  const timeline = normalizeTimeline(input.timeline)
  const maxFrame = timeline.fps * timeline.durationSeconds
  const actors = (Array.isArray(input.actors) ? input.actors : [])
    .map(normalizeActor)
    .filter((actor): actor is StageActor => Boolean(actor))
  const actorIds = new Set(actors.map(actor => actor.id))
  const actorTracks: Record<string, readonly StageActorKeyframe[]> = {}
  if (input.actorTracks && typeof input.actorTracks === 'object') {
    for (const [actorId, track] of Object.entries(input.actorTracks as Record<string, unknown>)) {
      if (!actorIds.has(actorId) || !Array.isArray(track)) continue
      const keys = track.map(normalizeActorKeyframe).filter((key): key is StageActorKeyframe => Boolean(key))
      actorTracks[actorId] = clampKeyframes(keys, maxFrame)
    }
  }
  const cameraKeys = (Array.isArray(input.cameraTrack) ? input.cameraTrack : [])
    .map(normalizeCameraKeyframe)
    .filter((key): key is StageCameraKeyframe => Boolean(key))
  const reference = normalizeReference(input.reference)
  return {
    id: textOf(input.id, fallbackId, 64),
    name: textOf(input.name, '镜头', 30),
    ...(typeof input.thumbnailArtifactId === 'string' ? { thumbnailArtifactId: input.thumbnailArtifactId as ArtifactId } : {}),
    timeline,
    camera: normalizeCamera(input.camera),
    lighting: normalizeLighting(input.lighting),
    ...(reference ? { reference } : {}),
    actors,
    cameraTrack: clampKeyframes(cameraKeys, maxFrame),
    actorTracks,
  }
}

/** 空导演台：一个默认镜头。 */
export function emptyStageDocument(projectId: ProjectId, id: StageId, now = new Date().toISOString()): StageDocument {
  const shot: StageShot = {
    id: 'shot-01',
    name: '镜头 01',
    timeline: DEFAULT_TIMELINE,
    camera: DEFAULT_CAMERA,
    lighting: DEFAULT_LIGHTING,
    actors: [],
    cameraTrack: [],
    actorTracks: {},
  }
  return {
    schemaVersion: STAGE_SCHEMA_VERSION,
    id,
    projectId,
    title: '未命名导演台',
    createdAt: now,
    updatedAt: now,
    timeline: DEFAULT_TIMELINE,
    lighting: DEFAULT_LIGHTING,
    activeShotId: shot.id,
    shots: [shot],
  }
}

/**
 * 规范化完整文档；结构不可用时返回 undefined（由调用方决定报错还是新建）。
 */
export function normalizeStageDocument(value: unknown, now = new Date().toISOString()): StageDocument | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageDocument, unknown>>
  if (typeof input.id !== 'string' || !input.id) return undefined
  if (typeof input.projectId !== 'string' || !input.projectId) return undefined
  const shots = (Array.isArray(input.shots) ? input.shots : [])
    .map((shot, index) => normalizeShot(shot, `shot-${String(index + 1).padStart(2, '0')}`))
    .filter((shot): shot is StageShot => Boolean(shot))
    .slice(0, STAGE_MAX_SHOTS)
  if (shots.length === 0) return undefined
  const firstShot = shots[0] as StageShot
  const activeShotId = shots.some(shot => shot.id === input.activeShotId) ? String(input.activeShotId) : firstShot.id
  const reference = normalizeReference(input.reference)
  return {
    schemaVersion: STAGE_SCHEMA_VERSION,
    id: input.id,
    projectId: input.projectId as ProjectId,
    title: textOf(input.title, '未命名导演台'),
    createdAt: textOf(input.createdAt, now, 40),
    updatedAt: textOf(input.updatedAt, now, 40),
    timeline: normalizeTimeline(input.timeline),
    lighting: normalizeLighting(input.lighting),
    ...(reference ? { reference } : {}),
    activeShotId,
    shots,
  }
}
