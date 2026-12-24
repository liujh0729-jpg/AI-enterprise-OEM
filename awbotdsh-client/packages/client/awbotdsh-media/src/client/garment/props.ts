/**
 * 3D 服装设计场景里的「舞台物件」（内置物体 / 导入模型）与场景辅助：
 * - 内置物体用 three.js 程序化几何体构建（盒、球、圆柱、圆锥、平面、人台基座）；
 * - 导入模型（GLB / GLTF / FBX）由调用方通过 `attachImportedModel` 异步挂到物件节点上；
 * - 视角操控工具：缩放、重置视角、显示开关都通过纯函数操作相机与场景对象。
 *
 * 本文件不依赖 React，便于在 jsdom 里直接测试。
 */
import * as THREE from 'three'

import type { GarmentDocument, GarmentStageProp, GarmentStagePropKind } from '../../contract/garment.js'

/** 内置可放置物体目录（顺序即界面顺序）。 */
export const PROP_CATALOG: ReadonlyArray<{
  readonly kind: Exclude<GarmentStagePropKind, 'model'>
  readonly labelZh: string
  readonly labelEn: string
  readonly color: string
}> = [
  { kind: 'podest', labelZh: '人台基座', labelEn: 'Display pedestal', color: '#3b3a36' },
  { kind: 'box', labelZh: '立方体', labelEn: 'Box', color: '#8fa3c7' },
  { kind: 'sphere', labelZh: '球体', labelEn: 'Sphere', color: '#c9a7b8' },
  { kind: 'cylinder', labelZh: '圆柱体', labelEn: 'Cylinder', color: '#d8d3c8' },
  { kind: 'cone', labelZh: '圆锥体', labelEn: 'Cone', color: '#e0b85a' },
  { kind: 'plane', labelZh: '平面', labelEn: 'Plane', color: '#5a5a55' },
]

/** 取内置物体目录项；未知类型返回 undefined。 */
export function findPropCatalogItem(kind: GarmentStagePropKind): (typeof PROP_CATALOG)[number] | undefined {
  return PROP_CATALOG.find(item => item.kind === kind)
}

export interface MakePropInput {
  readonly kind: Exclude<GarmentStagePropKind, 'model'>
  readonly id?: string
  readonly name?: string
  readonly color?: string
  readonly position?: readonly [number, number, number]
  readonly rotation?: readonly [number, number, number]
  readonly scale?: readonly [number, number, number]
}

/** 构造一个新放置的内置物件（默认放在人体右侧的地面上，避免与人体重叠）。 */
export function makeStageProp(input: MakePropInput): GarmentStageProp {
  const item = findPropCatalogItem(input.kind)
  const defaultPosition: readonly [number, number, number] = input.kind === 'podest' ? [0, 0, 0] : [0.55, 0.25, 0]
  return {
    id: input.id ?? `prop_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    name: input.name ?? '',
    kind: input.kind,
    color: input.color ?? item?.color ?? '#8fa3c7',
    position: input.position ?? defaultPosition,
    rotation: input.rotation ?? [0, 0, 0],
    scale: input.scale ?? [1, 1, 1],
    visible: true,
  }
}

/** 内置物体的几何体：按类型给出单位尺寸的几何体。 */
function geometryFor(kind: GarmentStagePropKind): THREE.BufferGeometry {
  switch (kind) {
    case 'sphere':
      return new THREE.SphereGeometry(0.15, 28, 20)
    case 'cylinder':
      return new THREE.CylinderGeometry(0.12, 0.12, 0.35, 28)
    case 'cone':
      return new THREE.ConeGeometry(0.15, 0.35, 28)
    case 'plane':
      return new THREE.PlaneGeometry(0.6, 0.6)
    case 'podest':
      return new THREE.CylinderGeometry(0.42, 0.46, 0.08, 40)
    case 'model':
    case 'box':
    default:
      return new THREE.BoxGeometry(0.25, 0.25, 0.25)
  }
}

/**
 * 构建舞台物件的 three.js 节点：设置位置 / 旋转 / 缩放 / 颜色 / 显隐。
 * `model` 类型只建一个空的 Group（模型对象由 `attachImportedModel` 异步挂上）。
 */
export function buildPropObject(prop: GarmentStageProp): THREE.Object3D {
  const node = new THREE.Group()
  node.name = `prop:${prop.id}`
  node.userData.propId = prop.id
  node.userData.propKind = prop.kind
  if (prop.kind !== 'model') {
    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(prop.color),
      roughness: 0.7,
      metalness: 0.05,
    })
    const mesh = new THREE.Mesh(geometryFor(prop.kind), material)
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.name = `propMesh:${prop.id}`
    node.add(mesh)
  }
  applyPropTransform(node, prop)
  node.visible = prop.visible
  return node
}

/** 把物件的位置 / 旋转（角度）/ 缩放写回节点。 */
export function applyPropTransform(node: THREE.Object3D, prop: GarmentStageProp): void {
  node.position.set(prop.position[0], prop.position[1], prop.position[2])
  node.rotation.set(
    THREE.MathUtils.degToRad(prop.rotation[0]),
    THREE.MathUtils.degToRad(prop.rotation[1]),
    THREE.MathUtils.degToRad(prop.rotation[2]),
  )
  node.scale.set(prop.scale[0], prop.scale[1], prop.scale[2])
}

/** 释放一棵 three.js 对象树里的几何体与材质（导入模型也复用）。 */
export function disposeObject3d(root: THREE.Object3D): void {
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return
    const geometry = child.geometry as THREE.BufferGeometry
    geometry.dispose()
    const source = child.material as THREE.Material | THREE.Material[]
    const materials: THREE.Material[] = Array.isArray(source) ? source : [source]
    for (const material of materials) material.dispose()
  })
}

/**
 * 把导入的模型挂到指定物件的节点上（先清掉旧内容）。
 * @param scene - three.js 场景对象（或任意根节点）。
 * @param propId - 舞台物件 id。
 * @param model - 已加载的模型对象。
 * @returns 是否找到对应节点并挂载成功。
 */
export function attachImportedModel(root: THREE.Object3D, propId: string, model: THREE.Object3D): boolean {
  const found: THREE.Object3D[] = []
  root.traverse((child) => {
    if (found.length === 0 && child.userData.propId === propId) found.push(child)
  })
  const node = found[0]
  if (node === undefined) return false
  for (const child of [...node.children]) {
    node.remove(child)
    disposeObject3d(child)
  }
  node.add(model)
  return true
}

/** 视口显示开关状态（不持久化，只影响当前查看）。 */
export interface ViewportDisplayOptions {
  readonly showGrid: boolean
  readonly showGround: boolean
  readonly showAxes: boolean
  readonly showAvatar: boolean
}

/** 默认显示设置：网格、地面、坐标轴开，人体由文档决定。 */
export const DEFAULT_DISPLAY_OPTIONS: ViewportDisplayOptions = {
  showGrid: true,
  showGround: true,
  showAxes: true,
  showAvatar: true,
}

/** 把显示开关应用到场景对象上。 */
export function applyDisplayOptions(scene: {
  avatar: THREE.Object3D
  ground: THREE.Object3D
  grid: THREE.Object3D
  axes: THREE.Object3D
}, options: ViewportDisplayOptions): void {
  scene.grid.visible = options.showGrid
  scene.ground.visible = options.showGround
  scene.axes.visible = options.showAxes
  scene.avatar.visible = options.showAvatar
}

/** 缩放步长：每次按钮改变相机距离的比例。 */
export const ZOOM_STEP = 0.82

/** 相机距离范围（与 OrbitControls 的 minDistance / maxDistance 一致）。 */
export const MIN_CAMERA_DISTANCE = 0.5
export const MAX_CAMERA_DISTANCE = 12

/**
 * 沿相机当前视线方向缩放（zoomIn 为 true 时靠近，false 时远离），距离夹在
 * [MIN_CAMERA_DISTANCE, MAX_CAMERA_DISTANCE] 之间，不改变观察目标点。
 * @returns 缩放后的距离。
 */
export function zoomCamera(camera: THREE.PerspectiveCamera, target: THREE.Vector3, zoomIn: boolean): number {
  const offset = new THREE.Vector3().subVectors(camera.position, target)
  const current = offset.length()
  if (current === 0) return 0
  const desired = zoomIn ? current * ZOOM_STEP : current / ZOOM_STEP
  const distance = Math.min(MAX_CAMERA_DISTANCE, Math.max(MIN_CAMERA_DISTANCE, desired))
  offset.setLength(distance)
  camera.position.copy(target).add(offset)
  camera.lookAt(target)
  camera.updateMatrixWorld()
  return distance
}

/** 视角 id（与 `scene.ts` 的 `GarmentCameraView` 一致）。 */
export type GarmentViewId = 'front' | 'back' | 'left' | 'right' | 'top' | 'threeQuarter'

/** 多视图布局：单视图、双视图（正面 + 侧面）、四视图（正面 / 左侧 / 背面 / 3/4）。 */
export type ViewportLayout = 'single' | 'dual' | 'quad'

/** 多视图布局选项与每个格子默认对应的视角。 */
export const VIEWPORT_LAYOUTS: ReadonlyArray<{
  readonly id: ViewportLayout
  readonly labelZh: string
  readonly labelEn: string
  readonly views: readonly GarmentViewId[]
}> = [
  { id: 'single', labelZh: '单视图', labelEn: 'Single view', views: ['threeQuarter'] },
  { id: 'dual', labelZh: '双视图', labelEn: 'Dual view', views: ['front', 'left'] },
  { id: 'quad', labelZh: '四视图', labelEn: 'Quad view', views: ['front', 'left', 'back', 'threeQuarter'] },
]

/** 取某个布局下的默认视角列表。 */
export function viewsForLayout(layout: ViewportLayout): readonly GarmentViewId[] {
  const found = VIEWPORT_LAYOUTS.find(item => item.id === layout)
  return found === undefined ? ['threeQuarter'] : found.views
}

/** 文档里是否有舞台物件（用于界面提示/测试）。 */
export function hasStageProps(document: Pick<GarmentDocument, 'stageProps'>): boolean {
  return (document.stageProps ?? []).length > 0
}
