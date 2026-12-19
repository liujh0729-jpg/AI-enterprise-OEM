/**
 * 数据模型 v2 与 v1 迁移：迁移往返、F-Curve 求值与旧采样逐帧一致、新类型规范化。
 */
import { describe, expect, it } from 'vitest'
import type { ProjectId } from '../src/contract/ids.ts'
import type {
  StageActor,
  StageActorKeyframe,
  StageCameraKeyframe,
  StageDocument,
  StageShot,
} from '../src/contract/stage.ts'
import { STAGE_SCHEMA_VERSION } from '../src/contract/stage.ts'
import {
  emptyStageDocument,
  migrateV1,
  normalizeAnimation,
  normalizeCompositor,
  normalizeExportSettings,
  normalizeFCurve,
  normalizeRenderSettings,
  normalizeReconstruction,
  normalizeScene,
  normalizeSequencer,
  normalizeStageDocument,
  normalizeTimeline,
  stageVersionOf,
} from '../src/stage/domain/normalize.ts'
import {
  actorTrackFromAnimation,
  cameraTrackFromAnimation,
  sampleActor,
  sampleCamera,
} from '../src/stage/domain/sampling.ts'
import { evaluateFCurve, fromStageInterpolation, solveBezierParameter, toStageInterpolation } from '../src/stage/domain/fcurve.ts'

const projectId = 'prj_test' as ProjectId

const cameraKey = (frame: number, x: number, interpolation: StageCameraKeyframe['interpolation'] = 'smooth'): StageCameraKeyframe => ({
  frame,
  interpolation,
  position: [x, x / 2, -x],
  rotation: [0.1 * frame, 0, 0.2 * frame],
  focalLength: 42 + frame / 10,
})

/** v1 文档：两条镜头、相机轨三种插值混合、一个带动作段的角色轨。 */
function v1Document(): StageDocument {
  const base = emptyStageDocument(projectId, 'stage_v1', '2026-12-14T00:00:00.000Z')
  const actor: StageActor = {
    id: 'actor-1',
    name: '主角',
    kind: 'humanoid',
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    color: '#e8e3d8',
    pose: { clip: 'walk', phase: 0, continuousMotion: true, rigRoot: [0, 0, 0], joints: {} },
  }
  const actorKeys: StageActorKeyframe[] = [
    { frame: 0, interpolation: 'smooth', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], pose: 'walk', poseTime: 0, continuousMotion: true, rigRoot: [0, 0, 0], joints: { head: [0, 0, 0] } },
    { frame: 12, interpolation: 'linear', position: [1, 0, 1], rotation: [0, 0.5, 0], scale: [1, 2, 1], pose: 'walk', poseTime: 0, continuousMotion: true, rigRoot: [0.1, 0, 0], joints: { head: [0.2, 0, 0] } },
    { frame: 24, interpolation: 'hold', position: [2, 0, 2], rotation: [0, 1, 0], scale: [1, 1, 1], pose: 'idle', poseTime: 0.25, continuousMotion: false, rigRoot: [0.2, 0, 0], joints: { head: [0.4, 0, 0] } },
  ]
  const shot: StageShot = {
    ...base.shots[0]!,
    timeline: { fps: 24, durationSeconds: 10, loopPlayback: false },
    actors: [actor],
    cameraTrack: [cameraKey(0, 0, 'smooth'), cameraKey(10, 5, 'linear'), cameraKey(20, 9, 'hold'), cameraKey(30, 12, 'smooth')],
    actorTracks: { 'actor-1': actorKeys },
  }
  const second: StageShot = {
    ...shot,
    id: 'shot-02',
    name: '镜头 02',
    cameraTrack: [cameraKey(0, 3), cameraKey(8, 6)],
    actorTracks: {},
  }
  return { ...base, schemaVersion: 1 as never, shots: [shot, second] }
}

describe('stage v2: v1 → v2 migration', () => {
  it('keeps every v1 field and upgrades the version', () => {
    const source = v1Document()
    const migrated = normalizeStageDocument(source)
    expect(migrated).toBeDefined()
    expect(migrated!.schemaVersion).toBe(STAGE_SCHEMA_VERSION)
    expect(migrated!.schemaVersion).toBe(2)
    expect(migrated!.shots).toHaveLength(2)
    expect(migrated!.shots[0]!.cameraTrack).toEqual(source.shots[0]!.cameraTrack)
    expect(migrated!.shots[0]!.actorTracks).toEqual(source.shots[0]!.actorTracks)
    expect(migrated!.shots[1]!.id).toBe('shot-02')
    expect(migrated!.title).toBe(source.title)
    expect(migrated!.createdAt).toBe(source.createdAt)
  })

  it('turns tracks into actions with the right object ids', () => {
    const doc = normalizeStageDocument(v1Document())!
    const actions = doc.animation!.actions
    expect(Object.keys(actions).sort()).toEqual([
      'armature:actor-1',
      'camera:shot-01',
      'camera:shot-02',
    ])
    const cameraAction = actions['camera:shot-01']!
    // 3 位置 + 3 旋转 + 1 焦距
    expect(cameraAction.fcurves).toHaveLength(7)
    expect(cameraAction.fcurves.find(curve => curve.dataPath === 'lens')?.keypoints).toHaveLength(4)
  })

  it('maps v1 interpolation to F-Curve interpolation and back', () => {
    expect(toStageInterpolation('constant')).toBe('hold')
    expect(toStageInterpolation('linear')).toBe('linear')
    expect(toStageInterpolation('bezier')).toBe('smooth')
    expect(fromStageInterpolation('hold')).toBe('constant')
    expect(fromStageInterpolation('linear')).toBe('linear')
    expect(fromStageInterpolation('smooth')).toBe('bezier')
    expect(fromStageInterpolation(undefined)).toBe('bezier')
  })

  it('adds a root collection holding camera and armature objects', () => {
    const doc = normalizeStageDocument(v1Document())!
    expect(doc.scene!.collections).toHaveLength(1)
    expect(doc.scene!.collections[0]!.id).toBe('collection-root')
    expect(doc.scene!.objects.map(object => object.type).sort()).toEqual(['armature', 'camera', 'camera'])
    expect(doc.scene!.objects.every(object => object.collectionId === 'collection-root')).toBe(true)
    const armature = doc.scene!.objects.find(object => object.type === 'armature')!
    expect(armature.armature!.pose.clip).toBe('walk')
  })

  it('round-trips: normalizing a v2 document is stable', () => {
    const once = normalizeStageDocument(v1Document())!
    const twice = normalizeStageDocument(JSON.parse(JSON.stringify(once)))!
    // 以落盘形态比较（JSON 往返会把 -0 变成 0，这不是迁移差异）。
    expect(twice).toEqual(JSON.parse(JSON.stringify(once)))
  })

  it('migrates an empty document (no keys, no actors)', () => {
    const empty = emptyStageDocument(projectId, 'stage_empty')
    const doc = normalizeStageDocument({ ...empty, schemaVersion: 1 as never, scene: undefined, animation: undefined, sequencer: undefined, compositor: undefined, renderSettings: undefined, exportSettings: undefined })
    expect(doc).toBeDefined()
    expect(doc!.schemaVersion).toBe(2)
    expect(doc!.animation!.actions).toEqual({})
    expect(doc!.scene!.objects).toHaveLength(1)
  })

  it('repairs bad v1 data instead of throwing', () => {
    const doc = normalizeStageDocument({
      schemaVersion: 1,
      id: 'stage_bad',
      projectId: 'prj_bad',
      shots: [{ id: 'shot-a', cameraTrack: [{ frame: 'x' }, null, { frame: 3, position: 'nope' }], actorTracks: { ghost: [{ frame: 1 }] } }],
      scene: { objects: [null, { id: 'obj' }], collections: 'nope' },
      animation: { actions: { a: { fcurves: [{ dataPath: 'x', keypoints: [{ frame: 1, value: 'NaN' }] }] } }, markers: [{ frame: 'x' }] },
      renderSettings: { fps: 'fast', resolution: { width: -5 } },
      sequencer: { strips: [{ type: 'nope', endFrame: -3 }] },
      compositor: { nodes: [{ id: 'n1' }], links: [{ from: 'n1', to: 'missing' }] },
      reconstruction: { sourceAssetId: '' },
    })
    expect(doc).toBeDefined()
    expect(doc!.shots[0]!.cameraTrack.map(key => key.frame)).toEqual([0, 3])
    expect(doc!.shots[0]!.actorTracks).toEqual({})
    // 坏对象被丢弃，但迁移仍为镜头补出相机对象。
    expect(doc!.scene!.objects.map(object => object.id)).toEqual(['obj', 'camera:shot-a'])
    expect(doc!.animation!.actions.a!.fcurves[0]!.keypoints[0]!.value).toBe(0)
    expect(doc!.animation!.markers).toEqual([])
    expect(doc!.renderSettings!.fps).toBe(24)
    // 显式给了非法宽度：钳到下限而不是回退预设。
    expect(doc!.renderSettings!.resolution.width).toBe(16)
    expect(doc!.sequencer!.strips[0]!.type).toBe('video')
    expect(doc!.compositor!.links).toEqual([])
    expect(doc!.reconstruction).toBeUndefined()
  })

  it('clamps out-of-range v1 values on migration', () => {
    const doc = normalizeStageDocument({
      schemaVersion: 1,
      id: 'stage_range',
      projectId: 'prj_range',
      shots: [{ id: 'shot-a', timeline: { fps: 999, durationSeconds: 99999 } }],
      renderSettings: { fps: 100000, bitrateKbps: -1, frameStart: 50, frameEnd: 10, resolution: { width: 999999, height: 0 } },
    })!
    expect(doc.shots[0]!.timeline).toMatchObject({ fps: 24, durationSeconds: 60 })
    expect(doc.renderSettings!.fps).toBe(240)
    expect(doc.renderSettings!.bitrateKbps).toBe(100)
    expect(doc.renderSettings!.frameStart).toBe(50)
    expect(doc.renderSettings!.frameEnd).toBe(50)
    expect(doc.renderSettings!.resolution.width).toBe(8192)
    expect(doc.renderSettings!.resolution.height).toBe(16)
  })

  it('treats a document without schemaVersion as v1', () => {
    expect(stageVersionOf({})).toBe(1)
    expect(stageVersionOf({ schemaVersion: 2 })).toBe(2)
    expect(stageVersionOf({ schemaVersion: 'x' })).toBe(1)
  })
})

describe('stage v2: F-Curve evaluation matches v1 sampling frame by frame', () => {
  const frames = Array.from({ length: 41 }, (_, index) => index - 5) // -5..35 覆盖外插

  it('camera track: derived track samples identically', () => {
    const source = v1Document()
    const shot = source.shots[0]!
    const doc = normalizeStageDocument(source)!
    const derived = cameraTrackFromAnimation(doc.animation, doc.shots[0]!)!
    for (const frame of frames) {
      const before = sampleCamera(shot.cameraTrack, frame, shot.camera)
      const after = sampleCamera(derived, frame, doc.shots[0]!.camera)
      expect(after.position[0]).toBeCloseTo(before.position[0], 6)
      expect(after.position[1]).toBeCloseTo(before.position[1], 6)
      expect(after.focalLength).toBeCloseTo(before.focalLength, 6)
      // 旋转走最短弧，两条路径在同一分支上比较。
      for (let axis = 0; axis < 3; axis += 1) {
        expect(Math.sin(after.rotation[axis]! - before.rotation[axis]!)).toBeCloseTo(0, 6)
      }
    }
  })

  it('actor track: transform and phase stay continuous', () => {
    const source = v1Document()
    const shot = source.shots[0]!
    const actor = shot.actors[0]!
    const doc = normalizeStageDocument(source)!
    const derived = actorTrackFromAnimation(doc.animation, actor.id)!
    const clipDuration = (clip: string): number | undefined => (clip === 'walk' ? 1 : clip === 'idle' ? 2 : undefined)
    for (const frame of frames) {
      const before = sampleActor(actor, shot.actorTracks[actor.id] ?? [], frame, 24, clipDuration)
      const after = sampleActor(actor, derived, frame, 24, clipDuration)
      expect(after.position[0]).toBeCloseTo(before.position[0], 6)
      expect(after.pose).toBe(before.pose)
      expect(after.poseTime).toBeCloseTo(before.poseTime, 6)
      expect(after.motionStartFrame).toBe(before.motionStartFrame)
      expect(after.joints.head![0]).toBeCloseTo(before.joints.head![0], 6)
    }
  })

  it('bezier handles reproduce smoothstep exactly', () => {
    const curve = normalizeFCurve({ dataPath: 'value', keypoints: [{ frame: 0, value: 0, interpolation: 'bezier' }, { frame: 10, value: 10, interpolation: 'bezier' }] })!
    for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
      const smoothstep = t * t * (3 - 2 * t)
      expect(evaluateFCurve(curve, t * 10)).toBeCloseTo(smoothstep * 10, 5)
    }
  })

  it('supports custom handles and solves the parameter', () => {
    const curve = normalizeFCurve({
      dataPath: 'value',
      keypoints: [
        { frame: 0, value: 0, interpolation: 'bezier', handleRight: { frame: 2, value: 0 } },
        { frame: 10, value: 10, interpolation: 'bezier', handleLeft: { frame: 8, value: 4 } },
      ],
    })!
    // 强缓入：中点仍应低于线性中点 5。
    expect(evaluateFCurve(curve, 5)).toBeLessThan(5)
    expect(evaluateFCurve(curve, 0)).toBe(0)
    expect(evaluateFCurve(curve, 10)).toBe(10)
    expect(solveBezierParameter(0, 1, 2, 3, 1.5)).toBeGreaterThan(0)
    expect(solveBezierParameter(0, 1, 2, 3, 1.5)).toBeLessThan(1)
  })

  it('takes the shortest arc from 359° to 1°', () => {
    const toRad = (degrees: number): number => (degrees * Math.PI) / 180
    const curve = normalizeFCurve({
      dataPath: 'rotation_euler',
      keypoints: [{ frame: 0, value: toRad(359), interpolation: 'linear' }, { frame: 10, value: toRad(361), interpolation: 'linear' }],
    })!
    const mid = (evaluateFCurve(curve, 5) * 180) / Math.PI
    const normalized = ((mid % 360) + 360) % 360
    expect(Math.min(normalized, 360 - normalized)).toBeLessThan(1)
    // 非角度路径不做最短弧，正常线性。
    const plain = normalizeFCurve({ dataPath: 'value', keypoints: [{ frame: 0, value: 359, interpolation: 'linear' }, { frame: 10, value: 361, interpolation: 'linear' }] })!
    expect(evaluateFCurve(plain, 5)).toBeCloseTo(360)
  })

  it('honors constant, linear and extrapolation modes', () => {
    const constant = normalizeFCurve({ dataPath: 'v', keypoints: [{ frame: 0, value: 2, interpolation: 'constant' }, { frame: 10, value: 8, interpolation: 'linear' }] })!
    expect(evaluateFCurve(constant, 5)).toBe(2)
    const linear = normalizeFCurve({ dataPath: 'v', keypoints: [{ frame: 0, value: 2, interpolation: 'linear' }, { frame: 10, value: 8, interpolation: 'linear' }] })!
    expect(evaluateFCurve(linear, 5)).toBeCloseTo(5)
    expect(evaluateFCurve(linear, -10)).toBe(2)
    expect(evaluateFCurve(linear, 20)).toBe(8)
    const extrapolated = normalizeFCurve({ dataPath: 'v', extrapolation: 'linear', keypoints: [{ frame: 0, value: 0, interpolation: 'linear' }, { frame: 10, value: 10, interpolation: 'linear' }] })!
    expect(evaluateFCurve(extrapolated, 20)).toBeCloseTo(20)
    const cyclic = normalizeFCurve({ dataPath: 'v', extrapolation: 'cyclic', keypoints: [{ frame: 0, value: 0, interpolation: 'linear' }, { frame: 10, value: 10, interpolation: 'linear' }] })!
    expect(evaluateFCurve(cyclic, 15)).toBeCloseTo(5)
    expect(evaluateFCurve(cyclic, -5)).toBeCloseTo(5)
  })

  it('applies modifiers and ignores empty or malformed curves', () => {
    const stepped = normalizeFCurve({ dataPath: 'v', keypoints: [{ frame: 0, value: 0, interpolation: 'linear' }, { frame: 10, value: 10, interpolation: 'linear' }], modifiers: [{ type: 'stepped', params: { step: 4 } }] })!
    expect(evaluateFCurve(stepped, 5)).toBeCloseTo(4)
    const limited = normalizeFCurve({ dataPath: 'v', keypoints: [{ frame: 0, value: 0 }, { frame: 10, value: 10 }], modifiers: [{ type: 'limits', params: { min: 3, max: 6 } }] })!
    expect(evaluateFCurve(limited, 9)).toBe(6)
    expect(evaluateFCurve(limited, 0)).toBe(3)
    expect(evaluateFCurve(normalizeFCurve({ dataPath: 'v' })!, 3)).toBe(0)
    expect(normalizeFCurve({})).toBeUndefined()
    expect(normalizeFCurve(null)).toBeUndefined()
    const noisy = normalizeFCurve({ dataPath: 'v', keypoints: [{ frame: 0, value: 0 }, { frame: 10, value: 0 }], modifiers: [{ type: 'noise', params: { strength: 1, seed: 3 } }] })!
    expect(Number.isFinite(evaluateFCurve(noisy, 4))).toBe(true)
  })
})

describe('stage v2: normalization defaults and clamping', () => {
  it('scene: dedupes ids, repairs collection membership and clamps transforms', () => {
    const scene = normalizeScene({
      objects: [
        { id: 'a', type: 'mesh', transform: { scale: 0 } },
        { id: 'a', type: 'light' },
        { id: 'b', type: 'nope', light: { intensity: 9999, kind: 'lamp' } },
      ],
      collections: [{ id: 'c1', objectIds: ['a', 'ghost'] }, { id: 'c1' }],
    })
    expect(scene.objects.map(object => object.id)).toEqual(['a', 'b'])
    expect(scene.collections).toHaveLength(1)
    // 集合引用只保留存在的对象；没有集合归属的对象补进第一个集合。
    expect(scene.collections[0]!.objectIds).toEqual(['a', 'b'])
    // 没有集合归属的对象补到第一个集合。
    expect(scene.objects.find(object => object.id === 'b')!.collectionId).toBe('c1')
    // 长度不足 3 的向量整体回退默认（与 v1 vec3Of 一致）；完整向量逐分量生效。
    expect(scene.objects.find(object => object.id === 'a')!.transform.scale).toEqual([1, 1, 1])
    expect(normalizeScene({ objects: [{ id: 'x', transform: { scale: [0, 2, 3] } }] }).objects[0]!.transform.scale).toEqual([0, 2, 3])
    const light = scene.objects.find(object => object.id === 'b')!
    expect(light.type).toBe('empty')
    expect(scene.objects.find(object => object.id === 'a')!.mesh!.primitive).toBe('box')
    const lightObject = normalizeScene({ objects: [{ id: 'l', type: 'light', light: { intensity: 9999, kind: 'lamp' } }] }).objects[0]!
    expect(lightObject.light!.intensity).toBe(100)
    expect(lightObject.light!.kind).toBe('sun')
    expect(lightObject.collectionId).toBeNull()
  })

  it('scene: armature reuses pose semantics, media needs an asset', () => {
    const scene = normalizeScene({
      objects: [
        { id: 'rig', type: 'armature', armature: { pose: { clip: 'run', phase: 3, joints: { head: [1, 'x', 2] } } } },
        { id: 'vid', type: 'video', video: { assetId: 'asset_1', opacity: 4 } },
        { id: 'ref', type: 'reference', reference: {} },
      ],
    })
    const rig = scene.objects.find(object => object.id === 'rig')!
    expect(rig.armature!.pose.clip).toBe('run')
    expect(rig.armature!.pose.phase).toBe(1)
    expect(rig.armature!.pose.joints.head).toEqual([1, 0, 2])
    const video = scene.objects.find(object => object.id === 'vid')!
    expect(video.video).toEqual({ assetId: 'asset_1', opacity: 1, loop: false, muted: false })
    expect(scene.objects.find(object => object.id === 'ref')!.reference).toBeUndefined()
  })

  it('animation: action ids, NLA strips, drivers and sorted markers', () => {
    const animation = normalizeAnimation({
      actions: {
        'obj-1': {
          fcurves: [
            { dataPath: 'location', index: 1.6, keypoints: [{ frame: 4, value: 1 }, { frame: 0, value: 0 }, { frame: 4, value: 2 }], extrapolation: 'cyclic' },
            { keypoints: [] },
          ],
        },
        '': { fcurves: [] },
      },
      nlaTracks: [{ strips: [{ actionId: 'a1', startFrame: 10, endFrame: 5, influence: 9 }] }],
      drivers: [{ objectId: 'obj-1', dataPath: 'scale[0]', expression: 'frame/10' }, { objectId: '' }],
      markers: [{ frame: 30, name: 'B' }, { frame: 5, name: 'A' }, { frame: 'x' }],
    })
    expect(Object.keys(animation.actions)).toEqual(['obj-1'])
    const curve = animation.actions['obj-1']!.fcurves[0]!
    expect(curve.index).toBe(2)
    expect(curve.extrapolation).toBe('cyclic')
    expect(curve.keypoints.map(key => [key.frame, key.value])).toEqual([[0, 0], [4, 2]])
    expect(animation.nlaTracks[0]!.strips[0]).toMatchObject({ startFrame: 10, endFrame: 10, influence: 1 })
    expect(animation.drivers).toHaveLength(1)
    expect(animation.markers.map(marker => marker.name)).toEqual(['A', 'B'])
  })

  it('sequencer: strip defaults and clamping', () => {
    const sequencer = normalizeSequencer({
      strips: [
        { type: 'video', startFrame: 10, endFrame: 5, opacity: 5, channel: -2 },
        { id: 'dup', type: 'color' },
        { id: 'dup', type: 'text', text: 'hi' },
        { type: 'scene', sceneId: 'stage_x', effects: [{ type: 'blur', params: { radius: 3, bad: null } }] },
      ],
    })
    expect(sequencer.strips).toHaveLength(3)
    expect(sequencer.strips[0]).toMatchObject({ type: 'video', startFrame: 10, endFrame: 11, opacity: 1, channel: 0, blendMode: 'replace' })
    expect(sequencer.strips[1]!.type).toBe('color')
    expect(sequencer.strips[2]!.effects![0]!.params).toEqual({ radius: 3 })
    expect(sequencer.strips[2]!.sceneId).toBe('stage_x')
  })

    it('compositor: drops links to unknown nodes', () => {
    const compositor = normalizeCompositor({
      nodes: [{ id: 'render', type: 'render', position: { x: '1', y: 2 } }, { id: 'out' }],
      links: [{ from: 'render', to: 'out' }, { from: 'render', to: 'ghost' }, { from: 'ghost' }],
    })
    expect(compositor.nodes.map(node => node.id)).toEqual(['render', 'out'])
    expect(compositor.nodes[0]!.position).toEqual({ x: 1, y: 2 })
    expect(compositor.links).toEqual([{ from: 'render', to: 'out' }])
  })

  it('render and export settings: presets, custom resolution, free fps, multi-select', () => {
    const settings = normalizeRenderSettings({
      resolution: { preset: '1080x1920' },
      fps: 23.976,
      codec: 'vp9',
      container: 'webm',
      whiteModelLevels: ['basic', 'rig', 'basic', 'bogus'],
      includeBlendProject: true,
      frameStart: 12,
      frameEnd: 5,
    })
    expect(settings.resolution).toEqual({ preset: '1080x1920', width: 1080, height: 1920 })
    expect(settings.fps).toBe(23.976)
    expect(settings.codec).toBe('vp9')
    expect(settings.container).toBe('webm')
    expect(settings.whiteModelLevels).toEqual(['basic', 'rig'])
    expect(settings.includeBlendProject).toBe(true)
    expect(settings.includePrompt).toBe(false)
    expect(settings.frameStart).toBe(12)
    expect(settings.frameEnd).toBe(12)
    const custom = normalizeRenderSettings({ resolution: { preset: '1920x1080', width: 1000, height: 700 } })
    expect(custom.resolution).toEqual({ preset: 'custom', width: 1000, height: 700 })
    const exported = normalizeExportSettings({ formats: ['glb', 'json', 'glb', 'bad'], fps: 120 })
    expect(exported.formats).toEqual(['glb', 'json'])
    expect(exported.fps).toBe(120)
    expect(normalizeExportSettings({}).formats).toEqual(['video'])
  })

  it('reconstruction: video meta, tiers and scale anchor', () => {
    const reconstruction = normalizeReconstruction({
      sourceAssetId: 'asset_video',
      video: { width: 0, height: 99999, fps: 0, durationSeconds: 5000 },
      analysis: {
        shotCuts: [{ frame: 48 }],
        keyframes: [10, 2, 10],
        tracks: [{ trackId: 't1', frame: 3, x: 1, y: 2 }],
        intrinsics: { focalLength: 0 },
        cameraSolves: [{ frame: 6 }, { frame: 2 }],
        sparsePoints: [{ position: [1, 2, 3] }],
      },
      actors: [{ trackIds: ['t1'] }],
      tiers: [{ tier: 9 }, { tier: 0 }],
      scaleAnchor: { knownDistance: 1.8, pointA: [0, 0, 0], pointB: [0, 1.8, 0] },
    })!
    expect(reconstruction.sourceAssetId).toBe('asset_video')
    expect(reconstruction.video).toMatchObject({ width: 16, height: 8192, fps: 1, durationSeconds: 3600 })
    expect(reconstruction.analysis.keyframes).toEqual([2, 10])
    expect(reconstruction.analysis.intrinsics.focalLength).toBe(1)
    expect(reconstruction.analysis.cameraSolves.map(solve => solve.frame)).toEqual([2, 6])
    expect(reconstruction.tiers.map(tier => tier.tier)).toEqual([4, 1])
    expect(reconstruction.scaleAnchor!.knownDistance).toBe(1.8)
    // 缺 sourceAssetId 时整块丢弃。
    expect(normalizeReconstruction({ video: {} })).toBeUndefined()
    // 缺 tiers 时给 4 档默认。
    const defaults = normalizeReconstruction({ sourceAssetId: 'asset_v' })!
    expect(defaults.tiers).toHaveLength(4)
    expect(defaults.tiers.map(tier => tier.enabled)).toEqual([true, true, false, false])
  })

  it('keeps v2 documents untouched by migration and preserves v1 timeline defaults', () => {
    const doc = normalizeStageDocument({
      schemaVersion: 2,
      id: 'stage_v2',
      projectId: 'prj_1',
      timeline: { fps: 23.976, durationSeconds: 120 },
      shots: [{ id: 'shot-a' }],
    })!
    expect(doc.timeline).toEqual({ fps: 23.976, durationSeconds: 120, loopPlayback: false })
    expect(doc.animation).toBeUndefined()
    expect(doc.scene).toBeUndefined()
    // v1 文档的时间轴仍按旧语义（预设帧率、60 秒上限）。
    const legacy = normalizeStageDocument({ schemaVersion: 1, id: 'stage_old', projectId: 'prj_1', shots: [{ id: 'shot-a', timeline: { fps: 23.976, durationSeconds: 120 } }] })!
    expect(legacy.shots[0]!.timeline).toMatchObject({ fps: 24, durationSeconds: 60 })
  })

  it('migrateV1 is a pure structural upgrade', () => {
    const source = v1Document()
    const upgraded = migrateV1(source)
    expect(upgraded.schemaVersion).toBe(2)
    expect(upgraded.shots).toBe(source.shots)
    expect(upgraded.scene!.objects.length).toBeGreaterThan(0)
    // 原文档不被修改。
    expect((source as Partial<StageDocument>).schemaVersion).toBe(1)
    // 原文档的动画与场景不被迁移写回（v1 文档里没有轨道对应的 Action）。
    expect(source.animation!.actions).toEqual({})
    expect(source.scene!.objects).toEqual([])
  })

  it('normalizeTimeline keeps fractional fps in v2 and rounds clamp bounds', () => {
    expect(normalizeTimeline({ fps: 29.97 }).fps).toBe(29.97)
    expect(normalizeTimeline({ fps: 0 }).fps).toBe(1)
    expect(normalizeTimeline({ fps: 1000 }).fps).toBe(240)
  })
})
