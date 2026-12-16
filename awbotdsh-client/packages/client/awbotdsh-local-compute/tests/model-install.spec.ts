import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkCapabilityModel, downloadCapabilityModel, findCapabilityModel, modelTargetDir } from '../src/runtime/model-install.js'
import { LocalCompute } from '../src/service.js'

let home = ''
const previousHome = process.env.DSH_HOME
const originalFetch = globalThis.fetch

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'lc-model-install-'))
  process.env.DSH_HOME = home
})

afterEach(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
  rmSync(home, { recursive: true, force: true })
})

function fakeModelFetch(files: Record<string, string>): typeof fetch {
  return (async (input: string | URL) => {
    const url = new URL(String(input))
    const filePath = url.searchParams.get('FilePath') ?? ''
    const body = files[filePath] ?? ''
    return new Response(body, {
      status: filePath in files ? 200 : 404,
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(Buffer.byteLength(body)) },
    })
  }) as unknown as typeof fetch
}

describe('能力模型安装与检查', () => {
  it('目录模型按 requiredFiles 判断缺失并逐个下载，输出进度', async () => {
    const model = findCapabilityModel('funasr-fsmn-vad')
    expect(model).toBeDefined()
    if (!model) return
    const before = await checkCapabilityModel(model)
    expect(before).toMatchObject({ status: 'missing', missing: true })

    const files: Record<string, string> = {
      'am.mvn': 'am-content',
      'config.yaml': 'model-conf: 1',
      'configuration.json': '{}',
      'model.pt': 'model-bytes',
    }
    globalThis.fetch = fakeModelFetch(files)
    const events: Array<{ phase: string; percent: number | null; status: string }> = []
    await downloadCapabilityModel(model, (progress) => {
      events.push({ phase: progress.phase, percent: progress.percent, status: progress.status })
    })
    expect(events.some((event) => event.phase === 'downloading')).toBe(true)
    expect(events.at(-1)).toMatchObject({ phase: 'done', percent: 100 })
    expect(events.some((event) => event.status.includes('正在下载'))).toBe(true)

    const after = await checkCapabilityModel(model)
    expect(after).toMatchObject({ status: 'satisfied', missing: false })
    const dir = modelTargetDir(model)
    expect(readFileSync(join(dir, 'config.yaml'), 'utf8')).toBe('model-conf: 1')
  })

  it('没有配置下载源的模型给出明确错误', async () => {
    const model = findCapabilityModel('wan22_i2v_a14b_4step')
    expect(model).toBeDefined()
    if (!model) return
    await expect(downloadCapabilityModel(model)).rejects.toThrow('暂未配置下载源')
  })

  it('本地已有模型文件时直接视为满足，不需要下载', async () => {
    const model = findCapabilityModel('flux1-dev-fp8')
    expect(model).toBeDefined()
    if (!model) return
    const target = join(modelTargetDir(model), 'flux1-dev-fp8.safetensors')
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, 'ready')
    const state = await checkCapabilityModel(model)
    expect(state).toMatchObject({ status: 'satisfied', missing: false })
  })
})

function fakeContext(): { get: (name: string) => unknown; logger: Record<string, () => void> } {
  return {
    get: (name: string) => {
      if (name === 'credentials') {
        return {
          resolve: async () => ({ value: '', source: 'file' }),
          describe: async () => ({ configured: false }),
        }
      }
      return undefined
    },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  }
}

const config = () => ({
  ollamaUrl: { get: () => 'http://127.0.0.1:11434' },
  comfyuiUrl: { get: () => 'http://127.0.0.1:8188' },
  funasrUrl: { get: () => 'http://127.0.0.1:8741' },
  lightx2vUrl: { get: () => 'http://127.0.0.1:18752' },
  vectcutUrl: { get: () => 'http://127.0.0.1:9000' },
  accepting: { get: () => false },
  maxConcurrency: { get: () => 1 },
  defaultModel: { get: () => 'qwen2.5:0.5b' },
  comfyuiDir: { get: () => '' },
  deviceName: { get: () => 'dev' },
  sidecarExecutable: { get: () => '' },
  sidecarSha256: { get: () => '' },
})

describe('服务层能力检测与下载入口', () => {
  it('运行时离线时 checkCapability 返回明确失败原因', async () => {
    globalThis.fetch = (async () => new Response('', { status: 500 })) as unknown as typeof fetch
    const service = new LocalCompute(fakeContext() as never, config() as never)
    try {
      const result = await service.checkCapability('local_comfy_image')
      expect(result).toMatchObject({ key: 'local_comfy_image', label: '本地图像生成', ok: false })
      expect(result.detail).toContain('ComfyUI 未运行')
    } finally {
      await service.dispose()
    }
  })

  it('startModelDownload 拒绝没有下载源的模型；ComfyUI 初始状态为空闲', async () => {
    const service = new LocalCompute(fakeContext() as never, config() as never)
    try {
      expect(() => service.startModelDownload('wan22_i2v_a14b_4step')).toThrow('暂未配置下载源')
      expect(service.modelDownloadStatus()).toEqual({})
      expect(service.comfyuiInstallStatus().phase).toBe('idle')
    } finally {
      await service.dispose()
    }
  })
})
