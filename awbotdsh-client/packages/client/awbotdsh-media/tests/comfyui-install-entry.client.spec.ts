// @vitest-environment jsdom
/** ComfyUI 安装入口归位回归：安装与设置统一在本地算力插件，创作面板不再重复提供。 */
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

function settingsPayload(_installerPhase: string): Record<string, unknown> {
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
    installer: { phase: _installerPhase },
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

describe('ComfyUI 安装入口归位', () => {
  it('创作面板不再承载安装区，只给本地算力设置的入口', async () => {
    await mount()
    // 安装与设置统一在本地算力插件：创作面板只保留状态与「本地算力设置」。
    expect(container.textContent).not.toContain('安装 ComfyUI')
    expect(container.textContent).not.toContain('开始安装')
    expect(buttonByText('本地算力设置')).not.toBeNull()
    // 连接状态来自异步 GET：用 role=status 读到状态行，而不是断言具体某一句。
    const status = container.querySelector('[role="status"]')
    expect(status).not.toBeNull()
    expect(status!.textContent?.trim()).not.toBe('')
  })
})
