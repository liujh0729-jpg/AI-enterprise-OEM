/**
 * three.js 场景投影：把 StageDocument 的一个镜头渲染成可预览、可逐帧导出的场景。
 *
 * 本适配器只读文档、不写文档：所有状态变化都回到编辑器领域层。
 * - 白模人物：内置 GLB 骨架（有则用），否则用胶囊体 + 关节球树。
 * - 基础物体：盒 / 球 / 柱 / 锥 / 平面。
 * - 相机：由焦距换算垂直视角，与导出画幅一致。
 */

import * as THREE from 'three'
import type { StageActor, StageCamera, StageLighting, StageShot } from '../../contract/stage.ts'
import type { ActorSnapshot } from './domain/sampling.ts'

/** `aspect` 由镜头画幅决定；fov 由 35mm 等效焦距换算。 */
export function cameraFov(focalLength: number, aspect: number): number {
  const sensorHeight = 24 / Math.max(1, aspect) // 水平 36mm 传感器按画幅折算为垂直尺寸
  return THREE.MathUtils.radToDeg(2 * Math.atan(sensorHeight / (2 * Math.max(1, focalLength))))
}

export function applyCamera(camera: THREE.PerspectiveCamera, shot: StageCamera, width: number, height: number): void {
  const aspect = width / Math.max(1, height)
  camera.aspect = aspect
  camera.fov = cameraFov(shot.focalLength, aspect)
  camera.near = 0.05
  camera.far = 500
  camera.position.set(shot.position[0], shot.position[1], shot.position[2])
  camera.rotation.set(shot.rotation[0], shot.rotation[1], shot.rotation[2], 'YXZ')
  camera.updateProjectionMatrix()
}

export function applyLighting(scene: THREE.Scene, lighting: StageLighting): void {
  scene.background = new THREE.Color('#1b1b19')
  const ambient = new THREE.AmbientLight(new THREE.Color(lighting.ambientColor), lighting.ambientIntensity)
  const azimuth = THREE.MathUtils.degToRad(lighting.keyAzimuth)
  const elevation = THREE.MathUtils.degToRad(lighting.keyElevation)
  const distance = 20
  const key = new THREE.DirectionalLight(new THREE.Color(lighting.keyColor), lighting.keyIntensity)
  key.position.set(
    distance * Math.cos(elevation) * Math.sin(azimuth),
    distance * Math.sin(elevation),
    distance * Math.cos(elevation) * Math.cos(azimuth),
  )
  key.castShadow = true
  const fill = new THREE.DirectionalLight(new THREE.Color(lighting.fillColor), lighting.fillIntensity)
  fill.position.set(-8, 6, -6)
  scene.add(ambient, key, fill)
}

/** 人形骨骼：与 MONOFORM 的 Mixamo 命名一致的关节树（增量欧拉角叠加）。 */
const HUMANOID_JOINTS: ReadonlyArray<{ id: string; parent: string | null; offset: [number, number, number] }> = [
  { id: 'hips', parent: null, offset: [0, 0.95, 0] },
  { id: 'spine', parent: 'hips', offset: [0, 0.15, 0] },
  { id: 'chest', parent: 'spine', offset: [0, 0.18, 0] },
  { id: 'neck', parent: 'chest', offset: [0, 0.22, 0] },
  { id: 'head', parent: 'neck', offset: [0, 0.12, 0] },
  { id: 'leftShoulder', parent: 'chest', offset: [-0.18, 0.16, 0] },
  { id: 'leftElbow', parent: 'leftShoulder', offset: [-0.28, 0, 0] },
  { id: 'leftWrist', parent: 'leftElbow', offset: [-0.25, 0, 0] },
  { id: 'rightShoulder', parent: 'chest', offset: [0.18, 0.16, 0] },
  { id: 'rightElbow', parent: 'rightShoulder', offset: [0.28, 0, 0] },
  { id: 'rightWrist', parent: 'rightElbow', offset: [0.25, 0, 0] },
  { id: 'leftHip', parent: 'hips', offset: [-0.1, -0.08, 0] },
  { id: 'leftKnee', parent: 'leftHip', offset: [0, -0.42, 0] },
  { id: 'leftAnkle', parent: 'leftKnee', offset: [0, -0.42, 0] },
  { id: 'rightHip', parent: 'hips', offset: [0.1, -0.08, 0] },
  { id: 'rightKnee', parent: 'rightHip', offset: [0, -0.42, 0] },
  { id: 'rightAnkle', parent: 'rightKnee', offset: [0, -0.42, 0] },
]

export const HUMANOID_JOINT_IDS: readonly string[] = HUMANOID_JOINTS.map(joint => joint.id)

const material = (color: string): THREE.MeshStandardMaterial =>
  new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.78, metalness: 0.02 })

function buildHumanoid(color: string): THREE.Group {
  const root = new THREE.Group()
  const nodes = new Map<string, THREE.Group>()
  for (const joint of HUMANOID_JOINTS) {
    const group = new THREE.Group()
    group.position.set(joint.offset[0], joint.offset[1], joint.offset[2])
    group.userData.jointId = joint.id
    const marker = new THREE.Mesh(new THREE.SphereGeometry(joint.parent ? 0.05 : 0.09, 14, 10), material(color))
    marker.castShadow = true
    group.add(marker)
    if (joint.parent) nodes.get(joint.parent)?.add(group)
    else root.add(group)
    nodes.set(joint.id, group)
  }
  return root
}

function buildPrimitive(actor: StageActor): THREE.Mesh {
  const geometry = actor.primitive === 'sphere' ? new THREE.SphereGeometry(0.5, 24, 16)
    : actor.primitive === 'cylinder' ? new THREE.CylinderGeometry(0.5, 0.5, 1, 24)
      : actor.primitive === 'cone' ? new THREE.ConeGeometry(0.5, 1, 24)
        : actor.primitive === 'plane' ? new THREE.PlaneGeometry(1, 1)
          : new THREE.BoxGeometry(1, 1, 1)
  const mesh = new THREE.Mesh(geometry, material(actor.color))
  mesh.castShadow = true
  mesh.receiveShadow = true
  return mesh
}

/** 应用采样后的变换与关节姿态。 */
export function applyActorSnapshot(node: THREE.Group, snapshot: ActorSnapshot): void {
  node.position.set(snapshot.position[0], snapshot.position[1], snapshot.position[2])
  node.rotation.set(snapshot.rotation[0], snapshot.rotation[1], snapshot.rotation[2])
  node.scale.set(snapshot.scale[0], snapshot.scale[1], snapshot.scale[2])
  node.traverse((child) => {
    const jointId = child.userData.jointId as string | undefined
    if (!jointId) return
    const rotation = snapshot.joints[jointId]
    if (!rotation) return
    child.rotation.set(rotation[0], rotation[1], rotation[2])
  })
}

export interface StageScene {
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  readonly actors: ReadonlyMap<string, THREE.Group>
  /** 场景地面与网格，供视口的显示开关控制。 */
  readonly ground?: THREE.Mesh
  readonly grid?: THREE.GridHelper
}

export type ModelFormat = 'glb' | 'gltf' | 'fbx'

/** 由文件名推断模型格式；不支持时返回 null。 */
export function modelFormatOf(name: string): ModelFormat | null {
  const extension = name.toLowerCase().split('.').pop() ?? ''
  return extension === 'glb' || extension === 'gltf' || extension === 'fbx' ? extension : null
}

/**
 * 载入外部模型（GLB/GLTF/FBX）并复制成独立场景节点。
 *
 * 加载器按需动态导入，不进入首屏；`clone` 保证骨骼模型的多个实例互不共享节点。
 * @param url - 可访问的模型地址（blob: 或项目内媒体 URL）。
 * @param format - 由 {@link modelFormatOf} 推断。
 */
export async function loadModelScene(url: string, format: ModelFormat): Promise<THREE.Object3D> {
  if (format === 'fbx') {
    const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js')
    return await new FBXLoader().loadAsync(url)
  }
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js')
  const gltf = await new GLTFLoader().loadAsync(url)
  const { clone } = await import('three/examples/jsm/utils/SkeletonUtils.js')
  return clone(gltf.scene)
}

/** 把导入模型统一成白模外观：保留几何与骨骼，只替换材质。 */
export function whitenModel(object: THREE.Object3D, color: string): void {
  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return
    child.material = material(color)
    child.castShadow = true
    child.receiveShadow = true
  })
}

/** 按镜头构建场景；同一演员只建一次，后续由采样更新。 */
export function buildShotScene(shot: StageShot): StageScene {
  const scene = new THREE.Scene()
  applyLighting(scene, shot.lighting)
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), material('#3a3a36'))
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  const grid = new THREE.GridHelper(60, 60, 0x55554f, 0x44443f)
  scene.add(ground, grid)
  const actors = new Map<string, THREE.Group>()
  for (const actor of shot.actors) {
    const node = actor.kind === 'humanoid'
      ? buildHumanoid(actor.color)
      : new THREE.Group().add(buildPrimitive(actor))
    node.userData.actorId = actor.id
    scene.add(node)
    actors.set(actor.id, node)
  }
  const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.05, 500)
  return { scene, camera, actors, ground, grid }
}
