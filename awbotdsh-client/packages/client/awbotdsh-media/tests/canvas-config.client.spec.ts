// @vitest-environment jsdom
/**
 * 画布节点参数配置层的行为回归。
 *
 * 面板脚本按真实加载方式（locales → core → config）注入同一个 window：
 * 之前测试直接塞了一个假 DP 和假容器，恰好绕过了两处真实缺陷——
 *  ① config.js 读的是 window.DP，而面板挂的是 window.DramaPanel；
 *  ② core.js 把 DP.configLayer 置回 null，配置层永远拿不到容器。
 * 因此这里不再自造 DP，而是验证真实装配后的行为：
 *  ① 输入过程中 DOM 不重建（焦点不丢）；② 参数全部展开，模型字段是下拉；
 *  ③ 只有节点或字段集合变了才重建；④ 改动落盘到 /configs。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const source = ['locales.js', 'core.js', 'config.js']
  .map(file => readFileSync(resolve(panelDir, file), 'utf8'))
  .join('\n;\n')

type PanelApi = (path: string, body?: unknown) => Promise<unknown>

/** One node's saved field values, keyed by field id. */
type NodeConfig = Record<string, string | number | Array<Record<string, string>>>
/** Saved values for every node, keyed by node id. */
type NodeConfigs = Record<string, Record<string, NodeConfig>>

interface CanvasState {
  currentId: string
  selectedNode: string
  configs: NodeConfigs
  mediaModels: { media?: { groups?: Record<string, Array<{ id: string }>> } } | null
  mediaModelsAt: number
}

/** The subset of the panel runtime this spec drives. */
interface PanelRuntime {
  api: PanelApi
  state: CanvasState
  configLayer: HTMLElement
  registerNode(spec: unknown): boolean
  renderConfig(): void
  openAssetLibrary(nodeId?: string): void
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
  innerWidth?: number
  addEventListener(type: string, listener: (event: MessageEvent) => void): void
  parent: { postMessage(data: unknown, origin: string): void }
  location: Location
}

type Harness = { dp: PanelRuntime; api: Mock<PanelApi> }

function boot(options: { configs?: NodeConfigs; width?: number } = {}): Harness {
  document.body.innerHTML = '<div id="app"></div><div id="cv-world"></div><div id="config-layer" class="dp-config"></div>'
  const api = vi.fn<PanelApi>(async () => ({ ok: true }))
  const runtimeWindow: PanelWindow = {
    innerWidth: options.width ?? 1024,
    addEventListener() {},
    parent: { postMessage() {} },
    location: window.location,
  }
  runInNewContext(source, {
    window: runtimeWindow,
    document,
    location: window.location,
    setTimeout,
    clearTimeout,
  })
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  dp.api = api
  dp.state.currentId = 'p1'
  dp.state.selectedNode = 'video'
  dp.state.configs = options.configs ?? {}
  return { dp, api }
}

const chipsOf = (layer: HTMLElement, key: string): HTMLElement[] =>
  Array.from(layer.querySelectorAll<HTMLElement>(`.dp-choice[data-key="${key}"]`))

describe('画布配置层', () => {
  it('真实装配后拿到容器，选中视频节点展开全部参数，模型是下拉', () => {
    const { dp } = boot()
    expect(dp.configLayer).toBe(document.getElementById('config-layer'))
    dp.renderConfig()
    const layer = dp.configLayer
    expect(layer.classList.contains('is-on')).toBe(true)
    expect(layer.querySelectorAll('.dp-field').length).toBe(6)
    const selects = layer.querySelectorAll('select')
    expect(selects.length).toBe(1)
    expect((selects[0] as HTMLSelectElement).dataset.key).toBe('videoModel')
    const text = layer.textContent
    expect(text).toContain('提示词')
    expect(text).toContain('分辨率')
    expect(text).toContain('画面比例')
    expect(text).toContain('时长（秒）')
    expect(text).toContain('超清增强')
    expect(chipsOf(layer, 'resolution').map(chip => chip.dataset.value)).toEqual(['720p', '1080p'])
    expect(chipsOf(layer, 'superResolution').map(chip => chip.dataset.value)).toEqual(['', 'on'])
    expect(chipsOf(layer, 'ratio').map(chip => chip.dataset.value)).toEqual(['16:9', '9:16', '1:1', '4:3', '3:4'])
  })

  it('模型目录到达后下拉填入选项，并保留目录外的历史值', () => {
    const { dp } = boot({ configs: { video: { video: { videoModel: 'ap-legacy' } } } })
    dp.state.mediaModels = {
      media: { groups: { image: [{ id: 'ap-seedream-5.0-pro' }], video: [{ id: 'ap-minimax-h3' }, { id: 'ap-seedance-1.0' }] } },
    }
    dp.state.mediaModelsAt = Date.now()
    dp.renderConfig()
    const select = dp.configLayer.querySelector('[data-key="videoModel"]') as HTMLSelectElement
    expect(Array.from(select.options).map(option => option.value)).toEqual(['', 'ap-minimax-h3', 'ap-seedance-1.0', 'ap-legacy'])
    expect(select.value).toBe('ap-legacy')
    select.value = 'ap-seedance-1.0'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    expect(dp.state.configs.video!.video!.videoModel).toBe('ap-seedance-1.0')
  })

  it('没有模型目录时下拉只有「跟随设置」占位，不报错', () => {
    const { dp } = boot()
    dp.renderConfig()
    const select = dp.configLayer.querySelector('[data-key="videoModel"]') as HTMLSelectElement
    expect(select.options.length).toBe(1)
    expect(select.options[0]!.value).toBe('')
    expect(select.options[0]!.textContent).toBe('未选择（跟随设置）')
    expect(dp.configLayer.querySelector('.dp-field-videoModel')).not.toBeNull()
  })

  it('已存配置回填到对应控件', () => {
    const { dp } = boot({ configs: { video: { video: { durationSec: 5, resolution: '1080p' } } } })
    dp.renderConfig()
    expect((dp.configLayer.querySelector('[data-key="durationSec"]') as HTMLInputElement).value).toBe('5')
    const on = chipsOf(dp.configLayer, 'resolution').filter(chip => chip.classList.contains('is-on'))
    expect(on.map(chip => chip.dataset.value)).toEqual(['1080p'])
  })

  it('输入时 DOM 不重建：同一元素与焦点都保住', () => {
    const { dp } = boot()
    dp.renderConfig()
    const prompt = dp.configLayer.querySelector('[data-key="prompt"]') as HTMLTextAreaElement
    prompt.focus()
    prompt.value = '春天的茶园'
    prompt.dispatchEvent(new Event('input', { bubbles: true }))
    dp.renderConfig()
    expect(dp.configLayer.querySelector('[data-key="prompt"]')).toBe(prompt)
    expect(document.activeElement).toBe(prompt)
    expect(prompt.value).toBe('春天的茶园')
  })

  it('改动写入 configs 并去抖保存到 /configs，而不是只存坐标', async () => {
    vi.useFakeTimers()
    try {
      const { dp, api } = boot()
      dp.renderConfig()
      const prompt = dp.configLayer.querySelector('[data-key="prompt"]') as HTMLTextAreaElement
      prompt.value = '海边日落'
      prompt.dispatchEvent(new Event('input', { bubbles: true }))
      expect(dp.state.configs.video!.video!.prompt).toBe('海边日落')
      api.mockClear()
      vi.advanceTimersByTime(500)
      await Promise.resolve()
      const saved = api.mock.calls.filter(call => call[0] === '/configs')
      expect(saved.length).toBe(1)
      expect(saved[0]?.[1]).toMatchObject({
        projectId: 'p1',
        configs: { video: { video: { prompt: '海边日落' } } },
      })
      expect(api.mock.calls.filter(call => call[0] === '/canvas').length).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('选项点击写回对应键并互斥高亮', () => {
    const { dp } = boot()
    dp.renderConfig()
    const [, high] = chipsOf(dp.configLayer, 'resolution')
    high!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(dp.state.configs.video!.video!.resolution).toBe('1080p')
    expect(high!.classList.contains('is-on')).toBe(true)
    expect(chipsOf(dp.configLayer, 'resolution')[0]!.classList.contains('is-on')).toBe(false)
  })

  it('剧本节点不出配置层；图片节点出提示词、模型、比例与尺寸', () => {
    const { dp } = boot()
    dp.renderConfig()
    expect(dp.configLayer.classList.contains('is-on')).toBe(true)
    dp.state.selectedNode = 'script'
    dp.renderConfig()
    expect(dp.configLayer.classList.contains('is-on')).toBe(false)
    expect(dp.configLayer.innerHTML).toBe('')
    dp.state.selectedNode = 'image'
    dp.renderConfig()
    expect(dp.configLayer.classList.contains('is-on')).toBe(true)
    const keys = Array.from(dp.configLayer.querySelectorAll('.dp-field-input')).map(node => (node as HTMLElement).dataset.key)
    expect(keys).toEqual(['prompt', 'imageModel', 'size'])
    expect((dp.configLayer.querySelector('[data-key="imageModel"]') as HTMLSelectElement).tagName).toBe('SELECT')
    expect(chipsOf(dp.configLayer, 'ratio').length).toBe(5)
    expect(dp.configLayer.querySelector('[data-key="size"]')?.getAttribute('placeholder')).toBe('宽 x 高，例如 1024x1024')
  })

  it('字段表内置：渲染不请求工具箱目录', () => {
    const { dp, api } = boot()
    dp.renderConfig()
    // Only the media catalog is loaded for model fields, never the toolbox catalog.
    expect(api.mock.calls.map(call => call[0])).toEqual(['/media-models'])
  })

  it('关闭按钮收起配置层并取消选中', () => {
    const { dp } = boot()
    dp.renderConfig()
    const close = dp.configLayer.querySelector('[data-close]') as HTMLElement
    close.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(dp.state.selectedNode).toBe('')
    expect(dp.configLayer.classList.contains('is-on')).toBe(false)
  })

  it('生成按钮只按节点的 generate 声明渲染，kind 取声明本身', () => {
    const { dp } = boot()
    const kinds: Record<string, string | undefined> = {}
    for (const id of ['image', 'video', 'audio']) {
      dp.state.selectedNode = id
      dp.renderConfig()
      kinds[id] = (dp.configLayer.querySelector('.dp-generate') as HTMLElement).dataset.kind
    }
    expect(kinds).toEqual({ image: 'portraits', video: 'videos', audio: 'audio' })
    // 多 kind 的节点给出切换行：图像节点可在定妆 / 场景 / 首帧间切换。
    dp.state.selectedNode = 'image'
    dp.renderConfig()
    expect(Array.from(dp.configLayer.querySelectorAll('.dp-target')).map(node => (node as HTMLElement).dataset.target))
      .toEqual(['portraits', 'scenes', 'frames'])
    expect(dp.configLayer.querySelectorAll('.dp-target.is-on')[0]?.getAttribute('data-target')).toBe('portraits')
  })

  it('扩展节点有配置字段但没有 generate 声明时不出生成按钮', () => {
    const { dp } = boot()
    dp.registerNode({
      def: { id: 'probe-node', titleKey: 'node.note', x: 10, y: 10, w: 320, h: 240 },
      fields: [{ key: 'prompt', type: 'textarea', label: 'canvas.fieldPrompt' }],
    })
    dp.state.selectedNode = 'probe-node'
    dp.renderConfig()
    expect(dp.configLayer.classList.contains('is-on')).toBe(true)
    expect(dp.configLayer.querySelectorAll('.dp-field').length).toBe(1)
    expect(dp.configLayer.querySelector('.dp-generate')).toBeNull()
    expect(dp.configLayer.querySelector('.dp-ops-targets')?.innerHTML).toBe('')
  })

  it('扩展节点声明 generate 后按声明出按钮与切换项', () => {
    const { dp } = boot()
    dp.registerNode({
      def: {
        id: 'declared-node',
        titleKey: 'node.note',
        x: 10,
        y: 10,
        w: 320,
        h: 240,
        generate: { kinds: ['frames', 'videos'], default: 'videos' },
      },
      fields: [{ key: 'prompt', type: 'textarea', label: 'canvas.fieldPrompt' }],
    })
    dp.state.selectedNode = 'declared-node'
    dp.renderConfig()
    expect((dp.configLayer.querySelector('.dp-generate') as HTMLElement).dataset.kind).toBe('videos')
    expect(Array.from(dp.configLayer.querySelectorAll('.dp-target')).map(node => (node as HTMLElement).dataset.target))
      .toEqual(['frames', 'videos'])
  })

  it('每个字段都有可见标签与必填/可选标记，长说明走 hint', () => {
    const { dp } = boot()
    dp.renderConfig()
    const labels = Array.from(dp.configLayer.querySelectorAll('.dp-field-label')).map(node => node.textContent)
    expect(labels).toContain('提示词')
    expect(labels).toContain('时长（秒）')
    const promptField = dp.configLayer.querySelector('.dp-field-prompt') as HTMLElement
    expect(promptField.querySelector('.dp-field-badge')?.classList.contains('is-required')).toBe(true)
    expect(promptField.querySelector('.dp-field-hint')?.textContent).toBeTruthy()
    const durationField = dp.configLayer.querySelector('.dp-field-durationSec') as HTMLElement
    expect(durationField.querySelector('.dp-field-badge')?.classList.contains('is-optional')).toBe(true)
  })

  it('按节点类型分组：视频、图片、音频各有不同的组结构', () => {
    const { dp } = boot()
    const groupsOf = (nodeId: string): string[] => {
      dp.state.selectedNode = nodeId
      dp.renderConfig()
      return Array.from(dp.configLayer.querySelectorAll('.dp-field-group')).map(node => (node as HTMLElement).dataset.group!)
    }
    expect(groupsOf('video')).toEqual(['generate', 'frame', 'output'])
    expect(groupsOf('image')).toEqual(['generate', 'frame'])
    expect(groupsOf('audio')).toEqual(['generate', 'audio'])
    dp.state.selectedNode = 'video'
    dp.renderConfig()
    expect(Array.from(dp.configLayer.querySelectorAll('.dp-group-title')).map(node => node.className))
      .toEqual(['dp-group-title', 'dp-group-title', 'dp-group-title'])
  })

  it('提交时校验必填并聚焦第一个错误字段，不发出请求', async () => {
    const { dp, api } = boot()
    dp.renderConfig()
    api.mockClear()
    const generate = dp.configLayer.querySelector('.dp-generate') as HTMLButtonElement
    generate.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
    const promptField = dp.configLayer.querySelector('.dp-field-prompt') as HTMLElement
    expect(promptField.classList.contains('has-error')).toBe(true)
    expect(promptField.querySelector('.dp-field-error')?.textContent).toContain('提示词')
    expect((dp.configLayer.querySelector('[data-key="prompt"]') as HTMLElement).getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(dp.configLayer.querySelector('[data-key="prompt"]'))
    expect(dp.configLayer.querySelector('.dp-config-status')?.classList.contains('is-error')).toBe(true)
    expect(api.mock.calls.filter(call => call[0] === '/media').length).toBe(0)
  })

  it('数字越界给出字段级错误区间文案', async () => {
    const { dp } = boot({ configs: { video: { video: { durationSec: 1, prompt: '海边' } } } })
    dp.renderConfig()
    ;(dp.configLayer.querySelector('.dp-generate') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
    const field = dp.configLayer.querySelector('.dp-field-durationSec') as HTMLElement
    expect(field.classList.contains('has-error')).toBe(true)
    expect(field.querySelector('.dp-field-error')?.textContent).toContain('2')
    expect(field.querySelector('.dp-field-error')?.textContent).toContain('30')
  })

  it('尺寸与路径形状校验：尺寸格式、路径含空格', async () => {
    const { dp } = boot({ configs: { image: { image: { prompt: '猫', size: 'abc' } } } })
    dp.state.selectedNode = 'image'
    dp.renderConfig()
    ;(dp.configLayer.querySelector('.dp-generate') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
    expect(dp.configLayer.querySelector('.dp-field-size')?.classList.contains('has-error')).toBe(true)

    const second = boot({ configs: { 'video-breakdown': { 'video-breakdown': { source: 'a b.mp4', prompt: 'x' } } } })
    second.dp.registerNode({
      def: { id: 'video-breakdown', titleKey: 'node.videoBreakdown', x: 0, y: 0, w: 320, h: 240, generate: { kinds: ['frames'] } },
      fields: [{ key: 'source', type: 'text', label: 'node.vbSource' }],
    })
    second.dp.state.selectedNode = 'video-breakdown'
    second.dp.renderConfig()
    ;(second.dp.configLayer.querySelector('.dp-generate') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
    expect(second.dp.configLayer.querySelector('.dp-field-source')?.classList.contains('has-error')).toBe(true)
  })

  it('生成失败时在配置层保留摘要、详情与 requestId', async () => {
    const { dp, api } = boot({ configs: { video: { video: { prompt: '海边' } } } })
    dp.renderConfig()
    api.mockRejectedValueOnce(Object.assign(new Error('网关超时'), { status: 504, requestId: 'req-42' }))
    ;(dp.configLayer.querySelector('.dp-generate') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
    const result = dp.configLayer.querySelector('.dp-config-result') as HTMLElement
    expect(result.classList.contains('is-error')).toBe(true)
    expect(result.textContent).toContain('网关超时')
    expect(result.textContent).toContain('504')
    expect(result.querySelector('.dp-result-request')?.textContent).toContain('req-42')
    expect(result.querySelector('.dp-result-details')).not.toBeNull()
    expect(result.querySelector('[data-copy-result]')).not.toBeNull()
    expect(JSON.parse(result.dataset.report!)).toMatchObject({ kind: 'error', requestId: 'req-42' })
  })

  it('生成成功也在配置层显示状态', async () => {
    const { dp } = boot({ configs: { video: { video: { prompt: '海边' } } } })
    dp.renderConfig()
    ;(dp.configLayer.querySelector('.dp-generate') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
    const result = dp.configLayer.querySelector('.dp-config-result') as HTMLElement
    expect(result.classList.contains('is-ok')).toBe(true)
    expect(result.textContent).toContain('已提交生成')
  })

  it('展开的宽屏配置层是居中模态，窄屏是抽屉，普通宽度保持浮层', () => {
    const wide = boot({ width: 1200 })
    wide.dp.renderConfig()
    expect(wide.dp.configLayer.getAttribute('role')).toBe('complementary')
    const expand = wide.dp.configLayer.querySelector('[data-expand]') as HTMLElement
    expand.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(wide.dp.configLayer.getAttribute('role')).toBe('dialog')
    expect(wide.dp.configLayer.getAttribute('aria-modal')).toBe('true')
    expect(wide.dp.configLayer.classList.contains('is-modal')).toBe(true)
    expect(expand.getAttribute('aria-expanded')).toBe('true')

    const narrow = boot({ width: 480 })
    narrow.dp.renderConfig()
    expect(narrow.dp.configLayer.classList.contains('is-drawer')).toBe(true)
    expect(narrow.dp.configLayer.getAttribute('role')).toBe('complementary')
    expect(narrow.dp.configLayer.getAttribute('aria-modal')).toBeNull()
  })

  it('模态下 Tab 在配置层内循环，Esc 关闭', () => {
    const { dp } = boot({ width: 1200 })
    dp.renderConfig()
    ;(dp.configLayer.querySelector('[data-expand]') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    const focusable = Array.from(dp.configLayer.querySelectorAll<HTMLElement>('button, input, select, textarea'))
      .filter(node => !node.hidden)
    const first = focusable[0]!
    const last = focusable[focusable.length - 1]!
    last.focus()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    expect(document.activeElement).toBe(first)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(dp.state.selectedNode).toBe('')
    expect(dp.configLayer.classList.contains('is-on')).toBe(false)
  })

  it('资产库选本地素材作参考：请求带 allowLocal，返回 /drama-media 时正常写入 references', async () => {
    const { dp, api } = boot()
    dp.state.selectedNode = 'video'
    dp.renderConfig()
    const calls: Array<{ path: string; body: unknown }> = []
    api.mockImplementation(async (path: string, body?: unknown) => {
      calls.push({ path, body })
      if (path.startsWith('/assets?')) {
        return {
          media: {},
          library: {
            folders: [],
            entries: [{ id: 'u1', name: 'ref.png', relative: 'references/ref.png', kind: 'references' }],
          },
        }
      }
      if (path === '/asset-link') {
        return { url: '/drama-media/p1/references/ref.png', channel: 'local' }
      }
      return { ok: true }
    })
    dp.openAssetLibrary('video')
    await new Promise(resolve => setTimeout(resolve, 0))
    const card = document.querySelector('.dp-asset-card') as HTMLElement
    expect(card).not.toBeNull()
    card.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    const useRef = document.querySelector('.dp-asset-reference') as HTMLButtonElement
    expect(useRef.disabled).toBe(false)
    useRef.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
    const linkCall = calls.find(call => call.path === '/asset-link')
    expect(linkCall?.body).toMatchObject({
      projectId: 'p1',
      relative: 'references/ref.png',
      allowLocal: true,
    })
    expect(dp.state.configs.video?.video?.references).toEqual([
      { url: '/drama-media/p1/references/ref.png', name: 'ref.png', relative: 'references/ref.png' },
    ])
  })

  it('移除一条参考素材时，其余条目保留 relative 字段', () => {
    const { dp } = boot({
      configs: {
        video: {
          video: {
            references: [
              { url: '/drama-media/p1/references/a.png', name: 'a.png', relative: 'references/a.png' },
              { url: '/drama-media/p1/references/b.png', name: 'b.png', relative: 'references/b.png' },
            ],
          },
        },
      },
    })
    dp.state.selectedNode = 'video'
    dp.renderConfig()
    const remove = dp.configLayer.querySelector('[data-ref-remove="0"]') as HTMLElement
    expect(remove).not.toBeNull()
    remove.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(dp.state.configs.video?.video?.references).toEqual([
      { url: '/drama-media/p1/references/b.png', name: 'b.png', relative: 'references/b.png' },
    ])
  })
})
