// @vitest-environment jsdom
/**
 * 画布「制作帮助」与主链命名回归：
 * - 画布右上角停靠区在任务右边提供「制作帮助」按钮，点击打开分步指引；
 * - 指引列出 10 步，并按项目当前数据标记完成状态；
 * - 非画布页签不显示制作帮助按钮；
 * - 节点命名统一：分集故事（规划分集 / 生成全部故事）→ 分镜脚本（生成全部分镜）→ 分镜板。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')

interface PanelState {
  currentId: string
  view: string
  projectTab: string
  data: unknown
  detail: unknown
  guideOpen: boolean
  positions: Record<string, { x: number; y: number }>
}

interface PanelRuntime {
  state: PanelState
  render(): void
  api: (path: string, body?: unknown) => Promise<unknown>
}

let panelWindow: { DramaPanel?: PanelRuntime }

function dp(): PanelRuntime {
  if (panelWindow.DramaPanel === undefined) throw new Error('panel scripts did not install DramaPanel')
  return panelWindow.DramaPanel
}

interface PanelWindowLike {
  DramaPanel?: PanelRuntime
  addEventListener(): void
  location: Location
  parent: { postMessage(): void }
  localStorage: Storage
}

function boot(): void {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const runtimeWindow: PanelWindowLike = {
    addEventListener() {},
    location: window.location,
    parent: { postMessage() {} },
    localStorage: window.localStorage,
  }
  panelWindow = runtimeWindow
  runInNewContext(
    ['locales.js', 'core.js', 'canvas.js', 'app.js', 'events.js'].map(read).join('\n;\n'),
    {
      window: runtimeWindow,
      document,
      location: window.location,
      localStorage: window.localStorage,
      navigator: window.navigator,
      fetch: vi.fn(async () => ({ ok: true, status: 200, text: async () => '{}' })),
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      setInterval: () => 0,
      clearInterval: () => undefined,
      console,
    },
  )
}

function emptyProject(): Record<string, unknown> {
  return {
    id: 'p1',
    title: '测试项目',
    sourceChars: 0,
    stages: {},
    style: { aspectRatio: '9:16', targetEpisodes: 1, targetBeats: 4, genre: '' },
    bible: null,
    chapters: [],
    characters: [],
    scenes: [],
    props: [],
    episodes: [],
  }
}

function readyProject(): Record<string, unknown> {
  return {
    ...emptyProject(),
    sourceChars: 1200,
    bible: { title: '逆袭', genre: '都市', logline: '一句话' },
    characters: [{ id: 'c1', name: '阿青', portraitFile: 'characters/aqing.png' }],
    scenes: [{ id: 's1', name: '雨巷', imageFile: 'scenes/alley.png' }],
    props: [{ name: '伞' }],
    episodes: [{
      index: 1,
      title: '第一集',
      story: '故事稿',
      finalFile: 'finals/ep1.mp4',
      beats: [{
        beatId: 'b1',
        index: 1,
        title: '镜头 1',
        scene: '雨巷',
        imagePrompt: '首帧提示词',
        videoPrompt: '视频提示词',
        frameFile: 'ep001/frames/1.png',
        videoFile: 'ep001/videos/1.mp4',
        audioFile: 'ep001/audio/1.mp3',
      }],
    }],
  }
}

function mountProject(project: Record<string, unknown>, jobs: unknown[] = []): void {
  const runtime = dp()
  runtime.state.currentId = 'p1'
  runtime.state.view = 'home'
  runtime.state.projectTab = 'canvas'
  runtime.state.data = { settings: {}, projects: [] }
  runtime.state.detail = { detail: project, jobs }
  runtime.api = vi.fn(async () => ({}))
  runtime.render()
}

beforeAll(() => {
  boot()
})

beforeEach(() => {
  dp().state.guideOpen = false
  dp().state.positions = {}
})

describe('画布制作帮助', () => {
  it('画布右上角显示「制作帮助」按钮，点击打开 10 步指引并可关闭', () => {
    mountProject(emptyProject())
    const toggle = document.querySelector('.project-dock [data-act="toggle-guide"]') as HTMLButtonElement
    expect(toggle).not.toBeNull()
    expect(toggle.textContent).toBe('制作帮助')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.getElementById('cv-guide')).toBeNull()

    toggle.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(dp().state.guideOpen).toBe(true)
    const guide = document.getElementById('cv-guide')
    expect(guide).not.toBeNull()
    expect(guide?.textContent).toContain('短剧制作流程')
    expect(guide?.querySelectorAll('[data-guide-step]')).toHaveLength(10)
    expect(guide?.querySelector('[data-guide-step="1"]')?.getAttribute('data-guide-done')).toBe('false')

    const close = guide?.querySelector('.cv-guide-close') as HTMLElement
    close.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(dp().state.guideOpen).toBe(false)
    expect(document.getElementById('cv-guide')).toBeNull()
  })

  it('运行中任务在左，「制作帮助」按钮在任务右边；就绪数据的步骤标记为已完成', () => {
    mountProject(readyProject(), [{ id: 'j1', type: '分镜生成', status: 'running', progress: { done: 1, total: 2, label: '生成分镜' } }])
    const row = document.querySelector('.project-dock-row')!
    const children = Array.from(row.children)
    expect(children[0]?.classList.contains('cv-job')).toBe(true)
    expect(children[1]?.getAttribute('data-act')).toBe('toggle-guide')

    ;(children[1] as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    // 帮助面板在停靠区里排在任务行下方，不遮挡任务浮窗。
    const dockChildren = Array.from(document.querySelector('.project-dock')!.children)
    expect(dockChildren[0]?.classList.contains('project-dock-row')).toBe(true)
    expect(dockChildren[1]?.id).toBe('cv-guide')
    const done = Array.from(document.querySelectorAll('#cv-guide [data-guide-step]'))
      .map(node => node.getAttribute('data-guide-done'))
    expect(done).toEqual(['true', 'true', 'true', 'true', 'true', 'true', 'true', 'true', 'true', 'true'])
  })

  it('非画布页签不显示制作帮助按钮与面板，任务浮窗仍保留', () => {
    const runtime = dp()
    runtime.state.guideOpen = true
    runtime.state.projectTab = 'canvas'
    runtime.state.currentId = 'p1'
    runtime.state.view = 'home'
    runtime.state.data = { settings: {}, projects: [] }
    runtime.state.detail = {
      detail: emptyProject(),
      jobs: [{ id: 'j1', type: '故事生成', status: 'running', progress: { done: 0, total: 1, label: '生成故事' } }],
    }
    runtime.state.projectTab = 'episodes'
    runtime.api = vi.fn(async () => ({}))
    runtime.render()
    expect(document.querySelector('.project-dock [data-act="toggle-guide"]')).toBeNull()
    expect(document.getElementById('cv-guide')).toBeNull()
    expect(document.querySelector('.project-dock .cv-job')).not.toBeNull()
  })
})

describe('画布主链命名', () => {
  it('节点标题与按钮统一：分集故事 → 分镜脚本 → 分镜板', () => {
    const runtime = dp()
    runtime.state.positions = { screenplay: { x: 0, y: 0 }, script: { x: 500, y: 0 }, storyboard: { x: 1000, y: 0 } }
    mountProject(emptyProject())
    const titles = Array.from(document.querySelectorAll('.cv-node .cv-node-head .title')).map(node => node.textContent)
    expect(titles).toEqual(['分集故事', '分镜脚本', '分镜板'])

    const screenplay = document.querySelector('[data-node="screenplay"]')!
    expect(screenplay.textContent).toContain('规划分集')
    expect(screenplay.textContent).toContain('生成全部故事')

    const script = document.querySelector('[data-node="script"]')!
    expect(script.textContent).toContain('生成全部分镜')
    expect(script.textContent).not.toContain('生成全部剧本')
    expect(script.textContent).toContain('已出分镜 0/')
    expect(script.textContent).toContain('还没有分集：先在「分集故事」节点规划分集。')

    // 有分集但没有分镜时，提示点「生成全部分镜」。
    mountProject({
      ...emptyProject(),
      episodes: [{ index: 1, title: '第一集', story: '故事稿', beats: [] }],
    })
    const withEpisode = document.querySelector('[data-node="script"]')!
    expect(withEpisode.textContent).toContain('还没有分镜：点「生成全部分镜」。')
  })
})
