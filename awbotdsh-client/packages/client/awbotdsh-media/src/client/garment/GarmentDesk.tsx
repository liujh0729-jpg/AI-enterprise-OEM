/**
 * 3D 服装设计工作台（内置引擎，Blender 风格）。
 *
 * 能力全部内置：版型模板、版片包覆、缝合、面料、人体体型、three.js 3D 试衣、
 * PBD 布料模拟、快照/GLB/OBJ/DXF 等导出。不依赖外部 Style3D 或 UE。
 *
 * 分层：本组件持有界面状态与异步操作；网络请求在 `../api/garment`；
 * 3D 场景在 `./scene`；纯函数在 `./env`；展示组件来自 `../blender-ui`；
 * 几何与模拟算法来自宿主共享的 `src/garment/*`（纯函数，无 Node 依赖）。
 */
import { createElement, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'

import type {
  GarmentArtifact,
  GarmentAvatarPreset,
  GarmentDocument,
  GarmentEnvReport,
  GarmentExportFormat,
  GarmentFabric,
  GarmentPatternPiece,
  GarmentPatternRegion,
  GarmentStageProp,
  GarmentStagePropKind,
  GarmentSummary,
} from '../../contract/garment.js'
import { GARMENT_AVATAR_PRESETS } from '../../contract/garment.js'
import { MODEL_3D_IMAGE_MIMES, MODEL_3D_MAX_IMAGE_BYTES, type Model3dCatalog } from '../../contract/model3d.js'
import {
  createGarment,
  deleteGarment,
  exportGarment,
  fetchGarment,
  fetchGarmentEnv,
  fetchGarmentList,
  fetchGarmentTemplates,
  fetchModel3dCatalog,
  generateGarment3d,
  importGarmentModel,
  saveGarment,
  simulateGarment,
  type GarmentTemplateInfo,
} from '../api/garment.js'
import {
  StatusBar,
  ThemeRoot,
  ToastStack,
  cx,
  type ToastItem,
  type ToastLevel,
} from '../blender-ui/index.js'
import {
  AVATAR_KINDS,
  CAMERA_VIEWS,
  EXPORT_FORMATS,
  GARMENT_TABS,
  SIMULATE_DEFAULTS,
  SIMULATE_FIELDS,
  avatarKindOf,
  envHintsOf,
  envItemsOf,
  formatBytes,
  formatTime,
  garmentSummaryText,
  isImageArtifact,
  isVideoArtifact,
  type CameraView,
  type GarmentEnvItem,
  type GarmentTab,
} from './env.js'
import {
  cameraTargetOf,
  createGarmentScene,
  createViewCamera,
  isReferenceModelFormat,
  renderSimulationVideo,
  renderSnapshot,
  resetGarmentScene,
  setCameraView,
  setViewCamera,
  stepGarmentScene,
  type GarmentScene,
} from './scene.js'
import {
  DEFAULT_DISPLAY_OPTIONS,
  MAX_CAMERA_DISTANCE,
  MIN_CAMERA_DISTANCE,
  PROP_CATALOG,
  VIEWPORT_LAYOUTS,
  applyDisplayOptions,
  findPropCatalogItem,
  makeStageProp,
  viewsForLayout,
  zoomCamera,
  type ViewportDisplayOptions,
  type ViewportLayout,
} from './props.js'
import styles from './garment.module.css'

export interface GarmentDeskProps {
  readonly locale: string
  readonly projectId: string
  readonly onBack: () => void
}

type Translate = (zh: string, en: string) => string

/** 读取错误对象的可展示文本；非 Error 值原样转成字符串。 */
function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** 构造一次接口失败的可操作消息：`<动作>：<原因>`。 */
function failure(action: string, cause: unknown): string {
  const reason = errorText(cause).trim()
  return reason === '' ? `${action}：未知错误，请重试` : `${action}：${reason}`
}

/** Blob 转 base64（不含 data: 前缀），用于上传浏览器渲染的视频/快照。 */
function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => { reject(reader.error ?? new Error('读取渲染内容失败')) }
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.readAsDataURL(blob)
  })
}

/** 把图片文件读成 data URL（`data:image/png;base64,...`）。 */
function readImageDataUrl(file: File): Promise<string> {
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

/** 图片 MIME 是否受支持；空 MIME 留给宿主判断。 */
function isSupportedImageMime(mime: string): boolean {
  if (mime === '') return true
  return MODEL_3D_IMAGE_MIMES.some(item => item === mime)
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

/** 字节数的人类可读文本。 */
function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

/** 目录为空时的可操作配置提示。 */
const NO_MODEL_3D_HINT = '请到『设置 → 模型 → 各分类默认模型 → 3D 模型』配置一个 3D 模型'
const NO_MODEL_3D_HINT_EN = 'Configure a 3D model in Settings → Models → Default models per category → 3D model'

/** 图片生成 3D 的两种结果去向。 */
type Generate3dMode = 'overlay' | 'create'

const MAX_IMAGE_BYTES = MODEL_3D_MAX_IMAGE_BYTES

/** 人体区域可选项。 */
const REGIONS: ReadonlyArray<{ id: GarmentPatternRegion; zh: string; en: string }> = [
  { id: 'torso', zh: '躯干', en: 'Torso' },
  { id: 'skirt', zh: '下摆/裙片', en: 'Skirt / lower' },
  { id: 'leftSleeve', zh: '左袖', en: 'Left sleeve' },
  { id: 'rightSleeve', zh: '右袖', en: 'Right sleeve' },
  { id: 'free', zh: '自由片', en: 'Free piece' },
]

/**
 * 单个 3D 视口：独立 WebGL 渲染器 + 相机 + 轨道控制，渲染父组件共享的 GarmentScene。
 * 视口内浮层提供视角选择、放大/缩小、重置视角与操作提示。
 * 3D 不可用（无 WebGL）时显示提示，不阻塞其它页签。
 */
function GarmentViewport({
  index, view, sceneRef, sceneVersion, registerDraw, showAvatar, display, onViewChangeAt, onSceneReady, onError, L,
}: {
  readonly index: number
  readonly view: CameraView
  readonly sceneRef: { current: GarmentScene | null }
  readonly sceneVersion: number
  readonly registerDraw: (draw: () => void) => () => void
  readonly showAvatar: boolean
  readonly display: ViewportDisplayOptions
  readonly onViewChangeAt: (index: number, view: CameraView) => void
  readonly onSceneReady: () => void
  readonly onError: (message: string) => void
  readonly L: Translate
}): ReturnType<typeof createElement> {
  const host = useRef<HTMLDivElement>(null)
  const runtime = useRef<{
    renderer?: THREE.WebGLRenderer
    camera?: THREE.PerspectiveCamera | undefined
    controls?: OrbitControls | undefined
    draw?: (() => void) | undefined
  }>({})

  useEffect(() => {
    const element = host.current
    if (!element) return undefined
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    } catch (cause) {
      onError(failure(L('无法创建 3D 视口（WebGL 不可用）', 'Cannot create 3D viewport (WebGL unavailable)'), cause))
      return undefined
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    renderer.setClearColor('#1b1b19')
    element.appendChild(renderer.domElement)
    runtime.current.renderer = renderer
    const resize = (): void => {
      const width = element.clientWidth
      const height = element.clientHeight
      if (!width || !height) return
      renderer.setSize(width, height, false)
      const camera = runtime.current.camera
      if (camera) {
        camera.aspect = width / Math.max(1, height)
        camera.updateProjectionMatrix()
      }
      runtime.current.draw?.()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    resize()
    return () => {
      observer.disconnect()
      runtime.current.controls?.dispose()
      // 释放 WebGL 上下文，避免反复切换多视图布局时超出浏览器上下文数量上限。
      ;(renderer as { forceContextLoss?: () => void }).forceContextLoss?.()
      renderer.dispose()
      if (renderer.domElement.parentNode === element) element.removeChild(renderer.domElement)
      runtime.current = {}
    }
    // 渲染器只在挂载时创建；场景由下方 effect 按文档更新。
  }, [])

  // 共享场景可用（或重建）或本视口视角变化时，重建独立相机与轨道控制。
  useEffect(() => {
    const renderer = runtime.current.renderer
    const garmentScene = sceneRef.current
    if (!renderer || !garmentScene) return undefined
    const camera = createViewCamera(garmentScene, view)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.target.copy(cameraTargetOf(garmentScene))
    controls.minDistance = MIN_CAMERA_DISTANCE
    controls.maxDistance = MAX_CAMERA_DISTANCE
    controls.enableRotate = true
    controls.enableZoom = true
    controls.enablePan = true
    controls.screenSpacePanning = true
    controls.enableDamping = false
    const draw = (): void => {
      if (runtime.current.camera !== camera) return
      renderer.render(garmentScene.scene, camera)
    }
    const onControlChange = (): void => { draw() }
    controls.addEventListener('change', onControlChange)
    runtime.current.camera = camera
    runtime.current.controls = controls
    runtime.current.draw = draw
    const unregister = registerDraw(draw)
    const size = renderer.getSize(new THREE.Vector2())
    camera.aspect = (size.x || 1) / Math.max(1, size.y || 1)
    camera.updateProjectionMatrix()
    controls.update()
    draw()
    onSceneReady()
    return () => {
      controls.removeEventListener('change', onControlChange)
      unregister()
      controls.dispose()
      if (runtime.current.draw === draw) {
        runtime.current.draw = undefined
        runtime.current.camera = undefined
        runtime.current.controls = undefined
      }
    }
    // 只有共享场景版本或视角变化才重建相机；显示开关由下方 effect 同步。
  }, [sceneVersion, view])

  // 显示开关（网格 / 地面 / 坐标轴 / 人体）变化时同步到共享场景。
  useEffect(() => {
    const garmentScene = sceneRef.current
    if (!garmentScene) return
    applyDisplayOptions(garmentScene, { ...display, showAvatar })
    runtime.current.draw?.()
  }, [display, showAvatar, sceneVersion])

  /** 沿视线缩放当前视口的相机。 */
  const zoom = (zoomIn: boolean): void => {
    const camera = runtime.current.camera
    const controls = runtime.current.controls
    if (!camera || !controls) return
    zoomCamera(camera, controls.target, zoomIn)
    controls.update()
    runtime.current.draw?.()
  }

  /** 重置当前视口相机到其预设视角。 */
  const resetView = (): void => {
    const camera = runtime.current.camera
    const controls = runtime.current.controls
    const garmentScene = sceneRef.current
    if (!camera || !controls || !garmentScene) return
    setViewCamera(camera, view, garmentScene.avatarHeight)
    controls.target.copy(cameraTargetOf(garmentScene))
    controls.update()
    runtime.current.draw?.()
  }

  return createElement('div', {
    className: cx(styles, 'viewport'),
    role: 'group',
    'aria-label': L('3D 试衣视口', '3D fitting viewport'),
    'data-testid': 'garment-viewport',
  },
  createElement('div', { className: cx(styles, 'viewportCanvas'), ref: host }),
  createElement('div', { className: cx(styles, 'viewportTools'), role: 'toolbar', 'aria-label': L('视角工具', 'View tools') },
    createElement('select', {
      className: cx(styles, 'select', 'viewportViewSelect'),
      'aria-label': L('视角', 'Camera view'),
      'data-testid': 'garment-view-select',
      value: view,
      onChange: (event: { target: { value: string } }) => { onViewChangeAt(index, event.target.value as CameraView) },
    }, CAMERA_VIEWS.map(item => createElement('option', { key: item.id, value: item.id }, L(item.labelZh, item.labelEn)))),
    createElement('button', {
      type: 'button',
      className: cx(styles, 'iconButton'),
      'aria-label': L('放大', 'Zoom in'),
      title: L('放大', 'Zoom in'),
      'data-testid': 'garment-zoom-in',
      onClick: () => { zoom(true) },
    }, '＋'),
    createElement('button', {
      type: 'button',
      className: cx(styles, 'iconButton'),
      'aria-label': L('缩小', 'Zoom out'),
      title: L('缩小', 'Zoom out'),
      'data-testid': 'garment-zoom-out',
      onClick: () => { zoom(false) },
    }, '－'),
    createElement('button', {
      type: 'button',
      className: cx(styles, 'iconButton'),
      'aria-label': L('重置视角', 'Reset view'),
      title: L('重置视角', 'Reset view'),
      'data-testid': 'garment-reset-view',
      onClick: resetView,
    }, '⟲')),
  createElement('div', { className: cx(styles, 'viewportHint') },
    L('左键旋转 · 右键平移 · 滚轮缩放', 'Drag to rotate · Right-drag to pan · Scroll to zoom')))
}

/** 3D 服装设计工作台主组件。 */
export function GarmentDesk({ locale, projectId, onBack }: GarmentDeskProps): ReturnType<typeof createElement> {
  const L = useCallback<Translate>((zh, en) => (locale.toLowerCase().startsWith('zh') ? zh : en), [locale])

  const [env, setEnv] = useState<GarmentEnvReport | null>(null)
  const [envError, setEnvError] = useState('')
  const [garments, setGarments] = useState<GarmentSummary[]>([])
  const [templates, setTemplates] = useState<GarmentTemplateInfo[]>([])
  const [templateId, setTemplateId] = useState('dress')
  const [selectedId, setSelectedId] = useState('')
  const [document, setDocument] = useState<GarmentDocument | null>(null)
  const [tab, setTab] = useState<GarmentTab>('design')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [confirmDelete, setConfirmDelete] = useState(false)
  // 多视图：布局（单/双/四视图）与每个视口的视角；views[0] 是主视口。
  const [layout, setLayout] = useState<ViewportLayout>('single')
  const [views, setViews] = useState<CameraView[]>(() => [...viewsForLayout('single')])
  const [display, setDisplay] = useState<ViewportDisplayOptions>(DEFAULT_DISPLAY_OPTIONS)
  const cameraView = views[0] ?? 'threeQuarter'
  const setCameraViewState = useCallback((next: CameraView): void => {
    setViews(current => [next, ...current.slice(1)])
  }, [])
  const setViewAt = useCallback((index: number, next: CameraView): void => {
    setViews(current => current.map((item, position) => (position === index ? next : item)))
  }, [])
  /** 切换布局：已打开的视口保留视角，新打开的视口取布局默认视角。 */
  const switchLayout = useCallback((next: ViewportLayout): void => {
    setLayout(next)
    setViews(current => viewsForLayout(next).map((fallback, index) => current[index] ?? fallback))
  }, [])
  const [viewportError, setViewportError] = useState('')
  const handleSceneReady = useCallback((): void => { setViewportError('') }, [])
  const handleSceneError = useCallback((message: string): void => { setViewportError(message) }, [])
  const [selectedPieceId, setSelectedPieceId] = useState('')

  // 模拟
  const [simRunning, setSimRunning] = useState(false)
  const [simFrame, setSimFrame] = useState(0)
  const [simSummary, setSimSummary] = useState('')
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // 导出
  const [exportFormat, setExportFormat] = useState<GarmentExportFormat>('glb')
  const [lastArtifact, setLastArtifact] = useState<GarmentArtifact | null>(null)
  const [exportError, setExportError] = useState('')

  // 图片生成 3D
  const [gen3dOpen, setGen3dOpen] = useState(false)
  const [gen3dFile, setGen3dFile] = useState<File | null>(null)
  const [gen3dPreviewUrl, setGen3dPreviewUrl] = useState('')
  const [gen3dPrompt, setGen3dPrompt] = useState('')
  const [gen3dCatalog, setGen3dCatalog] = useState<Model3dCatalog | null>(null)
  const [gen3dCatalogError, setGen3dCatalogError] = useState('')
  const [gen3dModel, setGen3dModel] = useState('')
  const [gen3dMode, setGen3dMode] = useState<Generate3dMode>('overlay')
  const [gen3dRunning, setGen3dRunning] = useState(false)
  const [gen3dError, setGen3dError] = useState('')

  const sceneRef = useRef<GarmentScene | null>(null)
  /** 每个视口的重绘函数（由 GarmentViewport 在场景建好后注册）。 */
  const drawsRef = useRef<Set<() => void>>(new Set())
  /** 场景版本号：共享场景重建后递增，驱动各视口重建相机。 */
  const [sceneVersion, setSceneVersion] = useState(0)

  // 舞台物件（放置内置物体 / 导入模型）
  const [selectedPropId, setSelectedPropId] = useState('')
  const [propError, setPropError] = useState('')
  const [modelImporting, setModelImporting] = useState(false)
  const modelInputRef = useRef<HTMLInputElement>(null)

  /** 重绘全部 3D 视口。 */
  const redrawAll = useCallback((): void => {
    drawsRef.current.forEach((draw) => { draw() })
  }, [])
  const registerDraw = useCallback((draw: () => void): (() => void) => {
    drawsRef.current.add(draw)
    return () => { drawsRef.current.delete(draw) }
  }, [])

  const notify = useCallback((message: string, level: ToastLevel = 'info'): void => {
    setToasts(current => [...current, { id: `toast-${Date.now()}-${current.length}`, message, level }])
  }, [])
  const dismissToast = useCallback((id: string): void => {
    setToasts(current => current.filter(toast => toast.id !== id))
  }, [])

  const artifacts = useMemo<readonly GarmentArtifact[]>(() => document?.artifacts ?? [], [document])
  const selectedPiece = useMemo<GarmentPatternPiece | null>(
    () => document?.pieces.find(piece => piece.id === selectedPieceId) ?? document?.pieces[0] ?? null,
    [document, selectedPieceId],
  )
  const stageProps = useMemo<readonly GarmentStageProp[]>(() => document?.stageProps ?? [], [document])
  const selectedProp = useMemo<GarmentStageProp | null>(
    () => stageProps.find(prop => prop.id === selectedPropId) ?? null,
    [stageProps, selectedPropId],
  )
  const selectedAvatar = useMemo<GarmentAvatarPreset>(
    () => GARMENT_AVATAR_PRESETS.find(preset => preset.id === document?.avatarPreset) ?? GARMENT_AVATAR_PRESETS[0] as GarmentAvatarPreset,
    [document],
  )

  const stopSimulation = useCallback((): void => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    setSimRunning(false)
  }, [])

  useEffect(() => () => {
    if (timerRef.current !== null) clearInterval(timerRef.current)
    sceneRef.current?.dispose()
    sceneRef.current = null
  }, [])

  // 共享 3D 场景：设计内容（含舞台物件）变化时重建，多视图共用同一场景。
  const docKey = useMemo(() => (document === null ? '' : JSON.stringify([
    document.avatarPreset,
    document.avatarKind ?? 'abstract',
    document.arrangement,
    document.pieces,
    document.activeFabricId,
    document.fabrics,
    document.referenceModel?.url ?? '',
    document.referenceModel?.format ?? '',
    document.stageProps ?? [],
  ])), [document])

  useEffect(() => {
    if (document === null) return undefined
    const previous = sceneRef.current
    if (previous) previous.dispose()
    try {
      sceneRef.current = createGarmentScene(document)
      setSceneVersion(version => version + 1)
    } catch (cause) {
      sceneRef.current = null
      setViewportError(failure(L('构建 3D 服装场景失败', 'Failed to build 3D garment scene'), cause))
    }
    return () => {
      sceneRef.current?.dispose()
      sceneRef.current = null
    }
    // 只有设计内容变化才重建场景（模拟步进只改顶点，不触发这里）。
  }, [docKey])

  // 主视口视角同步到场景主相机（供快照导出使用）。
  useEffect(() => {
    const garmentScene = sceneRef.current
    if (!garmentScene) return
    setCameraView(garmentScene, cameraView)
    redrawAll()
  }, [cameraView, sceneVersion])

  const applyDocument = useCallback((next: GarmentDocument): void => {
    setDocument(next)
    setGarments(list => list.map((item) => {
      if (item.id !== next.id) return item
      return {
        ...item,
        title: next.title,
        updatedAt: next.updatedAt,
        artifactCount: next.artifacts.length,
        pieceCount: next.pieces.length,
      }
    }))
  }, [])

  // 环境与模板（项目无关）：进入时自动加载一次。
  const loadEnv = useCallback(async (): Promise<void> => {
    setBusy('env')
    setEnvError('')
    try {
      const [report, templateList] = await Promise.all([fetchGarmentEnv(), fetchGarmentTemplates()])
      setEnv(report)
      setTemplates(templateList)
      if (templateList.length > 0 && !templateList.some(item => item.id === templateId)) setTemplateId(templateList[0]?.id ?? '')
    } catch (cause) {
      setEnv(null)
      setEnvError(failure(L('读取内置引擎状态失败', 'Failed to read engine status'), cause))
    } finally {
      setBusy('')
    }
  }, [L, templateId])

  useEffect(() => {
    void loadEnv()
    // 只加载一次；templateId 变化不需要重拉。
  }, [])

  // 项目变化时重新加载款式列表并清空选中。
  useEffect(() => {
    stopSimulation()
    setSimFrame(0)
    setSimSummary('')
    if (!projectId) {
      setGarments([])
      setSelectedId('')
      setDocument(null)
      return
    }
    let cancelled = false
    setLoadError('')
    setSelectedId('')
    setDocument(null)
    setConfirmDelete(false)
    setLastArtifact(null)
    setExportError('')
    setError('')
    setSelectedPieceId('')
    fetchGarmentList(projectId)
      .then((list) => { if (!cancelled) setGarments(list) })
      .catch((cause: unknown) => { if (!cancelled) setLoadError(failure(L('读取款式列表失败', 'Failed to load garments'), cause)) })
    return () => { cancelled = true }
  }, [L, projectId, stopSimulation])

  const selectGarment = useCallback(async (garmentId: string): Promise<void> => {
    if (!projectId || garmentId === '') return
    stopSimulation()
    setSelectedId(garmentId)
    setBusy('open')
    setError('')
    setConfirmDelete(false)
    setLastArtifact(null)
    setExportError('')
    setViewportError('')
    setSimFrame(0)
    setSimSummary('')
    try {
      const next = await fetchGarment(projectId, garmentId)
      setDocument(next)
      setSelectedPieceId(next.pieces[0]?.id ?? '')
    } catch (cause) {
      setDocument(null)
      setError(failure(L('读取款式失败', 'Failed to open garment'), cause))
    } finally {
      setBusy('')
    }
  }, [L, projectId, stopSimulation])

  const create = useCallback(async (): Promise<void> => {
    if (!projectId) return
    stopSimulation()
    setBusy('create')
    setError('')
    try {
      const title = L(`未命名款式 ${garments.length + 1}`, `Untitled garment ${garments.length + 1}`)
      const created = await createGarment(projectId, title, templateId)
      setGarments(list => [{
        id: created.id,
        title: created.title,
        updatedAt: created.updatedAt,
        artifactCount: created.artifacts.length,
        pieceCount: created.pieces.length,
      }, ...list])
      setSelectedId(created.id)
      setDocument(created)
      setSelectedPieceId(created.pieces[0]?.id ?? '')
      setLastArtifact(null)
      setSimFrame(0)
      setSimSummary('')
      setTab('design')
      notify(L(`已新建款式：${created.title}`, `Created garment: ${created.title}`), 'success')
    } catch (cause) {
      setError(failure(L('创建款式失败', 'Failed to create garment'), cause))
    } finally {
      setBusy('')
    }
  }, [L, garments.length, notify, projectId, stopSimulation, templateId])

  const remove = useCallback(async (): Promise<void> => {
    if (!projectId || !document) return
    stopSimulation()
    setBusy('delete')
    setError('')
    try {
      const deleted = await deleteGarment(projectId, document.id)
      setGarments(list => list.filter(item => item.id !== deleted))
      setSelectedId('')
      setDocument(null)
      setConfirmDelete(false)
      setLastArtifact(null)
      notify(L(`已删除款式：${document.title}`, `Deleted garment: ${document.title}`), 'success')
    } catch (cause) {
      setError(failure(L('删除款式失败', 'Failed to delete garment'), cause))
    } finally {
      setBusy('')
    }
  }, [L, document, notify, projectId, stopSimulation])

  /** 释放旧的预览 blob URL 并设置新的图片文件。 */
  const replaceGen3dImage = useCallback((next: File | null): void => {
    setGen3dFile(next)
    setGen3dPreviewUrl((current) => {
      if (current !== '') URL.revokeObjectURL(current)
      return next === null ? '' : URL.createObjectURL(next)
    })
    setGen3dError('')
  }, [])

  // 卸载时释放预览 URL。
  useEffect(() => () => {
    if (gen3dPreviewUrl !== '') URL.revokeObjectURL(gen3dPreviewUrl)
  }, [gen3dPreviewUrl])

  /** 打开「图片生成 3D」面板并读取 3D 模型目录。 */
  const openGenerate3d = useCallback((): void => {
    setGen3dOpen(true)
    setGen3dError('')
    setGen3dCatalogError('')
    setGen3dMode(selectedId === '' ? 'create' : 'overlay')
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
        setGen3dCatalogError(errorText(cause))
      })
  }, [selectedId])

  const closeGenerate3d = useCallback((): void => {
    if (gen3dRunning) return
    setGen3dOpen(false)
    setGen3dError('')
  }, [gen3dRunning])

  /** 执行图片生成 3D：按模式决定是否带 garmentId，成功后刷新列表并选中结果款式。 */
  const runGenerate3d = useCallback(async (): Promise<void> => {
    if (gen3dRunning || !projectId) return
    if (gen3dFile === null) {
      setGen3dError(failure(L('生成 3D 模型失败', 'Failed to generate 3D model'),
        new Error(L('尚未选择图片，请先选择一张 PNG / JPEG / WebP 图片', 'No image selected; pick a PNG / JPEG / WebP image first'))))
      return
    }
    if (!isSupportedImageMime(gen3dFile.type)) {
      setGen3dError(failure(L('生成 3D 模型失败', 'Failed to generate 3D model'),
        new Error(L(`不支持的图片类型：${gen3dFile.type}。请上传 PNG、JPEG 或 WebP 图片`,
          `Unsupported image type: ${gen3dFile.type}. Upload a PNG, JPEG or WebP image`))))
      return
    }
    if (gen3dFile.size > MAX_IMAGE_BYTES) {
      setGen3dError(L(
        `图片超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB 上限：请压缩图片后重新选择`,
        `Image exceeds ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB: compress it and pick it again`,
      ))
      return
    }
    if (gen3dMode === 'overlay' && selectedId === '') {
      setGen3dError(L('没有选中的款式：请先在左侧选择一个款式，或改选「按图片新建款式」',
        'No garment selected: pick a garment on the left or choose Create garment from image'))
      return
    }
    setGen3dRunning(true)
    setGen3dError('')
    try {
      const imageBase64 = await readImageDataUrl(gen3dFile)
      const result = await generateGarment3d({
        projectId,
        ...(gen3dMode === 'overlay' ? { garmentId: selectedId } : {}),
        imageBase64,
        ...(gen3dFile.type ? { mime: gen3dFile.type } : {}),
        ...(gen3dPrompt.trim() ? { prompt: gen3dPrompt.trim() } : {}),
        ...(gen3dModel ? { model: gen3dModel } : {}),
      })
      if (!result.ok) {
        setGen3dError(result.error
          ? failure(L('生成 3D 模型失败', 'Failed to generate 3D model'), new Error(result.error))
          : L('生成 3D 模型失败：请检查所选模型与图片后重试', 'Failed to generate 3D model: check the model and image then retry'))
        return
      }
      const garment = result.garment
      if (garment !== undefined) {
        if (gen3dMode === 'create' || !garments.some(item => item.id === garment.id)) {
          const summary: GarmentSummary = {
            id: garment.id,
            title: garment.title,
            updatedAt: garment.updatedAt,
            artifactCount: garment.artifacts.length,
            pieceCount: garment.pieces.length,
          }
          setGarments(list => [summary, ...list.filter(item => item.id !== garment.id)])
        } else {
          setGarments(list => list.map(item => (item.id === garment.id
            ? {
              ...item,
              title: garment.title,
              updatedAt: garment.updatedAt,
              artifactCount: garment.artifacts.length,
              pieceCount: garment.pieces.length,
            }
            : item)))
        }
        stopSimulation()
        setSelectedId(garment.id)
        setDocument(garment)
        setSelectedPieceId(garment.pieces[0]?.id ?? '')
        setSimFrame(0)
        setSimSummary('')
        setLastArtifact(null)
        setViewportError('')
        setTab('design')
      } else {
        const list = await fetchGarmentList(projectId).catch(() => null)
        if (list !== null) setGarments(list)
      }
      notify(gen3dMode === 'overlay'
        ? L('已生成 3D 模型并登记为当前款式的参考模型', 'Generated 3D model and registered it as the garment reference model')
        : L('已按图片新建款式并登记生成的 3D 模型', 'Created a garment from the image with the generated 3D model'),
      'success')
      setGen3dOpen(false)
    } catch (cause) {
      setGen3dError(failure(L('生成 3D 模型失败', 'Failed to generate 3D model'), cause))
    } finally {
      setGen3dRunning(false)
    }
  }, [L, garments, gen3dFile, gen3dMode, gen3dModel, gen3dPrompt, gen3dRunning, notify, projectId, selectedId, stopSimulation])

  /** 保存文档（出错时在页面顶部提示，不丢失本地编辑）。 */
  const persist = useCallback(async (next: GarmentDocument, successText: string): Promise<GarmentDocument | null> => {
    try {
      const saved = await saveGarment(next)
      applyDocument(saved)
      notify(successText, 'success')
      return saved
    } catch (cause) {
      setError(failure(L('保存款式失败', 'Failed to save garment'), cause))
      return null
    }
  }, [L, applyDocument, notify])

  /** 修改文档（本地即时生效，供试衣与版型编辑）。 */
  const updateDocument = useCallback((updater: (current: GarmentDocument) => GarmentDocument): void => {
    setDocument(current => (current === null ? null : updater(current)))
  }, [])

  /** 更新某个舞台物件的字段。 */
  const updateProp = useCallback((propId: string, patch: Partial<GarmentStageProp>): void => {
    updateDocument(current => ({
      ...current,
      stageProps: (current.stageProps ?? []).map(prop => (prop.id === propId ? { ...prop, ...patch } : prop)),
    }))
  }, [updateDocument])

  /** 往 3D 场景里添加一个内置物体（人台基座 / 立方体 / 球体 / 圆柱体 / 圆锥体 / 平面）。 */
  const addBuiltinProp = useCallback((kind: Exclude<GarmentStagePropKind, 'model'>): void => {
    if (document === null) return
    const item = findPropCatalogItem(kind)
    const count = (document.stageProps ?? []).filter(prop => prop.kind === kind).length + 1
    const base = makeStageProp({ kind })
    const prop: GarmentStageProp = {
      ...base,
      name: item === undefined ? `${kind} ${count}` : `${L(item.labelZh, item.labelEn)} ${count}`,
    }
    updateDocument(current => ({ ...current, stageProps: [...(current.stageProps ?? []), prop] }))
    setSelectedPropId(prop.id)
    setPropError('')
  }, [L, document, updateDocument])

  /** 把本机 3D 模型（GLB / GLTF / FBX）上传到宿主并登记为款式的舞台物件。 */
  const importStageModel = useCallback(async (file: File): Promise<void> => {
    if (document === null || projectId === '') return
    const format = file.name.toLowerCase().split('.').pop() ?? ''
    if (format !== 'glb' && format !== 'gltf' && format !== 'fbx') {
      setPropError(L('只支持 GLB / GLTF / FBX 模型文件，请重新选择', 'Only GLB / GLTF / FBX model files are supported; pick another file'))
      return
    }
    setModelImporting(true)
    setPropError('')
    try {
      const base64 = await blobToBase64(file)
      const result = await importGarmentModel({
        projectId,
        garmentId: document.id,
        base64,
        format,
        name: file.name,
      })
      setDocument(result.garment)
      setSelectedPropId(result.prop.id)
      notify(L(`已导入 3D 模型：${result.prop.name}`, `Imported 3D model: ${result.prop.name}`), 'success')
    } catch (cause) {
      setPropError(failure(L('导入 3D 模型失败', 'Failed to import 3D model'), cause))
    } finally {
      setModelImporting(false)
    }
  }, [L, document, notify, projectId])

  /** 删除一个舞台物件。 */
  const removeProp = useCallback((propId: string): void => {
    updateDocument(current => ({
      ...current,
      stageProps: (current.stageProps ?? []).filter(prop => prop.id !== propId),
    }))
    if (selectedPropId === propId) setSelectedPropId('')
  }, [selectedPropId, updateDocument])

  // 布料模拟：在浏览器端按帧推进 PBD 并刷新 3D 视口。
  const toggleSimulation = useCallback((): void => {
    if (simRunning) {
      stopSimulation()
      return
    }
    if (!sceneRef.current) {
      setViewportError(L('3D 场景尚未就绪，请等待视口加载完成后再开始模拟', '3D scene is not ready yet; wait for the viewport then start simulation'))
      return
    }
    setSimRunning(true)
    timerRef.current = setInterval(() => {
      const garmentScene = sceneRef.current
      if (!garmentScene) return
      stepGarmentScene(garmentScene)
      redrawAll()
      setSimFrame(frame => frame + 1)
    }, 33)
  }, [L, redrawAll, simRunning, stopSimulation])

  const resetSimulation = useCallback((): void => {
    stopSimulation()
    const garmentScene = sceneRef.current
    if (garmentScene && document) {
      resetGarmentScene(garmentScene, document)
      redrawAll()
    }
    setSimFrame(0)
    setSimSummary('')
  }, [document, redrawAll, stopSimulation])

  // 宿主端模拟（工具/无界面环境用）：统计片数与顶点数。
  const runHostSimulation = useCallback(async (): Promise<void> => {
    if (!projectId || !document) return
    stopSimulation()
    setBusy('simulate')
    setSimSummary('')
    try {
      const summary = await simulateGarment(projectId, document.id, document.simulate.iterations)
      setSimSummary(L(
        `宿主端解算完成：${summary.frames} 帧 · ${summary.pieces} 个版片 · ${summary.vertices} 个顶点`,
        `Host solve finished: ${summary.frames} frames · ${summary.pieces} pieces · ${summary.vertices} vertices`,
      ))
      notify(L('宿主端布料模拟完成', 'Host cloth simulation finished'), 'success')
    } catch (cause) {
      setSimSummary(failure(L('宿主端模拟失败', 'Host simulation failed'), cause))
    } finally {
      setBusy('')
    }
  }, [L, document, notify, projectId, stopSimulation])

  // 导出：模型/纸样由宿主生成；快照/视频由浏览器渲染后上传（复用导演台的渲染与 WebCodecs 编码）。
  const runExport = useCallback(async (): Promise<void> => {
    if (!projectId || !document) return
    setBusy('export')
    setExportError('')
    try {
      const option = EXPORT_FORMATS.find(item => item.value === exportFormat)
      let base64: string | undefined
      if (exportFormat === 'snapshot') {
        if (!sceneRef.current) throw new Error(L('3D 场景尚未就绪，请等待视口加载完成后重试', '3D scene is not ready yet; wait for the viewport and retry'))
        base64 = renderSnapshot(sceneRef.current)
        if (!base64) throw new Error(L('当前环境无法渲染 3D 快照（WebGL 不可用）', 'Cannot render a 3D snapshot in this environment (WebGL unavailable)'))
      } else if (option?.needsRender && exportFormat === 'previewVideo') {
        const rendered = await renderSimulationVideo(document, { frames: 48, fps: 12 })
        if (!rendered) throw new Error(L('当前环境不支持视频编码（WebCodecs 不可用），请改用「3D 快照」导出', 'Video encoding (WebCodecs) is unavailable here; export a 3D snapshot instead'))
        base64 = await blobToBase64(rendered.blob)
      }
      const artifact = await exportGarment({
        projectId,
        garmentId: document.id,
        format: exportFormat,
        ...(simFrame > 0 ? { frame: simFrame } : {}),
        ...(base64 === undefined ? {} : { base64 }),
      })
      setLastArtifact(artifact)
      const next: GarmentDocument = {
        ...document,
        updatedAt: new Date().toISOString(),
        artifacts: [artifact, ...document.artifacts.filter(item => item.file !== artifact.file)],
      }
      await persist(next, L('导出成功', 'Export succeeded'))
    } catch (cause) {
      setExportError(failure(L('导出失败', 'Export failed'), cause))
    } finally {
      setBusy('')
    }
  }, [L, document, exportFormat, persist, projectId, simFrame])

  const busyLabel = busy === '' ? '' : L('正在处理…', 'Working…')
  const envItems: readonly GarmentEnvItem[] = env === null ? [] : envItemsOf(env, L)
  const envHints = env === null ? [] : envHintsOf(env, L)
  const tabLabel = (id: GarmentTab): string => {
    const found = GARMENT_TABS.find(item => item.id === id)
    return found === undefined ? id : L(found.labelZh, found.labelEn)
  }
  const artifactHint = L(
    '产物已保存到项目目录并登记到素材库，可在「画布 → 3D 服装素材节点」与「AI 图像创作」中使用。',
    'Artifacts are saved to the project and registered in the library; use them in Canvas → 3D garment assets node and AI image studio.',
  )

  const topbar = (
    <div className={cx(styles, 'topbar')}>
      <span className={cx(styles, 'title')}>{L('3D 服装设计', '3D garment design')}</span>
      <span className={cx(styles, 'projectName')} title={projectId}>
        {projectId ? L(`项目：${projectId}`, `Project: ${projectId}`) : L('未选择项目', 'No project selected')}
      </span>
      <span className={cx(styles, 'spacer')} />
      <button
        type="button"
        className={cx(styles, 'button')}
        disabled={busy !== '' || projectId === '' || gen3dRunning}
        aria-label={L('图片生成 3D 模型', 'Generate 3D model from image')}
        onClick={openGenerate3d}
      >
        {L('图片生成 3D', 'Image to 3D')}
      </button>
      {document ? (
        <button
          type="button"
          className={cx(styles, 'button')}
          disabled={busy !== ''}
          onClick={() => { void persist(document, L('已保存', 'Saved')) }}
        >
          {L('保存', 'Save')}
        </button>
      ) : null}
      <button
        type="button"
        className={cx(styles, 'button')}
        disabled={busy !== ''}
        aria-label={L('重新检测内置引擎', 'Re-check built-in engine')}
        onClick={() => { void loadEnv() }}
      >
        {busy === 'env' ? L('正在检测…', 'Checking…') : L('重新检测', 'Refresh')}
      </button>
      <button
        type="button"
        className={cx(styles, 'button')}
        aria-label={L('返回', 'Back')}
        onClick={onBack}
      >
        ← {L('返回', 'Back')}
      </button>
    </div>
  )

  const envBar = (
    <div className={cx(styles, 'envBar')} role="group" aria-label={L('内置引擎状态', 'Built-in engine status')}>
      {envItems.map(item => (
        <span key={item.id} className={cx(styles, 'envItem')} title={item.detail}>
          <span className={cx(styles, 'envDot', item.ok ? 'envDotOk' : 'envDotBad')} aria-hidden="true" />
          <span>{item.label}</span>
          <span className={cx(styles, 'badge', item.ok ? 'badgeOk' : 'badgeBad')}>
            {item.ok ? L('就绪', 'Ready') : L('不可用', 'Unavailable')}
          </span>
        </span>
      ))}
      {envError ? <div className={cx(styles, 'errorBox')} role="alert">{envError}</div> : null}
      {envHints.map((hint, index) => (
        <div key={`hint-${index}`} className={cx(styles, 'envHint')}>{hint}</div>
      ))}
    </div>
  )

  const sidebar = (
    <div className={cx(styles, 'sidebar')}>
      <div className={cx(styles, 'sidebarHeader')}>
        <span>{L('款式列表', 'Garments')}</span>
        <button
          type="button"
          className={cx(styles, 'button', 'buttonPrimary')}
          disabled={busy !== '' || projectId === ''}
          onClick={() => { void create() }}
        >
          {busy === 'create' ? L('正在新建…', 'Creating…') : L('新建款式', 'New garment')}
        </button>
      </div>
      {templates.length > 0 ? (
        <label className={cx(styles, 'field')}>
          <span className={cx(styles, 'fieldLabel')}>{L('新建时使用的版型模板', 'Pattern template for new garment')}</span>
          <select
            className={cx(styles, 'select')}
            value={templateId}
            aria-label={L('新建时使用的版型模板', 'Pattern template for new garment')}
            onChange={(event) => { setTemplateId(event.target.value) }}
          >
            {templates.map(template => (
              <option key={template.id} value={template.id}>
                {locale.toLowerCase().startsWith('zh') ? template.name : template.nameEn}（{template.pieceCount} {L('片', 'pieces')}）
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className={cx(styles, 'garmentList')}>
        {loadError ? <div className={cx(styles, 'errorBox')} role="alert">{loadError}</div> : null}
        {garments.length === 0 && !loadError ? (
          <div className={cx(styles, 'sidebarEmpty')}>
            {L('这个项目还没有 3D 服装设计，点击「新建款式」开始。', 'No 3D garment designs in this project yet. Click New garment to start.')}
          </div>
        ) : null}
        {garments.map(item => (
          <button
            key={item.id}
            type="button"
            className={cx(styles, 'garmentItem', item.id === selectedId ? 'garmentItemActive' : null)}
            aria-pressed={item.id === selectedId}
            disabled={busy !== ''}
            onClick={() => { void selectGarment(item.id) }}
          >
            <span className={cx(styles, 'garmentTitle')}>{item.title}</span>
            <span className={cx(styles, 'garmentMeta')}>
              <span>{formatTime(item.updatedAt) || L('未保存', 'Not saved')}</span>
              <span>{L(`${item.artifactCount} 个产物`, `${item.artifactCount} artifacts`)}</span>
            </span>
          </button>
        ))}
      </div>
      {document ? (
        <div className={cx(styles, 'sidebarHeader')}>
          {confirmDelete
            ? (
              <>
                <span className={cx(styles, 'hintBox')} role="status">
                  {L('删除后款式文档与产物不可恢复，确定删除？', 'Deleting removes the garment document and artifacts. Delete anyway?')}
                </span>
                <button
                  type="button"
                  className={cx(styles, 'button', 'buttonDanger')}
                  disabled={busy !== ''}
                  onClick={() => { setConfirmDelete(false); void remove() }}
                >
                  {busy === 'delete' ? L('正在删除…', 'Deleting…') : L('确认删除', 'Confirm delete')}
                </button>
                <button
                  type="button"
                  className={cx(styles, 'button')}
                  disabled={busy !== ''}
                  onClick={() => { setConfirmDelete(false) }}
                >
                  {L('取消', 'Cancel')}
                </button>
              </>
            )
            : (
              <button
                type="button"
                className={cx(styles, 'button', 'buttonDanger')}
                disabled={busy !== ''}
                onClick={() => { setConfirmDelete(true) }}
              >
                {L('删除当前款式', 'Delete garment')}
              </button>
            )}
        </div>
      ) : null}
    </div>
  )

  /** 产物预览（图片 / 视频 / 链接）。 */
  const renderArtifact = (artifact: GarmentArtifact, keyPrefix: string): ReturnType<typeof createElement> => (
    <div key={`${keyPrefix}-${artifact.file}`} className={cx(styles, 'section')}>
      <div className={cx(styles, 'row')}>
        <span className={cx(styles, 'badge')}>{artifact.format}</span>
        <span className={cx(styles, 'badge')}>{artifact.source}</span>
        {artifact.bytes !== undefined ? <span className={cx(styles, 'badge')}>{formatBytes(artifact.bytes)}</span> : null}
        <span className={cx(styles, 'hintBox')}>{formatTime(artifact.createdAt)}</span>
      </div>
      <div className={cx(styles, 'output')}>{artifact.file}</div>
      {isImageArtifact(artifact.format, artifact.url) ? (
        <img className={cx(styles, 'preview')} src={artifact.url} alt={artifact.file} />
      ) : null}
      {isVideoArtifact(artifact.format, artifact.url) ? (
        <video className={cx(styles, 'preview')} src={artifact.url} controls preload="metadata" />
      ) : null}
      <a className={cx(styles, 'link')} href={artifact.url} target="_blank" rel="noreferrer">
        {artifact.url}
      </a>
    </div>
  )

  const fittingPanel = document ? (
    <>
      <div className={cx(styles, 'section')}>
        <div className={cx(styles, 'row')}>
          <span className={cx(styles, 'sectionTitle')}>{L('3D 试衣', '3D fitting')}</span>
          <span className={cx(styles, 'badge')}>{L(`体型：${selectedAvatar.heightCm}cm`, `Body: ${selectedAvatar.heightCm}cm`)}</span>
          {simFrame > 0 ? <span className={cx(styles, 'badge')}>{L(`模拟 ${simFrame} 帧`, `Sim ${simFrame} frames`)}</span> : null}
          <span className={cx(styles, 'spacer')} />
          <button
            type="button"
            className={cx(styles, 'button', 'buttonPrimary')}
            disabled={busy !== ''}
            onClick={toggleSimulation}
          >
            {simRunning ? L('暂停模拟', 'Pause simulation') : L('开始模拟', 'Start simulation')}
          </button>
          <button
            type="button"
            className={cx(styles, 'button')}
            disabled={busy !== ''}
            onClick={resetSimulation}
          >
            {L('重置', 'Reset')}
          </button>
        </div>
        <div className={cx(styles, 'row')} role="group" aria-label={L('视角', 'Camera view')}>
          {CAMERA_VIEWS.map(view => (
            <button
              key={view.id}
              type="button"
              className={cx(styles, 'button', cameraView === view.id ? 'buttonPrimary' : null)}
              aria-pressed={cameraView === view.id}
              onClick={() => { setCameraViewState(view.id) }}
            >
              {L(view.labelZh, view.labelEn)}
            </button>
          ))}
        </div>
        {viewportError ? <div className={cx(styles, 'errorBox')} role="alert">{viewportError}</div> : null}
        <div className={cx(styles, 'hintBox')}>
          {L(
            `当前体型：身高 ${selectedAvatar.heightCm}cm · 胸围 ${selectedAvatar.bustCm}cm · 腰围 ${selectedAvatar.waistCm}cm · 臀围 ${selectedAvatar.hipCm}cm`,
            `Body: height ${selectedAvatar.heightCm}cm · bust ${selectedAvatar.bustCm}cm · waist ${selectedAvatar.waistCm}cm · hip ${selectedAvatar.hipCm}cm`,
          )}
        </div>
        {document.referenceModel ? (
          <div className={cx(styles, 'row')} data-testid="garment-reference-model">
            <span className={cx(styles, 'badge')}>{L('参考模型', 'Reference model')}</span>
            <span className={cx(styles, 'badge')}>{document.referenceModel.format}</span>
            <span className={cx(styles, 'artifactPath')} title={document.referenceModel.file}>{document.referenceModel.file}</span>
            <a className={cx(styles, 'link')} href={document.referenceModel.url} target="_blank" rel="noreferrer">
              {L('新窗口打开', 'Open in new window')}
            </a>
            <span className={cx(styles, 'hintBox')}>
              {isReferenceModelFormat(document.referenceModel.format)
                ? L('已在 3D 试衣视口半透明叠加显示。', 'Shown translucent in the 3D fitting viewport.')
                : L('该格式无法在视口叠加显示。', 'This format cannot be overlaid in the viewport.')}
            </span>
          </div>
        ) : null}
      </div>
      <div className={cx(styles, 'section')}>
        <div className={cx(styles, 'sectionTitle')}>{L('人体与摆位', 'Avatar & placement')}</div>
        <div className={cx(styles, 'hintBox')} data-testid="garment-fitting-hint">
          {L(
            '服装已自动套在人体上：选择版型模板或版片后即可在 3D 试衣视口中看到上身效果。可切换体型预设与人体模型（抽象人结构模型 / 真人模型），并调整缩放、离地高度与旋转来查看不同穿着效果。',
            'Garments are fitted to the body automatically: pick a pattern template or pieces and the result shows in the 3D fitting viewport. Switch body presets and avatar models (abstract body model / human model), then tune scale, offset and rotation to preview the fit.',
          )}
        </div>
        <div className={cx(styles, 'row')} role="group" aria-label={L('人体模型', 'Avatar model')} data-testid="garment-avatar-kind">
          <span className={cx(styles, 'fieldLabel')}>{L('人体模型', 'Avatar model')}</span>
          {AVATAR_KINDS.map(kind => (
            <button
              key={kind.id}
              type="button"
              className={cx(styles, 'button', avatarKindOf(document) === kind.id ? 'buttonPrimary' : null)}
              aria-pressed={avatarKindOf(document) === kind.id}
              aria-label={L(kind.labelZh, kind.labelEn)}
              data-testid={`garment-avatar-kind-${kind.id}`}
              onClick={() => {
                updateDocument(current => ({ ...current, avatarKind: kind.id }))
              }}
            >
              {L(kind.labelZh, kind.labelEn)}
            </button>
          ))}
        </div>
        <div className={cx(styles, 'row')}>
          <label className={cx(styles, 'field')}>
            <span className={cx(styles, 'fieldLabel')}>{L('体型预设', 'Body preset')}</span>
            <select
              className={cx(styles, 'select')}
              value={document.avatarPreset}
              aria-label={L('体型预设', 'Body preset')}
              onChange={(event) => {
                updateDocument(current => ({ ...current, avatarPreset: event.target.value }))
              }}
            >
              {GARMENT_AVATAR_PRESETS.map(preset => (
                <option key={preset.id} value={preset.id}>
                  {L(`身高 ${preset.heightCm}cm`, `Height ${preset.heightCm}cm`)}（{preset.id}）
                </option>
              ))}
            </select>
          </label>
          <label className={cx(styles, 'field')}>
            <span className={cx(styles, 'fieldLabel')}>{L('缩放', 'Scale')}</span>
            <input
              className={cx(styles, 'input', 'numberInput')}
              type="number"
              step={0.01}
              min={0.6}
              max={1.4}
              aria-label={L('缩放', 'Scale')}
              value={document.arrangement.scale}
              onChange={(event) => {
                const value = Number(event.target.value)
                if (!Number.isFinite(value)) return
                updateDocument(current => ({
                  ...current,
                  arrangement: { ...current.arrangement, scale: Math.min(1.6, Math.max(0.5, value)) },
                }))
              }}
            />
          </label>
          <label className={cx(styles, 'field')}>
            <span className={cx(styles, 'fieldLabel')}>{L('离地高度（米）', 'Offset Y (m)')}</span>
            <input
              className={cx(styles, 'input', 'numberInput')}
              type="number"
              step={0.05}
              aria-label={L('离地高度（米）', 'Offset Y (m)')}
              value={document.arrangement.offsetY}
              onChange={(event) => {
                const value = Number(event.target.value)
                if (!Number.isFinite(value)) return
                updateDocument(current => ({ ...current, arrangement: { ...current.arrangement, offsetY: value } }))
              }}
            />
          </label>
          <label className={cx(styles, 'field')}>
            <span className={cx(styles, 'fieldLabel')}>{L('旋转（度）', 'Rotation (deg)')}</span>
            <input
              className={cx(styles, 'input', 'numberInput')}
              type="number"
              step={15}
              aria-label={L('旋转（度）', 'Rotation (deg)')}
              value={document.arrangement.rotationDeg}
              onChange={(event) => {
                const value = Number(event.target.value)
                if (!Number.isFinite(value)) return
                updateDocument(current => ({ ...current, arrangement: { ...current.arrangement, rotationDeg: value } }))
              }}
            />
          </label>
          <label className={cx(styles, 'field')}>
            <span className={cx(styles, 'fieldLabel')}>{L('显示人体', 'Show avatar')}</span>
            <input
              type="checkbox"
              checked={document.arrangement.showAvatar}
              aria-label={L('显示人体', 'Show avatar')}
              onChange={(event) => {
                const checked = event.target.checked
                updateDocument(current => ({ ...current, arrangement: { ...current.arrangement, showAvatar: checked } }))
              }}
            />
          </label>
        </div>
      </div>
      <div className={cx(styles, 'section')} data-testid="garment-stage-props">
        <div className={cx(styles, 'sectionTitle')}>{L('舞台物件', 'Stage props')}</div>
        <div className={cx(styles, 'hintBox')}>
          {L(
            '在 3D 场景里放置内置物体（人台基座、立方体、球体等），或导入外部 GLB / GLTF / FBX 模型；选中后可调整位置、旋转、缩放与颜色。',
            'Place built-in objects (pedestal, box, sphere…) in the 3D scene, or import an external GLB / GLTF / FBX model; select one to edit position, rotation, scale and color.',
          )}
        </div>
        <div className={cx(styles, 'row')} role="group" aria-label={L('添加内置物体', 'Add built-in object')}>
          {PROP_CATALOG.map(item => (
            <button
              key={item.kind}
              type="button"
              className={cx(styles, 'button')}
              disabled={busy !== ''}
              data-testid={`garment-add-prop-${item.kind}`}
              onClick={() => { addBuiltinProp(item.kind) }}
            >
              + {L(item.labelZh, item.labelEn)}
            </button>
          ))}
          <button
            type="button"
            className={cx(styles, 'button')}
            disabled={busy !== '' || modelImporting}
            data-testid="garment-import-model-button"
            onClick={() => { modelInputRef.current?.click() }}
          >
            {modelImporting ? L('正在导入模型…', 'Importing model…') : L('导入 3D 模型', 'Import 3D model')}
          </button>
          <input
            ref={modelInputRef}
            type="file"
            accept=".glb,.gltf,.fbx"
            className={cx(styles, 'hiddenInput')}
            aria-label={L('选择 3D 模型文件', 'Choose a 3D model file')}
            data-testid="garment-import-model-input"
            disabled={modelImporting}
            onChange={(event) => {
              const picked = event.target.files?.[0]
              if (picked) void importStageModel(picked)
              event.target.value = ''
            }}
          />
        </div>
        {propError ? <div className={cx(styles, 'errorBox')} role="alert">{propError}</div> : null}
        {stageProps.length === 0
          ? <div className={cx(styles, 'hintBox')}>{L('还没有放置任何物件。', 'No props placed yet.')}</div>
          : (
            <div className={cx(styles, 'pieceList')} role="list" aria-label={L('舞台物件列表', 'Stage prop list')}>
              {stageProps.map(prop => (
                <div key={prop.id} role="listitem" className={cx(styles, 'pieceItem', prop.id === selectedPropId ? 'pieceItemActive' : null)}>
                  <button
                    type="button"
                    className={cx(styles, 'pieceSelect')}
                    aria-pressed={prop.id === selectedPropId}
                    data-testid={`garment-prop-select-${prop.id}`}
                    onClick={() => { setSelectedPropId(prop.id) }}
                  >
                    <span className={cx(styles, 'garmentTitle')}>{prop.name}</span>
                    <span className={cx(styles, 'garmentMeta')}>
                      {L(
                        `${prop.kind} · 位置 (${prop.position.map(v => v.toFixed(2)).join(', ')})`,
                        `${prop.kind} · at (${prop.position.map(v => v.toFixed(2)).join(', ')})`,
                      )}
                    </span>
                  </button>
                  <label className={cx(styles, 'pieceToggle')}>
                    <input
                      type="checkbox"
                      checked={prop.visible}
                      aria-label={L(`显示 ${prop.name}`, `Show ${prop.name}`)}
                      onChange={(event) => { updateProp(prop.id, { visible: event.target.checked }) }}
                    />
                    <span>{L('显示', 'Show')}</span>
                  </label>
                  <button
                    type="button"
                    className={cx(styles, 'button', 'buttonDanger')}
                    aria-label={L(`删除 ${prop.name}`, `Delete ${prop.name}`)}
                    data-testid={`garment-prop-remove-${prop.id}`}
                    onClick={() => { removeProp(prop.id) }}
                  >
                    {L('删除', 'Delete')}
                  </button>
                </div>
              ))}
            </div>
          )}
        {selectedProp ? (
          <div className={cx(styles, 'section')} data-testid="garment-prop-editor">
            <div className={cx(styles, 'sectionTitle')}>
              {L(`编辑物件：${selectedProp.name}`, `Edit prop: ${selectedProp.name}`)}
            </div>
            {(['position', 'rotation', 'scale'] as const).map(field => (
              <div key={field} className={cx(styles, 'row')} role="group"
                aria-label={field === 'position' ? L('位置', 'Position') : field === 'rotation' ? L('旋转', 'Rotation') : L('缩放', 'Scale')}>
                <span className={cx(styles, 'fieldLabel')}>
                  {field === 'position' ? L('位置', 'Position') : field === 'rotation' ? L('旋转（度）', 'Rotation (deg)') : L('缩放', 'Scale')}
                </span>
                {[0, 1, 2].map(axis => (
                  <input
                    key={axis}
                    className={cx(styles, 'input', 'numberInput', 'axisInput')}
                    type="number"
                    step={field === 'position' ? 0.05 : field === 'rotation' ? 15 : 0.05}
                    aria-label={`${
                      field === 'position' ? L('位置', 'Position') : field === 'rotation' ? L('旋转', 'Rotation') : L('缩放', 'Scale')
                    } ${'XYZ'[axis]}`}
                    value={selectedProp[field][axis]}
                    onChange={(event) => {
                      const value = Number(event.target.value)
                      if (!Number.isFinite(value)) return
                      const next = [...selectedProp[field]] as [number, number, number]
                      next[axis] = value
                      updateProp(selectedProp.id, { [field]: next })
                    }}
                  />
                ))}
              </div>
            ))}
            <div className={cx(styles, 'row')}>
              <label className={cx(styles, 'field')}>
                <span className={cx(styles, 'fieldLabel')}>{L('颜色', 'Color')}</span>
                <input
                  type="color"
                  aria-label={L('物件颜色', 'Prop color')}
                  value={selectedProp.color}
                  onChange={(event) => { updateProp(selectedProp.id, { color: event.target.value }) }}
                />
              </label>
              <button
                type="button"
                className={cx(styles, 'button')}
                onClick={() => {
                  updateProp(selectedProp.id, { position: [0.55, 0.25, 0], rotation: [0, 0, 0], scale: [1, 1, 1] })
                }}
              >
                {L('重置变换', 'Reset transform')}
              </button>
            </div>
          </div>
        ) : null}
      </div>
      {document.pieces.length === 0 ? (
        <div className={cx(styles, 'hintBox')}>
          {L('这个款式还没有版片，请在「版型」页签添加。', 'This garment has no pieces; add some in the Pattern tab.')}
        </div>
      ) : null}
    </>
  ) : null

  const patternPanel = document ? (
    <>
      <div className={cx(styles, 'section')}>
        <div className={cx(styles, 'row')}>
          <span className={cx(styles, 'sectionTitle')}>{L('版型片区', 'Pattern pieces')}</span>
          <span className={cx(styles, 'spacer')} />
          <button
            type="button"
            className={cx(styles, 'button')}
            disabled={busy !== ''}
            onClick={() => {
              const index = document.pieces.length + 1
              const piece: GarmentPatternPiece = {
                id: `piece_${Date.now().toString(36)}`,
                name: L(`新片 ${index}`, `Piece ${index}`),
                region: 'skirt',
                spanDeg: 360,
                startRatio: 0,
                endRatio: 0.6,
                ease: 0.04,
                outline: [{ x: 0.1, y: 0.05 }, { x: 0.9, y: 0.05 }, { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 }],
                visible: true,
              }
              updateDocument(current => ({ ...current, pieces: [...current.pieces, piece] }))
              setSelectedPieceId(piece.id)
            }}
          >
            {L('添加版片', 'Add piece')}
          </button>
        </div>
        <div className={cx(styles, 'pieceList')} role="list">
          {document.pieces.map(piece => (
            <div key={piece.id} role="listitem" className={cx(styles, 'pieceItem', piece.id === selectedPiece?.id ? 'pieceItemActive' : null)}>
              <button
                type="button"
                className={cx(styles, 'pieceSelect')}
                aria-pressed={piece.id === selectedPiece?.id}
                onClick={() => { setSelectedPieceId(piece.id) }}
              >
                <span className={cx(styles, 'garmentTitle')}>{piece.name}</span>
                <span className={cx(styles, 'garmentMeta')}>
                  {L(
                    `${REGIONS.find(region => region.id === piece.region)?.zh ?? piece.region} · 覆盖 ${Math.round(piece.spanDeg)}° · 松量 ${Math.round(piece.ease * 100)}cm`,
                    `${REGIONS.find(region => region.id === piece.region)?.en ?? piece.region} · ${Math.round(piece.spanDeg)}° · ease ${Math.round(piece.ease * 100)}cm`,
                  )}
                </span>
              </button>
              <label className={cx(styles, 'pieceToggle')}>
                <input
                  type="checkbox"
                  checked={piece.visible}
                  aria-label={L(`显示 ${piece.name}`, `Show ${piece.name}`)}
                  onChange={(event) => {
                    const visible = event.target.checked
                    updateDocument(current => ({
                      ...current,
                      pieces: current.pieces.map(item => (item.id === piece.id ? { ...item, visible } : item)),
                    }))
                  }}
                />
                <span>{L('显示', 'Show')}</span>
              </label>
              <button
                type="button"
                className={cx(styles, 'button', 'buttonDanger')}
                disabled={busy !== ''}
                aria-label={L(`删除 ${piece.name}`, `Delete ${piece.name}`)}
                onClick={() => {
                  updateDocument(current => ({
                    ...current,
                    pieces: current.pieces.filter(item => item.id !== piece.id),
                    sewings: current.sewings.filter(sewing => sewing.fromPieceId !== piece.id && sewing.toPieceId !== piece.id),
                  }))
                  if (selectedPieceId === piece.id) setSelectedPieceId('')
                }}
              >
                {L('删除', 'Delete')}
              </button>
            </div>
          ))}
        </div>
      </div>
      {selectedPiece ? (
        <div className={cx(styles, 'section')}>
          <div className={cx(styles, 'sectionTitle')}>{L(`编辑版片：${selectedPiece.name}`, `Edit piece: ${selectedPiece.name}`)}</div>
          <div className={cx(styles, 'row')}>
            <label className={cx(styles, 'field')}>
              <span className={cx(styles, 'fieldLabel')}>{L('名称', 'Name')}</span>
              <input
                className={cx(styles, 'input')}
                value={selectedPiece.name}
                aria-label={L('版片名称', 'Piece name')}
                onChange={(event) => {
                  const name = event.target.value
                  updateDocument(current => ({
                    ...current,
                    pieces: current.pieces.map(item => (item.id === selectedPiece.id ? { ...item, name } : item)),
                  }))
                }}
              />
            </label>
            <label className={cx(styles, 'field')}>
              <span className={cx(styles, 'fieldLabel')}>{L('覆盖区域', 'Region')}</span>
              <select
                className={cx(styles, 'select')}
                value={selectedPiece.region}
                aria-label={L('覆盖区域', 'Region')}
                onChange={(event) => {
                  const region = event.target.value as GarmentPatternRegion
                  updateDocument(current => ({
                    ...current,
                    pieces: current.pieces.map(item => (item.id === selectedPiece.id ? { ...item, region } : item)),
                  }))
                }}
              >
                {REGIONS.map(region => (
                  <option key={region.id} value={region.id}>{L(region.zh, region.en)}</option>
                ))}
              </select>
            </label>
            <label className={cx(styles, 'field')}>
              <span className={cx(styles, 'fieldLabel')}>{L('包裹角度（度）', 'Span (deg)')}</span>
              <input
                className={cx(styles, 'input', 'numberInput')}
                type="number"
                min={10}
                max={360}
                step={10}
                aria-label={L('包裹角度（度）', 'Span (deg)')}
                value={selectedPiece.spanDeg}
                onChange={(event) => {
                  const value = Number(event.target.value)
                  if (!Number.isFinite(value)) return
                  updateDocument(current => ({
                    ...current,
                    pieces: current.pieces.map(item => (
                      item.id === selectedPiece.id ? { ...item, spanDeg: Math.min(360, Math.max(10, value)) } : item
                    )),
                  }))
                }}
              />
            </label>
            <label className={cx(styles, 'field')}>
              <span className={cx(styles, 'fieldLabel')}>{L('松量（米）', 'Ease (m)')}</span>
              <input
                className={cx(styles, 'input', 'numberInput')}
                type="number"
                min={0}
                max={0.5}
                step={0.005}
                aria-label={L('松量（米）', 'Ease (m)')}
                value={selectedPiece.ease}
                onChange={(event) => {
                  const value = Number(event.target.value)
                  if (!Number.isFinite(value)) return
                  updateDocument(current => ({
                    ...current,
                    pieces: current.pieces.map(item => (
                      item.id === selectedPiece.id ? { ...item, ease: Math.min(0.5, Math.max(0, value)) } : item
                    )),
                  }))
                }}
              />
            </label>
            <label className={cx(styles, 'field')}>
              <span className={cx(styles, 'fieldLabel')}>{L('起始比例', 'Start ratio')}</span>
              <input
                className={cx(styles, 'input', 'numberInput')}
                type="number"
                min={0}
                max={1}
                step={0.05}
                aria-label={L('起始比例', 'Start ratio')}
                value={selectedPiece.startRatio}
                onChange={(event) => {
                  const value = Number(event.target.value)
                  if (!Number.isFinite(value)) return
                  updateDocument(current => ({
                    ...current,
                    pieces: current.pieces.map(item => (
                      item.id === selectedPiece.id ? { ...item, startRatio: Math.min(1, Math.max(0, value)) } : item
                    )),
                  }))
                }}
              />
            </label>
            <label className={cx(styles, 'field')}>
              <span className={cx(styles, 'fieldLabel')}>{L('终止比例', 'End ratio')}</span>
              <input
                className={cx(styles, 'input', 'numberInput')}
                type="number"
                min={0}
                max={1}
                step={0.05}
                aria-label={L('终止比例', 'End ratio')}
                value={selectedPiece.endRatio}
                onChange={(event) => {
                  const value = Number(event.target.value)
                  if (!Number.isFinite(value)) return
                  updateDocument(current => ({
                    ...current,
                    pieces: current.pieces.map(item => (
                      item.id === selectedPiece.id ? { ...item, endRatio: Math.min(1, Math.max(0, value)) } : item
                    )),
                  }))
                }}
              />
            </label>
          </div>
        </div>
      ) : null}
    </>
  ) : null

  const fabricPanel = document ? (
    <>
      <div className={cx(styles, 'section')}>
        <div className={cx(styles, 'row')}>
          <span className={cx(styles, 'sectionTitle')}>{L('面料库', 'Fabric library')}</span>
          <span className={cx(styles, 'spacer')} />
          <button
            type="button"
            className={cx(styles, 'button')}
            disabled={busy !== ''}
            onClick={() => {
              const fabric: GarmentFabric = {
                id: `fabric_${Date.now().toString(36)}`,
                name: L(`新面料 ${document.fabrics.length + 1}`, `Fabric ${document.fabrics.length + 1}`),
                color: '#c8b89a',
                stiffness: 0.5,
                sheen: 0.1,
                opacity: 1,
              }
              updateDocument(current => ({ ...current, fabrics: [...current.fabrics, fabric], activeFabricId: fabric.id }))
            }}
          >
            {L('添加面料', 'Add fabric')}
          </button>
        </div>
        <div className={cx(styles, 'fabricGrid')} role="radiogroup" aria-label={L('面料库', 'Fabric library')}>
          {document.fabrics.map(fabric => (
            <button
              key={fabric.id}
              type="button"
              role="radio"
              aria-checked={fabric.id === document.activeFabricId}
              className={cx(styles, 'fabricCard', fabric.id === document.activeFabricId ? 'fabricCardActive' : null)}
              onClick={() => { updateDocument(current => ({ ...current, activeFabricId: fabric.id })) }}
            >
              <span className={cx(styles, 'fabricSwatch')} style={{ background: fabric.color }} aria-hidden="true" />
              <span className={cx(styles, 'fabricName')}>{fabric.name}</span>
              <span className={cx(styles, 'fabricMeta')}>
                {L(`挺括 ${Math.round(fabric.stiffness * 100)}% · 光泽 ${Math.round(fabric.sheen * 100)}%`, `Stiffness ${Math.round(fabric.stiffness * 100)}% · Sheen ${Math.round(fabric.sheen * 100)}%`)}
              </span>
            </button>
          ))}
        </div>
      </div>
      {document.fabrics.some(fabric => fabric.id === document.activeFabricId) ? (() => {
        const active = document.fabrics.find(fabric => fabric.id === document.activeFabricId) as GarmentFabric
        const patchFabric = (patch: Partial<GarmentFabric>): void => {
          updateDocument(current => ({
            ...current,
            fabrics: current.fabrics.map(item => (item.id === active.id ? { ...item, ...patch } : item)),
          }))
        }
        return (
          <div className={cx(styles, 'section')}>
            <div className={cx(styles, 'sectionTitle')}>{L(`编辑面料：${active.name}`, `Edit fabric: ${active.name}`)}</div>
            <div className={cx(styles, 'row')}>
              <label className={cx(styles, 'field')}>
                <span className={cx(styles, 'fieldLabel')}>{L('名称', 'Name')}</span>
                <input className={cx(styles, 'input')} value={active.name} aria-label={L('面料名称', 'Fabric name')} onChange={(event) => { patchFabric({ name: event.target.value }) }} />
              </label>
              <label className={cx(styles, 'field')}>
                <span className={cx(styles, 'fieldLabel')}>{L('颜色', 'Color')}</span>
                <input className={cx(styles, 'input')} type="color" value={active.color} aria-label={L('面料颜色', 'Fabric color')} onChange={(event) => { patchFabric({ color: event.target.value }) }} />
              </label>
              <label className={cx(styles, 'field')}>
                <span className={cx(styles, 'fieldLabel')}>{L('挺括度 0–1', 'Stiffness 0–1')}</span>
                <input className={cx(styles, 'input', 'numberInput')} type="number" min={0} max={1} step={0.05} value={active.stiffness} aria-label={L('挺括度', 'Stiffness')} onChange={(event) => { const v = Number(event.target.value); if (Number.isFinite(v)) patchFabric({ stiffness: Math.min(1, Math.max(0, v)) }) }} />
              </label>
              <label className={cx(styles, 'field')}>
                <span className={cx(styles, 'fieldLabel')}>{L('光泽 0–1', 'Sheen 0–1')}</span>
                <input className={cx(styles, 'input', 'numberInput')} type="number" min={0} max={1} step={0.05} value={active.sheen} aria-label={L('光泽', 'Sheen')} onChange={(event) => { const v = Number(event.target.value); if (Number.isFinite(v)) patchFabric({ sheen: Math.min(1, Math.max(0, v)) }) }} />
              </label>
              <label className={cx(styles, 'field')}>
                <span className={cx(styles, 'fieldLabel')}>{L('不透明度 0.1–1', 'Opacity 0.1–1')}</span>
                <input className={cx(styles, 'input', 'numberInput')} type="number" min={0.1} max={1} step={0.05} value={active.opacity} aria-label={L('不透明度', 'Opacity')} onChange={(event) => { const v = Number(event.target.value); if (Number.isFinite(v)) patchFabric({ opacity: Math.min(1, Math.max(0.1, v)) }) }} />
              </label>
            </div>
            <div className={cx(styles, 'hintBox')}>
              {L('当前面料会应用到所有版片；在「版型」里调整松量、在「模拟」里调整重力/风力即可看到不同悬垂效果。', 'The active fabric applies to all pieces; adjust ease in Pattern and gravity/wind in Simulate to see different drapes.')}
            </div>
          </div>
        )
      })() : null}
    </>
  ) : null

  const simulatePanel = document ? (
    <>
      <div className={cx(styles, 'section')}>
        <div className={cx(styles, 'sectionTitle')}>{L('布料模拟参数', 'Cloth simulation options')}</div>
        <div className={cx(styles, 'numberGrid')}>
          {SIMULATE_FIELDS.map(field => (
            <label key={field.key} className={cx(styles, 'numberField')}>
              <span className={cx(styles, 'fieldLabel')}>{L(field.labelZh, field.labelEn)}</span>
              <input
                className={cx(styles, 'input', 'numberInput')}
                type="number"
                step={field.step}
                min={field.min}
                max={field.max}
                aria-label={L(field.labelZh, field.labelEn)}
                value={document.simulate[field.key]}
                onChange={(event) => {
                  const value = Number(event.target.value)
                  if (!Number.isFinite(value)) return
                  const clamped = Math.min(field.max, Math.max(field.min, value))
                  updateDocument(current => ({ ...current, simulate: { ...current.simulate, [field.key]: clamped } }))
                }}
              />
              {field.unit ? <span className={cx(styles, 'hintBox')}>{field.unit}</span> : null}
            </label>
          ))}
        </div>
        <div className={cx(styles, 'row')}>
          <button
            type="button"
            className={cx(styles, 'button')}
            disabled={busy !== ''}
            onClick={() => {
              updateDocument(current => ({ ...current, simulate: { ...SIMULATE_DEFAULTS } }))
            }}
          >
            {L('恢复默认', 'Reset defaults')}
          </button>
          <span className={cx(styles, 'spacer')} />
          <button
            type="button"
            className={cx(styles, 'button', 'buttonPrimary')}
            disabled={busy !== ''}
            onClick={() => { void runHostSimulation() }}
          >
            {busy === 'simulate' ? L('正在解算…', 'Running…') : L('宿主端解算', 'Host solve')}
          </button>
        </div>
        {simSummary ? <div className={cx(styles, 'hintBox')} role="status">{simSummary}</div> : null}
        <div className={cx(styles, 'hintBox')}>
          {L('实时模拟在「试衣」页签的 3D 视口里点击「开始模拟」；修改参数后先「重置」再开始，效果立即生效。', 'For live simulation click Start simulation in the Fitting viewport; after changing options press Reset then start again.')}
        </div>
      </div>
    </>
  ) : null

  const exportPanel = document ? (
    <>
      <div className={cx(styles, 'section')}>
        <div className={cx(styles, 'sectionTitle')}>{L('导出模型 / 纸样 / 快照', 'Export model / pattern / snapshot')}</div>
        <div className={cx(styles, 'row')}>
          <div className={cx(styles, 'field')}>
            <label className={cx(styles, 'fieldLabel')} htmlFor="garment-export-format">{L('导出格式', 'Format')}</label>
            <select
              id="garment-export-format"
              className={cx(styles, 'select')}
              value={exportFormat}
              onChange={(event) => { setExportFormat(event.target.value as GarmentExportFormat) }}
            >
              {EXPORT_FORMATS.map(option => (
                <option key={option.value} value={option.value}>{L(option.labelZh, option.labelEn)}</option>
              ))}
            </select>
          </div>
          <span className={cx(styles, 'spacer')} />
          <button
            type="button"
            className={cx(styles, 'button', 'buttonPrimary')}
            disabled={busy !== ''}
            onClick={() => { void runExport() }}
          >
            {busy === 'export' ? L('正在导出…', 'Exporting…') : L('导出', 'Export')}
          </button>
        </div>
        <div className={cx(styles, 'hintBox')}>
          {L(
            `导出会把当前试衣与模拟结果（当前 ${simFrame} 帧）写入项目 garment/${document.id}/ 并登记到产物列表。`,
            `Export writes the current fitting and simulation state (frame ${simFrame}) into the project garment/${document.id}/ and registers it in Artifacts.`,
          )}
        </div>
      </div>
      {exportError ? <div className={cx(styles, 'errorBox')} role="alert">{exportError}</div> : null}
      {lastArtifact !== null ? (
        <>
          {renderArtifact(lastArtifact, 'last')}
          <div className={cx(styles, 'hintBox')}>{artifactHint}</div>
        </>
      ) : null}
    </>
  ) : null

  const artifactsPanel = artifacts.length === 0
    ? <div className={cx(styles, 'hintBox')}>{L('还没有产物，先在「导出」页签生成。', 'No artifacts yet; export first in the Export tab.')}</div>
    : (
      <>
        <div className={cx(styles, 'artifactList')}>
          {artifacts.map(artifact => (
            <div key={artifact.file} className={cx(styles, 'artifactItem')}>
              <span className={cx(styles, 'badge')}>{artifact.format}</span>
              <span className={cx(styles, 'artifactPath')} title={artifact.file}>{artifact.file}</span>
              <span className={cx(styles, 'badge')}>{formatBytes(artifact.bytes)}</span>
              <a className={cx(styles, 'link')} href={artifact.url} target="_blank" rel="noreferrer">{L('新窗口', 'New window')}</a>
            </div>
          ))}
        </div>
        {artifacts.filter(item => isImageArtifact(item.format, item.url) || isVideoArtifact(item.format, item.url)).map(artifact => renderArtifact(artifact, 'list'))}
      </>
    )

  const content = document ? (
    <div className={cx(styles, 'content')}>
      <div className={cx(styles, 'tabs')} role="tablist" aria-label={L('功能页签', 'Feature tabs')}>
        {GARMENT_TABS.map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={cx(styles, 'tab', tab === item.id ? 'tabActive' : null)}
            onClick={() => { setTab(item.id) }}
          >
            {tabLabel(item.id)}
          </button>
        ))}
      </div>
      <div className={cx(styles, 'tabBody')} role="tabpanel" aria-label={tabLabel(tab)}>
        {tab === 'design' ? fittingPanel : null}
        {tab === 'pattern' ? patternPanel : null}
        {tab === 'fabric' ? fabricPanel : null}
        {tab === 'simulate' ? simulatePanel : null}
        {tab === 'export' ? exportPanel : null}
        {tab === 'artifacts' ? artifactsPanel : null}
      </div>
    </div>
  ) : null

  const viewport = document !== null && projectId !== '' ? (
    <div className={cx(styles, 'viewportArea')} data-testid="garment-viewport-area">
      <div className={cx(styles, 'viewportBar')} role="group" aria-label={L('3D 视图工具', '3D view tools')}>
        <span className={cx(styles, 'fieldLabel')}>{L('视图布局', 'Layout')}</span>
        {VIEWPORT_LAYOUTS.map(item => (
          <button
            key={item.id}
            type="button"
            className={cx(styles, 'button', layout === item.id ? 'buttonPrimary' : null)}
            aria-pressed={layout === item.id}
            data-testid={`garment-layout-${item.id}`}
            onClick={() => { switchLayout(item.id) }}
          >
            {L(item.labelZh, item.labelEn)}
          </button>
        ))}
        <span className={cx(styles, 'spacer')} />
        <label className={cx(styles, 'viewportToggle')}>
          <input
            type="checkbox"
            checked={display.showGrid}
            aria-label={L('显示网格', 'Show grid')}
            data-testid="garment-toggle-grid"
            onChange={(event) => {
              const checked = event.target.checked
              setDisplay(current => ({ ...current, showGrid: checked }))
            }}
          />
          <span>{L('网格', 'Grid')}</span>
        </label>
        <label className={cx(styles, 'viewportToggle')}>
          <input
            type="checkbox"
            checked={display.showGround}
            aria-label={L('显示地面', 'Show ground')}
            data-testid="garment-toggle-ground"
            onChange={(event) => {
              const checked = event.target.checked
              setDisplay(current => ({ ...current, showGround: checked }))
            }}
          />
          <span>{L('地面', 'Ground')}</span>
        </label>
        <label className={cx(styles, 'viewportToggle')}>
          <input
            type="checkbox"
            checked={display.showAxes}
            aria-label={L('显示坐标轴', 'Show axes')}
            data-testid="garment-toggle-axes"
            onChange={(event) => {
              const checked = event.target.checked
              setDisplay(current => ({ ...current, showAxes: checked }))
            }}
          />
          <span>{L('坐标轴', 'Axes')}</span>
        </label>
      </div>
      <div
        className={cx(styles, 'viewportWrap', layout === 'dual' ? 'viewportWrapDual' : layout === 'quad' ? 'viewportWrapQuad' : null)}
        data-testid="garment-viewport-wrap"
        data-viewport-layout={layout}
      >
        {views.map((view, index) => (
          <GarmentViewport
            key={`viewport-${index}`}
            index={index}
            view={view}
            sceneRef={sceneRef}
            sceneVersion={sceneVersion}
            registerDraw={registerDraw}
            showAvatar={document.arrangement.showAvatar}
            display={display}
            onViewChangeAt={setViewAt}
            onSceneReady={handleSceneReady}
            onError={handleSceneError}
            L={L}
          />
        ))}
      </div>
    </div>
  ) : null

  const main = projectId === ''
    ? (
      <div className={cx(styles, 'empty')}>
        <div className={cx(styles, 'emptyTitle')}>{L('3D 服装设计', '3D garment design')}</div>
        <div>{L('先在『影视画布』创建或选择项目，再打开 3D 服装设计。', 'Create or select a project in Film canvas first, then open 3D garment design.')}</div>
      </div>
    )
    : document !== null
      ? (
        <div className={cx(styles, 'main')}>
          {sidebar}
          <div className={cx(styles, 'workspace')}>
            {viewport}
            {content}
          </div>
        </div>
      )
      : (
        <div className={cx(styles, 'main')}>
          {sidebar}
          <div className={cx(styles, 'empty')}>
            {error ? <div className={cx(styles, 'errorBox')} role="alert">{error}</div> : null}
            <div className={cx(styles, 'emptyTitle')}>{L('请选择或新建款式', 'Select or create a garment')}</div>
            <div>{L('在左侧列表选择一款服装设计，或点击「新建款式」开始。新建款式会自带一套可直接 3D 试衣的版型。', 'Pick a garment design on the left, or click New garment to start. New garments come with a ready-to-fit pattern set.')}</div>
          </div>
        </div>
      )

  const gen3dCatalogOptions = gen3dCatalog?.options ?? []
  const gen3dCatalogEmpty = gen3dCatalog !== null && gen3dCatalogOptions.length === 0
  const gen3dOverlayDisabled = selectedId === ''
  const gen3dDisabled = gen3dRunning || gen3dFile === null || gen3dCatalog === null || gen3dCatalogEmpty

  const generate3dDialog = gen3dOpen ? (
    <div
      className={cx(styles, 'modalBackdrop')}
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) closeGenerate3d()
      }}
    >
      <div
        className={cx(styles, 'dialog')}
        role="dialog"
        aria-modal="true"
        aria-label={L('图片生成 3D', 'Generate 3D from image')}
      >
        <div className={cx(styles, 'dialogHeader')}>
          <span className={cx(styles, 'title')}>{L('图片生成 3D', 'Generate 3D from image')}</span>
        </div>
        <div className={cx(styles, 'dialogBody')}>
          <div className={cx(styles, 'field')}>
            <span className={cx(styles, 'fieldLabel')}>{L('上传图片（PNG / JPEG / WebP）', 'Upload image (PNG / JPEG / WebP)')}</span>
            <input
              className={cx(styles, 'input')}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label={L('选择要生成 3D 的图片', 'Choose an image to generate 3D from')}
              disabled={gen3dRunning}
              onChange={(event) => {
                const picked = event.target.files?.[0] ?? null
                if (picked) replaceGen3dImage(picked)
                event.target.value = ''
              }}
            />
            {gen3dFile ? (
              <div className={cx(styles, 'row')}>
                {gen3dPreviewUrl ? (
                  <img className={cx(styles, 'thumb')} src={gen3dPreviewUrl} alt={gen3dFile.name} />
                ) : null}
                <span className={cx(styles, 'artifactPath')} title={gen3dFile.name}>{gen3dFile.name}</span>
                <span className={cx(styles, 'badge')}>{formatSize(gen3dFile.size)}</span>
                <button
                  type="button"
                  className={cx(styles, 'button')}
                  disabled={gen3dRunning}
                  onClick={() => { replaceGen3dImage(null) }}
                >
                  {L('移除图片', 'Remove image')}
                </button>
              </div>
            ) : null}
          </div>
          <label className={cx(styles, 'field')}>
            <span className={cx(styles, 'fieldLabel')}>{L('提示词（可选）', 'Prompt (optional)')}</span>
            <input
              className={cx(styles, 'input')}
              type="text"
              value={gen3dPrompt}
              disabled={gen3dRunning}
              placeholder={L('可选：描述图片里的物体，例如 一把椅子', 'Optional: describe the object, e.g. a chair')}
              aria-label={L('提示词', 'Prompt')}
              onChange={(event) => { setGen3dPrompt(event.target.value) }}
            />
          </label>
          <label className={cx(styles, 'field')}>
            <span className={cx(styles, 'fieldLabel')}>{L('3D 模型', '3D model')}</span>
            {gen3dCatalogOptions.length > 0 ? (
              <select
                className={cx(styles, 'select')}
                value={gen3dModel}
                disabled={gen3dRunning}
                aria-label={L('3D 模型', '3D model')}
                onChange={(event) => { setGen3dModel(event.target.value) }}
              >
                {gen3dCatalogOptions.map(option => (
                  <option key={option.id} value={option.id}>{option.label}</option>
                ))}
              </select>
            ) : (
              <span className={cx(styles, 'hintBox')}>
                {gen3dCatalog === null ? L('正在读取 3D 模型目录…', 'Loading 3D model catalog…') : L(NO_MODEL_3D_HINT, NO_MODEL_3D_HINT_EN)}
              </span>
            )}
          </label>
          <fieldset className={cx(styles, 'modeGroup')} aria-label={L('生成结果的放置方式', 'Where the result goes')}>
            <legend className={cx(styles, 'fieldLabel')}>{L('结果方式', 'Result mode')}</legend>
            <label className={cx(styles, 'modeOption')}>
              <input
                type="radio"
                name="garment-generate3d-mode"
                value="overlay"
                checked={gen3dMode === 'overlay'}
                disabled={gen3dRunning || gen3dOverlayDisabled}
                onChange={() => { setGen3dMode('overlay') }}
              />
              <span>
                {L('登记到当前款式（参考模型叠加）', 'Register to current garment (reference overlay)')}
                {gen3dOverlayDisabled
                  ? L('：请先在左侧选择一个款式', ': select a garment on the left first')
                  : ''}
              </span>
            </label>
            <label className={cx(styles, 'modeOption')}>
              <input
                type="radio"
                name="garment-generate3d-mode"
                value="create"
                checked={gen3dMode === 'create'}
                disabled={gen3dRunning}
                onChange={() => { setGen3dMode('create') }}
              />
              <span>{L('按图片新建款式', 'Create a garment from the image')}</span>
            </label>
          </fieldset>
          {gen3dCatalogError ? (
            <div className={cx(styles, 'errorBox')} role="alert">
              {failure(L('读取 3D 模型目录失败', 'Failed to load 3D model catalog'), gen3dCatalogError)}
            </div>
          ) : null}
          {gen3dCatalogEmpty ? (
            <div className={cx(styles, 'hintBox')} role="status">
              {L(NO_MODEL_3D_HINT, NO_MODEL_3D_HINT_EN)}
            </div>
          ) : null}
          {gen3dError ? <div className={cx(styles, 'errorBox')} role="alert">{gen3dError}</div> : null}
        </div>
        <div className={cx(styles, 'dialogFooter')}>
          <button
            type="button"
            className={cx(styles, 'button')}
            disabled={gen3dRunning}
            onClick={closeGenerate3d}
          >
            {L('取消', 'Cancel')}
          </button>
          <button
            type="button"
            className={cx(styles, 'button', 'buttonPrimary')}
            disabled={gen3dDisabled}
            onClick={() => { void runGenerate3d() }}
          >
            {gen3dRunning ? L('正在生成 3D 模型…', 'Generating 3D model…') : L('生成', 'Generate')}
          </button>
        </div>
      </div>
    </div>
  ) : null

  const readyText = env === null
    ? (busy === 'env' ? L('引擎检测中', 'Checking engine') : L('引擎未检测', 'Engine not checked'))
    : env.ready ? L('引擎就绪', 'Engine ready') : L('引擎未就绪', 'Engine not ready')

  const summaryText = document ? garmentSummaryText(document, L) : ''

  return (
    <ThemeRoot className={cx(styles, 'host')} style={{ height: '100%' }}>
      <div className={cx(styles, 'root')}>
        {topbar}
        {projectId === '' ? main : (
          <>
            {envBar}
            {main}
          </>
        )}
        {busy !== '' ? (
          <div className={cx(styles, 'hintBox')} role="status" aria-live="polite" style={{ padding: '2px 8px' }}>
            {busyLabel}
          </div>
        ) : null}
        <StatusBar
          items={[
            { id: 'project', text: projectId ? L(`项目 ${projectId}`, `Project ${projectId}`) : L('未选择项目', 'No project') },
            { id: 'env', text: readyText },
            { id: 'garment', text: document ? L(`款式 ${document.title}`, `Garment ${document.title}`) : L('未选择款式', 'No garment') },
            { id: 'summary', text: summaryText },
            { id: 'busy', text: busy === '' ? L('就绪', 'Ready') : busyLabel },
          ]}
          right={simRunning ? L('模拟中', 'Simulating') : undefined}
        />
        {generate3dDialog}
        <ToastStack
          toasts={toasts}
          onDismiss={dismissToast}
        />
      </div>
    </ThemeRoot>
  )
}
