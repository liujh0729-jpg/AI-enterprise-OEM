// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { StageEditor } from '../src/client/stage/StageEditor.tsx'

const packageDir = resolve(import.meta.dirname, '..')
const read = (file: string): string => readFileSync(resolve(packageDir, file), 'utf8')

function render(projectId: string): string {
  return renderToStaticMarkup(createElement(StageEditor, { locale: 'zh', projectId, onBack: () => undefined }))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('StageEditor 项目 id', () => {
  it('非契约形状的项目 id（宿主自由文本）也能打开 3D 并显示新建入口', () => {
    const html = render('drama-9f8e7d6c')
    expect(html).toContain('新建 3D')
    expect(html).not.toContain('先在「影视画布」创建或选择项目')
  })

  it('空项目 id 显示空态，提示先创建或选择项目', () => {
    const html = render('')
    expect(html).toContain('先在「影视画布」创建或选择项目')
    expect(html).not.toContain('新建 3D')
  })
})

describe('StageEditor 样式映射', () => {
  const source = read('src/client/stage/StageEditor.tsx')
  const stylesheet = read('src/client/stage/stage.module.css')

  it('源码里 cx() 的每个局部类名都能在样式文件中找到选择器', () => {
    const names = new Set([...source.matchAll(/cx\(([^)]*)\)/g)]
      .flatMap(match => [...match[1]!.matchAll(/'([^']+)'/g)].map(quoted => quoted[1]!)))
    expect(names.size).toBeGreaterThan(10)
    const missing = [...names].filter(name => !new RegExp(`\\.${name}(?![\\w-])`).test(stylesheet))
    expect(missing).toEqual([])
  })

  it('渲染出的根元素带一个非空类名（CSS Module 映射后的 stage-page）', () => {
    const html = render('drama-1')
    const root = /^<div class="([^"]*)"/.exec(html)
    expect(root).not.toBeNull()
    const classes = root![1]!.split(/\s+/).filter(Boolean)
    expect(classes).toHaveLength(1)
  })
})

describe('openStage 消息透传', () => {
  it('原样透传面板项目 id（含非契约形状），空串保持为空', async () => {
    const ctx = new Context()
    ctx.provide('locale', new LocaleRuntime(ctx))
    const entries: { options: { name: string; inject?: () => PanelInjected } }[] = []
    ctx.provide('slots', {
      inject(_name: string, setup: () => unknown) { setup(); return () => undefined },
      register(options: { name: string; inject?: () => PanelInjected }) {
        entries.push({ options })
        return () => undefined
      },
    } as never)
    ctx.provide('uiWorkspace', { pickDirectory: async () => null } as never)
    // AI 处理面：桩只登记页面并给出一个可点的按钮面。
    ctx.provide('aiSurface', {
      registerPage: () => () => {},
      framePage: (spec: { kind: string }) => ({ kind: spec.kind, render: () => null }),
      button: () => ({
        active: () => false,
        enabled: true,
        label: { close: 'close', process: 'AI', noSession: '' },
        open: () => {},
        close: () => {},
      }),
    } as never)
    await ctx.plugin({ inject: [...inject], apply }).await()

    const openStage = vi.fn()
    const listeners = new Set<(event: MessageEvent<unknown>) => void>()
    const iframeWindow = { postMessage() {} }
    vi.stubGlobal('window', {
      location: { origin: 'https://host.test' },
      addEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void) { listeners.add(listener) },
      removeEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void) { listeners.delete(listener) },
    })
    const frame = {
      contentWindow: iframeWindow,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLIFrameElement
    const connector = entries.find(entry => entry.options.name === 'main')?.options.inject
    if (connector === undefined) throw new Error('main slot has no iframe connector')
    connector().connectFrame(frame, () => undefined, () => undefined, () => undefined, openStage)

    const dispatch = (projectId: string): void => {
      for (const listener of listeners) {
        listener({
          source: iframeWindow,
          origin: 'https://host.test',
          data: { type: 'awbotdsh-media:open-stage', projectId },
        } as unknown as MessageEvent<unknown>)
      }
    }
    dispatch('drama-9f8e7d6c')
    dispatch('我的项目')
    dispatch('')

    expect(openStage.mock.calls.map(call => call[0])).toEqual(['drama-9f8e7d6c', '我的项目', ''])
  })
})

interface PanelInjected {
  connectFrame(
    frame: HTMLIFrameElement,
    openTools?: (projectId: string, category: 'video' | 'image') => void,
    openComfyUI?: () => void,
    openImageEditor?: () => void,
    openStage?: (projectId: string) => void,
  ): () => void
}
