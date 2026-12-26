// @vitest-environment jsdom
// 创作页与创作设置：工作台的「创作」卡片能打开设置表单，表单读取 daily/creation/status 并调用 daily/creation/save 保存。
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 面板源码是 TS 但不含模块值语句：去掉纯类型导入后转译成浏览器脚本再 eval。 */
const runScript = (source: string): void => {
  window.eval(ts.transpileModule(source.replace(/^import\s+type\b[^\n]*\r?\n/gm, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    .outputText
    .replace(/^export \{\};?[ \t]*\r?\n?/gm, ''))
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolveTimer => setTimeout(resolveTimer, 0))
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => data }
}

const panelDir = (): string => {
  const dir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'app.ts')))
  if (!dir) throw new Error('panel directory not found')
  return dir
}

const dictionary = (): Record<string, string> =>
  (window as unknown as { InsightLocales?: { zh?: Record<string, string> } }).InsightLocales?.zh || {}
const zhText = (key: string): string => dictionary()[key] || key

interface CreationStatus {
  root: string
  settingsFile: string
  projectsDir: string
  settings: Record<string, unknown>
  warnings: string[]
  importedFromLegacy: boolean
}

function defaultStatus (): CreationStatus {
  return {
    root: 'C:/Users/test/.dsh/awbotdsh-ecosystem/creations',
    settingsFile: 'C:/Users/test/.dsh/awbotdsh-ecosystem/creations/settings.json',
    projectsDir: 'C:/Users/test/.dsh/awbotdsh-ecosystem/creations/projects',
    settings: {
      appearance: 'follow', workspaceDir: 'C:/Users/test/.dsh/awbotdsh-ecosystem/creations/projects', aipddcutDir: '',
      textSelection: null, imageModel: '', videoModel: '', ttsModel: '', ttsVoice: 'alloy', musicModel: '',
      embeddingModel: '', enhanceModel: '', model3dModel: '', aspectRatio: '9:16', videoResolution: '720p',
      mediaConcurrency: 2, targetEpisodes: 12, targetBeats: 18,
    },
    warnings: [],
    importedFromLegacy: false,
  }
}

interface CreationProjectSummary {
  id: string
  title: string
  sourceChars: number
  hasSource: boolean
  createdAt: string
  updatedAt: string
  aspectRatio: string
  targetEpisodes: number
  targetBeats: number
  chapters: number
  episodes: number
  characters: number
  scenes: number
}

interface CreationFetch {
  status: CreationStatus
  projects: CreationProjectSummary[]
  sources: Record<string, string>
  calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }>
}

function creationFetch (status: CreationStatus = defaultStatus()): CreationFetch {
  const state: CreationFetch = { status, projects: [], sources: {}, calls: [] }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
    const parsed = new URL(url, 'http://localhost')
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null
    state.calls.push({ url, method: init?.method || 'GET', body })
    if (url.includes('/daily/creation/status')) return json({ ...state.status, settings: { ...state.status.settings } })
    if (url.includes('/daily/creation/save')) {
      state.status.settings = { ...state.status.settings, ...(body || {}) }
      return json(state.status.settings)
    }
    if (url.includes('/daily/creation/projects')) return json({ projects: state.projects, warnings: [] })
    if (url.includes('/daily/creation/project/create')) {
      const rawTitle = body?.title
      const id = typeof rawTitle === 'string' && rawTitle ? rawTitle : '未命名'
      const title = id
      const rawSource = body?.source
      const source = typeof rawSource === 'string' ? rawSource : ''
      state.sources[id] = source
      state.projects.unshift({
        id, title, sourceChars: source.length, hasSource: source.length > 0,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        aspectRatio: state.status.settings.aspectRatio as string, targetEpisodes: 12, targetBeats: 18,
        chapters: 1, episodes: 0, characters: 0, scenes: 0,
      })
      return json({ id, title })
    }
    if (url.includes('/daily/creation/project') && init?.method !== 'POST') {
      const id = parsed.searchParams.get('id') || ''
      const summary = state.projects.find(item => item.id === id)
      if (!summary) return json(null)
      const detail = {
        version: 2, schemaVersion: 1, id, title: summary.title,
        createdAt: summary.createdAt, updatedAt: summary.updatedAt, sourceFile: 'source.txt',
        sourceChars: summary.sourceChars, chapters: [], characters: [], scenes: [], props: [], episodes: [],
        style: {
          aspectRatio: summary.aspectRatio, targetEpisodes: summary.targetEpisodes,
          targetBeats: summary.targetBeats, genre: '', tone: '',
        },
        stages: { ingest: 'pending', episodes: 'pending', plan: 'pending', prompts: 'pending', media: 'pending', compose: 'pending', export: 'pending' },
      }
      return json({ project: summary, detail, source: state.sources[id] || '' })
    }
    if (url.includes('/daily/creation/project/style') || url.includes('/daily/creation/project/source')) {
      return json({ ok: true })
    }
    if (url.includes('/daily/creation/project/remove')) {
      const id = typeof body?.id === 'string' ? body.id : ''
      state.projects = state.projects.filter(item => item.id !== id)
      return json({ removed: true, id })
    }
    if (url.includes('/daily/creation/toolbox/catalog')) {
      return json({
        tools: [
          { kind: 'oral-script', title: '口播稿', desc: '写口播稿', available: true, fields: [] },
          { kind: 'video-idea', title: '短视频选题', desc: '生成选题', available: false, fields: [] },
        ],
        groups: {}, nav: [],
      })
    }
    if (url.includes('/daily/creation/toolbox/run')) {
      const input = (body?.input || {}) as Record<string, unknown>
      const topic = typeof input.topic === 'string' ? input.topic : ''
      return json({ kind: body?.kind, title: '口播稿', content: '口播结果：' + topic, format: 'markdown' })
    }
    if (url.includes('/daily/creation/comfyui/settings')) {
      return json({
        settings: { serverUrl: 'http://127.0.0.1:8188', autoConnect: true, timeoutMs: 30000 },
        file: 'C:/Users/test/.dsh/awbotdsh-ecosystem/creations/comfyui/settings.json',
      })
    }
    if (url.includes('/daily/creation/comfyui/save')) {
      return json({ serverUrl: body?.serverUrl, autoConnect: body?.autoConnect, timeoutMs: body?.timeoutMs })
    }
    if (url.includes('/daily/creation/comfyui/probe')) {
      return json({ ok: true, serverUrl: 'http://127.0.0.1:8188', detail: 'ComfyUI 已连接' })
    }
    if (url.includes('/daily/creation/aipddcut/drafts')) {
      return json({
        root: 'C:/Users/test/.dsh/awbotdsh-aipddcut', exists: true,
        drafts: [{ name: '草稿A', path: 'C:/Users/test/.dsh/awbotdsh-aipddcut/草稿A', kind: 'dir', bytes: 0, updatedAt: '2026-01-01T00:00:00.000Z' }],
      })
    }
    if (url.includes('/daily/creation/image/catalog')) {
      return json({ imageModel: 'img-1', aspectRatio: '9:16', size: '1024x1536', mediaAvailable: true })
    }
    if (url.includes('/daily/creation/image/list')) {
      return json({ items: [{ kind: 'image', id: 'image:img-1', title: '已生成.png', source: 'generate', size: 12, createdAt: '2026-01-01T00:00:00.000Z' }] })
    }
    if (url.includes('/daily/creation/image/generate')) {
      return json({
        artifact: { kind: 'image', id: 'image:img-2', title: '新图片.png' },
        model: 'img-1', prompt: body?.prompt,
      })
    }
    if (url.includes('/daily/creation/prompts/save')) {
      return json({
        projectId: parsed.searchParams.get('id') || '',
        items: [{ key: 'story.style', group: 'text', default: '默认', value: typeof body?.value === 'string' && body.value ? body.value : '默认', isOverridden: body?.reset !== true }],
      })
    }
    if (url.includes('/daily/creation/prompts')) {
      return json({
        projectId: parsed.searchParams.get('id') || '',
        items: [{ key: 'story.style', group: 'text', default: '默认', value: '默认', isOverridden: false }],
      })
    }
    if (url.includes('/daily/creation/story/prompt') || url.includes('/daily/creation/script/prompt')) {
      return json({
        prompt: { system: '系统提示', user: '用户提示：' + (parsed.searchParams.get('episode') || '') },
        episode: { index: 1, title: '第 1 集', summary: '', keyEvents: [], hook: '', story: '' },
      })
    }
    if (url.includes('/daily/creation/story/write')) {
      return json({ raw: '雨夜里，他终于推开了门。' })
    }
    if (url.includes('/daily/creation/episodes')) {
      return json({
        project: {}, episodes: [{ index: 1, title: '第 1 集', summary: '', keyEvents: [], hook: '', story: '', beats: [] }],
      })
    }
    if (url.includes('/daily/creation/episode/story')) {
      return json({ episode: { index: 1, title: '第 1 集', story: '雨夜里，他终于推开了门。' } })
    }

    return json({})
  }))
  return state
}

/** 加载面板脚本并点击工作台的「创作」卡片。 */
async function openCreation (): Promise<void> {
  const dir = panelDir()
  const files = ['locales.ts', 'word-editor.ts', 'excel-editor.ts', 'ppt-editor.ts', 'artifact-image.ts', 'artifact-preview.ts', 'creation-views.ts', 'daily-views.ts', 'app.ts']
  const sources = await Promise.all(files.map(file => readFile(join(dir, file), 'utf8')))
  window.history.pushState({}, '', '/intelligent-work/daily')
  for (const source of sources) runScript(source)
  await flush()
  const title = zhText('daily.creationTitle')
  const card = [...document.querySelectorAll<HTMLElement>('.feature-card')].find(node => (node.textContent || '').includes(title))
  if (!card) throw new Error('creation card missing')
  const action = card.querySelector('button')
  if (!action) throw new Error('creation card button missing')
  action.click()
  await flush()
  await flush()
}

const inputById = (id: string): HTMLInputElement | HTMLSelectElement => {
  const node = document.getElementById(id)
  if (!node) throw new Error(`input missing: ${id}`)
  return node as HTMLInputElement | HTMLSelectElement
}

const buttonByText = (text: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text)
  if (!found) throw new Error(`button missing: ${text}`)
  return found
}

const windowMessageListeners: Array<{ listener: EventListenerOrEventListenerObject; options?: boolean | AddEventListenerOptions | undefined }> = []
const nativeAddEventListener = window.addEventListener.bind(window)
const nativeRemoveEventListener = window.removeEventListener.bind(window)

beforeEach(() => {
  const host = window as unknown as Record<string, unknown>
  host.AwbotdshInsightArtifactPreview = undefined
  host.AwbotdshInsightArtifactImage = undefined
  host.AwbotdshInsightCreationViews = undefined
  host.AwbotdshInsightDailyViews = undefined
  host.AwbotdshInsightWordEditor = undefined
  host.AwbotdshInsightExcelEditor = undefined
  host.AwbotdshInsightPptEditor = undefined
  host.__awbotdshDailyViews = undefined
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if (type === 'message') windowMessageListeners.push({ listener, options })
    nativeAddEventListener(type, listener, options)
  })
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  window.history.pushState({}, '', '/intelligent-work/daily')
  window.localStorage.clear()
  vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
})

afterEach(() => {
  for (const entry of windowMessageListeners) nativeRemoveEventListener('message', entry.listener, entry.options)
  windowMessageListeners.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.pushState({}, '', '/intelligent-work')
})

describe('creation workbench page', () => {
  it('opens the creation card, loads status and renders the settings form', async () => {
    const fetchState = creationFetch()
    await openCreation()
    expect(fetchState.calls.some(call => call.url.includes('/daily/creation/status'))).toBe(true)
    expect(document.body.textContent).toContain('C:/Users/test/.dsh/awbotdsh-ecosystem/creations')
    expect(inputById('creation-aspect-ratio').value).toBe('9:16')
    expect(inputById('creation-target-episodes').value).toBe('12')
    // 旧插件导入提示只在 importedFromLegacy 时显示。
    expect(document.body.textContent).not.toContain(zhText('daily.creationImported'))
  })

  it('shows the legacy import notice and warnings when present', async () => {
    const status = defaultStatus()
    status.importedFromLegacy = true
    status.warnings = ['旧创作设置文件不是合法 JSON，已忽略']
    creationFetch(status)
    await openCreation()
    expect(document.body.textContent).toContain(zhText('daily.creationImported'))
    expect(document.body.textContent).toContain('旧创作设置文件不是合法 JSON，已忽略')
  })

  it('submits the form values through daily/creation/save and reloads status', async () => {
    const fetchState = creationFetch()
    await openCreation()
    const ratio = inputById('creation-aspect-ratio')
    ratio.value = '16:9'
    const episodes = inputById('creation-target-episodes')
    episodes.value = '24'
    buttonByText(zhText('common.save')).click()
    await flush()
    await flush()
    const saveCall = fetchState.calls.find(call => call.url.includes('/daily/creation/save'))
    expect(saveCall).toBeDefined()
    expect(saveCall?.method).toBe('POST')
    expect(saveCall?.body).toMatchObject({ aspectRatio: '16:9', targetEpisodes: 24 })
    expect(fetchState.calls.filter(call => call.url.includes('/daily/creation/status')).length).toBeGreaterThanOrEqual(2)
    expect(inputById('creation-aspect-ratio').value).toBe('16:9')
  })

  it('saves model selections, stage and storage fields from the extended settings form', async () => {
    const fetchState = creationFetch()
    await openCreation()
    inputById('creation-text-selection-provider').value = 'p1'
    inputById('creation-text-selection-model').value = 'm1'
    inputById('creation-repair-selection-provider').value = 'p2'
    inputById('creation-repair-selection-model').value = 'm2'
    inputById('creation-vision-selection-model').value = 'm3'
    inputById('creation-stage-fps').value = '30'
    inputById('creation-stage-duration').value = '30'
    inputById('creation-asset-channel').value = 'aliyun'
    const tosEnabled = document.getElementById('creation-tos-enabled') as HTMLInputElement
    tosEnabled.checked = true
    const syncLocal = document.getElementById('creation-sync-local') as HTMLInputElement
    syncLocal.checked = false
    buttonByText(zhText('common.save')).click()
    await flush()
    await flush()
    const saveCall = fetchState.calls.find(call => call.url.includes('/daily/creation/save'))
    expect(saveCall?.body).toMatchObject({
      textSelection: { provider: 'p1', model: 'm1' },
      repairSelection: { provider: 'p2', model: 'm2' },
      // provider 为空时不算有效选择。
      visionSelection: null,
      stageFps: 30,
      stageDurationSeconds: 30,
      assetChannel: 'aliyun',
      tosEnabled: true,
      artifactSync: { project: true, local: false, cloud: true },
    })
  })

  it('creates a creation project from the workbench and opens its detail page', async () => {
    const fetchState = creationFetch()
    await openCreation()
    const titleInput = inputById('creation-new-title')
    titleInput.value = '雨夜短剧'
    const sourceInput = document.getElementById('creation-new-source') as HTMLTextAreaElement
    sourceInput.value = '第一章 开端\n内容'
    buttonByText(zhText('daily.creationProjectCreate')).click()
    await flush()
    await flush()
    await flush()
    const createCall = fetchState.calls.find(call => call.url.includes('/daily/creation/project/create'))
    expect(createCall?.body).toMatchObject({ title: '雨夜短剧', source: '第一章 开端\n内容' })
    expect(document.querySelector('.creation-project')).not.toBeNull()
    expect(document.body.textContent).toContain('雨夜短剧')
    expect(document.getElementById('creation-project-aspect')).not.toBeNull()
    expect(document.body.textContent).toContain('第一章 开端\n内容')
  })

  it('lists existing creation projects and opens one from the table', async () => {
    const fetchState = creationFetch()
    fetchState.projects = [{
      id: '已有项目', title: '已有项目', sourceChars: 4, hasSource: true,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
      aspectRatio: '16:9', targetEpisodes: 12, targetBeats: 18, chapters: 2, episodes: 0, characters: 1, scenes: 0,
    }]
    fetchState.sources['已有项目'] = '正文内容'
    await openCreation()
    expect(document.body.textContent).toContain('已有项目')
    expect(document.body.textContent).toContain('2 / 0 / 1')
    const link = [...document.querySelectorAll<HTMLAnchorElement>('a.link')].find(node => node.textContent === '已有项目')
    if (!link) throw new Error('project link missing')
    link.click()
    await flush()
    await flush()
    expect(document.querySelector('.creation-project')).not.toBeNull()
    expect((document.getElementById('creation-project-aspect') as HTMLSelectElement | null)?.value).toBe('16:9')
  })

  it('opens the creation page from a ?view=creation deep link', async () => {
    const fetchState = creationFetch()
    const dir = panelDir()
    const files = ['locales.ts', 'word-editor.ts', 'excel-editor.ts', 'ppt-editor.ts', 'artifact-image.ts', 'artifact-preview.ts', 'creation-views.ts', 'daily-views.ts', 'app.ts']
    const sources = await Promise.all(files.map(file => readFile(join(dir, file), 'utf8')))
    window.history.pushState({}, '', '/intelligent-work/daily?view=creation')
    for (const source of sources) runScript(source)
    await flush()
    await flush()
    expect(fetchState.calls.some(call => call.url.includes('/daily/creation/status'))).toBe(true)
    expect(document.body.textContent).toContain(zhText('daily.creationTitle'))
    expect(document.getElementById('creation-aspect-ratio')).not.toBeNull()
  })

  it('deletes a creation project after confirmation and returns to the list', async () => {
    const fetchState = creationFetch()
    fetchState.projects = [{
      id: '待删项目', title: '待删项目', sourceChars: 2, hasSource: true,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
      aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18, chapters: 1, episodes: 0, characters: 0, scenes: 0,
    }]
    fetchState.sources['待删项目'] = '正文'
    await openCreation()
    const link = [...document.querySelectorAll<HTMLAnchorElement>('a.link')].find(node => node.textContent === '待删项目')
    if (!link) throw new Error('project link missing')
    link.click()
    await flush()
    await flush()
    expect(document.querySelector('.creation-project')).not.toBeNull()
    buttonByText(zhText('common.delete')).click()
    await flush()
    // 确认弹窗里的「删除」按钮。
    const modal = document.getElementById('modal-root') as HTMLElement
    const confirm = [...modal.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === zhText('common.delete'))
    if (!confirm) throw new Error('confirm button missing')
    confirm.click()
    await flush()
    await flush()
    await flush()
    const removeCall = fetchState.calls.find(call => call.url.includes('/daily/creation/project/remove'))
    expect(removeCall?.body).toEqual({ id: '待删项目' })
    expect(document.querySelector('.creation-project')).toBeNull()
  })

  it('posts the daily-creation ai-surface open request from the creation page', async () => {
    creationFetch()
    await openCreation()
    const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
    const originalParent = window.parent
    Object.defineProperty(window, 'parent', { value: { postMessage: postSpy }, configurable: true })
    try {
      const agent = document.querySelector<HTMLButtonElement>('.ai-agent-btn[data-ai-surface-toggle="daily-creation"]')
      if (!agent) throw new Error('ai agent button missing')
      agent.click()
      expect(postSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'awbotdsh-ai-surface:open', kind: 'daily-creation' }),
        window.location.origin,
      )
    } finally {
      Object.defineProperty(window, 'parent', { value: originalParent, configurable: true })
      postSpy.mockRestore()
    }
  })

  it('runs a toolbox tool and shows its result', async () => {
    const fetchState = creationFetch()
    await openCreation()
    expect(document.body.textContent).toContain(zhText('daily.creationToolboxTitle'))
    const kind = inputById('creation-toolbox-kind') as HTMLSelectElement
    kind.value = 'oral-script'
    kind.dispatchEvent(new Event('change'))
    await flush()
    const topic = document.getElementById('creation-toolbox-topic') as HTMLTextAreaElement
    if (!topic) throw new Error('toolbox topic missing')
    topic.value = '旅行收纳'
    const requirement = inputById('creation-toolbox-requirement') as HTMLInputElement
    requirement.value = '更口语'
    buttonByText(zhText('daily.creationToolboxRun')).click()
    await flush()
    await flush()
    const runCall = fetchState.calls.find(call => call.url.includes('/daily/creation/toolbox/run'))
    expect(runCall?.body).toMatchObject({ kind: 'oral-script', input: { topic: '旅行收纳', requirement: '更口语' } })
    expect(document.body.textContent).toContain('口播结果：旅行收纳')
  })

  it('saves and probes ComfyUI settings and lists AIPDDCut drafts', async () => {
    const fetchState = creationFetch()
    await openCreation()
    // 首次进入时 load() 会同时拉取工具箱 / ComfyUI / 图片 / 剪辑草稿，等异步列表都落地后再操作表单。
    await flush()
    await flush()
    expect(inputById('creation-comfy-server').value).toBe('http://127.0.0.1:8188')
    ;(inputById('creation-comfy-server') as HTMLInputElement).value = 'http://10.0.0.2:9000'
    buttonByText(zhText('daily.creationComfySave')).click()
    await flush()
    await flush()
    const saveCall = fetchState.calls.find(call => call.url.includes('/daily/creation/comfyui/save'))
    expect(saveCall?.body).toMatchObject({ serverUrl: 'http://10.0.0.2:9000', autoConnect: true, timeoutMs: 30000 })
    buttonByText(zhText('daily.creationComfyProbe')).click()
    await flush()
    await flush()
    expect(document.body.textContent).toContain('ComfyUI 已连接')
    expect(document.body.textContent).toContain(zhText('daily.creationCutTitle'))
    expect(document.body.textContent).toContain('草稿A')
    expect(document.body.textContent).toContain(zhText('daily.creationCutKindDir'))
  })

  it('generates an image through the creation image panel and refreshes the image library', async () => {
    const fetchState = creationFetch()
    await openCreation()
    expect(document.body.textContent).toContain(zhText('daily.creationImageTitle'))
    expect(document.body.textContent).toContain('已生成.png')
    const prompt = document.getElementById('creation-image-prompt') as HTMLTextAreaElement
    if (!prompt) throw new Error('image prompt missing')
    prompt.value = '雨夜霓虹街道'
    ;(inputById('creation-image-name') as HTMLInputElement).value = '封面'
    buttonByText(zhText('daily.creationImageGenerate')).click()
    await flush()
    await flush()
    const generateCall = fetchState.calls.find(call => call.url.includes('/daily/creation/image/generate'))
    expect(generateCall?.body).toMatchObject({ prompt: '雨夜霓虹街道', name: '封面' })
    expect(fetchState.calls.filter(call => call.url.includes('/daily/creation/image/list')).length).toBeGreaterThanOrEqual(2)
  })

  it('loads story and storyboard prompts for an episode and writes the story text', async () => {
    const fetchState = creationFetch()
    fetchState.projects = [{
      id: '故事项目', title: '故事项目', sourceChars: 4, hasSource: true,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
      aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18, chapters: 1, episodes: 0, characters: 0, scenes: 0,
    }]
    fetchState.sources['故事项目'] = '正文'
    await openCreation()
    const link = [...document.querySelectorAll<HTMLAnchorElement>('a.link')].find(node => node.textContent === '故事项目')
    if (!link) throw new Error('project link missing')
    link.click()
    await flush()
    await flush()
    expect(document.body.textContent).toContain(zhText('daily.creationPromptsTitle'))
    ;(inputById('creation-story-episode') as HTMLInputElement).value = '2'
    buttonByText(zhText('daily.creationStoryLoadPrompt')).click()
    await flush()
    await flush()
    const storyGet = fetchState.calls.find(call => call.url.includes('/daily/creation/story/prompt'))
    expect(storyGet?.url).toContain('episode=2')
    expect(fetchState.calls.some(call => call.url.includes('/daily/creation/script/prompt'))).toBe(true)
    expect(document.body.textContent).toContain(zhText('daily.creationStoryStoryPrompt'))
    expect(document.body.textContent).toContain(zhText('daily.creationStoryScriptPrompt'))
    buttonByText(zhText('daily.creationStoryWrite')).click()
    await flush()
    await flush()
    const writeCall = fetchState.calls.find(call => call.url.includes('/daily/creation/story/write'))
    expect(writeCall?.body).toMatchObject({ id: '故事项目', episode: 2 })
    expect(document.body.textContent).toContain('雨夜里，他终于推开了门。')
    expect(document.body.textContent).toContain(zhText('daily.creationStoryEpisodes'))
    // 生成的故事稿可以保存回该集。
    buttonByText(zhText('daily.creationStorySave')).click()
    await flush()
    await flush()
    const saveCall = fetchState.calls.find(call => call.url.includes('/daily/creation/episode/story'))
    expect(saveCall?.body).toMatchObject({ id: '故事项目', episode: 2, story: '雨夜里，他终于推开了门。' })
  })

  it('saves and resets a prompt preset', async () => {
    const fetchState = creationFetch()
    fetchState.projects = [{
      id: '预设项目', title: '预设项目', sourceChars: 2, hasSource: true,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
      aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18, chapters: 1, episodes: 0, characters: 0, scenes: 0,
    }]
    fetchState.sources['预设项目'] = '正文'
    await openCreation()
    const link = [...document.querySelectorAll<HTMLAnchorElement>('a.link')].find(node => node.textContent === '预设项目')
    if (!link) throw new Error('project link missing')
    link.click()
    await flush()
    await flush()
    const textarea = document.getElementById('creation-prompt-story.style') as HTMLTextAreaElement
    if (!textarea) throw new Error('prompt textarea missing')
    textarea.value = '自定义风格'
    const saveButtons = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .filter(node => node.textContent === zhText('daily.creationPromptsSave'))
    if (!saveButtons.length) throw new Error('prompt save button missing')
    saveButtons[0]!.click()
    await flush()
    await flush()
    const saveCall = fetchState.calls.find(call => call.url.includes('/daily/creation/prompts/save'))
    expect(saveCall?.body).toMatchObject({ id: '预设项目', key: 'story.style', value: '自定义风格', reset: false })
  })

  it('renders the creation section in daily settings', async () => {
    creationFetch()
    const dir = panelDir()
    const files = ['locales.ts', 'word-editor.ts', 'excel-editor.ts', 'ppt-editor.ts', 'artifact-image.ts', 'artifact-preview.ts', 'creation-views.ts', 'daily-views.ts', 'app.ts']
    const sources = await Promise.all(files.map(file => readFile(join(dir, file), 'utf8')))
    window.history.pushState({}, '', '/intelligent-work/daily?view=settings')
    for (const source of sources) runScript(source)
    await flush()
    await flush()
    expect(document.body.textContent).toContain(zhText('daily.creationTitle'))
  })
})
