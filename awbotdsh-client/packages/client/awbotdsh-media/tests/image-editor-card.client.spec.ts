// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string) => readFileSync(resolve(panelDir, file), 'utf8')

interface PanelState {
  data: unknown
  view: string
  currentId: string
  projectTab: string
}

interface PanelRuntime {
  state: PanelState
  render(): void
  refresh: () => void
  api: (path: string, body?: unknown) => Promise<unknown>
}

function boot(): { dp: PanelRuntime; posted: unknown[] } {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const posted: unknown[] = []
  const runtimeWindow = {
    DramaPanel: undefined as PanelRuntime | undefined,
    addEventListener() {},
    parent: {
      postMessage(data: unknown, origin: string) {
        posted.push({ data, origin })
      },
    },
    location: window.location,
    localStorage: window.localStorage,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
  }
  const sandbox = {
    window: runtimeWindow,
    document,
    location: window.location,
    localStorage: window.localStorage,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    console,
  }
  runInNewContext([read('locales.js'), read('core.js'), read('app.js')].join('\n;\n'), sandbox)
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  dp.refresh = vi.fn()
  dp.api = vi.fn(async () => ({}))
  runInNewContext(read('events.js'), sandbox)
  return { dp, posted }
}

describe('image editor home entry', () => {
  it('renders the AI image creation card and asks the host to open the editor', () => {
    const { dp, posted } = boot()
    dp.state.data = {
      projects: [],
      settings: {},
      tos: {},
      assetChannel: {},
      media: { available: false },
      workspaceDir: '',
    }
    dp.state.view = 'home'
    dp.state.currentId = ''
    dp.render()

    const button = document.querySelector('[data-act="open-image-editor"]') as HTMLButtonElement | null
    expect(button).not.toBeNull()
    expect(button?.textContent).toBe('打开')
    expect(document.body.textContent).toContain('AI图像创作')

    button?.click()
    expect(posted.at(-1)).toEqual({
      data: { type: 'awbotdsh-media:open-image-editor' },
      origin: window.location.origin,
    })
  })

  it('drops the image-tools card while keeping the legacy deep link', () => {
    const { dp, posted } = boot()
    dp.state.data = { projects: [], settings: {}, tos: {}, assetChannel: {}, media: { available: false }, workspaceDir: '' }
    dp.state.view = 'home'
    dp.state.currentId = ''
    dp.render()

    // 图像能力已并入编辑器，首页不再有「图像创作工具」卡片；自媒体运营三张卡也已下线；
    // 「图像与音视频」6 张 + 「专业服务」3D 服装设计 1 张，共 7 张。
    expect(document.querySelectorAll('#app .feature-card')).toHaveLength(7)
    expect(document.querySelector('[data-act="open-image-tools"]')).toBeNull()
    expect(document.body.textContent).not.toContain('图像创作工具')

    // 旧 action 仍作为深链兼容：事件处理会转发 category=image。
    dp.render()
    const legacy = document.createElement('button')
    legacy.setAttribute('data-act', 'open-image-tools')
    document.getElementById('app')!.appendChild(legacy)
    legacy.click()
    expect(posted.at(-1)).toEqual({
      data: { type: 'awbotdsh-media:open-tools', projectId: '', category: 'image' },
      origin: window.location.origin,
    })
  })
})

describe('canvas image entry', () => {
  const KEY = 'awbotdsh-media:image-editor-entry'

  afterEach(() => {
    window.localStorage.clear()
  })

  function canvasButton(attrs: Record<string, string>): HTMLButtonElement {
    const button = document.createElement('button')
    button.setAttribute('data-act', 'open-image-editor')
    for (const [name, value] of Object.entries(attrs)) button.setAttribute(name, value)
    document.getElementById('app')!.appendChild(button)
    return button
  }

  it('stores the project and image before posting the open message', () => {
    const { dp, posted } = boot()
    dp.state.data = { projects: [] }
    dp.render()

    canvasButton({ 'data-project': 'p1', 'data-relative': 'assets/uploads/a.png' }).click()

    expect(JSON.parse(window.localStorage.getItem(KEY) ?? '{}')).toMatchObject({
      projectId: 'p1',
      relative: 'assets/uploads/a.png',
    })
    expect(posted.at(-1)).toEqual({
      data: { type: 'awbotdsh-media:open-image-editor' },
      origin: window.location.origin,
    })
  })

  it('clears a previous entry when opening without canvas context', () => {
    const { dp } = boot()
    dp.state.data = { projects: [] }
    window.localStorage.setItem(KEY, JSON.stringify({ projectId: 'old', relative: 'a.png', at: Date.now() }))

    canvasButton({}).click()

    expect(window.localStorage.getItem(KEY)).toBeNull()
  })

  it('adds an editor button beside each project media thumbnail once', () => {
    const { dp } = boot()
    dp.state.data = { projects: [] }
    dp.state.currentId = 'p1'
    dp.state.projectTab = 'canvas'
    const app = document.getElementById('app')!
    app.innerHTML = '<div id="cv-root">' +
      '<div class="cv-image-preview"><img src="/drama-media/p1/frames/E1%20A.png" /></div>' +
      '<div class="cv-card-thumb"><img src="https://cdn.test/remote.png" /></div>' +
      '</div>'
    const panel = dp as unknown as { decorateImageEditorEntries(): void }
    panel.decorateImageEditorEntries()
    panel.decorateImageEditorEntries()

    const buttons = document.querySelectorAll('[data-act="open-image-editor"]')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]?.getAttribute('data-project')).toBe('p1')
    expect(buttons[0]?.getAttribute('data-relative')).toBe('frames/E1 A.png')
    expect((buttons[0] as HTMLElement).title).toBe('在 AI 图像创作中打开')
  })
})
