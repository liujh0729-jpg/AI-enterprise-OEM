import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { en, NS, zh } from '../src/client/locales.ts'

interface PanelInjected {
  connectFrame(
    frame: HTMLIFrameElement,
    openTools?: (projectId: string, category: 'video' | 'image') => void,
    openComfyUI?: () => void,
    openImageEditor?: () => void,
    openStage?: (projectId: string) => void,
    openGarment?: (projectId: string) => void,
  ): () => void
}

interface CapturedEntry {
  options: {
    name: string
    key?: string
    id?: string
    label?: string | (() => string)
    locale?: string
    inject?: () => PanelInjected
  }
  component: unknown
}

interface CapturedPage {
  kind: string
  title: () => string
  render: (props: { rootRef: (element: Element | null) => void }) => unknown
}

function bench(options?: { pickDirectory?: () => Promise<string | null> }): { ctx: Context; entries: CapturedEntry[]; pages: CapturedPage[] } {
  const ctx = new Context()
  const entries: CapturedEntry[] = []
  const pages: CapturedPage[] = []
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('slots', {
    inject(_name: string, setup: () => unknown) {
      setup()
      return () => {}
    },
    register(options: CapturedEntry['options'], component: unknown) {
      entries.push({ options, component })
      return () => {}
    },
  } as never)
  ctx.provide('uiWorkspace', { pickDirectory: options?.pickDirectory ?? (async () => null) } as never)
  // AI 处理面：桩只登记页面并给出一个可点的按钮面。
  ctx.provide('aiSurface', {
    registerPage: (page: CapturedPage) => {
      pages.push(page)
      return () => {}
    },
    // 页面实现由基座提供；桩只需要返回一个可登记的页面对象。
    framePage: (spec: { kind: string }) => ({ kind: spec.kind, render: () => null }),
    button: () => ({
      active: () => false,
      enabled: true,
      t: (key: string) => key,
      open: () => {},
      close: () => {},
    }),
  } as never)
  return { ctx, entries, pages }
}

async function activate(ctx: Context): Promise<void> {
  await ctx.plugin({ inject: [...inject], apply }).await()
}

function entryOf(entries: CapturedEntry[], name: string): CapturedEntry {
  const entry = entries.find(candidate => candidate.options.name === name)
  if (entry === undefined) throw new Error(`missing slot ${name}`)
  return entry
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('awbotdsh-media browser half', () => {
  it('declares locale, slots and the workspace service as required', () => {
    expect(inject).toEqual(['slots', 'locale', 'uiWorkspace', 'aiSurface'])
  })

  it('localizes panel labels through the active locale', async () => {
    const { ctx, entries } = bench()
    await activate(ctx)
    const panel = entryOf(entries, 'sidebar.panellist')
    ctx.locale.setLocale('zh')
    expect(resolveSlotLabel(panel.options.label)).toBe(zh['sidebar.title'])
    ctx.locale.setLocale('en')
    expect(resolveSlotLabel(panel.options.label)).toBe(en['sidebar.title'])
    expect(panel.options.locale).toBe(NS)
    expect(entryOf(entries, 'main').options.locale).toBe(NS)
  })

  it('keeps every registered dictionary key-identical', () => {
    const dictionaries = [zh, en]
    const keys = Object.keys(zh).sort()
    for (const dictionary of dictionaries) expect(Object.keys(dictionary).sort()).toEqual(keys)
  })

  it('answers the panel pick-directory request with the native directory picker result', async () => {
    const pickDirectory = vi.fn(async () => 'E:/picked/drafts' as string | null)
    const { ctx, entries } = bench({ pickDirectory })
    await activate(ctx)
    const posts: { data: unknown; origin: string }[] = []
    const iframeWindow = {
      postMessage(data: unknown, origin: string) {
        posts.push({ data, origin })
      },
    }
    const parentListeners = new Set<(event: MessageEvent<unknown>) => void>()
    vi.stubGlobal('window', {
      location: { origin: 'https://host.test' },
      addEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void) {
        parentListeners.add(listener)
      },
      removeEventListener() {},
    })
    const frame = { contentWindow: iframeWindow, addEventListener() {}, removeEventListener() {} } as unknown as HTMLIFrameElement
    const connector = entryOf(entries, 'main').options.inject
    const cleanup = connector!().connectFrame(frame)
    for (const listener of parentListeners) {
      listener({ source: iframeWindow, origin: 'https://host.test', data: { type: 'awbotdsh-media:pick-directory' } } as MessageEvent<unknown>)
    }
    await vi.waitFor(() => expect(posts.some(post => (post.data as { type?: string }).type === 'awbotdsh-media:picked-directory')).toBe(true))
    expect(pickDirectory).toHaveBeenCalledTimes(1)
    expect(posts.find(post => (post.data as { type?: string }).type === 'awbotdsh-media:picked-directory')).toEqual({
      data: { type: 'awbotdsh-media:picked-directory', path: 'E:/picked/drafts' },
      origin: 'https://host.test',
    })
    // 用户取消（null）回空串
    pickDirectory.mockResolvedValueOnce(null)
    posts.length = 0
    for (const listener of parentListeners) {
      listener({ source: iframeWindow, origin: 'https://host.test', data: { type: 'awbotdsh-media:pick-directory' } } as MessageEvent<unknown>)
    }
    await vi.waitFor(() => expect(posts.some(post => (post.data as { type?: string }).type === 'awbotdsh-media:picked-directory')).toBe(true))
    expect(posts.find(post => (post.data as { type?: string }).type === 'awbotdsh-media:picked-directory')).toEqual({
      data: { type: 'awbotdsh-media:picked-directory', path: '' },
      origin: 'https://host.test',
    })
    cleanup()
  })

  it('sends the current locale on connect, ready, load, and language changes, then cleans up', async () => {
    const { ctx, entries } = bench()
    await activate(ctx)
    ctx.locale.setLocale('zh')
    const posts: { data: unknown; origin: string }[] = []
    const iframeWindow = {
      postMessage(data: unknown, origin: string) {
        posts.push({ data, origin })
      },
    }
    const parentListeners = new Set<(event: MessageEvent<unknown>) => void>()
    const frameListeners = new Set<() => void>()
    vi.stubGlobal('window', {
      location: { origin: 'https://host.test' },
      addEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void) {
        parentListeners.add(listener)
      },
      removeEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void) {
        parentListeners.delete(listener)
      },
    })
    const frame = {
      contentWindow: iframeWindow,
      addEventListener(_type: string, listener: () => void) {
        frameListeners.add(listener)
      },
      removeEventListener(_type: string, listener: () => void) {
        frameListeners.delete(listener)
      },
    } as HTMLIFrameElement
    const connector = entryOf(entries, 'main').options.inject
    if (connector === undefined) throw new Error('main slot has no iframe connector')
    const cleanup = connector().connectFrame(frame)
    const expected = { type: 'awbotdsh-media:locale', locale: 'zh' }
    expect(posts.at(-1)).toEqual({ data: expected, origin: 'https://host.test' })

    for (const listener of parentListeners) {
      listener({ source: iframeWindow, origin: 'https://host.test', data: { type: 'awbotdsh-media:ready' } } as MessageEvent<unknown>)
    }
    expect(posts.filter(post => (post.data as { type?: string }).type === 'awbotdsh-media:locale'))
      .toContainEqual({ data: expected, origin: 'https://host.test' })
    expect(posts.at(-1)).toEqual({ data: { type: 'awbotdsh:theme', appearance: 'light', source: 'client' }, origin: 'https://host.test' })
    const count = posts.length
    for (const listener of parentListeners) {
      listener({ source: iframeWindow, origin: 'https://other.test', data: { type: 'awbotdsh-media:ready' } } as MessageEvent<unknown>)
    }
    expect(posts).toHaveLength(count)
    for (const listener of frameListeners) listener()
    expect(posts.filter(post => (post.data as { type?: string }).type === 'awbotdsh-media:locale'))
      .toContainEqual({ data: expected, origin: 'https://host.test' })
    expect((posts.at(-1)?.data as { type?: string }).type).toBe('awbotdsh:theme')

    ctx.locale.setLocale('en')
    expect(posts.at(-1)).toEqual({
      data: { type: 'awbotdsh-media:locale', locale: 'en' },
      origin: 'https://host.test',
    })
    cleanup()
    expect(parentListeners.size).toBe(0)
    expect(frameListeners.size).toBe(0)
    const afterCleanup = posts.length
    ctx.locale.setLocale('zh')
    expect(posts).toHaveLength(afterCleanup)
  })

  it('opens the image editor when the panel asks', async () => {
    const { ctx, entries } = bench()
    await activate(ctx)
    const parentListeners = new Set<(event: MessageEvent<unknown>) => void>()
    const iframeWindow = { postMessage() {} }
    vi.stubGlobal('window', {
      location: { origin: 'https://host.test' },
      addEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void) {
        parentListeners.add(listener)
      },
      removeEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void) {
        parentListeners.delete(listener)
      },
    })
    const frame = {
      contentWindow: iframeWindow,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLIFrameElement
    const connector = entryOf(entries, 'main').options.inject
    if (connector === undefined) throw new Error('main slot has no iframe connector')
    const openImageEditor = vi.fn()
    const cleanup = connector().connectFrame(frame, () => undefined, () => undefined, openImageEditor)
    for (const listener of parentListeners) {
      listener({
        source: iframeWindow,
        origin: 'https://host.test',
        data: { type: 'awbotdsh-media:open-image-editor' },
      } as unknown as MessageEvent<unknown>)
    }
    expect(openImageEditor).toHaveBeenCalledTimes(1)
    cleanup()
  })

  it('右栏没有在屏会话时，工作流市场先切回对话再按当前会话打开 ComfyUI 页签', async () => {
    const { ctx, entries } = bench()
    const openTab = vi.fn(() => { throw new Error('sidebarRight: no session surface is mounted') })
    const openTabIn = vi.fn()
    ctx.provide('sidebarRight', { openTab, openTabIn } as never)
    ctx.provide('uiSession', { adapter: { current: { getSnapshot: () => ({ key: 'session-1' }) } } } as never)
    const selectPanel = vi.fn()
    ctx.provide('layout', { selectPanel } as never)
    await activate(ctx)
    const parentListeners = new Set<(event: MessageEvent<unknown>) => void>()
    const iframeWindow = { postMessage() {} }
    vi.stubGlobal('window', {
      location: { origin: 'https://host.test' },
      addEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void) {
        parentListeners.add(listener)
      },
      removeEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void) {
        parentListeners.delete(listener)
      },
    })
    const frame = {
      contentWindow: iframeWindow,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLIFrameElement
    const connector = entryOf(entries, 'main').options.inject
    if (connector === undefined) throw new Error('main slot has no iframe connector')
    const cleanup = connector().connectFrame(frame)
    for (const listener of parentListeners) {
      listener({
        source: iframeWindow,
        origin: 'https://host.test',
        data: { type: 'awbotdsh-media:open-comfy-market' },
      } as unknown as MessageEvent<unknown>)
    }
    expect(openTab).toHaveBeenCalledWith('dsh-comfyui-web', { params: { view: 'market' } })
    expect(selectPanel).toHaveBeenCalledWith(null)
    expect(openTabIn).toHaveBeenCalledWith('session-1', 'dsh-comfyui-web', { params: { view: 'market' } })
    cleanup()
  })

  it('面板发 open-garment 时把项目 id 原样交给宿主（含空串）', async () => {
    const { ctx, entries } = bench()
    await activate(ctx)
    const parentListeners = new Set<(event: MessageEvent<unknown>) => void>()
    const iframeWindow = { postMessage() {} }
    vi.stubGlobal('window', {
      location: { origin: 'https://host.test' },
      addEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void) {
        parentListeners.add(listener)
      },
      removeEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void) {
        parentListeners.delete(listener)
      },
    })
    const frame = {
      contentWindow: iframeWindow,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLIFrameElement
    const connector = entryOf(entries, 'main').options.inject
    if (connector === undefined) throw new Error('main slot has no iframe connector')
    const openGarment = vi.fn<(projectId: string) => void>()
    const cleanup = connector().connectFrame(frame, () => undefined, () => undefined, () => undefined, () => undefined, openGarment)
    for (const projectId of ['drama-9f8e7d6c', '我的项目', '']) {
      for (const listener of parentListeners) {
        listener({
          source: iframeWindow,
          origin: 'https://host.test',
          data: { type: 'awbotdsh-media:open-garment', projectId },
        } as unknown as MessageEvent<unknown>)
      }
    }
    expect(openGarment.mock.calls.map((call: [string]) => call[0])).toEqual(['drama-9f8e7d6c', '我的项目', ''])
    cleanup()
  })

  it('右栏页面登记 media-garment，标题本地化并渲染 3D 服装设计空态', async () => {
    const { ctx, pages } = bench()
    await activate(ctx)
    const page = pages.find(item => item.kind === 'media-garment')
    expect(page).toBeDefined()
    expect(page?.title()).toBe(en['page.garment'])
    ctx.locale.setLocale('zh')
    expect(page?.title()).toBe(zh['page.garment'])
    expect(zh['page.garment']).toBe('3D 服装设计')
    expect(en['page.garment']).toBe('3D garment design')
    expect(typeof page?.render({ rootRef: () => {} })).toBe('object')
    // 右栏页面在没有项目时渲染 3D 服装设计的空态说明（静态渲染，不触网）。
    const { renderToStaticMarkup } = await import('react-dom/server')
    const html = renderToStaticMarkup(page?.render({ rootRef: () => {} }) as never)
    expect(html).toContain('3D 服装设计')
    expect(html).toContain('先在『影视画布』创建或选择项目，再打开 3D 服装设计。')
  })
})
