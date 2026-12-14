// @vitest-environment jsdom
/**
 * 「结果库」节点回归：产物分组（槽位 / 主选 / 版本）与旧数据只读兼容。
 *
 * - 新产物只来自 `artifacts` 分组，显示主选、版本数、像素/时长与项目相对路径/URL；
 * - 用户素材（上传件 / 参考图）只计数，不进入产物行，也不出现旧 media 行；
 * - 没有产物分组时回退旧 `media`，明确标注「旧数据兼容」，外链按钮只读禁用；
 * - 复制路径、外链、同步动作仍然可用。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInThisContext } from 'node:vm'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')

function load(file: string): void {
  runInThisContext(readFileSync(resolve(panelDir, file), 'utf8'))
}

type ApiCall = { path: string; body: unknown }

interface ResultsNodeState {
  results?: Record<string, unknown>
}

interface PanelRuntime {
  state: Record<string, unknown> & {
    detail?: unknown
    configs: Record<string, Record<string, Record<string, unknown>>>
  }
  api: (path: string, body?: unknown) => Promise<unknown>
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

function installApi(handler: (path: string, body: unknown) => unknown, target?: ApiCall[]): ApiCall[] {
  const calls = target ?? []
  dp().api = vi.fn(async (path: string, body?: unknown) => {
    calls.push({ path, body })
    return handler(path, body)
  })
  return calls
}

function element(attrs: Record<string, string>): HTMLElement {
  const node = document.createElement('button')
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
  return node
}

interface ArtifactRow {
  artifactId: string
  kind?: string
  groupId?: string
  slot?: string
  primary?: boolean
  version: number
  width?: number
  height?: number
  durationMs?: number
  mime: string
  bytes?: number
  relative: string
  url?: string
  createdAt: string
}

const project = { id: 'p1', episodes: [{ index: 1, title: 'E1', beats: [{ index: 1 }] }] }

function artifact(row: ArtifactRow): Record<string, unknown> {
  return {
    artifactId: row.artifactId,
    ...(row.groupId === undefined ? {} : { groupId: row.groupId }),
    ...(row.slot === undefined ? {} : { slot: row.slot }),
    primary: row.primary === true,
    version: row.version,
    mime: row.mime,
    bytes: row.bytes ?? 1024,
    ...(row.width === undefined ? {} : { width: row.width }),
    ...(row.height === undefined ? {} : { height: row.height }),
    ...(row.durationMs === undefined ? {} : { durationMs: row.durationMs }),
    relative: row.relative,
    url: row.url ?? `/drama-media/p1/${row.relative}`,
    createdAt: row.createdAt,
  }
}

function assetsPayload(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    project,
    assets: {
      uploads: [{ id: 'u1', name: 'ref.png', kind: 'uploads', relative: 'assets/uploads/ref.png' }],
      references: [],
    },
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

const artifactsView = {
  bySlot: {
    firstFrame: [artifact({
      artifactId: 'a1',
      groupId: 'g0',
      slot: 'firstFrame',
      version: 1,
      mime: 'image/png',
      width: 1280,
      height: 720,
      relative: 'artifacts/files/a1-v1.png',
      createdAt: '2026-01-01T00:00:00.000Z',
    })],
    video: [
      artifact({
        artifactId: 'a2',
        groupId: 'g1',
        slot: 'video',
        version: 1,
        mime: 'video/mp4',
        relative: 'artifacts/files/a2-v1.mp4',
        createdAt: '2026-01-02T00:00:00.000Z',
      }),
      artifact({
        artifactId: 'a3',
        groupId: 'g1',
        slot: 'video',
        primary: true,
        version: 2,
        mime: 'video/mp4',
        width: 1920,
        height: 1080,
        durationMs: 3200,
        relative: 'artifacts/files/a3-v2.mp4',
        createdAt: '2026-01-03T00:00:00.000Z',
      }),
    ],
    audio: [],
    music: [],
    thumbnail: [],
    export: [],
  },
  ungrouped: [],
  groups: [
    { groupId: 'g0', slot: 'firstFrame', artifactIds: ['a1'], primaryArtifactId: 'a1' },
    { groupId: 'g1', slot: 'video', artifactIds: ['a2', 'a3'], primaryArtifactId: 'a3' },
  ],
  bindings: [],
}

async function renderWith(assets: Record<string, unknown>, calls?: ApiCall[]): Promise<string> {
  installApi((path) => {
    if (path.startsWith('/project?')) return { detail: project }
    if (path.startsWith('/assets?')) return assets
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
  delete (dp().state as ResultsNodeState & Record<string, unknown>).results
})

describe('结果库：产物分组', () => {
  it('按槽位显示主选、版本数、像素/时长与项目相对 URL', async () => {
    const html = await renderWith(assetsPayload({ artifacts: artifactsView }))

    expect(html).toContain('data-act="node:results:pick"')
    expect(html).toContain('data-key="artifact|a3"')
    expect(html).toContain('artifacts/files/a3-v2.mp4')
    expect(html).toContain('主选')
    expect(html).toContain('2 个版本')
    expect(html).toContain('1920×1080')
    expect(html).toContain('3.2s')
    expect(html).not.toContain('旧数据兼容')

    dp().NODE_ACTIONS['results']!.pick!(element({ 'data-key': 'artifact|a3' }))
    const selected = dp().NODE_BODIES['results']!(project, dp().NODE_MAP['results'])
    expect(selected).toContain('项目地址：/drama-media/p1/artifacts/files/a3-v2.mp4')
    expect(selected).toContain('相对路径：artifacts/files/a3-v2.mp4')
  })

  it('主选标记与版本数只落在对应产物行', async () => {
    const html = await renderWith(assetsPayload({ artifacts: artifactsView }))
    const rowOf = (artifactId: string): string => {
      const match = html.match(new RegExp(`data-key="artifact\\|${artifactId}"[\\s\\S]*?</button>`))
      expect(match, artifactId).toBeTruthy()
      return match![0]
    }

    const candidates = rowOf('a2')
    expect(candidates).not.toContain('主选')
    expect(candidates).toContain('>v1 · 2 个版本')

    const primary = rowOf('a3')
    expect(primary).toContain('主选')
    expect(primary).toContain('>v2 · 2 个版本')
  })

  it('素材只计数，不混入产物行，也不回退旧 media', async () => {
    const html = await renderWith(assetsPayload({ artifacts: artifactsView }))

    expect(html).toContain('素材 1 件')
    expect(html).not.toContain('assets/uploads/ref.png')
    expect(html).not.toContain('data-kind="uploads"')
    expect(html).not.toContain('videos/e1b1.mp4')
    expect(html).toContain('全部 · 3')
  })

  it('产物模式下复制与外链可用，外链提交仍走 /asset-link', async () => {
    const calls: ApiCall[] = []
    const html = await renderWith(assetsPayload({ artifacts: artifactsView }), calls)
    dp().state.detail = { detail: project }
    dp().NODE_ACTIONS['results']!.pick!(element({ 'data-key': 'artifact|a3' }))
    const body = dp().NODE_BODIES['results']!(project, dp().NODE_MAP['results'])
    expect(body).not.toMatch(/data-act="node:results:copy"[^>]*disabled/)
    expect(body).not.toMatch(/data-act="node:results:link"[^>]*disabled/)

    dp().NODE_ACTIONS['results']!.link!(element({
      'data-relative': 'artifacts/files/a3-v2.mp4',
      'data-kind': 'video',
      'data-name': 'v2',
    }))
    await flush()
    const link = calls.filter(call => call.path === '/asset-link').pop()
    expect(link?.body).toMatchObject({ projectId: 'p1', relative: 'artifacts/files/a3-v2.mp4' })
    expect(html).toContain('data-act="node:results:sync"')
  })

  it('没有产物分组时回退旧 media，并标记只读兼容', async () => {
    const payload = assetsPayload({ media: {
      frames: [{ episode: 1, beat: 1, relative: 'frames/e1b1.png' }],
      videos: [],
      audios: [],
      finals: [{ episode: 1, relative: 'finals/e1.mp4' }],
      enhanced: [],
    } })
    const html = await renderWith(payload)

    expect(html).toContain('旧数据兼容')
    expect(html).toContain('data-key="frames|frames/e1b1.png"')
    expect(html).toContain('data-key="finals|finals/e1.mp4"')
    expect(html).not.toContain('个版本')

    dp().NODE_ACTIONS['results']!.pick!(element({ 'data-key': 'frames|frames/e1b1.png' }))
    const selected = dp().NODE_BODIES['results']!(project, dp().NODE_MAP['results'])
    expect(selected).not.toMatch(/data-act="node:results:copy"[^>]*disabled/)
    expect(selected).toMatch(/data-act="node:results:link"[^>]*disabled/)
  })
})
