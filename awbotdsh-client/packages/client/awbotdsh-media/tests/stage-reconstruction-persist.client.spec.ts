/**
 * v2 重建结果与动画的持久化往返：合法字段完整保留，非法值回落默认或被过滤，
 * 同帧关键帧去重排序，v1 文档仍能迁移且缺失重建字段不影响其他字段。
 */
import { describe, expect, it } from 'vitest'
import type { ProjectId } from '../src/contract/ids.ts'
import type { StageDocument } from '../src/contract/stage.ts'
import { STAGE_SCHEMA_VERSION } from '../src/contract/stage.ts'
import {
  DEFAULT_RENDER_SETTINGS,
  emptyStageDocument,
  normalizeStageDocument,
} from '../src/client/stage/domain/normalize.ts'

const projectId = 'prj_test' as ProjectId
const now = '2026-12-14T00:00:00.000Z'

/** 合法重建结果：各分析子表都有数据。 */
const legalReconstruction = {
  sourceAssetId: 'asset_video',
  video: { assetId: 'asset_video', fileName: 'clip.mp4', width: 1920, height: 1080, fps: 30, durationSeconds: 12.5, frameCount: 375 },
  analysis: {
    shotCuts: [{ frame: 90, confidence: 0.8 }, { frame: 10, confidence: 0.4 }],
    keyframes: [30, 0, 15, 15],
    tracks: [{ frame: 3, trackId: 'track-1', x: 12.5, y: 8, confidence: 0.9 }],
    intrinsics: { focalLength: 1200, principalPoint: [960, 540], distortion: [0.1, -0.05] },
    cameraSolves: [
      { frame: 20, position: [1, 2, 3], rotation: [0.1, 0.2, 0.3], focalLength: 1200, confidence: 0.7 },
      { frame: 5, position: [0, 0, 0], rotation: [0, 0, 0], confidence: 0.2 },
    ],
    sparsePoints: [{ id: 'point-1', position: [1, 2, 3], color: '#ff0000', frames: [0, 10] }],
  },
  actors: [{ id: 'recon-actor-1', trackIds: ['track-1'], label: '主角', confidence: 0.5 }],
  tiers: [
    { tier: 2, name: '标准', enabled: true },
    { tier: 1, name: '快速', enabled: false, description: '预览用' },
  ],
  scaleAnchor: { pointA: [0, 0, 0], pointB: [0, 1, 0], knownDistance: 2.5 },
}

/** 合法动画：一条带手柄的 F-Curve、NLA 片段与标记。 */
const legalAnimation = {
  actions: {
    'obj-1': {
      id: 'action-1',
      name: '相机动作',
      objectId: 'obj-1',
      frameRange: { start: 20, end: 0 },
      fcurves: [
        {
          dataPath: 'location',
          index: 0,
          extrapolation: 'linear',
          keypoints: [
            { frame: 10, value: 1, interpolation: 'linear' },
            { frame: 0, value: 0, interpolation: 'bezier', handleLeft: { frame: -1, value: 0 }, handleRight: { frame: 3, value: 2 } },
          ],
        },
      ],
    },
  },
  nlaTracks: [
    {
      id: 'nla-1',
      name: '主轨道',
      muted: true,
      solo: false,
      strips: [{ id: 'strip-1', actionId: 'action-1', startFrame: 0, endFrame: 10, offset: 0, influence: 1 }],
    },
  ],
  drivers: [],
  markers: [{ frame: 12, name: '高潮', color: '#ff0000' }, { frame: 2, name: '开场' }],
}

const legalRenderSettings = {
  resolution: { preset: '1920x1080', width: 1920, height: 1080 },
  fps: 60,
  codec: 'h265',
  container: 'mov',
  bitrateKbps: 12000,
  frameStart: 0,
  frameEnd: 120,
  whiteModelLevels: ['basic', 'detail'],
  includeBlendProject: true,
  includePrompt: false,
  includeSourceModel: true,
  fileNamePattern: 'stage_{stageId}_{frame}',
  outputDir: 'stage/render',
}

const legalExportSettings = {
  formats: ['glb', 'video'],
  fileNamePattern: 'stage_{stageId}',
  outputDir: 'stage/export',
  resolution: { preset: '1280x720', width: 1280, height: 720 },
  fps: 24,
  frameStart: 0,
  frameEnd: 48,
  codec: 'av1',
  container: 'webm',
}

/** 在默认空文档上挂 v2 字段，得到待规范化的原始文档。 */
function documentWith(extra: Record<string, unknown>): unknown {
  return { ...emptyStageDocument(projectId, 'stage_v2', now), ...extra }
}

function normalizeOrThrow(value: unknown): StageDocument {
  const document = normalizeStageDocument(value, now)
  if (!document) throw new Error('normalizeStageDocument 返回 undefined')
  return document
}

describe('stage reconstruction persist: 合法字段往返', () => {
  const document = normalizeOrThrow(documentWith({
    reconstruction: legalReconstruction,
    animation: legalAnimation,
    renderSettings: legalRenderSettings,
    exportSettings: legalExportSettings,
  }))

  it('视频元数据与分析结果完整保留', () => {
    const reconstruction = document.reconstruction!
    expect(reconstruction.sourceAssetId).toBe('asset_video')
    expect(reconstruction.video).toEqual({
      assetId: 'asset_video',
      fileName: 'clip.mp4',
      width: 1920,
      height: 1080,
      fps: 30,
      durationSeconds: 12.5,
      frameCount: 375,
    })
    expect(reconstruction.analysis.shotCuts).toEqual([{ frame: 10, confidence: 0.4 }, { frame: 90, confidence: 0.8 }])
    expect(reconstruction.analysis.keyframes).toEqual([0, 15, 30])
    expect(reconstruction.analysis.tracks).toEqual([{ frame: 3, trackId: 'track-1', x: 12.5, y: 8, confidence: 0.9 }])
    expect(reconstruction.analysis.intrinsics).toEqual({ focalLength: 1200, principalPoint: [960, 540], distortion: [0.1, -0.05] })
    expect(reconstruction.analysis.cameraSolves.map(solve => solve.frame)).toEqual([5, 20])
    expect(reconstruction.analysis.cameraSolves[1]).toEqual({ frame: 20, position: [1, 2, 3], rotation: [0.1, 0.2, 0.3], focalLength: 1200, confidence: 0.7 })
    expect(reconstruction.analysis.sparsePoints).toEqual([{ id: 'point-1', position: [1, 2, 3], color: '#ff0000', frames: [0, 10] }])
  })

  it('档位、尺度锚点与角色保留', () => {
    const reconstruction = document.reconstruction!
    expect(reconstruction.tiers).toEqual([
      { tier: 2, name: '标准', enabled: true },
      { tier: 1, name: '快速', enabled: false, description: '预览用' },
    ])
    expect(reconstruction.scaleAnchor).toEqual({ pointA: [0, 0, 0], pointB: [0, 1, 0], knownDistance: 2.5 })
    expect(reconstruction.actors).toEqual([{ id: 'recon-actor-1', trackIds: ['track-1'], label: '主角', confidence: 0.5 }])
  })

  it('动画 Action、NLA 与标记保留并规范化', () => {
    const animation = document.animation!
    const action = animation.actions['obj-1']!
    expect(action.id).toBe('action-1')
    expect(action.objectId).toBe('obj-1')
    expect(action.frameRange).toEqual({ start: 0, end: 20 })
    expect(action.fcurves[0]!.keypoints.map(key => key.frame)).toEqual([0, 10])
    expect(action.fcurves[0]!.keypoints[0]!.handleRight).toEqual({ frame: 3, value: 2 })
    expect(animation.nlaTracks[0]!.strips[0]).toMatchObject({ id: 'strip-1', actionId: 'action-1', startFrame: 0, endFrame: 10, influence: 1 })
    expect(animation.nlaTracks[0]!.muted).toBe(true)
    expect(animation.markers.map(marker => marker.frame)).toEqual([2, 12])
    expect(animation.markers[1]!.color).toBe('#ff0000')
  })

  it('渲染与导出设置保留', () => {
    expect(document.renderSettings).toEqual(legalRenderSettings)
    expect(document.exportSettings).toEqual(legalExportSettings)
  })

  it('再次规范化保持幂等', () => {
    expect(normalizeOrThrow(document)).toEqual(document)
  })
})

describe('stage reconstruction persist: 非法值回落', () => {
  const document = normalizeOrThrow(documentWith({
    reconstruction: {
      sourceAssetId: 'asset_video',
      video: { assetId: 'asset_video', width: -10, height: 99999, fps: 0, durationSeconds: -3 },
      analysis: {
        shotCuts: [{ frame: -20, confidence: 7 }, { frame: 'x' }],
        keyframes: [-4, Number.NaN, 6],
        cameraSolves: [{ frame: -1, position: [0, 0, 0], rotation: [0, 0, 0], confidence: 9 }],
      },
      tiers: [{ tier: 9, name: '' }, { tier: -3 }, 'not-a-tier'],
    },
    animation: {
      actions: {
        'obj-1': {
          fcurves: [
            { dataPath: '', keypoints: [] },
            { dataPath: 'value', keypoints: [{ frame: 0, value: 1, interpolation: 'bogus' }, { frame: 'x', value: 2 }] },
          ],
        },
      },
      markers: [{ frame: -8, name: '' }, { frame: 'x' }],
    },
    renderSettings: { codec: 'hevc', container: 'avi', bitrateKbps: 999999, frameStart: -4, frameEnd: 2, whiteModelLevels: ['basic', 'basic', 'ultra'] },
    exportSettings: { formats: ['exe', 'glb', 'glb'], codec: 'hevc', container: 'avi' },
  }))

  it('负帧钳到 0、超范围尺寸与时长钳制', () => {
    const reconstruction = document.reconstruction!
    expect(reconstruction.video.width).toBe(16)
    expect(reconstruction.video.height).toBe(8192)
    expect(reconstruction.video.fps).toBe(1)
    expect(reconstruction.video.durationSeconds).toBe(0)
    expect(reconstruction.analysis.shotCuts).toEqual([{ frame: 0, confidence: 1 }])
    expect(reconstruction.analysis.keyframes).toEqual([0, 6])
    expect(reconstruction.analysis.cameraSolves[0]).toMatchObject({ frame: 0, confidence: 1 })
  })

  it('坏 tier 被钳到 1~4 并回退名称', () => {
    expect(document.reconstruction!.tiers).toEqual([
      { tier: 4, name: '最高', enabled: true },
      { tier: 1, name: '快速', enabled: true },
      { tier: 3, name: '精细', enabled: true },
    ])
  })

  it('缺 dataPath 的曲线被过滤，未知插值回退 bezier', () => {
    const fcurves = document.animation!.actions['obj-1']!.fcurves
    expect(fcurves).toHaveLength(1)
    expect(fcurves[0]!.dataPath).toBe('value')
    expect(fcurves[0]!.keypoints).toEqual([{ frame: 0, value: 1, interpolation: 'bezier' }])
  })

  it('标记负帧钳到 0，非法帧被丢弃', () => {
    expect(document.animation!.markers).toEqual([{ frame: 0, name: '标记' }])
  })

  it('未知编码/容器回退默认，码率与帧范围钳制', () => {
    const render = document.renderSettings!
    expect(render.codec).toBe('h264')
    expect(render.container).toBe('mp4')
    expect(render.bitrateKbps).toBe(200000)
    expect(render.frameStart).toBe(0)
    expect(render.frameEnd).toBe(2)
    expect(render.whiteModelLevels).toEqual(['basic'])
    const exported = document.exportSettings!
    expect(exported.codec).toBe('h264')
    expect(exported.container).toBe('mp4')
    expect(exported.formats).toEqual(['glb'])
  })
})

describe('stage reconstruction persist: v1 迁移', () => {
  const v1 = {
    schemaVersion: 1,
    id: 'stage_v1',
    projectId,
    title: '旧导演台',
    createdAt: now,
    updatedAt: now,
    timeline: { fps: 24, durationSeconds: 10, loopPlayback: false },
    lighting: { ambientIntensity: 1, keyIntensity: 1, fillIntensity: 1, keyAzimuth: 0, keyElevation: 30, exposure: 1 },
    activeShotId: 'shot-01',
    shots: [{
      id: 'shot-01',
      name: '镜头 01',
      timeline: { fps: 24, durationSeconds: 10, loopPlayback: false },
      camera: { position: [0, 0, 0], rotation: [0, 0, 0], focalLength: 42, aspectRatio: '16:9' },
      actors: [],
      cameraTrack: [
        { frame: 0, interpolation: 'smooth', position: [0, 0, 0], rotation: [0, 0, 0], focalLength: 42 },
        { frame: 12, interpolation: 'linear', position: [1, 0, 0], rotation: [0, 0, 0], focalLength: 50 },
      ],
      actorTracks: {},
    }],
  }

  it('v1 文档迁移到 v2，缺失重建字段不影响其他字段', () => {
    const document = normalizeOrThrow(v1)
    expect(document.schemaVersion).toBe(STAGE_SCHEMA_VERSION)
    expect(document.title).toBe('旧导演台')
    expect(document.activeShotId).toBe('shot-01')
    expect(document.shots).toHaveLength(1)
    expect(document.shots[0]!.cameraTrack).toHaveLength(2)
    expect(document.reconstruction).toBeUndefined()
    expect(document.animation!.actions['camera:shot-01']!.fcurves.length).toBeGreaterThan(0)
    expect(document.scene!.objects.some(object => object.id === 'camera:shot-01')).toBe(true)
    expect(document.renderSettings).toEqual(DEFAULT_RENDER_SETTINGS)
    expect(document.exportSettings).toBeDefined()
    expect(document.sequencer).toEqual({ strips: [] })
    expect(document.compositor).toEqual({ nodes: [], links: [] })
  })

  it('重建结果缺少源素材时整块丢弃，其余字段照常保留', () => {
    const document = normalizeOrThrow(documentWith({
      title: '保留标题',
      reconstruction: { analysis: { keyframes: [1, 2, 3] } },
      renderSettings: legalRenderSettings,
    }))
    expect(document.reconstruction).toBeUndefined()
    expect(document.title).toBe('保留标题')
    expect(document.renderSettings).toEqual(legalRenderSettings)
  })
})
