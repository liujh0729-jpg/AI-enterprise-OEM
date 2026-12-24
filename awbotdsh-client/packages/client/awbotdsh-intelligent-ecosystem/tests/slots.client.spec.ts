// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'

// AI 处理面的 /client 导出是浏览器 bundle（依赖宿主模块表），单测只关心槽位登记，
// 因此替身给出同形的 framePage 与按钮状态面。
vi.mock('@aipdd/dsh-awbotdsh-api-link/client', () => ({
  framePage: (spec: { kind: string; src: string; title: string }) => ({
    kind: spec.kind,
    title: spec.title,
    render: () => null,
  }),
}))

const { apply } = await import('../src/client/index.ts')

// 与宿主 api.ts 的 ECOSYSTEM_PANEL_IDS 对齐；client 测试不跨平面 import host 源。
const WORLD_PANEL_ID = 'awbotdsh-intelligent-ecosystem-world'
const APP_CENTER_PANEL_ID = 'awbotdsh-intelligent-ecosystem-appcenter'

interface Registered {
  name: string
  id?: string
  key?: string
}

function fakeCtx (registrations: Registered[]): unknown {
  return {
    effect: (fn: () => unknown) => { fn() },
    on: () => () => {},
    get: () => undefined,
    logger: { warn: () => {} },
    layout: { selectPanel: () => {} },
    aiSurface: {
      registerPage: () => () => {},
      framePage: (spec: { kind: string }) => ({ kind: spec.kind, title: () => '', render: () => null }),
      button: () => ({
        active: () => false,
        enabled: true,
        open: () => {},
        close: () => {},
        t: (key: string) => key,
      }),
    },
    locale: {
      register: vi.fn(),
      bind: () => (key: string) => key,
      subscribe: () => () => {},
      getLocale: () => ({ active: 'zh' }),
    },
    slots: {
      inject: (_name: string, fn: () => void) => { fn() },
      register: (spec: Registered) => {
        registrations.push(spec)
        return () => {}
      },
    },
  }
}

describe('insight client entry', () => {
  it('registers the workbench, sidebar and settings slots with locale bindings', () => {
    const registrations: Registered[] = []
    apply(fakeCtx(registrations) as never)
    const names = registrations.map(item => item.name)
    expect(names).toContain('main')
    expect(names).toContain('sidebar.panellist')
    // 知识库与 P2P 设置收进基础设置卡片；数字分身已下线，不再占用设置卡片或输入行。
    expect(registrations.find(item => item.id === 'awbotdsh-knowledge')).toMatchObject({ name: 'settings.app.general', order: 4 })
    expect(registrations.find(item => item.id === 'awbotdsh-intelligent-work-p2p')).toMatchObject({ name: 'settings.app.general', order: 5 })
    expect(registrations.some(item => item.id === 'awbotdsh-persona')).toBe(false)
    expect(registrations.find(item => item.name === 'main')?.key).toBe('awbotdsh-intelligent-work')
  })

  it('keeps the merged marketing workbench reachable from the sidebar', () => {
    const registrations: Registered[] = []
    apply(fakeCtx(registrations) as never)
    const panels = registrations.filter(item => item.id === 'awbotdsh-intelligent-work-marketing' || item.key === 'awbotdsh-intelligent-work-marketing')
    // 应用设置只留基础设置卡片；营销工具没有独立设置入口，出口在智慧工作里。
    expect(panels.map(item => item.name).sort()).toEqual(['main', 'sidebar.panellist'])
  })

  it('keeps the world settings out of the host application settings: they live in the world shell', () => {
    const registrations: Registered[] = []
    apply(fakeCtx(registrations) as never)
    // 主题、开放上线与备份恢复都在小世界自己的导航壳里，不再占宿主的应用设置卡片；
    // 飞书设置是有独立后端的应用卡片，保留在 settings.app.application。
    const settings = registrations.filter(item => item.name === 'settings.app.application')
    expect(settings.map(item => item.id)).toEqual(['awbotdsh-intelligent-work-feishu'])
    expect(settings.some(item => String(item.id).includes('world'))).toBe(false)
    const world = registrations.filter(item => item.id === WORLD_PANEL_ID || item.key === WORLD_PANEL_ID)
    expect(world.map(item => item.name).sort()).toEqual(['main', 'sidebar.panellist'])
  })

  it('gives the daily workbench its own sidebar panel', () => {
    const registrations: Registered[] = []
    apply(fakeCtx(registrations) as never)
    const panels = registrations.filter(item => item.id === 'awbotdsh-intelligent-work-daily' || item.key === 'awbotdsh-intelligent-work-daily')
    expect(panels.map(item => item.name).sort()).toEqual(['main', 'sidebar.panellist'])
    // 日常工作只挂左侧菜单，不再挤进智慧工作的设置页。
    expect(panels.some(item => item.name === 'settings.app.application')).toBe(false)
  })

  it('keeps the app center out of the host sidebar: it is a section of the world shell', () => {
    const registrations: Registered[] = []
    apply(fakeCtx(registrations) as never)
    const appCenter = APP_CENTER_PANEL_ID
    // 应用中心并入小世界左侧导航，不再占用宿主的侧栏入口或独立主面板。
    expect(registrations.some(item => item.name === 'sidebar.panellist' && item.id === appCenter)).toBe(false)
    expect(registrations.some(item => item.name === 'main' && item.key === appCenter)).toBe(false)
    // 宿主面板表里保留 world：世界仍是一个真正的 main / sidebar.panellist 入口。
    expect(registrations.some(item => item.name === 'main' && item.key === WORLD_PANEL_ID)).toBe(true)
  })

  it('keeps registry this binding when registering document previews and AI coding tab', () => {
    const registrations: Registered[] = []
    const ctx = fakeCtx(registrations) as { get: (name: string) => unknown }
    // 两个 registry 的 register 都是依赖 this 的方法：被拆出来直接调用会抛 TypeError
    // （Cannot read properties of undefined (reading 'registered')），导致客户端插件同步失败。
    const previewRegistry = {
      registered: new Map<string, unknown>(),
      register(this: { registered: Map<string, unknown> }, definition: Record<string, unknown>): () => void {
        if (this.registered.has(String(definition.id))) throw new Error('duplicate preview')
        this.registered.set(String(definition.id), definition)
        return () => { this.registered.delete(String(definition.id)) }
      },
    }
    const tabRegistry = {
      ids: new Set<string>(),
      register(this: { ids: Set<string> }, definition: Record<string, unknown>): () => void {
        if (this.ids.has(String(definition.id))) throw new Error('duplicate tab')
        this.ids.add(String(definition.id))
        return () => { this.ids.delete(String(definition.id)) }
      },
    }
    ctx.get = (name: string) => (
      name === 'documentPreviews' ? previewRegistry : name === 'sidebarRightTabs' ? tabRegistry : undefined
    )
    expect(() => { apply(ctx as never) }).not.toThrow()
    expect(previewRegistry.registered.has('awbotdsh-intelligent-ecosystem/documents')).toBe(true)
    expect(tabRegistry.ids.has('awbotdsh-intelligent-work-ai-coding')).toBe(true)
  })

  it('switches from the marketing settings to the data collection page when the panel asks', () => {
    const registrations: Array<Registered & { inject?: () => { connectFrame: (frame: HTMLIFrameElement) => () => void } }> = []
    const selectPanel = vi.fn()
    const ctx = fakeCtx(registrations) as { layout: { selectPanel: typeof selectPanel } }
    ctx.layout.selectPanel = selectPanel
    apply(ctx as never)
    const mainSpec = registrations.find(item => item.name === 'main' && item.key === 'awbotdsh-intelligent-work')
    const marketingSpec = registrations.find(item => item.name === 'main' && item.key === 'awbotdsh-intelligent-work-marketing')
    if (!mainSpec?.inject || !marketingSpec?.inject) throw new Error('main slot inject missing')
    const mainFrame = document.createElement('iframe')
    const marketingFrame = document.createElement('iframe')
    document.body.appendChild(mainFrame)
    document.body.appendChild(marketingFrame)
    const disposeMain = mainSpec.inject().connectFrame(mainFrame)
    const disposeMarketing = marketingSpec.inject().connectFrame(marketingFrame)

    // 营销面板「新媒体矩阵运营 → 系统设置 → 采集设置」发消息给宿主：切到智慧分析主面板。
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'awbotdsh-intelligent-work:open-collection' },
      origin: window.location.origin,
      source: marketingFrame.contentWindow,
    }))
    expect(selectPanel).toHaveBeenCalledWith('awbotdsh-intelligent-work')

    // 主面板重新挂载并发 ready 后，宿主投递待打开的视图（数据采集）。
    const posted: unknown[] = []
    const originalPostMessage = mainFrame.contentWindow!.postMessage.bind(mainFrame.contentWindow)
    mainFrame.contentWindow!.postMessage = ((message: unknown) => { posted.push(message) }) as never
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'awbotdsh-intelligent-work:ready' },
      origin: window.location.origin,
      source: mainFrame.contentWindow,
    }))
    expect(posted).toContainEqual({ type: 'awbotdsh-intelligent-work:open-view', view: 'collect', tab: 'settings' })
    mainFrame.contentWindow!.postMessage = originalPostMessage
    disposeMain()
    disposeMarketing()
    mainFrame.remove()
    marketingFrame.remove()
  })
})
