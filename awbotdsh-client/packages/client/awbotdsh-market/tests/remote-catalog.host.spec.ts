import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mergeCatalogs,
  normalizeGithubReleases,
  normalizeRemoteCatalog,
  readGithubCatalog,
  readRemoteCatalog,
  sortBySource,
  type CatalogPlugin,
} from '../src/remote-catalog.ts'

const BASE = 'https://github.com/acme/oem/releases/download/'
const PREFIX: readonly string[] = [BASE]
const index = (items: unknown[]) => new Response(JSON.stringify({ schemaVersion: 1, plugins: items }), { status: 200 })

let dir = ''

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'market-catalog-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }); vi.restoreAllMocks() })

function options(overrides: Partial<Parameters<typeof readRemoteCatalog>[0]> = {}) {
  return {
    url: 'https://github.com/acme/oem/releases/latest/download/plugins-index.json',
    cacheFile: join(dir, 'cache.json'),
    ttlMs: 60_000,
    allowedSpecPrefixes: PREFIX,
    userAgent: 'test',
    timeoutMs: 5_000,
    now: () => 1_000_000,
    ...overrides,
  }
}

describe('remote market catalog', () => {
  it('normalizes release index and full catalog entries, dropping untrusted specs', () => {
    const entries = normalizeRemoteCatalog({
      plugins: [
        { name: '@acme/one', version: '1.2.3', tarball: BASE + 'one-1.2.3.tgz', sha256: 'a'.repeat(64) },
        { name: '@acme/two', version: '2.0.0', spec: BASE + 'two-2.0.0.tgz', description: ' Two ', tags: ['x'] },
        { name: '@acme/bad', version: '1.0.0', spec: 'https://evil.example/bad.tgz' },
        { name: 'bad name', version: '1.0.0', spec: BASE + 'bad.tgz' },
        { name: '@acme/old', version: 'v1', spec: BASE + 'old.tgz' },
      ],
    }, PREFIX)
    expect(entries.map(entry => entry.name)).toEqual(['@acme/one', '@acme/two'])
    expect(entries[1]).toMatchObject({ description: 'Two', tags: ['x'], source: 'remote' })
    expect(entries[0]?.sha256).toBe('a'.repeat(64))
  })

  it('merges newer remote versions and adds unknown plugins without losing bundled metadata', () => {
    const bundled: CatalogPlugin[] = [
      { name: '@acme/one', version: '1.0.0', spec: BASE + 'one-1.0.0.tgz', description: 'Bundled copy', tags: ['内置'] },
      { name: '@acme/stale', version: '2.0.0', spec: BASE + 'stale-2.0.0.tgz', description: 'Keep me' },
    ]
    const remote = normalizeRemoteCatalog({ plugins: [
      { name: '@acme/one', version: '1.1.0', tarball: BASE + 'one-1.1.0.tgz' },
      { name: '@acme/stale', version: '1.0.0', tarball: BASE + 'stale-1.0.0.tgz' },
      { name: '@acme/new', version: '0.1.0', tarball: BASE + 'new-0.1.0.tgz' },
    ] }, PREFIX)
    const merged = mergeCatalogs(bundled, remote)
    expect(merged.find(entry => entry.name === '@acme/one')).toMatchObject({
      version: '1.1.0', spec: BASE + 'one-1.1.0.tgz', description: 'Bundled copy', tags: ['内置'], source: 'remote',
    })
    expect(merged.find(entry => entry.name === '@acme/stale')).toMatchObject({ version: '2.0.0', description: 'Keep me' })
    expect(merged.find(entry => entry.name === '@acme/new')).toMatchObject({ version: '0.1.0', source: 'remote' })
  })

  it('serves the cached copy inside the TTL and refetches after a manual refresh', async () => {
    const fetchImpl = vi.fn(async () => index([{ name: '@acme/one', version: '1.0.0', tarball: BASE + 'one.tgz' }]))
    const first = await readRemoteCatalog(options({ fetchImpl }))
    expect(first.plugins).toHaveLength(1)
    expect(first.stale).toBe(false)
    const cached = JSON.parse(await readFile(join(dir, 'cache.json'), 'utf8')) as { plugins: Array<{ name: string }> }
    expect(cached.plugins[0]?.name).toBe('@acme/one')
    const second = await readRemoteCatalog(options({ fetchImpl }))
    expect(second.plugins).toHaveLength(1)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    await readRemoteCatalog(options({ fetchImpl }), true)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('falls back to the stale cache when the source fails', async () => {
    const ok = vi.fn(async () => index([{ name: '@acme/one', version: '1.0.0', tarball: BASE + 'one.tgz' }]))
    await readRemoteCatalog(options({ fetchImpl: ok }))
    const failing = vi.fn(async () => new Response('nope', { status: 503 }))
    const result = await readRemoteCatalog(options({ fetchImpl: failing, now: () => 2_000_000 }))
    expect(result.plugins).toHaveLength(1)
    expect(result.stale).toBe(true)
    expect(result.error).toContain('503')
  })

  it('shares one request across concurrent reads', async () => {
    const fetchImpl = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
      return index([{ name: '@acme/one', version: '1.0.0', tarball: BASE + 'one.tgz' }])
    })
    const [left, right] = await Promise.all([
      readRemoteCatalog(options({ fetchImpl })),
      readRemoteCatalog(options({ fetchImpl })),
    ])
    expect(left.plugins).toHaveLength(1)
    expect(right.plugins).toHaveLength(1)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})

const RELEASES = 'https://github.com/acme/oem/releases'

function release(tag: string, assets: Array<{ name: string; size?: number }>) {
  return { tag_name: tag, name: tag, html_url: `${RELEASES}/tag/${tag}`, assets }
}

function githubOptions(overrides: Partial<Parameters<typeof readGithubCatalog>[0]> = {}) {
  return {
    url: `${RELEASES}/latest/download/plugins-index.json`,
    apiUrl: 'https://api.github.com/repos/acme/oem/releases',
    cacheFile: join(dir, 'github-cache.json'),
    ttlMs: 60_000,
    allowedSpecPrefixes: PREFIX,
    userAgent: 'test',
    timeoutMs: 5_000,
    now: () => 1_000_000,
    ...overrides,
  }
}

describe('github releases source', () => {
  it('reads assets of every release, keeping the newest tag per plugin and trusting only allowed specs', () => {
    const entries = normalizeGithubReleases([
      release('v2.0.0', [
        { name: '@other/one-2.0.0.tgz', size: 10 },
        { name: '@acme/one-2.0.0.tgz' },
        { name: '@acme/two-0.3.0.tgz' },
        { name: 'installer-2.0.0.exe' },
        { name: '@acme/bad-latest.tgz' },
      ]),
      release('v1.0.0', [{ name: '@acme/one-1.0.0.tgz' }]),
    ], PREFIX)
    expect(entries.map(entry => entry.name)).toEqual(['@other/one', '@acme/one', '@acme/two'])
    expect(entries[0]).toMatchObject({
      version: '2.0.0',
      spec: `${RELEASES}/download/v2.0.0/@other/one-2.0.0.tgz`,
      source: 'github-releases',
    })
    // 较早的 release 不覆盖已见过的插件。
    expect(entries[1]?.version).toBe('2.0.0')
    expect(entries.some(entry => entry.name === '@acme/bad')).toBe(false)
  })

  it('accepts an already published index and rejects a payload without assets or plugins', () => {
    const fromIndex = normalizeGithubReleases({ plugins: [
      { name: '@acme/one', version: '1.0.0', tarball: BASE + 'one.tgz' },
    ] }, PREFIX)
    expect(fromIndex).toMatchObject([{ name: '@acme/one', source: 'github-releases' }])
    expect(normalizeGithubReleases({ hello: 'world' }, PREFIX)).toEqual([])
  })

  it('orders github entries before catalog entries and keeps one row per plugin', () => {
    const bundled: CatalogPlugin[] = [
      { name: '@acme/one', version: '0.9.0', spec: BASE + 'one-0.9.0.tgz', description: 'Bundled' },
      { name: '@acme/two', version: '1.0.0', spec: BASE + 'two-1.0.0.tgz', description: 'Bundled two' },
    ]
    const github = normalizeGithubReleases([
      release('v2.0.0', [{ name: '@acme/one-1.0.0.tgz' }, { name: '@acme/three-0.1.0.tgz' }]),
    ], PREFIX)
    const merged = mergeCatalogs(bundled, github)
    expect(merged.map(entry => entry.name)).toEqual(['@acme/one', '@acme/three', '@acme/two'])
    expect(merged[0]).toMatchObject({ version: '1.0.0', source: 'github-releases', description: 'Bundled' })
    expect(merged[2]).toMatchObject({ source: 'bundled' })
    // 高优先级源即使版本更低也胜出，但不会出现重复行。
    expect(merged.filter(entry => entry.name === '@acme/one')).toHaveLength(1)
    // 同来源内保持传入顺序：倒序输入后先排 GitHub 段，段内仍是倒序。
    expect(sortBySource([...merged].reverse()).map(entry => entry.name)).toEqual(['@acme/three', '@acme/one', '@acme/two'])
  })

  it('treats the scoped catalog name and the flat release asset name as one plugin', () => {
    const bundled: CatalogPlugin[] = [
      { name: '@acme/media', version: '0.5.1', spec: BASE + 'media-0.5.1.tgz', description: 'Media' },
    ]
    const github = normalizeGithubReleases([
      release('v2.0.0', [{ name: 'acme-media-0.6.0.tgz' }]),
    ], PREFIX)
    const merged = mergeCatalogs(bundled, github)
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({
      name: '@acme/media',
      version: '0.6.0',
      spec: `${RELEASES}/download/v2.0.0/acme-media-0.6.0.tgz`,
      source: 'github-releases',
      description: 'Media',
    })
  })

  it('falls back from the API to the release index and reports both failures without throwing', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('api.github.com')) return new Response('rate limited', { status: 403 })
      return new Response(JSON.stringify({ plugins: [{ name: '@acme/one', version: '1.0.0', tarball: BASE + 'one.tgz' }] }), { status: 200 })
    })
    const result = await readGithubCatalog(githubOptions({ fetchImpl: fetchImpl as unknown as typeof fetch }))
    expect(result.error).toBeNull()
    expect(result.attempted).toEqual([githubOptions().apiUrl, githubOptions().url])
    expect(result.plugins).toMatchObject([{ name: '@acme/one', source: 'github-releases' }])

    const offline = vi.fn(async () => { throw new Error('getaddrinfo ENOTFOUND') })
    const failed = await readGithubCatalog(githubOptions({ fetchImpl: offline as unknown as typeof fetch, now: () => 2_000_000 }))
    expect(failed.error).toContain('ENOTFOUND')
    // 上一次成功的结果从缓存返回，界面因此仍能显示。
    expect(failed.plugins).toHaveLength(1)
    expect(failed.stale).toBe(true)
  })
})
