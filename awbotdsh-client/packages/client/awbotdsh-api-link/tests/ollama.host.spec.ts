/**
 * Ollama 本地大模型接入的回归。
 *
 * 守住三件事：
 *  ① 探测器只认真正的 ollama 可执行文件与运行中的本机服务；
 *  ② 模型名在落到 provider 配置前必须过滤；
 *  ③ provider 路由是免密钥的 OpenAI 兼容端点，接入记录可写可清。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scanEnvironment } from '../src/environment/scanner.ts'
import {
  normalizeOllamaModels,
  ollamaProviderProfile,
  pullOllamaModel,
  readOllamaManifest,
  scanOllama,
  writeOllamaManifest,
  OLLAMA_PROVIDER_ID,
} from '../src/models/ollama.ts'
import type { CommandResult } from '../src/environment/probe.ts'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ollama-test-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('Ollama 模型名与 provider 配置', () => {
  it('过滤非法字符、去重并保留 tag 与命名空间', () => {
    expect(normalizeOllamaModels(['qwen2.5:7b', 'qwen2.5:7b', 'llama3.2', 'bad name', '', 42]))
      .toEqual(['qwen2.5:7b', 'llama3.2'])
    expect(normalizeOllamaModels('library/model:latest')).toEqual(['library/model:latest'])
    expect(normalizeOllamaModels(undefined)).toEqual([])
  })

  it('接入路由是无密钥的 OpenAI 兼容端点', () => {
    const profile = ollamaProviderProfile(['qwen2.5:7b'])
    expect(profile.api).toBe('openai-completions')
    expect(profile.baseURL).toBe('http://127.0.0.1:11434/v1')
    expect(profile.displayName).toBe('本地 · Ollama')
    expect(profile.models).toEqual([{ id: 'qwen2.5:7b', name: 'qwen2.5:7b' }])
    expect('apiKeyEnv' in profile).toBe(false)
    expect(OLLAMA_PROVIDER_ID).toBe('ollama-local')
  })

  it('接入记录可写、可读、可清', async () => {
    expect(await readOllamaManifest(root)).toBeNull()
    await writeOllamaManifest(['qwen2.5:7b', 'bad name'], root)
    const manifest = await readOllamaManifest(root)
    expect(typeof manifest?.connectedAt).toBe('string')
    expect(manifest?.models).toEqual(['qwen2.5:7b'])
    await writeOllamaManifest([], root)
    expect(await readOllamaManifest(root)).toBeNull()
  })
})

describe('Ollama 本机状态', () => {
  it('命中可执行文件、运行中的服务与模型列表', async () => {
    const state = await scanOllama({
      platform: 'win32',
      env: { LOCALAPPDATA: root },
      root,
      hasFile: async path => path.endsWith('ollama.exe'),
      run: async () => 'ollama version is 0.12.0',
      fetchJson: async (url) => {
        if (url.endsWith('/api/version')) return { version: '0.12.0' }
        return { models: [{ name: 'qwen2.5:7b' }, { name: 'llama3.2' }, { name: 42 }] }
      },
    })
    expect(state.installed).toBe(true)
    expect(state.version).toBe('0.12.0')
    expect(state.running).toBe(true)
    expect(state.models).toEqual(['qwen2.5:7b', 'llama3.2'])
    expect(state.baseUrl).toBe('http://127.0.0.1:11434/v1')
  })

  it('未安装时不触发网络探测', async () => {
    const fetchJson = vi.fn()
    const state = await scanOllama({
      platform: 'win32',
      env: { LOCALAPPDATA: root },
      root,
      hasFile: async () => false,
      run: async () => '',
      fetchJson,
    })
    expect(state.installed).toBe(false)
    expect(state.running).toBe(false)
    expect(fetchJson).not.toHaveBeenCalled()
  })

  it('拉取模型前校验模型名，成功后返回最后一行进度', async () => {
    const pull = vi.fn(async () => ({ stdout: 'pulling manifest\nsuccess\n', stderr: '' }))
    const detail = await pullOllamaModel('qwen2.5:7b', {
      platform: 'win32',
      env: { LOCALAPPDATA: root },
      root,
      hasFile: async () => true,
      run: async () => 'ollama version is 0.12.0',
      pull,
    })
    expect(detail).toBe('success')
    expect(pull).toHaveBeenCalledWith(expect.stringContaining('ollama'), ['pull', 'qwen2.5:7b'], expect.any(Number))
    await expect(pullOllamaModel('bad name', { root })).rejects.toThrow('模型名无效')
  })
})

describe('环境检测里的 Ollama 行', () => {
  const command = (stdout: string): CommandResult => ({ ok: true, code: 0, stdout, stderr: '', error: '' })

  it('已安装且落后时给出一键升级', async () => {
    const report = await scanEnvironment({
      dshHome: root,
      home: root,
      platform: 'win32',
      env: { LOCALAPPDATA: root },
      run: async (name, args) => (
        name === 'ollama' && args[0] === '--version' ? command('ollama version is 0.11.0') : { ok: false, code: 1, stdout: '', stderr: '', error: 'missing' }
      ),
      probe: async url => url.includes('11434'),
      hasCredential: async () => false,
      release: async repo => (repo === 'ollama/ollama' ? { tag: 'v0.99.0', url: '' } : null),
      ollamaModels: async () => ['qwen2.5:7b'],
      ipv6: (async () => null) as never,
    })
    const row = report.items.find(item => item.id === 'ollama')
    expect(row?.status).toBe('ok')
    expect(row?.version).toBe('0.11.0')
    expect(row?.upgradeable).toBe('ollama')
    expect(row?.detail.zh).toContain('运行中')
  })

  it('未安装时在 Windows 上提供一键安装', async () => {
    const report = await scanEnvironment({
      dshHome: root,
      home: root,
      platform: 'win32',
      env: { LOCALAPPDATA: root },
      run: async () => ({ ok: false, code: 1, stdout: '', stderr: '', error: 'missing' }),
      probe: async () => false,
      hasCredential: async () => false,
      release: async () => null,
      ipv6: (async () => null) as never,
    })
    const row = report.items.find(item => item.id === 'ollama')
    expect(row?.status).toBe('info')
    expect(row?.installable).toBe('ollama')
  })
})
