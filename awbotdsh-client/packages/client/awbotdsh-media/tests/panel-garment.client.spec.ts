// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')

interface GarmentState {
  projectId: string
  env: Record<string, unknown> | null
  envLoading: boolean
  envError: string
  busy: boolean
  styles: Array<Record<string, unknown>>
}

interface PanelState {
  view: string
  data: unknown
  message: { kind: string; text?: string; key?: string } | null
  garment: GarmentState
}

interface PanelRuntime {
  state: PanelState
  PROTOCOL: Record<string, string>
  render(): void
  refresh: () => void
  api: (path: string, body?: unknown) => Promise<unknown>
  requestGarmentEnv?: () => Promise<unknown>
  requestGarmentList?: () => Promise<unknown>
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
}

interface Booted {
  dp: PanelRuntime
  posted: Array<{ data: Record<string, unknown>; origin: string }>
  api: ReturnType<typeof vi.fn>
}

const READY_ENV = {
  checkedAt: '2026-12-23T00:00:00.000Z',
  engineReady: true,
  viewportReady: true,
  simulationReady: true,
  detail: '',
  ready: true,
}

const MISSING_ENV = {
  checkedAt: '2026-12-23T00:00:00.000Z',
  engineReady: false,
  viewportReady: false,
  simulationReady: false,
  detail: 'WebGL 不可用',
  ready: false,
}

const PARTIAL_ENV = {
  checkedAt: '2026-12-23T00:00:00.000Z',
  engineReady: true,
  viewportReady: false,
  simulationReady: true,
  detail: 'WebGL 不可用',
  ready: false,
}

function boot(handlers?: (path: string, body?: unknown) => unknown): Booted {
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
  const api = vi.fn(async (path: string, body?: unknown) => {
    if (handlers) return handlers(path, body)
    if (path.startsWith('/garment-env')) return READY_ENV
    if (path.startsWith('/garment-list')) return { garments: [] }
    return {}
  })
  dp.api = api
  runInNewContext(read('events.js'), sandbox)
  return { dp, posted, api }
}

function setProjects(dp: PanelRuntime): void {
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
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

function click(selector: string): void {
  const node = document.querySelector(selector) as HTMLElement | null
  if (!node) throw new Error('missing ' + selector)
  node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
}

function envRowStates(): string[] {
  return [...document.querySelectorAll('#garment-panel-env [data-env-state]')]
    .map(node => node.getAttribute('data-env-state') ?? '')
}

describe('3D 服装设计入口', () => {
  it('点击首页卡片进入入口页：自动选中第一个项目，请求运行环境与款式列表，展示能力清单与打开按钮', async () => {
    const { dp, api } = boot()
    setProjects(dp)
    click('[data-act="open-garment"]')
    await flush()

    expect(dp.state.view).toBe('garment')
    expect(dp.state.garment.projectId).toBe('p1')
    expect(api.mock.calls.some(call => call[0] === '/garment-env?id=p1')).toBe(true)
    expect(api.mock.calls.some(call => call[0] === '/garment-list?id=p1')).toBe(true)

    const text = document.body.textContent ?? ''
    expect(text).toContain('3D 服装设计')
    expect(text).toContain('版型设计')
    expect(text).toContain('布料模拟')
    expect(text).toContain('图片生成 3D')
    // 8 条能力清单（含图片生成 3D）。
    expect(document.querySelectorAll('.garment-capabilities li')).toHaveLength(8)
    expect(text).not.toContain('Style3D')
    expect(text).not.toContain('Style3DSimulator')
    // 没有「在画布中查看项目」按钮。
    expect(text).not.toContain('在画布中查看项目')
    expect(document.querySelector('[data-act="pro3d-open-canvas"]')).toBeNull()
    const open = document.querySelector('[data-act="open-stage-garment"]')
    expect(open).not.toBeNull()
    expect(open?.textContent).toBe('打开 3D 服装设计')
  })

  it('没有项目时显示空态与去新建项目，且不显示打开按钮', async () => {
    const { dp, api } = boot()
    dp.state.data = { projects: [], settings: {}, media: { available: false }, workspaceDir: '' }
    dp.state.view = 'home'
    dp.render()
    click('[data-act="open-garment"]')
    await flush()

    expect(dp.state.garment.projectId).toBe('')
    expect(document.querySelector('[data-act="open-stage-garment"]')).toBeNull()
    expect(document.querySelector('[data-act="garment-create"]')).toBeNull()
    const text = document.body.textContent ?? ''
    expect(text).toContain('还没有项目')
    expect(text).toContain('去新建项目')
    // 没有项目时不请求款式列表（环境仍用空 projectId 检测）。
    expect(api.mock.calls.some(call => String(call[0]).startsWith('/garment-list'))).toBe(false)
    expect(api.mock.calls.some(call => call[0] === '/garment-env?id=')).toBe(true)
  })

  it('点击打开按钮发出 openGarment 消息并带上当前项目', async () => {
    const { dp, posted } = boot()
    setProjects(dp)
    click('[data-act="open-garment"]')
    await flush()
    click('[data-act="open-stage-garment"]')

    const messages = posted.filter(message => message.data.type === dp.PROTOCOL.openGarment)
    expect(messages).toHaveLength(1)
    expect(messages[0]!.data).toEqual({ type: dp.PROTOCOL.openGarment, projectId: 'p1' })
    expect(messages[0]!.origin).toBe(window.location.origin)
    expect(dp.PROTOCOL.openGarment).toBe('awbotdsh-media:open-garment')
  })

  it('切换项目后更新选中项目并重新请求环境与款式列表', async () => {
    const { dp, api } = boot()
    setProjects(dp)
    click('[data-act="open-garment"]')
    await flush()

    const select = document.querySelector('[data-garment-project]') as HTMLSelectElement | null
    expect(select).not.toBeNull()
    expect(select!.value).toBe('p1')
    select!.value = 'p2'
    select!.dispatchEvent(new window.Event('change', { bubbles: true }))
    await flush()

    expect(dp.state.garment.projectId).toBe('p2')
    expect(api.mock.calls.some(call => call[0] === '/garment-env?id=p2')).toBe(true)
    expect(api.mock.calls.some(call => call[0] === '/garment-list?id=p2')).toBe(true)
    expect((document.querySelector('[data-garment-project]') as HTMLSelectElement).value).toBe('p2')
  })

  it('内置引擎全部就绪：三行均为就绪，显示就绪说明', async () => {
    const { dp } = boot(() => READY_ENV)
    setProjects(dp)
    click('[data-act="open-garment"]')
    await flush()

    expect(envRowStates()).toEqual(['ready', 'ready', 'ready'])
    const labels = [...document.querySelectorAll('#garment-panel-env .garment-env-label')].map(node => node.textContent)
    expect(labels).toEqual(['版型引擎（版型 / 缝合 / 面料）', '3D 试衣视口', '布料模拟'])
    const statuses = [...document.querySelectorAll('#garment-panel-env .garment-env-status')].map(node => node.textContent)
    expect(statuses).toEqual(['就绪', '就绪', '就绪'])
    expect(document.querySelector('[data-garment-env-ready]')).not.toBeNull()
    expect(document.querySelector('[data-garment-hint="engine"]')).toBeNull()
  })

  it('内置引擎全部不可用：三行均为不可用，并显示可操作提示', async () => {
    const { dp } = boot(() => MISSING_ENV)
    setProjects(dp)
    click('[data-act="open-garment"]')
    await flush()

    expect(envRowStates()).toEqual(['missing', 'missing', 'missing'])
    const statuses = [...document.querySelectorAll('#garment-panel-env .garment-env-status')].map(node => node.textContent)
    expect(statuses).toEqual(['不可用', '不可用', '不可用'])
    expect(document.querySelector('[data-garment-hint="engine"]')).not.toBeNull()
    expect(document.body.textContent ?? '').toContain('内置引擎有不可用项')
    expect(document.body.textContent ?? '').not.toContain('Style3D')
    expect(document.body.textContent ?? '').not.toContain('Unreal')
  })

  it('内置引擎部分就绪：只有不可用项显示不可用，并显示可操作提示', async () => {
    const { dp } = boot(() => PARTIAL_ENV)
    setProjects(dp)
    click('[data-act="open-garment"]')
    await flush()

    expect(envRowStates()).toEqual(['ready', 'missing', 'ready'])
    expect(document.querySelector('[data-garment-hint="engine"]')).not.toBeNull()
  })

  it('环境检测失败时保留服务端错误文本，重新检测会再次请求并恢复', async () => {
    let fail = true
    const { dp } = boot(() => {
      if (fail) throw new Error('宿主暂不可用')
      return READY_ENV
    })
    setProjects(dp)
    click('[data-act="open-garment"]')
    await flush()

    expect(dp.state.garment.envError).toBe('宿主暂不可用')
    expect(document.body.textContent ?? '').toContain('宿主暂不可用')
    expect(envRowStates()).toEqual([])

    fail = false
    click('[data-act="garment-env-refresh"]')
    await flush()
    expect(dp.state.garment.envError).toBe('')
    expect(envRowStates()).toEqual(['ready', 'ready', 'ready'])
  })

  it('「重新检测」再次查询内置引擎状态，且不再有去环境监测配置按钮', async () => {
    const { dp, api } = boot()
    setProjects(dp)
    click('[data-act="open-garment"]')
    await flush()
    const envCallsBefore = api.mock.calls.filter(call => String(call[0]).startsWith('/garment-env')).length

    click('[data-act="garment-env-refresh"]')
    await flush()
    const envCallsAfter = api.mock.calls.filter(call => String(call[0]).startsWith('/garment-env')).length
    expect(envCallsAfter).toBe(envCallsBefore + 1)

    expect(document.querySelector('[data-act="garment-env-settings"]')).toBeNull()
  })

  it('本项目已有款式：显示列表（标题 + 更新时间），空时显示空态引导', async () => {
    const { dp } = boot((path) => {
      if (path.startsWith('/garment-env')) return READY_ENV
      if (path.startsWith('/garment-list')) {
        return { garments: [{ id: 'g1', title: '连衣裙 A', updatedAt: '2026-12-23T08:30:00.000Z', artifactCount: 2 }] }
      }
      return {}
    })
    setProjects(dp)
    click('[data-act="open-garment"]')
    await flush()

    const text = document.body.textContent ?? ''
    expect(text).toContain('本项目已有款式')
    expect(text).toContain('连衣裙 A')
    expect(text).toContain('2026-12-23')
    expect(document.querySelector('[data-garment-id="g1"]')).not.toBeNull()
    expect(text).not.toContain('还没有款式，打开后可直接新建。')
  })

  it('本项目还没有款式时显示空态引导', async () => {
    const { dp } = boot()
    setProjects(dp)
    click('[data-act="open-garment"]')
    await flush()

    expect(document.body.textContent ?? '').toContain('还没有款式，打开后可直接新建。')
  })

  it('新建款式：调用 garment-create，成功后刷新款式列表，失败时在页面提示错误', async () => {
    let created: Array<Record<string, unknown>> = []
    let failCreate = false
    const { dp, api } = boot((path, body) => {
      if (path.startsWith('/garment-env')) return READY_ENV
      if (path.startsWith('/garment-list')) return { garments: created }
      if (path === '/garment-create') {
        if (failCreate) throw new Error('项目不存在')
        const payload = body as { projectId: string; title: string }
        const item = { id: 'g9', title: payload.title, updatedAt: '2026-12-23T09:00:00.000Z', artifactCount: 0 }
        created = [item]
        return { garment: item }
      }
      return {}
    })
    setProjects(dp)
    click('[data-act="open-garment"]')
    await flush()

    // 用 DP.prompt 的确认按钮提交款式名。
    click('[data-act="garment-create"]')
    const field = document.querySelector('#dp-prompt-modal .dp-prompt-input') as HTMLInputElement | null
    expect(field).not.toBeNull()
    field!.value = '新衬衫'
    const confirm = document.querySelector('#dp-prompt-modal .btn.primary') as HTMLButtonElement | null
    confirm!.click()
    await flush()

    expect(api.mock.calls.some(call => call[0] === '/garment-create' && JSON.stringify(call[1]) === JSON.stringify({ projectId: 'p1', title: '新衬衫' }))).toBe(true)
    expect(document.body.textContent ?? '').toContain('新衬衫')
    expect(dp.state.message?.kind).toBe('ok')

    // 失败路径：错误提示留在页面顶部，按钮复位可用。
    failCreate = true
    click('[data-act="garment-create"]')
    const field2 = document.querySelector('#dp-prompt-modal .dp-prompt-input') as HTMLInputElement | null
    field2!.value = '失败款式'
    const confirm2 = document.querySelector('#dp-prompt-modal .btn.primary') as HTMLButtonElement | null
    confirm2!.click()
    await flush()
    expect(dp.state.garment.busy).toBe(false)
    expect(dp.state.message?.kind).toBe('error')
    expect(document.body.textContent ?? '').toContain('项目不存在')
  })

  it('深链 ?view=garment：初始视图为 garment，加载数据后自动选中第一个项目并请求环境与列表', async () => {
    const { dp, api } = initForDeepLink('?view=garment')
    await flush()

    expect(dp.state.view).toBe('garment')
    expect(dp.state.garment.projectId).toBe('p1')
    expect(api.mock.calls.some(call => call[0] === '/garment-env?id=p1')).toBe(true)
    expect(api.mock.calls.some(call => call[0] === '/garment-list?id=p1')).toBe(true)
    expect(document.querySelector('[data-act="open-stage-garment"]')).not.toBeNull()
  })
})

/** 带自定义 location（深链查询串）装载面板脚本；/state 返回两个项目。 */
function initForDeepLink(search: string): { dp: PanelRuntime; api: ReturnType<typeof vi.fn> } {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const fakeLocation = {
    search,
    origin: window.location.origin,
    href: window.location.origin + '/' + search,
    pathname: '/',
    host: window.location.host,
    hostname: window.location.hostname,
    protocol: window.location.protocol,
    port: window.location.port,
    hash: '',
  }
  const runtimeWindow = {
    addEventListener() {},
    location: fakeLocation,
    parent: { postMessage() {} },
  } as unknown as PanelWindow
  const sandbox = {
    window: runtimeWindow,
    document,
    location: fakeLocation,
    localStorage: window.localStorage,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    console,
  }
  runInNewContext([read('locales.js'), read('core.js'), read('app.js')].join('\n;\n'), sandbox)
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  const api = vi.fn(async (path: string) => {
    if (path === '/state') {
      return {
        projects: [
          { id: 'p1', title: '项目一', episodes: [{ id: 'e1' }], beats: 3, sourceChars: 120 },
          { id: 'p2', title: '项目二', episodes: [], beats: 0, sourceChars: 0 },
        ],
        settings: {},
        media: { available: false },
        workspaceDir: '',
      }
    }
    if (path.startsWith('/garment-env')) return READY_ENV
    if (path.startsWith('/garment-list')) return { garments: [] }
    return {}
  })
  dp.api = api
  // events.js 装载时会调用 DP.refresh()，由 /state 返回项目并触发深链补齐。
  runInNewContext(read('events.js'), sandbox)
  return { dp, api }
}
