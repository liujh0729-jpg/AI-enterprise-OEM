// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  ImageLightbox: () => null,
}))

import * as ComfyUI from '../src/client/comfyui/client.js'

function localeContext(): unknown {
  return {
    locale: {
      register: () => () => {},
      bind: () => (key: string) => key,
      getLocale: () => ({ active: 'zh' }),
      subscribe: () => () => {},
      getSnapshot: () => ({ active: 'zh', revision: 0 }),
    },
    effect: (fn: () => unknown) => fn(),
  }
}

describe('内置 ComfyUI 面板', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('极简工具栏：工作流市场、状态、本地算力设置、启动、刷新；不再内嵌画布或安装区', () => {
    ComfyUI.installLocale(localeContext() as never)
    const html = renderToStaticMarkup(createElement(ComfyUI.ComfyUIPanel, { sessionId: 'drama-test' }))
    expect(html).toContain('dsh-comfy')
    expect(html).toContain('工作流市场')
    expect(html).toContain('本地算力设置')
    expect(html).toContain('启动')
    expect(html).toContain('刷新')
    // ComfyUI 在 AWBotDSH 自带浏览器中打开：页面里没有 iframe 画布，也没有安装入口。
    expect(html).not.toContain('<iframe')
    expect(html).not.toContain('安装 ComfyUI')
    expect(html).not.toContain('连接设置')
  })

  it('右侧栏以 view=market 打开本页签时直接进入工作流市场', async () => {
    ComfyUI.installLocale(localeContext() as never)
    // 捕获 apply 注册的页签主体；导航参数由宿主在 openTab 时带入。
    let body: unknown
    const ctx = {
      effect: (fn: () => unknown) => fn(),
      slots: {
        inject: (_name: string, fn: () => unknown) => fn(),
        register: (options: { key?: string }, component: unknown) => {
          if (options.key === 'dsh-comfyui-web') body = component
          return () => {}
        },
      },
      sidebarRightTabs: { register: () => () => {} },
    }
    ComfyUI.apply(ctx as never)
    expect(body).toBeTypeOf('function')

    const payload = {
      url: 'http://127.0.0.1:8188', frameOrigin: 'http://127.0.0.1:8188', token: 'test-token',
      launcher: { connected: true, supported: true, selected: { path: 'C:\\AI\\ComfyUI', kind: 'comfyui' }, targets: [] },
      mcp: { enabled: true },
    }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })))
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(createElement(body as never, {
          sessionId: 'drama-market',
          useTabInfo: () => ({ tab: { visible: true, navigation: { revision: 1, params: { view: 'market' } } } }),
          attachGalleryImage: null,
          openUrl: () => {},
          openLocalCompute: () => {},
        }))
      })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })
      // 市场视图已展开：未配置 Key 时显示引导表单而不是工作流列表。
      expect(container.textContent).toContain('创作 · 工作流市场')
      expect(container.textContent).toContain('需要先填写 Comfy Cloud API Key')
    } finally {
      await act(async () => { root.unmount() })
    }
  })
})