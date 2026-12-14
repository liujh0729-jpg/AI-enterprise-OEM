// @vitest-environment jsdom
/**
 * 生成参数在面板里显式可见、显式提交。
 *
 * - 画布「视频」节点：分辨率下拉永远有值（创作设置 videoResolution，默认 720p），
 *   不再出现“空 = 未设置”；已存配置优先。
 * - 「镜头」节点：视频生成请求体一定带 params.resolution（720p / 1080p）。
 * - 配置层：分辨率选项有可见默认，点击后写回 configs。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInThisContext } from 'node:vm'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')

function load(file: string): void {
  runInThisContext(readFileSync(resolve(panelDir, file), 'utf8'))
}

interface PanelRuntime {
  state: {
    detail?: unknown
    currentId?: string
    configs: Record<string, Record<string, Record<string, unknown>>>
    positions: Record<string, { x: number; y: number }>
    data?: { settings?: Record<string, unknown> } | null
    projectTab?: string
    selectedNode?: string
    shot?: Record<string, unknown>
  }
  api: (path: string, body?: unknown) => Promise<unknown>
  NODE_ACTIONS: Record<string, Record<string, () => unknown>>
  renderCanvas: (project: unknown) => string
  videoResolutionDefault: () => string
  storeNodeConfig: (nodeId: string, key: string, value: unknown) => unknown
  renderConfig: () => void
  configLayer: HTMLElement
  t: (key: string, params?: Record<string, string>) => string
}

function dp(): PanelRuntime {
  return (window as unknown as { DramaPanel: PanelRuntime }).DramaPanel
}

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

const PROJECT = {
  id: 'p1',
  stages: {},
  characters: [],
  scenes: [],
  props: [],
  episodes: [{
    index: 1,
    title: '第一集',
    stages: {},
    beats: [{ index: 1, title: 'Beat 1', imagePrompt: '画面', videoPrompt: '视频', durationSec: 5 }],
  }],
}

beforeAll(() => {
  document.body.innerHTML = '<div id="app"></div><div id="cv-world"></div><div id="config-layer" class="dp-config"></div>'
  load('locales.js')
  load('core.js')
  load('canvas.js')
  load('config.js')
  load('nodes/shot.js')
})

beforeEach(() => {
  const runtime = dp()
  runtime.state.detail = { detail: PROJECT }
  runtime.state.currentId = 'p1'
  runtime.state.configs = {}
  runtime.state.positions = { video: { x: 0, y: 0 } }
  runtime.state.data = { settings: { videoResolution: '720p' } }
  runtime.state.projectTab = 'canvas'
  delete runtime.state.shot
  runtime.api = vi.fn(async () => ({ ok: true }))
})

function videoResolutionSelect(): HTMLSelectElement {
  const html = dp().renderCanvas(PROJECT)
  document.body.innerHTML = '<div id="app">' + html + '</div>'
  const select = document.querySelector<HTMLSelectElement>('[data-node="video"] select[data-key="resolution"]')
  if (select === null) throw new Error('视频节点缺少分辨率下拉')
  return select
}

describe('画布视频节点：分辨率显式可见', () => {
  it('未配置时显示创作默认 720p，而不是空档', () => {
    expect(dp().videoResolutionDefault()).toBe('720p')
    const select = videoResolutionSelect()
    expect(Array.from(select.options).map(option => option.value)).toEqual(['720p', '1080p'])
    expect(select.value).toBe('720p')
  })

  it('创作设置 videoResolution=1080p 时显示 1080p', () => {
    dp().state.data = { settings: { videoResolution: '1080p' } }
    expect(videoResolutionSelect().value).toBe('1080p')
  })

  it('节点已存值优先于创作默认', () => {
    dp().state.data = { settings: { videoResolution: '1080p' } }
    dp().state.configs = { video: { video: { resolution: '720p' } } }
    expect(videoResolutionSelect().value).toBe('720p')
  })
})

describe('配置层：分辨率选项有可见默认', () => {
  it('视频节点未选时高亮创作默认，点击后写回 configs', () => {
    dp().state.selectedNode = 'video'
    dp().renderConfig()
    const layer = dp().configLayer
    const chips = Array.from(layer.querySelectorAll<HTMLElement>('.dp-choice[data-key="resolution"]'))
    expect(chips.map(chip => chip.dataset.value)).toEqual(['720p', '1080p'])
    expect(chips.filter(chip => chip.classList.contains('is-on')).map(chip => chip.dataset.value)).toEqual(['720p'])

    chips[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(dp().state.configs.video!.video!.resolution).toBe('1080p')
  })
})

describe('镜头节点：视频请求体带分辨率', () => {
  it('默认 720p，已选 1080p 时提交 1080p', async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = []
    dp().api = vi.fn(async (path: string, body?: unknown) => {
      calls.push({ path, body: (body || {}) as Record<string, unknown> })
      return { job: { id: 'job-1' } }
    })

    dp().NODE_ACTIONS.shot!.videos!()
    await flush()
    const first = calls.filter(call => call.path === '/media').pop()
    expect((first?.body.params as Record<string, unknown>).resolution).toBe('720p')

    dp().state.data = { settings: { videoResolution: '1080p' } }
    dp().state.configs = {}
    // 上一个任务仍在轮询时节点不重复提交；这里结束轮询只看下一次请求体。
    dp().state.shot!.polling = false
    dp().state.shot!.job = null
    dp().NODE_ACTIONS.shot!.videos!()
    await flush()
    const second = calls.filter(call => call.path === '/media').pop()
    expect((second?.body.params as Record<string, unknown>).resolution).toBe('1080p')
  })

  it('首帧请求不带视频分辨率', async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = []
    dp().api = vi.fn(async (path: string, body?: unknown) => {
      calls.push({ path, body: (body || {}) as Record<string, unknown> })
      return { job: { id: 'job-2' } }
    })

    dp().NODE_ACTIONS.shot!.frames!()
    await flush()
    const body = calls.filter(call => call.path === '/media').pop()?.body
    expect(body?.kind).toBe('frames')
    expect((body?.params as Record<string, unknown> | undefined)?.resolution).toBeUndefined()
  })
})
