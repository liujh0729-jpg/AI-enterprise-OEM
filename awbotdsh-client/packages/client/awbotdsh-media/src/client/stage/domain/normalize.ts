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
  STAGE_FPS_RANGE,
  STAGE_MAX_SHOTS,
  STAGE_RENDER_FRAME_LIMIT,
  STAGE_RESOLUTION_RANGE,
  STAGE_SCHEMA_VERSION,
  STAGE_V2_DURATION_RANGE,
} from '../../../contract/stage.ts'
import type {
  StageAction,
  StageActor,
  StageActorKeyframe,
  StageAnimation,
  StageBlendMode,
  StageCamera,
  StageCameraKeyframe,
  StageCameraParams,
  StageCollection,
  StageCompositor,
  StageCompositorLink,
  StageCompositorNode,
  StageContainer,
  StageDocument,
  StageDenseResult,
  StageDriver,
  StageExportFormat,
  StageExportSettings,
  StageFCurve,
  StageFCurveExtrapolation,
  StageFCurveInterpolation,
  StageFCurveKeypoint,
  StageFCurveModifier,
  StageHandle,
  StageId,
  StageIntrinsics,
  StageLighting,
  StageLightKind,
  StageLightParams,
  StageMarker,
  StageMediaObjectParams,
  StageMeshParams,
  StageNlaStrip,
  StageNlaTrack,
  StageObject,
  StageObjectType,
  StagePose,
  StageReconstruction,
  StageReconstructionActor,
  StageReconstructionTier,
  StageReference,
  StageRenderSettings,
  StageResolution,
  StageResolutionPreset,
  StageScaleAnchor,
  StageScene,
  StageSequencer,
  StageShot,
  StageShotCut,
  StageSparsePoint,
  StageStrip,
  StageStripEffect,
  StageStripType,
  StageTimeline,
  StageTrackPoint,
  StageTransform,
  StageVideoAnalysis,
  StageVideoCodec,
  StageVideoMeta,
  StageCameraSolve,
  StageArmatureParams,
  StageWhiteModelLevel,
  Vec3,
} from '../../../contract/stage.ts'
import type { ProjectId } from '../../../contract/ids.ts'
import type { AssetId, ArtifactId } from '../../../contract/ids.ts'
import { clampKeyframes, normalizeInterpolation } from './sampling.ts'
import { fromStageInterpolation } from './fcurve.ts'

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

/**
 * 时间轴规范化。
 *
 * v1 语义（`legacyTimeline: true`，迁移前旧文档与设置默认值用）：帧率只接受
 * {@link STAGE_FPS_OPTIONS}，时长钳到 {@link STAGE_DURATION_RANGE}。
 * v2 路径放宽：任意 1~240 的帧率（保留小数）、时长到 {@link STAGE_V2_DURATION_RANGE}。
 */
export function normalizeTimeline(value: unknown, options: { readonly legacyTimeline?: boolean } = {}): StageTimeline {
  const input = (value ?? {}) as Partial<Record<keyof StageTimeline, unknown>>
  const rawFps = Number(input.fps)
  const legacy = options.legacyTimeline === true
  const fps = legacy
    ? (STAGE_FPS_OPTIONS.includes(rawFps as (typeof STAGE_FPS_OPTIONS)[number]) ? rawFps : DEFAULT_TIMELINE.fps)
    : clamp(Number.isFinite(rawFps) ? Math.round(rawFps * 1000) / 1000 : DEFAULT_TIMELINE.fps, STAGE_FPS_RANGE.min, STAGE_FPS_RANGE.max)
  const range = legacy ? STAGE_DURATION_RANGE : STAGE_V2_DURATION_RANGE
  const durationSeconds = clamp(
    Math.round(finite(input.durationSeconds, DEFAULT_TIMELINE.durationSeconds)),
    range.min,
    range.max,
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

/**
 * 镜头规范化。
 *
 * `legacyTimeline` 缺省为 true（v1 语义）；v2 文档由 {@link normalizeStageDocument}
 * 显式传 false，镜头时间轴与文档一样允许自由帧率与更长时长。
 */
export function normalizeShot(value: unknown, fallbackId: string, options: { readonly legacyTimeline?: boolean } = {}): StageShot | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageShot, unknown>>
  const timeline = normalizeTimeline(input.timeline, { legacyTimeline: options.legacyTimeline !== false })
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
    title: '未命名 3D',
    createdAt: now,
    updatedAt: now,
    timeline: DEFAULT_TIMELINE,
    lighting: DEFAULT_LIGHTING,
    activeShotId: shot.id,
    shots: [shot],
    scene: DEFAULT_SCENE,
    animation: DEFAULT_ANIMATION,
    sequencer: { strips: [] },
    compositor: { nodes: [], links: [] },
    renderSettings: DEFAULT_RENDER_SETTINGS,
    exportSettings: DEFAULT_EXPORT_SETTINGS,
  }
}

/* ── v2 默认值 ─────────────────────────────────────────────── */

export const DEFAULT_SCENE: StageScene = { collections: [], objects: [] }

export const DEFAULT_ANIMATION: StageAnimation = { actions: {}, nlaTracks: [], drivers: [], markers: [] }

export const DEFAULT_RESOLUTION: StageResolution = { preset: '1920x1080', width: 1920, height: 1080 }

/** v2 渲染设置默认值；只是用户自由设置的起点，不代表交付标准。 */
export const DEFAULT_RENDER_SETTINGS: StageRenderSettings = {
  resolution: DEFAULT_RESOLUTION,
  fps: DEFAULT_TIMELINE.fps,
  codec: 'h264',
  container: 'mp4',
  bitrateKbps: 8000,
  frameStart: 0,
  frameEnd: DEFAULT_TIMELINE.fps * DEFAULT_TIMELINE.durationSeconds,
  whiteModelLevels: [],
  includeBlendProject: false,
  includePrompt: false,
  includeSourceModel: false,
  fileNamePattern: 'stage_{stageId}_{shotId}_{frame}',
  outputDir: 'stage/render',
}

export const DEFAULT_EXPORT_SETTINGS: StageExportSettings = {
  formats: ['video'],
  fileNamePattern: 'stage_{stageId}_{shotId}',
  outputDir: 'stage/export',
  resolution: DEFAULT_RESOLUTION,
  fps: DEFAULT_TIMELINE.fps,
  frameStart: 0,
  frameEnd: DEFAULT_TIMELINE.fps * DEFAULT_TIMELINE.durationSeconds,
  codec: 'h264',
  container: 'mp4',
}

/* ── v2 子结构规范化 ───────────────────────────────────────── */

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

const nonEmptyOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback

const recordOf = (value: unknown): Record<string, number | string | boolean> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, number | string | boolean> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === 'number') { if (Number.isFinite(item)) out[key] = item }
    else if (typeof item === 'string') out[key] = item
    else if (typeof item === 'boolean') out[key] = item
  }
  return out
}

export function normalizeTransform(value: unknown): StageTransform {
  const input = (value ?? {}) as Partial<Record<keyof StageTransform, unknown>>
  return {
    position: vec3Of(input.position, [0, 0, 0]),
    rotation: vec3Of(input.rotation, [0, 0, 0]),
    scale: vec3Of(input.scale, [1, 1, 1]),
  }
}

const STAGE_OBJECT_TYPES: readonly StageObjectType[] = ['mesh', 'camera', 'light', 'armature', 'empty', 'reference', 'video']

const mediaParamsOf = (value: unknown): StageMediaObjectParams | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageMediaObjectParams, unknown>>
  const assetId = nonEmptyOf(input.assetId)
  if (!assetId) return undefined
  return {
    assetId: assetId as AssetId,
    opacity: clamp(finite(input.opacity, 1), 0, 1),
    loop: input.loop === true,
    muted: input.muted === true,
  }
}

const lightParamsOf = (value: unknown): StageLightParams => {
  const input = (value ?? {}) as Partial<Record<keyof StageLightParams, unknown>>
  return {
    kind: oneOf<StageLightKind>(input.kind, ['sun', 'point', 'spot', 'area'], 'sun'),
    color: colorOf(input.color, '#ffffff'),
    intensity: clamp(finite(input.intensity, 1), 0, 100),
    angle: clamp(finite(input.angle, Math.PI / 6), 0, Math.PI),
    distance: clamp(finite(input.distance, 0), 0, 1000),
    shadow: input.shadow !== false,
  }
}

const cameraParamsOf = (value: unknown): StageCameraParams => {
  const input = (value ?? {}) as Partial<Record<keyof StageCameraParams, unknown>>
  return {
    focalLength: clamp(finite(input.focalLength, DEFAULT_CAMERA.focalLength), STAGE_FOCAL_RANGE.min, STAGE_FOCAL_RANGE.max),
    aspectRatio: typeof input.aspectRatio === 'string' && input.aspectRatio ? input.aspectRatio : DEFAULT_CAMERA.aspectRatio,
    near: clamp(finite(input.near, 0.1), 0.001, 100),
    far: clamp(finite(input.far, 1000), 1, 100000),
    orthographic: input.orthographic === true,
  }
}

export function normalizeObject(value: unknown, fallbackId: string): StageObject | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageObject, unknown>>
  const id = nonEmptyOf(input.id) ?? fallbackId
  const type = oneOf<StageObjectType>(input.type, STAGE_OBJECT_TYPES, 'empty')
  const base: StageObject = {
    id,
    name: textOf(input.name, id),
    type,
    transform: normalizeTransform(input.transform),
    visible: input.visible !== false,
    locked: input.locked === true,
    renderable: input.renderable !== false,
  }
  const linked: StageObject = {
    ...base,
    ...(typeof input.parentId === 'string' && input.parentId ? { parentId: input.parentId } : {}),
    ...(typeof input.collectionId === 'string' && input.collectionId ? { collectionId: input.collectionId } : {}),
  }
  if (type === 'mesh') {
    const mesh = (input.mesh ?? {}) as Partial<Record<keyof StageMeshParams, unknown>>
    const assetId = nonEmptyOf(mesh.assetId)
    const file = nonEmptyOf(mesh.file)
    return {
      ...linked,
      mesh: {
        primitive: oneOf(mesh.primitive, ['box', 'sphere', 'cylinder', 'cone', 'plane'] as const, 'box'),
        color: colorOf(mesh.color, '#9a968c'),
        ...(assetId ? { assetId: assetId as AssetId } : {}),
        ...(file ? { file } : {}),
      },
    }
  }
  if (type === 'camera') return { ...linked, camera: cameraParamsOf(input.camera) }
  if (type === 'light') return { ...linked, light: lightParamsOf(input.light) }
  if (type === 'armature') {
    const armature = (input.armature ?? {}) as Partial<Record<keyof StageArmatureParams, unknown>>
    return {
      ...linked,
      armature: {
        pose: normalizePose(armature.pose),
        ...(Array.isArray(armature.bones) ? { bones: armature.bones.filter((bone): bone is string => typeof bone === 'string') } : {}),
      },
    }
  }
  if (type === 'reference' || type === 'video') {
    const media = mediaParamsOf(input[type])
    if (!media) return linked
    return type === 'reference' ? { ...linked, reference: media } : { ...linked, video: media }
  }
  return linked
}

export function normalizeCollection(value: unknown, fallbackId: string): StageCollection | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageCollection, unknown>>
  const id = nonEmptyOf(input.id) ?? fallbackId
  return {
    id,
    name: textOf(input.name, id),
    ...(typeof input.parentId === 'string' && input.parentId ? { parentId: input.parentId } : {}),
    objectIds: listOf(input.objectIds).filter((item): item is string => typeof item === 'string' && Boolean(item)),
    visible: input.visible !== false,
    locked: input.locked === true,
  }
}

/** 场景：对象与集合 id 去重；集合里引用的对象不存在时剔除，对象缺集合时补第一个集合。 */
export function normalizeScene(value: unknown): StageScene {
  const input = (value ?? {}) as Partial<Record<keyof StageScene, unknown>>
  const objects: StageObject[] = []
  const seenObjects = new Set<string>()
  listOf(input.objects).forEach((item, index) => {
    const object = normalizeObject(item, `object-${index + 1}`)
    if (!object || seenObjects.has(object.id)) return
    seenObjects.add(object.id)
    objects.push(object)
  })
  const collections: StageCollection[] = []
  const seenCollections = new Set<string>()
  listOf(input.collections).forEach((item, index) => {
    const collection = normalizeCollection(item, `collection-${index + 1}`)
    if (!collection || seenCollections.has(collection.id)) return
    seenCollections.add(collection.id)
    collections.push({ ...collection, objectIds: collection.objectIds.filter(id => seenObjects.has(id)) })
  })
  const known = new Set(collections.flatMap(collection => collection.objectIds))
  const orphans = objects.filter(object => !known.has(object.id))
  const root = collections[0]
  return {
    collections: root && orphans.length
      ? collections.map(collection => (collection.id === root.id
        ? { ...collection, objectIds: [...collection.objectIds, ...orphans.map(object => object.id)] }
        : collection))
      : collections,
    objects: collections.length
      ? objects.map(object => (object.collectionId && seenCollections.has(object.collectionId) ? object : { ...object, collectionId: root?.id ?? null }))
      : objects.map(object => ({ ...object, collectionId: null })),
  }
}

const handleOf = (value: unknown): StageHandle | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageHandle, unknown>>
  const frame = Number(input.frame)
  const amount = Number(input.value)
  return Number.isFinite(frame) && Number.isFinite(amount) ? { frame, value: amount } : undefined
}

const INTERPOLATIONS: readonly StageFCurveInterpolation[] = ['constant', 'linear', 'bezier']
const EXTRAPOLATIONS: readonly StageFCurveExtrapolation[] = ['constant', 'linear', 'cyclic']

/** 单条 F-Curve 最多保留的关键帧数。 */
const MAX_FCURVE_KEYPOINTS = 10000

const keypointOf = (value: unknown): StageFCurveKeypoint | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageFCurveKeypoint, unknown>>
  const frame = Number(input.frame)
  const amount = Number(input.value)
  if (!Number.isFinite(frame)) return undefined
  const handleLeft = handleOf(input.handleLeft)
  const handleRight = handleOf(input.handleRight)
  return {
    frame,
    value: Number.isFinite(amount) ? amount : 0,
    interpolation: oneOf(input.interpolation, INTERPOLATIONS, 'bezier'),
    ...(handleLeft ? { handleLeft } : {}),
    ...(handleRight ? { handleRight } : {}),
  }
}

const modifierOf = (value: unknown): StageFCurveModifier | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageFCurveModifier, unknown>>
  const type = oneOf(input.type, ['noise', 'cycles', 'limits', 'stepped'] as const, 'noise')
  return { type, params: recordOf(input.params) }
}

export function normalizeFCurve(value: unknown): StageFCurve | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageFCurve, unknown>>
  const dataPath = nonEmptyOf(input.dataPath)
  if (!dataPath) return undefined
  const modifiers = listOf(input.modifiers).map(modifierOf).filter((item): item is StageFCurveModifier => Boolean(item))
  // 关键帧规范化即有序去重（同帧后者覆盖），并限制数量防止单条曲线过大。
  const byFrame = new Map<number, StageFCurveKeypoint>()
  for (const key of listOf(input.keypoints).slice(0, MAX_FCURVE_KEYPOINTS).map(keypointOf)) {
    if (key) byFrame.set(key.frame, key)
  }
  return {
    dataPath: dataPath.slice(0, 200),
    ...(Number.isFinite(Number(input.index)) ? { index: Math.max(0, Math.round(Number(input.index))) } : {}),
    keypoints: [...byFrame.values()].sort((a, b) => a.frame - b.frame),
    extrapolation: oneOf(input.extrapolation, EXTRAPOLATIONS, 'constant'),
    ...(modifiers.length ? { modifiers } : {}),
  }
}

export function normalizeAction(value: unknown, fallbackId: string, objectId: string): StageAction | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageAction, unknown>>
  const id = nonEmptyOf(input.id) ?? fallbackId
  const owner = nonEmptyOf(input.objectId) ?? objectId
  const fcurves = listOf(input.fcurves).map(normalizeFCurve).filter((item): item is StageFCurve => Boolean(item))
  const range = input.frameRange && typeof input.frameRange === 'object'
    ? input.frameRange as { start?: unknown; end?: unknown }
    : undefined
  const start = Number(range?.start)
  const end = Number(range?.end)
  return {
    id,
    name: textOf(input.name, id),
    objectId: owner,
    fcurves,
    ...(Number.isFinite(start) && Number.isFinite(end) ? { frameRange: { start: Math.min(start, end), end: Math.max(start, end) } } : {}),
  }
}

const nlaStripOf = (value: unknown, fallbackId: string): StageNlaStrip | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageNlaStrip, unknown>>
  const actionId = nonEmptyOf(input.actionId)
  if (!actionId) return undefined
  const start = Math.max(0, Math.round(finite(input.startFrame, 0)))
  const end = Math.max(start, Math.round(finite(input.endFrame, start)))
  return {
    id: nonEmptyOf(input.id) ?? fallbackId,
    actionId,
    startFrame: start,
    endFrame: end,
    offset: Math.round(finite(input.offset, 0)),
    influence: clamp(finite(input.influence, 1), 0, 1),
    muted: input.muted === true,
  }
}

const nlaTrackOf = (value: unknown, fallbackId: string): StageNlaTrack | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageNlaTrack, unknown>>
  const id = nonEmptyOf(input.id) ?? fallbackId
  return {
    id,
    name: textOf(input.name, id),
    strips: listOf(input.strips).map((strip, index) => nlaStripOf(strip, `${id}-strip-${index + 1}`)).filter((item): item is StageNlaStrip => Boolean(item)),
    muted: input.muted === true,
    solo: input.solo === true,
  }
}

const driverOf = (value: unknown, fallbackId: string): StageDriver | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageDriver, unknown>>
  const objectId = nonEmptyOf(input.objectId)
  const dataPath = nonEmptyOf(input.dataPath)
  if (!objectId || !dataPath) return undefined
  return {
    id: nonEmptyOf(input.id) ?? fallbackId,
    objectId,
    dataPath,
    expression: typeof input.expression === 'string' ? input.expression.slice(0, 500) : '0',
    ...(input.variables && typeof input.variables === 'object' ? { variables: Object.fromEntries(Object.entries(input.variables as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) } : {}),
  }
}

const markerOf = (value: unknown): StageMarker | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageMarker, unknown>>
  const frame = Number(input.frame)
  if (!Number.isFinite(frame)) return undefined
  return {
    frame: Math.max(0, Math.round(frame)),
    name: textOf(input.name, '标记', 40),
    ...(typeof input.color === 'string' ? { color: colorOf(input.color, '#d6a84f') } : {}),
  }
}

export function normalizeAnimation(value: unknown): StageAnimation {
  const input = (value ?? {}) as Partial<Record<keyof StageAnimation, unknown>>
  const actions: Record<string, StageAction> = {}
  if (input.actions && typeof input.actions === 'object' && !Array.isArray(input.actions)) {
    for (const [objectId, raw] of Object.entries(input.actions as Record<string, unknown>)) {
      if (!objectId) continue
      const action = normalizeAction(raw, `action-${objectId}`, objectId)
      if (action) actions[objectId] = action
    }
  }
  return {
    actions,
    nlaTracks: listOf(input.nlaTracks).map((track, index) => nlaTrackOf(track, `nla-${index + 1}`)).filter((item): item is StageNlaTrack => Boolean(item)),
    drivers: listOf(input.drivers).map((driver, index) => driverOf(driver, `driver-${index + 1}`)).filter((item): item is StageDriver => Boolean(item)),
    markers: listOf(input.markers).map(markerOf).filter((item): item is StageMarker => Boolean(item)).sort((a, b) => a.frame - b.frame),
  }
}

const STRIP_TYPES: readonly StageStripType[] = ['video', 'audio', 'image', 'text', 'scene', 'color']
const BLEND_MODES: readonly StageBlendMode[] = ['replace', 'add', 'multiply', 'screen', 'alpha-over', 'subtract']

const stripEffectOf = (value: unknown): StageStripEffect | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageStripEffect, unknown>>
  const type = nonEmptyOf(input.type)
  return type ? { type: type.slice(0, 60), params: recordOf(input.params) } : undefined
}

const stripOf = (value: unknown, fallbackId: string): StageStrip | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageStrip, unknown>>
  const type = oneOf<StageStripType>(input.type, STRIP_TYPES, 'video')
  const startFrame = Math.max(0, Math.round(finite(input.startFrame, 0)))
  const endFrame = Math.max(startFrame + 1, Math.round(finite(input.endFrame, startFrame + 1)))
  const effects = listOf(input.effects).map(stripEffectOf).filter((item): item is StageStripEffect => Boolean(item))
  const name = nonEmptyOf(input.name)
  const assetId = nonEmptyOf(input.assetId)
  const sceneId = nonEmptyOf(input.sceneId)
  return {
    id: nonEmptyOf(input.id) ?? fallbackId,
    type,
    ...(name ? { name } : {}),
    channel: Math.max(0, Math.round(finite(input.channel, 1))),
    startFrame,
    endFrame,
    offset: Math.round(finite(input.offset, 0)),
    opacity: clamp(finite(input.opacity, 1), 0, 1),
    blendMode: oneOf(input.blendMode, BLEND_MODES, 'replace'),
    ...(assetId ? { assetId: assetId as AssetId } : {}),
    ...(typeof input.text === 'string' ? { text: input.text.slice(0, 2000) } : {}),
    ...(typeof input.color === 'string' ? { color: colorOf(input.color, '#000000') } : {}),
    ...(sceneId ? { sceneId: sceneId as StageId } : {}),
    ...(effects.length ? { effects } : {}),
  }
}

export function normalizeSequencer(value: unknown): StageSequencer {
  const input = (value ?? {}) as Partial<Record<keyof StageSequencer, unknown>>
  const strips: StageStrip[] = []
  const seen = new Set<string>()
  listOf(input.strips).forEach((item, index) => {
    const strip = stripOf(item, `strip-${index + 1}`)
    if (!strip || seen.has(strip.id)) return
    seen.add(strip.id)
    strips.push(strip)
  })
  return { strips }
}

const compositorNodeOf = (value: unknown, fallbackId: string): StageCompositorNode | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageCompositorNode, unknown>>
  const position = (input.position ?? {}) as { x?: unknown; y?: unknown }
  const type = nonEmptyOf(input.type) ?? 'output'
  return {
    id: nonEmptyOf(input.id) ?? fallbackId,
    type: type.slice(0, 60),
    position: { x: finite(position.x, 0), y: finite(position.y, 0) },
    params: recordOf(input.params),
  }
}

const compositorLinkOf = (value: unknown): StageCompositorLink | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageCompositorLink, unknown>>
  const from = nonEmptyOf(input.from)
  const to = nonEmptyOf(input.to)
  if (!from || !to) return undefined
  const fromSocket = nonEmptyOf(input.fromSocket)
  const toSocket = nonEmptyOf(input.toSocket)
  return {
    from,
    to,
    ...(fromSocket ? { fromSocket } : {}),
    ...(toSocket ? { toSocket } : {}),
  }
}

export function normalizeCompositor(value: unknown): StageCompositor {
  const input = (value ?? {}) as Partial<Record<keyof StageCompositor, unknown>>
  const nodes = listOf(input.nodes).map((node, index) => compositorNodeOf(node, `node-${index + 1}`)).filter((item): item is StageCompositorNode => Boolean(item))
  const ids = new Set(nodes.map(node => node.id))
  const links = listOf(input.links).map(compositorLinkOf).filter((link): link is StageCompositorLink => link !== undefined)
  return {
    nodes,
    links: links.filter(link => ids.has(link.from) && ids.has(link.to)),
  }
}

const shotCutOf = (value: unknown): StageShotCut | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageShotCut, unknown>>
  const frame = Number(input.frame)
  if (!Number.isFinite(frame)) return undefined
  return { frame: Math.max(0, Math.round(frame)), confidence: clamp(finite(input.confidence, 0), 0, 1) }
}

const trackPointOf = (value: unknown): StageTrackPoint | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageTrackPoint, unknown>>
  const trackId = nonEmptyOf(input.trackId)
  const frame = Number(input.frame)
  if (!trackId || !Number.isFinite(frame)) return undefined
  return {
    frame: Math.max(0, Math.round(frame)),
    trackId,
    x: finite(input.x, 0),
    y: finite(input.y, 0),
    confidence: clamp(finite(input.confidence, 0.5), 0, 1),
  }
}

const intrinsicsOf = (value: unknown): StageIntrinsics => {
  const input = (value ?? {}) as Partial<Record<keyof StageIntrinsics, unknown>>
  const point = Array.isArray(input.principalPoint) ? input.principalPoint : []
  return {
    focalLength: Math.max(1, finite(input.focalLength, 1000)),
    principalPoint: [finite(point[0], 0), finite(point[1], 0)] as [number, number],
    ...(Array.isArray(input.distortion) ? { distortion: input.distortion.map(item => finite(item, 0)).slice(0, 6) } : {}),
  }
}

const cameraSolveOf = (value: unknown): StageCameraSolve | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageCameraSolve, unknown>>
  const frame = Number(input.frame)
  if (!Number.isFinite(frame)) return undefined
  return {
    frame: Math.max(0, Math.round(frame)),
    position: vec3Of(input.position, [0, 0, 0]),
    rotation: vec3Of(input.rotation, [0, 0, 0]),
    ...(Number.isFinite(Number(input.focalLength)) ? { focalLength: Number(input.focalLength) } : {}),
    confidence: clamp(finite(input.confidence, 0), 0, 1),
  }
}

const sparsePointOf = (value: unknown, fallbackId: string): StageSparsePoint | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageSparsePoint, unknown>>
  return {
    id: nonEmptyOf(input.id) ?? fallbackId,
    position: vec3Of(input.position, [0, 0, 0]),
    ...(typeof input.color === 'string' ? { color: colorOf(input.color, '#ffffff') } : {}),
    ...(Array.isArray(input.frames) ? { frames: input.frames.map(item => Math.max(0, Math.round(finite(item, 0)))) } : {}),
  }
}

const videoMetaOf = (value: unknown, assetId: AssetId): StageVideoMeta => {
  const input = (value ?? {}) as Partial<Record<keyof StageVideoMeta, unknown>>
  const fps = finite(input.fps, DEFAULT_TIMELINE.fps)
  const fileName = nonEmptyOf(input.fileName)
  return {
    assetId: (nonEmptyOf(input.assetId) as AssetId | undefined) ?? assetId,
    ...(fileName ? { fileName } : {}),
    width: clamp(Math.round(finite(input.width, 1920)), STAGE_RESOLUTION_RANGE.min, STAGE_RESOLUTION_RANGE.max),
    height: clamp(Math.round(finite(input.height, 1080)), STAGE_RESOLUTION_RANGE.min, STAGE_RESOLUTION_RANGE.max),
    fps: clamp(fps, STAGE_FPS_RANGE.min, STAGE_FPS_RANGE.max),
    durationSeconds: clamp(finite(input.durationSeconds, 0), 0, STAGE_V2_DURATION_RANGE.max),
    ...(Number.isFinite(Number(input.frameCount)) ? { frameCount: Math.max(0, Math.round(Number(input.frameCount))) } : {}),
  }
}

const analysisOf = (value: unknown): StageVideoAnalysis => {
  const input = (value ?? {}) as Partial<Record<keyof StageVideoAnalysis, unknown>>
  return {
    shotCuts: listOf(input.shotCuts).map(shotCutOf).filter((item): item is StageShotCut => Boolean(item)).sort((a, b) => a.frame - b.frame),
    keyframes: [...new Set(listOf(input.keyframes).map(Number).filter(Number.isFinite).map(item => Math.max(0, Math.round(item))))].sort((a, b) => a - b),
    tracks: listOf(input.tracks).map(trackPointOf).filter((item): item is StageTrackPoint => Boolean(item)),
    intrinsics: intrinsicsOf(input.intrinsics),
    cameraSolves: listOf(input.cameraSolves).map(cameraSolveOf).filter((item): item is StageCameraSolve => Boolean(item)).sort((a, b) => a.frame - b.frame),
    sparsePoints: listOf(input.sparsePoints).map((point, index) => sparsePointOf(point, `point-${index + 1}`)).filter((item): item is StageSparsePoint => Boolean(item)),
  }
}

const denseOf = (value: unknown): StageDenseResult | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageDenseResult, unknown>>
  const assetId = nonEmptyOf(input.assetId)
  const file = nonEmptyOf(input.file)
  if (!assetId && !file) return undefined
  return {
    ...(assetId ? { assetId: assetId as AssetId } : {}),
    ...(file ? { file } : {}),
    ...(Number.isFinite(Number(input.pointCount)) ? { pointCount: Math.max(0, Math.round(Number(input.pointCount))) } : {}),
  }
}

const reconstructionActorOf = (value: unknown, fallbackId: string): StageReconstructionActor | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageReconstructionActor, unknown>>
  const label = nonEmptyOf(input.label)
  const objectId = nonEmptyOf(input.objectId)
  return {
    id: nonEmptyOf(input.id) ?? fallbackId,
    trackIds: listOf(input.trackIds).filter((item): item is string => typeof item === 'string'),
    ...(label ? { label } : {}),
    ...(objectId ? { objectId } : {}),
    confidence: clamp(finite(input.confidence, 0), 0, 1),
  }
}

const TIER_NAMES = ['', '快速', '标准', '精细', '最高'] as const

const tierOf = (value: unknown, index: number): StageReconstructionTier => {
  const input = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof StageReconstructionTier, unknown>>
  const raw = Math.round(finite(input.tier, index + 1))
  const tier = (Math.min(4, Math.max(1, raw)) as StageReconstructionTier['tier'])
  const description = nonEmptyOf(input.description)
  return {
    tier,
    name: textOf(input.name, TIER_NAMES[tier] || `档位 ${tier}`, 20),
    enabled: input.enabled !== false,
    ...(description ? { description } : {}),
  }
}

/** 档位按 tier 去重（先出现者保留），保持输入顺序，最多四档。 */
const dedupeTiers = (tiers: readonly StageReconstructionTier[]): StageReconstructionTier[] => {
  const seen = new Set<number>()
  const result: StageReconstructionTier[] = []
  for (const tier of tiers) {
    if (seen.has(tier.tier)) continue
    seen.add(tier.tier)
    result.push(tier)
    if (result.length === 4) break
  }
  return result
}

const scaleAnchorOf = (value: unknown): StageScaleAnchor | undefined => {  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageScaleAnchor, unknown>>
  const distance = Number(input.knownDistance)
  if (!Number.isFinite(distance) || distance <= 0) return undefined
  return { pointA: vec3Of(input.pointA, [0, 0, 0]), pointB: vec3Of(input.pointB, [0, 0, 0]), knownDistance: distance }
}

export function normalizeReconstruction(value: unknown): StageReconstruction | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageReconstruction, unknown>>
  const sourceAssetId = nonEmptyOf(input.sourceAssetId) ?? nonEmptyOf((input.video as { assetId?: unknown } | undefined)?.assetId)
  if (!sourceAssetId) return undefined
  const dense = denseOf(input.dense)
  const scaleAnchor = scaleAnchorOf(input.scaleAnchor)
  const tiers = listOf(input.tiers)
  return {
    sourceAssetId: sourceAssetId as AssetId,
    video: videoMetaOf(input.video, sourceAssetId as AssetId),
    analysis: analysisOf(input.analysis),
    ...(dense ? { dense } : {}),
    actors: listOf(input.actors).map((actor, index) => reconstructionActorOf(actor, `recon-actor-${index + 1}`)).filter((item): item is StageReconstructionActor => Boolean(item)),
    tiers: dedupeTiers((tiers.length ? tiers : [1, 2, 3, 4].map(tier => ({ tier, enabled: tier <= 2, name: TIER_NAMES[tier] }))).map(tierOf)),
    ...(scaleAnchor ? { scaleAnchor } : {}),
  }
}

const RESOLUTION_PRESETS: readonly StageResolutionPreset[] = ['1280x720', '1920x1080', '2560x1440', '3840x2160', '1080x1920', 'custom']
const CODECS: readonly StageVideoCodec[] = ['h264', 'h265', 'vp9', 'av1', 'prores']
const CONTAINERS: readonly StageContainer[] = ['mp4', 'webm', 'mov']
const WHITE_MODEL_LEVELS: readonly StageWhiteModelLevel[] = ['basic', 'detail', 'texture', 'rig']
const EXPORT_FORMATS: readonly StageExportFormat[] = ['video', 'png-sequence', 'glb', 'blend', 'json']

export function normalizeResolution(value: unknown): StageResolution {
  const input = (value ?? {}) as Partial<Record<keyof StageResolution, unknown>>
  const preset = oneOf<StageResolutionPreset>(input.preset, RESOLUTION_PRESETS, '1920x1080')
  const fromPreset = preset === 'custom' ? undefined : preset.split('x').map(Number)
  const width = clamp(Math.round(finite(input.width, fromPreset?.[0] ?? DEFAULT_RESOLUTION.width)), STAGE_RESOLUTION_RANGE.min, STAGE_RESOLUTION_RANGE.max)
  const height = clamp(Math.round(finite(input.height, fromPreset?.[1] ?? DEFAULT_RESOLUTION.height)), STAGE_RESOLUTION_RANGE.min, STAGE_RESOLUTION_RANGE.max)
  return { preset: preset === 'custom' || (fromPreset && fromPreset[0] === width && fromPreset[1] === height) ? preset : 'custom', width, height }
}

const frameRangeOf = (input: { frameStart?: unknown; frameEnd?: unknown }): { frameStart: number; frameEnd: number } => {
  const start = clamp(Math.round(finite(input.frameStart, 0)), 0, STAGE_RENDER_FRAME_LIMIT)
  const end = clamp(Math.round(finite(input.frameEnd, start)), start, STAGE_RENDER_FRAME_LIMIT)
  return { frameStart: start, frameEnd: end }
}

export function normalizeRenderSettings(value: unknown): StageRenderSettings {
  const input = (value ?? {}) as Partial<Record<keyof StageRenderSettings, unknown>>
  const range = frameRangeOf(input)
  const levels = listOf(input.whiteModelLevels).filter((item): item is StageWhiteModelLevel => (WHITE_MODEL_LEVELS as readonly unknown[]).includes(item))
  return {
    resolution: normalizeResolution(input.resolution),
    fps: clamp(finite(input.fps, DEFAULT_RENDER_SETTINGS.fps), STAGE_FPS_RANGE.min, STAGE_FPS_RANGE.max),
    codec: oneOf(input.codec, CODECS, DEFAULT_RENDER_SETTINGS.codec),
    container: oneOf(input.container, CONTAINERS, DEFAULT_RENDER_SETTINGS.container),
    bitrateKbps: clamp(Math.round(finite(input.bitrateKbps, DEFAULT_RENDER_SETTINGS.bitrateKbps)), 100, 200000),
    ...range,
    whiteModelLevels: [...new Set(levels)],
    includeBlendProject: input.includeBlendProject === true,
    includePrompt: input.includePrompt === true,
    includeSourceModel: input.includeSourceModel === true,
    fileNamePattern: textOf(input.fileNamePattern, DEFAULT_RENDER_SETTINGS.fileNamePattern, 200),
    outputDir: textOf(input.outputDir, DEFAULT_RENDER_SETTINGS.outputDir, 200),
  }
}

export function normalizeExportSettings(value: unknown): StageExportSettings {
  const input = (value ?? {}) as Partial<Record<keyof StageExportSettings, unknown>>
  const range = frameRangeOf(input)
  const formats = listOf(input.formats).filter((item): item is StageExportFormat => (EXPORT_FORMATS as readonly unknown[]).includes(item))
  return {
    formats: formats.length ? [...new Set(formats)] : DEFAULT_EXPORT_SETTINGS.formats,
    fileNamePattern: textOf(input.fileNamePattern, DEFAULT_EXPORT_SETTINGS.fileNamePattern, 200),
    outputDir: textOf(input.outputDir, DEFAULT_EXPORT_SETTINGS.outputDir, 200),
    resolution: normalizeResolution(input.resolution),
    fps: clamp(finite(input.fps, DEFAULT_EXPORT_SETTINGS.fps), STAGE_FPS_RANGE.min, STAGE_FPS_RANGE.max),
    ...range,
    codec: oneOf(input.codec, CODECS, DEFAULT_EXPORT_SETTINGS.codec),
    container: oneOf(input.container, CONTAINERS, DEFAULT_EXPORT_SETTINGS.container),
  }
}

/* ── v1 → v2 迁移 ─────────────────────────────────────────── */

/** 相机轨的 9 条 F-Curve：位置、旋转（角度）、焦距。 */
const CAMERA_COMPONENTS: ReadonlyArray<{ readonly path: string; readonly index: number; readonly field: 'position' | 'rotation' | 'focalLength' }> = [
  { path: 'location', index: 0, field: 'position' },
  { path: 'location', index: 1, field: 'position' },
  { path: 'location', index: 2, field: 'position' },
  { path: 'rotation_euler', index: 0, field: 'rotation' },
  { path: 'rotation_euler', index: 1, field: 'rotation' },
  { path: 'rotation_euler', index: 2, field: 'rotation' },
  { path: 'lens', index: 0, field: 'focalLength' },
]

/** 角色轨的身份与变换分量（姿态另用 `pose` 段表达）。 */
const ACTOR_COMPONENTS: ReadonlyArray<{ readonly path: string; readonly index: number; readonly field: 'position' | 'rotation' | 'scale' | 'rigRoot' }> = [
  { path: 'location', index: 0, field: 'position' },
  { path: 'location', index: 1, field: 'position' },
  { path: 'location', index: 2, field: 'position' },
  { path: 'rotation_euler', index: 0, field: 'rotation' },
  { path: 'rotation_euler', index: 1, field: 'rotation' },
  { path: 'rotation_euler', index: 2, field: 'rotation' },
  { path: 'scale', index: 0, field: 'scale' },
  { path: 'scale', index: 1, field: 'scale' },
  { path: 'scale', index: 2, field: 'scale' },
  { path: 'pose.bones.root.location', index: 0, field: 'rigRoot' },
  { path: 'pose.bones.root.location', index: 1, field: 'rigRoot' },
  { path: 'pose.bones.root.location', index: 2, field: 'rigRoot' },
]

/**
 * v1 关键帧 → F-Curve 关键帧。
 *
 * hold → constant、linear → linear、smooth → bezier；smooth 的手柄取
 * smoothstep 等价切线（横向 1/3 与 2/3，纵向贴端点值），所以贝塞尔求值与
 * v1 的 smoothstep 缓动逐帧一致。
 */
function migrateKeypoint(frame: number, value: number, interpolation: StageCameraKeyframe['interpolation']): StageFCurveKeypoint {
  // 归一去 -0：JSON 往返后 -0 会变成 0，保持文档幂等。
  const clean = (amount: number): number => (amount === 0 ? 0 : amount)
  const kind = fromStageInterpolation(interpolation)
  return kind === 'bezier'
    ? { frame, value: clean(value), interpolation: kind, handleLeft: { frame: frame - 1 / 3, value: clean(value) }, handleRight: { frame: frame + 1 / 3, value: clean(value) } }
    : { frame, value: clean(value), interpolation: kind }
}

function fcurveOf(points: ReadonlyArray<{ readonly frame: number; readonly value: number; readonly interpolation: StageCameraKeyframe['interpolation'] }>, path: string, index?: number): StageFCurve {
  return {
    dataPath: path,
    ...(index === undefined ? {} : { index }),
    keypoints: points.map(point => migrateKeypoint(point.frame, point.value, point.interpolation)),
    extrapolation: 'constant',
  }
}

/** 一帧相机/角色快照取某一分量的值。 */
function componentOf(key: StageCameraKeyframe | StageActorKeyframe, field: string, index: number): number {
  const value = (key as unknown as Record<string, unknown>)[field]
  if (typeof value === 'number') return value
  if (Array.isArray(value)) return finite(value[index], 0)
  return 0
}

/** 相机轨 → 相机对象的 Action。 */
export function cameraTrackAction(shot: StageShot): StageAction | undefined {
  if (shot.cameraTrack.length === 0) return undefined
  const objectId = `camera:${shot.id}`
  const fcurves = CAMERA_COMPONENTS.map(component => fcurveOf(
    shot.cameraTrack.map(key => ({ frame: key.frame, interpolation: key.interpolation, value: componentOf(key, component.field, component.index) })),
    component.path,
    component.index,
  ))
  return { id: `action-${objectId}`, name: `${shot.name} 相机`, objectId, fcurves }
}

/** 角色轨 → 骨架对象的 Action（变换 + 关节 + 动作段参数）。 */
export function actorTrackAction(shot: StageShot, actorId: string, track: readonly StageActorKeyframe[]): StageAction | undefined {
  if (track.length === 0) return undefined
  const objectId = `armature:${actorId}`
  const fcurves: StageFCurve[] = ACTOR_COMPONENTS.map(component => fcurveOf(
    track.map(key => ({ frame: key.frame, interpolation: key.interpolation, value: componentOf(key, component.field, component.index) })),
    component.path,
    component.index,
  ))
  fcurves.push(fcurveOf(track.map(key => ({ frame: key.frame, interpolation: key.interpolation, value: key.poseTime })), 'pose.phase'))
  fcurves.push(fcurveOf(track.map(key => ({ frame: key.frame, interpolation: key.interpolation, value: key.continuousMotion ? 1 : 0 })), 'pose.continuousMotion'))
  const jointIds = new Set(track.flatMap(key => Object.keys(key.joints ?? {})))
  for (const joint of jointIds) {
    for (let axis = 0; axis < 3; axis += 1) {
      fcurves.push({
        ...fcurveOf(
          track.map(key => ({ frame: key.frame, interpolation: key.interpolation, value: finite(key.joints?.[joint]?.[axis], 0) })),
          `pose.bones.${joint}.rotation_euler`,
          axis,
        ),
      })
    }
  }
  // 动作名是离散状态：用 constant 的分量保存，避免在两个 clip 之间插值。
  const poseKeys: StageFCurveKeypoint[] = []
  let lastPose = ''
  for (const key of [...track].sort((a, b) => a.frame - b.frame)) {
    if (key.pose === lastPose) continue
    lastPose = key.pose
    poseKeys.push({ frame: key.frame, value: 0, interpolation: 'constant' })
  }
  const poseNames = [...new Set(track.map(key => key.pose))]
  poseNames.forEach((name) => {
    fcurves.push({
      dataPath: `pose.clip["${name}"]`,
      keypoints: poseKeys.map(key => ({ ...key, value: track.find(item => item.frame === key.frame)?.pose === name ? 1 : 0 })),
      extrapolation: 'constant',
    })
  })
  return { id: `action-${objectId}`, name: `${shot.name} ${actorId}`, objectId, fcurves }
}

/** v1 文档（或已含 v2 字段的文档）→ v2 形态；纯结构变换，不做范围钳制。 */
export function migrateV1(document: StageDocument): StageDocument {
  const animation: Record<string, StageAction> = {}
  const objects: StageObject[] = []
  const objectIds: string[] = []
  for (const shot of document.shots) {
    const cameraAction = cameraTrackAction(shot)
    const cameraId = `camera:${shot.id}`
    if (cameraAction) animation[cameraId] = cameraAction
    objects.push({
      id: cameraId,
      name: `${shot.name} 相机`,
      type: 'camera',
      transform: { position: shot.camera.position, rotation: shot.camera.rotation, scale: [1, 1, 1] },
      visible: true,
      locked: false,
      renderable: true,
      camera: {
        focalLength: shot.camera.focalLength,
        aspectRatio: shot.camera.aspectRatio,
      },
    })
    objectIds.push(cameraId)
    for (const actor of shot.actors) {
      const action = actorTrackAction(shot, actor.id, shot.actorTracks[actor.id] ?? [])
      const armatureId = `armature:${actor.id}`
      if (action) animation[armatureId] = action
      objects.push({
        id: armatureId,
        name: actor.name,
        type: actor.kind === 'humanoid' ? 'armature' : 'mesh',
        transform: { position: actor.position, rotation: actor.rotation, scale: actor.scale },
        visible: !actor.hidden,
        locked: actor.locked === true,
        renderable: true,
        ...(actor.kind === 'humanoid'
          ? { armature: { pose: normalizePose(actor.pose) } }
          : { mesh: { primitive: actor.primitive ?? 'box', color: actor.color } }),
      })
      objectIds.push(armatureId)
    }
  }
  const derived: StageScene = {
    collections: [{ id: 'collection-root', name: '场景', objectIds, visible: true }],
    objects: objects.map(object => ({ ...object, collectionId: 'collection-root' })),
  }
  // 已有场景只追加缺失的对象/集合，不丢弃用户已有的集合树。
  const existingScene = document.scene
  const existingIds = new Set((existingScene?.objects ?? []).map(object => object.id))
  const added = derived.objects.filter(object => !existingIds.has(object.id))
  const scene: StageScene = existingScene && (existingScene.objects.length > 0 || existingScene.collections.length > 0)
    ? {
      collections: existingScene.collections.length
        ? existingScene.collections.map(collection => (collection.id === 'collection-root'
          ? { ...collection, objectIds: [...new Set([...collection.objectIds, ...added.map(object => object.id)])] }
          : collection))
        : [...derived.collections],
      objects: [...existingScene.objects, ...added],
    }
    : derived
  const existingAnimation = document.animation as Partial<StageAnimation> | undefined
  return {
    ...document,
    schemaVersion: STAGE_SCHEMA_VERSION,
    scene: normalizeScene(scene),
    animation: {
      actions: { ...animation, ...(existingAnimation?.actions ?? {}) },
      nlaTracks: existingAnimation?.nlaTracks ?? [],
      drivers: existingAnimation?.drivers ?? [],
      markers: existingAnimation?.markers ?? [],
    },
    sequencer: document.sequencer ?? { strips: [] },
    compositor: document.compositor ?? { nodes: [], links: [] },
    renderSettings: document.renderSettings ?? DEFAULT_RENDER_SETTINGS,
    exportSettings: document.exportSettings ?? DEFAULT_EXPORT_SETTINGS,
  }
}

/** 文档声明的版本；缺失按 1（v1 之前没有版本字段的历史数据）。 */
export function stageVersionOf(value: unknown): number {
  if (!value || typeof value !== 'object') return 1
  const raw = Number((value as { schemaVersion?: unknown }).schemaVersion)
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 1
}

/**
 * 规范化完整文档；结构不可用时返回 undefined（由调用方决定报错还是新建）。
 *
 * 边界处先迁移：`schemaVersion < 2` 的文档经 {@link migrateV1} 升级，
 * v2 文档原样读取；两条路径最后都走同一套 v2 规范化。
 */
export function normalizeStageDocument(value: unknown, now = new Date().toISOString()): StageDocument | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<Record<keyof StageDocument, unknown>>
  if (typeof input.id !== 'string' || !input.id) return undefined
  if (typeof input.projectId !== 'string' || !input.projectId) return undefined
  const legacy = stageVersionOf(input) < 2
  const shots = (Array.isArray(input.shots) ? input.shots : [])
    .map((shot, index) => normalizeShot(shot, `shot-${String(index + 1).padStart(2, '0')}`, { legacyTimeline: legacy }))
    .filter((shot): shot is StageShot => Boolean(shot))
    .slice(0, STAGE_MAX_SHOTS)
  if (shots.length === 0) return undefined
  const firstShot = shots[0] as StageShot
  const activeShotId = shots.some(shot => shot.id === input.activeShotId) ? String(input.activeShotId) : firstShot.id
  const reference = normalizeReference(input.reference)
  const reconstruction = normalizeReconstruction(input.reconstruction)
  const normalized: StageDocument = {
    schemaVersion: STAGE_SCHEMA_VERSION,
    id: input.id,
    projectId: input.projectId as ProjectId,
    title: textOf(input.title, '未命名 3D'),
    createdAt: textOf(input.createdAt, now, 40),
    updatedAt: textOf(input.updatedAt, now, 40),
    timeline: normalizeTimeline(input.timeline, { legacyTimeline: legacy }),
    lighting: normalizeLighting(input.lighting),
    ...(reference ? { reference } : {}),
    activeShotId,
    shots,
    ...(input.scene === undefined ? {} : { scene: normalizeScene(input.scene) }),
    ...(input.animation === undefined ? {} : { animation: normalizeAnimation(input.animation) }),
    ...(input.sequencer === undefined ? {} : { sequencer: normalizeSequencer(input.sequencer) }),
    ...(input.compositor === undefined ? {} : { compositor: normalizeCompositor(input.compositor) }),
    ...(reconstruction ? { reconstruction } : {}),
    ...(input.renderSettings === undefined ? {} : { renderSettings: normalizeRenderSettings(input.renderSettings) }),
    ...(input.exportSettings === undefined ? {} : { exportSettings: normalizeExportSettings(input.exportSettings) }),
  }
  return stageVersionOf(input) < 2 ? migrateV1(normalized) : normalized
}
