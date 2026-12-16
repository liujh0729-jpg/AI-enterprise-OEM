import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ComfyAssets } from '../src/tools/comfyui/assets.ts'
import { installComfyExtension } from '../src/tools/comfyui/host/extension-install.js'

describe('内置 ComfyUI 资源', () => {
  it('从插件 assets 写入桥接扩展', async () => {
    const root = resolve(import.meta.dirname, '../assets/comfyui')
    const assets = new ComfyAssets(root)
    expect(assets.path('bridge.js')).toBe(join(root, 'bridge.js'))

    const target = await mkdtemp(join(tmpdir(), 'drama-comfy-extension-'))
    try {
      const result = await installComfyExtension(assets, { customNodesDir: target }, 'http://127.0.0.1:3080')
      expect(result.status).toBe('installed')
      const loader = await readFile(join(target, 'dsh-comfyui-bridge', 'web', 'loader.js'), 'utf8')
      expect(loader).toContain('http://127.0.0.1:3080')
    } finally {
      await rm(target, { recursive: true, force: true })
    }
  })

  it('资源根目录由实例持有，两个实例互不影响', () => {
    expect(new ComfyAssets('/a/bridge').path('bridge.js')).toBe(join('/a/bridge', 'bridge.js'))
    expect(new ComfyAssets('/c/other').path('bridge.js')).toBe(join('/c/other', 'bridge.js'))
    expect(() => new ComfyAssets('')).toThrow('尚未初始化')
  })
})
