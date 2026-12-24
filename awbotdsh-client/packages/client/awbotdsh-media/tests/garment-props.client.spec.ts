// @vitest-environment jsdom
/**
 * 3D 服装设计：3D 视图优化——视角操控工具（缩放 / 重置 / 视角 / 显示开关）、多视图（单 / 双 / 四视图）、
 * 场景里放置内置物体与导入外部模型。
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GarmentDocument, GarmentEnvReport, GarmentStageProp } from '../src/contract/garment.ts'
import { buildDefaultGarmentDocument } from '../src/garment/patterns.ts'
import { normalizeGarmentDocument } from '../src/garment/normalize.ts'
import { GarmentDesk } from '../src/client/garment/index.ts'
import {
  DEFAULT_DISPLAY_OPTIONS,
  PROP_CATALOG,
  VIEWPORT_LAYOUTS,
  applyDisplayOptions,
  attachImportedModel,
  buildPropObject,
  findPropCatalogItem,
  makeStageProp,
  viewsForLayout,
  zoomCamera,
} from '../src/client/garment/props.ts'
import { createGarmentScene, createViewCamera, setCameraView } from '../src/client/garment/scene.ts'

const ENV_READY: GarmentEnvReport = {
  checkedAt: '2026-01-01T00:00:00.000Z',
  engineReady: true,
  viewportReady: true,
  simulationReady: true,
  detail: '',
  ready: true,
}

function makeDoc(overrides: Partial<GarmentDocument> = {}): GarmentDocument {
  const base = buildDefaultGarmentDocument({
    id: 'garment_props',
    projectId: 'prj_1',
    title: '物件测试',
    now: '2026-01-01T00:00:00.000Z',
    templateId: 'dress',
  })
  return { ...base, ...overrides }
}

describe('舞台物件：契约与纯函数', () => {
  it('PROP_CATALOG 提供 6 种内置物体（基座 / 立方体 / 球体 / 圆柱体 / 圆锥体 / 平面）', () => {
    expect(PROP_CATALOG.map(item => item.kind)).toEqual(['podest', 'box', 'sphere', 'cylinder', 'cone', 'plane'])
    expect(findPropCatalogItem('box')?.labelZh).toBe('立方体')
    expect(findPropCatalogItem('box')?.labelEn).toBe('Box')
    expect(findPropCatalogItem('model')).toBeUndefined()
  })

  it('makeStageProp 为内置物体生成唯一 id、默认颜色与摆位（人台基座居中，其它放在右侧）', () => {
    const podest = makeStageProp({ kind: 'podest' })
    expect(podest.id).toMatch(/^prop_/)
    expect(podest.kind).toBe('podest')
    expect(podest.position).toEqual([0, 0, 0])
    expect(podest.color).toBe('#3b3a36')
    expect(podest.visible).toBe(true)
    const box = makeStageProp({ kind: 'box' })
    expect(box.position).toEqual([0.55, 0.25, 0])
    expect(box.color).toBe('#8fa3c7')
    expect(makeStageProp({ kind: 'box' }).id).not.toBe(box.id)
  })

  it('buildPropObject 为各内置类型生成网格并应用变换与显隐；model 类型是空 Group', () => {
    const box = buildPropObject(makeStageProp({ kind: 'box', position: [1, 0.5, -0.5], rotation: [0, 90, 0], scale: [2, 2, 2], color: '#ff0000' }))
    expect(box.userData.propKind).toBe('box')
    expect(box.position.toArray()).toEqual([1, 0.5, -0.5])
    expect(box.rotation.y).toBeCloseTo(Math.PI / 2)
    expect(box.scale.toArray()).toEqual([2, 2, 2])
    const mesh = box.children[0] as THREE.Mesh
    expect(mesh).toBeInstanceOf(THREE.Mesh)
    expect((mesh.material as THREE.MeshStandardMaterial).color.getHexString()).toBe('ff0000')
    expect(mesh.geometry).toBeInstanceOf(THREE.BoxGeometry)
    const sphere = buildPropObject(makeStageProp({ kind: 'sphere' }))
    expect((sphere.children[0] as THREE.Mesh).geometry).toBeInstanceOf(THREE.SphereGeometry)
    const cone = buildPropObject(makeStageProp({ kind: 'cone' }))
    expect((cone.children[0] as THREE.Mesh).geometry).toBeInstanceOf(THREE.ConeGeometry)
    const model: GarmentStageProp = {
      ...makeStageProp({ kind: 'box' }),
      kind: 'model',
      model: { file: 'garment/g1/model-abc.glb', url: '/drama-media/p1/garment/g1/model-abc.glb', format: 'glb' },
    }
    const modelNode = buildPropObject(model)
    expect(modelNode.children).toHaveLength(0)
    expect(modelNode.userData.propKind).toBe('model')
  })

  it('attachImportedModel 把模型挂到指定物件节点，替换旧模型', () => {
    const root = new THREE.Group()
    const prop = makeStageProp({ kind: 'podest', id: 'prop_1' })
    const node = buildPropObject(prop)
    root.add(node)
    const first = new THREE.Group()
    first.name = 'first'
    expect(attachImportedModel(root, 'prop_1', first)).toBe(true)
    expect(node.children).toContain(first)
    const second = new THREE.Group()
    second.name = 'second'
    expect(attachImportedModel(root, 'prop_1', second)).toBe(true)
    expect(node.children).toEqual([second])
    expect(attachImportedModel(root, 'missing', new THREE.Group())).toBe(false)
  })

  it('normalizeGarmentDocument 补齐 stageProps 并过滤非法项', () => {
    expect(makeDoc().stageProps).toEqual([])
    const missing = normalizeGarmentDocument({ id: 'garment_old', projectId: 'p1', title: '旧款式' })
    expect(missing?.stageProps).toEqual([])
    const list = normalizeGarmentDocument({
      id: 'garment_props',
      projectId: 'p1',
      title: '带物件',
      stageProps: [
        { id: 'prop_a', name: '盒子', kind: 'box', color: '#112233', position: [1, 2, 3], rotation: [0, 45, 0], scale: [1, 1, 1], visible: true },
        { id: 'prop_b', name: '非法', kind: 'unknown' },
        { id: 'prop_c', name: '坏颜色', kind: 'sphere', color: 'red', position: ['x', 0, 0], scale: [0, 0, 0] },
        { id: 'prop_d', name: '模型', kind: 'model', model: { file: 'garment/g1/m.glb', url: '/drama-media/p1/garment/g1/m.glb', format: 'glb' } },
        { id: 'prop_e', name: '缺模型', kind: 'model' },
      ],
    })
    expect(list?.stageProps?.map(prop => prop.id)).toEqual(['prop_a', 'prop_c', 'prop_d'])
    expect(list?.stageProps?.[0]).toMatchObject({ color: '#112233', position: [1, 2, 3], rotation: [0, 45, 0] })
    expect(list?.stageProps?.[1]).toMatchObject({ color: '#8fa3c7', position: [0, 0, 0], scale: [0.05, 0.05, 0.05] })
    expect(list?.stageProps?.[2]?.model?.format).toBe('glb')
  })
})

describe('3D 场景：舞台物件 / 显示开关 / 多相机', () => {
  it('createGarmentScene 为文档里的舞台物件建节点，并把模型对象挂载进去', () => {
    const prop = makeStageProp({ kind: 'box', id: 'prop_box' })
    const modelProp: GarmentStageProp = {
      ...makeStageProp({ kind: 'box', id: 'prop_model' }),
      kind: 'model',
      model: { file: 'garment/g1/model-abc.glb', url: '/drama-media/p1/garment/g1/model-abc.glb', format: 'glb' },
    }
    const scene = createGarmentScene(makeDoc({ stageProps: [prop, modelProp] }))
    try {
      expect(scene.props.map(item => item.id)).toEqual(['prop_box', 'prop_model'])
      expect(scene.propsGroup.children).toHaveLength(2)
      expect(attachImportedModel(scene.propsGroup, 'prop_model', new THREE.Group())).toBe(true)
      expect(scene.propsGroup.getObjectByName('prop:prop_model')?.children).toHaveLength(1)
    } finally {
      scene.dispose()
    }
  })

  it('createGarmentScene 异步加载导入模型并挂到对应物件节点；失败时调用 onModelError', async () => {
    const modelProp: GarmentStageProp = {
      ...makeStageProp({ kind: 'box', id: 'prop_model' }),
      kind: 'model',
      model: { file: 'garment/g1/model-abc.glb', url: '/drama-media/p1/garment/g1/model-abc.glb', format: 'glb' },
    }
    const loaded = new THREE.Group()
    loaded.name = 'loadedModel'
    const loadModel = vi.fn(async (_url: string, _format: string) => loaded)
    const onModelLoaded = vi.fn()
    const scene = createGarmentScene(makeDoc({ stageProps: [modelProp] }), { loadModel, onModelLoaded })
    try {
      for (let i = 0; i < 4; i += 1) await Promise.resolve()
      expect(loadModel).toHaveBeenCalledWith('/drama-media/p1/garment/g1/model-abc.glb', 'glb')
      expect(onModelLoaded).toHaveBeenCalledWith('prop_model', loaded)
      expect(scene.propsGroup.getObjectByName('prop:prop_model')?.children).toContain(loaded)
    } finally {
      scene.dispose()
    }
    const onModelError = vi.fn()
    const failing = createGarmentScene(makeDoc({ stageProps: [modelProp] }), {
      loadModel: async () => { throw new Error('模型损坏') },
      onModelError,
    })
    try {
      for (let i = 0; i < 4; i += 1) await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(onModelError).toHaveBeenCalledWith('prop_model', '模型损坏')
    } finally {
      failing.dispose()
    }
  })

  it('场景暴露 ground / grid / axes，applyDisplayOptions 可切换显示', () => {
    const scene = createGarmentScene(makeDoc())
    try {
      expect(scene.ground).toBeInstanceOf(THREE.Mesh)
      expect(scene.grid).toBeInstanceOf(THREE.GridHelper)
      expect(scene.axes).toBeInstanceOf(THREE.AxesHelper)
      expect(scene.avatarHeight).toBeCloseTo(1.65, 2)
      applyDisplayOptions(scene, { ...DEFAULT_DISPLAY_OPTIONS, showGrid: false, showGround: false, showAxes: false, showAvatar: false })
      expect(scene.grid.visible).toBe(false)
      expect(scene.ground.visible).toBe(false)
      expect(scene.axes.visible).toBe(false)
      expect(scene.avatar.visible).toBe(false)
      applyDisplayOptions(scene, DEFAULT_DISPLAY_OPTIONS)
      expect(scene.grid.visible).toBe(true)
      expect(scene.avatar.visible).toBe(true)
    } finally {
      scene.dispose()
    }
  })

  it('createViewCamera 为不同视口生成独立相机，位置各不相同；setCameraView 同步主相机', () => {
    const scene = createGarmentScene(makeDoc())
    try {
      const cameras = (['front', 'left', 'back', 'threeQuarter'] as const).map(view => createViewCamera(scene, view))
      expect(new Set(cameras.map(camera => camera.position.toArray().map(n => n.toFixed(2)).join(','))).size).toBe(4)
      for (const camera of cameras) expect(camera).not.toBe(scene.camera)
      setCameraView(scene, 'front')
      expect(scene.camera.position.z).toBeGreaterThan(0)
      expect(scene.camera.position.x).toBeCloseTo(0)
    } finally {
      scene.dispose()
    }
  })

  it('zoomCamera 沿视线缩放并限制在 [0.5, 12] 之间，不改变观察目标', () => {
    const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 50)
    camera.position.set(0, 1, 3)
    const target = new THREE.Vector3(0, 1, 0)
    const closer = zoomCamera(camera, target, true)
    expect(closer).toBeCloseTo(3 * 0.82, 5)
    expect(camera.position.z).toBeCloseTo(3 * 0.82, 5)
    expect(target.toArray()).toEqual([0, 1, 0])
    const farther = zoomCamera(camera, target, false)
    expect(farther).toBeCloseTo(3, 5)
    camera.position.set(0, 1, 0.6)
    expect(zoomCamera(camera, target, true)).toBeCloseTo(0.5, 5)
    camera.position.set(0, 1, 11)
    expect(zoomCamera(camera, target, false)).toBeCloseTo(12, 5)
  })
})

describe('多视图布局常量', () => {
  it('VIEWPORT_LAYOUTS 提供单 / 双 / 四视图，每个布局有默认视角', () => {
    expect(VIEWPORT_LAYOUTS.map(item => item.id)).toEqual(['single', 'dual', 'quad'])
    expect(VIEWPORT_LAYOUTS[0]).toMatchObject({ labelZh: '单视图', labelEn: 'Single view' })
    expect(VIEWPORT_LAYOUTS[1]).toMatchObject({ labelZh: '双视图', labelEn: 'Dual view' })
    expect(VIEWPORT_LAYOUTS[2]).toMatchObject({ labelZh: '四视图', labelEn: 'Quad view' })
    expect(viewsForLayout('single')).toEqual(['threeQuarter'])
    expect(viewsForLayout('dual')).toEqual(['front', 'left'])
    expect(viewsForLayout('quad')).toEqual(['front', 'left', 'back', 'threeQuarter'])
    expect(viewsForLayout('unknown' as 'single')).toEqual(['threeQuarter'])
  })
})

/* ── 界面交互（jsdom：WebGL 不可用，但工具条与状态仍可操作） ───────────────── */

const DOC: GarmentDocument = makeDoc()

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

interface FetchCall { url: string; method: string; body: unknown }

function installFetch(onCall?: (call: FetchCall) => Response | undefined): FetchCall[] {
  const calls: FetchCall[] = []
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    const call = { url: input, method: init?.method ?? 'GET', body }
    calls.push(call)
    const override = onCall?.(call)
    if (override) return override
    if (input === '/api/drama/garment-env') return jsonResponse(ENV_READY)
    if (input === '/api/drama/garment-templates') return jsonResponse({ templates: [{ id: 'dress', name: '连衣裙', nameEn: 'Dress', pieceCount: 4 }] })
    if (input.startsWith('/api/drama/garment-list')) {
      return jsonResponse({ garments: [{ id: 'garment_props', title: '物件测试', updatedAt: '2026-01-01T00:00:00.000Z', artifactCount: 0, pieceCount: 4 }] })
    }
    if (input.startsWith('/api/drama/garment?')) return jsonResponse(DOC)
    return jsonResponse({ error: `unexpected ${input}` }, 500)
  })
  return calls
}

function setupDom(): { container: HTMLElement; root: ReturnType<typeof createRoot> } {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  return { container, root }
}

function buttonByText(container: HTMLElement, text: string): HTMLElement | undefined {
  return Array.from(container.querySelectorAll<HTMLElement>('button')).find(element => (element.textContent ?? '').includes(text))
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    if (check()) return
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

async function openDesk(
  onCall?: (call: FetchCall) => Response | undefined,
): Promise<{ container: HTMLElement; root: ReturnType<typeof createRoot>; calls: FetchCall[] }> {
  const calls = installFetch(onCall)
  const { container, root } = setupDom()
  await act(async () => {
    root.render(createElement(GarmentDesk, { locale: 'zh', projectId: 'prj_1', onBack: () => undefined }))
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  await act(async () => { buttonByText(container, '物件测试')?.click() })
  await waitFor(() => container.querySelector('[data-testid="garment-viewport-wrap"]') !== null)
  return { container, root, calls }
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('3D 视图界面：工具条、多视图、舞台物件', () => {
  it('视口工具条：布局切换（单/双/四视图）与网格 / 地面 / 坐标轴开关', async () => {
    const { container } = await openDesk()
    const area = container.querySelector('[data-testid="garment-viewport-area"]')
    expect(area).not.toBeNull()
    const wrap = (): HTMLElement | null => document.querySelector('[data-testid="garment-viewport-wrap"]')
    expect(wrap()?.getAttribute('data-viewport-layout')).toBe('single')
    const viewports = (): NodeListOf<Element> => document.querySelectorAll('[data-testid="garment-viewport"]')
    expect(viewports()).toHaveLength(1)
    // 每个布局按钮可点击，视口数量随布局变化
    const dual = document.querySelector<HTMLButtonElement>('[data-testid="garment-layout-dual"]')
    expect(dual?.textContent).toBe('双视图')
    await act(async () => { dual?.click() })
    expect(wrap()?.getAttribute('data-viewport-layout')).toBe('dual')
    expect(viewports()).toHaveLength(2)
    const quad = document.querySelector<HTMLButtonElement>('[data-testid="garment-layout-quad"]')
    expect(quad?.textContent).toBe('四视图')
    await act(async () => { quad?.click() })
    expect(viewports()).toHaveLength(4)
    const single = document.querySelector<HTMLButtonElement>('[data-testid="garment-layout-single"]')
    await act(async () => { single?.click() })
    expect(viewports()).toHaveLength(1)
    // 显示开关
    for (const id of ['grid', 'ground', 'axes']) {
      const toggle = document.querySelector<HTMLInputElement>(`input[data-testid="garment-toggle-${id}"]`)
      expect(toggle, id).not.toBeNull()
      expect(toggle?.checked).toBe(true)
      await act(async () => { toggle?.click() })
      expect(document.querySelector<HTMLInputElement>(`input[data-testid="garment-toggle-${id}"]`)?.checked).toBe(false)
    }
  })

  it('每个视口带视角选择、放大 / 缩小 / 重置按钮与操作提示；切换视角不改视口数量', async () => {
    await openDesk()
    expect(document.querySelector('[data-testid="garment-view-select"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="garment-zoom-in"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="garment-zoom-out"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="garment-reset-view"]')).not.toBeNull()
    expect(document.body.textContent).toContain('左键旋转 · 右键平移 · 滚轮缩放')
    // 在双视图下两个视口各有自己的视角选择
    const dual = document.querySelector<HTMLButtonElement>('[data-testid="garment-layout-dual"]')
    await act(async () => { dual?.click() })
    const selects = Array.from(document.querySelectorAll<HTMLSelectElement>('[data-testid="garment-view-select"]'))
    expect(selects).toHaveLength(2)
    // 已经打开的主视口保留原视角（默认 3/4），新打开的第二个视口取双视图默认「左侧」
    expect(selects.map(select => select.value)).toEqual(['threeQuarter', 'left'])
    await act(async () => {
      if (selects[1]) {
        selects[1].value = 'back'
        selects[1].dispatchEvent(new Event('change', { bubbles: true }))
      }
    })
    const updated = Array.from(document.querySelectorAll<HTMLSelectElement>('[data-testid="garment-view-select"]'))
    expect(updated.map(select => select.value)).toEqual(['threeQuarter', 'back'])
  })

  it('舞台物件：点击内置物体按钮添加到文档并显示在列表与编辑区', async () => {
    const { container } = await openDesk()
    expect(container.textContent).toContain('舞台物件')
    expect(container.querySelector('[data-testid="garment-stage-props"]')).not.toBeNull()
    expect(container.textContent).toContain('还没有放置任何物件。')
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="garment-add-prop-box"]')?.click() })
    expect(container.textContent).not.toContain('还没有放置任何物件。')
    expect(container.textContent).toContain('立方体 1')
    expect(container.querySelector('[data-testid="garment-prop-editor"]')).not.toBeNull()
    const xInput = container.querySelector<HTMLInputElement>('input[aria-label="位置 X"]')
    expect(xInput?.value).toBe('0.55')
    await act(async () => {
      const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(xInput), 'value')
      descriptor?.set?.call(xInput, '1.25')
      xInput?.dispatchEvent(new Event('input', { bubbles: true }))
      xInput?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(container.querySelector<HTMLInputElement>('input[aria-label="位置 X"]')?.value).toBe('1.25')
    // 再添加一个球体，列表里有两个物件
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="garment-add-prop-sphere"]')?.click() })
    expect(container.querySelectorAll('[role="listitem"]').length).toBeGreaterThanOrEqual(2)
    // 删除选中的球体
    const removeButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('button[aria-label^="删除 "]'))
    expect(removeButtons.length).toBeGreaterThanOrEqual(2)
    await act(async () => { removeButtons[removeButtons.length - 1]?.click() })
    expect(container.textContent).not.toContain('球体 1')
  })

  it('导入 3D 模型：上传 base64 到 garment-import-model，成功后更新款式文档并登记物件', async () => {
    const importedProp: GarmentStageProp = {
      id: 'prop_model_1',
      name: 'chair',
      kind: 'model',
      color: '#ddd8cc',
      position: [0.55, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      visible: true,
      model: { file: 'garment/garment_props/model-abc.glb', url: '/drama-media/prj_1/garment/garment_props/model-abc.glb', format: 'glb' },
    }
    const { container, calls } = await openDesk((call) => {
      if (call.url === '/api/drama/garment-import-model') {
        return jsonResponse({ prop: importedProp, garment: { ...DOC, stageProps: [importedProp] } })
      }
      return undefined
    })
    const input = container.querySelector<HTMLInputElement>('[data-testid="garment-import-model-input"]')
    expect(input).not.toBeNull()
    expect(input?.accept).toBe('.glb,.gltf,.fbx')
    const file = new File([new Uint8Array([0x67, 0x6c, 0x54, 0x46])], 'chair.glb', { type: 'model/gltf-binary' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => {
      input?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await waitFor(() => calls.some(call => call.url === '/api/drama/garment-import-model'))
    await waitFor(() => container.textContent?.includes('chair') ?? false)
    const call = calls.find(item => item.url === '/api/drama/garment-import-model')
    expect(call?.method).toBe('POST')
    expect(call?.body).toMatchObject({
      projectId: 'prj_1',
      garmentId: 'garment_props',
      format: 'glb',
      name: 'chair.glb',
    })
    expect((call?.body as { base64: string }).base64).toBe('Z2xURg==')
    expect(container.querySelector('[data-testid="garment-prop-editor"]')).not.toBeNull()
  })

  it('导入不支持的文件类型时给出可操作错误且不发请求', async () => {
    const { container, calls } = await openDesk()
    const input = container.querySelector<HTMLInputElement>('[data-testid="garment-import-model-input"]')
    const file = new File([new Uint8Array([1, 2, 3])], 'chair.obj')
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => {
      input?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await waitFor(() => (container.textContent ?? '').includes('只支持 GLB / GLTF / FBX'))
    expect(calls.some(call => call.url === '/api/drama/garment-import-model')).toBe(false)
  })
})
