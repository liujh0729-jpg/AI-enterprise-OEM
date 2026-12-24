// @vitest-environment jsdom
/**
 * 「3D 服装素材」画布节点：从 /garment-list 与 /garment 读取款式产物并预览/打开；
 * 不生成 3D，空态与错误态给出可操作提示。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')

interface NodeDef { id: string; titleKey: string; order: number }

interface PanelRuntime {
  state: Record<string, unknown> & {
    data: unknown
    currentId: string
    configs: Record<string, unknown>
    message?: { kind?: string; text?: string } | null
    garmentNode?: Record<string, unknown>
  }
  NODE_MAP: Record<string, NodeDef>
  NODE_BODIES: Record<string, ((project?: unknown, def?: NodeDef) => string) | null>
  NODE_ACTIONS: Record<string, Record<string, (button: HTMLElement, state: unknown) => unknown>>
  api: (path: string, body?: unknown) => Promise<unknown>
  t: (key: string, params?: Record<string, string>) => string
  render: () => void
  refresh: () => void
}

interface Booted {
  dp: PanelRuntime
  apiCalls: string[]
}

function boot(apiImpl: (path: string, body?: unknown) => Promise<unknown>): Booted {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer"></div>'
  const apiCalls: string[] = []
  const runtimeWindow: Record<string, unknown> = {
    addEventListener() {},
    removeEventListener() {},
    location: window.location,
    parent: { postMessage() {} },
  }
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
  const dp = runtimeWindow.DramaPanel as PanelRuntime
  dp.refresh = vi.fn()
  dp.render = vi.fn()
  dp.api = (path: string, body?: unknown) => {
    apiCalls.push(path)
    return apiImpl(path, body)
  }
  runInNewContext([read('events.js'), read('nodes/garment-assets.js')].join('\n;\n'), sandbox)
  return { dp, apiCalls }
}

const PROJECT_DATA = {
  projects: [{ id: 'p1', title: '项目一' }],
  settings: {},
  media: { available: false },
  workspaceDir: '',
}

const LIST_PAYLOAD = {
  garments: [
    { id: 'g1', title: '连衣裙', updatedAt: '2026-12-23T00:00:00.000Z', artifactCount: 2 },
    { id: 'g2', title: '空款式', updatedAt: '2026-12-23T00:00:00.000Z', artifactCount: 0 },
  ],
  broken: [],
}

const GARMENT_PAYLOAD = {
  schemaVersion: 1,
  id: 'g1',
  projectId: 'p1',
  title: '连衣裙',
  createdAt: '2026-12-23T00:00:00.000Z',
  updatedAt: '2026-12-23T00:00:00.000Z',
  artifacts: [
    { file: 'garment/g1/snap-1.png', url: '/drama-media/p1/garment/g1/snap-1.png', format: 'snapshot', source: '3D 快照', createdAt: '2026-12-23T00:00:00.000Z', bytes: 2048 },
    { file: 'garment/g1/preview-1.mp4', url: '/drama-media/p1/garment/g1/preview-1.mp4', format: 'previewVideo', source: '布料模拟预览', createdAt: '2026-12-23T00:00:00.000Z', bytes: 1048576 },
  ],
}

/** 带「图片生成 3D」参考模型的款式文档：GLB 只能在新窗口打开，不作为 img/video 预览。 */
const REFERENCE_PAYLOAD = {
  schemaVersion: 1,
  id: 'g3',
  projectId: 'p1',
  title: '图片生成款式',
  createdAt: '2026-12-23T00:00:00.000Z',
  updatedAt: '2026-12-23T00:00:00.000Z',
  artifacts: [],
  referenceModel: {
    file: 'stage/models/img3d-20261223.glb',
    url: '/drama-media/p1/stage/models/img3d-20261223.glb',
    format: 'glb',
    source: '图片生成 3D',
    createdAt: '2026-12-23T00:00:00.000Z',
    bytes: 4096,
  },
}

function settle(): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, 0) })
}

describe('3D 服装素材节点', () => {
  it('注册为扩展节点，标题与图标就绪', () => {
    const { dp } = boot(async () => ({}))
    expect(dp.NODE_MAP['garment-assets']).toBeDefined()
    expect(dp.NODE_MAP['garment-assets']?.titleKey).toBe('node.garmentAssets.title')
    expect(dp.t('node.garmentAssets.title')).toBe('3D 服装素材')
  })

  it('渲染时读取项目款式与产物，显示快照与预览视频', async () => {
    const { dp, apiCalls } = boot(async (path) => {
      if (path.startsWith('/garment-list')) return LIST_PAYLOAD
      if (path.startsWith('/garment?')) {
        const id = /garmentId=([^&]+)/.exec(path)?.[1] ?? ''
        return id === 'g1' ? GARMENT_PAYLOAD : { ...GARMENT_PAYLOAD, id: 'g2', title: '空款式', artifacts: [] }
      }
      return {}
    })
    dp.state.data = PROJECT_DATA
    dp.state.currentId = ''
    dp.state.configs = {}
    dp.NODE_BODIES['garment-assets']!()
    await settle()
    await settle()
    expect(apiCalls.some(path => path.startsWith('/garment-list?id=p1'))).toBe(true)
    // 读取完成后状态已更新为就绪
    const after = dp.NODE_BODIES['garment-assets']!()
    expect(after).toContain('连衣裙')
    expect(after).toContain('3D 快照')
    expect(after).toContain('预览视频')
    expect(after).toContain('就绪 · 2 项')
    expect(after).toContain('这个款式还没有产物')
    expect(after).toContain('data-garment-artifact="garment/g1/snap-1.png"')
    expect(after).toContain('/drama-media/p1/garment/g1/snap-1.png')
  })

  it('款式有 referenceModel 时显示「参考模型（图片生成 3D）」与新窗口打开链接', async () => {
    const { dp } = boot(async (path) => {
      if (path.startsWith('/garment-list')) {
        return {
          garments: [{ id: 'g3', title: '图片生成款式', updatedAt: '2026-12-23T00:00:00.000Z', artifactCount: 0 }],
          broken: [],
        }
      }
      if (path.startsWith('/garment?')) return REFERENCE_PAYLOAD
      return {}
    })
    dp.state.data = PROJECT_DATA
    dp.state.currentId = ''
    dp.state.configs = {}
    dp.NODE_BODIES['garment-assets']!()
    await settle()
    await settle()
    const html = dp.NODE_BODIES['garment-assets']!()
    expect(html).toContain('参考模型（图片生成 3D）')
    expect(html).toContain('就绪 · 1 项')
    expect(html).toContain('data-garment-reference="stage/models/img3d-20261223.glb"')
    expect(html).toContain('href="/drama-media/p1/stage/models/img3d-20261223.glb"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('GLB')
    // 参考模型是 GLB，不提供 img/video 预览按钮。
    expect(html).not.toContain('data-act="node:garment-assets:preview"')
    // 只有参考模型时不算空款式，也不显示空态提示。
    expect(html).not.toContain('这个款式还没有产物')
    expect(html).not.toContain('这个项目还没有 3D 服装设计产物')
  })

  it('没有项目时给出空态提示，不请求接口', () => {
    const { dp, apiCalls } = boot(async () => ({}))
    dp.state.data = { projects: [], settings: {}, media: { available: false }, workspaceDir: '' }
    dp.state.currentId = ''
    dp.state.configs = {}
    const html = dp.NODE_BODIES['garment-assets']!()
    expect(html).toContain('还没有项目')
    expect(html).toContain('先在影视画布新建项目')
    expect(apiCalls).toEqual([])
  })

  it('读取失败时显示可操作错误与重试按钮', async () => {
    const { dp } = boot(async () => { throw new Error('读取失败：服务不可用') })
    dp.state.data = PROJECT_DATA
    dp.state.currentId = ''
    dp.state.configs = {}
    dp.NODE_BODIES['garment-assets']!()
    await settle()
    await settle()
    const html = dp.NODE_BODIES['garment-assets']!()
    expect(html).toContain('读取失败：')
    expect(html).toContain('node:garment-assets:retry')
    expect(html).toContain('服务不可用')
  })

  it('点击预览切换预览态并渲染对应媒体', async () => {
    const { dp } = boot(async (path) => {
      if (path.startsWith('/garment-list')) return LIST_PAYLOAD
      if (path.startsWith('/garment?')) {
        const id = /garmentId=([^&]+)/.exec(path)?.[1] ?? ''
        return id === 'g1' ? GARMENT_PAYLOAD : { ...GARMENT_PAYLOAD, id: 'g2', title: '空款式', artifacts: [] }
      }
      return {}
    })
    dp.state.data = PROJECT_DATA
    dp.state.currentId = ''
    dp.state.configs = {}
    dp.NODE_BODIES['garment-assets']!()
    await settle()
    await settle()
    const button = document.createElement('button')
    button.setAttribute('data-key', 'g1::garment/g1/snap-1.png')
    dp.NODE_ACTIONS['garment-assets']!.preview?.(button, null)
    const html = dp.NODE_BODIES['garment-assets']!()
    expect(html).toContain('<img src="/drama-media/p1/garment/g1/snap-1.png"')
  })
})
