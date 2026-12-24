// @vitest-environment jsdom
/**
 * 3D 导演台「从图片生成 3D 模型」的界面行为：菜单入口、模型目录、
 * 上传图片 → stage-generate3d 的请求体、成功回写与失败提示。
 *
 * 用 jsdom + createRoot 挂载 DirectorDesk；three.js 在 jsdom 里会打印
 * WebGL 上下文错误，但不影响界面与请求。
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DirectorDesk } from '../src/client/director/DirectorDesk.tsx'
import { emptyStageDocument } from '../src/stage/domain/normalize.ts'
import type { ProjectId } from '../src/contract/ids.ts'
import type { StageDocument, StageId } from '../src/contract/stage.ts'

// jsdom 没有 WebGL：用空壳替换 three 的 WebGLRenderer，只保留其余 three 类型与对象。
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
  }
  return { ...actual, WebGLRenderer: FakeWebGLRenderer }
})

const STAGE_ID: StageId = 'stage-1'
const STAGE: StageDocument = emptyStageDocument('project-1' as ProjectId, STAGE_ID, '2026-01-01T00:00:00.000Z')

const CATALOG = {
  defaultModel: { provider: 'dsh', model: 'hy3d-2' },
  options: [
    { id: 'dsh|hy3d-2', label: '腾讯混元 3D 2.0', provider: 'dsh', isDefault: true },
    { id: 'dsh|tripo-v2', label: 'Tripo v2', provider: 'dsh', isDefault: false },
  ],
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

interface FetchCall {
  url: string
  method: string
  body: unknown
}

function installFetch(handlers: {
  catalog?: unknown
  stage?: StageDocument
  stageLists?: unknown
  onCall?: (call: FetchCall) => Response | undefined
} = {}): FetchCall[] {
  const calls: FetchCall[] = []
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    const call = { url: input, method: init?.method ?? 'GET', body }
    calls.push(call)
    const override = handlers.onCall?.(call)
    if (override) return override
    if (input === '/api/drama/state') return jsonResponse({ settings: {}, projects: [] })
    if (input === '/api/drama/stage-blender') return jsonResponse({ available: false })
    if (input.startsWith('/api/drama/stage-list')) {
      return jsonResponse(handlers.stageLists ?? { stages: [{ id: 'stage-1', title: '测试导演台', updatedAt: '2026-01-01T00:00:00.000Z', shotCount: 1 }], broken: [] })
    }
    if (input.startsWith('/api/drama/stage?')) return jsonResponse(handlers.stage ?? STAGE)
    if (input === '/api/drama/model3d-catalog') return jsonResponse(handlers.catalog ?? CATALOG)
    return jsonResponse({ error: `unexpected ${input}` }, 500)
  })
  return calls
}

function setupDom(): { container: HTMLElement; root: ReturnType<typeof createRoot> } {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // jsdom 没有实现 URL.createObjectURL / revokeObjectURL，组件用它做图片缩略图预览。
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

/** 反复刷新直到条件成立（FileReader / fetch 的异步链可能跨多个宏任务）。 */
async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    if (check()) return
    await flush()
  }
}

async function mountDesk(_container: HTMLElement, root: ReturnType<typeof createRoot>): Promise<void> {
  await act(async () => {
    root.render(createElement(DirectorDesk, { locale: 'zh', projectId: 'project-1', onBack: () => undefined }))
  })
  await flush()
}

/** 在起始页的「打开已有 3D…」下拉框里选中 stage-1 并打开。 */
async function openStage(container: HTMLElement): Promise<void> {
  const select = container.querySelector<HTMLSelectElement>('select')
  expect(select).not.toBeNull()
  const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')
  await act(async () => {
    descriptor?.set?.call(select, 'stage-1')
    select?.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await flush()
  expect(container.querySelector('[role="menubar"]')).not.toBeNull()
}

/** 用 jsdom 的 FileList 形态给文件输入控件塞文件并触发 React 的 onChange。 */
function chooseFile(input: HTMLInputElement, file: File): void {
  const list = [file] as unknown as FileList
  Object.defineProperty(input, 'files', { value: list, configurable: true })
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, 'value')
  descriptor?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function buttonByText(container: HTMLElement, text: string): HTMLElement | undefined {
  return Array.from(container.querySelectorAll<HTMLElement>('button')).find(element => (element.textContent ?? '').includes(text))
}

function dialogOf(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[role="dialog"][aria-label="从图片生成 3D 模型"]')
}

/** 点「文件」菜单里的「从图片生成 3D 模型…」打开弹窗。 */
async function openGenerateDialog(container: HTMLElement): Promise<void> {
  const fileMenu = Array.from(container.querySelectorAll<HTMLElement>('[role="menubar"] [role="menuitem"]'))
    .find(element => element.textContent === '文件')
  expect(fileMenu).toBeDefined()
  await act(async () => { fileMenu?.click() })
  const entry = Array.from(container.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]'))
    .find(element => (element.textContent ?? '').includes('从图片生成 3D 模型…'))
  expect(entry).toBeDefined()
  await act(async () => { entry?.click() })
  await waitFor(() => container.querySelector('[role="dialog"] select[aria-label="3D 模型"]') !== null
    || container.querySelector('[role="dialog"]')?.textContent?.includes('3D 模型』配置一个 3D 模型') === true)
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('3D 导演台：从图片生成 3D 模型', () => {
  it('「文件」菜单里有「从图片生成 3D 模型…」入口，点击后打开弹窗并请求模型目录', async () => {
    const calls = installFetch()
    const { container, root } = setupDom()
    await mountDesk(container, root)
    expect(container.querySelector('[role="dialog"][aria-label="从图片生成 3D 模型"]')).toBeNull()
    await openGenerateDialog(container)
    expect(dialogOf(container)).not.toBeNull()
    expect(calls.some(call => call.url === '/api/drama/model3d-catalog' && call.method === 'GET')).toBe(true)
    const dialog = dialogOf(container)
    expect(dialog?.textContent).toContain('图片')
    expect(dialog?.textContent).toContain('提示词')
    expect(dialog?.textContent).toContain('3D 模型')
    expect(buttonByText(dialog as HTMLElement, '取消')).toBeDefined()
    expect(buttonByText(dialog as HTMLElement, '生成')).toBeDefined()
  })

  it('有默认模型时下拉框默认选中该项', async () => {
    installFetch()
    const { container, root } = setupDom()
    await mountDesk(container, root)
    await openStage(container)
    await openGenerateDialog(container)
    const select = container.querySelector<HTMLSelectElement>('[role="dialog"] select[aria-label="3D 模型"]')
    expect(select).not.toBeNull()
    expect(select?.value).toBe('dsh|hy3d-2')
    expect(Array.from(select?.options ?? []).map(option => option.value)).toEqual(['dsh|hy3d-2', 'dsh|tripo-v2'])
    expect(Array.from(select?.options ?? []).map(option => option.textContent)).toEqual(['腾讯混元 3D 2.0', 'Tripo v2'])
  })

  it('没有打开 3D 场景时提示先打开场景', async () => {
    installFetch({ stageLists: { stages: [], broken: [] } })
    const { container, root } = setupDom()
    await mountDesk(container, root)
    await openGenerateDialog(container)
    const dialog = dialogOf(container)
    expect(dialog?.textContent).toContain('还没有打开 3D 场景')
    const generate = buttonByText(dialog as HTMLElement, '生成')
    expect((generate as HTMLButtonElement | undefined)?.disabled).toBe(true)
  })

  it('模型目录为空时显示配置提示并禁用「生成」', async () => {
    installFetch({ catalog: { options: [] } })
    const { container, root } = setupDom()
    await mountDesk(container, root)
    await openStage(container)
    await openGenerateDialog(container)
    const dialog = dialogOf(container)
    expect(dialog?.textContent).toContain('请到『设置 → 模型 → 各分类默认模型 → 3D 模型』配置一个 3D 模型')
    const select = dialog?.querySelector('select[aria-label="3D 模型"]')
    expect(select).toBeNull()
    const generate = buttonByText(dialog as HTMLElement, '生成')
    expect((generate as HTMLButtonElement | undefined)?.disabled).toBe(true)
  })

  it('选图片、填提示词、选模型后点「生成」：POST stage-generate3d 带完整请求体', async () => {
    const calls = installFetch({
      onCall: (call) => {
        if (call.url === '/api/drama/stage-generate3d') {
          return jsonResponse({ ok: true, model: { provider: 'dsh', model: 'tripo-v2' } })
        }
        return undefined
      },
    })
    const { container, root } = setupDom()
    await mountDesk(container, root)
    await openStage(container)
    await openGenerateDialog(container)
    const dialog = dialogOf(container) as HTMLElement
    const fileInput = dialog.querySelector<HTMLInputElement>('input[type="file"][aria-label="选择要生成 3D 的图片"]')
    expect(fileInput).not.toBeNull()
    expect(fileInput?.getAttribute('accept')).toBe('image/png,image/jpeg,image/webp')
    const file = new File([Uint8Array.of(1, 2, 3)], 'chair.png', { type: 'image/png' })
    await act(async () => { chooseFile(fileInput as HTMLInputElement, file) })
    expect(dialog.textContent).toContain('chair.png')
    expect(dialog.textContent).toContain('3 B')
    expect(buttonByText(dialog, '移除图片')).toBeDefined()
    const promptInput = dialog.querySelector<HTMLInputElement>('input[aria-label="提示词"]')
    expect(promptInput).not.toBeNull()
    await act(async () => { setInputValue(promptInput as HTMLInputElement, '一把木椅子') })
    const select = dialog.querySelector<HTMLSelectElement>('select[aria-label="3D 模型"]')
    expect(select).not.toBeNull()
    await act(async () => { setInputValue(select as unknown as HTMLInputElement, 'dsh|tripo-v2') })
    const generate = buttonByText(dialog, '生成')
    expect((generate as HTMLButtonElement | undefined)?.disabled).toBe(false)
    await act(async () => { generate?.click() })
    await waitFor(() => calls.some(item => item.url === '/api/drama/stage-generate3d'))
    const call = calls.find(item => item.url === '/api/drama/stage-generate3d')
    expect(call?.method).toBe('POST')
    const body = call?.body as Record<string, unknown>
    expect(body.projectId).toBe('project-1')
    expect(body.stageId).toBe('stage-1')
    expect(body.imageBase64).toBe('data:image/png;base64,AQID')
    expect(body.mime).toBe('image/png')
    expect(body.prompt).toBe('一把木椅子')
    expect(body.model).toBe('dsh|tripo-v2')
  })

  it('成功后：应用返回的 stage 文档、显示通知、关闭弹窗、选中新 actor', async () => {
    const newActor = {
      id: 'model-chair',
      name: '椅子',
      kind: 'model' as const,
      modelRef: { type: 'file' as const, file: '/drama-media/project-1/stage/models/chair.glb' },
      position: [0, 0, 0] as [number, number, number],
      rotation: [0, 0, 0] as [number, number, number],
      scale: [1, 1, 1] as [number, number, number],
      color: '#ddd8cc',
    }
    const stageWithActor: StageDocument = {
      ...STAGE,
      shots: STAGE.shots.map((shot, index) => (index === 0 ? { ...shot, actors: [...shot.actors, newActor] } : shot)),
    }
    installFetch({
      onCall: (call) => {
        if (call.url === '/api/drama/stage-generate3d') {
          return jsonResponse({
            ok: true,
            model: { provider: 'dsh', model: 'hy3d-2' },
            artifact: { file: 'stage/models/chair.glb', url: '/drama-media/project-1/stage/models/chair.glb', format: 'glb', bytes: 1234 },
            stage: stageWithActor,
            actor: { id: newActor.id, name: newActor.name },
          })
        }
        return undefined
      },
    })
    const { container, root } = setupDom()
    await mountDesk(container, root)
    await openStage(container)
    await openGenerateDialog(container)
    const dialog = dialogOf(container) as HTMLElement
    const fileInput = dialog.querySelector<HTMLInputElement>('input[type="file"][aria-label="选择要生成 3D 的图片"]') as HTMLInputElement
    await act(async () => { chooseFile(fileInput, new File(['abc'], 'chair.png', { type: 'image/png' })) })
    const generate = buttonByText(dialog, '生成')
    await act(async () => { generate?.click() })
    await waitFor(() => dialogOf(container) === null)
    // 弹窗关闭。
    expect(dialogOf(container)).toBeNull()
    // 通知出现。
    const log = container.querySelector('[role="log"]')
    expect(log?.textContent).toContain('已生成 3D 模型')
    // 新 actor 进入文档：状态栏对象数 + 大纲 + 属性面板选中新 actor。
    expect(container.textContent).toContain('1 对象')
    expect(container.textContent).toContain('◆ 椅子')
    expect(container.textContent).toContain('已选 model-chair')
    expect(container.textContent).toContain('对象 · 椅子')
  })

  it('没有返回 stage、只返回 artifact 时通过 addModelActor 加入模型 actor', async () => {
    installFetch({
      onCall: (call) => {
        if (call.url === '/api/drama/stage-generate3d') {
          return jsonResponse({
            ok: true,
            model: { provider: 'dsh', model: 'hy3d-2' },
            artifact: { file: 'stage/models/vase.glb', url: '/drama-media/project-1/stage/models/vase.glb', format: 'glb', bytes: 2048 },
            actor: { id: 'model-vase', name: 'vase.glb' },
          })
        }
        return undefined
      },
    })
    const { container, root } = setupDom()
    await mountDesk(container, root)
    await openStage(container)
    await openGenerateDialog(container)
    const dialog = dialogOf(container) as HTMLElement
    const fileInput = dialog.querySelector<HTMLInputElement>('input[type="file"][aria-label="选择要生成 3D 的图片"]') as HTMLInputElement
    await act(async () => { chooseFile(fileInput, new File(['abc'], 'vase.png', { type: 'image/png' })) })
    const generate = buttonByText(dialog, '生成')
    await act(async () => { generate?.click() })
    await waitFor(() => dialogOf(container) === null)
    expect(dialogOf(container)).toBeNull()
    expect(container.textContent).toContain('已生成 3D 模型')
    expect(container.textContent).toContain('1 对象')
    // actor 名称会去掉扩展名。
    expect(container.textContent).toContain('◆ vase')
  })

  it('返回 ok: false 时在弹窗内以 role="alert" 显示错误，弹窗保持打开', async () => {
    installFetch({
      onCall: (call) => {
        if (call.url === '/api/drama/stage-generate3d') {
          return jsonResponse({ ok: false, model: { provider: 'dsh', model: 'hy3d-2' }, error: '调用 3D 模型失败：额度不足' })
        }
        return undefined
      },
    })
    const { container, root } = setupDom()
    await mountDesk(container, root)
    await openStage(container)
    await openGenerateDialog(container)
    const dialog = dialogOf(container) as HTMLElement
    const fileInput = dialog.querySelector<HTMLInputElement>('input[type="file"][aria-label="选择要生成 3D 的图片"]') as HTMLInputElement
    await act(async () => { chooseFile(fileInput, new File(['abc'], 'chair.png', { type: 'image/png' })) })
    const generate = buttonByText(dialog, '生成')
    await act(async () => { generate?.click() })
    await waitFor(() => dialogOf(container)?.querySelector('[role="alert"]') !== null)
    expect(dialogOf(container)).not.toBeNull()
    const alert = dialogOf(container)?.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('调用 3D 模型失败：额度不足')
    // 失败时「生成」按钮恢复可用。
    expect((buttonByText(dialogOf(container) as HTMLElement, '生成') as HTMLButtonElement | undefined)?.disabled).toBe(false)
  })

  it('「移除图片」清掉已选文件并重新禁用「生成」', async () => {
    installFetch()
    const { container, root } = setupDom()
    await mountDesk(container, root)
    await openStage(container)
    await openGenerateDialog(container)
    const dialog = dialogOf(container) as HTMLElement
    const fileInput = dialog.querySelector<HTMLInputElement>('input[type="file"][aria-label="选择要生成 3D 的图片"]') as HTMLInputElement
    await act(async () => { chooseFile(fileInput, new File(['abc'], 'chair.png', { type: 'image/png' })) })
    expect((buttonByText(dialog, '生成') as HTMLButtonElement | undefined)?.disabled).toBe(false)
    const remove = buttonByText(dialog, '移除图片')
    await act(async () => { remove?.click() })
    const current = dialogOf(container) as HTMLElement
    expect(current.textContent).not.toContain('chair.png')
    expect((buttonByText(current, '生成') as HTMLButtonElement | undefined)?.disabled).toBe(true)
  })
})
