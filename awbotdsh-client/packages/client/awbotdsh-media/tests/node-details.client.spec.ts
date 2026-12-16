// @vitest-environment jsdom
/**
 * 节点级细节回归：core 的共享辅助函数 + AI 图片节点。
 *
 * - 像素/画幅/时长、文件名脱敏（绝不显示本机绝对路径）；
 * - 错误三段（摘要 / 详情 / requestId）与一键复制；
 * - 参考素材 chip（可单个移除、显示上限、超限提示）；
 * - 画幅网格与目录声明的尺寸/画质（未声明不渲染）。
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
  state: Record<string, unknown> & {
    detail?: unknown
    configs: Record<string, Record<string, Record<string, unknown>>>
    mediaModels?: unknown
    aiImage?: Record<string, unknown>
  }
  NODE_MAP: Record<string, { id: string }>
  NODE_BODIES: Record<string, ((project?: unknown, def?: unknown) => string) | null>
  NODE_ACTIONS: Record<string, Record<string, (button?: HTMLElement) => unknown>>
  pixelText: (width: unknown, height: unknown) => string
  aspectOf: (width: unknown, height: unknown) => string
  durationText: (ms: unknown) => string
  mediaMetaText: (width: unknown, height: unknown, durationMs: unknown) => string
  fileNameOf: (value: unknown) => string
  isAbsolutePath: (value: unknown) => boolean
  errorParts: (value: unknown) => { summary: string; details: string; requestId: string }
  errorBlockHtml: (value: unknown, options?: { title?: string; requestId?: string }) => string
  referencesOf: (fields: unknown) => Array<{ url: string; relative: string; name: string; index: number }>
  referenceChipsHtml: (fields: unknown, options: unknown) => string
  catalogOptions: (key: string) => Array<{ id: string; label: string }>
  segmentedHtml: (options: unknown) => string
  t: (key: string, params?: Record<string, string>) => string
  storeNodeConfig: (nodeId: string, key: string, value: unknown) => unknown
}

function dp(): PanelRuntime {
  return (window as unknown as { DramaPanel: PanelRuntime }).DramaPanel
}

const project = { id: 'p1', episodes: [] }

beforeAll(() => {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer"></div>'
  load('locales.js')
  load('core.js')
  load('nodes/ai-image.js')
})

beforeEach(() => {
  dp().state.detail = { detail: project }
  dp().state.currentId = 'p1'
  dp().state.configs = {}
  dp().state.mediaModels = null
  delete dp().state.aiImage
})

describe('core：像素、画幅与时长', () => {
  it('像素文本与约分后的画幅', () => {
    expect(dp().pixelText(1920, 1080)).toBe('1920×1080')
    expect(dp().pixelText(0, 1080)).toBe('')
    expect(dp().aspectOf(1920, 1080)).toBe('16:9')
    expect(dp().aspectOf(1024, 1536)).toBe('2:3')
    expect(dp().aspectOf(0, 10)).toBe('')
    expect(dp().durationText(3200)).toBe('3.2s')
    expect(dp().durationText(95000)).toBe('1:35')
    expect(dp().durationText(0)).toBe('')
    expect(dp().mediaMetaText(1024, 1024, 0)).toBe('1024×1024 · 1:1')
  })
})

describe('core：图片加载后写入真实像素与画幅', () => {
  it('load 事件把 naturalWidth/Height 写进同容器的 data-metrics-text', () => {
    const figure = document.createElement('figure')
    figure.setAttribute('data-metrics-scope', '')
    const img = document.createElement('img')
    img.setAttribute('data-metrics', '')
    img.src = '/drama-media/p1/a.png'
    Object.defineProperty(img, 'naturalWidth', { value: 1536, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: 1024, configurable: true })
    const caption = document.createElement('figcaption')
    caption.setAttribute('data-metrics-text', '')
    figure.appendChild(img)
    figure.appendChild(caption)
    document.body.appendChild(figure)
    img.dispatchEvent(new Event('load'))
    expect(caption.textContent).toBe('1536×1024 · 3:2')
    expect(caption.getAttribute('data-aspect')).toBe('3:2')
    figure.remove()
  })
})

describe('core：文件与路径脱敏', () => {
  it('只保留文件名，识别本机绝对路径', () => {
    expect(dp().fileNameOf('C:\\Users\\me\\projects\\ref.png')).toBe('ref.png')
    expect(dp().fileNameOf('/home/u/a/b/video.mp4?sig=1')).toBe('video.mp4')
    expect(dp().fileNameOf('assets/uploads/ref.png')).toBe('ref.png')
    expect(dp().isAbsolutePath('C:\\Users\\me\\a.png')).toBe(true)
    expect(dp().isAbsolutePath('/home/u/a.png')).toBe(true)
    expect(dp().isAbsolutePath('assets/uploads/a.png')).toBe(false)
    expect(dp().isAbsolutePath('https://cdn.example.com/a.png')).toBe(false)
  })
})

describe('core：错误三段', () => {
  it('拆出摘要、详情与 requestId', () => {
    const parts = dp().errorParts('生成失败：上游 500; request_id=req-123; retry later')
    expect(parts.requestId).toBe('req-123')
    expect(parts.summary).toContain('生成失败')
    expect(parts.details).not.toContain('request_id=')
  })

  it('错误块包含摘要、requestId 与可复制的按钮', () => {
    const html = dp().errorBlockHtml('boom', { title: '错误', requestId: 'req-9' })
    expect(html).toContain('cv-error-summary')
    expect(html).toContain('req-9')
    expect(html).toContain('data-copy=')
  })

  it('点击复制按钮写入剪贴板', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const button = document.createElement('button')
    button.setAttribute('data-copy', 'line-1\nline-2')
    document.getElementById('app')!.appendChild(button)
    button.click()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(writeText).toHaveBeenCalledWith('line-1\nline-2')
  })
})

describe('core：参考素材 chip', () => {
  it('字符串与对象都能归一，空项丢弃', () => {
    const refs = dp().referencesOf({ references: ['/a/one.png', { url: '/a/two.png', name: 'two' }, null, {}] })
    expect(refs.map(ref => ref.name)).toEqual(['one.png', 'two'])
    expect(refs.map(ref => ref.index)).toEqual([0, 1])
  })

  it('chip 带缩略图、移除按钮、上限计数与超限提示', () => {
    const html = dp().referenceChipsHtml({
      references: [
        { url: '/drama-media/p1/a.png', name: 'a.png' },
        { url: '/drama-media/p1/b.png', name: 'b.png' },
        { url: '/drama-media/p1/c.png', name: 'c.png' }
      ]
    }, { limit: 2, nodeId: 'ai-image' })
    expect(html).toContain('cv-ref-chip')
    expect(html).toContain('cv-ref-thumb')
    expect(html.match(/data-act="node:ai-image:unref"/g)).toHaveLength(3)
    expect(html).toContain('3/2')
    expect(html).toContain('cv-hint-error')
    expect(dp().referenceChipsHtml({}, { limit: 2 })).toBe('')
  })
})

describe('core：目录选项与分段控件', () => {
  it('未声明的目录字段返回空数组，分段控件因此不渲染', () => {
    dp().state.mediaModels = { imageSizeOptions: [{ id: '1K', label: '1K' }] }
    expect(dp().catalogOptions('imageSizeOptions')).toEqual([{ id: '1K', label: '1K' }])
    expect(dp().catalogOptions('qualityOptions')).toEqual([])
    expect(dp().segmentedHtml({ options: [], value: '' })).toBe('')
  })

  it('分段控件标出选中项并带动作属性', () => {
    const html = dp().segmentedHtml({
      value: '16:9',
      act: 'node:ai-image:ratio',
      attr: 'data-ratio',
      grid: true,
      options: ['16:9', '9:16'].map(value => ({ value, label: value })),
    })
    expect(html).toContain('cv-seg-grid')
    expect(html).toContain('is-on')
    expect(html).toContain('data-ratio="16:9"')
    expect(html).toContain('data-act="node:ai-image:ratio"')
  })
})

describe('AI 图片节点', () => {
  function bodyHtml(): string {
    const body = dp().NODE_BODIES['ai-image']!
    return body(project, dp().NODE_MAP['ai-image'])
  }

  it('画幅始终是网格控件；尺寸/画质只在目录声明后出现', () => {
    let html = bodyHtml()
    expect(html).toContain('cv-seg')
    expect(html).toContain('data-ratio="16:9"')
    expect(html).not.toContain('data-size=')
    expect(html).not.toContain('data-quality=')

    dp().state.mediaModels = {
      imageSizeOptions: [{ id: '1K', label: '1K' }, { id: '2K', label: '2K' }],
    }
    html = bodyHtml()
    expect(html).toContain('data-size="1K"')
    expect(html).toContain('data-size="2K"')
    expect(html).not.toContain('data-quality=')

    dp().state.mediaModels = { qualityOptions: [{ id: 'high', label: '高清' }] }
    expect(bodyHtml()).toContain('data-quality="high"')
  })

  it('点画幅写入 configs，点移除参考图单个删除', () => {
    dp().storeNodeConfig = vi.fn()
    const ratio = document.createElement('button')
    ratio.setAttribute('data-ratio', '9:16')
    dp().NODE_ACTIONS['ai-image']!.ratio!(ratio)
    expect(dp().storeNodeConfig).toHaveBeenCalledWith('ai-image', 'ratio', '9:16')

    dp().state.configs = { 'ai-image': { 'ai-image': { references: [{ url: '/a.png' }, { url: '/b.png' }] } } }
    const remove = document.createElement('button')
    remove.setAttribute('data-index', '0')
    dp().NODE_ACTIONS['ai-image']!.unref!(remove)
    expect(dp().storeNodeConfig).toHaveBeenLastCalledWith('ai-image', 'references', [{ url: '/b.png' }])
  })

  it('已选参考图渲染为 chip 并可移除', () => {
    dp().state.configs = { 'ai-image': { 'ai-image': { references: [{ url: '/drama-media/p1/a.png', name: 'a.png' }] } } }
    const html = bodyHtml()
    expect(html).toContain('cv-ref-chip')
    expect(html).toContain('1/8')
    expect(html).toContain('data-act="node:ai-image:unref"')
  })
})
