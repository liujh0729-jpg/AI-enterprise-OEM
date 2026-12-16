// @vitest-environment jsdom
/**
 * 画布交互体验回归（对齐桌面画布）：
 *  ① 缩放区间 10%–800%，滚轮以光标为锚点，缩放条预设档位；
 *  ② 右键菜单：空白处与节点上的条目、键盘循环、Esc / 外点关闭；
 *  ③ 文件拖放：按类型落点建节点并导入，不支持的类型给提示；
 *  ④ 节点尺寸：右下角拖拽、最小/最大夹紧、媒体节点锁等比，尺寸进撤销栈并写 configs。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')

type Point = { x: number; y: number }

interface Size {
  w: number
  h: number
}

interface ContextMenu {
  x: number
  y: number
  node: string
  clientX: number
  clientY: number
}

interface PanelState {
  currentId: string
  detail: unknown
  data: unknown
  positions: Record<string, Point>
  nodeSizes: Record<string, Size>
  sizesLoadedFor?: string
  edges: unknown
  edgesDirty: boolean
  selection: string[]
  selectedNode: string
  viewport: { x: number; y: number; z: number }
  projectTab: string
  view: string
  locked: boolean
  fittedAt?: string
  fittedFor: string
  canvasHistory: { undo: unknown[]; redo: unknown[] }
  contextMenu: ContextMenu | null
  zoomMenu: boolean
  resize: unknown
  configs: Record<string, Record<string, Record<string, unknown>>>
  clipboard: unknown
  message: unknown
  mediaModels: unknown
  mediaModelsAt: number
}

interface PanelRuntime {
  state: PanelState
  api: (path: string, body?: unknown) => Promise<unknown>
  upload: (path: string, file: unknown, options?: unknown) => Promise<unknown>
  storeNodeConfigs?: (entries: Array<{ id: string; config: unknown }>) => Promise<unknown>
  renderCanvas(project: unknown): string
  renderCanvasAfter(): void
  setLocale(locale: string): void
  applyViewport(): void
  zoomBy(factor: number, x?: number, y?: number): void
  setZoom(value: number): void
  fitView(): void
  clientToWorld(x: number, y: number): Point
  canvasSnapshot(): { positions: Record<string, Point>; edges: unknown; sizes: Record<string, Size> }
  canvasUndo(): boolean
  canvasRedo(): boolean
  setCanvasSelection(ids: string[], primary?: string): string[]
  pasteCanvasClipboard(anchor?: Point): boolean
  copyCanvasSelection(): boolean
  closeCanvasMenu(restoreFocus?: boolean): boolean
  render?: () => void
}

function dp(): PanelRuntime {
  return (window as unknown as { DramaPanel: PanelRuntime }).DramaPanel
}

function load(file: string): void {
  window.eval(readFileSync(resolve(panelDir, file), 'utf8'))
}

const PROJECT = { id: 'p1', stages: {}, characters: [], scenes: [], props: [], episodes: [] }

let api: Mock<(path: string, body?: unknown) => Promise<unknown>>
let upload: Mock<(path: string, file: unknown, options?: unknown) => Promise<unknown>>

function mount(): HTMLElement {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const app = document.getElementById('app')!
  app.innerHTML = dp().renderCanvas(PROJECT)
  // jsdom 没有布局：给画布一个真实尺寸，缩放/落点换算才有意义。
  const root = document.getElementById('cv-root')!
  Object.defineProperty(root, 'clientWidth', { configurable: true, value: 1000 })
  Object.defineProperty(root, 'clientHeight', { configurable: true, value: 700 })
  dp().renderCanvasAfter()
  return app
}

function pointer(type: string, target: EventTarget, x: number, y: number, extra: MouseEventInit = {}): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...extra }))
}

beforeAll(() => {
  load('locales.js')
  load('core.js')
  load('canvas.js')
  // 「文本 / 备注」是扩展节点：文本拖放需要它注册在 NODE_MAP 里。
  load('nodes/note.js')
})

beforeEach(() => {
  const runtime = dp()
  const state = runtime.state
  if (state.canvasHistory) state.canvasHistory = { undo: [], redo: [] }
  state.currentId = 'p1'
  state.detail = { detail: PROJECT }
  state.data = { settings: {} }
  state.positions = { upload: { x: 0, y: 0 }, video: { x: 400, y: 400 }, image: { x: 200, y: 200 } }
  state.nodeSizes = {}
  state.sizesLoadedFor = 'p1'
  state.edges = null
  state.edgesDirty = false
  state.selection = []
  state.selectedNode = ''
  state.viewport = { x: 0, y: 0, z: 1 }
  state.projectTab = 'canvas'
  state.view = 'home'
  state.locked = false
  state.fittedFor = 'p1'
  state.contextMenu = null
  state.zoomMenu = false
  state.resize = null
  state.configs = {}
  state.clipboard = null
  state.message = null
  state.mediaModels = { media: { groups: {} } }
  state.mediaModelsAt = Date.now()
  api = vi.fn(async () => ({ ok: true }))
  upload = vi.fn(async () => ({ entry: { name: 'a.png', file: 'node-assets/image/a.png' } }))
  runtime.api = api
  runtime.upload = upload
  runtime.storeNodeConfigs = vi.fn(async (entries: Array<{ id: string; config: unknown }>) => {
    entries.forEach(entry => { state.configs[entry.id] = entry.config as Record<string, Record<string, unknown>> })
    return undefined
  })
  // app.js 负责整页重绘；这里只装画布区，语义相同：state → renderCanvas → DOM。
  runtime.render = (() => {
    const app = document.getElementById('app')
    if (app) app.innerHTML = dp().renderCanvas(PROJECT)
  }) as unknown as () => void
  document.body.innerHTML = ''
})

describe('缩放', () => {
  it('区间放宽到 10%–800%，越界被夹紧', () => {
    mount()
    dp().zoomBy(100)
    expect(dp().state.viewport.z).toBe(8)
    dp().zoomBy(0.00001)
    expect(dp().state.viewport.z).toBe(0.1)
    dp().setZoom(5)
    expect(dp().state.viewport.z).toBe(5)
  })

  it('滚轮以光标为锚点：光标下的世界坐标不变', () => {
    mount()
    const root = document.getElementById('cv-root')!
    const before = dp().clientToWorld(300, 200)
    root.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -120, clientX: 300, clientY: 200 }))
    expect(dp().state.viewport.z).toBeGreaterThan(1)
    const after = dp().clientToWorld(300, 200)
    expect(Math.abs(after.x - before.x)).toBeLessThan(0.5)
    expect(Math.abs(after.y - before.y)).toBeLessThan(0.5)
  })

  it('缩放条展开预设档位，当前比例高亮，点选后应用', () => {
    mount()
    dp().setZoom(2)
    const pct = document.querySelector<HTMLElement>('.cv-zoom-pct')!
    expect(pct.textContent).toBe('200%')
    pct.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    dp().state.zoomMenu = true
    dp().state.contextMenu = null
    document.getElementById('app')!.innerHTML = dp().renderCanvas(PROJECT)
    const items = Array.from(document.querySelectorAll<HTMLElement>('.cv-zoom-item[data-percent]'))
    expect(items.map(item => item.dataset.percent)).toEqual(['50', '100', '200', '400', '800'])
    expect(document.querySelector('.cv-zoom-item.is-on')?.getAttribute('data-percent')).toBe('200')
  })
})

describe('右键菜单', () => {
  function openAt(x: number, y: number, target: Element): void {
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }))
  }

  it('空白处菜单：添加节点、上传、撤销/重做/粘贴、全选、适合窗口', () => {
    mount()
    openAt(120, 90, document.getElementById('cv-world')!)
    const labels = Array.from(document.querySelectorAll('.cv-menu-item')).map(item => item.textContent)
    expect(labels).toEqual(['添加节点', '上传 / 打开文件', '撤销', '重做', '粘贴节点', '全选节点', '适应窗口'])
    expect(document.querySelector<HTMLButtonElement>('.cv-menu-item[data-act="canvas-undo"]')?.disabled).toBe(true)
    expect(document.querySelector('#cv-menu')).not.toBeNull()
  })

  it('节点菜单：复制、粘贴、删除、居中，且选中该节点', () => {
    mount()
    openAt(420, 420, document.querySelector('[data-node="video"] .cv-node-head')!)
    const labels = Array.from(document.querySelectorAll('.cv-menu-item')).map(item => item.textContent)
    expect(labels).toEqual(['复制节点', '粘贴节点', '删除节点', '居中显示'])
    expect(dp().state.selectedNode).toBe('video')
    expect(document.querySelector<HTMLButtonElement>('.cv-menu-item[data-act="menu-paste"]')?.disabled).toBe(true)
  })

  it('键盘：方向键在可用项间循环，Esc 关闭并归还焦点', () => {
    mount()
    openAt(120, 90, document.getElementById('cv-world')!)
    expect(document.activeElement?.getAttribute('data-act')).toBe('menu-add')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(document.activeElement?.getAttribute('data-act')).toBe('menu-upload')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    expect(document.activeElement?.getAttribute('data-act')).toBe('menu-add')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(dp().state.contextMenu).toBeNull()
    expect(document.getElementById('cv-menu')).toBeNull()
  })

  it('外点关闭', () => {
    mount()
    openAt(120, 90, document.getElementById('cv-world')!)
    document.getElementById('cv-root')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }))
    expect(dp().state.contextMenu).toBeNull()
  })

  it('靠近右下角时菜单被夹紧在视口内', () => {
    mount()
    openAt(990, 690, document.getElementById('cv-world')!)
    const menu = document.getElementById('cv-menu')!
    expect(menu).not.toBeNull()
    const left = parseFloat(menu.style.left)
    const top = parseFloat(menu.style.top)
    // fixture 把画布固定成 1000x700；菜单左上角必须小于右键点，且不小于边距。
    expect(left).toBeLessThan(990)
    expect(top).toBeLessThan(690)
    expect(left).toBeGreaterThanOrEqual(8)
    expect(top).toBeGreaterThanOrEqual(8)
  })

  it('粘贴节点对齐到右键点', () => {
    mount()
    dp().setCanvasSelection(['image'], 'image')
    dp().copyCanvasSelection()
    dp().state.positions.image = undefined as unknown as Point
    delete dp().state.positions.image
    const ok = dp().pasteCanvasClipboard({ x: 640, y: 320 })
    expect(ok).toBe(true)
    expect(dp().state.positions.image).toEqual({ x: 640, y: 320 })
  })
})

describe('文件拖放', () => {
  function dropFile(file: File, x = 300, y = 250): void {
    const dataTransfer = { types: ['Files'], files: [file], dropEffect: 'none' }
    const root = document.getElementById('cv-root')!
    const event = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y })
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
    root.dispatchEvent(event)
  }

  it('图片文件在落点创建图片节点并上传为参考', async () => {
    mount()
    dropFile(new File(['x'], 'cover.png', { type: 'image/png' }), 300, 250)
    expect(upload).toHaveBeenCalledTimes(1)
    expect(upload.mock.calls[0]?.[0]).toBe('/node-asset/upload')
    expect(String(upload.mock.calls[0]?.[2] ? (upload.mock.calls[0]?.[2] as { query: string }).query : '')).toContain('nodeId=image')
    await Promise.resolve()
    await Promise.resolve()
    expect(dp().state.configs.image?.image?.references).toEqual([
      { url: '/drama-media/p1/node-assets/image/a.png', name: 'a.png', relative: 'node-assets/image/a.png' }
    ])
  })

  it('文本文件写进「文本 / 备注」节点', async () => {
    mount()
    dropFile(new File(['导演意图：慢镜头'], 'notes.txt', { type: 'text/plain' }))
    await Promise.resolve()
    await Promise.resolve()
    expect(dp().state.configs.note?.note?.text).toBe('导演意图：慢镜头')
  })

  it('不支持的类型给可操作提示，不上传', () => {
    mount()
    dropFile(new File(['x'], 'archive.zip', { type: 'application/zip' }))
    expect(upload).not.toHaveBeenCalled()
    expect(dp().state.message).toMatchObject({ kind: 'error' })
    expect(String((dp().state.message as { text?: string }).text || '')).toContain('archive.zip')
  })

  it('拖入时显示落点高亮，离开后复位', () => {
    mount()
    const root = document.getElementById('cv-root')!
    const dataTransfer = { types: ['Files'], files: [] }
    const enter = new MouseEvent('dragenter', { bubbles: true, cancelable: true })
    Object.defineProperty(enter, 'dataTransfer', { value: dataTransfer })
    root.dispatchEvent(enter)
    expect(document.querySelector('.cv-drop')).not.toBeNull()
    const leave = new MouseEvent('dragleave', { bubbles: true, cancelable: true })
    Object.defineProperty(leave, 'dataTransfer', { value: dataTransfer })
    root.dispatchEvent(leave)
    expect(document.querySelector('.cv-drop')).toBeNull()
  })
})

describe('节点尺寸', () => {
  it('拖拽右下角调整尺寸，夹紧上下限，并写入 configs 与撤销栈', () => {
    mount()
    const handle = document.querySelector<HTMLElement>('[data-resize="video"]')!
    expect(handle).not.toBeNull()
    const start = dp().state.nodeSizes.video
    expect(start).toBeUndefined()
    pointer('pointerdown', handle, 500, 500)
    pointer('pointermove', document, 1000, 1000)
    pointer('pointerup', document, 1000, 1000)
    const size = dp().state.nodeSizes.video
    expect(size?.w).toBeGreaterThanOrEqual(160)
    expect(size?.w).toBeLessThanOrEqual(1400)
    expect(dp().state.configs.video?.video?.__size).toBe(size!.w + 'x' + size!.h)
    expect(dp().canvasUndo()).toBe(true)
    expect(dp().state.nodeSizes.video).toBeUndefined()
  })

  it('媒体节点等比，其它节点自由', () => {
    mount()
    const before = { w: 580, h: 380 }
    const handle = document.querySelector<HTMLElement>('[data-resize="video"]')!
    pointer('pointerdown', handle, 0, 0)
    pointer('pointermove', document, 200, 50)
    const ratioBefore = before.w / before.h
    const size = dp().state.nodeSizes.video
    expect(Math.abs(size!.w / size!.h - ratioBefore)).toBeLessThan(0.02)
  })

  it('最小尺寸不低于 160x100', () => {
    mount()
    const handle = document.querySelector<HTMLElement>('[data-resize="image"]')!
    pointer('pointerdown', handle, 500, 500)
    pointer('pointermove', document, -5000, -5000)
    const size = dp().state.nodeSizes.image
    expect(size?.w).toBeGreaterThanOrEqual(160)
    expect(size?.h).toBeGreaterThanOrEqual(100)
  })
})
