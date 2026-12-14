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
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
  CreationLocales?: { zh: Record<string, string>; en: Record<string, string> }
  DramaLocales?: { zh: Record<string, string>; en: Record<string, string> }
}

function boot(): { dp: PanelRuntime; runtimeWindow: PanelWindow } {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const runtimeWindow: PanelWindow = {
    addEventListener() {},
    parent: {
      postMessage() {},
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
  return { dp, runtimeWindow }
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
    for (const copy of ['选择你的工作方式', '工作方式', '下一步', '立即开始', '切换']) {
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

    // 旧实现会把 persona 推荐的入口排到最前；选「广告」曾把 open-vectcut-ai 提前。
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
