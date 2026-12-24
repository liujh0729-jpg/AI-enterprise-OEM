// @vitest-environment jsdom
/**
 * 设置 → 应用与基础设置 → 本地算力：用替身控制面渲染面板，
 * 锁住关键控件（Key 状态、运行时、接单、能力表、诊断、Docker）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalComputeCard } from '../../src/client/local-compute/panel.tsx'
import { zh, type LocalComputeKey } from '../../src/client/local-compute/locales.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const t = (key: LocalComputeKey, params?: Record<string, unknown>): string => {
  const text = zh[key] ?? key
  return params ? Object.entries(params).reduce((acc, [name, value]) => acc.replace(`{${name}}`, String(value)), text) : text
}

/** 切换主面板分区页签。 */
const openMainTab = (name: '基础面板' | '算力配置' | '模型能力' | '接单日志'): void => {
  fireEvent.click(screen.getByRole('tab', { name }))
}

const snapshot: {
  key: { configured: boolean; masked: string }
  runtimes: Array<{ runtime: string; probe: { url: string; online: boolean; detail?: string }; managed: boolean; installed?: boolean; version?: string }>
  device: { name: string; account: string; hostname: string; platform: string; arch: string; cpus: number; memoryGB: number; registeredId: string }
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
  device: {
    name: 'host', account: 'a***',
    hostname: 'host', platform: 'win32', arch: 'x64', cpus: 8, memoryGB: 16, registeredId: 'cli-dev-1',
  },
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
      if (responseBody instanceof Response) return responseBody
      return new Response(JSON.stringify(responseBody ?? {}), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const defaultComfyCheck = {
      sourceInstalled: true, localVersion: body.comfyui.version, latestVersion: body.comfyui.version,
      sourcePath: body.comfyui.path, updateAvailable: false, checkedAt: new Date().toISOString(),
    }
    const defaultCliStatus = {
      available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: true,
      account: 'a***', deviceId: 'cli-dev-1',
      capability: '', phase: '', running: false, lastContact: new Date().toISOString(),
      processStatus: '', error: '', lastError: '',
      capabilities: [{
        capability: 'funasr', taskType: 'transcription', executor: 'funasr', localReady: true,
        localCode: '', localMessage: '', localMissing: [], localPython: 'D:/AIPDD/venv/Scripts/python.exe',
        localModel: 'D:/AIPDD/models/funasr', localDataDir: 'D:/AIPDD', trial: 'passed', trialId: null,
      }],
      events: [{ phase: '等待任务', taskId: '', time: new Date().toISOString(), code: '' }],
      modelP2P: {
        available: true, seeding: false, acceptingCapability: '', eligibleCapabilities: ['funasr'],
        files: [], lastSyncAt: '', error: '',
      },
      dataDir: 'D:/AIPDD/Administrator',
    }
    const responseBody = action === 'listModels' ? { models }
      : action === 'aipddCliStatus' ? defaultCliStatus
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

  it('模型能力页开启接单失败时弹出是否让 AI 修复，点击后把失败原因交给 Agent 回调', async () => {
    const fail = new Response(JSON.stringify({ error: '开始接单失败：API Key 无效' }), {
      status: 500, headers: { 'content-type': 'application/json' },
    })
    stubFetch({}, undefined, {
      aipddCliStatus: {
        available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: true,
        capability: '', phase: '', running: false, processStatus: '', error: '', lastError: '',
        capabilities: [
          { capability: 'funasr', taskType: 'transcription', executor: 'funasr', localReady: true, localCode: '', localMessage: '', trialId: null },
        ],
        dataDir: 'C:/Users/demo/.aipdd',
      },
      aipddCliStart: fail,
    })
    const fixed = vi.fn()
    render(<LocalComputeCard t={t as never} onAiAutoConfig={fixed} />)
    openMainTab('模型能力')
    const toggle = await screen.findByRole('switch', { name: '开启共享算力接单' })
    fireEvent.click(toggle)
    const dialog = await screen.findByRole('dialog', { name: '开启共享算力接单失败' })
    expect(dialog.textContent).toContain('是否让 AI 帮你检查修复？')
    expect(dialog.textContent).toContain('API Key 无效')
    fireEvent.click(screen.getByRole('button', { name: '立刻让 AI 修复' }))
    expect(fixed).toHaveBeenCalledTimes(1)
    expect(String(fixed.mock.calls[0]?.[0])).toContain('API Key 无效')
    expect(screen.queryByRole('dialog', { name: '开启共享算力接单失败' })).toBeNull()
  })

  it('接单中时模型行显示该模型的接单状态，总开关与 CLI 运行状态同步', async () => {
    stubFetch({}, undefined, {
      aipddCliStatus: {
        available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: true,
        capability: 'funasr', phase: '等待任务', running: true,
        processStatus: '等待任务', error: '', lastError: '',
        capabilities: [
          { capability: 'funasr', taskType: 'transcription', executor: 'funasr', localReady: true, localCode: '', localMessage: '', trialId: null },
        ],
        dataDir: 'C:/Users/demo/.aipdd',
      },
    })
    render(<LocalComputeCard t={t as never} />)
    await waitFor(() =>{  expect(screen.getByText('接单中 · 等待任务')).toBeTruthy() })
    const modelStatus = screen.getByText('接单中 · 等待任务')
    expect(modelStatus.closest('[data-capability="funasr"]')).toBeTruthy()
    expect(screen.getByRole('switch', { name: '开启共享算力接单' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('button', { name: '停止接单' })).toBeTruthy()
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

  it('「AI 自动配置」按钮位于模型能力的接单提示卡右侧，点击触发宿主回调', async () => {
    stubFetch()
    const opened: string[] = []
    render(<LocalComputeCard t={t as never} onAiAutoConfig={() => { opened.push('ai') }} />)
    openMainTab('模型能力')
    const button = await screen.findByRole('button', { name: 'AI 自动配置' })
    const notice = screen.getByText('开启共享算力接单，用本地算力赚取佣金').closest('div')?.parentElement as HTMLElement
    expect(notice.contains(button)).toBe(true)
    fireEvent.click(button)
    expect(opened).toEqual(['ai'])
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
    expect(screen.getByText('接单能力')).toBeTruthy()
    expect(screen.queryByText('ComfyUI 配置')).toBeNull()
    openMainTab('接单日志')
    expect(screen.getByText('最近任务')).toBeTruthy()
    expect(screen.queryByText('接单能力')).toBeNull()
  })

  it('渲染 Key、运行时、接单与能力表', async () => {
    stubFetch()
    render(<LocalComputeCard t={t as never} />)
    await waitFor(() =>{  expect(screen.getByText(/sk-\*\*\*\*abcd/)).toBeTruthy() })
    // 基础面板：Key、调用方式；设备身份与账号来自 CLI。
    expect(screen.queryByText('证据签名组件')).toBeNull()
    expect(screen.getByText('AIPDD 账号')).toBeTruthy()
    expect(screen.getByText('cli-dev-1')).toBeTruthy()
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
    // 接单能力来自 CLI（funasr），并显示环境与试单状态。
    const funasrRow = document.querySelector('[data-cli-cap-row="funasr"]') as HTMLElement | null
    expect(funasrRow).toBeTruthy()
    expect(funasrRow?.textContent).toContain('环境就绪')
    expect(funasrRow?.textContent).toContain('试单：已通过')
    // 积分不在插件内展示。
    expect(screen.getByText(/积分由平台计算/)).toBeTruthy()
  })

  it('接单状态摘要、最近心跳与接单日志都来自 CLI', async () => {
    const lastContact = '2026-12-22T02:29:06.000Z'
    stubFetch({}, undefined, {
      aipddCliStatus: {
        available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: true,
        account: 'a***', deviceId: 'cli-dev-1',
        capability: 'funasr', phase: '等待任务', running: true, lastContact,
        processStatus: '等待任务', error: '', lastError: '',
        capabilities: [{
          capability: 'funasr', taskType: 'transcription', executor: 'funasr', localReady: true,
          localCode: '', localMessage: '', localMissing: [], localPython: '', localModel: '', localDataDir: '',
          trial: 'passed', trialId: null,
        }],
        events: [
          { phase: '加载模型', taskId: '', time: '2026-12-22T01:58:51.000Z', code: '' },
          { phase: '等待任务', taskId: 'task-1', time: '2026-12-22T01:58:53.000Z', code: 'OK' },
        ],
        modelP2P: {
          available: true, seeding: true, acceptingCapability: 'funasr', eligibleCapabilities: ['funasr'],
          files: [
            { capability: 'funasr', relativePath: 'model_quant.onnx', name: 'aipdd-model/funasr/model_quant.onnx', fileSha256: 'a'.repeat(64), size: 10 },
            { capability: 'funasr', relativePath: 'config.yaml', name: 'aipdd-model/funasr/config.yaml', fileSha256: 'b'.repeat(64), size: 5 },
          ],
          lastSyncAt: new Date().toISOString(), error: '',
        },
        dataDir: 'D:/AIPDD/Administrator',
      },
    })
    render(<LocalComputeCard t={t as never} />)
    await waitFor(() => { expect(screen.getAllByText('接单中').length).toBeGreaterThan(0) })
    // 基础面板摘要显示接单中，而不是旧插件的 session 状态；P2P 做种状态来自 CLI 当前接单模型。
    const acceptCard = screen.getByText('接单状态').parentElement as HTMLElement
    expect(acceptCard.textContent).toContain('接单中')
    const p2pStatus = document.querySelector('[data-role="model-p2p"]') as HTMLElement | null
    expect(p2pStatus?.textContent).toContain('P2P 做种中：funasr（2 个文件）')
    openMainTab('模型能力')
    expect(await screen.findByText(new Date(lastContact).toLocaleString())).toBeTruthy()
    openMainTab('接单日志')
    await waitFor(() => {
      const eventRows = document.querySelectorAll('[data-cli-event]')
      expect([...eventRows].some(row => row.textContent?.includes('等待任务') && row.textContent?.includes('task-1'))).toBe(true)
    })
  })

  it('环境未就绪时能力表提供准备环境入口，并禁用试单/开始接单', async () => {
    const fetchMock = stubFetch({}, undefined, {
      aipddCliStatus: {
        available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: true,
        account: 'a***', deviceId: 'cli-dev-1', capability: '', phase: '', running: false,
        lastContact: '', processStatus: '', error: '', lastError: '',
        capabilities: [{
          capability: 'funasr', taskType: 'transcription', executor: 'funasr', localReady: false,
          localCode: 'DEPENDENCY_MISSING', localMessage: '', localMissing: ['funasr_onnx'],
          localPython: '', localModel: '', localDataDir: '', trial: 'untested', trialId: null,
        }],
        events: [], dataDir: 'D:/AIPDD/Administrator',
      },
      aipddCliSetup: { ok: true },
    })
    render(<LocalComputeCard t={t as never} />)
    openMainTab('模型能力')
    const setup = await screen.findByRole('button', { name: '准备环境' })
    const test = screen.getByRole('button', { name: '试单' })
    const start = screen.getByRole('button', { name: '开始接单' })
    expect(test.hasAttribute('disabled')).toBe(true)
    expect(start.hasAttribute('disabled')).toBe(true)
    fireEvent.click(setup)
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([, init]) => String(init?.body).includes('"action":"aipddCliSetup"'))
      expect(call).toBeTruthy()
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ action: 'aipddCliSetup', capability: 'funasr' })
    })
  })

  it('模型能力 Tab 只展示来自 CLI 的接单能力，不展示旧静态能力与本地模型卡片', async () => {
    stubFetch()
    render(<LocalComputeCard t={t as never} />)
    openMainTab('模型能力')
    await waitFor(() =>{  expect(screen.getByText('接单能力')).toBeTruthy() })
    expect(document.querySelector('[data-cli-cap-row="funasr"]')).toBeTruthy()
    // 旧静态目录里的能力/页签不再出现。
    expect(screen.queryByText('本地图像生成')).toBeNull()
    expect(screen.queryByText('AIPDDCutAPI')).toBeNull()
    expect(screen.queryByText('本地模型')).toBeNull()
  })

  it('接单能力表的环境与试单状态全部来自 CLI', async () => {
    const cliBase = {
      available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: true,
      capability: '', phase: '', running: false, processStatus: '', error: '', lastError: '',
      dataDir: 'C:/Users/demo/.aipdd',
    }
    const fetchMock = stubFetch({}, undefined, {
      aipddCliStatus: {
        ...cliBase,
        capabilities: [{
          capability: 'funasr', taskType: 'transcription', executor: 'funasr', localReady: true,
          localCode: '', localMessage: '', localMissing: [], localPython: 'D:/AIPDD/venv/Scripts/python.exe',
          localModel: 'D:/AIPDD/models/funasr', localDataDir: 'D:/AIPDD', trial: 'passed', trialId: 't1',
        }],
      },
      aipddCliTest: { ok: true, capability: 'funasr', trial: 'passed' },
    })
    render(<LocalComputeCard t={t as never} />)
    openMainTab('模型能力')
    await waitFor(() =>{  expect(screen.getByText('接单能力')).toBeTruthy() })
    const row = document.querySelector('[data-cli-cap-row="funasr"]') as HTMLElement | null
    expect(row).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'FunASR' })).toBeTruthy()
    expect(screen.queryByRole('tab', { name: 'AIPDDCutAPI' })).toBeNull()
    expect(row?.textContent).toContain('环境就绪')
    expect(row?.textContent).toContain('试单：已通过')
    expect(row?.textContent).toContain('模型：D:/AIPDD/models/funasr')
    expect(row?.textContent).toContain('Python：D:/AIPDD/venv/Scripts/python.exe')
    fireEvent.click(screen.getByRole('button', { name: '试单' }))
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([, init]) => String(init?.body).includes('"action":"aipddCliTest"'))).toBe(true)
    })
  })

  it('接单能力的分组与缺失项随 CLI 动态生成，不写死页签', async () => {
    const cliBase = {
      available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: true,
      capability: '', phase: '', running: false, processStatus: '', error: '', lastError: '',
      dataDir: 'C:/Users/demo/.aipdd',
    }
    stubFetch({}, undefined, {
      aipddCliStatus: {
        ...cliBase,
        capabilities: [
          {
            capability: 'comfyui-image', taskType: 'image', executor: 'comfyui', localReady: false,
            localCode: 'DEPENDENCY_MISSING', localMessage: '', localMissing: ['comfyui'],
            localPython: '', localModel: '', localDataDir: '', trial: 'untested', trialId: null,
          },
          {
            capability: 'llm', taskType: 'text', executor: 'ollama', localReady: true,
            localCode: '', localMessage: '', localMissing: [], localPython: '', localModel: '',
            localDataDir: '', trial: '', trialId: null,
          },
        ],
      },
    })
    render(<LocalComputeCard t={t as never} />)
    openMainTab('模型能力')
    await waitFor(() =>{  expect(screen.getByRole('tab', { name: 'ComfyUI' })).toBeTruthy() })
    expect(screen.getByRole('tab', { name: 'LLM 推理' })).toBeTruthy()
    expect(screen.queryByRole('tab', { name: 'AIPDDCutAPI' })).toBeNull()
    expect(screen.getByText('comfyui-image')).toBeTruthy()
    expect(screen.getByText('缺少：comfyui')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'LLM 推理' }))
    expect(screen.getByText('llm')).toBeTruthy()
    expect(screen.queryByText('comfyui-image')).toBeNull()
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

  it('CLI 报告接单错误时展示 last_error，而不是静默失败', async () => {
    stubFetch({}, undefined, {
      aipddCliStatus: {
        available: true, reason: '', version: '0.1.2', platform: 'win32-x64', loggedIn: true,
        capability: 'funasr', phase: '已停止', running: false, processStatus: '已停止',
        error: '', lastError: 'HUB_UNAVAILABLE', dataDir: 'C:/Users/demo/.aipdd',
        capabilities: [{
          capability: 'funasr', taskType: 'transcription', executor: 'funasr', localReady: true,
          localCode: '', localMessage: '', localMissing: [], localPython: '', localModel: '',
          localDataDir: '', trial: 'passed', trialId: null,
        }],
      },
    })
    render(<LocalComputeCard t={t as never} />)
    openMainTab('模型能力')
    await waitFor(() =>{  expect(screen.getAllByText(/最近一次接单错误：HUB_UNAVAILABLE/).length).toBeGreaterThan(0) })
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

  it('使用已有 ComfyUI 时只需一键自动检测并应用，不再要求输入地址和目录', async () => {
    const detected = {
      dir: 'D:/ComfyUI', version: '0.52.1', python: 'D:/ComfyUI/venv/Scripts/python.exe',
      launcherPath: '', url: 'http://127.0.0.1:8190', source: 'auto-detected' as const, launchable: true,
    }
    const bundledState = {
      mode: 'bundled', url: 'http://127.0.0.1:8188', dir: '', detected: null, error: '',
    }
    const externalState = {
      mode: 'external', url: 'http://127.0.0.1:8190', dir: 'D:/ComfyUI', detected, error: '',
    }
    let currentState: typeof bundledState | typeof externalState = bundledState
    const fetchMock = stubFetch({
      runtimes: [
        { runtime: 'ollama', probe: { url: 'http://127.0.0.1:11434', online: true }, managed: false },
        { runtime: 'comfyui', probe: { url: 'http://127.0.0.1:8190', online: false }, managed: false, installed: true, version: '0.52.1' },
      ],
    }, undefined, {
      comfyuiSettings: () => currentState,
      comfyuiAutoDetect: () => {
        currentState = externalState
        return externalState
      },
    })
    render(<LocalComputeCard t={t as never} />)
    openMainTab('算力配置')
    fireEvent.click(await screen.findByRole('button', { name: '使用已有 ComfyUI' }))
    // 已有模式不显示地址/目录输入框，只有自动检测按钮。
    expect(screen.queryByLabelText('服务地址')).toBeNull()
    expect(screen.queryByLabelText('安装目录')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '自动检测并应用' }))
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/local-compute', expect.objectContaining({
        body: expect.stringContaining('"action":"comfyuiAutoDetect"'),
      }))
    })
    await waitFor(() =>{  expect(screen.getByText(/已自动检测并应用：D:\/ComfyUI/)).toBeTruthy() })
    expect(screen.getByText(/已检测到：D:\/ComfyUI · v0\.52\.1 · Python 已就绪/)).toBeTruthy()
  })
})
