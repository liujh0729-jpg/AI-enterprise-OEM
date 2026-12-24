/**
 * 3D 服装试衣场景（three.js）：内置人体 + 内置布料网格 + 实时 PBD 模拟 + 渲染快照/视频。
 *
 * 完全在浏览器内运行，不依赖外部 Style3D / UE。复用 3D 导演台的基础：
 * - 人体沿用导演台人形关节命名（`../stage/three-scene.ts` 的 `HUMANOID_JOINT_IDS`），按体型比例摆位；
 * - 逐帧视频导出复用 `../stage/video-encoder.ts` 的 WebCodecs + mediabunny 封装；
 * - 成衣网格来自 `./engine/geometry.ts`（与宿主 `src/garment/geometry.ts` 一致），
 *   模拟由 `./engine/simulation.ts` 的 PBD 解算器驱动。
 */
import * as THREE from 'three'

import type { GarmentAvatarKind, GarmentDocument } from '../../contract/garment.js'
import type { AvatarMeasure } from './engine/geometry.js'
import { avatarMeasure, buildGarmentMeshes, buildSewingPairs } from './engine/geometry.js'
import { createSimState, stepSimulation, type GarmentSimState } from './engine/simulation.js'
import { HUMANOID_JOINT_IDS } from '../stage/three-scene.js'
import { canEncodeVideo, openFrameEncoder } from '../stage/video-encoder.js'
import { attachImportedModel, buildPropObject, disposeObject3d } from './props.js'

/** 一个片区的 three.js 资源。 */
export interface PieceView {
  readonly pieceId: string
  readonly mesh: THREE.Mesh
  readonly geometry: THREE.BufferGeometry
  readonly material: THREE.MeshStandardMaterial
  readonly vertexCount: number
}

/** 一个舞台物件（放置的内置物体 / 导入的模型）的 three.js 资源。 */
export interface PropView {
  readonly id: string
  readonly object: THREE.Object3D
}

/** 试衣场景运行时。 */
export interface GarmentScene {
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  readonly avatar: THREE.Group
  readonly pieces: readonly PieceView[]
  readonly sewingLines: readonly THREE.Line[]
  /** 地面（圆形台面），可显隐。 */
  readonly ground: THREE.Mesh
  /** 参考网格，可显隐。 */
  readonly grid: THREE.GridHelper
  /** 坐标轴，可显隐。 */
  readonly axes: THREE.AxesHelper
  /** 图片生成 3D 的参考模型容器；加载完成前为空 Group，失败时保持为空。 */
  readonly referenceModel: THREE.Group
  /** 舞台物件容器：每个物件对应一个子节点，便于整体显隐与销毁。 */
  readonly propsGroup: THREE.Group
  /** 已构建的舞台物件列表。 */
  readonly props: readonly PropView[]
  /** 试衣人体身高（米），用于视角预设与轨道控制目标点。 */
  readonly avatarHeight: number
  sim: GarmentSimState
  dispose(): void
}

/** 参考模型的加载结果：成功时给出加载好的对象，失败时给出原因（不抛出）。 */
export type ReferenceModelLoader = (url: string, format: 'glb' | 'gltf') => Promise<THREE.Object3D>

/** 默认加载器：按需动态导入 three 的 GLTFLoader。 */
async function loadGltfReference(url: string): Promise<THREE.Object3D> {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js')
  const gltf = await new GLTFLoader().loadAsync(url)
  return gltf.scene
}

/** 参考模型可支持的格式（`glb` / `gltf`）。 */
export function isReferenceModelFormat(format: string): format is 'glb' | 'gltf' {
  return format === 'glb' || format === 'gltf'
}

/** 把模型树里的网格材质改成半透明，便于与内置试衣网格对比。 */
function makeTranslucent(root: THREE.Object3D): void {
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return
    const source: THREE.Material | THREE.Material[] = child.material as THREE.Material | THREE.Material[]
    const materials: THREE.Material[] = Array.isArray(source) ? source : [source]
    const next = materials.map((material) => {
      const copy = material.clone()
      copy.transparent = true
      copy.opacity = 0.5
      copy.depthWrite = false
      return copy
    })
    child.material = Array.isArray(source) ? next : (next[0] ?? source)
  })
}

/** 释放一棵 three.js 对象树里的几何与材质。 */
function disposeObject(root: THREE.Object3D): void {
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return
    ;(child.geometry as THREE.BufferGeometry).dispose()
    const source: THREE.Material | THREE.Material[] = child.material as THREE.Material | THREE.Material[]
    const materials: THREE.Material[] = Array.isArray(source) ? source : [source]
    for (const material of materials) material.dispose()
  })
}

/** 人体关节在 measure 下的坐标：沿用导演台的人形关节命名，按体型比例摆位。 */
function jointPositions(measure: AvatarMeasure): Record<string, [number, number, number]> {
  const h = measure.height
  const halfBust = measure.bust / (2 * Math.PI)
  return {
    hips: [0, measure.hipY, 0],
    spine: [0, measure.hipY + 0.15 * h, 0],
    chest: [0, measure.shoulderY - 0.12 * h, 0],
    neck: [0, measure.shoulderY - 0.03 * h, 0],
    head: [0, measure.headY, 0],
    leftShoulder: [-(halfBust + 0.05), measure.shoulderY - 0.03 * h, 0],
    leftElbow: [-(halfBust + 0.1), measure.shoulderY - 0.19 * h, 0],
    leftWrist: [-(halfBust + 0.12), measure.shoulderY - 0.35 * h, 0],
    rightShoulder: [halfBust + 0.05, measure.shoulderY - 0.03 * h, 0],
    rightElbow: [halfBust + 0.1, measure.shoulderY - 0.19 * h, 0],
    rightWrist: [halfBust + 0.12, measure.shoulderY - 0.35 * h, 0],
    leftHip: [-0.085, measure.hipY, 0],
    leftKnee: [-0.085, measure.hipY * 0.55, 0],
    leftAnkle: [-0.085, 0.04, 0],
    rightHip: [0.085, measure.hipY, 0],
    rightKnee: [0.085, measure.hipY * 0.55, 0],
    rightAnkle: [0.085, 0.04, 0],
  }
}

/** 校验关节名单只使用导演台定义过的关节名，避免两套人形命名分叉。 */
function assertKnownJoints(joints: Record<string, [number, number, number]>): void {
  const known = new Set(HUMANOID_JOINT_IDS)
  for (const name of Object.keys(joints)) {
    if (!known.has(name)) throw new Error(`未知的人形关节：${name}`)
  }
}

/** 关节坐标读取器：缺少关节时抛出带名字的错误。 */
function jointAt(joints: Record<string, [number, number, number]>, name: string): [number, number, number] {
  const position = joints[name]
  if (!position) throw new Error(`缺少人形关节：${name}`)
  return position
}

/** 构建抽象人结构模型（球头、圆柱颈、圆柱躯干、胶囊四肢），关节按导演台同名关节体系摆位。 */
function buildAbstractAvatar(measure: AvatarMeasure, joints: Record<string, [number, number, number]>): THREE.Group {
  const group = new THREE.Group()
  const skin = new THREE.MeshStandardMaterial({ color: new THREE.Color('#b9a898'), roughness: 0.8, metalness: 0 })
  const headRadius = measure.height * 0.055
  const head = new THREE.Mesh(new THREE.SphereGeometry(headRadius, 24, 18), skin)
  const headPosition = jointAt(joints, 'head')
  head.position.set(headPosition[0], headPosition[1], headPosition[2])
  group.add(head)

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(headRadius * 0.45, headRadius * 0.5, measure.height * 0.04, 16), skin)
  neck.position.set(0, measure.headY - headRadius * 1.15, 0)
  group.add(neck)

  const torsoHeight = measure.shoulderY - measure.hipY * 0.78
  const torso = new THREE.Mesh(
    new THREE.CylinderGeometry((measure.bust / (2 * Math.PI)) * 1.05, (measure.hip / (2 * Math.PI)) * 1.05, torsoHeight, 24, 1, true),
    new THREE.MeshStandardMaterial({ color: new THREE.Color('#a8988a'), roughness: 0.82, metalness: 0, side: THREE.DoubleSide }),
  )
  torso.position.set(0, (measure.shoulderY + measure.hipY * 0.78) / 2, 0)
  torso.scale.set(1, 1, 0.68)
  group.add(torso)

  const limb = (length: number, radius: number): THREE.Mesh =>
    new THREE.Mesh(new THREE.CapsuleGeometry(radius, Math.max(0.02, length - radius * 2), 6, 12), skin)
  for (const side of ['left', 'right'] as const) {
    const shoulder = jointAt(joints, `${side}Shoulder`)
    const wrist = jointAt(joints, `${side}Wrist`)
    const arm = limb(Math.max(0.1, shoulder[1] - wrist[1]), 0.042)
    arm.position.set((shoulder[0] + wrist[0]) / 2, (shoulder[1] + wrist[1]) / 2, 0)
    group.add(arm)
    const hip = jointAt(joints, `${side}Hip`)
    const ankle = jointAt(joints, `${side}Ankle`)
    const leg = limb(Math.max(0.1, hip[1] - ankle[1]), 0.06)
    leg.position.set((hip[0] + ankle[0]) / 2, (hip[1] + ankle[1]) / 2, 0)
    group.add(leg)
  }
  return group
}

/**
 * 构建真人模型：全部用程序化几何体（旋转体躯干 + 椭球头 + 分段四肢 + 头发/五官/手/脚），
 * 尺寸取自同一个 measure，服装版片仍按 measure 包裹，因此能贴合人体。
 * 第一个子节点保持为头部（与抽象人一致，便于测试按 children[0] 比较身高）。
 */
function buildHumanAvatar(measure: AvatarMeasure, joints: Record<string, [number, number, number]>): THREE.Group {
  const group = new THREE.Group()
  const h = measure.height
  const halfBust = measure.bust / (2 * Math.PI)
  const halfWaist = measure.waist / (2 * Math.PI)
  const halfHip = measure.hip / (2 * Math.PI)
  const skin = new THREE.MeshStandardMaterial({ color: new THREE.Color('#e0b49a'), roughness: 0.62, metalness: 0 })
  const skinShade = new THREE.MeshStandardMaterial({ color: new THREE.Color('#d3a288'), roughness: 0.66, metalness: 0 })
  const hair = new THREE.MeshStandardMaterial({ color: new THREE.Color('#2a211c'), roughness: 0.75, metalness: 0.02 })
  const eye = new THREE.MeshStandardMaterial({ color: new THREE.Color('#1f1b18'), roughness: 0.4, metalness: 0 })
  const lip = new THREE.MeshStandardMaterial({ color: new THREE.Color('#b56f6b'), roughness: 0.55, metalness: 0 })

  // 头部：椭球 + 头发帽 + 眼睛 + 嘴唇 + 鼻尖（头一个加入，children[0]）。
  const headRadius = h * 0.055
  const headPosition = jointAt(joints, 'head')
  const head = new THREE.Mesh(new THREE.SphereGeometry(headRadius, 32, 24), skin)
  head.name = 'human_head'
  head.scale.set(0.86, 1.12, 0.94)
  head.position.set(headPosition[0], headPosition[1], headPosition[2])
  group.add(head)

  const hairCap = new THREE.Mesh(
    new THREE.SphereGeometry(headRadius * 1.06, 32, 20, 0, Math.PI * 2, 0, Math.PI * 0.58),
    hair,
  )
  hairCap.name = 'human_hair'
  hairCap.scale.set(0.9, 1.14, 0.98)
  hairCap.position.set(headPosition[0], headPosition[1] + headRadius * 0.06, -headRadius * 0.06)
  hairCap.rotation.x = -0.18
  group.add(hairCap)
  const hairBack = new THREE.Mesh(new THREE.SphereGeometry(headRadius * 0.92, 24, 16), hair)
  hairBack.name = 'human_hair_back'
  hairBack.scale.set(0.84, 1.1, 0.62)
  hairBack.position.set(headPosition[0], headPosition[1] + headRadius * 0.02, -headRadius * 0.34)
  group.add(hairBack)

  for (const sign of [-1, 1]) {
    const eyeMesh = new THREE.Mesh(new THREE.SphereGeometry(headRadius * 0.1, 12, 10), eye)
    eyeMesh.name = `human_eye_${sign < 0 ? 'l' : 'r'}`
    eyeMesh.position.set(
      headPosition[0] + sign * headRadius * 0.3,
      headPosition[1] + headRadius * 0.12,
      headPosition[2] + headRadius * 0.8,
    )
    group.add(eyeMesh)
  }
  const nose = new THREE.Mesh(new THREE.SphereGeometry(headRadius * 0.11, 12, 10), skinShade)
  nose.name = 'human_nose'
  nose.position.set(headPosition[0], headPosition[1] - headRadius * 0.06, headPosition[2] + headRadius * 0.9)
  group.add(nose)
  const mouth = new THREE.Mesh(new THREE.SphereGeometry(headRadius * 0.13, 14, 10), lip)
  mouth.name = 'human_mouth'
  mouth.scale.set(1.5, 0.42, 0.6)
  mouth.position.set(headPosition[0], headPosition[1] - headRadius * 0.42, headPosition[2] + headRadius * 0.78)
  group.add(mouth)

  // 颈部：上细下粗的圆台。
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(headRadius * 0.36, headRadius * 0.46, h * 0.045, 20), skin)
  neck.name = 'human_neck'
  neck.position.set(0, measure.headY - headRadius * 1.18, 0)
  group.add(neck)

  // 躯干：旋转体（LatheGeometry）按肩→胸→腰→臀→大腿根半径轮廓，绕 y 轴旋转后压扁成椭圆截面。
  const torsoTop = measure.shoulderY + 0.005
  const torsoBottom = measure.hipY * 0.78
  const torsoHeight = torsoTop - torsoBottom
  const profile: Array<[number, number]> = [
    [0.0, 0],
    [halfHip * 0.9, 0.06],
    [halfHip * 1.06, 0.16],
    [halfHip * 1.12, 0.34],
    [halfWaist * 1.08, 0.56],
    [halfBust * 1.04, 0.74],
    [halfBust * 1.12, 0.84],
    [halfBust * 1.02, 0.92],
    [halfBust * 0.78, 0.97],
    [halfBust * 0.3, 1.0],
    [0.0, 1.0],
  ]
  const torsoPoints = profile.map(([radius, ratio]) => new THREE.Vector2(radius, ratio * torsoHeight))
  const torso = new THREE.Mesh(new THREE.LatheGeometry(torsoPoints, 48), skin)
  torso.name = 'human_torso'
  torso.position.set(0, torsoBottom, 0)
  torso.scale.set(1, 1, 0.68)
  group.add(torso)

  // 肩膀：左右各一个椭球，衔接躯干与手臂。
  const shoulderJointY = jointAt(joints, 'leftShoulder')[1]
  for (const side of ['left', 'right'] as const) {
    const shoulder = jointAt(joints, `${side}Shoulder`)
    const deltoid = new THREE.Mesh(new THREE.SphereGeometry(halfBust * 0.34, 20, 14), skin)
    deltoid.name = `human_shoulder_${side}`
    deltoid.scale.set(1, 0.9, 0.92)
    deltoid.position.set(shoulder[0] * 0.72, shoulderJointY + h * 0.006, 0)
    group.add(deltoid)
  }
  // 胸部：轻微隆起，增加真人感。
  for (const sign of [-1, 1]) {
    const chest = new THREE.Mesh(new THREE.SphereGeometry(halfBust * 0.3, 20, 14), skin)
    chest.name = `human_chest_${sign < 0 ? 'l' : 'r'}`
    chest.scale.set(0.95, 0.82, 0.62)
    const chestY = measure.hipY + (measure.shoulderY - measure.hipY) * 0.7
    const chestZ = halfBust * (measure.bust > 0.9 ? 0.5 : 0.6)
    chest.position.set(sign * halfBust * 0.42, chestY, chestZ)
    group.add(chest)
  }

  // 四肢：上臂/前臂/大腿/小腿，各段胶囊体半径从近端到远端渐细。
  const segment = (
    name: string,
    from: [number, number, number],
    to: [number, number, number],
    radius: number,
    material: THREE.Material,
  ): void => {
    const length = Math.max(0.04, Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]))
    const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, Math.max(0.02, length - radius * 2), 8, 16), material)
    mesh.name = name
    mesh.position.set((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2)
    mesh.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(to[0] - from[0], to[1] - from[1], to[2] - from[2]).normalize(),
    )
    group.add(mesh)
  }
  for (const side of ['left', 'right'] as const) {
    const shoulder = jointAt(joints, `${side}Shoulder`)
    const elbow = jointAt(joints, `${side}Elbow`)
    const wrist = jointAt(joints, `${side}Wrist`)
    const armRadius = Math.max(0.028, h * 0.019)
    segment(`human_upper_arm_${side}`, shoulder, elbow, armRadius * 1.12, skin)
    segment(`human_forearm_${side}`, elbow, wrist, armRadius * 0.88, skin)
    // 手：椭球。
    const hand = new THREE.Mesh(new THREE.SphereGeometry(armRadius * 1.15, 16, 12), skinShade)
    hand.name = `human_hand_${side}`
    hand.scale.set(0.82, 1.35, 0.62)
    hand.position.set(wrist[0], wrist[1] - armRadius * 1.1, wrist[2])
    group.add(hand)

    const hip = jointAt(joints, `${side}Hip`)
    const knee = jointAt(joints, `${side}Knee`)
    const ankle = jointAt(joints, `${side}Ankle`)
    const legRadius = Math.max(0.045, h * 0.03)
    segment(`human_thigh_${side}`, hip, knee, legRadius * 1.22, skin)
    segment(`human_calf_${side}`, knee, ankle, legRadius * 0.86, skin)
    // 脚：椭球朝前（+z）。
    const foot = new THREE.Mesh(new THREE.SphereGeometry(legRadius * 0.95, 18, 12), skinShade)
    foot.name = `human_foot_${side}`
    foot.scale.set(0.82, 0.5, 1.9)
    foot.position.set(ankle[0], ankle[1] - 0.012, ankle[2] + legRadius * 0.9)
    group.add(foot)
  }
  return group
}

/** 构建试衣人体：`abstract` 为抽象人结构模型，`human` 为程序化生成的真人模型。 */
function buildAvatar(measure: AvatarMeasure, kind: GarmentAvatarKind = 'abstract'): THREE.Group {
  const joints = jointPositions(measure)
  assertKnownJoints(joints)
  const group = kind === 'human' ? buildHumanAvatar(measure, joints) : buildAbstractAvatar(measure, joints)
  group.name = 'avatar'
  group.userData.avatarKind = kind
  return group
}

/** 创建场景时的可选回调（用于参考模型异步加载进度与结果）。 */
export interface GarmentSceneOptions {
  /** 加载参考模型用的加载器；测试可注入 fake，默认用 GLTFLoader。 */
  readonly loadReference?: ReferenceModelLoader
  /** 参考模型加载成功后回调（参数为挂到场景里的对象）。 */
  readonly onReferenceLoaded?: (object: THREE.Object3D) => void
  /** 参考模型加载失败时回调（原因文本）；不传时静默忽略。 */
  readonly onReferenceError?: (message: string) => void
  /** 加载导入模型（GLB / GLTF / FBX）用的加载器；测试可注入 fake，默认动态导入对应 loader。 */
  readonly loadModel?: (url: string, format: 'glb' | 'gltf' | 'fbx') => Promise<THREE.Object3D>
  /** 导入模型加载成功后回调（物件 id 与挂载的对象）。 */
  readonly onModelLoaded?: (propId: string, object: THREE.Object3D) => void
  /** 导入模型加载失败时回调（物件 id 与原因文本）；不传时静默忽略。 */
  readonly onModelError?: (propId: string, message: string) => void
}

/** 默认导入模型加载器：按格式动态导入 GLTFLoader / FBXLoader。 */
async function loadModelFile(url: string, format: 'glb' | 'gltf' | 'fbx'): Promise<THREE.Object3D> {
  if (format === 'fbx') {
    const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js')
    return new FBXLoader().loadAsync(url)
  }
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js')
  const gltf = await new GLTFLoader().loadAsync(url)
  return gltf.scene
}

/** 由款式文档构建试衣场景。 */
export function createGarmentScene(document: GarmentDocument, options: GarmentSceneOptions = {}): GarmentScene {
  const measure = avatarMeasure(document.avatarPreset)
  const scene = new THREE.Scene()
  scene.background = new THREE.Color('#1b1b19')

  const ambient = new THREE.AmbientLight(new THREE.Color('#ffffff'), 0.55)
  const key = new THREE.DirectionalLight(new THREE.Color('#fff5e8'), 2.1)
  key.position.set(2.5, 4, 3)
  const fill = new THREE.DirectionalLight(new THREE.Color('#c8d6ff'), 0.8)
  fill.position.set(-3, 2, -2)
  const rim = new THREE.DirectionalLight(new THREE.Color('#ffffff'), 0.5)
  rim.position.set(0, 2, -4)
  scene.add(ambient, key, fill, rim)

  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(1.6, 48),
    new THREE.MeshStandardMaterial({ color: new THREE.Color('#2c2c29'), roughness: 0.95, metalness: 0 }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  scene.add(ground)

  const grid = new THREE.GridHelper(3, 24, 0x4a4a44, 0x333330)
  scene.add(grid)

  const axes = new THREE.AxesHelper(0.5)
  scene.add(axes)

  const avatarKind: GarmentAvatarKind = document.avatarKind === 'human' ? 'human' : 'abstract'
  const avatar = buildAvatar(measure, avatarKind)
  avatar.visible = document.arrangement.showAvatar
  scene.add(avatar)

  const meshes = buildGarmentMeshes(document)
  const pieces: PieceView[] = meshes.map((meshData) => {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(meshData.positions), 3))
    geometry.setIndex(new THREE.BufferAttribute(meshData.indices, 1))
    geometry.computeVertexNormals()
    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(meshData.fabric.color),
      roughness: Math.max(0.08, 1 - meshData.fabric.sheen),
      metalness: 0.02,
      transparent: meshData.fabric.opacity < 1,
      opacity: meshData.fabric.opacity,
      side: THREE.DoubleSide,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = meshData.pieceId
    mesh.visible = meshData.visible
    scene.add(mesh)
    return {
      pieceId: meshData.pieceId,
      mesh,
      geometry,
      material,
      vertexCount: meshData.positions.length / 3,
    }
  })

  const sewingLines: THREE.Line[] = buildSewingPairs(document).map((pair) => {
    const geometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(pair.from[0], pair.from[1], pair.from[2]),
      new THREE.Vector3(pair.to[0], pair.to[1], pair.to[2]),
    ])
    const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: 0xe0b85a }))
    scene.add(line)
    return line
  })

  const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 50)
  camera.position.set(0, measure.height * 0.62, measure.height * 2.1)
  camera.lookAt(0, measure.height * 0.55, 0)

  // 参考模型：有 `referenceModel` 且格式为 glb/gltf 时异步加载并半透明叠加。
  const referenceModel = new THREE.Group()
  referenceModel.name = 'referenceModel'
  scene.add(referenceModel)
  let disposed = false
  const reference = document.referenceModel
  if (reference !== undefined && isReferenceModelFormat(reference.format) && reference.url !== '') {
    const loader = options.loadReference ?? ((url: string) => loadGltfReference(url))
    loader(reference.url, reference.format)
      .then((loaded) => {
        if (disposed) {
          disposeObject(loaded)
          return
        }
        makeTranslucent(loaded)
        referenceModel.add(loaded)
        options.onReferenceLoaded?.(loaded)
      })
      .catch((cause: unknown) => {
        if (disposed) return
        const message = cause instanceof Error ? cause.message : String(cause)
        options.onReferenceError?.(message)
      })
  }

  // 舞台物件：放置的内置物体与导入模型。
  const propsGroup = new THREE.Group()
  propsGroup.name = 'stageProps'
  scene.add(propsGroup)
  const props: PropView[] = []
  for (const prop of document.stageProps ?? []) {
    try {
      const object = buildPropObject(prop)
      object.visible = prop.visible
      propsGroup.add(object)
      props.push({ id: prop.id, object })
      // 导入模型：异步加载后挂到物件节点上（节点自身的变换对子对象生效）。
      const model = prop.kind === 'model' ? prop.model : undefined
      if (model !== undefined) {
        const loader = options.loadModel ?? loadModelFile
        loader(model.url, model.format)
          .then((loaded) => {
            if (disposed) {
              disposeObject3d(loaded)
              return
            }
            if (!attachImportedModel(object, prop.id, loaded)) disposeObject3d(loaded)
            options.onModelLoaded?.(prop.id, loaded)
          })
          .catch((cause: unknown) => {
            if (disposed) return
            const message = cause instanceof Error ? cause.message : String(cause)
            options.onModelError?.(prop.id, message)
          })
      }
    } catch {
      // 单个物件构建失败不影响整体场景。
    }
  }

  const sim = createSimState(document)

  return {
    scene,
    camera,
    avatar,
    pieces,
    sewingLines,
    ground,
    grid,
    axes,
    referenceModel,
    propsGroup,
    props,
    avatarHeight: measure.height,
    sim,
    dispose(): void {
      disposed = true
      for (const piece of pieces) {
        piece.geometry.dispose()
        piece.material.dispose()
      }
      for (const line of sewingLines) {
        line.geometry.dispose()
        ;(line.material as THREE.Material).dispose()
      }
      avatar.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          ;(child.geometry as THREE.BufferGeometry).dispose()
          ;(child.material as THREE.Material).dispose()
        }
      })
      disposeObject(referenceModel)
      referenceModel.clear()
      disposeObject3d(propsGroup)
      propsGroup.clear()
      ground.geometry.dispose()
      ;(ground.material as THREE.Material).dispose()
      grid.dispose()
      axes.dispose()
    },
  }
}

/** 把当前模拟状态写回 three.js 顶点属性。 */
export function applySimState(scene: GarmentScene): void {
  for (const piece of scene.pieces) {
    const state = scene.sim.pieces.find(item => item.pieceId === piece.pieceId)
    if (!state) continue
    const attribute = piece.geometry.getAttribute('position') as THREE.BufferAttribute
    const array = attribute.array as Float32Array
    array.set(state.positions)
    attribute.needsUpdate = true
    piece.geometry.computeVertexNormals()
    piece.geometry.computeBoundingSphere()
  }
}

/** 推进一帧模拟并同步到场景。 */
export function stepGarmentScene(scene: GarmentScene): void {
  scene.sim = stepSimulation(scene.sim)
  applySimState(scene)
}

/** 重置模拟到未模拟的初始状态。 */
export function resetGarmentScene(scene: GarmentScene, document: GarmentDocument): void {
  scene.sim = createSimState(document)
  applySimState(scene)
}

/** 离屏渲染器：失败（无 WebGL）返回 null。 */
function offscreenRenderer(): THREE.WebGLRenderer | null {
  try {
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: false })
    renderer.setPixelRatio(1)
    renderer.setClearColor('#1b1b19')
    return renderer
  } catch {
    return null
  }
}

/**
 * 用离屏 WebGL 渲染器渲染当前场景为 PNG data URL。
 * 在无 WebGL 环境（例如 jsdom 测试）里返回空串，由调用方提示用户。
 */
export function renderSnapshot(scene: GarmentScene, size = 1024): string {
  const renderer = offscreenRenderer()
  if (!renderer) return ''
  try {
    renderer.setSize(size, size, false)
    scene.camera.aspect = 1
    scene.camera.updateProjectionMatrix()
    renderer.render(scene.scene, scene.camera)
    return renderer.domElement.toDataURL('image/png')
  } finally {
    renderer.dispose()
  }
}

/** 镜头视角预设。 */
export type GarmentCameraView = 'front' | 'back' | 'left' | 'right' | 'top' | 'threeQuarter'

/** 预设视角下的相机位置与目标点（按当前体型身高计算，heightMeters 单位米）。 */
function cameraPose(
  view: GarmentCameraView,
  heightMeters = 1.65,
): { position: [number, number, number]; target: [number, number, number] } {
  const height = Math.max(1, Math.min(2.2, heightMeters))
  const distance = height * 2.1
  const positions: Record<GarmentCameraView, [number, number, number]> = {
    front: [0, height * 0.62, distance],
    back: [0, height * 0.62, -distance],
    left: [distance, height * 0.62, 0],
    right: [-distance, height * 0.62, 0],
    top: [0, distance * 1.1, 0.001],
    threeQuarter: [distance * 0.62, height * 0.75, distance * 0.78],
  }
  return { position: positions[view], target: [0, height * 0.55, 0] }
}

/** 把相机切换到预设视角。 */
export function setCameraView(scene: GarmentScene, view: GarmentCameraView): void {
  const pose = cameraPose(view, scene.avatarHeight)
  scene.camera.position.set(pose.position[0], pose.position[1], pose.position[2])
  scene.camera.lookAt(pose.target[0], pose.target[1], pose.target[2])
}

/** 按相机对象切换到预设视角（多视图时每个视口有自己的相机）。 */
export function setViewCamera(camera: THREE.PerspectiveCamera, view: GarmentCameraView, heightMeters = 1.65): void {
  const pose = cameraPose(view, heightMeters)
  camera.position.set(pose.position[0], pose.position[1], pose.position[2])
  camera.lookAt(pose.target[0], pose.target[1], pose.target[2])
}

/** 多视图里每个视口的独立相机：复制场景主相机的内参，并按预设视角摆位。 */
export function createViewCamera(scene: GarmentScene, view: GarmentCameraView): THREE.PerspectiveCamera {
  const camera: THREE.PerspectiveCamera = scene.camera.clone()
  setViewCamera(camera, view, scene.avatarHeight)
  return camera
}

/** 视角预设对应的 OrbitControls 目标点（人体中部）。 */
export function cameraTargetOf(scene: GarmentScene): THREE.Vector3 {
  return new THREE.Vector3(0, scene.avatarHeight * 0.55, 0)
}

/** 模拟视频导出结果。 */
export interface SimulationVideoResult {
  readonly blob: Blob
  readonly mime: string
  readonly frames: number
  readonly codec: string
}

/**
 * 导出预览视频：逐帧推进布料模拟并渲染，经 WebCodecs + mediabunny 编码为 MP4。
 * 浏览器不支持视频编码时返回 null，由调用方提示改用快照。
 */
export async function renderSimulationVideo(
  document_: GarmentDocument,
  options: { frames?: number; fps?: number; width?: number; height?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<SimulationVideoResult | null> {
  if (!canEncodeVideo()) return null
  const frames = Math.max(1, Math.min(600, Math.round(options.frames ?? 48)))
  const fps = Math.max(1, Math.min(60, Math.round(options.fps ?? 12)))
  const width = options.width ?? 1024
  const height = options.height ?? 1024
  const encoder = await openFrameEncoder(width, height, fps, { container: 'mp4' })
  if (!encoder) return null
  const renderer = offscreenRenderer()
  if (!renderer) {
    encoder.cancel()
    return null
  }
  const garmentScene = createGarmentScene(document_)
  try {
    renderer.setSize(width, height, false)
    garmentScene.camera.aspect = width / Math.max(1, height)
    garmentScene.camera.updateProjectionMatrix()
    for (let i = 0; i < frames; i += 1) {
      stepGarmentScene(garmentScene)
      renderer.render(garmentScene.scene, garmentScene.camera)
      await encoder.add(renderer.domElement)
      options.onProgress?.(i + 1, frames)
    }
    const blob = await encoder.finish()
    return { blob, mime: 'video/mp4', frames, codec: encoder.codec }
  } finally {
    encoder.cancel()
    garmentScene.dispose()
    renderer.dispose()
  }
}
