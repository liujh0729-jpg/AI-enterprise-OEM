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
import { MODEL_3D_IMAGE_MIMES, MODEL_3D_MAX_IMAGE_BYTES, type Model3dCatalog } from '../../contract/model3d.ts'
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
  blobToBase64, createStage, fetchBlenderStatus, fetchStage, fetchStageList, generateStage3d, importBlend, saveStage,
  uploadStageExport, type StageSummary,
} from '../api/stage.ts'
import { fetchModel3dCatalog } from '../api/garment.ts'
import { fetchState } from '../api/state.ts'
import {
  AreaTree, ContextMenu, EditorFrame, MenuBar, OperatorSearch, StatusBar, ThemeRoot, ToastStack,
  type AreaNode, type MenuDefinition, type OperatorDefinition, type ToastItem, type ToastLevel,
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

/** 图片文件大小上限（与宿主契约一致）。 */
const MAX_IMAGE_BYTES = MODEL_3D_MAX_IMAGE_BYTES

/** 目录为空时的可操作配置提示。 */
const NO_MODEL_3D_HINT = '请到『设置 → 模型 → 各分类默认模型 → 3D 模型』配置一个 3D 模型后重试'
const NO_MODEL_3D_HINT_EN = 'Configure a 3D model in Settings → Models → Default models per category → 3D model and try again'

/** 字节数的人类可读文本。 */
function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

/** 把图片文件读成 data URL（`data:image/png;base64,...`）。 */
function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => { reject(reader.error ?? new Error('读取图片失败，请重新选择图片')) }
    reader.onload = () => {
      const result = reader.result
      if (typeof result !== 'string' || result === '') {
        reject(new Error('读取图片失败：内容为空，请重新选择图片'))
        return
      }
      resolve(result)
    }
    reader.readAsDataURL(file)
  })
}

/** 图片 MIME 是否受支持；空 MIME 交给宿主判断。 */
function isSupportedImageMime(mime: string): boolean {
  if (mime === '') return true
  return MODEL_3D_IMAGE_MIMES.some(item => item === mime)
}

/** 把异常整理成 `动作：原因` 的可操作错误文本。 */
function failureText(action: string, cause: unknown): string {
  const reason = (cause instanceof Error ? cause.message : String(cause)).trim()
  return reason === '' ? `${action}：未知错误，请重试` : `${action}：${reason}`
}

/** 从目录里挑默认选项：优先 `isDefault`，其次 `defaultModel` 对应的 `provider|model`。 */
function defaultModelOptionId(catalog: Model3dCatalog): string {
  const flagged = catalog.options.find(option => option.isDefault)
  if (flagged) return flagged.id
  const fallback = catalog.defaultModel
  if (!fallback) return catalog.options[0]?.id ?? ''
  const match = catalog.options.find(option => option.id === `${fallback.provider}|${fallback.model}`)
    ?? catalog.options.find(option => option.provider === fallback.provider && option.id.endsWith(`|${fallback.model}`))
  return match?.id ?? catalog.options[0]?.id ?? ''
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
  /** 3D 视口多视图布局：单视图 / 双视图 / 四视图。 */
  const [viewportLayout, setViewportLayout] = useState<'single' | 'dual' | 'quad'>('single')
  const [exportOpen, setExportOpen] = useState(false)
  const [renderProgress, setRenderProgress] = useState<RenderProgress | null>(null)
  /** 用户在跟踪工作区选的本地视频（blob URL）；重建立即用，素材登记留给素材库。 */
  const [pickedVideo, setPickedVideo] = useState<{ assetId: AssetId; url: string; fileName?: string } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  // 图片生成 3D 模型面板
  const [generate3dOpen, setGenerate3dOpen] = useState(false)
  const [gen3dFile, setGen3dFile] = useState<File | null>(null)
  const [gen3dPreviewUrl, setGen3dPreviewUrl] = useState('')
  const [gen3dPrompt, setGen3dPrompt] = useState('')
  const [gen3dCatalog, setGen3dCatalog] = useState<Model3dCatalog | null>(null)
  const [gen3dCatalogError, setGen3dCatalogError] = useState('')
  const [gen3dModel, setGen3dModel] = useState('')
  const [gen3dRunning, setGen3dRunning] = useState(false)
  const [gen3dError, setGen3dError] = useState('')

  const notify = useCallback((message: string, level: ToastLevel = 'info'): void => {
    setToasts(current => [...current, { id: `toast-${Date.now()}-${current.length}`, message, level }])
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
      const document = withStageDefaults(await createStage(projectId, L('未命名 3D', 'Untitled 3D')), defaults)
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
    else notify(result.reason === 'max-shots' ? L('每个 3D 场景最多 30 个镜头', 'At most 30 shots per 3D scene') : L('至少保留一个镜头', 'Keep at least one shot'))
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

  /** 预览用的 blob URL：替换或关闭面板时释放。 */
  const replaceGen3dPreview = useCallback((next: File | null): void => {
    setGen3dFile(next)
    setGen3dPreviewUrl((current) => {
      if (current !== '') URL.revokeObjectURL(current)
      return next === null ? '' : URL.createObjectURL(next)
    })
    setGen3dError('')
  }, [])

  // 面板关闭或组件卸载时释放预览 URL。
  useEffect(() => () => {
    if (gen3dPreviewUrl !== '') URL.revokeObjectURL(gen3dPreviewUrl)
  }, [gen3dPreviewUrl])

  const openGenerate3d = useCallback((): void => {
    setGenerate3dOpen(true)
    setGen3dError('')
    setGen3dCatalogError('')
    fetchModel3dCatalog()
      .then((catalog) => {
        setGen3dCatalog(catalog)
        setGen3dModel((current) => {
          if (current !== '' && catalog.options.some(option => option.id === current)) return current
          return defaultModelOptionId(catalog)
        })
      })
      .catch((cause: unknown) => {
        setGen3dCatalog(null)
        setGen3dCatalogError(cause instanceof Error ? cause.message : String(cause))
      })
  }, [])

  const closeGenerate3d = useCallback((): void => {
    if (gen3dRunning) return
    setGenerate3dOpen(false)
    setGen3dError('')
  }, [gen3dRunning])

  const runGenerate3d = useCallback(async (): Promise<void> => {
    if (gen3dRunning) return
    if (!gen3dFile) {
      setGen3dError(L('尚未选择图片：请先选择一张 PNG / JPEG / WebP 图片后再生成', 'No image selected: pick a PNG / JPEG / WebP image before generating'))
      return
    }
    if (!isSupportedImageMime(gen3dFile.type)) {
      setGen3dError(L(
        `不支持的图片类型：${gen3dFile.type}。请上传 PNG、JPEG 或 WebP 图片`,
        `Unsupported image type: ${gen3dFile.type}. Upload a PNG, JPEG or WebP image`,
      ))
      return
    }
    if (gen3dFile.size > MAX_IMAGE_BYTES) {
      setGen3dError(L(
        `图片超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB 上限：请压缩图片后重新选择`,
        `Image exceeds ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB: compress it and pick it again`,
      ))
      return
    }
    if (!stageId || !session) {
      setGen3dError(L('还没有打开 3D 场景：请先创建或打开一个 3D 场景后再生成', 'No 3D scene is open: create or open a 3D scene before generating'))
      return
    }
    setGen3dRunning(true)
    setGen3dError('')
    try {
      const imageBase64 = await readFileAsDataUrl(gen3dFile)
      const result = await generateStage3d({
        projectId: session.document.projectId || projectId,
        stageId,
        imageBase64,
        ...(gen3dFile.type ? { mime: gen3dFile.type } : {}),
        ...(gen3dPrompt.trim() ? { prompt: gen3dPrompt.trim() } : {}),
        ...(gen3dModel ? { model: gen3dModel } : {}),
      })
      if (!result.ok) {
        setGen3dError(result.error || L('生成 3D 模型失败：请检查所选模型与图片后重试', 'Failed to generate 3D model: check the model and image then retry'))
        return
      }
      if (result.stage) {
        apply(result.stage)
      } else if (result.artifact) {
        addModelActor(result.actor?.name ?? result.artifact.file, result.artifact.url)
      }
      notify(L('已生成 3D 模型', 'Generated 3D model'), 'success')
      setSelectedId(result.actor?.id ?? '')
      setGenerate3dOpen(false)
    } catch (cause) {
      setGen3dError(failureText(L('生成 3D 模型失败', 'Failed to generate 3D model'), cause))
    } finally {
      setGen3dRunning(false)
    }
  }, [L, addModelActor, apply, gen3dFile, gen3dModel, gen3dPrompt, gen3dRunning, notify, projectId, session, stageId])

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
    locale,
    viewportLayout,
    onViewportLayoutChange: setViewportLayout,
    onAddActor: (kind, primitive) => {
      if (session) apply(addActor(session.document, kind, undefined, primitive))
    },
    onImportModel: () => fileInput.current?.click(),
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
  }), [session, shot, frame, selectedId, playing, fps, totalFrames, busy, error, blender, locale, openPanels, shotOp, switchTo, setTimeline, addKeyframe, apply, shading, gizmoMode, gizmoSpace, viewportLayout, exportOpen, renderProgress, transformActor, moveShotKeyframe, submitKeypoint, changeStrip, toggleNla, moveNlaStrip, addMarker, removeMarker, renameMarker, changeCompositor, exportWithSettings])

  const operators: OperatorDefinition[] = useMemo(() => [
    { id: 'shot.add', label: '新建镜头', category: '镜头', run: () => shotOp('add') },
    { id: 'actor.add', label: '添加角色', category: '对象', run: () => { if (session) apply(addActor(session.document, 'humanoid')) } },
    { id: 'key.capture', label: '插入关键帧', category: '动画', run: addKeyframe },
    { id: 'play.toggle', label: playing ? '暂停播放' : '播放', category: '播放', run: () => setPlaying(value => !value) },
    { id: 'export.video', label: '导出视频', category: '文件', run: () => { void exportVideo() } },
    { id: 'file.save', label: '保存 3D', category: '文件', run: () => { void save() } },
    { id: 'generate-3d', label: '从图片生成 3D 模型…', category: '文件', run: openGenerate3d },
  ], [addKeyframe, apply, exportVideo, openGenerate3d, playing, save, session, shotOp])

  const menus: MenuDefinition[] = useMemo(() => [
    { id: 'file', label: '文件', entries: [
      { kind: 'item', id: 'save', label: '保存', shortcut: 'Ctrl+S', onSelect: () => { void save() } },
      { kind: 'item', id: 'import', label: '导入模型…', onSelect: () => fileInput.current?.click() },
      { kind: 'item', id: 'generate-3d', label: '从图片生成 3D 模型…', onSelect: openGenerate3d },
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
  ], [addKeyframe, apply, autoKey, exportVideo, onBack, openGenerate3d, playing, save, session, shotOp])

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
      createElement('div', { className: styles.placeholderTitle }, L('3D', '3D')),
      error ? createElement('div', { className: styles.error }, error) : null,
      createElement('div', { className: styles.projectRow },
        createElement('button', { type: 'button', className: `${styles.button} ${styles.buttonPrimary}`, disabled: busy !== '', onClick: () => { void create() } }, L('新建 3D', 'New 3D')),
      ),
      projects.length === 0
        ? createElement('div', null, L('这个项目还没有 3D。', 'No 3D scenes in this project yet.'))
        : createElement('div', { className: styles.projectRow },
          createElement('select', {
            onChange: (event: { currentTarget: HTMLSelectElement }) => { if (event.currentTarget.value) void open(event.currentTarget.value) },
            defaultValue: '',
          },
          createElement('option', { value: '' }, L('打开已有 3D…', 'Open 3D…')),
          ...projects.map(item => createElement('option', { key: item.id, value: item.id }, `${item.title}（${item.shotCount} 镜头）`)),
          )),
      createElement('div', { className: styles.projectRow },
        createElement('button', { type: 'button', className: styles.button, onClick: onBack }, `← ${L('返回', 'Back')}`),
      ),
    ),
  )

  const catalogOptions = gen3dCatalog?.options ?? []
  const catalogEmpty = gen3dCatalog !== null && catalogOptions.length === 0
  const generateDisabled = gen3dRunning || gen3dFile === null || stageId === '' || catalogEmpty

  const generate3dDialog = generate3dOpen
    ? createElement('div', {
      className: styles.modalBackdrop,
      role: 'presentation',
      onPointerDown: (event: { target: EventTarget | null; currentTarget: EventTarget | null }) => {
        if (event.target === event.currentTarget) closeGenerate3d()
      },
    },
    createElement('div', {
      className: styles.dialog,
      role: 'dialog',
      'aria-modal': true,
      'aria-label': L('从图片生成 3D 模型', 'Generate 3D model from image'),
    },
    createElement('div', { className: styles.dialogHeader },
      createElement('span', { className: styles.placeholderTitle }, L('从图片生成 3D 模型', 'Generate 3D model from image')),
    ),
    createElement('div', { className: styles.dialogBody },
      stageId === ''
        ? createElement('div', { className: styles.hintBox, role: 'status' },
          L('还没有打开 3D 场景：请先创建或打开一个 3D 场景，再生成 3D 模型。',
            'No 3D scene is open: create or open a 3D scene before generating a 3D model.'))
        : null,
      createElement('div', { className: styles.fieldRow },
        createElement('span', { className: styles.fieldLabel }, L('图片', 'Image')),
        createElement('div', { className: styles.fieldControl },
          createElement('input', {
            type: 'file',
            accept: 'image/png,image/jpeg,image/webp',
            'aria-label': L('选择要生成 3D 的图片', 'Choose an image to generate 3D from'),
            disabled: gen3dRunning,
            onChange: (event: { target: { files: FileList | null; value: string } }) => {
              const picked = event.target.files?.[0] ?? null
              if (picked) replaceGen3dPreview(picked)
              event.target.value = ''
            },
          }),
          gen3dFile
            ? createElement('div', { className: styles.selectedFile },
              gen3dPreviewUrl
                ? createElement('img', { className: styles.thumb, src: gen3dPreviewUrl, alt: gen3dFile.name })
                : null,
              createElement('span', { className: styles.fileMeta },
                createElement('span', { className: styles.fileName, title: gen3dFile.name }, gen3dFile.name),
                createElement('span', { className: styles.fileSize }, formatSize(gen3dFile.size))),
              createElement('button', {
                type: 'button',
                className: styles.button,
                disabled: gen3dRunning,
                onClick: () => { replaceGen3dPreview(null) },
              }, L('移除图片', 'Remove image')))
            : null,
        ),
      ),
      createElement('div', { className: styles.fieldRow },
        createElement('span', { className: styles.fieldLabel }, L('提示词', 'Prompt')),
        createElement('div', { className: styles.fieldControl },
          createElement('input', {
            type: 'text',
            className: styles.textInput,
            value: gen3dPrompt,
            disabled: gen3dRunning,
            placeholder: L('可选：描述图片里的物体，例如 一把椅子', 'Optional: describe the object, e.g. a chair'),
            'aria-label': L('提示词', 'Prompt'),
            onChange: (event: { target: { value: string } }) => { setGen3dPrompt(event.target.value) },
          })),
      ),
      createElement('div', { className: styles.fieldRow },
        createElement('span', { className: styles.fieldLabel }, L('3D 模型', '3D model')),
        createElement('div', { className: styles.fieldControl },
          catalogOptions.length > 0
            ? createElement('select', {
              className: styles.select,
              value: gen3dModel,
              disabled: gen3dRunning,
              'aria-label': L('3D 模型', '3D model'),
              onChange: (event: { target: { value: string } }) => { setGen3dModel(event.target.value) },
            }, ...catalogOptions.map(option => createElement('option', { key: option.id, value: option.id }, option.label)))
            : createElement('span', { className: styles.hintBox },
              gen3dCatalog === null ? L('正在读取 3D 模型目录…', 'Loading 3D model catalog…') : NO_MODEL_3D_HINT)),
      ),
      gen3dCatalogError
        ? createElement('div', { className: styles.error, role: 'alert' },
          failureText(L('读取 3D 模型目录失败', 'Failed to load 3D model catalog'), gen3dCatalogError))
        : null,
      catalogEmpty
        ? createElement('div', { className: styles.hintBox, role: 'status' }, L(NO_MODEL_3D_HINT, NO_MODEL_3D_HINT_EN))
        : null,
      gen3dError
        ? createElement('div', { className: styles.error, role: 'alert' }, gen3dError)
        : null,
    ),
    createElement('div', { className: styles.dialogFooter },
      createElement('button', {
        type: 'button',
        className: styles.button,
        disabled: gen3dRunning,
        onClick: closeGenerate3d,
      }, L('取消', 'Cancel')),
      createElement('button', {
        type: 'button',
        className: `${styles.button} ${styles.buttonPrimary}`,
        disabled: generateDisabled,
        onClick: () => { void runGenerate3d() },
      }, gen3dRunning ? L('正在生成 3D 模型…', 'Generating 3D model…') : L('生成', 'Generate')),
    ),
  ))
    : null

  return createElement(ThemeRoot, { className: styles.host ?? '', style: { height: '100%' } },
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
    generate3dDialog,
    createElement(ToastStack, { toasts, onDismiss: (id: string) => setToasts(current => current.filter(toast => toast.id !== id)) }),
    ),
  )
}
