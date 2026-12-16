import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveBundledSidecar } from '../src/sidecar/bundled.js'
import { fileSha256 } from '../src/sidecar/client.js'

/**
 * 随包 sidecar 的定位与清单校验，以及服务侧默认解析：
 * 配置为空时 sidecarStatus.configured 自动变为 true；产物缺失或清单异常时给出原因。
 */

const tempDirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lc-sidecar-resolve-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

/** 最小宿主：sidecarStatus 不访问凭据、网络或 subprocess。 */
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

const config = (sidecar: { executable: string; sha256: string }) => ({
  ollamaUrl: { get: () => 'http://127.0.0.1:11434' },
  comfyuiUrl: { get: () => 'http://127.0.0.1:8188' },
  funasrUrl: { get: () => 'http://127.0.0.1:8741' },
  lightx2vUrl: { get: () => 'http://127.0.0.1:18752' },
  vectcutUrl: { get: () => 'http://127.0.0.1:9000' },
  accepting: { get: () => false },
  maxConcurrency: { get: () => 1 },
  defaultModel: { get: () => 'm' },
  comfyuiDir: { get: () => '' },
  deviceName: { get: () => 'dev' },
  sidecarExecutable: { get: () => sidecar.executable },
  sidecarSha256: { get: () => sidecar.sha256 },
})

describe('随包 sidecar 解析', () => {
  it('默认从插件包内解析到带清单校验的编译产物', async () => {
    const resolved = resolveBundledSidecar()
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.executable.replaceAll('\\', '/')).toMatch(/sidecar\/evidence-signer\.cjs$/)
    expect(resolved.sha256).toMatch(/^[0-9a-f]{64}$/)
    // 清单摘要必须与实际产物一致，否则启动校验必然失败。
    expect(await fileSha256(resolved.executable)).toBe(resolved.sha256)
  })

  it('发布目录只携带编译后的 sidecar，不带源码（闭源组件）', async () => {
    const resolved = resolveBundledSidecar()
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    const { readdirSync, readFileSync } = await import('node:fs')
    const packageRoot = join(import.meta.dirname, '..')
    const sidecarEntries = readdirSync(join(packageRoot, 'sidecar'))
    // sidecar 发布目录只应有编译产物与清单，不含可读源码。
    expect(sidecarEntries.sort()).toEqual(['evidence-signer.cjs', 'manifest.json'])
    const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { files?: string[] }
    expect(manifest.files).toContain('sidecar')
    expect(manifest.files).not.toContain('sidecar-src')
    expect(manifest.files).not.toContain('src')
  })

  it('找不到清单时返回原因', async () => {
    const root = await tempDir()
    const resolved = resolveBundledSidecar(root)
    expect(resolved.ok).toBe(false)
    if (resolved.ok) return
    expect(resolved.reason).toContain('未找到随包 sidecar 清单')
  })

  it('兼容开发态 src/sidecar 与打包后 lib 两种起点', async () => {
    const root = await tempDir()
    await mkdir(join(root, 'sidecar'), { recursive: true })
    await mkdir(join(root, 'lib'), { recursive: true })
    await mkdir(join(root, 'src', 'sidecar'), { recursive: true })
    const artifact = join(root, 'sidecar', 'evidence-signer.cjs')
    await writeFile(artifact, '// fake signer\n', 'utf8')
    await writeFile(join(root, 'sidecar', 'manifest.json'), JSON.stringify({
      version: 1,
      artifact: 'evidence-signer.cjs',
      sha256: 'a'.repeat(64),
    }), 'utf8')
    const fromLib = resolveBundledSidecar(join(root, 'lib'))
    expect(fromLib.ok).toBe(true)
    if (fromLib.ok) expect(fromLib.executable).toBe(artifact)
    const fromSrc = resolveBundledSidecar(join(root, 'src', 'sidecar'))
    expect(fromSrc.ok).toBe(true)
    if (fromSrc.ok) expect(fromSrc.executable).toBe(artifact)
  })

  it('清单存在但产物缺失时返回原因', async () => {
    const root = await tempDir()
    await mkdir(join(root, 'sidecar'), { recursive: true })
    await writeFile(join(root, 'sidecar', 'manifest.json'), JSON.stringify({
      version: 1,
      artifact: 'missing-signer.mjs',
      sha256: 'a'.repeat(64),
    }), 'utf8')
    const resolved = resolveBundledSidecar(root)
    expect(resolved.ok).toBe(false)
    if (resolved.ok) return
    expect(resolved.reason).toContain('产物缺失')
  })

  it('清单字段非法或路径穿越时拒绝', async () => {
    const root = await tempDir()
    await mkdir(join(root, 'sidecar'), { recursive: true })
    const manifestPath = join(root, 'sidecar', 'manifest.json')
    await writeFile(manifestPath, JSON.stringify({ artifact: '../escape.mjs', sha256: 'a'.repeat(64) }), 'utf8')
    let resolved = resolveBundledSidecar(root)
    expect(resolved.ok).toBe(false)
    if (!resolved.ok) expect(resolved.reason).toContain('artifact 无效')
    await writeFile(manifestPath, JSON.stringify({ artifact: 'signer.mjs', sha256: 'not-a-digest' }), 'utf8')
    resolved = resolveBundledSidecar(root)
    expect(resolved.ok).toBe(false)
    if (!resolved.ok) expect(resolved.reason).toContain('sha256 无效')
    await writeFile(manifestPath, 'not json', 'utf8')
    resolved = resolveBundledSidecar(root)
    expect(resolved.ok).toBe(false)
    if (!resolved.ok) expect(resolved.reason).toContain('合法 JSON')
  })
})

describe('服务侧 sidecarStatus 默认解析', () => {
  it('配置为空时自动使用随包产物，configured 为 true 且无缺失原因', async () => {
    const { LocalCompute } = await import('../src/service.js')
    const service = new LocalCompute(fakeContext() as never, config({ executable: '', sha256: '' }) as never)
    try {
      const status = service.sidecarStatus()
      expect(status.configured).toBe(true)
      expect(status.running).toBe(false)
      expect(status.reason).toBe('')
    } finally {
      await service.dispose()
    }
  })

  it('显式配置不完整时以配置为准并给出原因', async () => {
    const { LocalCompute } = await import('../src/service.js')
    const service = new LocalCompute(fakeContext() as never, config({ executable: '/opt/signer', sha256: '' }) as never)
    try {
      const status = service.sidecarStatus()
      expect(status.configured).toBe(false)
      expect(status.reason).toContain('配置不完整')
      await expect(service.sidecarStart()).rejects.toThrow(/配置不完整/)
    } finally {
      await service.dispose()
    }
  })

  it('显式配置指向可用产物时覆盖随包解析', async () => {
    const bundled = resolveBundledSidecar()
    expect(bundled.ok).toBe(true)
    if (!bundled.ok) return
    const { LocalCompute } = await import('../src/service.js')
    const service = new LocalCompute(fakeContext() as never, config({ executable: bundled.executable, sha256: bundled.sha256 }) as never)
    try {
      const status = service.sidecarStatus()
      expect(status.configured).toBe(true)
      expect(status.reason).toBe('')
    } finally {
      await service.dispose()
    }
  })
})
