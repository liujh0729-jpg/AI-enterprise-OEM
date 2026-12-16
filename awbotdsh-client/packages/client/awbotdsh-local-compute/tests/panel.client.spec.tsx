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

/** 控制面替身：按动作返回固定快照。 */
interface TestCapability {
  key: string; label: string; description?: string; kinds?: readonly string[]
  models?: ReadonlyArray<{ id: string; name: string; type: string; format: string; status?: string; missing?: boolean }>
  retryPolicy?: { maxRetries?: number; leaseSeconds?: number; executionTimeoutSecs?: number }
}

const snapshot: {
  key: { configured: boolean; masked: string }
  runtimes: Array<{ runtime: string; probe: { url: string; online: boolean; detail?: string }; managed: boolean; installed?: boolean }>
  sidecar: { configured: boolean; running: boolean; devicePubKeyPrefix: string; reason?: string }
  session: { phase: string; accepting: boolean; reason: string }
  capabilities: Array<{ capability: TestCapability; available: boolean; reason: string }>
  device: { name: string; nodeId: string; machineCode: string; hostname: string; platform: string; arch: string; cpus: number; memoryGB: number; registeredId: string }
  capabilityTest: null
  defaultModel: string
} = {
  key: { configured: true, masked: 'sk-****abcd' },
  runtimes: [
    { runtime: 'ollama', probe: { url: 'http://127.0.0.1:11434', online: true, detail: '2 个模型' }, managed: false },
    { runtime: 'comfyui', probe: { url: 'http://127.0.0.1:8188', online: false }, managed: false },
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
    const responseBody = action === 'listModels' ? { models }
      : action === 'recentTasks' ? { tasks: [] }
        : action === 'pullProgress' ? { progress: null }
          : action === 'modelDownloadStatus' ? { downloads: {} }
            : action === 'comfyuiInstallStatus' ? { phase: 'idle', status: '未安装', received: 0, total: null, percent: null }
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
  it('渲染 Key、运行时、随包 sidecar（已安装可启动）、接单与能力表', async () => {
    stubFetch()
    render(<LocalComputeCard t={t as never} />)
    await waitFor(() => expect(screen.getByText(/sk-\*\*\*\*abcd/)).toBeTruthy())
    expect(screen.getAllByText('Ollama').length).toBeGreaterThan(0)
    expect(screen.getByText('证据签名组件')).toBeTruthy()
    // 默认随包组件显示「已安装」与公钥前缀，启动按钮可用。
    expect(screen.getAllByText('已安装').length).toBeGreaterThan(0)
    expect(screen.getByText(/devpubprefix1/)).toBeTruthy()
    const startButtons = screen.getAllByRole('button', { name: '启动' })
    expect(startButtons.some(button => !button.hasAttribute('disabled'))).toBe(true)
    // 接单区已换成复刻面板：包含接单总闸开关。
    expect(screen.getAllByRole('switch').length).toBeGreaterThan(0)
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
    })
    render(<LocalComputeCard t={t as never} />)
    await waitFor(() => expect(screen.getByText(/随包组件缺失：未找到随包 sidecar 清单/)).toBeTruthy())
    expect(screen.getAllByText('未安装').length).toBeGreaterThan(0)
    const startButtons = screen.getAllByRole('button', { name: '启动' })
    expect(startButtons.every(button => button.hasAttribute('disabled'))).toBe(true)
    expect(screen.getAllByRole('switch').length).toBeGreaterThan(0)
  })

  it('已装模型列出大小，删除前要求确认', async () => {
    stubFetch()
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    render(<LocalComputeCard t={t as never} />)
    await waitFor(() => expect(screen.getByText('qwen2.5:0.5b')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    expect(confirm).toHaveBeenCalled()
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
    await waitFor(() => expect(screen.getByRole('button', { name: 'FunASR' })).toBeTruthy())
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
    await waitFor(() => expect(screen.getByRole('button', { name: 'LLM 推理' })).toBeTruthy())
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
    fireEvent.click(await screen.findByRole('button', { name: '详情' }))
    const downloadButton = await screen.findByRole('button', { name: '下载模型' })
    fireEvent.click(downloadButton)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/local-compute', expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"action":"downloadModel"'),
    })))
    const progress = await screen.findByRole('progressbar', { name: /FLUX\.1-dev FP8 下载进度/ })
    expect(progress.getAttribute('aria-valuenow')).toBe('42')
    await waitFor(() => expect(screen.getByText(/正在下载 flux1-dev-fp8\.safetensors/)).toBeTruthy())
  })

  it('ComfyUI 卡片提供安装按钮，点击后就地显示安装进度条', async () => {
    const downloading = { phase: 'downloading', status: '正在下载 ComfyUI 25%', received: 25, total: 100, percent: 25 }
    const fetchMock = stubFetch({
      runtimes: [
        { runtime: 'ollama', probe: { url: 'http://127.0.0.1:11434', online: true }, managed: false },
        { runtime: 'comfyui', probe: { url: 'http://127.0.0.1:8188', online: false }, managed: false, installed: false },
      ],
    }, undefined, {
      comfyuiInstall: downloading,
      comfyuiInstallStatus: downloading,
    })
    render(<LocalComputeCard t={t as never} />)
    const installButton = await screen.findByRole('button', { name: '一键安装' })
    fireEvent.click(installButton)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/local-compute', expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"action":"comfyuiInstall"'),
    })))
    const progress = await screen.findByRole('progressbar', { name: /ComfyUI 安装进度/ })
    expect(progress.getAttribute('aria-valuenow')).toBe('25')
    await waitFor(() => expect(screen.getByText('正在下载 ComfyUI 25%')).toBeTruthy())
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
    fireEvent.click(await screen.findByRole('button', { name: '检测' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/local-compute', expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"action":"checkCapability"'),
    })))
    const result = await screen.findByText(/检测失败：本地图像生成/)
    expect(result.textContent).toContain('ComfyUI 未运行')
  })
})
