// @vitest-environment jsdom
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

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
  it('极简工具栏：状态、本地算力设置、启动、刷新；不再内嵌画布或安装区', () => {
    ComfyUI.installLocale(localeContext() as never)
    const html = renderToStaticMarkup(createElement(ComfyUI.ComfyUIPanel, { sessionId: 'drama-test' }))
    expect(html).toContain('dsh-comfy')
    expect(html).toContain('本地算力设置')
    expect(html).toContain('启动')
    expect(html).toContain('刷新')
    // ComfyUI 在 AWBotDSH 自带浏览器中打开：页面里没有 iframe 画布，也没有安装入口。
    expect(html).not.toContain('<iframe')
    expect(html).not.toContain('安装 ComfyUI')
    expect(html).not.toContain('连接设置')
  })
})
