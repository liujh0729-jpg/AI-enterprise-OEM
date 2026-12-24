// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string) => readFileSync(resolve(panelDir, file), 'utf8')

/** 旧「岗位引导」只读写这个键；它现在必须完全失效。 */
const LEGACY_PERSONA_KEY = 'awbotdsh-media:persona.v1'

interface PanelState {
  data: unknown
  view: string
  currentId: string
  projectTab: string
  detail?: unknown
}

interface PanelRuntime {
  state: PanelState
  render(): void
  refresh: () => void
  api: (path: string, body?: unknown) => Promise<unknown>
  handleComfyOpenStatus(message: unknown): void
  handleComfyReadiness(ready: boolean): void
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
  CreationLocales?: { zh: Record<string, string>; en: Record<string, string> }
  DramaLocales?: { zh: Record<string, string>; en: Record<string, string> }
}

function boot(): { dp: PanelRuntime; runtimeWindow: PanelWindow; posted: unknown[] } {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const posted: unknown[] = []
  const runtimeWindow: PanelWindow = {
    addEventListener() {},
    location: window.location,
    parent: {
      postMessage(data: unknown, origin: string) {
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
  return { dp, runtimeWindow, posted }
}

function renderHome(dp: PanelRuntime): void {
  dp.state.data = { projects: [], settings: {}, tos: {}, assetChannel: {}, media: { available: false }, workspaceDir: '' }
  dp.state.view = 'home'
  dp.state.currentId = ''
  dp.render()
}

function cardActions(): string[] {
  return [...document.querySelectorAll('#app .feature-card [data-act]')]
    .map(node => node.getAttribute('data-act') ?? '')
}

describe('creation home without persona onboarding', () => {
  afterEach(() => {
    window.localStorage.clear()
  })

  it('首页没有岗位引导、工作方式徽章、下一步与切换入口', () => {
    const { dp } = boot()
    renderHome(dp)
    const text = document.body.textContent ?? ''

    expect(document.querySelectorAll('[data-act^="persona-"]')).toHaveLength(0)
    expect(document.querySelector('#persona-onboarding')).toBeNull()
    expect(document.querySelector('.persona-card')).toBeNull()
    expect(document.querySelector('[data-persona-option]')).toBeNull()
    // 「切换」不算 persona 专属文案：首页说明里本来就有「一页切换」这类正常用法。
    for (const copy of ['选择你的工作方式', '工作方式', '下一步', '立即开始']) {
      expect(text).not.toContain(copy)
    }
  })

  it('项目页顶部没有 persona chip，导入/导出/删除仍在', () => {
    const { dp } = boot()
    dp.state.data = {
      projects: [],
      settings: {},
      tos: {},
      assetChannel: {},
      media: { available: false },
      workspaceDir: '',
    }
    dp.state.view = 'home'
    dp.state.currentId = 'p1'
    dp.state.projectTab = 'tasks'
    dp.state.detail = {
      detail: {
        id: 'p1',
        title: '示例',
        sourceChars: 0,
        style: { aspectRatio: '9:16' },
        episodes: [],
        characters: [],
        scenes: [],
      },
      jobs: [],
    }
    dp.render()

    const top = document.querySelector('#app .project-top')
    expect(top).not.toBeNull()
    expect(document.querySelector('[data-persona-chip]')).toBeNull()
    expect(document.querySelector('[data-act^="persona-"]')).toBeNull()
    expect(top?.querySelector('[data-act="open-import"]')).not.toBeNull()
  })

  it('卡片顺序固定：两次渲染一致，且不被旧的 persona 存储影响', () => {
    const { dp } = boot()
    renderHome(dp)
    const first = cardActions()
    expect(first.length).toBeGreaterThan(0)

    dp.render()
    expect(cardActions()).toEqual(first)

    // 旧实现会把 persona 推荐的入口排到最前；选「广告」曾把 open-aipddcut-ai 提前。
    window.localStorage.setItem(LEGACY_PERSONA_KEY, JSON.stringify({ id: 'ads', at: 1, skipped: false }))
    dp.render()
    expect(cardActions()).toEqual(first)
  })

  it('中英文文案里不再保留 persona.* 键', () => {
    const { runtimeWindow } = boot()
    const locales = runtimeWindow.CreationLocales ?? runtimeWindow.DramaLocales
    expect(locales).toBeDefined()
    for (const locale of ['zh', 'en'] as const) {
      const stale = Object.keys(locales![locale]).filter(key => key.startsWith('persona.'))
      expect(stale).toEqual([])
    }
  })
})

describe('首页入口', () => {
  afterEach(() => {
    window.localStorage.clear()
  })

  it('「图像与音视频」与「专业服务」两区，各有标题、说明与卡片', () => {
    const { dp } = boot()
    renderHome(dp)

    const sections = [...document.querySelectorAll('#app .card-group')]
    expect(sections).toHaveLength(2)
    expect(sections.map(section => section.querySelector('.group-title')?.textContent)).toEqual(['图像与音视频', '专业服务'])
    for (const section of sections) {
      expect(section.querySelector('.group-head .muted')?.textContent?.trim()).not.toBe('')
      expect(section.querySelectorAll('.feature-card').length).toBeGreaterThan(0)
      // 标题是 section 的可访问名。
      const headingId = section.querySelector('.group-title')?.id
      expect(headingId).toBeTruthy()
      expect(section.getAttribute('aria-labelledby')).toBe(headingId)
    }

    // 板块标题本身也是按钮（折叠）；这里只看卡片里的动作。
    const mediaActs = [...sections[0]!.querySelectorAll('.feature-card [data-act]')].map(node => node.getAttribute('data-act'))
    expect(mediaActs).toEqual(['open-image-editor', 'open-tools', 'open-canvas', 'open-aipddcut-ai', 'open-pro3d', 'open-comfyui', 'open-comfy-market', 'open-compute-settings'])
    const professionalCard = [...sections[1]!.querySelectorAll('.feature-card [data-act]')].map(node => node.getAttribute('data-act'))
    expect(professionalCard).toEqual(['open-garment'])
  })

  it('首页展示「专业服务」板块与「3D 服装设计」卡片', () => {
    const { dp } = boot()
    renderHome(dp)

    const professional = [...document.querySelectorAll('#app .card-group')].find(section => section.getAttribute('data-group') === 'professional')
    expect(professional).toBeDefined()
    expect(professional!.querySelector('.group-title')?.textContent).toBe('专业服务')
    expect(professional!.querySelector('.group-head .muted')?.textContent).toContain('面向专业设计与生产场景')
    const card = professional!.querySelector('.feature-card')
    expect(card).not.toBeNull()
    expect(card!.querySelector('.tagline')?.textContent).toBe('PRO')
    expect(card!.querySelector('h3')?.textContent).toBe('3D 服装设计')
    expect(card!.querySelector('p')?.textContent).toContain('内置 3D 服装设计引擎')
    expect(card!.querySelector('[data-act="open-garment"]')).not.toBeNull()
  })

  it('ComfyUI 卡片：未安装设置时「启动」置灰，就绪后可用并展示进行中状态，设置发往共享算力', () => {
    const { dp, posted } = boot()
    const postedItems = posted as Array<{ data: { type?: string }; origin: string }>
    // 面板装载后立即询问宿主 ComfyUI 是否已安装/设置好。
    expect(postedItems).toContainEqual({ data: { type: 'awbotdsh-media:comfyui-probe' }, origin: window.location.origin })
    renderHome(dp)

    const initial = document.querySelector('#app [data-act="open-comfyui"]') as HTMLButtonElement
    expect(initial.textContent).toBe('启动')
    expect(initial.disabled).toBe(true)
    initial.click()
    // 置灰时点击不发打开消息。
    expect(postedItems.filter(post => post.data.type === 'awbotdsh-media:open-comfyui')).toHaveLength(0)

    const market = document.querySelector('#app [data-act="open-comfy-market"]') as HTMLButtonElement
    expect(market.textContent).toBe('工作流市场')
    market.click()
    expect(posted.at(-1)).toEqual({ data: { type: 'awbotdsh-media:open-comfy-market' }, origin: window.location.origin })

    const settings = document.querySelector('#app [data-act="open-compute-settings"]') as HTMLButtonElement
    expect(settings.textContent).toBe('设置')
    settings.click()
    expect(posted.at(-1)).toEqual({ data: { type: 'awbotdsh-media:open-compute-settings' }, origin: window.location.origin })

    dp.handleComfyReadiness(true)
    const ready = document.querySelector('#app [data-act="open-comfyui"]') as HTMLButtonElement
    expect(ready.disabled).toBe(false)
    expect(ready.textContent).toBe('启动')
    ready.click()
    expect(posted.at(-1)).toEqual({ data: { type: 'awbotdsh-media:open-comfyui' }, origin: window.location.origin })
    const opening = document.querySelector('#app [data-act="open-comfyui"]') as HTMLButtonElement
    expect(opening.disabled).toBe(true)
    expect(opening.textContent).toBe('正在打开 ComfyUI…')

    dp.handleComfyOpenStatus({ type: 'awbotdsh-media:comfyui-status', status: 'starting' })
    const starting = document.querySelector('#app [data-act="open-comfyui"]') as HTMLButtonElement
    expect(starting.disabled).toBe(true)
    expect(starting.textContent).toBe('正在启动 ComfyUI…')

    dp.handleComfyOpenStatus({ type: 'awbotdsh-media:comfyui-status', status: 'done' })
    const done = document.querySelector('#app [data-act="open-comfyui"]') as HTMLButtonElement
    expect(done.disabled).toBe(false)
    expect(done.textContent).toBe('启动')
  })

  it('ComfyUI 打开失败给出可操作提示并复位按钮', () => {
    const { dp } = boot()
    renderHome(dp)
    dp.handleComfyReadiness(true)
    ;(document.querySelector('#app [data-act="open-comfyui"]') as HTMLButtonElement).click()
    dp.handleComfyOpenStatus({ type: 'awbotdsh-media:comfyui-status', status: 'error', code: 'need-setup' })
    expect(document.body.textContent).toContain('尚未配置 ComfyUI 启动路径')
    const button = document.querySelector('#app [data-act="open-comfyui"]') as HTMLButtonElement
    expect(button.disabled).toBe(false)
    expect(button.textContent).toBe('启动')
  })

  it('不再有「自媒体运营」三张卡（已并入智慧生态 AI Word 编辑器）', () => {
    const { dp } = boot()
    renderHome(dp)

    const names = [...document.querySelectorAll('#app .feature-card h3')].map(node => node.textContent)
    for (const removed of ['多平台内容分发', '公众号长文创作', '社媒多平台帖文']) {
      expect(names).not.toContain(removed)
    }
    expect(document.querySelector('#app [data-act="open-selfmedia"]')).toBeNull()
    expect(document.body.textContent).not.toContain('自媒体运营')
    // 旧的 open-selfmedia 动作也不再切页或发消息。
    const button = document.createElement('button')
    button.setAttribute('data-act', 'open-selfmedia')
    button.setAttribute('data-tab', 'distribution')
    document.getElementById('app')!.appendChild(button)
    button.click()
    expect(dp.state.view).toBe('home')
  })

  it('中英文文案里不再保留 selfmedia.* 与自媒体卡片键', () => {
    const { runtimeWindow } = boot()
    const locales = runtimeWindow.CreationLocales ?? runtimeWindow.DramaLocales
    expect(locales).toBeDefined()
    for (const locale of ['zh', 'en'] as const) {
      const stale = Object.keys(locales![locale]).filter(key =>
        key.startsWith('selfmedia.') || key.startsWith('home.sectionSocial') || key.startsWith('home.distribution') || key.startsWith('home.wechat') || key.startsWith('home.social'))
      expect(stale).toEqual([])
    }
  })
})
