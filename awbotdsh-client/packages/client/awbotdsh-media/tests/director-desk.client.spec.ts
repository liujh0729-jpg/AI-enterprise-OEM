import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { renderEditorContent, type EditorContext } from '../src/client/director/editors.ts'
import { EDITOR_TYPES, type EditorKind } from '../src/client/director/workspaces.ts'
import type { StageActor, StageDocument, StageShot } from '../src/contract/stage.ts'

const noop = (): void => undefined

const actor: StageActor = {
  id: 'actor-1' as StageActor['id'],
  name: '角色 A',
  kind: 'humanoid',
  position: [0, 1, 0],
  rotation: [0, 0, 0],
  scale: [1, 1, 1],
  color: '#ddd8cc',
  pose: { clip: 'idle', phase: 0, continuousMotion: false, rigRoot: [0, 0, 0], joints: { head: [0, 0, 0] } },
}

const shot: StageShot = {
  id: 'shot-1' as StageShot['id'],
  name: '镜头 1',
  timeline: { fps: 24 as StageShot['timeline']['fps'], durationSeconds: 5, loopPlayback: true },
  camera: { position: [0, 2, 6], rotation: [0, 0, 0], focalLength: 50, aspectRatio: '16:9' },
  lighting: {
    ambientIntensity: 0.6, keyIntensity: 1.2, fillIntensity: 0.4,
    keyAzimuth: 45, keyElevation: 40, exposure: 1,
    ambientColor: '#ffffff', keyColor: '#ffffff', fillColor: '#ffffff',
  },
  actors: [actor],
  cameraTrack: [
    { frame: 0, interpolation: 'smooth', position: [0, 2, 6], rotation: [0, 0, 0], focalLength: 50 },
    { frame: 12, interpolation: 'linear', position: [0, 2, 4], rotation: [0, 0, 0], focalLength: 50 },
  ],
  actorTracks: {
    [actor.id]: [{
      frame: 6, interpolation: 'smooth', position: [0, 1, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
      pose: 'idle', poseTime: 0, continuousMotion: false, rigRoot: [0, 0, 0], joints: {},
    }],
  },
}

const document: StageDocument = {
  schemaVersion: 2 as StageDocument['schemaVersion'],
  id: 'stage-1' as StageDocument['id'],
  projectId: 'project-1' as StageDocument['projectId'],
  title: '测试导演台',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  timeline: shot.timeline,
  lighting: shot.lighting,
  activeShotId: shot.id,
  shots: [shot],
  animation: {
    actions: {
      'actor-1': {
        id: 'action-1',
        name: 'Action',
        objectId: 'actor-1',
        fcurves: [{ dataPath: 'location', index: 1, keypoints: [{ frame: 0, value: 0, interpolation: 'bezier' }, { frame: 24, value: 2, interpolation: 'linear' }], extrapolation: 'constant' }],
      },
    },
    nlaTracks: [{ id: 'nla-1', name: '轨道 1', strips: [{ id: 'nla-strip-1', actionId: 'action-1', startFrame: 0, endFrame: 24, offset: 0, influence: 1 }], muted: false, solo: false }],
    drivers: [],
    markers: [{ frame: 12, name: '切点' }],
  },
  sequencer: { strips: [{ id: 'strip-1', type: 'color', channel: 0, startFrame: 0, endFrame: 24, offset: 0, opacity: 1, blendMode: 'replace', color: '#336699' }] },
  compositor: { nodes: [{ id: 'node-1', type: 'render-layers', position: { x: 0, y: 0 } }], links: [] },
  renderSettings: {
    resolution: { preset: '1920x1080', width: 1920, height: 1080 },
    fps: 24, codec: 'h264', container: 'mp4', bitrateKbps: 8000,
    frameStart: 0, frameEnd: 120, whiteModelLevels: ['basic'],
    includeBlendProject: false, includePrompt: false, includeSourceModel: false,
    fileNamePattern: '{title}-{shot}', outputDir: 'render',
  },
  exportSettings: {
    formats: ['video'], fileNamePattern: '{title}', outputDir: 'export',
    resolution: { preset: '1920x1080', width: 1920, height: 1080 },
    fps: 24, frameStart: 0, frameEnd: 120, codec: 'h264', container: 'mp4',
  },
}

function context(overrides: Partial<EditorContext> = {}): EditorContext {
  const base: EditorContext = {
    document,
    shot,
    frame: 6,
    selectedId: actor.id,
    playing: false,
    fps: 24,
    totalFrames: 120,
    busy: '',
    error: '',
    toast: '',
    blenderAvailable: true,
    openPanels: ['obj', 'cam', 'light', 'time', 'render', 'ref'],
    shading: 'solid',
    gizmoMode: 'translate',
    gizmoSpace: 'world',
    exportOpen: false,
    renderProgress: null,
    onTogglePanel: noop,
    onFrame: noop,
    onPlay: noop,
    onLoopPlayback: noop,
    onSelect: noop,
    onSelectionChange: noop,
    onShotOp: noop,
    onSwitchShot: noop,
    onRenameShot: noop,
    onActorTransform: noop,
    onJoint: noop,
    onCamera: noop,
    onLighting: noop,
    onTimeline: noop,
    onKeyframe: noop,
    onRenderSettings: noop,
    onReference: noop,
    onOpenSearch: noop,
    onShadingChange: noop,
    onGizmoModeChange: noop,
    onGizmoSpaceChange: noop,
    onTransform: noop,
    onMoveKeyframe: noop,
    onSubmitKeypoint: noop,
    onChangeStrip: noop,
    onToggleNlaMute: noop,
    onToggleNlaSolo: noop,
    onMoveNlaStrip: noop,
    onAddMarker: noop,
    onRemoveMarker: noop,
    onRenameMarker: noop,
    onCompositorChange: noop,
    onOpenExportDialog: noop,
    onCloseExportDialog: noop,
    onExportSettings: noop,
  }
  return { ...base, ...overrides }
}

const render = (ctx: EditorContext, kind: EditorKind): string =>
  renderToStaticMarkup(createElement('div', null, renderEditorContent(ctx, kind, () => createElement('div', null, '跟踪工作区'))))

describe('DirectorDesk: 编辑器内容', () => {
  for (const { id } of EDITOR_TYPES) {
    it(`${id} 用完整文档可渲染且不抛错`, () => {
      const html = render(context(), id)
      expect(typeof html).toBe('string')
      expect(html.length).toBeGreaterThan(0)
    })

    it(`${id} 用空文档可渲染且不抛错`, () => {
      const html = render(context({ document: null, shot: null, selectedId: '' }), id)
      expect(typeof html).toBe('string')
      expect(html.length).toBeGreaterThan(0)
    })
  }

  it('没有 v2 动画时曲线编辑器从镜头轨派生曲线', () => {
    const legacy = { ...document }
    delete legacy.animation
    const html = render(context({ document: legacy }), 'curve-editor')
    expect(html).toContain('camera.location')
    expect(html).toContain('pose.bones.actor-1.location')
  })

  it('有 v2 动画时曲线编辑器用 Action 里的 F-Curve', () => {
    const html = render(context(), 'curve-editor')
    expect(html).toContain('location')
    expect(html).not.toContain('camera.location')
  })

  it('Dope Sheet 行来自相机轨与角色轨', () => {
    const html = render(context(), 'dope-sheet')
    expect(html).toContain('相机')
    expect(html).toContain('角色 A')
  })

  it('导出设置打开时渲染对话框', () => {
    const closed = render(context(), 'render')
    const opened = render(context({ exportOpen: true }), 'render')
    expect(opened.length).toBeGreaterThan(closed.length)
    expect(opened).toContain('导出')
  })

  it('跟踪编辑器渲染上层给的跟踪工作区', () => {
    expect(render(context(), 'tracking')).toContain('跟踪工作区')
  })

  it('参考素材面板显示参考状态', () => {
    const withReference = { ...shot, reference: { assetId: 'asset-1' as never, opacity: 0.5, scale: 1, x: 0, y: 0, visible: true, includeInExport: false } }
    expect(render(context({ shot: withReference }), 'reference')).toContain('参考素材叠加')
    expect(render(context(), 'reference')).toContain('尚未设置参考素材')
  })

  it('属性面板在选中角色时显示对象组', () => {
    const html = render(context(), 'properties')
    expect(html).toContain('对象 · 角色 A')
    expect(html).toContain('灯光')
    expect(html).toContain('渲染输出')
  })

  it('大纲列出全部镜头', () => {
    const html = render(context(), 'outliner')
    expect(html).toContain('镜头 1')
    expect(html).toContain('相机')
  })
})
