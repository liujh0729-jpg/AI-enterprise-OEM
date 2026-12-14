import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPluginPackageService, pluginPackageName, PLUGIN_PACKAGE_PIECE_PREFIX } from '../src/network/plugin-packages.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function cacheDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-plugin-packages-'))
  roots.push(root)
  return root
}

function shaOf(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function fakeContext(p2p: unknown): Context {
  return {
    logger: { warn: vi.fn() },
    get: (name: string) => (name === 'awbotdshP2P' ? p2p : undefined),
  } as unknown as Context
}

describe('plugin package P2P channel', () => {
  it('caches a GitHub tarball and publishes it with its sha and piece route', async () => {
    const bytes = Buffer.from('plugin tarball bytes')
    const sha = shaOf(bytes)
    const published: Array<Record<string, unknown>> = []
    const p2p = { publishAsset: vi.fn(async (input: Record<string, unknown>) => { published.push(input); return {} }) }
    const fetchImpl = vi.fn(async () => new Response(bytes))
    const service = createPluginPackageService(
      fakeContext(p2p),
      { p2pEnabled: () => true, seedEndpoint: () => 'http://127.0.0.1:1234', cacheDir: cacheDir() },
      { p2p: () => p2p, fetchImpl },
    )
    await service.seed({ url: 'https://example.test/x-1.0.0.tgz', sha256: sha, name: '@aipdd/x', version: '1.0.0' })
    expect(readFileSync(join(service.directory, `${sha}.tgz`))).toEqual(bytes)
    expect(published).toHaveLength(1)
    expect(published[0]).toMatchObject({
      fileSha256: sha,
      version: 1,
      endpoint: 'http://127.0.0.1:1234',
      name: 'aipdd-x-1.0.0.tgz',
      extra: { piecePath: `/api/platform/link/plugin-packages/serve/${sha}` },
    })
  })

  it('keys the asset by the raw tarball sha while the manifest carries the piece root', async () => {
    const bytes = Buffer.alloc(1024 * 1024 + 1, 7)
    const sha = shaOf(bytes)
    const published: Array<Record<string, unknown>> = []
    const p2p = { publishAsset: vi.fn(async (input: Record<string, unknown>) => { published.push(input); return {} }) }
    const service = createPluginPackageService(
      fakeContext(p2p),
      { p2pEnabled: () => true, seedEndpoint: () => 'http://127.0.0.1:1234', cacheDir: cacheDir() },
      { p2p: () => p2p, fetchImpl: async () => new Response(bytes) },
    )
    await service.seed({ url: 'https://example.test/x-1.0.0.tgz', sha256: sha, name: '@aipdd/x', version: '1.0.0' })
    expect(published[0]?.fileSha256).toBe(sha)
    const extra = published[0]?.extra as { manifest?: { root?: string } } | undefined
    expect(extra?.manifest?.root).not.toBe(sha)
  })

  it('rejects a GitHub tarball whose sha does not match and keeps no cache', async () => {
    const bytes = Buffer.from('tampered bytes')
    const service = createPluginPackageService(
      fakeContext({ publishAsset: vi.fn() }),
      { p2pEnabled: () => true, seedEndpoint: () => 'http://127.0.0.1:1234', cacheDir: cacheDir() },
      { p2p: () => ({ publishAsset: vi.fn() }), fetchImpl: async () => new Response(bytes) },
    )
    await expect(service.seed({
      url: 'https://example.test/x.tgz', sha256: 'a'.repeat(64), name: '@aipdd/x', version: '1.0.0',
    })).rejects.toThrow('sha256')
    expect(existsSync(join(service.directory, `${shaOf(bytes)}.tgz`))).toBe(false)
  })

  it('downloads a tarball from the P2P network into the cache', async () => {
    const bytes = Buffer.from('p2p tarball bytes')
    const sha = shaOf(bytes)
    const root = cacheDir()
    const download = vi.fn(async (_input: unknown, destination: string) => {
      await writeFile(destination, bytes)
      return { ok: true, bytes: bytes.length, name: 'x-1.0.0.tgz' }
    })
    const service = createPluginPackageService(
      fakeContext({ publishAsset: vi.fn() }),
      { p2pEnabled: () => true, seedEndpoint: () => 'http://127.0.0.1:1234', cacheDir: root },
      { p2p: () => ({ publishAsset: vi.fn() }), download },
    )
    const path = await service.fetch({ sha256: sha, name: '@aipdd/x', version: '1.0.0' })
    expect(path).toBe(join(root, `${sha}.tgz`))
    expect(readFileSync(path)).toEqual(bytes)
    expect(download).toHaveBeenCalledWith({ fileSha256: sha, version: 1 }, `${path}.${String(process.pid)}.part`)
  })

  it('does not seed or fetch when the digital-asset P2P switch is off', async () => {
    const fetchImpl = vi.fn()
    const download = vi.fn()
    const service = createPluginPackageService(
      fakeContext(null),
      { p2pEnabled: () => false, seedEndpoint: () => '', cacheDir: cacheDir() },
      { p2p: () => null, fetchImpl, download },
    )
    await service.seed({ url: 'https://example.test/x.tgz', name: '@aipdd/x', version: '1.0.0' })
    expect(fetchImpl).not.toHaveBeenCalled()
    await expect(service.fetch({ sha256: 'b'.repeat(64), name: '@aipdd/x', version: '1.0.0' }))
      .rejects.toThrow('P2P 未开通')
    expect(download).not.toHaveBeenCalled()
  })

  it('serves the requested piece range without exposing other files', async () => {
    const bytes = Buffer.from('plugin tarball bytes')
    const sha = shaOf(bytes)
    const root = cacheDir()
    const download = vi.fn(async (_input: unknown, destination: string) => {
      await writeFile(destination, bytes)
      return { ok: true, bytes: bytes.length, name: 'x.tgz' }
    })
    const service = createPluginPackageService(
      fakeContext({ publishAsset: vi.fn() }),
      { p2pEnabled: () => true, seedEndpoint: () => 'http://127.0.0.1:1234', cacheDir: root },
      { p2p: () => ({ publishAsset: vi.fn() }), download },
    )
    await service.fetch({ sha256: sha, name: '@aipdd/x', version: '1.0.0' })
    const headers: Record<string, string> = {}
    const res = {
      writeHead: (status: number, values: Record<string, string>) => { headers.status = String(status); Object.assign(headers, values) },
      end: vi.fn(), once: vi.fn(), destroy: vi.fn(),
    } as never
    await service.serve({ method: 'HEAD', url: `${PLUGIN_PACKAGE_PIECE_PREFIX}/${sha}/0` } as never, res)
    expect(headers.status).toBe('200')
    expect(headers['content-length']).toBe(String(bytes.length))
    await service.serve({ method: 'HEAD', url: `${PLUGIN_PACKAGE_PIECE_PREFIX}/${sha}/9` } as never, res)
    expect(headers.status).toBe('416')
  })

  it('ignores packages outside the @aipdd scope', async () => {
    const fetchImpl = vi.fn()
    const download = vi.fn()
    const service = createPluginPackageService(
      fakeContext({ publishAsset: vi.fn() }),
      { p2pEnabled: () => true, seedEndpoint: () => 'http://127.0.0.1:1234', cacheDir: cacheDir() },
      { p2p: () => ({ publishAsset: vi.fn() }), fetchImpl, download },
    )
    await service.seed({ url: 'https://example.test/acme-1.0.0.tgz', name: 'acme/plugin', version: '1.0.0' })
    expect(fetchImpl).not.toHaveBeenCalled()
    await expect(service.fetch({ sha256: 'c'.repeat(64), name: 'acme/plugin', version: '1.0.0' }))
      .rejects.toThrow('@aipdd')
    expect(download).not.toHaveBeenCalled()
  })

  it('builds a searchable package file name', () => {
    expect(pluginPackageName('@aipdd/dsh-awbotdsh-api-link', '0.2.7')).toBe('aipdd-dsh-awbotdsh-api-link-0.2.7.tgz')
  })
})
