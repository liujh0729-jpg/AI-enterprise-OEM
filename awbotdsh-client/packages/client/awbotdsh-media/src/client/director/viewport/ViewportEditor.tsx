/**
 * 3D 视口编辑器（Blender 风格）。
 *
 * 用 three.js 渲染当前镜头，用 `gizmo.ts` 做选中对象的拖拽变换、
 * `navigation.ts` 做相机导航、`overlay.ts` 画参考视频与安全框、
 * `picking.ts` 做点选 / 框选 / 悬停的屏幕空间判定。
 * 组件只持有渲染运行时；文档数据与修改意图都来自 props。
 */

import { createElement, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'

import type { StageReference, StageShot } from '../../../contract/stage.ts'
import { sampleActor, sampleCamera } from '../../stage/domain/sampling.ts'
import { applyActorSnapshot, applyLighting, buildShotScene } from '../../stage/three-scene.ts'
import {
  axisDirection, beginAxisDrag, dragTransform, eulerMatrix, nextSelection, rayFromCamera,
  rectFromPoints, screenToNdc,
  type GizmoAxis, type GizmoMode, type GizmoSpace, type Ray,
} from './gizmo.ts'
import {
  focus, frontView, localView, orbit, orbitPosition, pan, topView, viewDirection, zoom,
  type OrbitState,
} from './navigation.ts'
import { aspectOf, frameRect, referenceLayout, safeRects } from './overlay.ts'
import { verticalFovFromLens } from '../../stage/unrender/index.ts'

/** 画幅字符串（`W:H` 或 `custom:W:H`）→ 宽高比。 */
function aspectRatioOf(aspect: string): number {
  return aspectOf(aspect)
}
import {
  boxCorners, boxesInRect, hoverTarget, projectBox,
  type PickCandidate, type ScreenBox,
} from './picking.ts'
import styles from './viewport.module.css'

export type ShadingMode = 'wireframe' | 'solid' | 'material'

export interface ViewportTransform {
  readonly position: readonly [number, number, number]
  readonly rotation: readonly [number, number, number]
  readonly scale: readonly [number, number, number]
}

export interface ViewportEditorProps {
  readonly shot: StageShot
  readonly frame: number
  readonly selectedIds: ReadonlySet<string>
  readonly shading: ShadingMode
  readonly gizmoMode: GizmoMode
  readonly gizmoSpace: GizmoSpace
  readonly reference?: StageReference | undefined
  readonly referenceUrl?: string | undefined
  readonly onTransform: (actorId: string, transform: ViewportTransform) => void
  readonly onSelectionChange: (ids: readonly string[]) => void
  readonly onShadingChange?: (shading: ShadingMode) => void
  readonly onGizmoModeChange?: (mode: GizmoMode) => void
  readonly onFrame?: (frame: number) => void
}

interface Runtime {
  readonly renderer: THREE.WebGLRenderer
  readonly built: ReturnType<typeof buildShotScene>
  readonly orbitCamera: THREE.PerspectiveCamera
  readonly box: THREE.BoxHelper
  readonly hoverBox: THREE.BoxHelper
}

/** 悬停高亮的最小刷新间隔（毫秒），避免每次指针移动都重建包围盒。 */
const HOVER_INTERVAL_MS = 50
/** 按下与抬起距离小于该值（像素）时视为单击，点选已在按下时完成。 */
const CLICK_THRESHOLD_PX = 3

/** 视口编辑器。 */
export function ViewportEditor(props: ViewportEditorProps): ReturnType<typeof createElement> {
  const { shot, frame, selectedIds, shading, gizmoMode, gizmoSpace } = props
  const host = useRef<HTMLDivElement>(null)
  const runtime = useRef<Runtime | null>(null)
  const [view, setView] = useState<OrbitState>({ target: [0, 1, 0], azimuth: 0.7, elevation: 0.45, distance: 8 })
  const [selectionRect, setSelectionRect] = useState<ScreenBox | null>(null)
  const [hoverId, setHoverId] = useState<string | undefined>(undefined)
  const drag = useRef<{ actorId: string; axis: GizmoAxis; begun: ReturnType<typeof beginAxisDrag>; start: ViewportTransform } | null>(null)
  const dragStartPoint = useRef<{ x: number; y: number } | null>(null)
  const lastHoverAt = useRef(0)

  // 场景只在镜头变化时重建。
  useEffect(() => {
    const element = host.current
    if (!element) return undefined
    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(window.devicePixelRatio)
    element.appendChild(renderer.domElement)
    const built = buildShotScene(shot)
    const orbitCamera = new THREE.PerspectiveCamera(verticalFovFromLens(shot.camera.focalLength, aspectRatioOf(shot.camera.aspectRatio)), 16 / 9, 0.05, 500)
    const box = new THREE.BoxHelper(new THREE.Object3D(), 0x4772b3)
    box.visible = false
    const hoverBox = new THREE.BoxHelper(new THREE.Object3D(), 0x8fb3e8)
    hoverBox.visible = false
    built.scene.add(box, hoverBox)
    runtime.current = { renderer, built, orbitCamera, box, hoverBox }
    return () => {
      renderer.dispose()
      renderer.domElement.remove()
      runtime.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在镜头身份变化时重建
  }, [shot.id])

  // 每帧：采样并应用角色与相机，再按视口状态渲染。
  useEffect(() => {
    const current = runtime.current
    const element = host.current
    if (!current || !element) return
    const width = Math.max(2, element.clientWidth)
    const height = Math.max(2, element.clientHeight)
    current.renderer.setSize(width, height, false)
    current.orbitCamera.aspect = width / height
    current.orbitCamera.position.set(...orbitPosition(view))
    current.orbitCamera.lookAt(new THREE.Vector3(...view.target))
    current.orbitCamera.updateProjectionMatrix()
    current.orbitCamera.updateMatrixWorld()

    const { scene } = current.built
    applyLighting(scene, shot.lighting)
    for (const actor of shot.actors) {
      const node = current.built.actors.get(actor.id)
      if (!node) continue
      const clip = actor.pose?.clip ?? undefined
      const snapshot = sampleActor(actor, shot.actorTracks[actor.id] ?? [], frame, shot.timeline.fps, name => (name === clip ? 1 : undefined))
      applyActorSnapshot(node, snapshot)
      node.visible = !actor.hidden
      node.traverse(child => {
        if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshStandardMaterial) {
          child.material.wireframe = shading === 'wireframe'
        }
      })
    }
    // 选中框：包住第一个选中对象。
    const firstSelected = shot.actors.find(actor => selectedIds.has(actor.id))
    const node = firstSelected ? current.built.actors.get(firstSelected.id) : undefined
    if (node) {
      current.box.setFromObject(node)
      current.box.visible = true
    } else {
      current.box.visible = false
    }
    // 悬停框：最靠前的未选中对象。
    const hovered = hoverId && !selectedIds.has(hoverId) ? current.built.actors.get(hoverId) : undefined
    if (hovered) {
      current.hoverBox.setFromObject(hovered)
      current.hoverBox.visible = true
    } else {
      current.hoverBox.visible = false
    }
    current.renderer.render(scene, current.orbitCamera)
  }, [frame, hoverId, shading, selectedIds, shot, view])

  const sampledCamera = sampleCamera(shot.cameraTrack, frame, shot.camera)
  const cameraName = useMemo(() => {
    const fov = verticalFovFromLens(sampledCamera.focalLength, aspectRatioOf(sampledCamera.aspectRatio))
    return `镜头相机 · 焦距 ${Math.round(sampledCamera.focalLength)}mm · 垂直视角 ${fov.toFixed(1)}°`
  }, [sampledCamera])

  const pointerToRay = useCallback((event: { clientX: number; clientY: number }): Ray | null => {
    const element = host.current
    if (!element) return null
    const bounds = element.getBoundingClientRect()
    const ndc = screenToNdc(event.clientX - bounds.left, event.clientY - bounds.top, bounds.width, bounds.height)
    return rayFromCamera(orbitPosition(view), ndc, verticalFovFromLens(shot.camera.focalLength, aspectRatioOf(shot.camera.aspectRatio)), bounds.width / Math.max(1, bounds.height))
  }, [view])

  /** 各角色节点在世界空间里投影到屏幕的包围盒与深度，供框选 / 悬停使用。 */
  const actorScreenBoxes = useCallback((): PickCandidate[] => {
    const current = runtime.current
    const element = host.current
    if (!current || !element) return []
    const width = Math.max(2, element.clientWidth)
    const height = Math.max(2, element.clientHeight)
    const camera = current.orbitCamera
    camera.updateMatrixWorld()
    const viewProjection = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse)
    const matrix = viewProjection.elements as readonly number[]
    const result: PickCandidate[] = []
    for (const actor of shot.actors) {
      if (actor.hidden) continue
      const node = current.built.actors.get(actor.id)
      if (!node) continue
      node.updateMatrixWorld()
      const bounds = new THREE.Box3().setFromObject(node)
      if (bounds.isEmpty()) continue
      const corners = boxCorners(
        [bounds.min.x, bounds.min.y, bounds.min.z],
        [bounds.max.x, bounds.max.y, bounds.max.z],
      )
      const box = projectBox(corners, matrix, { width, height })
      if (!box) continue
      const center = bounds.getCenter(new THREE.Vector3())
      result.push({ id: actor.id, box, depth: camera.position.distanceTo(center) })
    }
    return result
  }, [shot.actors])

  /** 射线对角色网格做精确命中，返回最近命中的角色 id。 */
  const raycastActor = useCallback((ray: Ray): string | undefined => {
    const current = runtime.current
    if (!current) return undefined
    const hidden = new Set(shot.actors.filter(actor => actor.hidden).map(actor => actor.id))
    const nodes = [...current.built.actors.entries()].filter(([id]) => !hidden.has(id)).map(([, node]) => node)
    if (nodes.length === 0) return undefined
    current.built.scene.updateMatrixWorld()
    const raycaster = new THREE.Raycaster()
    raycaster.set(
      new THREE.Vector3(ray.origin[0], ray.origin[1], ray.origin[2]),
      new THREE.Vector3(ray.direction[0], ray.direction[1], ray.direction[2]).normalize(),
    )
    for (const hit of raycaster.intersectObjects(nodes, true)) {
      let object: THREE.Object3D | null = hit.object
      while (object) {
        const actorId = object.userData.actorId as string | undefined
        if (actorId) return actorId
        object = object.parent
      }
    }
    return undefined
  }, [shot.actors])

  const gizmoAxis = useCallback((): { axis: GizmoAxis; direction: readonly [number, number, number] } => {
    const axis: GizmoAxis = gizmoMode === 'translate' ? 'x' : gizmoMode === 'rotate' ? 'y' : 'z'
    const first = [...selectedIds][0]
    const actor = first ? shot.actors.find(item => item.id === first) : undefined
    const direction = axisDirection(gizmoSpace, axis, actor ? eulerMatrix(actor.rotation) : undefined)
    return { axis, direction }
  }, [gizmoMode, gizmoSpace, selectedIds, shot.actors])

  const onPointerDown = useCallback((event: {
    clientX: number
    clientY: number
    button: number
    altKey: boolean
    shiftKey: boolean
    pointerId: number
    currentTarget: EventTarget & Element
  }) => {
    if (event.button !== 0) return
    const bounds = host.current?.getBoundingClientRect()
    const x = event.clientX - (bounds?.left ?? 0)
    const y = event.clientY - (bounds?.top ?? 0)
    const capture = event.currentTarget as unknown as { setPointerCapture?: (pointerId: number) => void }
    capture.setPointerCapture?.(event.pointerId)
    dragStartPoint.current = { x, y }
    // Alt 拖拽 = 框选。
    if (event.altKey) {
      setSelectionRect(rectFromPoints(x, y, x, y))
      return
    }
    const ray = pointerToRay(event)
    const hit = ray ? raycastActor(ray) : undefined
    if (!hit) {
      props.onSelectionChange([])
      return
    }
    // Shift 加选（已选中的再点一次取消），普通点选替换为单元素。
    if (event.shiftKey || !selectedIds.has(hit)) props.onSelectionChange(nextSelection([...selectedIds], hit, event.shiftKey))
    if (event.shiftKey || !ray) return
    const actor = shot.actors.find(item => item.id === hit)
    if (!actor) return
    const { axis, direction } = gizmoAxis()
    const begun = beginAxisDrag(ray, actor.position, direction)
    if (!begun) return
    drag.current = { actorId: hit, axis, begun, start: { position: actor.position, rotation: actor.rotation, scale: actor.scale } }
  }, [gizmoAxis, pointerToRay, props, raycastActor, selectedIds, shot.actors])

  const onPointerMove = useCallback((event: { clientX: number; clientY: number; buttons: number }) => {
    const bounds = host.current?.getBoundingClientRect()
    const x = event.clientX - (bounds?.left ?? 0)
    const y = event.clientY - (bounds?.top ?? 0)
    if (selectionRect && (event.buttons & 1) !== 0) {
      setSelectionRect(current => (current ? rectFromPoints(current.x, current.y, x, y) : current))
      return
    }
    const state = drag.current
    if (state) {
      const ray = pointerToRay(event)
      if (!ray || !state.begun) return
      const next = dragTransform(ray, { mode: gizmoMode, axis: state.axis, start: state.start, drag: state.begun, snap: 0.1 })
      props.onTransform(state.actorId, next)
      return
    }
    // 悬停高亮：限流后取最靠前的命中对象。
    const now = performance.now()
    if (now - lastHoverAt.current < HOVER_INTERVAL_MS) return
    lastHoverAt.current = now
    const target = hoverTarget(actorScreenBoxes(), x, y)
    if (target !== hoverId) setHoverId(target)
  }, [actorScreenBoxes, gizmoAxis, gizmoMode, hoverId, pointerToRay, props, selectionRect])

  const onPointerUp = useCallback((event: { clientX: number; clientY: number; shiftKey?: boolean }) => {
    drag.current = null
    const start = dragStartPoint.current
    dragStartPoint.current = null
    const rect = selectionRect
    setSelectionRect(null)
    if (!rect || !start) return
    const bounds = host.current?.getBoundingClientRect()
    const x = event.clientX - (bounds?.left ?? 0)
    const y = event.clientY - (bounds?.top ?? 0)
    // 单击（没有拖动）时点选已在按下时完成。
    if (Math.hypot(x - start.x, y - start.y) < CLICK_THRESHOLD_PX) return
    const ids = boxesInRect(actorScreenBoxes(), rect)
    props.onSelectionChange(event.shiftKey ? [...new Set([...selectedIds, ...ids])] : ids)
  }, [actorScreenBoxes, props, selectedIds, selectionRect])

  const onWheel = useCallback((event: { deltaY: number; preventDefault: () => void }) => {
    event.preventDefault()
    setView(current => zoom(current, event.deltaY))
  }, [])

  const handleKeys = useCallback((event: { key: string; preventDefault: () => void }) => {
    const key = event.key.toLowerCase()
    if (key === 'home') { event.preventDefault(); setView(current => focus(current, [0, 1, 0], 4)) }
    else if (event.key === '1') { event.preventDefault(); setView(current => frontView(current)) }
    else if (event.key === '3') { event.preventDefault(); setView(current => viewDirection(current, 'right')) }
    else if (event.key === '7') { event.preventDefault(); setView(current => topView(current)) }
    else if (key === 'g' && props.onGizmoModeChange) props.onGizmoModeChange('translate')
    else if (key === 'r' && props.onGizmoModeChange) props.onGizmoModeChange('rotate')
    else if (key === 's' && props.onGizmoModeChange) props.onGizmoModeChange('scale')
    else if (key === '.') setView(current => localView(current, [[0, 1, 0], [1, 0, 1]]) ?? current)
  }, [props])

  // 中键环绕、Shift+中键平移。
  const navDrag = useRef<{ x: number; y: number; shift: boolean } | null>(null)
  const onNavDown = useCallback((event: { button: number; clientX: number; clientY: number; shiftKey: boolean }) => {
    if (event.button !== 1) return
    navDrag.current = { x: event.clientX, y: event.clientY, shift: event.shiftKey }
  }, [])
  const onNavMove = useCallback((event: { clientX: number; clientY: number; buttons: number }) => {
    const state = navDrag.current
    if (!state || (event.buttons & 4) === 0) return
    const dx = event.clientX - state.x
    const dy = event.clientY - state.y
    navDrag.current = { ...state, x: event.clientX, y: event.clientY }
    setView(current => (state.shift ? pan(current, dx, dy) : orbit(current, dx, dy)))
  }, [])

  // 叠加层：参考视频按 reference 布局，画框与安全框按 16:9。
  const container = { width: host.current?.clientWidth ?? 960, height: host.current?.clientHeight ?? 540 }
  const clip = frameRect(container, 16 / 9)
  const overlay = props.referenceUrl && props.reference
    ? createElement('video', {
      className: styles.referenceVideo,
      src: props.referenceUrl,
      muted: true,
      style: (() => {
        const layout = referenceLayout(clip, props.reference)
        return { left: layout.left, top: layout.top, width: layout.width, height: layout.height, opacity: layout.opacity }
      })(),
    })
    : null
  const safe = safeRects(clip)

  return createElement('div', {
    ref: host,
    className: styles.viewport,
    tabIndex: 0,
    onPointerDown,
    onPointerMove: (event: { clientX: number; clientY: number; buttons: number }) => {
      onNavMove(event)
      onPointerMove(event)
    },
    onPointerUp,
    onPointerLeave: onPointerUp,
    onWheel,
    onKeyDown: handleKeys,
    onMouseDown: onNavDown,
  },
  createElement('div', { className: `${styles.frameGuide} ${styles.cameraFrame}`, style: { left: clip.left, top: clip.top, width: clip.width, height: clip.height } }),
  createElement('div', { className: `${styles.frameGuide} ${styles.safeFrame}`, style: { left: safe.action.left, top: safe.action.top, width: safe.action.width, height: safe.action.height } }),
  overlay,
  selectionRect
    ? createElement('div', { className: styles.selectionRect, style: { left: selectionRect.x, top: selectionRect.y, width: selectionRect.width, height: selectionRect.height } })
    : null,
  createElement('div', { className: styles.hud },
    createElement('span', null, cameraName),
    createElement('span', null, `${gizmoMode.toUpperCase()} · ${gizmoSpace === 'world' ? '全局' : '局部'} · ${shadingLabel(shading)}`),
    createElement('span', null, `${shot.timeline.fps}fps · 第 ${frame} 帧`),
  ),
  )
}

function shadingLabel(shading: ShadingMode): string {
  return shading === 'wireframe' ? '线框' : shading === 'solid' ? '实体' : '材质'
}
