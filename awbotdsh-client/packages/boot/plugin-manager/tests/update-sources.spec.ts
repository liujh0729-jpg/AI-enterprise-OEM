import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { describeUpdateSource, readUpdateSources, resolvePluginUpdate, type PluginUpdateSource } from '../src/update-sources.ts'

function respond(body: unknown, ok = true): Response {
  return new Response(JSON.stringify(body), { status: ok ? 200 : 500 })
}

const signal = new AbortController().signal

beforeEach(() => { vi.unstubAllGlobals() })
afterEach(() => { vi.restoreAllMocks() })

describe('readUpdateSources', () => {
  it('keeps every well-formed source in declared order', () => {
    const manifest = { dsh: { update: { sources: [
      { kind: 'github', repo: 'acme/widget', release: 'latest', asset: 'acme-widget-*.tgz' },
      { kind: 'github', repo: 'acme/widget' },
      { kind: 'npm', registry: 'https://registry.npmmirror.com/' },
      { kind: 'npm' },
      { kind: 'index', url: 'https://dl.acme.test/plugins/index.json' },
      { kind: 'bundled' },
    ] } } }
    expect(readUpdateSources(manifest)).toEqual([
      { kind: 'github', repo: 'acme/widget', release: 'latest', asset: 'acme-widget-*.tgz' },
      { kind: 'github', repo: 'acme/widget' },
      { kind: 'npm', registry: 'https://registry.npmmirror.com/' },
      { kind: 'npm' },
      { kind: 'index', url: 'https://dl.acme.test/plugins/index.json' },
      { kind: 'bundled' },
    ])
  })

  it.each([
    undefined,
    null,
    {},
    { dsh: {} },
    { dsh: { update: null } },
    { dsh: { update: { sources: 'nope' } } },
    { dsh: { update: { sources: [null, 1, 'x', { kind: 'github', repo: 'no-slash' },
      { kind: 'npm', registry: 'not a url' }, { kind: 'index' }, { kind: 'index', url: 'ftp://acme.test/i.json' }] } } },
  ])('drops everything unusable from %j', (manifest) => {
    expect(readUpdateSources(manifest)).toEqual([])
  })

  it('keeps a source kind it does not know, with a warning, so its declaration stays visible', () => {
    const sources = readUpdateSources({ dsh: { update: { sources: [{ kind: 'oci', url: 'https://acme.test/o' }, { kind: 'npm' }] } } })
    expect(sources).toEqual([
      { kind: 'unknown', declared: 'oci', warning: expect.stringContaining('"oci"') as string },
      { kind: 'npm' },
    ])
  })
})

describe('resolvePluginUpdate', () => {
  it('reads the version and digest off the newest matching GitHub asset', async () => {
    const fetchMock = vi.fn(async (_url: string) => respond({ tag_name: 'v1.8.2', assets: [
      { name: 'aipdd-dsh-awbotdsh-drama-1.8.1.tgz', browser_download_url: 'https://gh/1.8.1.tgz' },
      { name: 'aipdd-dsh-awbotdsh-drama-1.8.2.tgz', browser_download_url: 'https://gh/1.8.2.tgz', digest: `sha256:${'A'.repeat(64)}` },
      { name: 'notes.txt', browser_download_url: 'https://gh/notes' },
    ] }))
    vi.stubGlobal('fetch', fetchMock)
    const sources: PluginUpdateSource[] = [{ kind: 'github', repo: 'acme/oem', asset: 'aipdd-dsh-awbotdsh-drama-*.tgz' }]
    const result = await resolvePluginUpdate(sources, '@aipdd/dsh-awbotdsh-drama', '1.8.1', signal)
    expect(result.update).toEqual({ version: '1.8.2', spec: 'https://gh/1.8.2.tgz', sha256: 'a'.repeat(64), source: sources[0] })
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.github.com/repos/acme/oem/releases/latest')
  })

  it('names one release tag when the source pins one', async () => {
    const fetchMock = vi.fn(async (_url: string) => respond({ assets: [{ name: 'pkg-2.0.0.tgz', browser_download_url: 'https://gh/2.tgz' }] }))
    vi.stubGlobal('fetch', fetchMock)
    const { update } = await resolvePluginUpdate([{ kind: 'github', repo: 'acme/oem', release: 'v2.0.0' }], 'pkg', '1.0.0', signal)
    expect(update?.version).toBe('2.0.0')
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.github.com/repos/acme/oem/releases/v2.0.0')
  })

  it('reports no-asset when nothing matches the pattern', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond({ assets: [{ name: 'other-9.9.9.zip', browser_download_url: 'https://gh/x' }] })))
    const { update, failures } = await resolvePluginUpdate([{ kind: 'github', repo: 'acme/oem', asset: 'pkg-*.tgz' }], 'pkg', '1.0.0', signal)
    expect(update).toBeUndefined()
    expect(failures).toEqual([{ kind: 'github', reason: 'no-asset' }])
  })

  it('reads a self-published index entry with its digest', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond({ plugins: [
      { name: 'other', version: '9.9.9', tarball: 'https://cdn/other.tgz' },
      { name: 'pkg', version: '1.9.0', tarball: 'https://cdn/pkg-1.9.0.tgz', sha256: 'BE' + '0'.repeat(62) },
    ] })))
    const { update } = await resolvePluginUpdate([{ kind: 'index', url: 'https://cdn/index.json' }], 'pkg', '1.8.1', signal)
    expect(update).toMatchObject({ version: '1.9.0', spec: 'https://cdn/pkg-1.9.0.tgz', sha256: 'be' + '0'.repeat(62) })
  })

  it.each([
    { plugins: [{ name: 'pkg', version: '1.9.0' }] },
    { plugins: [{ name: 'pkg', tarball: 'https://cdn/pkg.tgz' }] },
    { plugins: [{ name: 'pkg', version: 'not-semver', tarball: 'https://cdn/pkg.tgz' }] },
    { plugins: [{ name: 'elsewhere', version: '1.9.0', tarball: 'https://cdn/e.tgz' }] },
    null,
  ])('rejects an index that cannot answer %j', async (body) => {
    vi.stubGlobal('fetch', vi.fn(async () => respond(body)))
    const { failures } = await resolvePluginUpdate([{ kind: 'index', url: 'https://cdn/index.json' }], 'pkg', '1.8.1', signal)
    expect(failures).toEqual([{ kind: 'index', reason: 'unreachable' }])
  })

  it('encodes a scoped npm name and takes the highest version', async () => {
    const fetchMock = vi.fn(async (_url: string) => respond({ 'dist-tags': { latest: '1.5.0' }, versions: { '1.4.0': {}, '1.5.1': {} } }))
    vi.stubGlobal('fetch', fetchMock)
    const { update } = await resolvePluginUpdate([{ kind: 'npm', registry: 'https://r.test' }], '@acme/plugin', '1.4.0', signal)
    expect(update).toMatchObject({ version: '1.5.1', spec: '@acme/plugin@1.5.1' })
    expect(fetchMock.mock.calls[0]![0]).toBe('https://r.test/@acme%2Fplugin')
  })

  it('asks npm when an npm source names no registry', async () => {
    const fetchMock = vi.fn(async (_url: string) => respond({ 'dist-tags': { latest: '2.0.0' } }))
    vi.stubGlobal('fetch', fetchMock)
    const { update } = await resolvePluginUpdate([{ kind: 'npm' }], 'plain-pkg', '1.0.0', signal)
    expect(update?.spec).toBe('plain-pkg@2.0.0')
    expect(fetchMock.mock.calls[0]![0]).toBe('https://registry.npmjs.org/plain-pkg')
  })

  it('falls through an unreachable source to the next one', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('api.github.com')) throw new Error('offline')
      return respond({ 'dist-tags': { latest: '2.1.0' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { update, failures } = await resolvePluginUpdate(
      [{ kind: 'github', repo: 'acme/oem' }, { kind: 'npm' }], 'pkg', '1.0.0', signal,
    )
    expect(update?.version).toBe('2.1.0')
    expect(failures).toEqual([{ kind: 'github', reason: 'unreachable' }])
  })

  it('treats an HTTP error as unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond({}, false)))
    const { failures } = await resolvePluginUpdate([{ kind: 'github', repo: 'acme/oem' }], 'pkg', '1.0.0', signal)
    expect(failures).toEqual([{ kind: 'github', reason: 'unreachable' }])
  })

  it('skips bundled sources and reports nothing newer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond({ assets: [{ name: 'pkg-1.0.0.tgz', browser_download_url: 'https://gh/a.tgz' }] })))
    const { update, failures } = await resolvePluginUpdate(
      [{ kind: 'bundled' }, { kind: 'github', repo: 'acme/oem' }], 'pkg', '1.0.0', signal,
    )
    expect(update).toBeUndefined()
    expect(failures).toEqual([{ kind: 'github', reason: 'not-newer' }])
  })

  it.each([undefined, 'latest', 'not-a-version'])(
    'reports no-version when the installed version is %j', async (installed) => {
      vi.stubGlobal('fetch', vi.fn(async () => respond({ assets: [{ name: 'pkg-2.0.0.tgz', browser_download_url: 'https://gh/a.tgz' }] })))
      const { update, failures } = await resolvePluginUpdate([{ kind: 'github', repo: 'acme/oem' }], 'pkg', installed, signal)
      expect(update).toBeUndefined()
      expect(failures).toEqual([{ kind: 'github', reason: 'no-version' }])
    },
  )

  it('stops asking once the caller aborts', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetchMock = vi.fn(async () => respond({ assets: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const { update, failures } = await resolvePluginUpdate(
      [{ kind: 'github', repo: 'acme/oem' }, { kind: 'npm' }], 'pkg', '1.0.0', controller.signal,
    )
    expect(update).toBeUndefined()
    expect(failures).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns nothing when a plugin declares no sources', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    expect(await resolvePluginUpdate([], 'pkg', '1.0.0', signal)).toEqual({ failures: [] })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('describeUpdateSource', () => {
  it.each([
    [{ kind: 'github', repo: 'acme/oem' }, 'github:acme/oem'],
    [{ kind: 'github', repo: 'acme/oem', release: 'latest' }, 'github:acme/oem'],
    [{ kind: 'github', repo: 'acme/oem', release: 'v2.0.0' }, 'github:acme/oem@v2.0.0'],
    [{ kind: 'npm', registry: 'https://r.test' }, 'https://r.test'],
    [{ kind: 'npm' }, 'https://registry.npmjs.org/'],
    [{ kind: 'index', url: 'https://cdn/index.json' }, 'https://cdn/index.json'],
    [{ kind: 'bundled' }, undefined],
  ] as const)('names %j as %s', (source, expected) => {
    expect(describeUpdateSource(source)).toBe(expected)
  })
})
