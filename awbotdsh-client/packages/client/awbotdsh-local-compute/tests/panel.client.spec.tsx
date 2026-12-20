// @vitest-environment jsdom
/**
 * 设置 → 应用与基础设置 → 本地算力：用替身控制面渲染面板，
 * 锁住关键控件（Key 状态、运行时、sidecar、接单、能力表、诊断、Docker）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalComputeCard } from '../src/client/panel.tsx'
import { zh, type LocalComputeKey } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const t = (key: LocalComputeKey, params?: Record<string, unknown>): string => {
  const text = zh[key] ?? key
  return params ? Object.entries(params).reduce((acc, [name, value]) => acc.replace(`{${name}}`, String(value)), text) : text
}

/** 切换主面板分区页签。 */
const openMainTab = (name: '基础面板' | '算力配置' | '模型能力' | '接单日志'): void => {
  fireEvent.click(screen.getByRole('tab', { name }))
}

/** 控制面替身：按动作返回固定快照。 */
interface TestCapability {
  key: string; label: string; description?: string; kinds?: readonly string[]
  models?: ReadonlyArray<{ id: string; name: string; type: string; format: string; status?: string; missing?: boolean }>
  retryPolicy?: { maxRetries?: number; leaseSeconds?: number; executionTimeoutSecs?: number }
}

const snapshot: {
  key: { configured: boolean; masked: string }
  runtimes: Array<{ runtime: string; probe: { url: string; online: boolean; detail?: string }; managed: boolean; installed?: boolean; version?: string }>
  sidecar: { configured: boolean; running: boolean; devicePubKeyPrefix: string; reason?: string }
  session: { phase: string; accepting: boolean; reason: string }
  capabilities: Array<{ capability: TestCapability; available: boolean; reason: string }>
  device: { name: string; nodeId: string; machineCode: string; hostname: string; platform: string; arch: string; cpus: number; memoryGB: number; registeredId: string }
  capabilityTest: null
  defaultModel: string
  comfyui: {
    installed: boolean; version: string; path: string
    environment: { installed: boolean; python: string; venvDir: string }
  }
} = {
  key: { configured: true, masked: 'sk-****abcd' },
  runtimes: [
    { runtime: 'ollama', probe: { url: 'http://127.0.0.1:11434', online: true, detail: '2 个模型' }, managed: false },
    { runtime: 'comfyui', probe: { url: 'http://127.0.0.1:8188', online: false }, managed: false, installed: true, version: '0.49.0' },
  ],
  sidecar: { configured: true, running: false, devicePubKeyPrefix: 'devpubprefix1', reason: '' },
  session: { phase: 'closed', accepting: false, reason: '' },
  capabilities: [
    { capability: { key: 'local_llm', label: '本地大模型' }, available: true, reason: '' },
    { capability: { key: 'local_comfy_image', label: '本地图像生成' }, available: false, reason: 'ComfyUI 未运行' },
  ],
  device: {
    name: 'AWBotDSH Local Compute', nodeId: 'node-1', machineCode: 'abcd1234ef56',
    hostname: 'host', platform: 'win32', arch: 'x64', cpus: 8, memoryGB: 16, registeredId: '',
  },
  capabilityTest: null,
  defaultModel: 'qwen2.5:0.5b',
  comfyui: {
    installed: true, version: '0.49.0', path: 'C:/data/comfyui/source',
    environment: { installed: true, python: 'C:/data/comfyui/venv/Scripts/python.exe', venvDir: 'C:/data/comfyui/venv' },
  },
}

function stubFetch(
  overrides: Partial<typeof snapshot> = {},
  models = [{ name: 'qwen2.5:0.5b', sizeBytes: 2 * 1024 ** 2 }],
  actions: Record<string, unknown | ((payload: Record<string, unknown>) => unknown)> = {},
): ReturnType<typeof vi.fn> {
  const body = { ...snapshot, ...overrides }
  const mock = vi.fn(async (_url: string, init?: RequestInit) => {
    const payload = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
    const action = typeof payload.action === 'string' ? payload.action : ''
    if (action && Object.hasOwn(actions, action)) {
      const handler = actions[action]
      const responseBody = typeof handler === 'function' ? handler(payload) : handler
      return new Response(JSON.stringify(responseBody ?? {}), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const defaultComfyCheck = {
      sourceInstalled: true, localVersion: body.comfyui.version, latestVersion: body.comfyui.version,
      sourcePath: body.comfyui.path, updateAvailable: false, checkedAt: new Date().toISOString(),
    }
    const responseBody = action === 'listModels' ? { models }
      : action === 'recentTasks' ? { tasks: [] }
        : action === 'pullProgress' ? { progress: null }
          : action === 'modelDownloadStatus' ? { downloads: {} }
            : action === 'comfyuiUpdateCheck' ? defaultComfyCheck
              : action === 'comfyuiUpdateStatus' ? { phase: 'idle', status: '未更新', received: 0, total: null, percent: null }
                : action === 'dockerInfo' ? { available: false }
                  : action === 'storage' ? { path: 'D:/d', bytes: 1024, files: 1 }
                    : action === 'logs' ? { lines: [] }
                      : action === 'ports' ? { ports: [] }
                        : body
    return new Response(JSON.stringify(responseBody), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

describe('本地算力面板', () => {
  it('「去 API 与平台连接」按钮调用宿主的打开设置回调，而不是写无效路由', async () => {
    stubFetch()
    const opened: string[] = []
    render(<LocalComputeCard t={t as never} onOpenApiSettings={() => { opened.push('api') }} />)
    await waitFor(() =>{  expect(screen.getByText(/sk-\*\*\*\*abcd/)).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: '去「API 与平台连接」设置' }))
    expect(opened).toEqual(['api'])
  })

  it('Key 已配置但 CLI 未登录时，基础面板显示登录入口并由服务端自动登录', async () => {
    stubFetch({}, undefined, {
      aipddCliStatus: {
        available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: false, running: false,
        processStatus: '', error: '', capabilities: [], dataDir: 'C:/Users/demo/.aipdd',
      },
    })
    render(<LocalComputeCard t={t as never} />)
    // 登录入口应在基础面板可见，而不是接单日志。
    expect(await screen.findByRole('button', { name: '登录 AIPDD' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '基础面板' }).getAttribute('aria-selected')).toBe('true')
  })

  it('AIPDD API Key 与共享算力接单合并为一张卡片，并提供接单总开关', async () => {
    const fetchMock = stubFetch({}, undefined, {
      aipddCliStatus: {
        available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: true, running: false,
        processStatus: '', error: '',
        capabilities: [{ capability: 'funasr', taskType: 'transcription', executor: 'funasr', localReady: true, localCode: '', localMessage: '', trialId: null }],
        dataDir: 'C:/Users/demo/.aipdd',
      },
      aipddCliStart: {
        available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: true, running: true,
        processStatus: '', error: '', capabilities: [], dataDir: 'C:/Users/demo/.aipdd',
      },
      aipddCliStop: {
        available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: true, running: false,
        processStatus: '', error: '', capabilities: [], dataDir: 'C:/Users/demo/.aipdd',
      },
    })
    render(<LocalComputeCard t={t as never} />)
    const card = await screen.findByRole('switch', { name: '开启共享算力接单' })
    expect(card.getAttribute('aria-checked')).toBe('false')
    // 同一张卡片里同时有 Key 状态与接单面板。
    const container = screen.getByText(/AIPDD API Key · 共享算力接单/).closest('[data-role="aipdd-key-accepting"]') as HTMLElement
    expect(container).toBeTruthy()
    fireEvent.click(card)
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([, init]) => String(init?.body).includes('"action":"aipddCliStart"'))
      expect(call).toBeTruthy()
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ action: 'aipddCliStart', capability: 'funasr' })
    })
  })

  it('基础面板的 AIPDD API Key 输入框与登录按钮：输入 Key 后点击登录会提交该 Key', async () => {
    const fetchMock = stubFetch({}, undefined, {
      aipddCliStatus: {
        available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: false, running: false,
        processStatus: '', error: '', capabilities: [], dataDir: 'C:/Users/demo/.aipdd',
      },
      aipddCliLogin: {
        available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: true, running: false,
        processStatus: '', error: '', capabilities: [], dataDir: 'C:/Users/demo/.aipdd',
      },
    })
    render(<LocalComputeCard t={t as never} />)
    const input = await screen.findByLabelText('AIPDD API Key') as HTMLInputElement
    expect(input.type).toBe('password')
    fireEvent.change(input, { target: { value: 'sk-new-key' } })
    fireEvent.click(screen.getByRole('button', { name: '登录 AIPDD' }))
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([, init]) => String(init?.body).includes('"action":"aipddCliLogin"'))
      expect(call).toBeTruthy()
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ action: 'aipddCliLogin', key: 'sk-new-key' })
    })
  })

  it('四个分区页签按配置链路切换，且同一时间只展示一个分区的内容', async () => {
    stubFetch()
    render(<LocalComputeCard t={t as never} />)
    await waitFor(() =>{  expect(screen.getByText(/sk-\*\*\*\*abcd/)).toBeTruthy() })
    const tabs = screen.getAllByRole('tab').map(tab => tab.textContent)
    expect(tabs).toEqual(['基础面板', '算力配置', '模型能力', '接单日志'])
    expect(screen.getByRole('tab', { name: '基础面板' }).getAttribute('aria-selected')).toBe('true')
    // 基础面板：调用方式；算力配置只在对应页签出现。
    expect(screen.getByText('调用方式')).toBeTruthy()
    expect(screen.queryByText('ComfyUI 配置')).toBeNull()
    openMainTab('算力配置')
    expect(screen.getByText('ComfyUI 配置')).toBeTruthy()
    expect(screen.queryByText('调用方式')).toBeNull()
    openMainTab('模型能力')
    expect(screen.getByText('可用能力')).toBeTruthy()
    expect(screen.queryByText('ComfyUI 配置')).toBeNull()
    openMainTab('接单日志')
    expect(screen.getByText('最近任务')).toBeTruthy()
    expect(screen.queryByText('可用能力')).toBeNull()
  })

  it('渲染 Key、运行时、随包 sidecar（已安装可启动）、接单与能力表', async () => {
    stubFetch()
    render(<LocalComputeCard t={t as never} />)
    await waitFor(() =>{  expect(screen.getByText(/sk-\*\*\*\*abcd/)).toBeTruthy() })
    // 基础面板：Key、sidecar、调用方式。
    expect(screen.getByText('证据签名组件')).toBeTruthy()
    // 默认随包组件显示「已安装」与公钥前缀，启动按钮可用。
    expect(screen.getAllByText('已安装').length).toBeGreaterThan(0)
    expect(screen.getByText(/devpubprefix1/)).toBeTruthy()
    expect(screen.getByText('调用方式')).toBeTruthy()
    expect(screen.getAllByText('http://127.0.0.1:11434').length).toBeGreaterThan(0)
    // 菜单与页面标题使用「本地算力」。
    expect(screen.getAllByText('本地算力').length).toBeGreaterThan(0)

    openMainTab('算力配置')
    expect(screen.getAllByText('Ollama').length).toBeGreaterThan(0)
    const startButtons = screen.getAllByRole('button', { name: '启动' })
    expect(startButtons.some(button => !button.hasAttribute('disabled'))).toBe(true)

    openMainTab('模型能力')
    // 接单区已换成复刻面板：包含「开启共享算力接单」总开关与佣金提示。
    expect(screen.getAllByRole('switch', { name: '开启共享算力接单' }).length).toBe(1)
    expect(screen.getByText('开启共享算力接单，用本地算力赚取佣金')).toBeTruthy()
    expect(screen.getByText(/开启接单以后，可以利用本地算力进行计算并获得佣金/)).toBeTruthy()
    // 能力表默认展示 ComfyUI 页签，该页签下的能力可见。
    expect(screen.getByText('本地图像生成')).toBeTruthy()
    // 页签可以切到 LLM。
    expect(screen.getByRole('button', { name: 'LLM 推理' })).toBeTruthy()
    // 不可用能力显示原因，而不是悄悄消失。
    expect(screen.getAllByText('未满足').length).toBeGreaterThan(0)
    // 积分不在插件内展示。
    expect(screen.getByText(/积分由平台计算/)).toBeTruthy()
  })

  it('随包 sidecar 产物缺失时显示「未安装」并解释原因，接单总闸仍在面板上', async () => {
    stubFetch({
      sidecar: {
        configured: false, running: false, devicePubKeyPrefix: '',
        reason: '未找到随包 sidecar 清单（sidecar/manifest.json）',
      },
      comfyui: {
        ...snapshot.comfyui,
        environment: { installed: false, python: '', venvDir: 'C:/data/comfyui/venv' },
      },
    })
    render(<LocalComputeCard t={t as never} />)
    await waitFor(() =>{  expect(screen.getByText(/随包组件缺失：未找到随包 sidecar 清单/)).toBeTruthy() })
    expect(screen.getAllByText('未安装').length).toBeGreaterThan(0)
    openMainTab('算力配置')
    const startButtons = screen.getAllByRole('button', { name: '启动' })
    expect(startButtons.every(button => button.hasAttribute('disabled'))).toBe(true)
    openMainTab('模型能力')
    expect(screen.getAllByRole('switch').length).toBeGreaterThan(0)
  })

  it('不再单独展示本地模型卡片，模型安装融合在能力详情里', async () => {
    stubFetch()
    render(<LocalComputeCard t={t as never} />)
    openMainTab('模型能力')
    await waitFor(() =>{  expect(screen.getByText('本地图像生成')).toBeTruthy() })
    expect(screen.queryByText('本地模型')).toBeNull()
  })

  it('能力详情展示目录里的描述与模型依赖', async () => {
    stubFetch({
      capabilities: [
        {
          capability: {
            key: 'local_funasr', label: '本地语音识别', description: '使用本机 FunASR 服务进行语音转写与字幕转写',
            kinds: ['funasr'],
            models: [
              { id: 'funasr-sensevoice-small', name: 'SenseVoiceSmall', type: 'asr_model', format: 'directory' },
              { id: 'funasr-fsmn-vad', name: 'FSMN VAD', type: 'vad_model', format: 'directory' },
            ],
          },
          available: false, reason: 'FunASR 未运行',
        },
      ],
    })
    render(<LocalComputeCard t={t as never} />)
    openMainTab('模型能力')
    await waitFor(() =>{  expect(screen.getByRole('button', { name: 'FunASR' })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: 'FunASR' }))
    fireEvent.click(await screen.findByRole('button', { name: '详情' }))
    expect(screen.getByRole('dialog', { name: '本地语音识别' })).toBeTruthy()
    expect(screen.getAllByText('SenseVoiceSmall').length).toBeGreaterThan(0)
    expect(screen.getByText('FSMN VAD')).toBeTruthy()
    expect(screen.getAllByText('asr_model / directory').length).toBeGreaterThan(0)
  })

  it('LLM 页签在未安装模型时也列出默认模型并提供安装', async () => {
    stubFetch({
      runtimes: [
        { runtime: 'ollama', probe: { url: 'http://127.0.0.1:11434', online: false }, managed: false },
        { runtime: 'comfyui', probe: { url: 'http://127.0.0.1:8188', online: false }, managed: false },
      ],
    }, [])
    render(<LocalComputeCard t={t as never} />)
    openMainTab('模型能力')
    await waitFor(() =>{  expect(screen.getByRole('button', { name: 'LLM 推理' })).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: 'LLM 推理' }))
    expect(await screen.findByText('qwen2.5:0.5b')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: '安装' }).length).toBeGreaterThan(0)
  })

  it('能力详情里缺失模型有下载按钮，点击后显示下载进度条', async () => {
    const downloading = {
      modelId: 'flux1-dev-fp8', name: 'FLUX.1-dev FP8', phase: 'downloading',
      status: '正在下载 flux1-dev-fp8.safetensors', completed: 42, total: 100, percent: 42,
    }
    const fetchMock = stubFetch({
      capabilities: [
        {
          capability: {
            key: 'local_comfy_image', label: '本地图像生成', description: '使用本机 ComfyUI 运行图像生成工作流',
            kinds: ['comfyui-image'],
            models: [
              { id: 'flux1-dev-fp8', name: 'FLUX.1-dev FP8', type: 'checkpoint', format: 'safetensors', status: 'missing', missing: true },
            ],
          },
          available: false, reason: 'ComfyUI 未运行',
        },
      ],
    }, undefined, {
      downloadModel: { started: true, progress: downloading },
      modelDownloadStatus: { downloads: { 'flux1-dev-fp8': downloading } },
    })
    render(<LocalComputeCard t={t as never} />)
    openMainTab('模型能力')
    fireEvent.click(await screen.findByRole('button', { name: '详情' }))
    const downloadButton = await screen.findByRole('button', { name: '下载模型' })
    fireEvent.click(downloadButton)
    await waitFor(() =>{  expect(fetchMock).toHaveBeenCalledWith('/api/local-compute', expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"action":"downloadModel"'),
    })) })
    const progress = await screen.findByRole('progressbar', { name: /FLUX\.1-dev FP8 下载进度/ })
    expect(progress.getAttribute('aria-valuenow')).toBe('42')
    await waitFor(() =>{  expect(screen.getByText(/正在下载 flux1-dev-fp8\.safetensors/)).toBeTruthy() })
  })

  it('ComfyUI 展示本地与 GitHub 版本，只有可更新时才启用更新按钮并显示更新进度', async () => {
    const downloading = {
      phase: 'downloading', status: '正在下载 ComfyUI v0.50.0 25%', received: 25, total: 100,
      percent: 25, source: 'GitHub 官方直连', version: '0.50.0',
    }
    const fetchMock = stubFetch({
      runtimes: [
        { runtime: 'ollama', probe: { url: 'http://127.0.0.1:11434', online: true }, managed: false },
        { runtime: 'comfyui', probe: { url: 'http://127.0.0.1:8188', online: false }, managed: false, installed: true, version: '0.49.0' },
      ],
    }, undefined, {
      comfyuiUpdateCheck: {
        sourceInstalled: true, localVersion: '0.49.0', latestVersion: '0.50.0', latestTag: 'v0.50.0',
        sourcePath: 'C:/data/comfyui/source', updateAvailable: true, checkedAt: new Date().toISOString(),
      },
      comfyuiUpdate: downloading,
      comfyuiUpdateStatus: downloading,
    })
    render(<LocalComputeCard t={t as never} />)
    openMainTab('算力配置')
    const version = await screen.findByText(/版本：v0\.49\.0/)
    expect(version.textContent).toContain('GitHub 最新 v0.50.0')
    const updateButton = screen.getByRole('button', { name: '更新' })
    expect(updateButton.hasAttribute('disabled')).toBe(false)
    fireEvent.click(updateButton)
    await waitFor(() =>{  expect(fetchMock).toHaveBeenCalledWith('/api/local-compute', expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"action":"comfyuiUpdate"'),
    })) })
    const progress = await screen.findByRole('progressbar', { name: /ComfyUI 更新进度/ })
    expect(progress.getAttribute('aria-valuenow')).toBe('25')
    await waitFor(() =>{  expect(screen.getByText('正在下载 ComfyUI 25%')).toBeTruthy() })
    expect(screen.getByText('下载源：GitHub 官方直连')).toBeTruthy()
  })

  it('ComfyUI 已是最新版本时更新按钮禁用，并保留可用的启动按钮', async () => {
    stubFetch()
    const { container } = render(<LocalComputeCard t={t as never} />)
    openMainTab('算力配置')
    const updateButton = await screen.findByRole('button', { name: '更新' }) as HTMLButtonElement
    await waitFor(() =>{  expect(screen.getByText(/版本：v0\.49\.0/).textContent).toContain('GitHub 最新 v0.49.0') })
    expect(updateButton.disabled).toBe(true)
    const startButton = container.querySelector('[data-comfy-action="start"]') as HTMLButtonElement | null
    expect(startButton).toBeTruthy()
    expect(startButton?.disabled).toBe(false)
    // 不再提供旧的一键安装入口。
    expect(screen.queryByRole('button', { name: '一键安装' })).toBeNull()
  })

  it('ComfyUI 环境未安装时按钮显示「安装」，点击后基于现有源码运行安装流程并显示进度', async () => {
    const installing = {
      phase: 'torch', status: '正在安装 PyTorch / torchvision / torchaudio', received: 0, total: null,
      percent: 18, mode: 'install', version: '0.49.0',
    }
    const fetchMock = stubFetch({
      comfyui: {
        ...snapshot.comfyui,
        environment: { installed: false, python: '', venvDir: 'C:/data/comfyui/venv' },
      },
    }, undefined, {
      comfyuiInstall: installing,
      comfyuiUpdateStatus: installing,
    })
    const { container } = render(<LocalComputeCard t={t as never} />)
    openMainTab('算力配置')
    await waitFor(() =>{  expect(screen.getByText(/版本：v0\.49\.0/).textContent).toContain('GitHub 最新 v0.49.0') })
    expect(screen.queryByRole('button', { name: '更新' })).toBeNull()
    const startButton = container.querySelector('[data-comfy-action="start"]') as HTMLButtonElement | null
    expect(startButton?.disabled).toBe(true)
    const installButton = container.querySelector('[data-comfy-action="install"]') as HTMLButtonElement | null
    expect(installButton).toBeTruthy()
    expect(installButton?.textContent).toBe('安装')
    expect(installButton?.disabled).toBe(false)
    fireEvent.click(installButton as HTMLButtonElement)
    await waitFor(() =>{  expect(fetchMock).toHaveBeenCalledWith('/api/local-compute', expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"action":"comfyuiInstall"'),
    })) })
    const progress = await screen.findByRole('progressbar', { name: /ComfyUI 安装进度/ })
    expect(progress.getAttribute('aria-valuenow')).toBe('18')
    expect(screen.getByText('正在安装 PyTorch / torchvision / torchaudio…')).toBeTruthy()
  })

  it('点击 ComfyUI 启动按钮时调用托管启动接口', async () => {
    const fetchMock = stubFetch({
      runtimes: [
        { runtime: 'ollama', probe: { url: 'http://127.0.0.1:11434', online: true }, managed: false },
        { runtime: 'comfyui', probe: { url: 'http://127.0.0.1:8188', online: false }, managed: false, installed: true, version: '0.49.0' },
      ],
    }, undefined, {
      startComfyUI: { runtime: 'comfyui', running: true },
    })
    const { container } = render(<LocalComputeCard t={t as never} />)
    openMainTab('算力配置')
    await waitFor(() =>{  expect(container.querySelector('[data-comfy-action="start"]')).toBeTruthy() })
    const comfyStart = container.querySelector('[data-comfy-action="start"]') as HTMLButtonElement
    expect(comfyStart.disabled).toBe(false)
    fireEvent.click(comfyStart)
    await waitFor(() =>{  expect(fetchMock).toHaveBeenCalledWith('/api/local-compute', expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"action":"startComfyUI"'),
    })) })
  })

  it('点击检测调用 checkCapability 并显示检测结果', async () => {
    const fetchMock = stubFetch({
      capabilities: [
        { capability: { key: 'local_comfy_image', label: '本地图像生成' }, available: false, reason: 'ComfyUI 未运行' },
      ],
    }, undefined, {
      checkCapability: (payload: Record<string, unknown>) => ({
        key: payload.key, label: '本地图像生成', ok: false, detail: 'ComfyUI 未运行', at: new Date().toISOString(),
      }),
    })
    render(<LocalComputeCard t={t as never} />)
    openMainTab('模型能力')
    fireEvent.click(await screen.findByRole('button', { name: '检测' }))
    await waitFor(() =>{  expect(fetchMock).toHaveBeenCalledWith('/api/local-compute', expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"action":"checkCapability"'),
    })) })
    const result = await screen.findByText(/检测失败：本地图像生成/)
    expect(result.textContent).toContain('ComfyUI 未运行')
  })

  it('使用已有 ComfyUI 时展示已有版本与来源，不显示内置安装/更新按钮', async () => {
    const externalSettings = {
      mode: 'external', url: 'http://127.0.0.1:8190', dir: 'D:/ComfyUI',
      detected: {
        dir: 'D:/ComfyUI', version: '0.52.1', python: 'D:/ComfyUI/python_embeded/python.exe',
        launcherPath: '', url: 'http://127.0.0.1:8190', source: 'configured',
      },
      error: '',
    }
    stubFetch({
      runtimes: [
        { runtime: 'ollama', probe: { url: 'http://127.0.0.1:11434', online: true }, managed: false },
        { runtime: 'comfyui', probe: { url: 'http://127.0.0.1:8190', online: false }, managed: false, installed: true, version: '0.52.1' },
      ],
    }, undefined, { comfyuiSettings: externalSettings, comfyuiDetect: externalSettings })
    const { container } = render(<LocalComputeCard t={t as never} />)
    openMainTab('算力配置')
    await waitFor(() =>{  expect(screen.getByText(/已有 ComfyUI · 版本：v0\.52\.1/)).toBeTruthy() })
    expect(container.querySelector('[data-comfy-action="update"]')).toBeNull()
    expect(container.querySelector('[data-comfy-action="install"]')).toBeNull()
    expect(screen.queryByRole('button', { name: '更新' })).toBeNull()
    expect(container.querySelector('[data-comfy-action="start"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: '使用已有 ComfyUI' })).toBeTruthy()
    expect(screen.getByText(/已检测到：D:\/ComfyUI · v0\.52\.1 · Python 已就绪/)).toBeTruthy()
    expect(screen.getAllByText(/当前生效：使用已有 ComfyUI/).length).toBeGreaterThan(0)
  })

  it('检测到已有 ComfyUI 后可一键采用检测结果，保存时提交模式、地址与目录', async () => {
    const baseFile = {
      sourceInstalled: true, localVersion: '0.49.0', latestVersion: '0.49.0',
      sourcePath: 'C:/data/comfyui/source', updateAvailable: false, checkedAt: new Date().toISOString(),
    }
    const detected = {
      dir: 'D:/ComfyUI', version: '0.52.1', python: 'D:/ComfyUI/venv/Scripts/python.exe',
      launcherPath: 'D:/ComfyUI', url: 'http://127.0.0.1:8190', source: 'media-config' as const,
    }
    const bundledState = { mode: 'bundled', url: 'http://127.0.0.1:8188', dir: '', detected, error: '' }
    const externalState = {
      mode: 'external', url: 'http://127.0.0.1:8190', dir: 'D:/ComfyUI',
      detected: { ...detected, source: 'configured' as const }, error: '',
    }
    let currentState: typeof bundledState | typeof externalState = bundledState
    const detectedByDir = (payload: Record<string, unknown>) => ({
      mode: 'bundled',
      url: 'http://127.0.0.1:8188',
      dir: typeof payload.dir === 'string' ? payload.dir : '',
      detected: payload.dir === 'D:/ComfyUI' || payload.dir === '' || payload.dir === undefined
        ? detected
        : { ...detected, dir: String(payload.dir), source: 'configured' as const },
      error: '',
    })
    const fetchMock = stubFetch({
      runtimes: [
        { runtime: 'ollama', probe: { url: 'http://127.0.0.1:11434', online: true }, managed: false },
        { runtime: 'comfyui', probe: { url: 'http://127.0.0.1:8188', online: false }, managed: false, installed: true, version: '0.49.0' },
      ],
    }, undefined, {
      comfyuiSettings: () => currentState,
      comfyuiDetect: detectedByDir,
      saveComfyuiSettings: (payload: Record<string, unknown>) => {
        currentState = {
          ...externalState,
          mode: payload.mode === 'external' ? 'external' : 'bundled',
          url: String(payload.url ?? externalState.url),
          dir: String(payload.dir ?? externalState.dir),
        }
        return { ...currentState, base: baseFile }
      },
    })
    render(<LocalComputeCard t={t as never} />)
    openMainTab('算力配置')
    await waitFor(() =>{  expect(screen.getByText(/检测到已有 ComfyUI：D:\/ComfyUI/)).toBeTruthy() })
    // 自动检测按钮用当前草稿目录发起请求并回填结果。
    fireEvent.click(screen.getByRole('button', { name: '使用检测结果' }))
    expect((screen.getByLabelText('服务地址') as HTMLInputElement).value).toBe('http://127.0.0.1:8190')
    expect((screen.getByLabelText('安装目录') as HTMLInputElement).value).toBe('D:/ComfyUI')
    fireEvent.click(screen.getByRole('button', { name: '自动检测' }))
    await waitFor(() =>{  expect(fetchMock).toHaveBeenCalledWith('/api/local-compute', expect.objectContaining({
      body: expect.stringContaining('"action":"comfyuiDetect"'),
    })) })
    fireEvent.click(screen.getByRole('button', { name: '保存并应用' }))
    await waitFor(() => {
      const saveCall = fetchMock.mock.calls.find(([, init]) => String(init?.body).includes('"action":"saveComfyuiSettings"'))
      expect(saveCall).toBeTruthy()
      expect(JSON.parse(String(saveCall?.[1]?.body))).toMatchObject({
        action: 'saveComfyuiSettings', mode: 'external', url: 'http://127.0.0.1:8190', dir: 'D:/ComfyUI',
      })
    })
  })
})
