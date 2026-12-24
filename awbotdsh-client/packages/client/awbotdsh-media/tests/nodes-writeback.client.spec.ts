// @vitest-environment jsdom
/**
 * 三个写回节点的前端回归：请求构造与不可用状态的说明。
 *
 * - audio-studio：「设为分集配音」→ POST /api/drama/beats/patch（audioFile）；
 *   产物不属于当前项目 / 没有音频时禁用并说明。
 * - post-pack：「替换本镜视频」→ POST /api/drama/beats/patch（videoFile），只写当前 Beat。
 * - shot-split：本地排序 / 删除后「保存顺序」→ POST /api/drama/beats/reorder；
 *   未保存 / 保存中 / 失败状态，删除要确认，成功后重新读取。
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

interface PanelRuntime {
  state: Record<string, unknown> & {
    detail?: unknown
    currentId?: string
    configs: Record<string, Record<string, Record<string, unknown>>>
    audioStudio?: Record<string, unknown>
  }
  api: (path: string, body?: unknown) => Promise<unknown>
  NODE_MAP: Record<string, { id: string }>
  NODE_BODIES: Record<string, ((project?: unknown, def?: unknown) => string) | null>
  NODE_ACTIONS: Record<string, Record<string, (button?: HTMLElement) => unknown>>
  registerNode: (spec: unknown) => boolean
  t: (key: string, params?: Record<string, string>) => string
  projectOf: () => unknown
}

function dp(): PanelRuntime {
  return (window as unknown as { DramaPanel: PanelRuntime }).DramaPanel
}

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

/** 安装一个按路径回答的 api mock，并返回调用记录。 */
function installApi(handler: (path: string, body: unknown) => unknown): ApiCall[] {
  const calls: ApiCall[] = []
  dp().api = vi.fn(async (path: string, body?: unknown) => {
    calls.push({ path, body })
    return handler(path, body)
  })
  return calls
}

function panelCall(calls: ApiCall[], path: string): ApiCall | undefined {
  return calls.filter(call => call.path === path).pop()
}

function button(index: number): HTMLElement {
  const element = document.createElement('button')
  element.setAttribute('data-index', String(index))
  return element
}

beforeAll(() => {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer"></div>'
  load('locales.js')
  load('core.js')
  load('nodes/audio-studio.js')
  load('nodes/post-pack.js')
  load('nodes/shot-split.js')
})

beforeEach(() => {
  dp().state.detail = null
  dp().state.configs = {}
  dp().state.currentId = 'p1'
  delete dp().state.audioStudio
})

describe('shot-split 保存顺序', () => {
  it('上移后保存，按原始序号提交 order 与空 removed', async () => {
    const project = {
      id: 'sp1',
      episodes: [{ index: 1, title: '第一集', beats: [{ index: 1, title: 'A' }, { index: 2, title: 'B' }] }],
    }
    dp().state.detail = { detail: project }
    const calls = installApi((path) => {
      if (path.startsWith('/project?')) return { detail: project }
      if (path === '/beats/reorder') {
        return { projectId: 'sp1', episode: { index: 1, title: '第一集', beats: [{ index: 1, title: 'B' }, { index: 2, title: 'A' }] }, removed: [] }
      }
      return {}
    })
    const def = dp().NODE_MAP['shot-split']!
    const body = dp().NODE_BODIES['shot-split']!
    body(project, def)
    await flush()
    expect(dp().NODE_ACTIONS['shot-split']).toBeTruthy()
    expect(body(project, def)).toContain('data-act="node:shot-split:save"')

    dp().NODE_ACTIONS['shot-split']!.up!(button(1))
    const dirtyHtml = body(project, def)
    expect(dirtyHtml).toContain(dp().t('node.splitUnsaved'))
    expect(dirtyHtml).not.toContain('data-act="node:shot-split:save" disabled')

    await dp().NODE_ACTIONS['shot-split']!.save!()
    const call = panelCall(calls, '/beats/reorder')
    expect(call?.body).toEqual({ projectId: 'sp1', episode: 1, order: [2, 1], removed: [] })
  })

  it('删除需确认，提交 removed；成功后重新读取项目', async () => {
    const project = {
      id: 'sp2',
      episodes: [{ index: 1, title: '第一集', beats: [{ index: 1, title: 'A' }, { index: 2, title: 'B' }, { index: 3, title: 'C' }] }],
    }
    dp().state.detail = { detail: project }
    const calls = installApi((path) => {
      if (path.startsWith('/project?')) return { detail: project }
      if (path === '/beats/reorder') {
        return { projectId: 'sp2', episode: { index: 1, title: '第一集', beats: [{ index: 1, title: 'A' }, { index: 2, title: 'C' }] }, removed: [2] }
      }
      return {}
    })
    try {
      const body = dp().NODE_BODIES['shot-split']!
      body(project, dp().NODE_MAP['shot-split']!)
      await flush()
      dp().NODE_ACTIONS['shot-split']!.remove!(button(1))
      // 确认框是自定义模态框（DP.confirm）：点击危险按钮确认。
      const confirmButton = document.querySelector('#dp-confirm-modal .btn.danger') as HTMLButtonElement | null
      expect(confirmButton).not.toBeNull()
      confirmButton!.click()
      await flush()
      await dp().NODE_ACTIONS['shot-split']!.save!()
    } finally {
      document.getElementById('dp-confirm-modal')?.remove()
    }
    expect(panelCall(calls, '/beats/reorder')?.body).toEqual({ projectId: 'sp2', episode: 1, order: [1, 3], removed: [2] })
    // 保存成功后重新读取项目（最后一次 /project 调用发生在 reorder 之后）。
    const paths = calls.map(call => call.path)
    expect(paths.indexOf('/beats/reorder')).toBeLessThan(paths.lastIndexOf(paths.filter(path => path.startsWith('/project?')).pop()!))
  })

  it('服务端拒绝时保留未保存标记并展示失败原因', async () => {
    const project = {
      id: 'sp3',
      episodes: [{ index: 1, title: '第一集', beats: [{ index: 1, title: 'A' }, { index: 2, title: 'B' }] }],
    }
    dp().state.detail = { detail: project }
    installApi((path) => {
      if (path.startsWith('/project?')) return { detail: project }
      if (path === '/beats/reorder') throw new Error('order 必须是本集 Beat 的完整排列')
      return {}
    })
    const body = dp().NODE_BODIES['shot-split']!
    body(project, dp().NODE_MAP['shot-split']!)
    await flush()
    dp().NODE_ACTIONS['shot-split']!.down!(button(0))
    await dp().NODE_ACTIONS['shot-split']!.save!()
    const html = body(project, dp().NODE_MAP['shot-split']!)
    expect(html).toContain('保存失败')
    expect(html).toContain('完整排列')
    expect(html).toContain(dp().t('node.splitUnsaved'))
  })
})

describe('audio-studio 设为分集配音', () => {
  function seedAudioState(projectId: string): void {
    dp().state.audioStudio = {
      catalog: [{ kind: 'music-create', title: '音乐生成', available: true, fields: [] }],
      catalogAt: Date.now(), catalogLoading: false, catalogTried: true, catalogError: '',
      models: {}, modelsLoading: false, modelsTried: true, modelsError: '',
      taskId: 't1',
      task: {
        id: 't1', projectId, kind: 'music-create', status: 'done',
        result: { audios: [{ relative: 'ep001/audio/m.mp3', name: 'm.mp3' }] },
      },
      polling: false, pollId: 0, submitting: false, uploading: '',
      dubbing: false, dubNote: '', error: '', status: '',
    }
  }

  it('把项目内相对音频路径写回所选 Beat 的 audioFile', async () => {
    const project = { id: 'au1', episodes: [{ index: 1, title: '第一集', beats: [{ index: 2, title: 'B' }] }] }
    dp().state.detail = { detail: project }
    dp().state.currentId = 'au1'
    dp().state.configs = { 'audio-studio': { 'audio-studio': { 'dub.episode': 1, 'dub.beat': 2 } } }
    seedAudioState('au1')
    const calls = installApi((path) => {
      if (path === '/beats/patch') return { projectId: 'au1', applied: [{ episode: 1, beat: 2 }], episodes: [] }
      return {}
    })
    const html = dp().NODE_BODIES['audio-studio']!()
    expect(html).toContain('data-act="node:audio-studio:dub"')

    await dp().NODE_ACTIONS['audio-studio']!.dub!()
    expect(panelCall(calls, '/beats/patch')?.body).toEqual({
      projectId: 'au1',
      patches: [{ episode: 1, beat: 2, fields: { audioFile: 'ep001/audio/m.mp3' } }],
    })
    expect(String(dp().state.audioStudio?.dubNote)).toContain('第 2 个 Beat')
  })

  it('产物属于工具工作区时不发请求，给出可操作原因', async () => {
    const project = { id: 'au2', episodes: [] }
    dp().state.detail = { detail: project }
    dp().state.currentId = 'au2'
    dp().state.configs = { 'audio-studio': { 'audio-studio': { 'dub.episode': 1, 'dub.beat': 1 } } }
    seedAudioState('__tools__')
    const calls = installApi(() => ({}))
    dp().NODE_BODIES['audio-studio']!()

    await dp().NODE_ACTIONS['audio-studio']!.dub!()
    expect(calls.some(call => call.path === '/beats/patch')).toBe(false)
    expect(String(dp().state.audioStudio?.error)).toBe(dp().t('node.audioDubOtherProject'))
  })

  it('结果里只有视频（如动态字幕）时不写回 audioFile', async () => {
    const project = { id: 'au3', episodes: [] }
    dp().state.detail = { detail: project }
    dp().state.currentId = 'au3'
    dp().state.configs = { 'audio-studio': { 'audio-studio': { 'dub.episode': 1, 'dub.beat': 1 } } }
    seedAudioState('au3')
    const studio = dp().state.audioStudio as Record<string, unknown>
    ;(studio.task as Record<string, unknown>).result = { videos: [{ relative: 'ep001/videos/sub.mp4' }] }
    const calls = installApi(() => ({}))
    dp().NODE_BODIES['audio-studio']!()

    await dp().NODE_ACTIONS['audio-studio']!.dub!()
    expect(calls.some(call => call.path === '/beats/patch')).toBe(false)
    expect(String(studio.error)).toBe(dp().t('node.audioDubNoAudio'))
  })
})

describe('post-pack 替换本镜视频', () => {
  function seedPostPack(): { calls: ApiCall[]; project: Record<string, unknown> } {
    const project = { id: 'pp1', episodes: [{ index: 2, title: '第二集', beats: [{ index: 3, title: '目标' }] }] }
    dp().state.detail = { detail: project }
    dp().state.currentId = 'pp1'
    dp().state.configs = { 'post-pack': { 'post-pack': { taskId: 't1', 'beat.episode': 2, 'beat.beat': 3 } } }
    const calls = installApi((path) => {
      if (path.startsWith('/assets?')) return { media: { videos: [], finals: [], enhanced: [], compose: [] }, library: { entries: [] } }
      if (path.startsWith('/tools/tasks')) return { tasks: [] }
      if (path.startsWith('/tools/task?')) {
        return {
          task: {
            id: 't1', projectId: 'pp1', kind: 'video-restore', status: 'done',
            result: { videos: [{ relative: 'ep002/post/v.mp4', from: '0', to: '5' }] },
          },
        }
      }
      if (path === '/beats/patch') return { projectId: 'pp1', applied: [{ episode: 2, beat: 3 }], episodes: [] }
      return {}
    })
    return { calls, project }
  }

  it('把结果视频写回所选 Beat 的 videoFile，只提交当前 Beat', async () => {
    const { calls, project } = seedPostPack()
    const body = dp().NODE_BODIES['post-pack']!
    body(project, dp().NODE_MAP['post-pack']!)
    await flush()
    await flush()
    const html = body(project, dp().NODE_MAP['post-pack']!)
    expect(html).toContain('data-act="node:post-pack:replace"')
    expect(html).toContain(dp().t('node.ppReplaceHint'))

    await dp().NODE_ACTIONS['post-pack']!.replace!()
    const call = panelCall(calls, '/beats/patch')
    expect(call?.body).toEqual({
      projectId: 'pp1',
      patches: [{ episode: 2, beat: 3, fields: { videoFile: 'ep002/post/v.mp4' } }],
    })
    expect(html).not.toContain('data-act="node:post-pack:replace" disabled')
  })

  it('没有项目或产物属于别的项目时按钮禁用并说明', async () => {
    dp().state.detail = null
    const noProject = dp().NODE_BODIES['post-pack']!(null, dp().NODE_MAP['post-pack']!)
    expect(noProject).toContain(dp().t('node.ppNeedProject'))

    const project = { id: 'pp2', episodes: [] }
    dp().state.detail = { detail: project }
    dp().state.currentId = 'pp2'
    dp().state.configs = { 'post-pack': { 'post-pack': { taskId: 't2', 'beat.episode': 1, 'beat.beat': 1 } } }
    const calls = installApi((path) => {
      if (path.startsWith('/assets?')) return { media: {}, library: { entries: [] } }
      if (path.startsWith('/tools/tasks')) return { tasks: [] }
      if (path.startsWith('/tools/task?')) {
        return { task: { id: 't2', projectId: '__tools__', kind: 'video-restore', status: 'done', result: { videos: [{ relative: 'videos/v.mp4' }] } } }
      }
      return {}
    })
    const body = dp().NODE_BODIES['post-pack']!
    body(project, dp().NODE_MAP['post-pack']!)
    await flush()
    await flush()
    const html = body(project, dp().NODE_MAP['post-pack']!)
    expect(html).toContain('data-act="node:post-pack:replace" disabled')
    expect(html).toContain(dp().t('node.ppReplaceOtherProject'))

    await dp().NODE_ACTIONS['post-pack']!.replace!()
    expect(calls.some(call => call.path === '/beats/patch')).toBe(false)
  })
})
