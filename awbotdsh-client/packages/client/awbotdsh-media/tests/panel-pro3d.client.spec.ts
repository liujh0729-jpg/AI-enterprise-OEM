// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')

interface Pro3dState {
  projectId: string
}

interface PanelState {
  view: string
  data: unknown
  pro3d: Pro3dState
}

interface PanelRuntime {
  state: PanelState
  PROTOCOL: Record<string, string>
  render(): void
  refresh: () => void
  api: (path: string, body?: unknown) => Promise<unknown>
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
}

interface Booted {
  dp: PanelRuntime
  posted: Array<{ data: Record<string, unknown>; origin: string }>
}

function boot(): Booted {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const posted: Array<{ data: Record<string, unknown>; origin: string }> = []
  const runtimeWindow = {
    addEventListener() {},
    location: window.location,
    parent: {
      postMessage(data: Record<string, unknown>, origin: string) {
        posted.push({ data, origin })
      },
    },
  } as unknown as PanelWindow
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

/** 进入合并后的 3D 页：两张项目卡，项目 p1 默认选中。 */
function openPro3d(dp: PanelRuntime): void {
  dp.state.data = {
    projects: [
      { id: 'p1', title: '项目一', episodes: [{ id: 'e1' }], beats: 3, sourceChars: 120 },
      { id: 'p2', title: '项目二', episodes: [], beats: 0, sourceChars: 0 },
    ],
    settings: {},
    media: { available: false },
    workspaceDir: '',
  }
  dp.state.view = 'home'
  dp.render()
  click('[data-act="open-pro3d"]')
}

function click(selector: string): void {
  const node = document.querySelector(selector) as HTMLElement | null
  if (!node) throw new Error('missing ' + selector)
  node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
}

describe('3D 入口', () => {
  it('直接给出项目选择、能力说明与打开 3D 入口，不再有白模与预演页签，也不再有在画布中查看项目按钮', () => {
    const { dp } = boot()
    openPro3d(dp)

    const text = document.body.textContent ?? ''
    expect(text).toContain('项目一')
    expect(text).toContain('相机关键帧')
    expect(text).toContain('3D')
    expect(text).not.toContain('3D 导演台')
    expect(text).not.toContain('3D导演台')
    expect(text).not.toContain('在画布中查看项目')
    expect(document.querySelector('[data-act="pro3d-open-canvas"]')).toBeNull()
    expect(text).not.toContain('白模与预演')
    expect(text).not.toContain('导入白模视频')
    expect(text).not.toContain('环境说明')
    expect(document.querySelector('.pro3d-tabs')).toBeNull()
    expect(document.querySelector('[data-act="pro3d-refresh"]')).toBeNull()
    expect(document.querySelector('[data-act="pro3d-import"]')).toBeNull()
    const open = document.querySelector('[data-act="open-stage"]')
    expect(open).not.toBeNull()
    expect(open?.textContent).toContain('打开 3D 编辑器')
  })

  it('切换项目后入口面板立即指向新项目', () => {
    const { dp } = boot()
    openPro3d(dp)
    expect(dp.state.pro3d.projectId).toBe('p1')

    const select = document.querySelector('[data-pro3d-project]') as HTMLSelectElement | null
    expect(select).not.toBeNull()
    select!.value = 'p2'
    select!.dispatchEvent(new window.Event('change', { bubbles: true }))

    expect(dp.state.pro3d.projectId).toBe('p2')
    const next = document.querySelector('[data-pro3d-project]') as HTMLSelectElement | null
    expect(next?.value).toBe('p2')
    expect(document.body.textContent ?? '').toContain('项目二')
  })

  it('点击打开导演台向父窗口发送 openStage 消息并带上当前项目', () => {
    const { dp, posted } = boot()
    openPro3d(dp)
    click('[data-act="open-stage"]')

    const stageMessages = posted.filter(message => message.data.type === dp.PROTOCOL.openStage)
    expect(stageMessages).toHaveLength(1)
    expect(stageMessages[0]!.data).toEqual({ type: dp.PROTOCOL.openStage, projectId: 'p1' })
    expect(stageMessages[0]!.origin).toBe(window.location.origin)
  })

  it('没有项目时是空态，且不显示打开导演台与白模导入', () => {
    const { dp } = boot()
    dp.state.data = { projects: [], settings: {}, media: { available: false }, workspaceDir: '' }
    dp.state.view = 'home'
    dp.render()
    click('[data-act="open-pro3d"]')

    expect(dp.state.pro3d.projectId).toBe('')
    expect(document.querySelector('[data-act="open-stage"]')).toBeNull()
    expect(document.querySelector('[data-act="pro3d-import"]')).toBeNull()
    expect(document.body.textContent ?? '').toContain('还没有项目')
  })
})
