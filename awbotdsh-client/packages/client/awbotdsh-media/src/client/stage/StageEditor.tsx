/**
 * 「3D导演台」编辑视图：场景视口、资源/镜头列表、时间轴、属性面板与导出。
 *
 * 分层：本组件只做交互与展示；文档编辑全部走 `src/stage/domain` 的纯函数，
 * three 场景在 `three-scene`，逐帧导出在 `stage-render`，网络请求在 `client/api/stage`。
 */

import { createElement, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'

import type { StageActor, StageDocument, StageShot } from '../../contract/stage.ts'
import { activeShot, addShotWithDefaults, deleteShot, duplicateShot } from './domain/shots.ts'
import { STAGE_DEFAULTS, stageDefaultsOf, withStageDefaults, type StageDefaults } from './domain/defaults.ts'
import { createSession, edit, flushHistory, redo, undo, type EditSession } from './domain/edit-session.ts'
import { sampleActor, sampleCamera } from './domain/sampling.ts'
import {
  applyTimeline, captureCameraKeyframe, copyKeyframe, deleteKeyframe, moveKeyframe,
  pasteKeyframe, setKeyframeInterpolation, switchShotPersisting,
  type KeyframeClipboard, type KeyframeRef,
} from './domain/keyframes.ts'
import { addActor, duplicateActor, removeActor, resetActorTransform, updateActor } from './domain/scene.ts'
import {
  applyActorSnapshot, applyCamera, buildShotScene, loadModelScene, modelFormatOf, whitenModel,
} from './three-scene.ts'
import { renderStage } from './stage-render.ts'
import {
  blobToBase64, createStage, fetchBlenderStatus, fetchStage, fetchStageList, importBlend, saveStage, uploadStageExport,
  type StageSummary,
} from '../api/stage.js'
import { fetchState } from '../api/state.js'
import styles from './stage.module.css'

export interface StageEditorProps {
  readonly locale: string
  readonly projectId: string
  readonly onBack: () => void
}

type Translate = (zh: string, en: string) => string

/** 把局部类名映射成 CSS Module 的哈希类名；空值丢弃。 */
function cx(...names: readonly string[]): string {
  return names.map(name => (name ? styles[name] : '')).filter(Boolean).join(' ')
}

interface ViewportRuntime {
  renderer?: THREE.WebGLRenderer
  controls?: OrbitControls
  scene?: ReturnType<typeof buildShotScene>
  helper?: THREE.BoxHelper | undefined
  helperNode?: THREE.Group | undefined
  shotKey?: string
  cameraKey?: string
  draw?: () => void
}

/** 让轨道控制围绕镜头前方的一个点旋转：重置机位后不改变镜头朝向。 */
function retargetControls(controls: OrbitControls, camera: THREE.PerspectiveCamera): void {
  camera.updateMatrixWorld()
  const forward = new THREE.Vector3()
  camera.getWorldDirection(forward)
  controls.target.copy(camera.position).addScaledVector(forward, 4)
  controls.update()
}

/** 常用按钮：统一 type=button，其余属性展开。 */
function button(props: Record<string, unknown>, ...children: ReactNode[]): ReturnType<typeof createElement> {
  return createElement('button', { type: 'button', ...props }, ...children)
}

function download(blob: Blob, name: string): void {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(link.href)
}

/** 单行输入：回车或失焦提交，值未变不提交。 */
function NumberField({ label, value, min, max, step, onCommit }: {
  label: string
  value: number
  min?: number
  max?: number
  step?: number
  onCommit: (value: number) => void
}): ReturnType<typeof createElement> {
  const [draft, setDraft] = useState(String(value))
  // 外部值变化时重置草稿；这是受控输入的同步，不是派生状态。
  // eslint-disable-next-line react/no-deriving-state-in-effects
  useEffect(() => { setDraft(String(value)) }, [value])
  const commit = (): void => {
    const parsed = Number(draft)
    if (Number.isFinite(parsed) && parsed !== value) onCommit(parsed)
    else setDraft(String(value))
  }
  return createElement('label', { className: cx('stage-field') },
    createElement('span', null, label),
    createElement('input', {
      type: 'number',
      value: draft,
      min,
      max,
      step,
      onChange: (event: { target: { value: string } }) => { setDraft(event.target.value) },
      onBlur: commit,
      onKeyDown: (event: { key: string }) => {
        if (event.key === 'Enter') commit()
      },
    }))
}

/** 视口：画布平铺铺满，轨道控制直接作用于渲染相机；左键点选对象，拖动旋转、滚轮缩放。 */
function Viewport({ session, frame, selectedId, onSelect, L }: {
  session: EditSession
  frame: number
  selectedId: string
  onSelect: (id: string) => void
  L: Translate
}): ReturnType<typeof createElement> {
  const host = useRef<HTMLDivElement>(null)
  const runtime = useRef<ViewportRuntime>({})
  const press = useRef<{ x: number; y: number; id: number } | null>(null)
  const shot = activeShot(session.document)

  useEffect(() => {
    const element = host.current
    if (!element) return undefined
    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    renderer.shadowMap.enabled = true
    element.appendChild(renderer.domElement)
    const draw = (): void => {
      const current = runtime.current
      if (current.renderer && current.scene) current.renderer.render(current.scene.scene, current.scene.camera)
    }
    runtime.current = { renderer, draw }
    const resize = (): void => {
      const width = element.clientWidth
      const height = element.clientHeight
      if (!width || !height) return
      renderer.setSize(width, height, false)
      const scene = runtime.current.scene
      if (scene) {
        scene.camera.aspect = width / Math.max(1, height)
        scene.camera.updateProjectionMatrix()
      }
      draw()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    resize()
    return () => {
      observer.disconnect()
      const current = runtime.current
      current.controls?.dispose()
      current.helper?.geometry.dispose()
      current.helper?.material.dispose()
      renderer.dispose()
      if (renderer.domElement.parentNode === element) element.removeChild(renderer.domElement)
      runtime.current = {}
    }
    // 渲染器只在挂载时创建；场景与画面由下方 effect 按镜头与帧更新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const shotKey = useMemo(
    () => JSON.stringify([shot.id, shot.actors.map(actor => [actor.id, actor.kind, actor.color, actor.modelRef])]),
    [shot],
  )
  const draw = useCallback(() => {
    runtime.current.draw?.()
  }, [])

  // 外部模型（file 引用）异步载入；载入完成后挂到对应 actor 节点上。
  useEffect(() => {
    let cancelled = false
    for (const actor of shot.actors) {
      const ref = actor.modelRef
      if (actor.kind !== 'model' || !ref || ref.type !== 'file') continue
      const format = modelFormatOf(ref.file)
      if (!format) continue
      const node = runtime.current.scene?.actors.get(actor.id)
      if (!node || node.children.length > 0) continue
      loadModelScene(`/drama-media/${shot.id ? session.document.projectId : ''}/${ref.file}`, format)
        .then((model) => {
          if (cancelled) return
          whitenModel(model, actor.color)
          node.add(model)
          draw()
        })
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
  }, [draw, session.document.projectId, shot])

  useEffect(() => {
    const current = runtime.current
    const renderer = current.renderer
    if (!renderer) return
    const sampled = sampleCamera(shot.cameraTrack, frame, shot.camera)
    const cameraKey = JSON.stringify(sampled)
    if (current.shotKey !== shotKey) {
      current.controls?.dispose()
      if (current.helper) {
        current.scene?.scene.remove(current.helper)
        current.helper.geometry.dispose()
        current.helper.material.dispose()
      }
      const scene = buildShotScene(shot)
      current.scene = scene
      current.shotKey = shotKey
      current.cameraKey = ''
      current.helper = undefined
      current.helperNode = undefined
      const size = renderer.getSize(new THREE.Vector2())
      applyCamera(scene.camera, sampled, size.x || 1, size.y || 1)
      current.cameraKey = cameraKey
      const controls = new OrbitControls(scene.camera, renderer.domElement)
      controls.minDistance = 0.4
      controls.maxDistance = 80
      controls.enableDamping = false
      controls.addEventListener('change', draw)
      current.controls = controls
      retargetControls(controls, scene.camera)
    }
    const scene = current.scene
    if (!scene) return
    // 只有镜头或帧变化（采样相机变了）才重置机位；选中对象不打断用户在视口里的旋转缩放。
    if (current.cameraKey !== cameraKey) {
      const size = renderer.getSize(new THREE.Vector2())
      applyCamera(scene.camera, sampled, size.x || 1, size.y || 1)
      current.cameraKey = cameraKey
      if (current.controls) retargetControls(current.controls, scene.camera)
    }
    for (const actor of shot.actors) {
      const node = scene.actors.get(actor.id)
      if (!node) continue
      node.visible = !actor.hidden
      const clip = actor.pose?.clip ?? undefined
      const track = shot.actorTracks[actor.id] ?? []
      const snapshot = sampleActor(actor, track, frame, shot.timeline.fps, name => (name === clip ? 1 : undefined))
      applyActorSnapshot(node, snapshot)
    }
    const selectedNode = selectedId ? scene.actors.get(selectedId) : undefined
    if (current.helperNode !== selectedNode) {
      if (current.helper) {
        scene.scene.remove(current.helper)
        current.helper.geometry.dispose()
        current.helper.material.dispose()
        current.helper = undefined
      }
      current.helperNode = selectedNode
      if (selectedNode) {
        const helper = new THREE.BoxHelper(selectedNode, 0xd6a84f)
        current.helper = helper
        scene.scene.add(helper)
      }
    }
    if (current.helper && selectedNode) current.helper.setFromObject(selectedNode)
    draw()
  }, [draw, frame, selectedId, shot, shotKey])

  // 点选对象：落在 actor 上选中它，点在空白处取消选择；拖拽旋转/缩放不触发点选。
  const selectAt = useCallback((clientX: number, clientY: number) => {
    const element = host.current
    const scene = runtime.current.scene
    if (!element || !scene) return
    const bounds = element.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return
    const ndc = new THREE.Vector2(
      ((clientX - bounds.left) / bounds.width) * 2 - 1,
      -((clientY - bounds.top) / bounds.height) * 2 + 1,
    )
    const raycaster = new THREE.Raycaster()
    raycaster.setFromCamera(ndc, scene.camera)
    const targets = [...scene.actors.values()].filter(node => node.visible)
    const hit = raycaster.intersectObjects(targets, true)[0]
    if (!hit) {
      onSelect('')
      return
    }
    let node: THREE.Object3D | null = hit.object
    while (node && !node.userData.actorId) node = node.parent
    onSelect(node?.userData.actorId ? String(node.userData.actorId) : '')
  }, [onSelect])

  const onPointerDown = useCallback((event: { button: number; pointerId: number; clientX: number; clientY: number }) => {
    if (event.button !== 0) return
    press.current = { x: event.clientX, y: event.clientY, id: event.pointerId }
  }, [])
  const onPointerUp = useCallback((event: { button: number; pointerId: number; clientX: number; clientY: number }) => {
    const start = press.current
    press.current = null
    if (!start || start.id !== event.pointerId || event.button !== 0) return
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return
    selectAt(event.clientX, event.clientY)
  }, [selectAt])

  return createElement('div', {
    className: cx('stage-viewport'),
    ref: host,
    'aria-label': L('三维视口', '3D viewport'),
    onPointerDown,
    onPointerUp,
  })
}

/** 时间轴：帧指针、播放、关键帧标记与当前轨道的关键帧条。 */
function Timeline({ shot, frame, playing, selectedTrack, onSeek, onTogglePlay, onCapture, onSelectKey, onDeleteKey, L }: {
  shot: StageShot
  frame: number
  playing: boolean
  selectedTrack: string
  onSeek: (frame: number) => void
  onTogglePlay: () => void
  onCapture: () => void
  onSelectKey: (ref: KeyframeRef) => void
  onDeleteKey: (ref: KeyframeRef) => void
  L: Translate
}): ReturnType<typeof createElement> {
  const total = Math.max(1, Math.round(shot.timeline.fps * shot.timeline.durationSeconds))
  const cameraKeys = shot.cameraTrack.map(key => ({ frame: key.frame, ref: { kind: 'camera', frame: key.frame } as KeyframeRef }))
  const actorKeys = selectedTrack === 'camera'
    ? []
    : (shot.actorTracks[selectedTrack] ?? []).map(key => ({ frame: key.frame, ref: { kind: 'actor', trackId: selectedTrack, frame: key.frame } as KeyframeRef }))
  const keys = selectedTrack === 'camera' ? cameraKeys : actorKeys
  const pct = (value: number): string => `${Math.min(100, Math.max(0, (value / total) * 100))}%`
  return createElement('div', { className: cx('stage-timeline') },
    createElement('button', {
      type: 'button',
      className: cx('btn', 'small'),
      onClick: onTogglePlay,
    }, playing ? L('暂停', 'Pause') : L('播放', 'Play')),
    createElement('input', {
      type: 'range',
      min: 0,
      max: total,
      value: frame,
      'aria-label': L('时间轴', 'Timeline'),
      onChange: (event: { target: { value: string } }) => {
        onSeek(Number(event.target.value))
      },
    }),
    createElement('span', { className: cx('stage-timecode') }, `${frame} / ${total} · ${shot.timeline.fps}fps`),
    button({ className: cx('btn', 'small'), onClick: onCapture }, L('记录关键帧', 'Add keyframe')),
    createElement('div', { className: cx('stage-track') },
      createElement('span', { className: cx('stage-playhead'), style: { left: pct(frame) } }),
      keys.map((item, index) => createElement('button', {
        key: `${item.frame}-${index}`,
        type: 'button',
        className: cx('stage-key'),
        title: `${L('第', 'Frame ')}${item.frame}${L(' 帧', '')}`,
        style: { left: pct(item.frame) },
        onClick: () => { onSelectKey(item.ref) },
        onDoubleClick: () => { onDeleteKey(item.ref) },
      }))),
  )
}

/** 资源/镜头列表侧栏。 */
function Sidebar({ session, selectedId, onSelect, onAddActor, onDuplicateActor, onRemoveActor, onShotOp, onSwitchShot, L }: {
  session: EditSession
  selectedId: string
  onSelect: (id: string) => void
  onAddActor: (kind: 'humanoid' | 'primitive') => void
  onDuplicateActor: () => void
  onRemoveActor: () => void
  onShotOp: (op: 'add' | 'duplicate' | 'delete') => void
  onSwitchShot: (id: string) => void
  L: Translate
}): ReturnType<typeof createElement> {
  const shot = activeShot(session.document)
  return createElement('aside', { className: cx('stage-panel', 'stage-side') },
    createElement('h3', null, L('资源', 'Assets')),
    createElement('div', { className: cx('stage-actions') },
      button({ className: cx('btn', 'small'), onClick: () => { onAddActor('humanoid') } }, `+ ${L('人物', 'Person')}`),
      button({ className: cx('btn', 'small'), onClick: () => { onAddActor('primitive') } }, `+ ${L('物体', 'Prop')}`)),
    createElement('div', { className: cx('stage-actor-list') }, shot.actors.map(actor =>
      createElement('div', {
        key: actor.id,
        className: cx('stage-actor', actor.id === selectedId ? 'active' : ''),
        onClick: () => { onSelect(actor.id) },
      },
      createElement('span', { className: cx('stage-dot'), style: { background: actor.color } }),
      createElement('span', { className: cx('stage-actor-name') }, actor.name),
      actor.locked ? createElement('span', { className: cx('hint') }, '🔒') : null,
      actor.hidden ? createElement('span', { className: cx('hint') }, '👁') : null))),
    createElement('div', { className: cx('stage-actions') },
      button({ className: cx('btn', 'small'), onClick: onDuplicateActor, disabled: !selectedId }, L('复制对象', 'Duplicate')),
      button({ className: cx('btn', 'small', 'danger'), onClick: onRemoveActor, disabled: !selectedId }, L('删除对象', 'Remove'))),
    createElement('h3', null, L('镜头', 'Shots')),
    createElement('div', { className: cx('stage-actions') },
      button({ className: cx('btn', 'small'), onClick: () => { onShotOp('add') } }, `+ ${L('新建', 'Add')}`),
      button({ className: cx('btn', 'small'), onClick: () => { onShotOp('duplicate') } }, L('复制', 'Duplicate')),
      button({ className: cx('btn', 'small', 'danger'), onClick: () => { onShotOp('delete') } }, L('删除', 'Delete'))),
    createElement('div', { className: cx('stage-shot-list') }, session.document.shots.map(item =>
      createElement('button', {
        key: item.id,
        type: 'button',
        className: cx('stage-shot', item.id === session.document.activeShotId ? 'active' : ''),
        onClick: () => { onSwitchShot(item.id) },
      }, item.name))))
}

const JOINT_IDS = ['hips', 'spine', 'chest', 'neck', 'head', 'leftShoulder', 'leftElbow', 'leftWrist', 'rightShoulder', 'rightElbow', 'rightWrist', 'leftHip', 'leftKnee', 'leftAnkle', 'rightHip', 'rightKnee', 'rightAnkle'] as const

/** 属性面板：相机、选中对象与选中关节。 */
function Inspector({
  session, selectedId, selectedJoint, selectedKey, onSelectJoint,
  onUpdateActor, onUpdateCamera, onReset, onInterpolation, L,
}: {
  session: EditSession
  selectedId: string
  selectedJoint: string
  selectedKey: KeyframeRef | null
  onSelectJoint: (id: string) => void
  onUpdateActor: (patch: Parameters<typeof updateActor>[2]) => void
  onUpdateCamera: (patch: Partial<StageShot['camera']>) => void
  onReset: (mode: 'rotation' | 'scale' | 'ground') => void
  onInterpolation: (value: 'smooth' | 'linear' | 'hold') => void
  L: Translate
}): ReturnType<typeof createElement> {
  const shot = activeShot(session.document)
  const actor = shot.actors.find(item => item.id === selectedId)
  const vector = (
    label: string,
    value: readonly [number, number, number],
    commit: (index: 0 | 1 | 2, next: number) => void,
  ): ReturnType<typeof createElement> =>
    createElement('div', { className: cx('stage-vector') },
      createElement('span', null, label),
      ([0, 1, 2] as const).map(index => createElement('input', {
        key: index,
        type: 'number',
        step: 0.05,
        value: Number(value[index].toFixed(3)),
        'aria-label': `${label} ${'XYZ'[index]}`,
        onChange: (event: { target: { value: string } }) => {
          const next = Number(event.target.value)
          if (Number.isFinite(next)) commit(index, next)
        },
      })))
  const jointEditor = actor?.kind === 'humanoid'
    ? createElement('div', null,
      createElement('h4', null, L('骨骼', 'Skeleton')),
      createElement('div', { className: cx('stage-joints') }, JOINT_IDS.map(id =>
        createElement('button', {
          key: id,
          type: 'button',
          className: cx('chip', id === selectedJoint ? 'active' : ''),
          onClick: () => { onSelectJoint(id) },
        }, id))),
      selectedJoint
        ? ([0, 1, 2] as const).map(axis => createElement('label', { key: axis, className: cx('stage-field') },
          createElement('span', null, `${selectedJoint} ${'XYZ'[axis]}`),
          createElement('input', {
            type: 'range',
            min: -1.6,
            max: 1.6,
            step: 0.01,
            value: actor.pose?.joints[selectedJoint]?.[axis] ?? 0,
            onChange: (event: { target: { value: string } }) => {
              const joints = { ...(actor.pose?.joints ?? {}) }
              const rotation = [...(joints[selectedJoint] ?? [0, 0, 0])] as [number, number, number]
              rotation[axis] = Number(event.target.value)
              joints[selectedJoint] = rotation
              onUpdateActor({
                pose: {
                  clip: actor.pose?.clip ?? 'idle',
                  phase: actor.pose?.phase ?? 0,
                  continuousMotion: actor.pose?.continuousMotion ?? false,
                  rigRoot: actor.pose?.rigRoot ?? [0, 0, 0],
                  joints,
                },
              })
            },
          })))
        : null)
    : null
  return createElement('aside', { className: cx('stage-panel', 'stage-inspector') },
    createElement('h3', null, L('属性', 'Properties')),
    actor
      ? createElement('div', { className: cx('stage-form') },
        createElement('label', { className: cx('stage-field') },
          createElement('span', null, L('名称', 'Name')),
          createElement('input', {
            type: 'text',
            value: actor.name,
            onChange: (event: { target: { value: string } }) => { onUpdateActor({ name: event.target.value }) },
          })),
        createElement('label', { className: cx('stage-field') },
          createElement('span', null, L('颜色', 'Color')),
          createElement('input', {
            type: 'color',
            value: actor.color,
            onChange: (event: { target: { value: string } }) => { onUpdateActor({ color: event.target.value }) },
          })),
        vector(L('位置', 'Position'), actor.position, (index, next) => {
          const position = [...actor.position] as [number, number, number]
          position[index] = next
          onUpdateActor({ position })
        }),
        vector(L('旋转', 'Rotation'), actor.rotation, (index, next) => {
          const rotation = [...actor.rotation] as [number, number, number]
          rotation[index] = next
          onUpdateActor({ rotation })
        }),
        vector(L('缩放', 'Scale'), actor.scale, (index, next) => {
          const scale = [...actor.scale] as [number, number, number]
          scale[index] = next
          onUpdateActor({ scale })
        }),
        createElement('div', { className: cx('stage-actions') },
          button({ className: cx('btn', 'small'), onClick: () => { onReset('rotation') } }, L('旋转归零', 'Reset rotation')),
          button({ className: cx('btn', 'small'), onClick: () => { onReset('scale') } }, L('缩放归一', 'Reset scale')),
          button({ className: cx('btn', 'small'), onClick: () => { onReset('ground') } }, L('落到地面', 'Drop to ground')),
          button({ className: cx('btn', 'small'), onClick: () => { onUpdateActor({ locked: !actor.locked }) } }, actor.locked ? L('解锁', 'Unlock') : L('锁定', 'Lock')),
          button({ className: cx('btn', 'small'), onClick: () => { onUpdateActor({ hidden: !actor.hidden }) } }, actor.hidden ? L('显示', 'Show') : L('隐藏', 'Hide'))),
        jointEditor)
      : createElement('div', { className: cx('stage-form') },
        createElement('div', { className: cx('hint') }, L('未选择对象：下面编辑相机。', 'No object selected: editing the camera below.')),
        vector(L('相机位置', 'Camera position'), shot.camera.position, (index, next) => {
          const position = [...shot.camera.position] as [number, number, number]
          position[index] = next
          onUpdateCamera({ position })
        }),
        vector(L('相机旋转', 'Camera rotation'), shot.camera.rotation, (index, next) => {
          const rotation = [...shot.camera.rotation] as [number, number, number]
          rotation[index] = next
          onUpdateCamera({ rotation })
        }),
        createElement(NumberField, {
          label: L('焦距 (mm)', 'Focal length (mm)'),
          value: shot.camera.focalLength,
          min: 18,
          max: 120,
          onCommit: (value) => { onUpdateCamera({ focalLength: value }) },
        })),
    selectedKey
      ? createElement('div', null,
        createElement('h4', null, L('关键帧插值', 'Keyframe interpolation')),
        createElement('div', { className: cx('stage-actions') },
          ['smooth', 'linear', 'hold'].map(value => createElement('button', {
            key: value,
            type: 'button',
            className: cx('btn', 'small'),
            onClick: () => { onInterpolation(value as 'smooth' | 'linear' | 'hold') },
          }, value))))
      : null,
  )
}

/** 模型导入：把本机 GLB/GLTF/FBX 读成 blob URL，登记到活动镜头。 */
function readModelFile(file: File): { name: string; url: string } | null {
  if (!modelFormatOf(file.name)) return null
  return { name: file.name, url: URL.createObjectURL(file) }
}

export function StageEditor({ locale, projectId, onBack }: StageEditorProps): ReturnType<typeof createElement> {
  const L = useCallback<Translate>((zh, en) => (locale.toLowerCase().startsWith('zh') ? zh : en), [locale])
  const [projects, setProjects] = useState<StageSummary[]>([])
  const [session, setSession] = useState<EditSession | null>(null)
  const [stageId, setStageId] = useState('')
  const [frame, setFrame] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [selectedJoint, setSelectedJoint] = useState('')
  const [selectedKey, setSelectedKey] = useState<KeyframeRef | null>(null)
  const [clipboard, setClipboard] = useState<KeyframeClipboard | null>(null)
  const [blender, setBlender] = useState<{ available: boolean; version?: string } | null>(null)
  /** 新建导演台/新建镜头的初值；读设置失败或缺字段时是契约默认。 */
  const [defaults, setDefaults] = useState<StageDefaults>(STAGE_DEFAULTS)
  const fileInput = useRef<HTMLInputElement>(null)

  // 打开导演台时读一次设置作为新建初值；失败不阻塞打开，静默用契约默认。
  useEffect(() => {
    if (!projectId) return
    let cancelled = false
    fetchState()
      .then((state) => {
        if (!cancelled) setDefaults(stageDefaultsOf(state.settings))
      })
      .catch(() => {
        if (!cancelled) setDefaults(STAGE_DEFAULTS)
      })
    return () => {
      cancelled = true
    }
  }, [projectId])

  useEffect(() => {
    if (!projectId) return
    fetchBlenderStatus()
      .then(setBlender)
      .catch(() => {
        setBlender({ available: false })
      })
  }, [projectId])

  useEffect(() => {
    if (!projectId) return
    fetchStageList(projectId)
      .then((result) => {
        setProjects(result.stages)
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause))
      })
  }, [projectId])

  useEffect(() => {
    if (!toast) return undefined
    const timer = setTimeout(() => {
      setToast('')
    }, 1800)
    return () => {
      clearTimeout(timer)
    }
  }, [toast])

  // 播放：按帧率推进帧指针，到末尾循环。
  useEffect(() => {
    if (!playing || !session) return undefined
    const shot = activeShot(session.document)
    const total = Math.round(shot.timeline.fps * shot.timeline.durationSeconds)
    const timer = setInterval(() => {
      setFrame(current => (current + 1) % Math.max(1, total + 1))
    }, 1000 / shot.timeline.fps)
    return () => {
      clearInterval(timer)
    }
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
      setSelectedKey(null)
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
      // 新建导演台用设置初值（帧率/时长/焦距/画幅）；已存在文档打开时不被覆盖。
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
      setToast(L('已保存', 'Saved'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy('')
    }
  }, [L, session])

  const shotOp = useCallback((op: 'add' | 'duplicate' | 'delete') => {
    if (!session) return
    const document = session.document
    const result = op === 'add' ? addShotWithDefaults(document, defaults) : op === 'duplicate' ? duplicateShot(document, document.activeShotId) : deleteShot(document, document.activeShotId)
    if (result.ok) apply(result.document)
    else setToast(result.reason === 'max-shots' ? L('每个导演台最多 30 个镜头', 'At most 30 shots') : L('至少保留一个镜头', 'Keep at least one shot'))
  }, [L, apply, defaults, session])

  const switchTo = useCallback((id: string) => {
    setSession(current => (current ? { ...current, document: switchShotPersisting(current.document, id) } : current))
    setFrame(0)
    setSelectedKey(null)
    setSelectedId('')
  }, [])

  const addKeyframe = useCallback(() => {
    if (!session) return
    const shot = activeShot(session.document)
    const next = selectedId
      ? shot
      : captureCameraKeyframe(shot, frame, sampleCamera(shot.cameraTrack, frame, shot.camera))
    apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? next : item)) })
  }, [apply, frame, selectedId, session])

  const handleKey = useCallback((ref: KeyframeRef) => {
    setSelectedKey(ref)
    setFrame(ref.frame)
  }, [])

  const deleteKey = useCallback((ref: KeyframeRef) => {
    if (!session) return
    const shot = activeShot(session.document)
    const next = deleteKeyframe(shot, ref)
    apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? next : item)) })
    setSelectedKey(null)
  }, [apply, session])

  const copySelected = useCallback(() => {
    if (!session || !selectedKey) return
    const copied = copyKeyframe(activeShot(session.document), selectedKey)
    if (copied) {
      setClipboard(copied)
      setToast(L('关键帧已复制', 'Keyframe copied'))
    }
  }, [L, selectedKey, session])

  const pasteSelected = useCallback(() => {
    if (!session || !clipboard) return
    const shot = activeShot(session.document)
    const next = pasteKeyframe(shot, clipboard, frame, selectedId || undefined)
    apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? next : item)) })
  }, [apply, clipboard, frame, selectedId, session])

  const setInterpolation = useCallback((value: 'smooth' | 'linear' | 'hold') => {
    if (!session || !selectedKey) return
    const shot = activeShot(session.document)
    const next = setKeyframeInterpolation(shot, selectedKey, value)
    apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? next : item)) })
  }, [apply, selectedKey, session])

  const moveSelectedKey = useCallback((toFrame: number) => {
    if (!session || !selectedKey) return
    const shot = activeShot(session.document)
    const next = moveKeyframe(shot, selectedKey, toFrame)
    apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? next : item)) })
    setSelectedKey({ ...selectedKey, frame: toFrame })
  }, [apply, selectedKey, session])

  const setTimeline = useCallback((patch: { fps?: number; durationSeconds?: number }) => {
    if (!session) return
    const shot = activeShot(session.document)
    const result = applyTimeline(shot, patch)
    if (!result.ok) {
      setToast(L(`时长容不下最后一个关键帧：至少需要 ${result.requiredSeconds} 秒`, `Timeline too short for the last keyframe: needs ${result.requiredSeconds}s`))
      return
    }
    apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? result.shot : item)) })
  }, [L, apply, session])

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
    const actors = [...shot.actors, actor]
    apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? { ...item, actors } : item)) })
    setSelectedId(actor.id)
  }, [apply, session])

  const importModel = useCallback((file: File) => {
    if (!session) return
    if (file.name.toLowerCase().endsWith('.blend')) {
      const path = window.prompt(L('.blend 文件的本机绝对路径：', 'Absolute local path of the .blend file:'), '')
      if (!path?.trim()) return
      setBusy('blend')
      setError('')
      const projectIdToUse = session.document.projectId
      importBlend(projectIdToUse, path.trim())
        .then(({ file: relative }) => {
          addModelActor(file.name, `/drama-media/${projectIdToUse}/${relative}`)
          setToast(L('已从 .blend 导入', 'Imported from .blend'))
        })
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : String(cause))
        })
        .finally(() => {
          setBusy('')
        })
      return
    }
    const loaded = readModelFile(file)
    if (!loaded) {
      setToast(L('只支持 GLB / GLTF / FBX', 'Only GLB / GLTF / FBX are supported'))
      return
    }
    addModelActor(loaded.name, loaded.url)
  }, [L, addModelActor, session])

  const exportVideo = useCallback(async () => {
    if (!session) return
    setBusy('export')
    setError('')
    setPlaying(false)
    try {
      const onProgress = (done: number, total: number): void => {
        setToast(L(`导出中 ${done}/${total}`, `Exporting ${done}/${total}`))
      }
      const result = await renderStage(session.document, { onProgress })
      const extension = result.mime === 'video/mp4' ? 'mp4' : 'zip'
      download(result.blob, `${session.document.title}-${stageId}.${extension}`)
      // 同时回传宿主：写入项目目录并登记为白模素材，供后续 AI 视频生成引用。
      const shot = activeShot(session.document)
      const uploaded = await uploadStageExport({
        projectId: session.document.projectId,
        stageId,
        shotId: shot.id,
        mime: result.mime,
        base64: await blobToBase64(result.blob),
        frames: result.frames,
        fps: shot.timeline.fps,
        codec: result.codec,
      }).catch(() => null)
      setToast(uploaded
        ? (result.degraded ?? L(`导出完成，已登记白模素材：${uploaded.file}`, `Export complete, registered as white-model asset: ${uploaded.file}`))
        : (result.degraded ?? L('导出完成（登记素材失败，文件已下载）', 'Export complete (asset registration failed; file downloaded)')))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy('')
    }
  }, [L, session, stageId])

  if (!projectId) {
    return createElement('div', { className: cx('stage-page', 'stage-empty') },
      createElement('header', { className: cx('stage-header') },
        button({ className: cx('btn', 'small'), onClick: onBack }, `← ${L('返回', 'Back')}`),
        createElement('strong', null, L('3D导演台', "3D Director's Desk"))),
      createElement('p', { className: cx('hint') }, L('先在「影视画布」创建或选择项目，再打开导演台。', 'Create or select a project on the canvas first.')))
  }

  if (!session) {
    return createElement('div', { className: cx('stage-page') },
      createElement('header', { className: cx('stage-header') },
        button({ className: cx('btn', 'small'), onClick: onBack }, `← ${L('返回', 'Back')}`),
        createElement('strong', null, L('3D导演台', "3D Director's Desk")),
        createElement('button', {
          type: 'button',
          className: cx('btn', 'small', 'primary'),
          onClick: () => void create(),
          disabled: busy !== '',
        }, L('新建导演台', 'New stage'))),
      error ? createElement('div', { className: cx('message', 'error') }, error) : null,
      projects.length === 0
        ? createElement('div', { className: cx('empty') }, L('这个项目还没有导演台，点「新建导演台」开始。', 'No stages yet; click New stage.'))
        : createElement('div', { className: cx('stage-list') }, projects.map(item =>
          createElement('button', {
            key: item.id,
            type: 'button',
            className: cx('stage-card'),
            onClick: () => void open(item.id),
            disabled: busy !== '',
          },
          createElement('strong', null, item.title),
          createElement('span', { className: cx('hint') }, `${item.shotCount} ${L('个镜头', 'shots')} · ${item.updatedAt.slice(0, 10)}`)))))
  }

  const shot = activeShot(session.document)
  return createElement('div', { className: cx('stage-page', 'stage-editor') },
    createElement('header', { className: cx('stage-header') },
      button({ className: cx('btn', 'small'), onClick: onBack }, `← ${L('返回', 'Back')}`),
      createElement('strong', null, session.document.title),
      createElement('span', { className: cx('stage-spacer') }),
      button({ className: cx('btn', 'small'), onClick: () => { setSession(current => (current ? undo(current) : current)) } }, L('撤销', 'Undo')),
      button({ className: cx('btn', 'small'), onClick: () => { setSession(current => (current ? redo(current) : current)) } }, L('重做', 'Redo')),
      button({ className: cx('btn', 'small'), onClick: () => void save(), disabled: busy !== '' }, L('保存', 'Save')),
      button({ className: cx('btn', 'small', 'primary'), onClick: () => void exportVideo(), disabled: busy !== '' }, L('导出视频', 'Export video'))),
    error ? createElement('div', { className: cx('message', 'error') }, error) : null,
    // 画布平铺铺满工作区；资源、工具条、属性与时间轴都是浮在画布上方的半透明面板。
    createElement('div', { className: cx('stage-workspace') },
      createElement(Viewport, { session, frame, selectedId, onSelect: setSelectedId, L }),
      createElement(Sidebar, {
        session,
        selectedId,
        onSelect: setSelectedId,
        onAddActor: (kind) => { apply(addActor(session.document, kind)) },
        onDuplicateActor: () => {
          if (selectedId) apply(duplicateActor(session.document, selectedId))
        },
        onRemoveActor: () => {
          if (!selectedId) return
          apply(removeActor(session.document, selectedId))
          setSelectedId('')
        },
        onShotOp: shotOp,
        onSwitchShot: switchTo,
        L,
      }),
      createElement('div', { className: cx('stage-panel', 'stage-toolbar') },
        createElement('input', {
          ref: fileInput,
          type: 'file',
          accept: '.glb,.gltf,.fbx,.blend',
          className: cx('hidden-input'),
          onChange: (event: { target: { files: FileList | null; value: string } }) => {
            const file = event.target.files?.[0]
            if (file) importModel(file)
            event.target.value = ''
          },
        }),
        button({ className: cx('btn', 'small'), onClick: () => fileInput.current?.click() }, L('导入模型', 'Import model')),
        blender
          ? createElement('span', { className: cx('hint'), title: blender.version ?? '' },
            blender.available
              ? `${L('Blender', 'Blender')} ${blender.version ?? L('已就绪', 'ready')}`
              : L('未检测到 Blender（.blend 导入不可用）', 'Blender not detected (.blend import unavailable)'))
          : null,
        createElement('label', { className: cx('stage-field', 'inline') },
          createElement('span', null, L('帧率', 'FPS')),
          createElement('select', {
            value: shot.timeline.fps,
            onChange: (event: { target: { value: string } }) => { setTimeline({ fps: Number(event.target.value) }) },
          }, [24, 25, 30].map(value => createElement('option', { key: value, value }, value)))),
        createElement('label', { className: cx('stage-field', 'inline') },
          createElement('span', null, L('时长(秒)', 'Duration (s)')),
          createElement('input', {
            type: 'number',
            min: 1,
            max: 60,
            value: shot.timeline.durationSeconds,
            onChange: (event: { target: { value: string } }) => { setTimeline({ durationSeconds: Number(event.target.value) }) },
          }))),
      createElement('div', { className: cx('stage-panel', 'stage-timeline-dock') },
        createElement(Timeline, {
          shot,
          frame,
          playing,
          selectedTrack: selectedKey?.kind === 'actor' ? selectedKey.trackId : selectedId || 'camera',
          onSeek: setFrame,
          onTogglePlay: () => { setPlaying(value => !value) },
          onCapture: addKeyframe,
          onSelectKey: handleKey,
          onDeleteKey: deleteKey,
          L,
        }),
        createElement('div', { className: cx('stage-actions') },
          button({ className: cx('btn', 'small'), onClick: copySelected, disabled: !selectedKey }, L('复制关键帧', 'Copy key')),
          button({ className: cx('btn', 'small'), onClick: pasteSelected, disabled: !clipboard }, L('粘贴到当前帧', 'Paste at frame')),
          selectedKey
            ? createElement('button', {
              type: 'button',
              className: cx('btn', 'small'),
              onClick: () => {
                const target = window.prompt(L('移动到第几帧？', 'Move to frame?'), String(selectedKey.frame))
                if (target !== null) moveSelectedKey(Number(target) || 0)
              },
            }, L('移动关键帧', 'Move key'))
            : null)),
      createElement(Inspector, {
        session,
        selectedId,
        selectedJoint,
        selectedKey,
        onSelectJoint: setSelectedJoint,
        onUpdateActor: (patch) => { apply(updateActor(session.document, selectedId, patch)) },
        onUpdateCamera: (patch) => {
          const next = { ...shot, camera: { ...shot.camera, ...patch } }
          apply({ ...session.document, shots: session.document.shots.map(item => (item.id === shot.id ? next : item)) })
        },
        onReset: (mode) => { apply(resetActorTransform(session.document, selectedId, mode)) },
        onInterpolation: setInterpolation,
        L,
      })),
    toast ? createElement('div', { className: cx('stage-toast') }, toast) : null,
  )
}
