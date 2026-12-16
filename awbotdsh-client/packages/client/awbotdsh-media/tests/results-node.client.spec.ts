// @vitest-environment jsdom
/**
 * 「结果库」节点回归：按 Artifact/Group 读取，旧接口只作兼容回退。
 *
 * - 主来源是 `GET /api/creation/v1/projects/{id}/artifacts`：每个 Group 只展示主选
 *   Artifact（缩略图 / 类型 / 名称 / 版本数 / 像素 / 时长），未进组的单独列出；
 * - 分页：`nextCursor` 非空时显示「加载更多」，结果按 artifactId 合并；
 * - v1 不可用（404/405）或没有产物时回退旧 `/api/drama/assets`，UI 标明来源且旧行只读；
 * - 空态与错误码文案可操作。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInThisContext } from 'node:vm'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')

function load(file: string): void {
  runInThisContext(readFileSync(resolve(panelDir, file), 'utf8'))
}

interface ApiCall { path: string; body: unknown }

interface PanelRuntime {
  state: Record<string, unknown> & {
    detail?: unknown
    configs: Record<string, Record<string, Record<string, unknown>>>
  }
  api: (path: string, body?: unknown) => Promise<unknown>
  creationApi: (path: string, query?: string) => Promise<unknown>
  NODE_MAP: Record<string, { id: string }>
  NODE_BODIES: Record<string, ((project?: unknown, def?: unknown) => string) | null>
  NODE_ACTIONS: Record<string, Record<string, (button?: HTMLElement) => unknown>>
  registerNode: (spec: unknown) => boolean
  t: (key: string, params?: Record<string, string>) => string
  setMessage: (kind: string, text: string) => void
}

function dp(): PanelRuntime {
  return (window as unknown as { DramaPanel: PanelRuntime }).DramaPanel
}

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

/** 记录旧接口调用，并按 handler 回答。 */
function installApi(handler: (path: string, body: unknown) => unknown, target: ApiCall[] = []): ApiCall[] {
  const calls = target
  dp().api = vi.fn(async (path: string, body?: unknown) => {
    calls.push({ path, body })
    return handler(path, body)
  })
  return calls
}

/** 记录 v1 调用；handler 抛错即模拟契约错误（带 status/code）。 */
function installCreationApi(handler: (path: string, query: string) => unknown, target: ApiCall[] = []): ApiCall[] {
  const calls = target
  dp().creationApi = vi.fn(async (path: string, query?: string) => {
    calls.push({ path, body: query })
    return handler(path, query ?? '')
  })
  return calls
}

function failure(status: number, code: string, message: string): Error {
  return Object.assign(new Error(message), { status, code, retryable: status >= 500 })
}

function element(attrs: Record<string, string>): HTMLElement {
  const node = document.createElement('button')
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
  return node
}

const project = { id: 'p1', episodes: [{ index: 1, title: 'E1', beats: [{ index: 1 }] }] }

/** v1 产物页：两个视频同组（a3 主选），一个首帧未进组；游标非空。 */
function artifactsPage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectId: 'p1',
    groups: [
      { groupId: 'g1', slot: 'video', artifactIds: ['a2', 'a3'], primaryArtifactId: 'a3' },
    ],
    bySlot: {
      video: [
        { artifactId: 'a2', kind: 'video', groupId: 'g1', slot: 'video', primary: false, version: 1, mime: 'video/mp4', bytes: 10, relative: 'artifacts/files/a2-v1.mp4', url: '/drama-media/p1/artifacts/files/a2-v1.mp4', createdAt: '2026-01-02T00:00:00.000Z' },
        { artifactId: 'a3', kind: 'video', groupId: 'g1', slot: 'video', primary: true, version: 2, mime: 'video/mp4', bytes: 20, width: 1920, height: 1080, durationMs: 3200, relative: 'artifacts/files/a3-v2.mp4', url: '/drama-media/p1/artifacts/files/a3-v2.mp4', createdAt: '2026-01-03T00:00:00.000Z' },
      ],
      firstFrame: [],
    },
    ungrouped: [
      { artifactId: 'a1', kind: 'image', primary: false, version: 1, mime: 'image/png', bytes: 5, relative: 'artifacts/files/a1-v1.png', createdAt: '2026-01-01T00:00:00.000Z' },
    ],
    bindings: [],
    items: [
      { artifactId: 'a3', kind: 'video', groupId: 'g1', slot: 'video', primary: true, version: 2, mime: 'video/mp4', bytes: 20, width: 1920, height: 1080, durationMs: 3200, relative: 'artifacts/files/a3-v2.mp4', url: '/drama-media/p1/artifacts/files/a3-v2.mp4', createdAt: '2026-01-03T00:00:00.000Z' },
      { artifactId: 'a2', kind: 'video', groupId: 'g1', slot: 'video', primary: false, version: 1, mime: 'video/mp4', bytes: 10, relative: 'artifacts/files/a2-v1.mp4', url: '/drama-media/p1/artifacts/files/a2-v1.mp4', createdAt: '2026-01-02T00:00:00.000Z' },
      { artifactId: 'a1', kind: 'image', primary: false, version: 1, mime: 'image/png', bytes: 5, relative: 'artifacts/files/a1-v1.png', createdAt: '2026-01-01T00:00:00.000Z' },
    ],
    nextCursor: '3',
    ...overrides,
  }
}

/** 旧接口载荷：只有 media 路径镜像。 */
function legacyPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    project,
    assets: { uploads: [{ id: 'u1', name: 'ref.png', kind: 'uploads', relative: 'assets/uploads/ref.png' }], references: [] },
    library: { entries: [{ id: 'u1', kind: 'uploads', relative: 'assets/uploads/ref.png' }], folders: [] },
    media: {
      frames: [{ episode: 1, beat: 1, relative: 'frames/e1b1.png' }],
      videos: [{ episode: 1, beat: 1, relative: 'videos/e1b1.mp4' }],
      audios: [],
      finals: [],
      enhanced: [],
    },
    ...overrides,
  }
}

interface RenderOptions {
  v1?: (path: string, query: string) => unknown
  legacy?: Record<string, unknown>
  calls?: ApiCall[]
}

async function renderWith(options: RenderOptions = {}): Promise<string> {
  const calls = options.calls ?? []
  const v1 = options.v1 ?? (() => artifactsPage())
  const legacy = options.legacy ?? legacyPayload()
  installCreationApi(v1, calls)
  installApi((path) => {
    if (path.startsWith('/project?')) return { detail: project }
    if (path.startsWith('/assets?')) return legacy
    return {}
  }, calls)
  const def = dp().NODE_MAP['results']!
  const body = dp().NODE_BODIES['results']!
  body(project, def)
  await flush()
  await flush()
  return body(project, def)
}

beforeAll(() => {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer"></div>'
  load('locales.js')
  load('core.js')
  load('nodes/results.js')
})

beforeEach(() => {
  dp().state.detail = null
  dp().state.configs = {}
  delete (dp().state as Record<string, unknown>).results
})

describe('结果库：Artifact/Group 主来源', () => {
  it('每个分组只展示主选产物，并带缩略图、类型、名称、版本与元数据', async () => {
    const html = await renderWith()

    expect(html).toContain('产物接口 v1')
    expect(html).not.toContain('旧接口兼容')
    // 组只出现主选 a3，候选 a2 不单独成行。
    expect(html).toContain('data-key="artifact|a3"')
    expect(html).not.toContain('data-key="artifact|a2"')
    // 未进组的产物单独列出。
    expect(html).toContain('data-key="artifact|a1"')
    expect(html).toContain('artifacts/files/a3-v2.mp4')
    expect(html).toContain('主选')
    expect(html).toContain('2 个版本')
    expect(html).toContain('1920×1080')
    expect(html).toContain('3.2s')
    expect(html).toContain('1 个候选组 · 2 个产物')
    // 图片产物有缩略图。
    expect(html).toMatch(/<img[^>]*artifacts\/files\/a1-v1\.png[^>]*class="cv-thumb is-row-thumb"/)
  })

  it('选中行后可用 /drama-media 地址预览并复制相对路径', async () => {
    await renderWith()
    dp().NODE_ACTIONS['results']!.pick!(element({ 'data-key': 'artifact|a3' }))
    const selected = dp().NODE_BODIES['results']!(project, dp().NODE_MAP['results'])
    expect(selected).toContain('项目地址：/drama-media/p1/artifacts/files/a3-v2.mp4')
    expect(selected).toContain('相对路径：artifacts/files/a3-v2.mp4')
    expect(selected).toMatch(/<video src="\/drama-media\/p1\/artifacts\/files\/a3-v2\.mp4"/)
    expect(selected).not.toMatch(/data-act="node:results:copy"[^>]*disabled/)
    expect(selected).not.toMatch(/data-act="node:results:link"[^>]*disabled/)
  })

  it('nextCursor 非空时可加载更多，并按 artifactId 合并', async () => {
    const calls: ApiCall[] = []
    await renderWith({
      calls,
      v1: (_path, query) => (query.includes('cursor=3')
        ? artifactsPage({
          groups: [{ groupId: 'g2', slot: 'firstFrame', artifactIds: ['a4'], primaryArtifactId: 'a4' }],
          bySlot: { firstFrame: [{ artifactId: 'a4', kind: 'image', groupId: 'g2', slot: 'firstFrame', primary: true, version: 1, mime: 'image/png', bytes: 7, relative: 'artifacts/files/a4-v1.png', createdAt: '2026-01-04T00:00:00.000Z' }] },
          ungrouped: [],
          items: [{ artifactId: 'a4', kind: 'image', groupId: 'g2', slot: 'firstFrame', primary: true, version: 1, mime: 'image/png', bytes: 7, relative: 'artifacts/files/a4-v1.png', createdAt: '2026-01-04T00:00:00.000Z' }],
          nextCursor: null,
        })
        : artifactsPage()),
    })
    expect(dp().NODE_BODIES['results']!(project, dp().NODE_MAP['results'])).toContain('data-act="node:results:more"')

    dp().NODE_ACTIONS['results']!.more!()
    await flush()
    await flush()
    const more = calls.filter(call => call.path === '/projects/p1/artifacts' && String(call.body).includes('cursor=3'))
    expect(more).toHaveLength(1)
    const html = dp().NODE_BODIES['results']!(project, dp().NODE_MAP['results'])
    expect(html).toContain('data-key="artifact|a3"')
    expect(html).toContain('data-key="artifact|a4"')
    // 没有下一页时按钮消失。
    expect(html).not.toContain('data-act="node:results:more"')
  })

  it('v1 不可用（404）时回退旧接口，并在 UI 标明来源且旧行只读', async () => {
    const html = await renderWith({
      v1: () => { throw failure(404, 'NOT_FOUND', '接口不存在') },
    })

    expect(html).toContain('旧接口兼容 · 只读')
    expect(html).toContain('data-key="frames|frames/e1b1.png"')
    expect(html).toContain('data-key="videos|videos/e1b1.mp4"')
    expect(html).toContain('素材 1 件')
    expect(html).not.toContain('个版本')

    dp().NODE_ACTIONS['results']!.pick!(element({ 'data-key': 'frames|frames/e1b1.png' }))
    const selected = dp().NODE_BODIES['results']!(project, dp().NODE_MAP['results'])
    expect(selected).not.toMatch(/data-act="node:results:copy"[^>]*disabled/)
    expect(selected).toMatch(/data-act="node:results:link"[^>]*disabled/)
  })

  it('v1 有响应但没有产物时同样回退旧接口并标明来源', async () => {
    const html = await renderWith({
      v1: () => artifactsPage({ groups: [], bySlot: {}, ungrouped: [], items: [], nextCursor: null }),
    })
    expect(html).toContain('旧接口兼容 · 只读')
    expect(html).toContain('data-key="frames|frames/e1b1.png"')
  })

  it('两边都没有产物时是空态，并给出下一步提示', async () => {
    const html = await renderWith({
      v1: () => artifactsPage({ groups: [], bySlot: {}, ungrouped: [], items: [], nextCursor: null }),
      legacy: legacyPayload({ media: { frames: [], videos: [], audios: [], finals: [], enhanced: [] } }),
    })
    expect(html).toContain('>空<')
    expect(html).toContain('还没有产物：先在分镜板生成首帧与视频')
    expect(html).not.toContain('旧接口兼容')
  })

  it('v1 非 404 错误显示可操作文案，不静默回退', async () => {
    const html = await renderWith({
      v1: () => { throw failure(403, 'FORBIDDEN', '仅宿主所有者可访问创作资源') },
    })
    expect(html).toContain('>读取失败<')
    expect(html).toContain('没有权限读取该项目的产物')
    expect(html).not.toContain('旧接口兼容')
  })

  it('外链提交仍走 /asset-link，同步走 /asset-sync', async () => {
    const calls: ApiCall[] = []
    await renderWith({ calls })
    dp().state.detail = { detail: project }
    dp().NODE_ACTIONS['results']!.pick!(element({ 'data-key': 'artifact|a3' }))
    dp().NODE_ACTIONS['results']!.link!(element({
      'data-relative': 'artifacts/files/a3-v2.mp4',
      'data-kind': 'video',
      'data-name': 'v2',
    }))
    await flush()
    expect(calls.filter(call => call.path === '/asset-link').pop()?.body).toMatchObject({
      projectId: 'p1',
      relative: 'artifacts/files/a3-v2.mp4',
    })
    dp().NODE_ACTIONS['results']!.sync!()
    await flush()
    expect(calls.some(call => call.path === '/asset-sync')).toBe(true)
  })
})
