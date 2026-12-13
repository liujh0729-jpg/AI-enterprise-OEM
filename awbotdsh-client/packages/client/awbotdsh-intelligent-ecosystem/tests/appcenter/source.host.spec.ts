import { mkdtemp, rm, stat, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GitHubAppCenterSource, candidateUrls, createGitHubAppCenterSource, parseRepoSpec, type SourceDeps, type SourceSpec } from '../../src/appcenter/source.ts'

const SHA = 'a'.repeat(64)
const RAW_MAIN = 'https://raw.githubusercontent.com/owner/repo/main/appcenter/index.json'
const RAW_TAG = 'https://raw.githubusercontent.com/owner/repo/v1.0.0/appcenter/index.json'
const RELEASE_TAG = 'https://github.com/owner/repo/releases/download/v1.0.0/appcenter-index.json'
const RELEASE_LATEST = 'https://github.com/owner/repo/releases/latest/download/appcenter-index.json'
const OBJECTS = 'https://objects.githubusercontent.com/github-production-release-asset/1?token=abc'

let cacheDir = ''

interface Call { url: string; init: RequestInit }

function appcenterIndex(name = '官方应用中心'): Record<string, unknown> {
  return {
    schema: 1,
    name,
    updatedAt: '2026-12-13T08:00:00Z',
    apps: [{
      appId: 'app_demo',
      name: '演示小游戏',
      version: '1.0.0',
      runtime: 'G1',
      entry: 'index.html',
      size: 5242880,
      sha256: SHA,
      download: 'https://github.com/owner/repo/releases/download/v1.0.0/demo.zip',
      permissions: {},
      p2pContribution: 'required',
    }],
  }
}

function json(value: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json', ...headers } })
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location } })
}

interface Stub { calls: Call[]; fetch: typeof globalThis.fetch }

function stubFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>): Stub {
  const calls: Call[] = []
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push({ url, init: init ?? {} })
    return handler(url, init ?? {})
  }
  return { calls, fetch: fn }
}

function sourceOf(fetcher: typeof globalThis.fetch, overrides: Partial<SourceDeps> = {}): GitHubAppCenterSource {
  return createGitHubAppCenterSource({ cacheDir, fetch: fetcher, now: () => new Date('2026-12-13T09:00:00Z'), ...overrides })
}

function headerOf(init: RequestInit, name: string): string | undefined {
  const headers = init.headers as Record<string, string> | undefined
  return headers?.[name]
}

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'awbotdsh-appcenter-source-'))
})

afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true })
})

describe('candidate URLs', () => {
  it('prefers the Release asset and falls back to the repo path', () => {
    expect(candidateUrls({ owner: 'owner', repo: 'repo', ref: 'v1.0.0', refKind: 'tag' })).toEqual([
      { url: RELEASE_TAG, origin: 'release' },
      { url: RAW_TAG, origin: 'repo' },
    ])
    expect(candidateUrls({ owner: 'owner', repo: 'repo' })).toEqual([{ url: RELEASE_LATEST, origin: 'release' }])
    expect(candidateUrls({ owner: 'owner', repo: 'repo', ref: 'main' })).toEqual([{ url: RAW_MAIN, origin: 'repo' }])
  })

  it('parses owner/repo from full URLs and rejects malformed specs', () => {
    expect(parseRepoSpec('https://github.com/owner/repo.git')).toEqual({ owner: 'owner', repo: 'repo' })
    expect(parseRepoSpec(' owner/repo ')).toEqual({ owner: 'owner', repo: 'repo' })
    expect(parseRepoSpec('owner/repo/sub')).toBeNull()
    expect(parseRepoSpec('https://gitlab.com/owner/repo')).toBeNull()
    expect(parseRepoSpec('owner/')).toBeNull()
  })
})

describe('GitHub source', () => {
  it('reads the repo path for a branch ref and caches the index privately', async () => {
    const stub = stubFetch(() => json(appcenterIndex(), { etag: 'W/"v1"' }))
    const source = sourceOf(stub.fetch)
    const result = await source.readIndex({ owner: 'owner', repo: 'repo', ref: 'main' })

    expect(stub.calls.map(call => call.url)).toEqual([RAW_MAIN])
    expect(result).toMatchObject({ etag: 'W/"v1"', origin: 'repo', notModified: false, fetchedAt: '2026-12-13T09:00:00.000Z' })
    expect(result.index.apps).toHaveLength(1)

    const cacheFile = source.cacheFileOf({ owner: 'owner', repo: 'repo', ref: 'main' })
    const cache = JSON.parse(await readFile(cacheFile, 'utf8')) as { schema: number; etag: string; index: { apps: unknown[] } }
    expect(cache.schema).toBe(1)
    expect(cache.etag).toBe('W/"v1"')
    expect(cache.index.apps).toHaveLength(1)
    if (process.platform !== 'win32') {
      expect((await stat(cacheFile)).mode & 0o777).toBe(0o600)
    }
  })

  it('revalidates with If-None-Match and serves the cached index on 304', async () => {
    let etagSeen = ''
    const stub = stubFetch((_url, init) => {
      const ifNoneMatch = headerOf(init, 'if-none-match')
      if (ifNoneMatch) {
        etagSeen = ifNoneMatch
        return new Response(null, { status: 304, headers: { etag: ifNoneMatch } })
      }
      return json(appcenterIndex(), { etag: 'W/"v2"' })
    })
    const source = sourceOf(stub.fetch)
    const spec: SourceSpec = { owner: 'owner', repo: 'repo', ref: 'main' }

    const first = await source.readIndex(spec)
    const second = await source.readIndex(spec)

    expect(stub.calls).toHaveLength(2)
    expect(etagSeen).toBe('W/"v2"')
    expect(second.notModified).toBe(true)
    expect(second.index).toEqual(first.index)
    expect(second.etag).toBe('W/"v2"')
  })

  it('prefers the Release asset and follows a redirect to objects.githubusercontent.com', async () => {
    const stub = stubFetch(url => (url === RELEASE_LATEST ? redirect(OBJECTS) : json(appcenterIndex(), { etag: 'W/"r1"' })))
    const result = await sourceOf(stub.fetch).readIndex({ owner: 'owner', repo: 'repo' })

    expect(stub.calls.map(call => call.url)).toEqual([RELEASE_LATEST, OBJECTS])
    expect(result).toMatchObject({ origin: 'release', url: OBJECTS, etag: 'W/"r1"' })
  })

  it('falls back to the repo path when the Release asset is missing', async () => {
    const stub = stubFetch(url => (url === RELEASE_TAG ? new Response(null, { status: 404 }) : json(appcenterIndex())))
    const result = await sourceOf(stub.fetch).readIndex({ owner: 'owner', repo: 'repo', ref: 'v1.0.0', refKind: 'tag' })

    expect(stub.calls.map(call => call.url)).toEqual([RELEASE_TAG, RAW_TAG])
    expect(result.origin).toBe('repo')
  })

  it('refuses redirects to hosts outside the allowlist', async () => {
    const stub = stubFetch(() => redirect('https://evil.example.com/payload.json'))
    await expect(sourceOf(stub.fetch).readIndex({ owner: 'owner', repo: 'repo' })).rejects.toMatchObject({ code: 'redirect.blocked' })
    expect(stub.calls).toHaveLength(1)
  })

  it('refuses an https → http redirect downgrade', async () => {
    const stub = stubFetch(() => redirect(OBJECTS.replace('https://', 'http://')))
    await expect(sourceOf(stub.fetch).readIndex({ owner: 'owner', repo: 'repo' })).rejects.toMatchObject({ code: 'redirect.blocked' })
  })

  it('stops after the redirect budget', async () => {
    const stub = stubFetch(() => redirect(RELEASE_LATEST))
    await expect(sourceOf(stub.fetch).readIndex({ owner: 'owner', repo: 'repo' })).rejects.toMatchObject({ code: 'redirect.too-many' })
    expect(stub.calls).toHaveLength(6)
  })

  it('rejects an index that fails schema validation and does not cache it', async () => {
    const stub = stubFetch(() => json({ schema: 2, apps: [] }))
    const source = sourceOf(stub.fetch)
    const spec: SourceSpec = { owner: 'owner', repo: 'repo', ref: 'main' }

    const error = await source.readIndex(spec).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'index.invalid' })
    expect((error as { issues: { code: string }[] }).issues.map(item => item.code)).toEqual(['schema.unsupported'])
    expect(await source.readCachedIndex(spec)).toBeNull()
  })

  it('treats 403/429 as retryable and falls back to the repo path', async () => {
    const stub = stubFetch(url => (url === RELEASE_TAG ? new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }) : json(appcenterIndex())))
    const result = await sourceOf(stub.fetch).readIndex({ owner: 'owner', repo: 'repo', ref: 'v1.0.0', refKind: 'tag' })
    expect(result.origin).toBe('repo')
  })

  it('only sends If-None-Match for the address that produced the cache', async () => {
    const stub = stubFetch((url, init) => {
      if (url === RELEASE_TAG) {
        return headerOf(init, 'if-none-match') ? json(appcenterIndex()) : json(appcenterIndex(), { etag: 'W/"tag"' })
      }
      return json(appcenterIndex())
    })
    const source = sourceOf(stub.fetch)
    const spec: SourceSpec = { owner: 'owner', repo: 'repo', ref: 'v1.0.0', refKind: 'tag' }
    await source.readIndex(spec)

    const fallback = stubFetch((url) => {
      if (url === RELEASE_TAG) return new Response(null, { status: 404 })
      return json(appcenterIndex())
    })
    const second = sourceOf(fallback.fetch)
    await second.readIndex(spec)
    expect(headerOf(fallback.calls[1]?.init ?? {}, 'if-none-match')).toBeUndefined()
  })

  it('maps transport failures and timeouts to structured errors', async () => {
    const timeout = stubFetch(() => {
      const error = new Error('The operation was aborted due to timeout')
      error.name = 'TimeoutError'
      throw error
    })
    await expect(sourceOf(timeout.fetch).readIndex({ owner: 'owner', repo: 'repo' })).rejects.toMatchObject({ code: 'source.timeout' })

    const network = stubFetch(() => {
      throw new Error('getaddrinfo ENOTFOUND github.com')
    })
    const error = await sourceOf(network.fetch).readIndex({ owner: 'owner', repo: 'repo' }).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'source.network' })
    expect((error as Error).message).toContain('ENOTFOUND')
  })

  it('rejects an oversized index body', async () => {
    const stub = stubFetch(() => json(appcenterIndex()))
    const source = sourceOf(stub.fetch, { maxIndexBytes: 32 })
    await expect(source.readIndex({ owner: 'owner', repo: 'repo', ref: 'main' })).rejects.toMatchObject({ code: 'index.too-large' })
  })

  it('rejects invalid specs before any request', async () => {
    const stub = stubFetch(() => json(appcenterIndex()))
    const source = sourceOf(stub.fetch)
    await expect(source.readIndex({ owner: 'bad owner', repo: 'repo' })).rejects.toMatchObject({ code: 'source.invalid-spec' })
    await expect(source.readIndex({ owner: 'owner', repo: 'repo', ref: 'bad ref!' })).rejects.toMatchObject({ code: 'source.invalid-spec' })
    expect(stub.calls).toHaveLength(0)
  })

  it('serves the cached index offline without any network access', async () => {
    const spec: SourceSpec = { owner: 'owner', repo: 'repo', ref: 'main' }
    await sourceOf(stubFetch(() => json(appcenterIndex())).fetch).readIndex(spec)

    const offline = stubFetch(() => {
      throw new Error('should not be called')
    })
    const cached = await sourceOf(offline.fetch).readCachedIndex(spec)
    expect(cached?.notModified).toBe(true)
    expect(cached?.index.apps[0]?.appId).toBe('app_demo')
    expect(offline.calls).toHaveLength(0)
  })
})
