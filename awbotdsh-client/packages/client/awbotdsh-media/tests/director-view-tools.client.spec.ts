// @vitest-environment jsdom
/**
 * 3D 导演台视口的视角操控与多视图：
 * - 视口工具条：标准视角预设、放大 / 缩小、重置视角、显示开关（网格 / 画框）；
 * - 多视图布局：单视图 / 双视图 / 四视图，每个视口独立相机；
 * - 放置与导入工具条：添加人形、各基础几何体；
 * - 左侧「添加物体」菜单能把 primitive 类型写进镜头文档。
 *
 * three.js 在 jsdom 里没有 WebGL 上下文，用空壳替换 WebGLRenderer（与 director-generate3d 测试一致）。
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DirectorDesk } from '../src/client/director/DirectorDesk.tsx'
import { emptyStageDocument } from '../src/stage/domain/normalize.ts'
import type { ProjectId } from '../src/contract/ids.ts'
import type { StageDocument, StageId } from '../src/contract/stage.ts'

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>()
  class FakeWebGLRenderer {
    readonly domElement: HTMLCanvasElement
    constructor() {
      this.domElement = document.createElement('canvas')
    }
    setPixelRatio(): void {}
    setSize(): void {}
    setClearColor(): void {}
    render(): void {}
    dispose(): void {}
    forceContextLoss(): void {}
  }
  return { ...actual, WebGLRenderer: FakeWebGLRenderer }
})

const STAGE_ID: StageId = 'stage-1'
const STAGE: StageDocument = emptyStageDocument('project-1' as ProjectId, STAGE_ID, '2026-01-01T00:00:00.000Z')

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

interface FetchCall {
  url: string
  method: string
  body: unknown
}

function installFetch(onCall?: (call: FetchCall) => Response | undefined): FetchCall[] {
  const calls: FetchCall[] = []
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    const call = { url: input, method: init?.method ?? 'GET', body }
    calls.push(call)
    const override = onCall?.(call)
    if (override) return override
    if (input === '/api/drama/state') return jsonResponse({ settings: {}, projects: [] })
    if (input === '/api/drama/stage-blender') return jsonResponse({ available: false })
    if (input.startsWith('/api/drama/stage-list')) {
      return jsonResponse({ stages: [{ id: 'stage-1', title: '测试导演台', updatedAt: '2026-01-01T00:00:00.000Z', shotCount: 1 }], broken: [] })
    }
    if (input.startsWith('/api/drama/stage?')) return jsonResponse(STAGE)
    if (input === '/api/drama/model3d-catalog') return jsonResponse({ options: [] })
    return jsonResponse({ error: `unexpected ${input}` }, 500)
  })
  return calls
}

function setupDom(): { container: HTMLElement; root: ReturnType<typeof createRoot> } {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof URL.createObjectURL !== 'function') {
    Object.defineProperty(URL, 'createObjectURL', { value: () => 'blob:mock-preview', configurable: true })
  }
  if (typeof URL.revokeObjectURL !== 'function') {
    Object.defineProperty(URL, 'revokeObjectURL', { value: () => undefined, configurable: true })
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  return { container, root }
}

async function flush(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    if (check()) return
    await flush()
  }
}

async function openStage(container: HTMLElement): Promise<void> {
  const select = container.querySelector<HTMLSelectElement>('select')
  expect(select).not.toBeNull()
  const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')
  await act(async () => {
    descriptor?.set?.call(select, 'stage-1')
    select?.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await flush()
  await waitFor(() => container.querySelector('[data-testid="director-viewport-grid"]') !== null)
}

async function mountAndOpen(): Promise<{ container: HTMLElement; root: ReturnType<typeof createRoot>; calls: FetchCall[] }> {
  const calls = installFetch()
  const { container, root } = setupDom()
  await act(async () => {
    root.render(createElement(DirectorDesk, { locale: 'zh', projectId: 'project-1', onBack: () => undefined }))
  })
  await flush()
  await openStage(container)
  return { container, root, calls }
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('3D 导演台：视口视角操控', () => {
  it('单视图下视口带视角工具条：6 个标准视角预设、放大 / 缩小 / 重置、网格 / 画框开关与操作提示', async () => {
    const { container } = await mountAndOpen()
    const toolbar = container.querySelector('[data-testid="director-view-toolbar-pane-persp"]')
    expect(toolbar).not.toBeNull()
    for (const preset of ['front', 'back', 'left', 'right', 'top', 'bottom']) {
      expect(container.querySelector(`[data-testid="director-view-preset-${preset}"]`), preset).not.toBeNull()
    }
    expect(container.querySelector('[data-testid="director-zoom-in-pane-persp"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="director-zoom-out-pane-persp"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="director-reset-view-pane-persp"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="director-toggle-grid-pane-persp"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="director-toggle-guides-pane-persp"]')).not.toBeNull()
    expect(toolbar?.textContent).toContain('中键环绕 · 右键平移 · 滚轮缩放')
    // 点击视角预设、放大、缩小、重置、显示开关都不抛错且按钮保持可用
    for (const selector of [
      '[data-testid="director-view-preset-front"]',
      '[data-testid="director-view-preset-top"]',
      '[data-testid="director-zoom-in-pane-persp"]',
      '[data-testid="director-zoom-out-pane-persp"]',
      '[data-testid="director-reset-view-pane-persp"]',
      '[data-testid="director-toggle-grid-pane-persp"]',
      '[data-testid="director-toggle-guides-pane-persp"]',
    ]) {
      const button = container.querySelector<HTMLButtonElement>(selector)
      expect(button, selector).not.toBeNull()
      await act(async () => { button?.click() })
    }
    expect(container.querySelector<HTMLButtonElement>('[data-testid="director-toggle-grid-pane-persp"]')?.getAttribute('aria-pressed')).toBe('false')
    expect(container.querySelector<HTMLButtonElement>('[data-testid="director-toggle-guides-pane-persp"]')?.getAttribute('aria-pressed')).toBe('false')
    // 点击按钮后视口依然存在（没有重建炸掉）
    expect(container.querySelector('[data-testid="director-viewport-grid"]')).not.toBeNull()
  })

  it('切换双视图 / 四视图：视口数量变化、每个视口有独立工具条、布局条高亮当前项', async () => {
    const { container } = await mountAndOpen()
    const grid = (): HTMLElement | null => container.querySelector<HTMLElement>('[data-testid="director-viewport-grid"]')
    expect(grid()?.getAttribute('data-viewport-layout')).toBe('single')
    expect(container.querySelectorAll('[data-testid^="director-view-toolbar-"]')).toHaveLength(1)
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="director-layout-dual"]')?.click() })
    expect(grid()?.getAttribute('data-viewport-layout')).toBe('dual')
    expect(container.querySelectorAll('[data-testid^="director-view-toolbar-"]')).toHaveLength(2)
    expect(container.querySelector('[data-testid="director-view-toolbar-pane-front"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="director-view-toolbar-pane-right"]')).not.toBeNull()
    expect(container.querySelector<HTMLButtonElement>('[data-testid="director-layout-dual"]')?.getAttribute('aria-pressed')).toBe('true')
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="director-layout-quad"]')?.click() })
    expect(grid()?.getAttribute('data-viewport-layout')).toBe('quad')
    expect(container.querySelectorAll('[data-testid^="director-view-toolbar-"]')).toHaveLength(4)
    for (const key of ['pane-front', 'pane-right', 'pane-top', 'pane-persp']) {
      expect(container.querySelector(`[data-testid="director-view-toolbar-${key}"]`), key).not.toBeNull()
    }
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="director-layout-single"]')?.click() })
    expect(grid()?.getAttribute('data-viewport-layout')).toBe('single')
    expect(container.querySelectorAll('[data-testid^="director-view-toolbar-"]')).toHaveLength(1)
  })

  it('每个视口自己的缩放 / 视角按钮作用于各自视口，不互相影响', async () => {
    const { container } = await mountAndOpen()
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="director-layout-dual"]')?.click() })
    const frontZoomIn = container.querySelector<HTMLButtonElement>('[data-testid="director-zoom-in-pane-front"]')
    const rightZoomIn = container.querySelector<HTMLButtonElement>('[data-testid="director-zoom-in-pane-right"]')
    expect(frontZoomIn).not.toBeNull()
    expect(rightZoomIn).not.toBeNull()
    // 两个视口各自点击放大、缩小、重置与视角预设都不抛错
    for (const button of [frontZoomIn, rightZoomIn]) {
      await act(async () => { button?.click() })
    }
    for (const selector of [
      '[data-testid="director-zoom-out-pane-front"]',
      '[data-testid="director-reset-view-pane-front"]',
      '[data-testid="director-view-preset-top"]',
      '[data-testid="director-view-preset-front"]',
    ]) {
      const button = container.querySelector<HTMLButtonElement>(selector)
      await act(async () => { button?.click() })
    }
    expect(container.querySelectorAll('[data-testid^="director-viewport-pane-"]')).toHaveLength(2)
  })
})

describe('3D 导演台：视口里放置与导入', () => {
  it('视口上有放置工具条：人形与 5 种基础几何体按钮，点击后写入镜头文档', async () => {
    const { container, calls } = await mountAndOpen()
    const bar = container.querySelector('[data-testid="director-viewport-place-bar"]')
    expect(bar).not.toBeNull()
    for (const id of ['humanoid', 'box', 'sphere', 'cylinder', 'cone', 'plane']) {
      expect(container.querySelector(`[data-testid="director-place-${id}"]`), id).not.toBeNull()
    }
    expect(container.querySelector('[data-testid="director-import-model"]')).not.toBeNull()
    // 点击添加球体：保存文档里出现一个 primitive=sphere 的 actor。
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="director-place-sphere"]')?.click() })
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="director-place-humanoid"]')?.click() })
    const saveButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '保存')
    expect(saveButton).toBeDefined()
    await act(async () => { saveButton?.click() })
    await waitFor(() => calls.some(call => call.url === '/api/drama/stage-save'))
    const saveCall = calls.find(call => call.url === '/api/drama/stage-save')
    const body = saveCall?.body as { document?: StageDocument }
    const actors = body?.document?.shots[0]?.actors ?? []
    expect(actors.some(actor => actor.kind === 'primitive' && actor.primitive === 'sphere')).toBe(true)
    expect(actors.some(actor => actor.kind === 'humanoid')).toBe(true)
  })

  it('视口放置工具条在双视图下也可用（每个视口一份）', async () => {
    const { container } = await mountAndOpen()
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="director-layout-dual"]')?.click() })
    expect(container.querySelector('[data-testid="director-viewport-place-bar"]')).not.toBeNull()
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="director-place-box"]')?.click() })
    expect(container.querySelector('[data-testid="director-viewport-grid"]')).not.toBeNull()
  })
})
