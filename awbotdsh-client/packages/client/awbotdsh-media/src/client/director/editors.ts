/**
 * 导演台的编辑器渲染：按区域类型画出对应内容。
 *
 * 纯展示层：所有文档数据与回调都由 `DirectorDesk` 传入。
 * 这里只做「数据 → 组件 props」的搬运：视口、时间轴、合成器、渲染工作区
 * 各自来自 `viewport/`、`timeline/`、`compositor/`、`render/` 模块。
 */

import { createElement, type ReactNode } from 'react'

import type {
  StageActor,
  StageCompositor,
  StageDocument,
  StageExportSettings,
  StageFCurveKeypoint,
  StagePrimitive,
  StageRenderSettings,
  StageShot,
  StageStrip,
} from '../../contract/stage.ts'
import { fromStageInterpolation } from '../stage/domain/fcurve.ts'
import { DEFAULT_EXPORT_SETTINGS, DEFAULT_RENDER_SETTINGS } from '../stage/domain/normalize.ts'
import { DragNumberField, PanelBlock, Select, Slider, Toggle, TreeList, type TreeNode } from '../blender-ui/index.ts'
import { VIEWPORT_LAYOUTS, ViewportEditor, type GizmoMode, type GizmoSpace, type ShadingMode, type ViewportTransform } from './viewport/index.ts'
import {
  CurveEditor, DopeSheet, MarkerEditor, NlaEditor, Playhead, SequencerEditor,
  type DopeSheetRow, type EditorCurve,
} from './timeline/index.ts'
import { NodeEditor } from './compositor/index.ts'
import { ExportDialog, RenderWorkspace, type ExportDraftSettings, type RenderProgress } from './render/index.ts'
import type { EditorKind } from './workspaces.ts'
import styles from './desk.module.css'

/** 编辑器需要的全部数据与回调。 */
export interface EditorContext {
  readonly document: StageDocument | null
  readonly shot: StageShot | null
  readonly frame: number
  readonly selectedId: string
  readonly playing: boolean
  readonly fps: number
  readonly totalFrames: number
  readonly busy: string
  readonly error: string
  readonly toast: string
  readonly blenderAvailable: boolean | null
  readonly openPanels: readonly string[]
  /** 视口显示模式与变换控件状态。 */
  readonly shading: ShadingMode
  readonly gizmoMode: GizmoMode
  readonly gizmoSpace: GizmoSpace
  /** 界面语言（`zh` 开头为中文）。 */
  readonly locale?: string
  /** 3D 视口多视图布局（单视图 / 双视图 / 四视图）。 */
  readonly viewportLayout?: 'single' | 'dual' | 'quad'
  /** 切换 3D 视口多视图布局。 */
  readonly onViewportLayoutChange?: (layout: 'single' | 'dual' | 'quad') => void
  /** 在活动镜头里放置人形角色或基础几何体。 */
  readonly onAddActor?: (kind: 'humanoid' | 'primitive', primitive?: StagePrimitive) => void
  /** 打开模型导入文件选择框。 */
  readonly onImportModel?: () => void
  /** 导出设置对话框是否打开（由 DirectorDesk 持有）。 */
  readonly exportOpen: boolean
  /** 导出进度；空闲时为 null。 */
  readonly renderProgress: RenderProgress | null
  readonly onTogglePanel: (id: string) => void
  readonly onFrame: (frame: number) => void
  readonly onPlay: (playing: boolean) => void
  readonly onLoopPlayback: (loop: boolean) => void
  readonly onSelect: (id: string) => void
  readonly onSelectionChange: (ids: readonly string[]) => void
  readonly onShotOp: (op: 'add' | 'duplicate' | 'delete') => void
  readonly onSwitchShot: (id: string) => void
  readonly onRenameShot: (id: string, name: string) => void
  readonly onActorTransform: (actorId: string, patch: Partial<Pick<StageActor, 'position' | 'rotation' | 'scale' | 'color'>>) => void
  readonly onJoint: (actorId: string, joint: string, axis: 0 | 1 | 2, value: number) => void
  readonly onCamera: (patch: Partial<StageShot['camera']>) => void
  readonly onLighting: (patch: Partial<StageShot['lighting']>) => void
  readonly onTimeline: (patch: { fps?: number; durationSeconds?: number }) => void
  readonly onKeyframe: () => void
  readonly onRenderSettings: (patch: Partial<NonNullable<StageDocument['renderSettings']>>) => void
  readonly onReference: (reference: StageShot['reference'] | null) => void
  readonly onOpenSearch: () => void
  readonly onShadingChange: (shading: ShadingMode) => void
  readonly onGizmoModeChange: (mode: GizmoMode) => void
  readonly onGizmoSpaceChange: (space: GizmoSpace) => void
  /** 视口拖拽变换：actorId + 新变换。 */
  readonly onTransform: (actorId: string, transform: ViewportTransform) => void
  /** Dope Sheet 拖动关键帧：对象 id、数据路径、原帧、新帧。 */
  readonly onMoveKeyframe: (objectId: string, dataPath: string | undefined, fromFrame: number, toFrame: number) => void
  /** 曲线编辑器提交关键点：所属 Action id、dataPath、下标、新关键点。 */
  readonly onSubmitKeypoint: (actionId: string | undefined, dataPath: string, index: number | undefined, keypoint: StageFCurveKeypoint) => void
  readonly onChangeStrip: (strip: StageStrip) => void
  readonly onToggleNlaMute: (trackId: string) => void
  readonly onToggleNlaSolo: (trackId: string) => void
  readonly onMoveNlaStrip: (trackId: string, stripId: string, startFrame: number, endFrame: number) => void
  readonly onAddMarker: (frame: number) => void
  readonly onRemoveMarker: (frame: number) => void
  readonly onRenameMarker: (frame: number, name: string) => void
  readonly onCompositorChange: (graph: StageCompositor) => void
  readonly onOpenExportDialog: () => void
  readonly onCloseExportDialog: () => void
  /** 导出：设置先写进文档，再走现有导出逻辑。 */
  readonly onExportSettings: (settings: ExportDraftSettings) => void
}

/** 关节中文名：与旧检查器一致。 */
export const JOINT_LABELS: readonly string[] = [
  'head', 'neck', 'chest', 'spine', 'hips',
  'shoulderL', 'elbowL', 'wristL', 'shoulderR', 'elbowR', 'wristR',
  'hipL', 'kneeL', 'ankleL', 'hipR', 'kneeR', 'ankleR',
]

/** 空态占位。 */
function placeholder(title: string, detail: string): ReactNode {
  return createElement('div', { className: styles.placeholder },
    createElement('div', { className: styles.placeholderTitle }, title),
    createElement('div', null, detail))
}

/** 播放条：播放/暂停、逐帧、回开头、循环与插帧。 */
function transport(ctx: EditorContext): ReactNode {
  return createElement('div', { className: styles.timelineTransport },
    createElement(Playhead, {
      frame: ctx.frame,
      fps: ctx.fps,
      playing: ctx.playing,
      loop: ctx.shot?.timeline.loopPlayback ?? false,
      maxFrame: ctx.totalFrames,
      onSeek: ctx.onFrame,
      onPlay: ctx.onPlay,
      onLoop: ctx.onLoopPlayback,
    }),
    createElement('button', { type: 'button', className: styles.iconButton, title: '插入关键帧 (I)', onClick: ctx.onKeyframe }, '◆ 插帧'),
  )
}

/** 时间轴类编辑器：播放条 + 编辑器本体。 */
function withTransport(ctx: EditorContext, body: ReactNode): ReactNode {
  return createElement('div', { className: styles.timelineEditor }, transport(ctx), body)
}

/** 3D 视口：真实 ViewportEditor。 */
function viewportEditor(ctx: EditorContext): ReactNode {
  if (!ctx.shot) return placeholder('3D 视图', '打开或新建 3D 场景后显示场景。')
  return createElement('div', { className: styles.viewportEditorWrap },
    viewportLayoutBar(ctx),
    viewportPlaceBar(ctx),
    createElement(ViewportEditor, {
      shot: ctx.shot,
      frame: ctx.frame,
      selectedIds: new Set(ctx.selectedId ? [ctx.selectedId] : []),
      shading: ctx.shading,
      gizmoMode: ctx.gizmoMode,
      gizmoSpace: ctx.gizmoSpace,
      layout: ctx.viewportLayout ?? 'single',
      ...(ctx.locale === undefined ? {} : { locale: ctx.locale }),
      ...(ctx.shot.reference ? { reference: ctx.shot.reference } : {}),
      onTransform: ctx.onTransform,
      onSelectionChange: ctx.onSelectionChange,
      onShadingChange: ctx.onShadingChange,
      onGizmoModeChange: ctx.onGizmoModeChange,
      onFrame: ctx.onFrame,
    }))
}

/** 3D 视口里可直接放置的内置几何体（顺序即按钮顺序）。 */
const STAGE_PRIMITIVES: readonly { readonly id: StagePrimitive; readonly label: string }[] = [
  { id: 'box', label: '立方体' },
  { id: 'sphere', label: '球体' },
  { id: 'cylinder', label: '圆柱体' },
  { id: 'cone', label: '圆锥体' },
  { id: 'plane', label: '平面' },
]

/** 3D 视口放置 / 导入工具条：添加人形、各基础几何体与导入模型。 */
function viewportPlaceBar(ctx: EditorContext): ReactNode {
  if (!ctx.shot) return null
  return createElement('div', {
    className: styles.viewportPlaceBar,
    role: 'group',
    'aria-label': '放置与导入',
    'data-testid': 'director-viewport-place-bar',
  },
  createElement('span', { className: styles.viewportLayoutLabel }, '放置'),
  createElement('button', {
    type: 'button',
    className: styles.viewportLayoutButton,
    'data-testid': 'director-place-humanoid',
    onClick: () => ctx.onAddActor?.('humanoid'),
  }, '+ 人形'),
  STAGE_PRIMITIVES.map(item => createElement('button', {
    key: item.id,
    type: 'button',
    className: styles.viewportLayoutButton,
    'data-testid': `director-place-${item.id}`,
    onClick: () => ctx.onAddActor?.('primitive', item.id),
  }, `+ ${item.label}`)),
  createElement('span', { className: styles.viewportPlaceSep }),
  createElement('button', {
    type: 'button',
    className: styles.viewportLayoutButton,
    'data-testid': 'director-import-model',
    onClick: () => ctx.onImportModel?.(),
  }, '导入模型…'),
  )
}

/** 3D 视口布局切换下拉（单视图 / 双视图 / 四视图）。 */
function viewportLayoutBar(ctx: EditorContext): ReactNode {
  const current = ctx.viewportLayout ?? 'single'
  if (!ctx.shot) return null
  return createElement('div', {
    className: styles.viewportLayoutBar,
    role: 'group',
    'aria-label': '视图布局',
    'data-testid': 'director-viewport-layout-bar',
  },
  createElement('span', { className: styles.viewportLayoutLabel }, '视图布局'),
  VIEWPORT_LAYOUTS.map(item => createElement('button', {
    key: item.id,
    type: 'button',
    className: `${styles.viewportLayoutButton} ${current === item.id ? styles.viewportLayoutButtonActive : ''}`,
    'aria-pressed': current === item.id,
    'data-testid': `director-layout-${item.id}`,
    onClick: () => ctx.onViewportLayoutChange?.(item.id),
  }, item.labelZh)),
  )
}

/** 大纲：镜头/角色树 + 镜头操作。 */
function outlinerEditor(ctx: EditorContext): ReactNode {
  if (!ctx.document || !ctx.shot) return placeholder('大纲', '没有打开的 3D 场景。')
  const nodes: TreeNode[] = [
    ...ctx.document.shots.map(shot => ({
      id: `shot:${shot.id}`,
      label: shot.id === ctx.document?.activeShotId ? `● ${shot.name}` : shot.name,
      children: shot.id === ctx.shot?.id
        ? shot.actors.map(actor => ({ id: `actor:${actor.id}`, label: `${actor.hidden ? '◌' : '◆'} ${actor.name}` }))
        : [],
    })),
    { id: 'camera', label: '相机' },
  ]
  const expanded = new Set<string>(nodes.map(node => node.id))
  const selected = new Set<string>(ctx.selectedId ? [`actor:${ctx.selectedId}`] : [`shot:${ctx.shot.id}`])
  return createElement('div', { className: styles.outlinerStage },
    createElement(TreeList, {
      nodes,
      expanded,
      selected,
      onToggleExpand: () => undefined,
      onSelect: (id: string) => {
        if (id.startsWith('actor:')) ctx.onSelect(id.slice('actor:'.length))
        else if (id.startsWith('shot:')) ctx.onSwitchShot(id.slice('shot:'.length))
      },
    }),
    createElement('div', { className: styles.shotFooter },
      createElement('button', { type: 'button', className: styles.button, onClick: () => ctx.onShotOp('add') }, '+ 镜头'),
      createElement('button', { type: 'button', className: styles.button, onClick: () => ctx.onShotOp('duplicate') }, '复制'),
      createElement('button', { type: 'button', className: styles.button, onClick: () => ctx.onShotOp('delete') }, '删除'),
    ),
  )
}

/** 属性检查器：对象变换/关节、相机、灯光、时间轴与渲染输出。 */
function propertiesEditor(ctx: EditorContext): ReactNode {
  if (!ctx.shot) return placeholder('属性', '没有打开的 3D 场景。')
  const shot = ctx.shot
  const actor = shot.actors.find(item => item.id === ctx.selectedId)
  const row = (label: string, control: ReactNode): ReactNode =>
    createElement('div', { key: label, className: styles.propsRow }, createElement('span', null, label), control)
  const panel = (id: string, title: string, ...body: ReactNode[]): ReactNode =>
    createElement(PanelBlock, { id, title, open: ctx.openPanels.includes(id), onToggle: ctx.onTogglePanel }, ...body)
  const jointRows: ReactNode[] = actor?.kind === 'humanoid'
    ? JOINT_LABELS.flatMap(joint => ([0, 1, 2] as const).map(axis =>
      row(`${joint}${['X', 'Y', 'Z'][axis]}`, createElement(Slider, {
        value: actor.pose?.joints[joint]?.[axis] ?? 0,
        min: -Math.PI,
        max: Math.PI,
        step: 0.01,
        onChange: (value: number) => ctx.onJoint(actor.id, joint, axis, value),
      }))))
    : []

  return createElement('div', { className: styles.propsBody },
    actor
      ? panel('obj', `对象 · ${actor.name}`,
        row('位置 X', createElement(DragNumberField, { value: actor.position[0], step: 0.1, onChange: (value: number) => ctx.onActorTransform(actor.id, { position: [value, actor.position[1], actor.position[2]] }) })),
        row('位置 Y', createElement(DragNumberField, { value: actor.position[1], step: 0.1, onChange: (value: number) => ctx.onActorTransform(actor.id, { position: [actor.position[0], value, actor.position[2]] }) })),
        row('位置 Z', createElement(DragNumberField, { value: actor.position[2], step: 0.1, onChange: (value: number) => ctx.onActorTransform(actor.id, { position: [actor.position[0], actor.position[1], value] }) })),
        row('缩放', createElement(DragNumberField, { value: actor.scale[0], min: 0.1, max: 10, step: 0.05, onChange: (value: number) => ctx.onActorTransform(actor.id, { scale: [value, value, value] }) })),
        ...jointRows,
      )
      : panel('cam', '相机',
        row('焦距', createElement(DragNumberField, { value: shot.camera.focalLength, min: 18, max: 120, step: 1, unit: 'mm', onChange: (value: number) => ctx.onCamera({ focalLength: value }) })),
        row('画幅', createElement(Select, {
          value: shot.camera.aspectRatio,
          options: ['16:9', '9:16', '4:3', '1:1', '21:9'].map(value => ({ value, label: value })),
          onChange: (value: string) => ctx.onCamera({ aspectRatio: value }),
        })),
        row('机位 X', createElement(DragNumberField, { value: shot.camera.position[0], step: 0.1, onChange: (value: number) => ctx.onCamera({ position: [value, shot.camera.position[1], shot.camera.position[2]] }) })),
        row('机位 Y', createElement(DragNumberField, { value: shot.camera.position[1], step: 0.1, onChange: (value: number) => ctx.onCamera({ position: [shot.camera.position[0], value, shot.camera.position[2]] }) })),
        row('机位 Z', createElement(DragNumberField, { value: shot.camera.position[2], step: 0.1, onChange: (value: number) => ctx.onCamera({ position: [shot.camera.position[0], shot.camera.position[1], value] }) })),
      ),
    panel('light', '灯光',
      row('环境光', createElement(Slider, { value: shot.lighting.ambientIntensity, min: 0, max: 3, onChange: (value: number) => ctx.onLighting({ ambientIntensity: value }) })),
      row('主光', createElement(Slider, { value: shot.lighting.keyIntensity, min: 0, max: 6, onChange: (value: number) => ctx.onLighting({ keyIntensity: value }) })),
      row('辅光', createElement(Slider, { value: shot.lighting.fillIntensity, min: 0, max: 4, onChange: (value: number) => ctx.onLighting({ fillIntensity: value }) })),
      row('主光方位', createElement(Slider, { value: shot.lighting.keyAzimuth, min: -180, max: 180, step: 1, onChange: (value: number) => ctx.onLighting({ keyAzimuth: value }) })),
      row('主光仰角', createElement(Slider, { value: shot.lighting.keyElevation, min: 5, max: 85, step: 1, onChange: (value: number) => ctx.onLighting({ keyElevation: value }) })),
      row('曝光', createElement(Slider, { value: shot.lighting.exposure, min: 0.25, max: 1.75, onChange: (value: number) => ctx.onLighting({ exposure: value }) })),
    ),
    panel('time', '时间轴',
      row('帧率', createElement(DragNumberField, { value: shot.timeline.fps, min: 1, max: 120, step: 1, unit: 'fps', onChange: (value: number) => ctx.onTimeline({ fps: Math.round(value) }) })),
      row('时长', createElement(DragNumberField, { value: shot.timeline.durationSeconds, min: 1, max: 600, step: 1, unit: 's', onChange: (value: number) => ctx.onTimeline({ durationSeconds: Math.round(value) }) })),
      row('循环播放', createElement(Toggle, { checked: shot.timeline.loopPlayback, onChange: (checked: boolean) => ctx.onLoopPlayback(checked) })),
    ),
    panel('render', '渲染输出',
      row('分辨率', createElement(Select, {
        value: ctx.document?.renderSettings?.resolution.preset ?? '1920x1080',
        options: ['1280x720', '1920x1080', '2560x1440', '3840x2160', '1080x1920', 'custom'].map(value => ({ value, label: value })),
        onChange: (value: string) => ctx.onRenderSettings({
          resolution: { preset: value as NonNullable<StageDocument['renderSettings']>['resolution']['preset'], width: Number(value.split('x')[0]) || 1920, height: Number(value.split('x')[1]) || 1080 },
        }),
      })),
      row('帧率', createElement(DragNumberField, { value: ctx.document?.renderSettings?.fps ?? shot.timeline.fps, min: 1, max: 120, step: 1, unit: 'fps', onChange: (value: number) => ctx.onRenderSettings({ fps: Math.round(value) }) })),
      row('编码', createElement(Select, {
        value: ctx.document?.renderSettings?.codec ?? 'h264',
        options: [{ value: 'h264', label: 'H.264' }, { value: 'h265', label: 'H.265' }, { value: 'vp9', label: 'VP9' }, { value: 'av1', label: 'AV1' }, { value: 'prores', label: 'ProRes' }],
        onChange: (value: string) => ctx.onRenderSettings({ codec: value as NonNullable<StageDocument['renderSettings']>['codec'] }),
      })),
      row('封装', createElement(Select, {
        value: ctx.document?.renderSettings?.container ?? 'mp4',
        options: [{ value: 'mp4', label: 'MP4' }, { value: 'webm', label: 'WebM' }, { value: 'mov', label: 'MOV' }],
        onChange: (value: string) => ctx.onRenderSettings({ container: value as NonNullable<StageDocument['renderSettings']>['container'] }),
      })),
      row('码率', createElement(DragNumberField, { value: ctx.document?.renderSettings?.bitrateKbps ?? 30000, min: 500, max: 200000, step: 500, unit: 'kbps', onChange: (value: number) => ctx.onRenderSettings({ bitrateKbps: Math.round(value) }) })),
    ),
  )
}

/** Dope Sheet 的行：相机轨 + 每个角色轨。 */
function dopeRows(shot: StageShot): DopeSheetRow[] {
  return [
    { objectId: 'camera', label: '相机', keys: shot.cameraTrack.map(key => ({ frame: key.frame })) },
    ...shot.actors.map(actor => ({
      objectId: actor.id,
      label: actor.name,
      keys: (shot.actorTracks[actor.id] ?? []).map(key => ({ frame: key.frame })),
    })),
  ]
}

function dopeSheetEditor(ctx: EditorContext): ReactNode {
  if (!ctx.shot) return placeholder('Dope Sheet', '没有打开的 3D 场景。')
  return withTransport(ctx, createElement(DopeSheet, {
    rows: dopeRows(ctx.shot),
    frame: ctx.frame,
    fps: ctx.fps,
    maxFrame: ctx.totalFrames,
    onSeek: ctx.onFrame,
    onMoveKeyframe: ctx.onMoveKeyframe,
  }))
}

/**
 * 曲线来源：v2 动画里的全部 F-Curve；没有 v2 动画时从镜头关键帧轨派生只读曲线。
 */
function curvesOf(document: StageDocument | null, shot: StageShot | null): EditorCurve[] {
  const actions = document?.animation?.actions
  if (actions) {
    const curves = Object.entries(actions).flatMap(([actionId, action]) =>
      action.fcurves.map(curve => ({ ...curve, actionId })))
    if (curves.length > 0) return curves
  }
  if (!shot) return []
  const derived: EditorCurve[] = []
  if (shot.cameraTrack.length > 0) {
    derived.push({
      dataPath: 'camera.location',
      keypoints: shot.cameraTrack.map(key => ({ frame: key.frame, value: key.position[1], interpolation: fromStageInterpolation(key.interpolation) })),
      extrapolation: 'constant',
    })
  }
  for (const actor of shot.actors) {
    const track = shot.actorTracks[actor.id] ?? []
    if (track.length === 0) continue
    derived.push({
      dataPath: `pose.bones.${actor.id}.location`,
      keypoints: track.map(key => ({ frame: key.frame, value: key.position[1], interpolation: fromStageInterpolation(key.interpolation) })),
      extrapolation: 'constant',
    })
  }
  return derived
}

function curveEditor(ctx: EditorContext): ReactNode {
  const curves = curvesOf(ctx.document, ctx.shot)
  const editable = ctx.document?.animation !== undefined
  return withTransport(ctx, createElement(CurveEditor, {
    curves,
    frame: ctx.frame,
    maxFrame: ctx.totalFrames,
    onSeek: ctx.onFrame,
    ...(editable ? { onSubmitKeypoint: ctx.onSubmitKeypoint } : {}),
  }))
}

function sequencerEditor(ctx: EditorContext): ReactNode {
  const strips = ctx.document?.sequencer?.strips ?? []
  return withTransport(ctx, createElement(SequencerEditor, {
    strips,
    frame: ctx.frame,
    maxFrame: ctx.totalFrames,
    onSeek: ctx.onFrame,
    onChangeStrip: ctx.onChangeStrip,
  }))
}

function nlaEditor(ctx: EditorContext): ReactNode {
  const tracks = ctx.document?.animation?.nlaTracks ?? []
  return withTransport(ctx, createElement(NlaEditor, {
    tracks,
    frame: ctx.frame,
    onSeek: ctx.onFrame,
    onToggleMute: ctx.onToggleNlaMute,
    onToggleSolo: ctx.onToggleNlaSolo,
    onMoveStrip: ctx.onMoveNlaStrip,
  }))
}

function markerEditor(ctx: EditorContext): ReactNode {
  const markers = ctx.document?.animation?.markers ?? []
  return withTransport(ctx, createElement(MarkerEditor, {
    markers,
    frame: ctx.frame,
    onSeek: ctx.onFrame,
    onAddMarker: ctx.onAddMarker,
    onRemoveMarker: ctx.onRemoveMarker,
    onRenameMarker: ctx.onRenameMarker,
  }))
}

function compositorEditor(ctx: EditorContext): ReactNode {
  return createElement('div', { className: styles.editorBody },
    createElement(NodeEditor, {
      graph: ctx.document?.compositor ?? { nodes: [], links: [] },
      onChange: ctx.onCompositorChange,
      onSave: ctx.onCompositorChange,
      onReload: ctx.onCompositorChange,
    }))
}

/** 渲染设置与导出设置：文档缺省时用契约默认值。 */
function renderSettingsOf(document: StageDocument | null): { render: StageRenderSettings; exportSettings: StageExportSettings } {
  const render = document?.renderSettings ?? DEFAULT_RENDER_SETTINGS
  const exportSettings = document?.exportSettings ?? { ...DEFAULT_EXPORT_SETTINGS, resolution: render.resolution, fps: render.fps }
  return { render, exportSettings }
}

function renderEditorView(ctx: EditorContext): ReactNode {
  const { render, exportSettings } = renderSettingsOf(ctx.document)
  return createElement('div', { className: styles.editorBody },
    createElement(RenderWorkspace, {
      render,
      exportSettings,
      timelineFrames: ctx.totalFrames,
      busy: ctx.busy === 'export',
      ...(ctx.renderProgress ? { progress: ctx.renderProgress } : {}),
      ...(ctx.error ? { message: ctx.error } : {}),
      ...(ctx.document?.title ? { title: ctx.document.title } : {}),
      ...(ctx.shot?.name ? { shotName: ctx.shot.name } : {}),
      onExport: ctx.onExportSettings,
      onOpenSettings: ctx.onOpenExportDialog,
    }),
    ctx.exportOpen
      ? createElement(ExportDialog, {
        render,
        exportSettings,
        timelineFrames: ctx.totalFrames,
        ...(ctx.document?.title ? { title: ctx.document.title } : {}),
        ...(ctx.shot?.name ? { shotName: ctx.shot.name } : {}),
        onConfirm: ctx.onExportSettings,
        onCancel: ctx.onCloseExportDialog,
      })
      : null,
  )
}

function referenceEditor(ctx: EditorContext): ReactNode {
  if (!ctx.shot) return placeholder('参考素材', '没有打开的 3D 场景。')
  const reference = ctx.shot.reference
  return createElement('div', { className: styles.propsBody },
    createElement(PanelBlock, { id: 'ref', title: '参考素材叠加', open: true, onToggle: () => ctx.onTogglePanel('ref') },
      createElement('div', { className: styles.propsRow },
        createElement('span', null, '显示'),
        createElement(Toggle, { checked: reference?.visible ?? false, onChange: (checked: boolean) => ctx.onReference(reference ? { ...reference, visible: checked } : null) }),
      ),
      reference
        ? createElement('div', { className: styles.propsRow },
          createElement('span', null, '不透明度'),
          createElement(Slider, { value: reference.opacity, min: 0.1, max: 1, onChange: (value: number) => ctx.onReference({ ...reference, opacity: value }) }),
        )
        : createElement('div', { className: styles.propsRow }, createElement('span', null, '尚未设置参考素材')),
      createElement('div', { className: styles.propsRow },
        createElement('span', null, '清除'),
        createElement('button', { type: 'button', className: styles.button, onClick: () => ctx.onReference(null) }, '清除参考'),
      ),
    ),
  )
}

function renderEditor(ctx: EditorContext, kind: EditorKind, renderTracking: () => ReactNode): ReactNode {
  switch (kind) {
    case 'viewport': return viewportEditor(ctx)
    case 'outliner': return outlinerEditor(ctx)
    case 'properties': return propertiesEditor(ctx)
    case 'dope-sheet': return dopeSheetEditor(ctx)
    case 'curve-editor': return curveEditor(ctx)
    case 'sequencer': return sequencerEditor(ctx)
    case 'nla': return nlaEditor(ctx)
    case 'markers': return markerEditor(ctx)
    case 'tracking': return ctx.document ? renderTracking() : placeholder('跟踪/重建', '打开 3D 场景后导入视频。')
    case 'compositor': return compositorEditor(ctx)
    case 'render': return renderEditorView(ctx)
    case 'reference': return referenceEditor(ctx)
    default: return placeholder(kind, '')
  }
}

/** 渲染一个区域的内容。 */
export function renderEditorContent(ctx: EditorContext, kind: EditorKind, renderTracking: () => ReactNode): ReactNode {
  return renderEditor(ctx, kind, renderTracking)
}



