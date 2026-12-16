import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ComfyRuntime } from '../src/tools/comfyui/host/runtime.js'
import { FileSettings } from '../src/tools/comfyui/host/settings.js'

// config.json had four read-modify-write sites (connect, MCP switch, launcher select, launcher
// preparation) and every one wrote its own snapshot. The settings adapter is the single writer;
// these specs pin that no concurrent update can drop another's key and that the file only ever
// appears complete.

const directories: string[] = []
const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-comfy-settings-'))
  directories.push(dir)
  return dir
}
afterEach(async () => {
  while (directories.length) await rm(directories.pop() as string, { recursive: true, force: true })
})

describe('ComfyUI 配置单写', () => {
  it('并发更新合并而不是互相覆盖', async () => {
    const dir = await tempDir()
    const file = join(dir, 'config.json')
    const settings = new FileSettings(file)
    await Promise.all([
      settings.update(current => ({ ...current, url: 'http://127.0.0.1:8188' })),
      settings.update(current => ({ ...current, mcpEnabled: false })),
      settings.update(current => ({ ...current, launcher: { path: 'C:\\AI\\run.bat', kind: 'launcher' } })),
      settings.update(current => ({ ...current, customNodesDir: 'C:\\AI\\ComfyUI\\custom_nodes' })),
    ])
    const document = JSON.parse(await readFile(file, 'utf8')) as {
      url: string
      mcpEnabled: boolean
      launcher: { path: string; kind: string }
      customNodesDir: string
    }
    expect(document).toEqual({
      url: 'http://127.0.0.1:8188',
      mcpEnabled: false,
      launcher: { path: 'C:\\AI\\run.bat', kind: 'launcher' },
      customNodesDir: 'C:\\AI\\ComfyUI\\custom_nodes',
    })
    // The replace is atomic: no half-written temp file is left beside the document.
    expect(await readdir(dir)).toEqual(['config.json'])
  })

  it('runtime 的 connect 开关与其它写入共用同一个文档', async () => {
    const dir = await tempDir()
    const file = join(dir, 'config.json')
    const runtime = new ComfyRuntime(file)
    await Promise.all([
      runtime.setMcpEnabled(false),
      runtime.settings.update(current => ({ ...current, customNodesDir: 'C:\\nodes' })),
      runtime.settings.update(current => ({ ...current, launcher: { path: 'C:\\AI\\main.py', kind: 'comfyui' } })),
    ])
    const document = JSON.parse(await readFile(file, 'utf8')) as {
      url: string
      mcpEnabled: boolean
      launcher: { path: string; kind: string }
      customNodesDir: string
    }
    expect(document.mcpEnabled).toBe(false)
    expect(document.url).toBe('http://127.0.0.1:8188')
    expect(document.customNodesDir).toBe('C:\\nodes')
    expect(document.launcher).toEqual({ path: 'C:\\AI\\main.py', kind: 'comfyui' })
  })

  it('缺失的文档读出空配置；保留未知键', async () => {
    const dir = await tempDir()
    const settings = new FileSettings(join(dir, 'nested', 'config.json'))
    expect(await settings.read()).toEqual({})
    await settings.update(current => ({ ...current, futureKey: 'kept' } as never))
    await settings.update(current => ({ ...current, mcpEnabled: true }))
    expect(await settings.read()).toMatchObject({ futureKey: 'kept', mcpEnabled: true })
  })

  it('非法文档被明确拒绝，不会被静默覆盖', async () => {
    const dir = await tempDir()
    const file = join(dir, 'config.json')
    await expect(new FileSettings(file).update(current => current)).resolves.toBeDefined()
    const settings = new FileSettings(file)
    const fs = await import('node:fs/promises')
    await fs.writeFile(file, '{ not json')
    await expect(settings.read()).rejects.toThrow()
    await expect(settings.update(current => current)).rejects.toThrow()
  })
})
