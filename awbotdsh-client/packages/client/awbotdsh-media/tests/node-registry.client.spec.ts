// @vitest-environment jsdom
/**
 * 画布节点插件注册框架的前端回归：
 * 注册合并（内置 9 节点顺序不变、扩展追加在后）、非法 id 拒绝、重复注册以最后为准、
 * 扩展 body / 字段 / 图标 / 文案接入、`node:<id>:<action>` 动作分派与异常降级，
 * 以及 nodes-index 按清单只插入安全的节点脚本。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInThisContext } from 'node:vm'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')

function load(file: string): void {
  runInThisContext(readFileSync(resolve(panelDir, file), 'utf8'))
}

interface NodeDef {
  id: string
  titleKey: string
  icon: string
  x: number
  y: number
  w: number
  h: number
  surface: string
}

interface PanelRuntime {
  state: Record<string, unknown> & {
    message?: { kind?: string; text?: string }
    configs: Record<string, Record<string, Record<string, unknown>>>
    detail: unknown
    beatContext?: Record<string, unknown>
  }
  api: (path: string, body?: unknown) => Promise<unknown>
  NODE_DEFS: NodeDef[]
  NODE_MAP: Record<string, NodeDef>
  ICONS: Record<string, string>
  NODE_BODIES: Record<string, ((project: unknown, def: NodeDef) => string) | null>
  NODE_FIELDS_EXT: Record<string, Array<{ key: string }>>
  NODE_ACTIONS: Record<string, Record<string, (button: HTMLElement, state: unknown) => unknown>>
  registerNode: (spec: unknown) => boolean
  t: (key: string, params?: Record<string, string>) => string
  renderCanvas: (project: unknown) => string
  setLocale: (locale: string) => void
}

function dp(): PanelRuntime {
  return (window as unknown as { DramaPanel: PanelRuntime }).DramaPanel
}

const BUILTIN_ORDER = ['upload', 'style', 'screenplay', 'script', 'storyboard', 'image', 'video', 'audio', 'compose']

beforeAll(() => {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer"></div><div id="cv-world"></div>'
  load('locales.js')
  load('core.js')
  load('canvas.js')
  load('nodes/beat-context.js')
  load('events.js')
})

describe('节点注册合并', () => {
  it('内置 9 节点顺序不变，镜头上下文节点追加在后', () => {
    const ids = dp().NODE_DEFS.map(def => def.id)
    expect(ids.slice(0, 9)).toEqual(BUILTIN_ORDER)
    expect(ids[9]).toBe('beat-context')
    expect(dp().NODE_MAP['beat-context']?.titleKey).toBe('node.beatContext')
    expect(dp().ICONS['beat-context']).toContain('<svg')
    expect(dp().t('node.beatContext')).toBe('镜头上下文')
  })

  it('英文文案合并进 DP.t，切回中文不受影响', () => {
    dp().setLocale('en')
    expect(dp().t('node.beatContext')).toBe('Shot context')
    dp().setLocale('zh')
    expect(dp().t('node.beatContext')).toBe('镜头上下文')
  })

  it('扩展节点的配置层字段可被订阅，且包含 Beat 的允许字段', () => {
    const keys = (dp().NODE_FIELDS_EXT['beat-context'] ?? []).map(field => field.key)
    expect(keys).toEqual([
      'episode', 'beat', 'title', 'scene', 'timeOfDay', 'durationSec',
      'characters', 'props', 'narration', 'dialogue', 'imagePrompt', 'videoPrompt',
    ])
  })

  it('非法 id 被拒绝且不影响内置节点；重复注册以最后一次为准', () => {
    const before = dp().NODE_DEFS.length
    expect(dp().registerNode({ def: { id: 'Bad Id' } })).toBe(false)
    expect(dp().registerNode({ def: { id: '../evil' } })).toBe(false)
    expect(dp().registerNode({})).toBe(false)
    expect(dp().NODE_DEFS.length).toBe(before)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(dp().registerNode({ def: { id: 'sample-node', titleKey: 'node.beatContext' }, body: () => '<b>one</b>' })).toBe(true)
      expect(dp().registerNode({ def: { id: 'sample-node', titleKey: 'node.beatContext' }, body: () => '<b>two</b>' })).toBe(true)
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
    expect(dp().NODE_DEFS.filter(def => def.id === 'sample-node').length).toBe(1)
    const body = dp().NODE_BODIES['sample-node']
    if (body === null || body === undefined) throw new Error('sample-node body is missing')
    expect(body({}, dp().NODE_MAP['sample-node']!)).toBe('<b>two</b>')
  })

  it('def.order 决定扩展节点之间的顺序，内置顺序仍在前', () => {
    dp().registerNode({ def: { id: 'order-late', titleKey: 'node.beatContext', order: 50 } })
    dp().registerNode({ def: { id: 'order-early', titleKey: 'node.beatContext', order: 5 } })
    const ids = dp().NODE_DEFS.map(def => def.id)
    expect(ids.indexOf('order-early')).toBeLessThan(ids.indexOf('order-late'))
    expect(ids.indexOf('order-early')).toBeGreaterThan(8)
  })

  it('新节点出现在「添加节点」列表里', () => {
    dp().api = vi.fn(async () => ({}))
    dp().state.addPanel = true
    const project = { id: 'p1', episodes: [], chapters: [], characters: [], scenes: [], props: [] }
    const html = dp().renderCanvas(project)
    expect(html).toContain('data-act="add-node" data-node="beat-context"')
    expect(html).toContain('镜头上下文')
  })
})

describe('镜头上下文节点的 body', () => {
  it('读到 beat 后展示集数、场景与台词，并提供读取/保存按钮', async () => {
    const runtime = dp()
    const project = {
      id: 'p1',
      episodes: [{ index: 1, title: '第一集', beats: [{ index: 1, title: 'Beat 1' }] }],
    }
    const context = {
      projectId: 'p1', episode: 1, beat: 1, episodeTitle: '第一集', title: '雨夜推门', scene: '旧茶馆',
      timeOfDay: '深夜', dialogue: [{ speaker: '林夏', text: '有人吗？' }], narration: '雨停了一瞬',
      imagePrompt: '茶馆', videoPrompt: '推门', durationSec: 5, characters: ['林夏'], props: ['油纸伞'],
      identityHints: ['林夏 · 主角'], updatedAt: '2026-01-01T00:00:00.000Z',
    }
    runtime.state.detail = { detail: project }
    runtime.state.configs = {}
    runtime.state.beatContext = { projectId: '', loadedFor: '', data: null, loading: false, saving: false, error: '', status: '' }
    runtime.api = vi.fn(async () => ({ beatContext: context }))

    const def = runtime.NODE_MAP['beat-context']!
    const body = runtime.NODE_BODIES['beat-context']
    if (body === null || body === undefined) throw new Error('beat-context body is missing')
    body(project, def)
    await new Promise(resolve => setTimeout(resolve, 0))
    const html = body(project, def)
    expect(html).toContain('E1 · Beat 1')
    expect(html).toContain('第一集 · 旧茶馆 · 深夜')
    expect(html).toContain('林夏：有人吗？')
    expect(html).toContain('data-act="node:beat-context:load"')
    expect(html).toContain('data-act="node:beat-context:save"')
    expect(runtime.state.configs['beat-context']?.['beat-context']?.title).toBe('雨夜推门')
  })

  it('没有项目时给可操作提示而不是抛错', () => {
    const runtime = dp()
    runtime.state.detail = null
    const body = runtime.NODE_BODIES['beat-context']
    if (body === null || body === undefined) throw new Error('beat-context body is missing')
    const html = body(null, runtime.NODE_MAP['beat-context']!)
    expect(html).toContain('先选择一个项目')
  })
})

describe('node: 动作分派', () => {
  function click(act: string): HTMLElement {
    const button = document.createElement('button')
    button.setAttribute('data-act', act)
    document.getElementById('app')!.appendChild(button)
    button.click()
    return button
  }

  it('按 nodeId/action 调用节点注册的处理函数', () => {
    const seen: string[] = []
    dp().registerNode({
      def: { id: 'click-node', titleKey: 'node.beatContext' },
      actions: {
        ping: (button: Element, state: unknown) => {
          seen.push(button.getAttribute('data-act') || '')
          expect(state).toBe(dp().state)
        },
      },
    })
    click('node:click-node:ping')
    expect(seen).toEqual(['node:click-node:ping'])
  })

  it('未知动作与处理函数抛错都转成可操作提示，不打断画布', async () => {
    dp().registerNode({
      def: { id: 'fail-node', titleKey: 'node.beatContext' },
      actions: {
        boom: () => { throw new Error('boom') },
        later: () => Promise.reject(new Error('later failed')),
      },
    })
    click('node:fail-node:nope')
    expect(dp().state.message?.text).toContain('没有操作')
    click('node:fail-node:boom')
    expect(dp().state.message?.text).toContain('boom')
    click('node:fail-node:later')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(dp().state.message?.text).toContain('later failed')
    click('node:missing-node:nope')
    expect(dp().state.message?.text).toContain('missing-node')
  })
})

describe('nodes-index 动态加载', () => {
  it('只按清单插入安全的节点脚本，非法文件名被丢弃', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      // 面板统一经 DP.requestJson 读响应文本，清单 mock 也按这个形状返回。
      text: async () => JSON.stringify({ files: ['beat-context.js', '../evil.js', 'readme.txt'] }),
    }))
    ;(window as unknown as { fetch: unknown }).fetch = fetchMock
    load('nodes-index.js')
    await new Promise(resolve => setTimeout(resolve, 0))
    const sources = Array.from(document.querySelectorAll('script[src^="/drama/nodes/"]'))
      .map(script => script.getAttribute('src'))
    expect(sources).toEqual(['/drama/nodes/beat-context.js'])
    expect(fetchMock).toHaveBeenCalledWith('/drama/nodes/manifest', expect.anything())
  })
})
