// @vitest-environment jsdom
/**
 * 画布连线编辑的回归：
 * - 输出端口拖到输入端口建立连线，拖动中有预览曲线；
 * - 自环 / 重复 / 缺失目标被拒绝；
 * - 点选连线后 Delete 删除、双击直接删除；
 * - 删除节点时清理相关边；
 * - 连线变更进入与位置共用的撤销栈，并随 /canvas 保存（默认态撤销后发送 edges:null）。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')

type Point = { x: number; y: number }
type Edge = [string, string]

interface PanelState {
  currentId: string
  detail: unknown
  data: unknown
  positions: Record<string, Point>
  edges: Edge[] | null
  edgesDirty: boolean
  selectedEdge: Edge | null
  edgeDraft: unknown
  selection: string[]
  selectedNode: string
  viewport: { x: number; y: number; z: number }
  projectTab: string
  view: string
  locked: boolean
  fittedFor: string
  saveTimer: ReturnType<typeof setTimeout> | null
  canvasHistory: { undo: unknown[]; redo: unknown[] }
  message: unknown
  mediaModels: unknown
  mediaModelsAt: number
}

interface PanelRuntime {
  state: PanelState
  api: (path: string, body?: unknown) => Promise<unknown>
  EDGES: Edge[]
  renderCanvas(project: unknown): string
  renderCanvasAfter(): void
  setLocale(locale: string): void
  drawEdges(): void
  canvasEdges(): Edge[]
  canvasSnapshot(): { positions: Record<string, Point>; edges: Edge[] | null }
  connectCanvasEdge(from: string, to: string): { ok: boolean; reason: string }
  selectCanvasEdge(from: string, to: string): boolean
  clearCanvasEdgeSelection(): boolean
  deleteSelectedCanvasEdge(): boolean
  deleteCanvasSelection(): boolean
  setCanvasSelection(ids: string[], primary?: string): string[]
  canvasUndo(): boolean
  canvasRedo(): boolean
}

function dp(): PanelRuntime {
  return (window as unknown as { DramaPanel: PanelRuntime }).DramaPanel
}

function load(file: string): void {
  window.eval(readFileSync(resolve(panelDir, file), 'utf8'))
}

const PROJECT = {
  id: 'p1',
  stages: {},
  characters: [],
  scenes: [],
  props: [],
  episodes: [],
}

const POSITIONS: Record<string, Point> = {
  upload: { x: 0, y: 0 },
  screenplay: { x: 400, y: 0 },
  video: { x: 400, y: 400 },
}

let api: Mock<(path: string, body?: unknown) => Promise<unknown>>

function mount(): void {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  document.getElementById('app')!.innerHTML = dp().renderCanvas(PROJECT)
  dp().renderCanvasAfter()
}

function pointer(type: string, target: EventTarget, x: number, y: number): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }))
}

beforeAll(() => {
  load('locales.js')
  load('core.js')
  load('canvas.js')
})

beforeEach(() => {
  const runtime = dp()
  const state = runtime.state
  if (state.saveTimer) window.clearTimeout(state.saveTimer)
  state.currentId = 'p1'
  state.detail = { detail: PROJECT }
  state.data = { settings: {} }
  state.positions = { ...POSITIONS }
  state.edges = null
  state.edgesDirty = false
  state.selectedEdge = null
  state.edgeDraft = null
  state.selection = []
  state.selectedNode = ''
  state.viewport = { x: 0, y: 0, z: 1 }
  state.projectTab = 'canvas'
  state.view = 'home'
  state.locked = false
  state.fittedFor = 'p1'
  state.saveTimer = null
  state.canvasHistory = { undo: [], redo: [] }
  state.message = null
  state.mediaModels = { media: { groups: {} } }
  state.mediaModelsAt = Date.now()
  api = vi.fn(async () => ({ ok: true }))
  runtime.api = api
  document.body.innerHTML = ''
})

describe('端口拖拽连线', () => {
  it('输出端口拖到输入端口松开即建边，拖动中显示预览曲线', () => {
    mount()
    const out = document.querySelector('[data-port-out="upload"]')
    const video = document.querySelector('[data-port-in="video"]')
    expect(out).not.toBeNull()
    expect(video).not.toBeNull()

    pointer('pointerdown', out!, 320, 175)
    pointer('pointermove', document, 400, 590)
    expect(dp().state.edgeDraft).not.toBeNull()
    expect(document.querySelector('.cv-edge-preview')).not.toBeNull()

    pointer('pointerup', document, 400, 590)
    expect(dp().state.edgeDraft).toBeNull()
    expect(dp().canvasEdges()).toContainEqual(['upload', 'video'])
    expect(dp().state.edgesDirty).toBe(true)
    expect(dp().state.message).toMatchObject({ kind: 'ok', key: 'canvas.edgeAdded' })
  })

  it('拖到空白处拒绝并给轻提示，不产生连线', () => {
    mount()
    pointer('pointerdown', document.querySelector('[data-port-out="upload"]')!, 320, 175)
    pointer('pointermove', document, 1200, 900)
    pointer('pointerup', document, 1200, 900)
    expect(dp().canvasEdges()).not.toContainEqual(['upload', 'video'])
    expect(dp().state.edges).toBeNull()
    expect(dp().state.message).toMatchObject({ kind: 'error', key: 'canvas.edgeMissing' })
  })

  it('拒绝自环与重复连线', () => {
    const runtime = dp()
    expect(runtime.connectCanvasEdge('upload', 'upload')).toEqual({ ok: false, reason: 'self' })
    expect(runtime.state.edges).toBeNull()

    runtime.state.edges = [['upload', 'screenplay']]
    expect(runtime.connectCanvasEdge('upload', 'screenplay')).toEqual({ ok: false, reason: 'duplicate' })
    expect(runtime.connectCanvasEdge('upload', 'not-a-node')).toEqual({ ok: false, reason: 'missing' })
    expect(runtime.state.edges).toEqual([['upload', 'screenplay']])
  })
})

describe('点选与删除连线', () => {
  it('点选连线后 Delete 删除，点击空白取消选中', () => {
    const runtime = dp()
    runtime.state.edges = [['upload', 'screenplay']]
    mount()
    const hit = document.querySelector('.cv-edge-hit')
    expect(hit).not.toBeNull()

    pointer('pointerdown', hit!, 360, 170)
    expect(runtime.state.selectedEdge).toEqual(['upload', 'screenplay'])
    expect(document.querySelector('.cv-edge.is-selected')).not.toBeNull()

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    expect(runtime.canvasEdges()).toEqual([])
    expect(runtime.state.selectedEdge).toBeNull()
  })

  it('双击连线直接删除', () => {
    const runtime = dp()
    runtime.state.edges = [['upload', 'screenplay']]
    mount()
    const hit = document.querySelector('.cv-edge-hit')
    hit!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    expect(runtime.canvasEdges()).toEqual([])
    expect(runtime.state.edgesDirty).toBe(true)
  })

  it('删除节点时清理其相关边（默认主链被触碰后转为显式表）', () => {
    const runtime = dp()
    runtime.state.edges = [['upload', 'screenplay'], ['screenplay', 'video'], ['upload', 'video']]
    runtime.setCanvasSelection(['screenplay'], 'screenplay')
    expect(runtime.deleteCanvasSelection()).toBe(true)
    expect(runtime.state.positions.screenplay).toBeUndefined()
    expect(runtime.canvasEdges()).toEqual([['upload', 'video']])
    expect(runtime.state.edgesDirty).toBe(true)
  })

  it('从未编辑过的项目沿用内置主链默认边', () => {
    const runtime = dp()
    expect(runtime.state.edges).toBeNull()
    expect(runtime.canvasEdges()).toEqual(runtime.EDGES.map(edge => [edge[0], edge[1]]))
  })
})

describe('撤销与保存', () => {
  it('连线变更进入共用撤销栈，撤销回默认态时随保存发送 edges:null', async () => {
    const runtime = dp()
    mount()
    pointer('pointerdown', document.querySelector('[data-port-out="upload"]')!, 320, 175)
    pointer('pointermove', document, 400, 590)
    pointer('pointerup', document, 400, 590)
    expect(runtime.canvasEdges()).toContainEqual(['upload', 'video'])

    expect(runtime.canvasUndo()).toBe(true)
    expect(runtime.state.edges).toBeNull()
    expect(runtime.canvasEdges()).toEqual(runtime.EDGES)

    expect(runtime.canvasRedo()).toBe(true)
    expect(runtime.canvasEdges()).toContainEqual(['upload', 'video'])

    await new Promise(resolve => setTimeout(resolve, 520))
    const canvasCalls = api.mock.calls.filter(call => call[0] === '/canvas')
    expect(canvasCalls.length).toBeGreaterThan(0)
    const last = canvasCalls.at(-1)![1] as { projectId: string; edges: unknown }
    expect(last.projectId).toBe('p1')
    expect(last.edges).toContainEqual(['upload', 'video'])
  })

  it('撤销回到默认态时保存显式 edges:null，刷新才会沿用默认主链', async () => {
    const runtime = dp()
    mount()
    pointer('pointerdown', document.querySelector('[data-port-out="upload"]')!, 320, 175)
    pointer('pointermove', document, 400, 590)
    pointer('pointerup', document, 400, 590)
    expect(runtime.canvasEdges()).toContainEqual(['upload', 'video'])

    expect(runtime.canvasUndo()).toBe(true)
    expect(runtime.state.edges).toBeNull()
    await new Promise(resolve => setTimeout(resolve, 520))
    const canvasCalls = api.mock.calls.filter(call => call[0] === '/canvas')
    const last = canvasCalls.at(-1)![1] as { edges: unknown }
    expect(last.edges).toBeNull()
  })
})
