// @vitest-environment jsdom
// 图片产物标注编辑器：Canvas 工具（裁剪 / 画笔 / 直线 / 箭头 / 矩形 / 椭圆 / 文字 / 马赛克）、撤销/重做/清空、
// 另存为新图片。jsdom 没有 canvas 2d 实现，这里用记录调用次数的假上下文并伪造 Image 加载。
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runScript = (source: string): void => {
  window.eval(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    .outputText
    .replace(/^export \{\};?[ \t]*\r?\n?/gm, ''))
}

async function flush (): Promise<void> {
  for (let index = 0; index < 10; index += 1) await new Promise(resolveTimer => setTimeout(resolveTimer, 0))
}

const panelDir = (): string => {
  const dir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'artifact-preview.ts')))
  if (!dir) throw new Error('panel directory not found')
  return dir
}

/** 面板脚本 install() 返回的产物工作台句柄。 */
interface ArtifactView {
  page: () => HTMLElement
  openArtifact: (kind: string, rawId: unknown, options?: { reveal?: boolean }) => void
  loadArtifacts: (options?: { keepSelection?: boolean }) => Promise<void>
  state: () => { editingImage: boolean; selected: string }
  isActive: () => boolean
  dispose: () => void
}

interface FakeContext {
  calls: Record<string, number>
  ctx: Record<string, unknown>
}

function createFakeContext (): FakeContext {
  const calls: Record<string, number> = {}
  const record = (name: string): ((...args: unknown[]) => unknown) => (..._args: unknown[]) => {
    calls[name] = (calls[name] ?? 0) + 1
    if (name === 'getImageData') {
      const data = new Uint8ClampedArray(4 * 64 * 64).fill(128)
      return { data, width: 64, height: 64 }
    }
    if (name === 'toDataURL') return 'data:image/png;base64,iVBORw0KGgo='
    return undefined
  }
  const ctx: Record<string, unknown> = {
    calls,
    clearRect: record('clearRect'),
    drawImage: record('drawImage'),
    strokeRect: record('strokeRect'),
    beginPath: record('beginPath'),
    moveTo: record('moveTo'),
    lineTo: record('lineTo'),
    stroke: record('stroke'),
    fill: record('fill'),
    closePath: record('closePath'),
    ellipse: record('ellipse'),
    fillText: record('fillText'),
    getImageData: record('getImageData'),
    putImageData: record('putImageData'),
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
  }
  return { calls, ctx }
}

const contextByCanvas = new WeakMap<HTMLCanvasElement, FakeContext>()

function installFakeCanvas (): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, kind: string) {
    if (kind !== '2d') return null
    let fake = contextByCanvas.get(this)
    if (!fake) {
      fake = createFakeContext()
      contextByCanvas.set(this, fake)
    }
    return fake.ctx as unknown as CanvasRenderingContext2D
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,iVBORw0KGgo=')
}

function contextOf (canvas: HTMLCanvasElement): FakeContext {
  const fake = contextByCanvas.get(canvas)
  if (!fake) throw new Error('canvas context not created')
  return fake
}

class FakeImage {
  naturalWidth = 100
  naturalHeight = 80
  crossOrigin = ''
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  set src (_value: string) { setTimeout(() => { this.onload?.() }, 0) }
}

/** 面板 kit 的最小实现：真实 DOM 节点、本地化文案与可记录的请求。 */
interface PanelKit {
  h: (tag: string, attrs?: Record<string, unknown> | null, ...children: unknown[]) => HTMLElement
  t: (key: string, vars?: Record<string, unknown>) => string
  api: (action: string, body?: unknown) => Promise<unknown>
  apiGet: (action: string, params?: Record<string, unknown>) => Promise<unknown>
  table: () => HTMLElement
  toast: (message: string, kind?: string) => void
  reportError: (error: unknown) => void
  formatTime: (value: unknown) => string
  render: () => void
  showModal: (title: string, body: unknown, actions?: unknown) => { close: () => void }
  confirmDialog: (message: unknown, options?: unknown) => Promise<boolean>
}

interface KitHandle {
  api: ReturnType<typeof vi.fn<(action: string, body?: unknown) => Promise<unknown>>>
  apiGet: ReturnType<typeof vi.fn<(action: string, params?: Record<string, unknown>) => Promise<unknown>>>
  toast: ReturnType<typeof vi.fn<(message: string, kind?: string) => void>>
  showModal: ReturnType<typeof vi.fn<(title: string, body: unknown, actions?: unknown) => { close: () => void }>>
}

function textValue (value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return JSON.stringify(value) ?? ''
}

function createKit (renderPage: () => void): { kit: PanelKit; handle: KitHandle } {
  const api = vi.fn<(action: string, body?: unknown) => Promise<unknown>>(async () => ({}))
  const apiGet = vi.fn<(action: string, params?: Record<string, unknown>) => Promise<unknown>>(async () => ({}))
  const toast = vi.fn<(message: string, kind?: string) => void>(() => undefined)
  const showModal = vi.fn<(title: string, body: unknown, actions?: unknown) => { close: () => void }>(() => ({ close: () => undefined }))
  const zh = (window as unknown as { InsightLocales?: { zh?: Record<string, string> } }).InsightLocales?.zh ?? {}
  const t = (key: string, vars?: Record<string, unknown>): string => {
    let value = zh[key] ?? key
    for (const [name, replacement] of Object.entries(vars ?? {})) value = value.split('{' + name + '}').join(textValue(replacement))
    return value
  }
  const h = (tag: string, attrs?: Record<string, unknown> | null, ...children: unknown[]): HTMLElement => {
    const node = document.createElement(tag) as HTMLElement & Record<string, unknown>
    for (const [key, value] of Object.entries(attrs ?? {})) {
      if (value === undefined || value === null || value === false) continue
      if (key === 'class') node.className = textValue(value)
      else if (key === 'text') node.textContent = textValue(value)
      else if (key === 'value') node.value = textValue(value)
      else if (key === 'checked') node.checked = Boolean(value)
      else if (key === 'disabled') node.disabled = Boolean(value)
      else if (key === 'selected') node.selected = Boolean(value)
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value as EventListener)
      else node.setAttribute(key, textValue(value))
    }
    const append = (child: unknown): void => {
      if (child === null || child === undefined || child === false) return
      if (Array.isArray(child)) { child.forEach(append); return }
      if (child instanceof Node) node.appendChild(child)
      else node.appendChild(document.createTextNode(textValue(child)))
    }
    children.forEach(append)
    return node
  }
  const kit: PanelKit = {
    h,
    t,
    api,
    apiGet,
    table: () => document.createElement('div'),
    toast,
    reportError: vi.fn(),
    formatTime: (value: unknown) => textValue(value ?? ''),
    render: renderPage,
    showModal,
    confirmDialog: vi.fn(async () => true),
  }
  return { kit, handle: { api, apiGet, toast, showModal } }
}

const imageItem = {
  id: 'image:img-1',
  kind: 'image',
  rawId: 'img-1',
  title: 'pic.png',
  subtitle: '12.0 KB',
  previewKind: 'image',
  updatedAt: '2026-01-03T00:00:00.000Z',
  createdAt: '2026-01-03T00:00:00.000Z',
  editable: false,
  previewUrl: '/api/intelligent-work/daily/download?what=image&id=img-1',
  downloadUrl: '/api/intelligent-work/daily/download?what=image&id=img-1',
  size: 12288,
}

function findButton (root: ParentNode, label: string): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>('button')].find(node => (node.textContent ?? '').trim() === label)
  if (!found) {
    throw new Error(`button missing: ${label} (have: ${[...root.querySelectorAll<HTMLElement>('button')].map(node => node.textContent).join(' | ')})`)
  }
  return found
}

function clickButton (root: ParentNode, label: string): HTMLElement {
  const found = findButton(root, label)
  found.click()
  return found
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  window.localStorage.clear()
  installFakeCanvas()
  vi.stubGlobal('Image', FakeImage)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('image annotation editor', () => {
  async function mountWorkbench (): Promise<{ hand: KitHandle; view: ArtifactView }> {
    const dir = panelDir()
    const locales = await readFile(join(dir, 'locales.ts'), 'utf8')
    const image = await readFile(join(dir, 'artifact-image.ts'), 'utf8')
    const preview = await readFile(join(dir, 'artifact-preview.ts'), 'utf8')
    runScript(locales)
    runScript(image)
    runScript(preview)
    let view: ArtifactView | null = null
    const renderPage = (): void => {
      if (!view) return
      const host = document.getElementById('app')
      if (!host) throw new Error('panel host missing')
      host.replaceChildren()
      host.appendChild(view.page())
    }
    const { kit, handle } = createKit(renderPage)
    handle.apiGet.mockImplementation(async (action: string) => {
      if (action === 'daily/artifacts/list') return { items: [imageItem], total: 1, counts: { image: 1 } }
      if (action === 'daily/artifacts/get') return imageItem
      return {}
    })
    const registry = window as unknown as { AwbotdshInsightArtifactPreview: { install: (kit: PanelKit) => ArtifactView } }
    view = registry.AwbotdshInsightArtifactPreview.install(kit)
    document.getElementById('app')?.appendChild(view.page())
    await view.loadArtifacts()
    view.openArtifact(imageItem.kind, imageItem.rawId)
    await flush()
    return { hand: handle, view }
  }

  it('shows the annotation tools when the annotate button is clicked', async () => {
    await mountWorkbench()
    expect(document.querySelector('.art-image-viewer')).not.toBeNull()
    clickButton(document.querySelector('.art-preview-actions')!, '标注图片')
    await flush()
    expect(document.querySelector('.art-image-editor')).not.toBeNull()
    expect(document.querySelector('canvas#art-image-canvas')).not.toBeNull()
    const labels = [...document.querySelectorAll<HTMLElement>('.art-editor-tools button')].map(node => (node.textContent ?? '').trim())
    for (const label of ['裁剪', '画笔', '直线', '箭头', '矩形', '椭圆', '文字', '马赛克']) {
      expect(labels).toContain(label)
    }
  })

  it('draws a rectangle, supports undo/redo/clear, and saves as a new image with source annotate', async () => {
    const { hand } = await mountWorkbench()
    clickButton(document.querySelector('.art-preview-actions')!, '标注图片')
    await flush()
    await flush()
    // 选「矩形」工具：会重绘并重新挂载画布
    clickButton(document.querySelector('.art-editor-tools')!, '矩形')
    await flush()
    await flush()
    const canvas = document.querySelector<HTMLCanvasElement>('canvas#art-image-canvas')
    expect(canvas).not.toBeNull()
    expect(canvas?.width).toBe(100)
    expect(canvas?.height).toBe(80)
    const fake = contextOf(canvas as HTMLCanvasElement)

    // 画第一个矩形：pointerdown / move / up 各重绘一次。
    let mark = fake.calls.strokeRect ?? 0
    canvas?.onpointerdown?.({ clientX: 10, clientY: 10 } as unknown as PointerEvent)
    canvas?.onpointermove?.({ clientX: 40, clientY: 30 } as unknown as PointerEvent)
    canvas?.onpointerup?.({ clientX: 40, clientY: 30 } as unknown as PointerEvent)
    expect((fake.calls.strokeRect ?? 0) - mark).toBeGreaterThanOrEqual(1)

    // 画第二个矩形。
    mark = fake.calls.strokeRect ?? 0
    canvas?.onpointerdown?.({ clientX: 50, clientY: 50 } as unknown as PointerEvent)
    canvas?.onpointermove?.({ clientX: 70, clientY: 70 } as unknown as PointerEvent)
    canvas?.onpointerup?.({ clientX: 70, clientY: 70 } as unknown as PointerEvent)
    expect((fake.calls.strokeRect ?? 0) - mark).toBeGreaterThanOrEqual(1)

    // 撤销：重绘一次（清空 + 重画剩余 1 个矩形）。
    const clearBeforeUndo = fake.calls.clearRect ?? 0
    clickButton(document.querySelector('.art-editor-actions')!, '撤销')
    await flush()
    expect((fake.calls.clearRect ?? 0)).toBe(clearBeforeUndo + 1)

    // 重做：再重绘一次。
    const clearAfterUndo = fake.calls.clearRect ?? 0
    clickButton(document.querySelector('.art-editor-actions')!, '重做')
    await flush()
    expect((fake.calls.clearRect ?? 0)).toBe(clearAfterUndo + 1)

    // 清空：重绘一次。
    const clearBeforeClear = fake.calls.clearRect ?? 0
    clickButton(document.querySelector('.art-editor-actions')!, '清空')
    await flush()
    expect((fake.calls.clearRect ?? 0)).toBe(clearBeforeClear + 1)

    // 保存为新图片
    clickButton(document.querySelector('.art-editor-actions')!, '另存为新图片')
    await flush()
    const saveCall = hand.api.mock.calls.find(([action]) => action === 'daily/image/save')
    expect(saveCall).toBeDefined()
    expect(saveCall?.[1]).toMatchObject({ name: 'pic-annotated.png', base64: 'iVBORw0KGgo=', source: 'annotate' })
  })

  it('exits the annotation editor when cancelled', async () => {
    await mountWorkbench()
    clickButton(document.querySelector('.art-preview-actions')!, '标注图片')
    await flush()
    expect(document.querySelector('.art-image-editor')).not.toBeNull()
    clickButton(document.querySelector('.art-editor-actions')!, '取消')
    await flush()
    expect(document.querySelector('.art-image-editor')).toBeNull()
    expect(document.querySelector('.art-image-viewer')).not.toBeNull()
  })
})
