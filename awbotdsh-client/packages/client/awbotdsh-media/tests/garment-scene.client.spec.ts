// @vitest-environment jsdom
/**
 * 3D 服装试衣场景（three.js）的单测：场景构建、模拟步进、相机视角与工程同步。
 * 不创建 WebGLRenderer，只验证 three.js 对象图与顶点更新。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { GARMENT_AVATAR_PRESETS, type GarmentArtifact } from '../src/contract/garment.ts'
import { buildDefaultGarmentDocument } from '../src/garment/patterns.ts'
import { buildGarmentMeshes } from '../src/garment/geometry.ts'
import { createSimState, stepSimulation } from '../src/garment/simulation.ts'
import {
  applySimState, createGarmentScene, isReferenceModelFormat, resetGarmentScene, setCameraView, stepGarmentScene,
} from '../src/client/garment/scene.ts'

function makeDoc(overrides: Partial<{ avatarPreset: string; activeFabricId: string; showAvatar: boolean }> = {}) {
  const base = buildDefaultGarmentDocument({
    id: 'garment_scene',
    projectId: 'prj_1',
    title: '场景测试',
    now: '2026-01-01T00:00:00.000Z',
    templateId: 'dress',
  })
  return {
    ...base,
    ...(overrides.avatarPreset ? { avatarPreset: overrides.avatarPreset } : {}),
    ...(overrides.activeFabricId ? { activeFabricId: overrides.activeFabricId } : {}),
    arrangement: { ...base.arrangement, showAvatar: overrides.showAvatar ?? true },
  }
}

function makeReference(format: GarmentArtifact['format'] = 'glb'): GarmentArtifact {
  return {
    file: `garment/garment_scene/reference.${format}`,
    url: `/drama-media/prj_1/garment/garment_scene/reference.${format}`,
    format,
    source: '图片生成 3D',
    createdAt: '2026-01-01T00:00:00.000Z',
    bytes: 2048,
  }
}

/** 等待已排队的异步微任务（参考模型加载的 then/catch 链）全部落定。 */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 0))
}

describe('内置 3D 服装试衣场景', () => {
  it('场景包含人体、4 个版片网格与 3 条缝合线，材质取当前面料颜色', () => {
    const document = makeDoc()
    const scene = createGarmentScene(document)
    try {
      expect(scene.avatar.name).toBe('avatar')
      expect(scene.avatar.visible).toBe(true)
      expect(scene.pieces.map(piece => piece.pieceId)).toEqual(['piece_bodice', 'piece_skirt', 'piece_sleeve_l', 'piece_sleeve_r'])
      expect(scene.sewingLines).toHaveLength(3)
      const meshes = buildGarmentMeshes(document)
      expect(scene.pieces[0]?.vertexCount).toBe(meshes[0]!.positions.length / 3)
      expect(scene.pieces[0]?.material.color.getHexString()).toBe('d8d3c8')
      expect(scene.pieces[0]?.mesh.name).toBe('piece_bodice')
      expect(scene.scene.children).toContain(scene.pieces[0]?.mesh)
      expect(scene.scene.children).toContain(scene.sewingLines[0])
    } finally {
      scene.dispose()
    }
  })

  it('人体可隐藏；切换面料颜色后材质随文档变化', () => {
    const hidden = createGarmentScene(makeDoc({ showAvatar: false }))
    try {
      expect(hidden.avatar.visible).toBe(false)
    } finally {
      hidden.dispose()
    }
    const silk = createGarmentScene(makeDoc({ activeFabricId: 'fabric_silk' }))
    try {
      expect(silk.pieces[0]?.material.color.getHexString()).toBe('c9a7b8')
      expect(silk.pieces[0]?.material.opacity).toBeCloseTo(0.92)
      expect(silk.pieces[0]?.material.transparent).toBe(true)
    } finally {
      silk.dispose()
    }
  })

  it('隐藏版片不显示，但仍在场景中', () => {
    const document = makeDoc()
    const withHidden = {
      ...document,
      pieces: document.pieces.map(piece => (piece.id === 'piece_skirt' ? { ...piece, visible: false } : piece)),
    }
    const scene = createGarmentScene(withHidden)
    try {
      const skirt = scene.pieces.find(piece => piece.pieceId === 'piece_skirt')
      expect(skirt?.mesh.visible).toBe(false)
      expect(scene.pieces).toHaveLength(4)
    } finally {
      scene.dispose()
    }
  })

  it('stepGarmentScene 推进模拟并把顶点写回 three.js 几何', () => {
    const document = makeDoc()
    const scene = createGarmentScene(document)
    try {
      const attribute = scene.pieces[0]!.geometry.getAttribute('position') as { array: Float32Array }
      const before = Array.from(attribute.array)
      stepGarmentScene(scene)
      const after = Array.from(attribute.array)
      expect(after).not.toEqual(before)
      expect(scene.sim.frame).toBe(1)
      // 与纯函数模拟结果一致。
      let expected = createSimState(document)
      expected = stepSimulation(expected)
      const expectedPositions = expected.pieces[0]!.positions
      for (let i = 0; i < expectedPositions.length; i += 1) {
        expect(after[i]).toBeCloseTo(expectedPositions[i]!, 6)
      }
      resetGarmentScene(scene, document)
      expect(scene.sim.frame).toBe(0)
      const attribute2 = scene.pieces[0]!.geometry.getAttribute('position') as { array: Float32Array }
      expect(Array.from(attribute2.array)).toEqual(before)
    } finally {
      scene.dispose()
    }
  })

  it('applySimState 可重复调用（幂等）', () => {
    const scene = createGarmentScene(makeDoc())
    try {
      stepGarmentScene(scene)
      const first = Array.from((scene.pieces[0]!.geometry.getAttribute('position') as { array: Float32Array }).array)
      applySimState(scene)
      const second = Array.from((scene.pieces[0]!.geometry.getAttribute('position') as { array: Float32Array }).array)
      expect(second).toEqual(first)
    } finally {
      scene.dispose()
    }
  })

  it('setCameraView 切换 6 个视角，相机位置各不相同并看向人体中部', () => {
    const scene = createGarmentScene(makeDoc())
    try {
      const views = ['front', 'back', 'left', 'right', 'top', 'threeQuarter'] as const
      const positions: string[] = []
      for (const view of views) {
        setCameraView(scene, view)
        positions.push(`${scene.camera.position.x.toFixed(2)},${scene.camera.position.y.toFixed(2)},${scene.camera.position.z.toFixed(2)}`)
      }
      expect(new Set(positions).size).toBe(6)
      setCameraView(scene, 'front')
      expect(scene.camera.position.z).toBeGreaterThan(0)
      expect(scene.camera.position.x).toBeCloseTo(0)
    } finally {
      scene.dispose()
    }
  })

  it('不同体型预设的人体比例不同（身高更高的预设头部更高）', () => {
    const small = createGarmentScene(makeDoc({ avatarPreset: 'female-s' }))
    const tall = createGarmentScene(makeDoc({ avatarPreset: 'male-m' }))
    try {
      const smallHead = small.avatar.children[0]!
      const tallHead = tall.avatar.children[0]!
      expect(tallHead.position.y).toBeGreaterThan(smallHead.position.y)
      expect(GARMENT_AVATAR_PRESETS.some(preset => preset.id === 'male-m')).toBe(true)
    } finally {
      small.dispose()
      tall.dispose()
    }
  })

  it('客户端引擎副本与宿主 src/garment 保持同一实现（只差 import 路径）', () => {
    const root = resolve(import.meta.dirname, '..')
    for (const name of ['geometry.ts', 'simulation.ts']) {
      const host = readFileSync(resolve(root, 'src/garment', name), 'utf8').replace(/\r\n/g, '\n')
      const client = readFileSync(resolve(root, 'src/client/garment/engine', name), 'utf8').replace(/\r\n/g, '\n')
      expect(client, `${name} 需要与 src/garment/${name} 保持一致`).toBe(host.replaceAll("from '../contract/garment.js'", "from '../../../contract/garment.js'"))
    }
  })
})

describe('参考模型（图片生成 3D）', () => {
  it('isReferenceModelFormat 只接受 glb / gltf', () => {
    expect(isReferenceModelFormat('glb')).toBe(true)
    expect(isReferenceModelFormat('gltf')).toBe(true)
    expect(isReferenceModelFormat('obj')).toBe(false)
    expect(isReferenceModelFormat('stl')).toBe(false)
    expect(isReferenceModelFormat('')).toBe(false)
  })

  it('加载成功后加入 referenceModel，网格材质半透明（opacity 0.5），dispose 后清空', async () => {
    const fakeObject = new THREE.Group()
    fakeObject.name = 'gltfScene'
    const material = new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: false, opacity: 1 })
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material)
    mesh.name = 'referenceMesh'
    fakeObject.add(mesh)
    const loadReference = vi.fn(async (_url: string, _format: 'glb' | 'gltf') => fakeObject)
    const onReferenceLoaded = vi.fn()
    const document = { ...makeDoc(), referenceModel: makeReference('glb') }
    const scene = createGarmentScene(document, { loadReference, onReferenceLoaded })
    try {
      expect(scene.referenceModel.name).toBe('referenceModel')
      expect(scene.referenceModel.children).toHaveLength(0)
      await settle()
      expect(loadReference).toHaveBeenCalledTimes(1)
      expect(loadReference).toHaveBeenCalledWith(document.referenceModel.url, 'glb')
      expect(scene.referenceModel.children).toContain(fakeObject)
      expect(onReferenceLoaded).toHaveBeenCalledWith(fakeObject)
      let meshCount = 0
      scene.referenceModel.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return
        meshCount += 1
        const mat = child.material as THREE.Material
        expect(mat.transparent).toBe(true)
        expect(mat.opacity).toBe(0.5)
        expect(mat.depthWrite).toBe(false)
      })
      expect(meshCount).toBeGreaterThan(0)
      scene.dispose()
      expect(scene.referenceModel.children).toHaveLength(0)
    } finally {
      scene.dispose()
    }
  })

  it('gltf 格式同样加载；对象树里的全部网格都被改成半透明', async () => {
    const fakeObject = new THREE.Group()
    const outer = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ opacity: 1 }))
    const inner = new THREE.Mesh(new THREE.SphereGeometry(1), new THREE.MeshStandardMaterial({ opacity: 1 }))
    outer.add(inner)
    fakeObject.add(outer)
    const loadReference = vi.fn(async (_url: string, _format: 'glb' | 'gltf') => fakeObject)
    const document = { ...makeDoc(), referenceModel: makeReference('gltf') }
    const scene = createGarmentScene(document, { loadReference })
    try {
      await settle()
      expect(loadReference).toHaveBeenCalledWith(document.referenceModel.url, 'gltf')
      expect(scene.referenceModel.children).toContain(fakeObject)
      expect(outer.material.transparent).toBe(true)
      expect(outer.material.opacity).toBe(0.5)
      expect(inner.material.transparent).toBe(true)
      expect(inner.material.opacity).toBe(0.5)
    } finally {
      scene.dispose()
    }
  })

  it('加载器抛错时不产生未处理拒绝，onReferenceError 收到消息，referenceModel 保持为空', async () => {
    const loadReference = vi.fn(async () => { throw new Error('GLB 文件损坏') })
    const onReferenceError = vi.fn()
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    const scene = createGarmentScene({ ...makeDoc(), referenceModel: makeReference('glb') }, {
      loadReference,
      onReferenceError,
    })
    try {
      await settle()
      // 再多等一个宏任务，确保没有漏掉的拒绝。
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(loadReference).toHaveBeenCalledTimes(1)
      expect(onReferenceError).toHaveBeenCalledWith('GLB 文件损坏')
      expect(scene.referenceModel.children).toHaveLength(0)
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
      scene.dispose()
    }
  })

  it('非 Error 的拒绝值也会被转成文本交给 onReferenceError', async () => {
    const onReferenceError = vi.fn()
    const scene = createGarmentScene({ ...makeDoc(), referenceModel: makeReference('glb') }, {
      loadReference: async () => { throw '字符串错误' },
      onReferenceError,
    })
    try {
      await settle()
      expect(onReferenceError).toHaveBeenCalledWith('字符串错误')
      expect(scene.referenceModel.children).toHaveLength(0)
    } finally {
      scene.dispose()
    }
  })

  it('没有 referenceModel 时不调用加载器', async () => {
    const loadReference = vi.fn(async () => new THREE.Group())
    const onReferenceError = vi.fn()
    const scene = createGarmentScene(makeDoc(), { loadReference, onReferenceError })
    try {
      await settle()
      expect(loadReference).not.toHaveBeenCalled()
      expect(onReferenceError).not.toHaveBeenCalled()
      expect(scene.referenceModel.children).toHaveLength(0)
    } finally {
      scene.dispose()
    }
  })

  it('参考模型格式不受支持（obj）时不调用加载器，也不报错', async () => {
    const loadReference = vi.fn(async () => new THREE.Group())
    const onReferenceError = vi.fn()
    const scene = createGarmentScene({ ...makeDoc(), referenceModel: makeReference('obj') }, {
      loadReference,
      onReferenceError,
    })
    try {
      await settle()
      expect(loadReference).not.toHaveBeenCalled()
      expect(onReferenceError).not.toHaveBeenCalled()
      expect(scene.referenceModel.children).toHaveLength(0)
    } finally {
      scene.dispose()
    }
  })

  it('加载完成前 dispose 时释放已加载对象且不挂到 referenceModel', async () => {
    let resolveLoad: ((value: THREE.Object3D) => void) | undefined
    const fakeObject = new THREE.Group()
    const geometry = new THREE.BoxGeometry(1, 1, 1)
    const material = new THREE.MeshStandardMaterial()
    fakeObject.add(new THREE.Mesh(geometry, material))
    const geometryDisposed = vi.spyOn(geometry, 'dispose')
    const materialDisposed = vi.spyOn(material, 'dispose')
    const loadReference = vi.fn(() => new Promise<THREE.Object3D>((resolve) => { resolveLoad = resolve }))
    const onReferenceLoaded = vi.fn()
    const scene = createGarmentScene({ ...makeDoc(), referenceModel: makeReference('glb') }, {
      loadReference,
      onReferenceLoaded,
    })
    expect(loadReference).toHaveBeenCalledTimes(1)
    scene.dispose()
    resolveLoad?.(fakeObject)
    await settle()
    expect(scene.referenceModel.children).toHaveLength(0)
    expect(onReferenceLoaded).not.toHaveBeenCalled()
    // dispose 后才加载完成的对象也被释放，避免 GPU 资源泄漏。
    expect(geometryDisposed).toHaveBeenCalled()
    expect(materialDisposed).toHaveBeenCalled()
  })
})
