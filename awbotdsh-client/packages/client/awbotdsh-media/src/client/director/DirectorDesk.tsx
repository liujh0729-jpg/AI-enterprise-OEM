/**
 * 3D 导演台（Blender 式多编辑器工作台）。
 *
 * 分层：本组件持有会话与界面状态，文档编辑全部走 `src/stage/domain` 的纯函数，
 * 网络请求在 `../api/stage`，逐帧导出在 `../stage/stage-render`。
 * 界面由 `blender-ui` 组件库拼装：顶栏菜单、工作区页签、可拆分的区域树、状态栏。
 */

import { createElement, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { StageActor, StageAnimation, StageDocument, StageFCurveKeypoint, StageMarker, StageShot, StageStrip } from '../../contract/stage.ts'
import type { AssetId } from '../../contract/ids.ts'
import { activeShot } from '../stage/domain/shots.ts'
import { addShotWithDefaults, deleteShot, duplicateShot } from '../stage/domain/shots.ts'
import { STAGE_DEFAULTS, stageDefaultsOf, withStageDefaults, type StageDefaults } from '../stage/domain/defaults.ts'
import { createSession, edit, flushHistory, redo, undo, type EditSession } from '../stage/domain/edit-session.ts'
import { sampleCamera } from '../stage/domain/sampling.ts'
import { captureActorKeyframe, captureCameraKeyframe, moveKeyframe, switchShotPersisting, type KeyframeRef } from '../stage/domain/keyframes.ts'
import { DEFAULT_ANIMATION } from '../stage/domain/normalize.ts'
import { addActor, updateActor } from '../stage/domain/scene.ts'
import { renderStage, encoderFamilies } from '../stage/stage-render.ts'
import {
  blobToBase64, createStage, fetchBlenderStatus, fetchStage, fetchStageList, importBlend, saveStage, uploadStageExport,
  type StageSummary,
} from '../api/stage.ts'
import { fetchState } from '../api/state.ts'
import {
  AreaTree, ContextMenu, EditorFrame, MenuBar, OperatorSearch, StatusBar, ThemeRoot, ToastStack,
  type AreaNode, type MenuDefinition, type OperatorDefinition, type ToastItem,
} from '../blender-ui/index.ts'
import { EDITOR_TYPES, WORKSPACES, editorOf, workspaceLayout, type EditorKind } from './workspaces.ts'
import { renderEditorContent, type EditorContext } from './editors.ts'
import { TrackingWorkspace } from './tracking-workspace/index.ts'
import type { GizmoMode, GizmoSpace, ShadingMode, ViewportTransform } from './viewport/index.ts'
import type { ExportDraftSettings, RenderProgress } from './render/index.ts'
import styles from './desk.module.css'
import type { AiAgentToggleInjected } from '../ai-agent-button.js'
import agentStyles from '../ai-agent.module.css'

export interface DirectorDeskProps {
  readonly locale: string
  readonly projectId: string
  readonly onBack: () => void
  /** 「AI Agent」按钮注入：放在页头动作组末尾。 */
  readonly aiAgent?: AiAgentToggleInjected
}

type Translate = (zh: string, en: string) => string

/** 布局记忆的本地存储键前缀。 */
const LAYOUT_KEY = 'director.workspaces.v1'

/** 读出记忆的工作区布局；解析失败时用默认。 */
function readSavedLayouts(): Record<string, AreaNode> {
  try {
    const raw = window.localStorage.getItem(LAYOUT_KEY)
    return raw ? (JSON.parse(raw) as Record<string, AreaNode>) : {}
  } catch {
    return {}
  }
}

/** 3D 导演台主组件。 */
export function DirectorDesk({ locale, projectId, onBack, aiAgent }: DirectorDeskProps): ReturnType<typeof createElement> {
  const L = useCallback<Translate>((zh, en) => (locale.toLowerCase().startsWith('zh') ? zh : en), [locale])
  const [projects, setProjects] = useState<StageSummary[]>([])
  const [session, setSession] = useState<EditSession | null>(null)
  const [stageId, setStageId] = useState('')
  const [frame, setFrame] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [autoKey, setAutoKey] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [blender, setBlender] = useState<{ available: boolean; version?: string } | null>(null)
  const [defaults, setDefaults] = useState<StageDefaults>(STAGE_DEFAULTS)
  const [workspaceId, setWorkspaceId] = useState('layout')
  const [layouts, setLayouts] = useState<Record<string, AreaNode>>(readSavedLayouts)
  const [overrides, setOverrides] = useState<Record<string, EditorKind>>({})
  const [openPanels, setOpenPanels] = useState<string[]>(['obj', 'cam'])
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [shading, setShading] = useState<ShadingMode>('solid')
  const [gizmoMode, setGizmoMode] = useState<GizmoMode>('translate')
  const [gizmoSpace, setGizmoSpace] = useState<GizmoSpace>('world')
  const [exportOpen, setExportOpen] = useState(false)
  const [renderProgress, setRenderProgress] = useState<RenderProgress | null>(null)
  /** 用户在跟踪工作区选的本地视频（blob URL）；重建立即用，素材登记留给素材库。 */
  const [pickedVideo, setPickedVideo] = useState<{ assetId: AssetId; url: string; fileName?: string } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const notify = useCallback((message: string): void => {
    setToasts(current => [...current, { id: `toast-${Date.now()}-${current.length}`, message, level: 'info' }])
  }, [])

  // 打开导演台时读设置初值；失败不阻塞打开，静默用契约默认。
  useEffect(() => {
    if (!projectId) return
    let cancelled = false
    fetchState()
      .then(state => { if (!cancelled) setDefaults(stageDefaultsOf(state.settings)) })
      .catch(() => { if (!cancelled) setDefaults(STAGE_DEFAULTS) })
    return () => { cancelled = true }
  }, [projectId])

  useEffect(() => {
    if (!projectId) return
    fetchBlenderStatus().then(setBlender).catch(() => { setBlender({ available: false }) })
    fetchStageList(projectId)
      .then(result => { setProjects(result.stages) })
      .catch((cause: unknown) => { setError(cause instanceof Error ? cause.message : String(cause)) })
  }, [projectId])

  // 播放：按帧率推进帧指针，到末尾按循环开关回绕或停止。
  useEffect(() => {
    if (!playing || !session) return undefined
    const shot = activeShot(session.document)
    const total = Math.round(shot.timeline.fps * shot.timeline.durationSeconds)
    const timer = setInterval(() => {
      setFrame(current => {
        if (current + 1 > total) {
          if (shot.timeline.loopPlayback) return 0
          setPlaying(false)
          return total
        }
        return current + 1
      })
    }, 1000 / shot.timeline.fps)
    return () => { clearInterval(timer) }
  }, [playing, session])

  const apply = useCallback((next: StageDocument) => {
    setSession(current => (current ? edit(current, next, Date.now()) : current))
  }, [])

  const open = useCallback(async (id: string) => {
    if (!projectId) return
    setBusy('open')
    setError('')
    try {
      const document = await fetchStage(projectId, id)
      setStageId(id)
      setSession(createSession(document))
      setFrame(0)
      setSelectedId('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy('')
    }
  }, [projectId])

  const create = useCallback(async () => {
    if (!projectId) return
    setBusy('create')
    setError('')
    try {
      const document = withStageDefaults(await createStage(projectId, L('未命名导演台', 'Untitled stage')), defaults)
      const summary = { id: document.id, title: document.title, updatedAt: document.updatedAt, shotCount: document.shots.length }
      setProjects(list => [summary, ...list])
      setStageId(document.id)
      setSession(createSession(document))
      setFrame(0)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy('')
    }
  }, [L, defaults, projectId])

  const save = useCallback(async () => {
    if (!session) return
    setBusy('save')
    setError('')
    try {
      const flushed = flushHistory(session)
      const document = await saveStage(flushed.document)
      setSession(createSession(document))
      notify(L('已保存', 'Saved'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy('')
    }
  }, [L, notify, session])

  const shotOp = useCallback((op: 'add' | 'duplicate' | 'delete') => {
    if (!session) return
    const document = session.document
    const result = op === 'add' ? addShotWithDefaults(document, defaults) : op === 'duplicate' ? duplicateShot(document, document.activeShotId) : deleteShot(document, document.activeShotId)
    if (result.ok) apply(result.document)
    else notify(result.reason === 'max-shots' ? L('每个导演台最多 30 个镜头', 'At most 30 shots') : L('至少保留一个镜头', 'Keep at least one shot'))
  }, [L, apply, defaults, notify, session])

  const switchTo = useCallback((id: string) => {
    setSession(current => (current ? { ...current, document: switchShotPersisting(current.document, id) } : current))
    setFrame(0)
    setSelectedId('')
  }, [])

  const addKeyframe = useCallback(() => {
    if (!session) return
    const shot = activeShot(session.document)
    const actor = selectedId ? shot.actors.find(item => item.id === selectedId) : undefined
    const next = actor
      ? captureActorKeyframe(shot, actor, frame)
      : captureCameraKeyframe(shot, frame, sampleCamera(shot.cameraTrack, frame, shot.camera))
    apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? next : item)) })
  }, [apply, frame, selectedId, session])

  const setTimeline = useCallback((patch: { fps?: number; durationSeconds?: number }) => {
    if (!session) return
    const shot = activeShot(session.document)
    const fps = Math.max(1, Math.round(patch.fps ?? shot.timeline.fps))
    const durationSeconds = Math.max(1, Math.round(patch.durationSeconds ?? shot.timeline.durationSeconds))
    const next = { ...shot, timeline: { ...shot.timeline, fps: fps as StageShot['timeline']['fps'], durationSeconds } }
    apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? next : item)) })
  }, [apply, session])

  const addModelActor = useCallback((name: string, url: string) => {
    if (!session) return
    const shot = activeShot(session.document)
    const actor: StageActor = {
      id: `model-${Date.now().toString(36)}`,
      name: name.replace(/\.[^.]+$/u, ''),
      kind: 'model',
      modelRef: { type: 'file', file: url },
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      color: '#ddd8cc',
    }
    apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? { ...item, actors: [...item.actors, actor] } : item)) })
    setSelectedId(actor.id)
  }, [apply, session])

  const importModel = useCallback((file: File) => {
    if (!session) return
    if (file.name.toLowerCase().endsWith('.blend')) {
      const path = window.prompt(L('.blend 文件的本机绝对路径：', 'Absolute local path of the .blend file:'), '')
      if (!path?.trim()) return
      setBusy('blend')
      const projectIdToUse = session.document.projectId
      importBlend(projectIdToUse, path.trim())
        .then(({ file: relative }) => { addModelActor(file.name, `/drama-media/${projectIdToUse}/${relative}`); notify(L('已从 .blend 导入', 'Imported from .blend')) })
        .catch((cause: unknown) => { setError(cause instanceof Error ? cause.message : String(cause)) })
        .finally(() => { setBusy('') })
      return
    }
    const url = URL.createObjectURL(file)
    addModelActor(file.name, url)
  }, [L, addModelActor, notify, session])

  const download = (blob: Blob, name: string): void => {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = name
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(link.href)
  }

  const exportVideo = useCallback(async (override?: ExportDraftSettings) => {
    if (!session) return
    setBusy('export')
    setError('')
    setPlaying(false)
    setRenderProgress(null)
    try {
      const settings = override?.render ?? session.document.renderSettings
      const result = await renderStage(session.document, {
        onProgress: (done, total) => {
          setRenderProgress({ done, total })
          notify(L(`导出中 ${done}/${total}`, `Exporting ${done}/${total}`))
        },
        ...(settings ? {
          width: settings.resolution.width,
          height: settings.resolution.height,
          fps: settings.fps,
          frameStart: settings.frameStart,
          frameEnd: settings.frameEnd,
          container: settings.container,
          codecs: encoderFamilies(settings.codec),
          bitrateKbps: settings.bitrateKbps,
          onCodecFallback: (requested, actual) => {
            notify(L(
              `所选编码 ${requested.join('/')} 不可用，已改用 ${actual} 编码`,
              `Chosen codec ${requested.join('/')} unavailable; encoded with ${actual} instead`,
            ))
          },
        } : {}),
      })
      const extension = result.mime === 'video/mp4' ? 'mp4'
        : result.mime === 'video/webm' ? 'webm'
          : result.mime === 'video/quicktime' ? 'mov' : 'zip'
      download(result.blob, `${session.document.title}-${stageId}.${extension}`)
      const shot = activeShot(session.document)
      const uploaded = await uploadStageExport({
        projectId: session.document.projectId,
        stageId,
        shotId: shot.id,
        mime: result.mime,
        base64: await blobToBase64(result.blob),
        frames: result.frames,
        fps: settings?.fps ?? shot.timeline.fps,
        codec: result.codec,
      }).catch(() => null)
      notify(uploaded
        ? (result.degraded ?? L(`导出完成，已登记白模素材：${uploaded.file}`, `Export complete, registered as white-model asset: ${uploaded.file}`))
        : (result.degraded ?? L('导出完成（登记素材失败，文件已下载）', 'Export complete (asset registration failed; file downloaded)')))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy('')
      setRenderProgress(null)
    }
  }, [L, notify, session, stageId])

  // 布局：当前工作区的区域树；改尺寸时写回记忆。
  const layout = layouts[workspaceId] ?? workspaceLayout(workspaceId)
  const setLayout = useCallback((node: AreaNode) => {
    setLayouts(current => {
      const next = { ...current, [workspaceId]: node }
      try { window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(next)) } catch { /* 存储满时只保留内存态 */ }
      return next
    })
  }, [workspaceId])

  const shot = session ? activeShot(session.document) : null
  const fps = shot?.timeline.fps ?? 24
  const totalFrames = shot ? Math.round(shot.timeline.fps * shot.timeline.durationSeconds) : 0

  /** 写回活动镜头（不动 v2 顶层字段）。 */
  const applyShot = useCallback((next: StageShot) => {
    setSession(current => (current ? edit(current, {
      ...current.document,
      shots: current.document.shots.map(item => (item.id === next.id ? next : item)),
    }, Date.now()) : current))
  }, [])

  /** 写回 v2 动画：读当前值、补默认、只替换改动的部分。 */
  const applyAnimation = useCallback((update: (animation: StageAnimation) => StageAnimation) => {
    setSession(current => {
      if (!current) return current
      const animation = update(current.document.animation ?? DEFAULT_ANIMATION)
      return edit(current, { ...current.document, animation }, Date.now())
    })
  }, [])

  const moveShotKeyframe = useCallback((objectId: string, _dataPath: string | undefined, fromFrame: number, toFrame: number) => {
    if (!session || !shot) return
    const ref: KeyframeRef = objectId === 'camera' ? { kind: 'camera', frame: fromFrame } : { kind: 'actor', trackId: objectId, frame: fromFrame }
    applyShot(moveKeyframe(shot, ref, toFrame))
  }, [applyShot, session, shot])

  const submitKeypoint = useCallback((actionId: string | undefined, dataPath: string, index: number | undefined, keypoint: StageFCurveKeypoint) => {
    applyAnimation(animation => {
      if (actionId === undefined) return animation
      const action = animation.actions[actionId]
      if (!action) return animation
      return {
        ...animation,
        actions: {
          ...animation.actions,
          [actionId]: {
            ...action,
            fcurves: action.fcurves.map(curve => {
              if (curve.dataPath !== dataPath || curve.index !== index) return curve
              const exists = curve.keypoints.some(key => key.frame === keypoint.frame)
              const keypoints = exists
                ? curve.keypoints.map(key => (key.frame === keypoint.frame ? keypoint : key))
                : [...curve.keypoints, keypoint].sort((a, b) => a.frame - b.frame)
              return { ...curve, keypoints }
            }),
          },
        },
      }
    })
  }, [applyAnimation])

  const changeStrip = useCallback((strip: StageStrip) => {
    setSession(current => (current ? edit(current, {
      ...current.document,
      sequencer: { strips: (current.document.sequencer?.strips ?? []).map(item => (item.id === strip.id ? strip : item)) },
    }, Date.now()) : current))
  }, [])

  const toggleNla = useCallback((trackId: string, field: 'muted' | 'solo') => {
    applyAnimation(animation => ({
      ...animation,
      nlaTracks: animation.nlaTracks.map(track => (track.id === trackId ? { ...track, [field]: !track[field] } : track)),
    }))
  }, [applyAnimation])

  const moveNlaStrip = useCallback((trackId: string, stripId: string, startFrame: number, endFrame: number) => {
    applyAnimation(animation => ({
      ...animation,
      nlaTracks: animation.nlaTracks.map(track => (track.id === trackId
        ? { ...track, strips: track.strips.map(strip => (strip.id === stripId ? { ...strip, startFrame, endFrame } : strip)) }
        : track)),
    }))
  }, [applyAnimation])

  const addMarker = useCallback((frame: number) => {
    applyAnimation(animation => ({
      ...animation,
      markers: [...animation.markers.filter(marker => marker.frame !== frame), { frame, name: `标记 ${frame}` } satisfies StageMarker],
    }))
  }, [applyAnimation])

  const removeMarker = useCallback((frame: number) => {
    applyAnimation(animation => ({ ...animation, markers: animation.markers.filter(marker => marker.frame !== frame) }))
  }, [applyAnimation])

  const renameMarker = useCallback((frame: number, name: string) => {
    applyAnimation(animation => ({ ...animation, markers: animation.markers.map(marker => (marker.frame === frame ? { ...marker, name } : marker)) }))
  }, [applyAnimation])

  const changeCompositor = useCallback((graph: NonNullable<StageDocument['compositor']>) => {
    setSession(current => (current ? edit(current, { ...current.document, compositor: graph }, Date.now()) : current))
  }, [])

  /** 导出对话框确认：设置先写进文档，再用这份设置导出。 */
  const exportWithSettings = useCallback((settings: ExportDraftSettings) => {
    setSession(current => (current ? edit(current, { ...current.document, renderSettings: settings.render, exportSettings: settings.exportSettings }, Date.now()) : current))
    setExportOpen(false)
    void exportVideo(settings)
  }, [exportVideo])

  /** 视口拖拽变换 → updateActor（位置/旋转/缩放一起写）。 */
  const transformActor = useCallback((actorId: string, transform: ViewportTransform) => {
    if (session) apply(updateActor(session.document, actorId, {
      position: transform.position as StageActor['position'],
      rotation: transform.rotation as StageActor['rotation'],
      scale: transform.scale as StageActor['scale'],
    }))
  }, [apply, session])

  const editorContext: EditorContext = useMemo(() => ({
    document: session?.document ?? null,
    shot,
    frame,
    selectedId,
    playing,
    fps,
    totalFrames,
    busy,
    error,
    toast: '',
    blenderAvailable: blender?.available ?? null,
    openPanels,
    onTogglePanel: (id: string) => setOpenPanels(current => (current.includes(id) ? current.filter(item => item !== id) : [...current, id])),
    onFrame: setFrame,
    onPlay: setPlaying,
    onSelect: setSelectedId,
    onShotOp: shotOp,
    onSwitchShot: switchTo,
    onRenameShot: (id: string, name: string) => {
      if (!session) return
      apply({ ...session.document, shots: session.document.shots.map(item => (item.id === id ? { ...item, name } : item)) })
    },
    onActorTransform: (actorId: string, patch: Partial<Pick<StageActor, 'position' | 'rotation' | 'scale' | 'color'>>) => {
      if (session) apply(updateActor(session.document, actorId, patch))
    },
    onJoint: (actorId: string, joint: string, axis: 0 | 1 | 2, value: number) => {
      if (!session) return
      const actor = activeShot(session.document).actors.find(item => item.id === actorId)
      if (!actor?.pose) return
      const current = actor.pose.joints[joint] ?? [0, 0, 0]
      const joints = { ...actor.pose.joints, [joint]: [axis === 0 ? value : current[0], axis === 1 ? value : current[1], axis === 2 ? value : current[2]] as const }
      if (session) apply(updateActor(session.document, actorId, { pose: { ...actor.pose, joints } }))
    },
    onCamera: (patch: Partial<StageShot['camera']>) => {
      if (!session || !shot) return
      const next = { ...shot, camera: { ...shot.camera, ...patch } }
      apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? next : item)) })
    },
    onLighting: (patch: Partial<StageShot['lighting']>) => {
      if (!session || !shot) return
      const next = { ...shot, lighting: { ...shot.lighting, ...patch } }
      apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? next : item)) })
    },
    onTimeline: setTimeline,
    onKeyframe: addKeyframe,
    onRenderSettings: (patch: Partial<NonNullable<StageDocument['renderSettings']>>) => {
      if (!session) return
      const base = session.document.renderSettings ?? {
        resolution: { preset: '1920x1080', width: 1920, height: 1080 },
        fps: 24, codec: 'h264', container: 'mp4', bitrateKbps: 30000,
        frameStart: 0, frameEnd: totalFrames, whiteModelLevels: ['basic'],
        includeBlendProject: false, includePrompt: false, includeSourceModel: false,
        fileNamePattern: '{title}-{shot}', outputDir: 'render',
      }
      apply({ ...session.document, renderSettings: { ...base, ...patch } })
    },
    onReference: (reference: StageShot['reference'] | null) => {
      if (!session || !shot) return
      const next = { ...shot, ...(reference ? { reference } : {}) }
      if (!reference) delete (next as { reference?: unknown }).reference
      apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? next : item)) })
    },
    onOpenSearch: () => setSearchOpen(true),
    shading,
    gizmoMode,
    gizmoSpace,
    exportOpen,
    renderProgress,
    onLoopPlayback: (loop: boolean) => {
      if (!session || !shot) return
      const next = { ...shot, timeline: { ...shot.timeline, loopPlayback: loop } }
      apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? next : item)) })
    },
    onSelectionChange: (ids: readonly string[]) => setSelectedId(ids[0] ?? ''),
    onShadingChange: setShading,
    onGizmoModeChange: setGizmoMode,
    onGizmoSpaceChange: setGizmoSpace,
    onTransform: transformActor,
    onMoveKeyframe: moveShotKeyframe,
    onSubmitKeypoint: submitKeypoint,
    onChangeStrip: changeStrip,
    onToggleNlaMute: (trackId: string) => toggleNla(trackId, 'muted'),
    onToggleNlaSolo: (trackId: string) => toggleNla(trackId, 'solo'),
    onMoveNlaStrip: moveNlaStrip,
    onAddMarker: addMarker,
    onRemoveMarker: removeMarker,
    onRenameMarker: renameMarker,
    onCompositorChange: changeCompositor,
    onOpenExportDialog: () => setExportOpen(true),
    onCloseExportDialog: () => setExportOpen(false),
    onExportSettings: exportWithSettings,
  }), [session, shot, frame, selectedId, playing, fps, totalFrames, busy, error, blender, openPanels, shotOp, switchTo, setTimeline, addKeyframe, apply, shading, gizmoMode, gizmoSpace, exportOpen, renderProgress, transformActor, moveShotKeyframe, submitKeypoint, changeStrip, toggleNla, moveNlaStrip, addMarker, removeMarker, renameMarker, changeCompositor, exportWithSettings])

  const operators: OperatorDefinition[] = useMemo(() => [
    { id: 'shot.add', label: '新建镜头', category: '镜头', run: () => shotOp('add') },
    { id: 'actor.add', label: '添加角色', category: '对象', run: () => { if (session) apply(addActor(session.document, 'humanoid')) } },
    { id: 'key.capture', label: '插入关键帧', category: '动画', run: addKeyframe },
    { id: 'play.toggle', label: playing ? '暂停播放' : '播放', category: '播放', run: () => setPlaying(value => !value) },
    { id: 'export.video', label: '导出视频', category: '文件', run: () => { void exportVideo() } },
    { id: 'file.save', label: '保存导演台', category: '文件', run: () => { void save() } },
  ], [addKeyframe, apply, exportVideo, playing, save, session, shotOp])

  const menus: MenuDefinition[] = useMemo(() => [
    { id: 'file', label: '文件', entries: [
      { kind: 'item', id: 'save', label: '保存', shortcut: 'Ctrl+S', onSelect: () => { void save() } },
      { kind: 'item', id: 'import', label: '导入模型…', onSelect: () => fileInput.current?.click() },
      { kind: 'item', id: 'export', label: '导出视频', shortcut: 'Ctrl+E', onSelect: () => { void exportVideo() } },
      { kind: 'separator', id: 'sep-1' },
      { kind: 'item', id: 'back', label: '返回工作台', onSelect: onBack },
    ] },
    { id: 'edit', label: '编辑', entries: [
      { kind: 'item', id: 'undo', label: '撤销', shortcut: 'Ctrl+Z', onSelect: () => setSession(current => (current ? undo(current) : current)) },
      { kind: 'item', id: 'redo', label: '重做', shortcut: 'Ctrl+Shift+Z', onSelect: () => setSession(current => (current ? redo(current) : current)) },
    ] },
    { id: 'add', label: '添加', entries: [
      { kind: 'item', id: 'shot', label: '镜头', onSelect: () => shotOp('add') },
      { kind: 'item', id: 'humanoid', label: '人形角色', onSelect: () => { if (session) apply(addActor(session.document, 'humanoid')) } },
      { kind: 'item', id: 'primitive', label: '基础几何体', onSelect: () => { if (session) apply(addActor(session.document, 'primitive')) } },
    ] },
    { id: 'animation', label: '动画', entries: [
      { kind: 'item', id: 'key', label: '插入关键帧', shortcut: 'I', onSelect: addKeyframe },
      { kind: 'item', id: 'autokey', label: '自动关键帧', checked: autoKey, onSelect: () => setAutoKey(value => !value) },
      { kind: 'item', id: 'play', label: playing ? '暂停' : '播放', shortcut: 'Space', onSelect: () => setPlaying(value => !value) },
    ] },
    { id: 'render', label: '渲染', entries: [
      { kind: 'item', id: 'export', label: '渲染并导出视频', onSelect: () => { void exportVideo() } },
    ] },
    { id: 'help', label: '帮助', entries: [
      { kind: 'item', id: 'search', label: '操作符搜索', shortcut: 'F3', onSelect: () => setSearchOpen(true) },
    ] },
  ], [addKeyframe, apply, autoKey, exportVideo, onBack, playing, save, session, shotOp])

  // F3 与空格：只在没有打开搜索面板时拦截。
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'F3') { event.preventDefault(); setSearchOpen(true) }
      else if (event.key === ' ' && (event.target as HTMLElement).tagName !== 'INPUT' && (event.target as HTMLElement).tagName !== 'SELECT') {
        event.preventDefault()
        setPlaying(value => !value)
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !searchOpen) {
        event.preventDefault()
        setSession(current => (current ? (event.shiftKey ? redo(current) : undo(current)) : current))
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void save()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [save, searchOpen])

  const renderArea = (id: string): ReturnType<typeof createElement> => {
    const kind = editorOf(id, overrides)
    const label = EDITOR_TYPES.find(type => type.id === kind)?.label ?? kind
    return createElement('div', { className: styles.editor, key: id },
      createElement(EditorFrame, {
        type: kind,
        types: EDITOR_TYPES.map(type => ({ id: type.id, label: type.label })),
        onTypeChange: () => {
          // 点类型切换按钮时弹出右键菜单式的选择：直接用 prompt 简化为循环切换。
          const index = EDITOR_TYPES.findIndex(type => type.id === kind)
          const next = EDITOR_TYPES[(index + 1) % EDITOR_TYPES.length] as (typeof EDITOR_TYPES)[number]
          setOverrides(current => ({ ...current, [id]: next.id }))
        },
        header: createElement('span', { className: styles.placeholderTitle, style: { fontSize: 11 } }, label),
      },
      renderEditorContent(editorContext, kind, () => createElement(TrackingWorkspace, {
        locale,
        ...(pickedVideo ? { source: pickedVideo } : {}),
        ...(session?.document.reconstruction ? { reconstruction: session.document.reconstruction } : {}),
        onPickVideo: (file: File, url: string) => setPickedVideo({ assetId: `local:${file.name}` as AssetId, url, fileName: file.name }),
        onReconstructed: (reconstruction) => {
          if (session) apply({ ...session.document, reconstruction })
        },
      })),
    ))
  }

  const startScreen = (): ReturnType<typeof createElement> => createElement('div', { className: styles.placeholder },
    createElement('div', { className: styles.startScreen },
      createElement('div', { className: styles.placeholderTitle }, L('3D 导演台', "3D Director's Desk")),
      error ? createElement('div', { className: styles.error }, error) : null,
      createElement('div', { className: styles.projectRow },
        createElement('button', { type: 'button', className: `${styles.button} ${styles.buttonPrimary}`, disabled: busy !== '', onClick: () => { void create() } }, L('新建导演台', 'New stage')),
      ),
      projects.length === 0
        ? createElement('div', null, L('这个项目还没有导演台。', 'No stages in this project yet.'))
        : createElement('div', { className: styles.projectRow },
          createElement('select', {
            onChange: (event: { currentTarget: HTMLSelectElement }) => { if (event.currentTarget.value) void open(event.currentTarget.value) },
            defaultValue: '',
          },
          createElement('option', { value: '' }, L('打开已有导演台…', 'Open stage…')),
          ...projects.map(item => createElement('option', { key: item.id, value: item.id }, `${item.title}（${item.shotCount} 镜头）`)),
          )),
      createElement('div', { className: styles.projectRow },
        createElement('button', { type: 'button', className: styles.button, onClick: onBack }, `← ${L('返回', 'Back')}`),
      ),
    ),
  )

  return createElement(ThemeRoot, { className: styles.host ?? '' },
    createElement('div', {
      className: styles.root,
      onContextMenu: (event: { preventDefault: () => void; clientX: number; clientY: number }) => {
        event.preventDefault()
        setContextMenu({ x: event.clientX, y: event.clientY })
      },
    },
    createElement('div', { className: styles.topbar },
      createElement(MenuBar, { menus }),
      createElement('div', { className: styles.workspaceTabs },
        ...WORKSPACES.map(workspace => createElement('button', {
          key: workspace.id,
          type: 'button',
          className: `${styles.workspaceTab} ${workspace.id === workspaceId ? styles.workspaceTabActive : ''}`,
          onClick: () => setWorkspaceId(workspace.id),
        }, workspace.label)),
      ),
      createElement('span', { className: styles.spacer }),
      createElement('div', { className: styles.topActions },
        createElement('button', { type: 'button', className: styles.iconButton, title: '撤销', disabled: !session, onClick: () => setSession(current => (current ? undo(current) : current)) }, '↶'),
        createElement('button', { type: 'button', className: styles.iconButton, title: '重做', disabled: !session, onClick: () => setSession(current => (current ? redo(current) : current)) }, '↷'),
        createElement('button', { type: 'button', className: styles.iconButton, disabled: busy !== '' || !session, onClick: () => { void save() } }, L('保存', 'Save')),
        createElement('button', {
          type: 'button',
          className: `${styles.iconButton} ${autoKey ? styles.recordOn : ''}`,
          title: '自动关键帧',
          onClick: () => setAutoKey(value => !value),
        }, '●'),
        createElement('button', { type: 'button', className: styles.iconButton, disabled: busy !== '' || !session, onClick: () => { void exportVideo() } }, L('导出', 'Export')),
        aiAgent === undefined ? null : createElement('div', { className: agentStyles.headerSlot }, aiAgent.aiAgentButton('media-stage')),
      ),
    ),
    createElement('div', { className: styles.main },
      session
        ? createElement(AreaTree, { node: layout, renderArea, onChange: setLayout })
        : startScreen(),
    ),
    createElement(StatusBar, {
      items: [
        { id: 'frame', text: `帧 ${frame}/${totalFrames}`, hint: `${fps} fps` },
        { id: 'objects', text: `${shot?.actors.length ?? 0} 对象` },
        { id: 'select', text: selectedId ? `已选 ${selectedId}` : '未选择' },
        { id: 'busy', text: busy ? `处理中：${busy}` : '就绪' },
      ],
      right: blender?.available ? `Blender ${blender.version ?? ''}` : 'Blender 未连接',
    }),
    createElement('input', {
      ref: fileInput,
      type: 'file',
      accept: '.glb,.gltf,.fbx,.blend',
      style: { display: 'none' },
      onChange: (event: { target: { files: FileList | null; value: string } }) => {
        const file = event.target.files?.[0]
        if (file) importModel(file)
        event.target.value = ''
      },
    }),
    contextMenu
      ? createElement(ContextMenu, {
        entries: operators.map(operator => ({
          kind: 'item' as const,
          id: operator.id,
          label: operator.label,
          ...(operator.run ? { onSelect: operator.run } : {}),
        })),
        position: contextMenu,
        onClose: () => setContextMenu(null),
      })
      : null,
    searchOpen
      ? createElement('div', { className: styles.searchOverlay, onPointerDown: (event: { target: EventTarget | null; currentTarget: EventTarget | null }) => { if (event.target === event.currentTarget) setSearchOpen(false) } },
        createElement(OperatorSearch, {
          operators,
          onExecute: (operator: OperatorDefinition) => { operator.run?.(); setSearchOpen(false) },
          onClose: () => setSearchOpen(false),
        }))
      : null,
    createElement(ToastStack, { toasts, onDismiss: (id: string) => setToasts(current => current.filter(toast => toast.id !== id)) }),
    ),
  )
}
