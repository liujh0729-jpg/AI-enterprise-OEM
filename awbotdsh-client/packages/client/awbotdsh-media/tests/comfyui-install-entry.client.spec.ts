// @vitest-environment jsdom
/**
 * ComfyUI 面板安装入口回归：安装区不能只在「本机启动」且未连接时出现。
 * - ComfyUI 已经在运行（launcher.connected === true）时，工具栏仍要能找到「安装 ComfyUI」。
 * - 展开后能看到官方 releases 链接、目录选择与压缩包来源，安全策略不变。
 * - 下载进行中自动展开，下载状态不会被折叠隐藏。
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import * as ComfyUI from '../src/client/comfyui/client.js'

function localeContext(): unknown {
  // `useSyncExternalStore` 要求 getSnapshot 在数据不变时返回同一引用，否则会无限重渲染。
  const snapshot = { active: 'zh', revision: 0 }
  return {
    locale: {
      register: () => () => {},
      bind: () => (key: string) => key,
      getLocale: () => ({ active: 'zh' }),
      subscribe: () => () => {},
      getSnapshot: () => snapshot,
    },
    effect: (fn: () => unknown) => fn(),
  }
}

function settingsPayload(installerPhase: string): Record<string, unknown> {
  return {
    url: 'http://127.0.0.1:8188',
    frameOrigin: 'http://127.0.0.1:8188',
    token: 'test-token',
    protocol: 'MCP',
    // ComfyUI 已经在运行：这是安装入口曾经消失的状态。
    launcher: {
      phase: 'ready',
      connected: true,
      supported: true,
      selected: { path: 'C:\\AI\\ComfyUI', kind: 'comfyui' },
      targets: [],
    },
    installer: { phase: installerPhase },
    mcp: { enabled: true },
  }
}

let root: Root | null = null
let container: HTMLElement

beforeAll(() => {
  ComfyUI.installLocale(localeContext() as never)
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container.remove()
  vi.unstubAllGlobals()
})

async function mount(installerPhase = 'idle'): Promise<void> {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(settingsPayload(installerPhase)), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })))
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(createElement(ComfyUI.ComfyUIPanel, { sessionId: 'drama-install-entry' }))
  })
  // 设置 GET 是异步的：让 fetch 的微任务把 connection 落进 state。
  await act(async () => { await Promise.resolve() })
}

function buttonByText(text: string): HTMLButtonElement | null {
  return [...container.querySelectorAll('button')]
    .find(button => button.textContent?.trim() === text) as HTMLButtonElement | null
}

describe('ComfyUI 一键安装入口', () => {
  it('ComfyUI 已运行时工具栏仍有「安装 ComfyUI」，展开后有官方链接与目录/压缩包来源', async () => {
    await mount()
    expect(container.textContent).toContain('安装 ComfyUI')
    // 已连接时「本机启动」是收起的：安装入口不能跟着一起消失。
    expect(container.textContent).not.toContain('选择平时使用的启动器')

    const toggle = buttonByText('安装 ComfyUI')
    expect(toggle).not.toBeNull()
    expect(toggle!.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { toggle!.click() })
    expect(toggle!.getAttribute('aria-expanded')).toBe('true')

    const releases = container.querySelector('a[href="https://github.com/Comfy-Org/ComfyUI/releases"]')
    expect(releases?.textContent).toBe('官方发布页')
    expect(buttonByText('选择目录…')).not.toBeNull()
    expect(container.querySelector('input[type="url"]')).not.toBeNull()
    expect(buttonByText('开始安装')).not.toBeNull()
    // 安全策略：仍由用户选目录 + 压缩包直链，安装按钮在两项都填好前不可点。
    expect(buttonByText('开始安装')!.disabled).toBe(true)
  })

  it('下载进行中自动展开安装区，进度状态可见', async () => {
    await mount('downloading')
    expect(container.textContent).toContain('正在下载 ComfyUI…')
    expect(buttonByText('取消安装')).not.toBeNull()
  })
})
