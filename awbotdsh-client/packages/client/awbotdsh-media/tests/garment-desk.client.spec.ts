// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GarmentDesk,
  envHintsOf,
  envItemsOf,
  formatBytes,
  formatTime,
  garmentSummaryText,
  isImageArtifact,
  isVideoArtifact,
} from '../src/client/garment/index.ts'
import { API_PATHS } from '../src/client/api/paths.ts'
import type { GarmentDocument, GarmentEnvReport } from '../src/contract/garment.ts'

const ENV_READY: GarmentEnvReport = {
  checkedAt: '2026-01-01T00:00:00.000Z',
  engineReady: true,
  viewportReady: true,
  simulationReady: true,
  detail: '',
  ready: true,
}

const ENV_MISSING: GarmentEnvReport = {
  checkedAt: '2026-01-01T00:00:00.000Z',
  engineReady: false,
  viewportReady: false,
  simulationReady: false,
  detail: 'WebGL 不可用',
  ready: false,
}

const TEMPLATES = [
  { id: 'dress', name: '连衣裙', nameEn: 'Dress', pieceCount: 4 },
  { id: 'tee', name: 'T 恤', nameEn: 'T-shirt', pieceCount: 3 },
]

const DOC: GarmentDocument = {
  schemaVersion: 1,
  id: 'g1',
  projectId: 'drama-1',
  title: '连衣裙',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  avatarPreset: 'female-m',
  pieces: [
    { id: 'piece_bodice', name: '上身', region: 'torso', spanDeg: 360, startRatio: 0.35, endRatio: 0.98, ease: 0.02, outline: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], visible: true },
    { id: 'piece_skirt', name: '裙摆', region: 'skirt', spanDeg: 360, startRatio: 0, endRatio: 0.75, ease: 0.075, outline: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], visible: true },
  ],
  sewings: [{ id: 'sew_waist', fromPieceId: 'piece_bodice', toPieceId: 'piece_skirt', fromEdge: 'start', toEdge: 'end', strength: 1 }],
  fabrics: [
    { id: 'fabric_cotton', name: '纯棉', color: '#d8d3c8', stiffness: 0.45, sheen: 0.08, opacity: 1 },
    { id: 'fabric_silk', name: '真丝', color: '#c9a7b8', stiffness: 0.18, sheen: 0.62, opacity: 0.92 },
  ],
  activeFabricId: 'fabric_cotton',
  arrangement: { offsetY: 0, scale: 1, rotationDeg: 0, showAvatar: true },
  simulate: { iterations: 80, gravity: 9.8, airDamping: 0.25, wind: 0, groundHeight: 0, friction: 0.4 },
  artifacts: [],
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

interface FetchCall {
  url: string
  method: string
  body: unknown
}

function setupDom(): {
  container: HTMLElement
  root: ReturnType<typeof createRoot>
} {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  return { container, root }
}

/** 用原生 value setter 写入受控输入并触发 React 的 onChange。 */
async function setControlValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): Promise<void> {
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element) as object, 'value')
  await act(async () => {
    descriptor?.set?.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function buttonByText(container: HTMLElement, text: string): HTMLElement | undefined {
  return Array.from(container.querySelectorAll<HTMLElement>('button')).find(element => (element.textContent ?? '').includes(text))
}

/** 反复刷新直到条件成立（FileReader / fetch 的异步链可能跨多个宏任务）。 */
async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    if (check()) return
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

/** 通用 fetch 桩：按路径返回默认数据，测试可按需覆盖。 */
function installFetch(overrides: {
  env?: GarmentEnvReport[]
  list?: unknown[]
  doc?: GarmentDocument
  onCall?: (call: FetchCall) => Response | undefined
} = {}): FetchCall[] {
  const calls: FetchCall[] = []
  let envIndex = 0
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    const call = { url: input, method: init?.method ?? 'GET', body }
    calls.push(call)
    const override = overrides.onCall?.(call)
    if (override) return override
    if (input === '/api/drama/garment-env') {
      const envs = overrides.env ?? [ENV_READY]
      return jsonResponse(envs[Math.min(envIndex++, envs.length - 1)])
    }
    if (input === '/api/drama/garment-templates') return jsonResponse({ templates: TEMPLATES })
    if (input.startsWith('/api/drama/garment-list')) {
      const list = overrides.list ?? [{ id: 'g1', title: '连衣裙', updatedAt: '2026-01-01T00:00:00.000Z', artifactCount: 0, pieceCount: 2 }]
      return jsonResponse({ garments: list })
    }
    if (input.startsWith('/api/drama/garment?')) return jsonResponse(overrides.doc ?? DOC)
    return jsonResponse({ error: `unexpected ${input}` }, 500)
  })
  return calls
}

async function renderDesk(_container: HTMLElement, root: ReturnType<typeof createRoot>, projectId = 'drama-1'): Promise<void> {
  await act(async () => {
    root.render(createElement(GarmentDesk, { locale: 'zh', projectId, onBack: () => undefined }))
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('3D 服装设计：静态渲染', () => {
  it('没有 projectId 时显示空态说明，不请求项目接口', () => {
    const html = renderToStaticMarkup(createElement(GarmentDesk, { locale: 'zh', projectId: '', onBack: () => undefined }))
    expect(html).toContain('3D 服装设计')
    expect(html).toContain('先在『影视画布』创建或选择项目，再打开 3D 服装设计。')
    expect(html).toContain('← 返回')
    expect(html).not.toContain('新建款式')
  })

  it('英文环境同样显示空态文案', () => {
    const html = renderToStaticMarkup(createElement(GarmentDesk, { locale: 'en', projectId: '', onBack: () => undefined }))
    expect(html).toContain('3D garment design')
    expect(html).toContain('Create or select a project in Film canvas first, then open 3D garment design.')
  })

  it('有 projectId 时渲染顶栏与款式列表区', () => {
    const html = renderToStaticMarkup(createElement(GarmentDesk, { locale: 'zh', projectId: 'drama-1', onBack: () => undefined }))
    expect(html).toContain('重新检测')
    expect(html).toContain('款式列表')
    expect(html).toContain('新建款式')
    expect(html).toContain('请选择或新建款式')
  })
})

describe('3D 服装设计：内置引擎环境纯函数', () => {
  it('环境全部就绪时三项都标记为 ok 且没有缺失提示', () => {
    const L = (zh: string): string => zh
    const items = envItemsOf(ENV_READY, L)
    expect(items.map(item => [item.id, item.ok])).toEqual([
      ['engine', true],
      ['viewport', true],
      ['simulation', true],
    ])
    expect(envHintsOf(ENV_READY, L)).toEqual([])
  })

  it('缺失项给出可操作提示并带上原因', () => {
    const L = (zh: string): string => zh
    const items = envItemsOf(ENV_MISSING, L)
    expect(items.filter(item => !item.ok)).toHaveLength(3)
    const hints = envHintsOf(ENV_MISSING, L)
    expect(hints).toHaveLength(1)
    expect(hints[0]).toContain('WebGL 不可用')
    expect(hints[0]).toContain('内置引擎有不可用项')
  })

  it('英文提示与中文对应', () => {
    const L = (_zh: string, en: string): string => en
    const hints = envHintsOf(ENV_MISSING, L)
    expect(hints.join('\n')).toContain('WebGL 不可用')
    expect(envItemsOf(ENV_READY, L).map(item => item.label)).toEqual([
      'Built-in pattern engine', '3D fitting viewport', 'Cloth simulation',
    ])
  })

  it('产物格式与展示辅助函数', () => {
    expect(isImageArtifact('snapshot', '/drama-media/p/a.png')).toBe(true)
    expect(isImageArtifact('glb', '/drama-media/p/a.glb')).toBe(false)
    expect(isImageArtifact('glb', '/drama-media/p/a.jpg?x=1')).toBe(true)
    expect(isVideoArtifact('previewVideo', '/drama-media/p/v.mp4')).toBe(true)
    expect(isVideoArtifact('glb', '/drama-media/p/v.webm')).toBe(true)
    expect(isVideoArtifact('glb', '/drama-media/p/v.glb')).toBe(false)
    expect(formatBytes(undefined)).toBe('')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB')
    expect(formatTime('')).toBe('')
    expect(formatTime('not-a-date')).toBe('not-a-date')
    expect(formatTime('2026-01-01T00:00:00.000Z')).not.toBe('')
    const L = (zh: string): string => zh
    expect(garmentSummaryText(DOC, L)).toBe('2 个版片 · 1 条缝合 · 2 种面料')
  })
})

describe('3D 服装设计：路径表', () => {
  it('garment 段的所有路径都由 LEGACY_PREFIX 拼出', () => {
    expect(API_PATHS.garment.env).toBe('/api/drama/garment-env')
    expect(API_PATHS.garment.templates).toBe('/api/drama/garment-templates')
    expect(API_PATHS.garment.list('p 1')).toBe('/api/drama/garment-list?id=p%201')
    expect(API_PATHS.garment.get('p1', 'g1')).toBe('/api/drama/garment?id=p1&garmentId=g1')
    expect(API_PATHS.garment.create).toBe('/api/drama/garment-create')
    expect(API_PATHS.garment.save).toBe('/api/drama/garment-save')
    expect(API_PATHS.garment.remove).toBe('/api/drama/garment-delete')
    expect(API_PATHS.garment.export).toBe('/api/drama/garment-export')
    expect(API_PATHS.garment.simulate).toBe('/api/drama/garment-simulate')
  })
})

describe('3D 服装设计：交互', () => {
  it('加载环境与款式列表，显示内置引擎状态；缺失时给出提示并可重新检测', async () => {
    const calls = installFetch({ env: [ENV_MISSING, ENV_READY] })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    expect(container.textContent).toContain('内置版型引擎')
    expect(container.textContent).toContain('3D 试衣视口')
    expect(container.textContent).toContain('布料模拟')
    expect(container.textContent).toContain('WebGL 不可用')
    expect(calls.some(call => call.url === '/api/drama/garment-env')).toBe(true)
    expect(calls.some(call => call.url === '/api/drama/garment-templates')).toBe(true)
    expect(calls.some(call => call.url === '/api/drama/garment-list?id=drama-1')).toBe(true)
    const refresh = buttonByText(container, '重新检测')
    await act(async () => { refresh?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(calls.filter(call => call.url === '/api/drama/garment-env').length).toBe(2)
    expect(container.textContent).not.toContain('WebGL 不可用')
  })

  it('点击「新建款式」按模板调用 garment-create，成功后进入 6 个页签并带默认版片', async () => {
    const calls = installFetch({
      list: [],
      onCall: (call) => {
        if (call.url === '/api/drama/garment-create') {
          return jsonResponse({ garment: DOC })
        }
        return undefined
      },
    })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    const templateSelect = container.querySelector<HTMLSelectElement>('select[aria-label="新建时使用的版型模板"]')
    expect(templateSelect?.value).toBe('dress')
    await setControlValue(templateSelect!, 'tee')
    await act(async () => { buttonByText(container, '新建款式')?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const createCall = calls.find(call => call.url === '/api/drama/garment-create')
    expect(createCall?.body).toEqual({ projectId: 'drama-1', title: '未命名款式 1', templateId: 'tee' })
    for (const label of ['试衣', '版型', '面料', '模拟', '导出', '产物']) {
      expect(container.textContent).toContain(label)
    }
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('试衣')
  })

  it('选中款式后显示试衣页：体型预设、摆位、视角与开始模拟按钮', async () => {
    installFetch()
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await act(async () => { buttonByText(container, '连衣裙')?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(container.textContent).toContain('3D 试衣')
    expect(container.textContent).toContain('当前体型：身高 165cm')
    expect(container.textContent).toContain('3/4 视角')
    expect(buttonByText(container, '开始模拟')).toBeDefined()
    expect(buttonByText(container, '重置')).toBeDefined()
    expect(container.querySelector('[data-testid="garment-viewport-wrap"]')).not.toBeNull()
    expect(container.textContent).toContain('2 个版片 · 1 条缝合 · 2 种面料')
  })

  it('在「版型」页签添加/编辑/隐藏/删除版片，本地即时更新', async () => {
    installFetch()
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await act(async () => { buttonByText(container, '连衣裙')?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    await act(async () => { buttonByText(container, '版型')?.click() })
    expect(container.textContent).toContain('上身')
    expect(container.textContent).toContain('裙摆')
    await act(async () => { buttonByText(container, '添加版片')?.click() })
    expect(container.textContent).toContain('新片 3')
    const nameInput = container.querySelector<HTMLInputElement>('input[aria-label="版片名称"]')
    expect(nameInput?.value).toBe('新片 3')
    await setControlValue(nameInput!, '腰带')
    expect(container.textContent).toContain('腰带')
    const showToggle = container.querySelector<HTMLInputElement>('input[aria-label="显示 腰带"]')
    expect(showToggle?.checked).toBe(true)
    await act(async () => {
      showToggle!.click()
    })
    expect(container.querySelector<HTMLInputElement>('input[aria-label="显示 腰带"]')?.checked).toBe(false)
    const deleteButton = container.querySelector<HTMLButtonElement>('button[aria-label="删除 腰带"]')
    await act(async () => { deleteButton?.click() })
    expect(container.textContent).not.toContain('腰带')
  })

  it('在「面料」页签切换面料并修改颜色/挺括度', async () => {
    installFetch()
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await act(async () => { buttonByText(container, '连衣裙')?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    await act(async () => { buttonByText(container, '面料')?.click() })
    const silk = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="radio"]')).find(button => (button.textContent ?? '').includes('真丝'))
    expect(silk).toBeDefined()
    await act(async () => { silk?.click() })
    expect(silk?.getAttribute('aria-checked')).toBe('true')
    const nameInput = container.querySelector<HTMLInputElement>('input[aria-label="面料名称"]')
    expect(nameInput?.value).toBe('真丝')
    await setControlValue(nameInput!, '香槟真丝')
    expect(container.textContent).toContain('编辑面料：香槟真丝')
  })

  it('在「模拟」页签修改参数并调用宿主端解算 garment-simulate', async () => {
    const calls = installFetch({
      onCall: (call) => {
        if (call.url === '/api/drama/garment-simulate') {
          return jsonResponse({ ok: true, frames: 120, pieces: 2, vertices: 850 })
        }
        return undefined
      },
    })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await act(async () => { buttonByText(container, '连衣裙')?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    await act(async () => { buttonByText(container, '模拟')?.click() })
    const iterations = container.querySelector<HTMLInputElement>('input[aria-label="解算步数"]')
    expect(iterations?.value).toBe('80')
    await setControlValue(iterations!, '120')
    await act(async () => { buttonByText(container, '宿主端解算')?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const call = calls.find(item => item.url === '/api/drama/garment-simulate')
    expect(call?.body).toEqual({ projectId: 'drama-1', garmentId: 'g1', frames: 120 })
    expect(container.textContent).toContain('宿主端解算完成：120 帧 · 2 个版片 · 850 个顶点')
  })

  it('在「导出」页签导出 GLB，调用 garment-export 并写回产物', async () => {
    const artifact = {
      file: 'garment/g1/glb-abc.glb',
      url: '/drama-media/drama-1/garment/g1/glb-abc.glb',
      format: 'glb',
      source: '导出 GLB',
      createdAt: '2026-01-01T00:00:00.000Z',
      bytes: 2048,
    }
    const calls = installFetch({
      onCall: (call) => {
        if (call.url === '/api/drama/garment-export') return jsonResponse(artifact)
        if (call.url === '/api/drama/garment-save') {
          return jsonResponse({ garment: { ...DOC, artifacts: [artifact] } })
        }
        return undefined
      },
    })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await act(async () => { buttonByText(container, '连衣裙')?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    await act(async () => { buttonByText(container, '导出')?.click() })
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).filter(button => button.textContent === '导出')
    await act(async () => { buttons.at(-1)?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const exportCall = calls.find(call => call.url === '/api/drama/garment-export')
    expect(exportCall?.body).toEqual({ projectId: 'drama-1', garmentId: 'g1', format: 'glb' })
    expect(container.textContent).toContain('garment/g1/glb-abc.glb')
    expect(container.textContent).toContain('/drama-media/drama-1/garment/g1/glb-abc.glb')
    expect(container.textContent).toContain('3D 服装素材节点')
  })

  it('在「导出」页签选择 3D 快照：WebGL 不可用时给出可操作错误', async () => {
    installFetch()
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await act(async () => { buttonByText(container, '连衣裙')?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    await act(async () => { buttonByText(container, '导出')?.click() })
    const select = container.querySelector<HTMLSelectElement>('#garment-export-format')
    expect(select).not.toBeNull()
    await setControlValue(select!, 'snapshot')
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).filter(button => button.textContent === '导出')
    await act(async () => { buttons.at(-1)?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    // jsdom 的 canvas 没有 WebGL 上下文：3D 场景无法创建，导出给出可操作错误且不发请求。
    expect(container.textContent).toContain('导出失败')
    expect(container.textContent).toMatch(/WebGL|3D 场景尚未就绪/)
  })

  it('「产物」页签列出已有产物并支持图片预览', async () => {
    const artifact = {
      file: 'garment/g1/snapshot.png',
      url: '/drama-media/drama-1/garment/g1/snapshot.png',
      format: 'snapshot' as const,
      source: '3D 快照',
      createdAt: '2026-01-01T00:00:00.000Z',
    }
    installFetch({ doc: { ...DOC, artifacts: [artifact] } })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await act(async () => { buttonByText(container, '连衣裙')?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    await act(async () => { Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).find(el => el.textContent === '产物')?.click() })
    expect(container.textContent).toContain('garment/g1/snapshot.png')
    const image = container.querySelector<HTMLImageElement>('img')
    expect(image?.getAttribute('src')).toBe('/drama-media/drama-1/garment/g1/snapshot.png')
  })

  it('新建款式失败时显示错误而不是静默', async () => {
    installFetch({
      list: [],
      onCall: (call) => {
        if (call.url === '/api/drama/garment-create') return jsonResponse({ error: '项目不存在' }, 404)
        return undefined
      },
    })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await act(async () => { buttonByText(container, '新建款式')?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(container.textContent).toContain('创建款式失败')
    expect(container.textContent).toContain('项目不存在')
  })

  it('删除当前款式需要二次确认：先提示，再确认才调用 garment-delete', async () => {
    const calls = installFetch({
      onCall: (call) => {
        if (call.url === '/api/drama/garment-delete') return jsonResponse({ deleted: 'g1' })
        return undefined
      },
    })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await act(async () => { buttonByText(container, '连衣裙')?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    await act(async () => { buttonByText(container, '删除当前款式')?.click() })
    expect(calls.some(call => call.url === '/api/drama/garment-delete')).toBe(false)
    expect(container.textContent).toContain('删除后款式文档与产物不可恢复')
    await act(async () => { buttonByText(container, '确认删除')?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const deleteCall = calls.find(call => call.url === '/api/drama/garment-delete')
    expect(deleteCall?.body).toEqual({ projectId: 'drama-1', garmentId: 'g1', confirm: true })
    expect(container.textContent).toContain('这个项目还没有 3D 服装设计')
  })
})

const MODEL_3D_CATALOG = {
  defaultModel: { provider: 'dsh', model: 'hy3d-2' },
  options: [
    { id: 'dsh|hy3d-2', label: '腾讯混元 3D 2.0', provider: 'dsh', isDefault: true },
    { id: 'dsh|tripo-v2', label: 'Tripo v2', provider: 'dsh', isDefault: false },
  ],
}

/** 用 jsdom 的 FileList 形态给文件输入控件塞文件并触发 React 的 onChange。 */
async function chooseFile(input: HTMLInputElement, file: File): Promise<void> {
  const list = [file] as unknown as FileList
  Object.defineProperty(input, 'files', { value: list, configurable: true })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function dialogOf(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[role="dialog"][aria-label="图片生成 3D"]')
}

/** 点击顶栏「图片生成 3D」按钮并等待目录请求完成。 */
async function openGenerate3d(container: HTMLElement): Promise<HTMLElement> {
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="图片生成 3D 模型"]')
  expect(trigger).not.toBeNull()
  expect(trigger?.textContent).toBe('图片生成 3D')
  await act(async () => { trigger?.click() })
  await waitFor(() => dialogOf(container) !== null
    && (dialogOf(container)?.querySelector('select[aria-label="3D 模型"]') !== null
      || dialogOf(container)?.textContent?.includes('3D 模型』配置一个 3D 模型') === true))
  const dialog = dialogOf(container)
  expect(dialog).not.toBeNull()
  return dialog as HTMLElement
}

/** 选图片 + 填提示词，返回当前弹窗节点。 */
async function fillImageAndPrompt(container: HTMLElement, name = 'dress.png', prompt = '一件连衣裙'): Promise<HTMLElement> {
  const dialog = dialogOf(container) as HTMLElement
  const fileInput = dialog.querySelector<HTMLInputElement>('input[type="file"][aria-label="选择要生成 3D 的图片"]')
  expect(fileInput).not.toBeNull()
  expect(fileInput?.getAttribute('accept')).toBe('image/png,image/jpeg,image/webp')
  await chooseFile(fileInput as HTMLInputElement, new File([Uint8Array.of(1, 2, 3)], name, { type: 'image/png' }))
  const promptInput = dialog.querySelector<HTMLInputElement>('input[aria-label="提示词"]')
  expect(promptInput).not.toBeNull()
  await setControlValue(promptInput as HTMLInputElement, prompt)
  return dialogOf(container) as HTMLElement
}

function generateButton(dialog: HTMLElement): HTMLButtonElement | undefined {
  return Array.from(dialog.querySelectorAll<HTMLButtonElement>('button'))
    .find(button => button.textContent === '生成' || button.textContent === '正在生成 3D 模型…')
}

describe('3D 服装设计：图片生成 3D', () => {
  it('点击「图片生成 3D」打开弹窗、请求模型目录并默认选中默认模型', async () => {
    const calls = installFetch({
      onCall: (call) => {
        if (call.url === '/api/drama/model3d-catalog') return jsonResponse(MODEL_3D_CATALOG)
        return undefined
      },
    })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    expect(dialogOf(container)).toBeNull()
    const dialog = await openGenerate3d(container)
    expect(calls.some(call => call.url === '/api/drama/model3d-catalog')).toBe(true)
    const select = dialog.querySelector<HTMLSelectElement>('select[aria-label="3D 模型"]')
    expect(select).not.toBeNull()
    expect(select?.value).toBe('dsh|hy3d-2')
    expect(Array.from(select?.options ?? []).map(option => option.value)).toEqual(['dsh|hy3d-2', 'dsh|tripo-v2'])
    // 未选中款式时默认 create，overlay 单选被禁用并带提示。
    const createRadio = dialog.querySelector<HTMLInputElement>('input[name="garment-generate3d-mode"][value="create"]')
    const overlayRadio = dialog.querySelector<HTMLInputElement>('input[name="garment-generate3d-mode"][value="overlay"]')
    expect(createRadio?.checked).toBe(true)
    expect(overlayRadio?.checked).toBe(false)
    expect(overlayRadio?.disabled).toBe(true)
    expect(dialog.textContent).toContain('登记到当前款式（参考模型叠加）')
    expect(dialog.textContent).toContain('请先在左侧选择一个款式')
    expect(dialog.textContent).toContain('按图片新建款式')
  })

  it('模型目录为空时显示配置提示并禁用「生成」', async () => {
    installFetch({
      onCall: (call) => {
        if (call.url === '/api/drama/model3d-catalog') return jsonResponse({ options: [] })
        return undefined
      },
    })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    const dialog = await openGenerate3d(container)
    expect(dialog.textContent).toContain('请到『设置 → 模型 → 各分类默认模型 → 3D 模型』配置一个 3D 模型')
    expect(dialog.querySelector('select[aria-label="3D 模型"]')).toBeNull()
    expect(generateButton(dialog)?.disabled).toBe(true)
  })

  it('模式 create（未选中款式时默认）：POST garment-generate3d 不带 garmentId，成功后选中新款式并显示参考模型', async () => {
    const referenceModel = {
      file: 'garment/g2/reference.glb',
      url: '/drama-media/drama-1/garment/g2/reference.glb',
      format: 'glb' as const,
      source: '图片生成 3D',
      createdAt: '2026-01-01T00:00:00.000Z',
      bytes: 4096,
    }
    const newDoc: GarmentDocument = {
      ...DOC,
      id: 'g2',
      title: '图片生成的新款式',
      referenceModel,
    }
    const calls = installFetch({
      onCall: (call) => {
        if (call.url === '/api/drama/model3d-catalog') return jsonResponse(MODEL_3D_CATALOG)
        if (call.url === '/api/drama/garment-generate3d') {
          return jsonResponse({
            ok: true,
            model: { provider: 'dsh', model: 'hy3d-2' },
            artifact: { file: 'garment/g2/reference.glb', url: referenceModel.url, format: 'glb', bytes: 4096 },
            garment: newDoc,
          })
        }
        return undefined
      },
    })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await openGenerate3d(container)
    const dialog = await fillImageAndPrompt(container)
    expect(dialog.textContent).toContain('dress.png')
    expect(dialog.textContent).toContain('移除图片')
    const generate = generateButton(dialog)
    expect(generate?.disabled).toBe(false)
    await act(async () => { generate?.click() })
    await waitFor(() => calls.some(item => item.url === '/api/drama/garment-generate3d') && dialogOf(container) === null)
    const call = calls.find(item => item.url === '/api/drama/garment-generate3d')
    expect(call?.method).toBe('POST')
    expect(call?.body).toEqual({
      projectId: 'drama-1',
      imageBase64: 'data:image/png;base64,AQID',
      mime: 'image/png',
      prompt: '一件连衣裙',
      model: 'dsh|hy3d-2',
    })
    expect((call?.body as Record<string, unknown>).garmentId).toBeUndefined()
    // 弹窗关闭，左侧列表出现新款式标题并处于选中态。
    expect(dialogOf(container)).toBeNull()
    const selectedItem = container.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    expect(selectedItem).not.toBeNull()
    expect(selectedItem?.textContent).toContain('图片生成的新款式')
    // 通知成功。
    expect(container.querySelector('[role="log"]')?.textContent).toContain('已按图片新建款式并登记生成的 3D 模型')
    // 选中新款式，试衣页签显示参考模型信息。
    const modelRow = container.querySelector('[data-testid="garment-reference-model"]')
    expect(modelRow).not.toBeNull()
    expect(modelRow?.textContent).toContain('参考模型')
    expect(modelRow?.textContent).toContain('glb')
    expect(modelRow?.textContent).toContain('garment/g2/reference.glb')
    expect(modelRow?.textContent).toContain('已在 3D 试衣视口半透明叠加显示。')
    expect(modelRow?.querySelector('a')?.getAttribute('href')).toBe(referenceModel.url)
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('试衣')
    expect(container.textContent).toContain('款式 图片生成的新款式')
  })

  it('模式 overlay：先选中已有款式，切换单选到 overlay 后 POST 带 garmentId', async () => {
    const calls = installFetch({
      onCall: (call) => {
        if (call.url === '/api/drama/model3d-catalog') return jsonResponse(MODEL_3D_CATALOG)
        if (call.url === '/api/drama/garment-generate3d') {
          return jsonResponse({
            ok: true,
            model: { provider: 'dsh', model: 'hy3d-2' },
            artifact: { file: 'garment/g1/ref.glb', url: '/drama-media/drama-1/garment/g1/ref.glb', format: 'glb', bytes: 1024 },
            garment: {
              ...DOC,
              referenceModel: {
                file: 'garment/g1/ref.glb',
                url: '/drama-media/drama-1/garment/g1/ref.glb',
                format: 'glb',
                source: '图片生成 3D',
                createdAt: '2026-01-01T00:00:00.000Z',
                bytes: 1024,
              },
            },
          })
        }
        return undefined
      },
    })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await act(async () => { buttonByText(container, '连衣裙')?.click() })
    await waitFor(() => container.querySelector('[role="tab"][aria-selected="true"]') !== null)
    await openGenerate3d(container)
    const overlayRadio = container.querySelector<HTMLInputElement>('[role="dialog"] input[name="garment-generate3d-mode"][value="overlay"]')
    expect(overlayRadio).not.toBeNull()
    expect(overlayRadio?.disabled).toBe(false)
    expect(overlayRadio?.checked).toBe(true)
    // 改选 create 再切回 overlay，验证 onChange 生效。
    const createRadio = container.querySelector<HTMLInputElement>('[role="dialog"] input[name="garment-generate3d-mode"][value="create"]')
    await act(async () => { createRadio?.click() })
    expect((container.querySelector<HTMLInputElement>('[role="dialog"] input[name="garment-generate3d-mode"][value="create"]'))?.checked).toBe(true)
    await act(async () => { container.querySelector<HTMLInputElement>('[role="dialog"] input[name="garment-generate3d-mode"][value="overlay"]')?.click() })
    expect((container.querySelector<HTMLInputElement>('[role="dialog"] input[name="garment-generate3d-mode"][value="overlay"]'))?.checked).toBe(true)
    const dialog = await fillImageAndPrompt(container, 'dress2.png', '参考图里的裙子')
    const generate = generateButton(dialog)
    await act(async () => { generate?.click() })
    await waitFor(() => calls.some(item => item.url === '/api/drama/garment-generate3d') && dialogOf(container) === null)
    const call = calls.find(item => item.url === '/api/drama/garment-generate3d')
    expect(call?.method).toBe('POST')
    expect(call?.body).toEqual({
      projectId: 'drama-1',
      garmentId: 'g1',
      imageBase64: 'data:image/png;base64,AQID',
      mime: 'image/png',
      prompt: '参考图里的裙子',
      model: 'dsh|hy3d-2',
    })
    expect(dialogOf(container)).toBeNull()
    expect(container.querySelector('[role="log"]')?.textContent).toContain('已生成 3D 模型并登记为当前款式的参考模型')
    expect(container.querySelector('[data-testid="garment-reference-model"]')?.textContent).toContain('garment/g1/ref.glb')
  })

  it('返回 ok: false 时弹窗内 role="alert" 显示「生成 3D 模型失败：配额不足」', async () => {
    installFetch({
      onCall: (call) => {
        if (call.url === '/api/drama/model3d-catalog') return jsonResponse(MODEL_3D_CATALOG)
        if (call.url === '/api/drama/garment-generate3d') {
          return jsonResponse({ ok: false, model: { provider: 'dsh', model: 'hy3d-2' }, error: '调用 3D 模型失败：配额不足' })
        }
        return undefined
      },
    })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await openGenerate3d(container)
    const dialog = await fillImageAndPrompt(container)
    const generate = generateButton(dialog)
    await act(async () => { generate?.click() })
    await waitFor(() => dialogOf(container)?.querySelector('[role="alert"]') !== null)
    expect(dialogOf(container)).not.toBeNull()
    const alert = dialogOf(container)?.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('生成 3D 模型失败：调用 3D 模型失败：配额不足')
    // 失败后按钮恢复可用，弹窗保持打开。
    expect(generateButton(dialogOf(container) as HTMLElement)?.disabled).toBe(false)
    expect(container.textContent).not.toContain('已按图片新建款式并登记生成的 3D 模型')
  })

  it('不支持 glb/gltf 的参考模型格式时提示无法叠加显示', async () => {
    installFetch({
      doc: {
        ...DOC,
        referenceModel: {
          file: 'garment/g1/reference.obj',
          url: '/drama-media/drama-1/garment/g1/reference.obj',
          format: 'obj',
          source: '图片生成 3D',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      },
      onCall: (call) => {
        if (call.url === '/api/drama/model3d-catalog') return jsonResponse(MODEL_3D_CATALOG)
        return undefined
      },
    })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await act(async () => { buttonByText(container, '连衣裙')?.click() })
    await waitFor(() => container.querySelector('[data-testid="garment-reference-model"]') !== null)
    const modelRow = container.querySelector('[data-testid="garment-reference-model"]')
    expect(modelRow).not.toBeNull()
    expect(modelRow?.textContent).toContain('obj')
    expect(modelRow?.textContent).toContain('garment/g1/reference.obj')
    expect(modelRow?.textContent).toContain('该格式无法在视口叠加显示。')
  })

  it('未选图片时「生成」按钮禁用，不会发出 garment-generate3d 请求', async () => {
    const calls = installFetch({
      onCall: (call) => {
        if (call.url === '/api/drama/model3d-catalog') return jsonResponse(MODEL_3D_CATALOG)
        return undefined
      },
    })
    const { container, root } = setupDom()
    await renderDesk(container, root)
    await openGenerate3d(container)
    expect(generateButton(dialogOf(container) as HTMLElement)?.disabled).toBe(true)
    await act(async () => { generateButton(dialogOf(container) as HTMLElement)?.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(calls.some(call => call.url === '/api/drama/garment-generate3d')).toBe(false)
  })
})
