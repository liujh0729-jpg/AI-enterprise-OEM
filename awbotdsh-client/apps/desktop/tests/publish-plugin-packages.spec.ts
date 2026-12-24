import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selectPrivateWorkspaceClosure, workspaceRoot } from '../scripts/private-workspace-closure.ts'
import {
  assertPublishableVersion, buildDependencyIndex, buildPluginIndexDocuments, comparePluginIndexEntries,
  compareRemotePluginIndex, fetchRemotePluginIndex, selectDependencyPackages, type PluginIndexDocuments,
  writePluginIndexDocuments,
} from '../scripts/publish-plugin-packages.ts'

interface DependencyRecord {
  name: string
  version: string
  file: string
  bytes: number
  integrity: string
}

/** The rolling channel every shipped plugin and the market name as their update source. */
const ROLLING_INDEX_URL = 'https://github.com/liujh0729-jpg/AI-enterprise-OEM/releases/download/plugins/plugins-index.json'
const ROLLING_ASSET_PREFIX = 'https://github.com/liujh0729-jpg/AI-enterprise-OEM/releases/download/plugins/'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Mirror the workspace closure into a temp package set with one file per entry. */
function fixture(): { root: string; records: DependencyRecord[] } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-publish-deps-'))
  roots.push(root)
  const records = selectPrivateWorkspaceClosure().map((entry, index) => {
    const file = `dependency-${String(index)}.tgz`
    const body = `tarball of ${entry.name}`
    writeFileSync(join(root, file), body)
    return { name: entry.name, version: '1.0.0', file, bytes: Buffer.byteLength(body), integrity: 'sha512-placeholder' }
  })
  return { root, records }
}

describe('private workspace dependency closure', () => {
  it('carries the runtime dependencies no registry can serve', () => {    const names = selectPrivateWorkspaceClosure().map(entry => entry.name)
    expect(names).toEqual(expect.arrayContaining([
      '@deepseek-ai/dsh-p2p-core',
      '@dsh-remote/client-core',
      '@dsh-remote/crypto',
      '@dsh-remote/protocol',
      '@dsh-remote/webrtc',
    ]))
  })

  it('publishes every closure package that the package set carries', () => {
    const { root, records } = fixture()
    const selected = selectDependencyPackages(records, root)
    expect(selected.map(record => record.name)).toEqual(records.map(record => record.name).sort((left, right) => left.localeCompare(right)))
  })

  it('refuses a package set that misses a closure package', () => {
    const { root, records } = fixture()
    const dropped = records[0]!
    expect(() => selectDependencyPackages(records.slice(1), root)).toThrow(dropped.name)
  })

  it('indexes each dependency with its release URL and sha256', () => {
    const { root, records } = fixture()
    const first = records[0]!
    const index = buildDependencyIndex([first], root, 'v1.8.2', 'owner/repo')
    const digest = createHash('sha256').update(`tarball of ${first.name}`).digest('hex')
    expect(index).toEqual([{
      name: first.name,
      version: first.version,
      tarball: `https://github.com/owner/repo/releases/download/v1.8.2/${first.file}`,
      sha256: digest,
      bytes: first.bytes,
      release: 'v1.8.2',
    }])
  })

  it('refuses an updateable plugin whose package version is not its dsh.version', () => {
    const record = { name: '@aipdd/dsh-plugin', version: '1.8.3' }
    expect(() => { assertPublishableVersion(record, { version: '1.8.3', dsh: { version: '1.8.3' } }) }).not.toThrow()
    expect(() => { assertPublishableVersion(record, { version: '1.8.3', dsh: { version: '0.4.1' } }) })
      .toThrow(/must equal its dsh\.version/)
    expect(() => { assertPublishableVersion(record, { version: '1.8.3' }) }).toThrow(/must equal its dsh\.version/)
    expect(() => { assertPublishableVersion(record, { version: '0.4.1', dsh: { version: '0.4.1' } }) })
      .toThrow(/must equal its dsh\.version/)
  })
})

describe('rolling update channel declarations', () => {
  function clientManifests(): Array<{ name?: string; dsh?: { update?: unknown } }> {
    const root = workspaceRoot()
    return globSync('packages/client/*/package.json', { cwd: root })
      .map(path => JSON.parse(readFileSync(join(root, path), 'utf8')) as { name?: string; dsh?: { update?: unknown } })
      .filter(manifest => manifest.dsh?.update !== undefined)
  }

  function catalogNames(): Set<string> {
    const catalog = JSON.parse(readFileSync(join(workspaceRoot(), 'packages/client/awbotdsh-market/catalog.json'), 'utf8')) as {
      plugins: Array<{ name: string }>
    }
    return new Set(catalog.plugins.map(plugin => plugin.name))
  }

  it('ships every market plugin pointing at npm first and the rolling release index as fallback', () => {
    const shippedNames = catalogNames()
    const manifests = clientManifests().filter(manifest => manifest.name !== undefined && shippedNames.has(manifest.name))
    expect(manifests.length).toBeGreaterThanOrEqual(5)
    for (const manifest of manifests) {
      expect(manifest.dsh?.update, manifest.name).toEqual({
        sources: [{ kind: 'npm' }, { kind: 'index', url: ROLLING_INDEX_URL }],
      })
    }
  })

  it('keeps the bundled market catalog on the rolling release assets', () => {
    const catalog = JSON.parse(readFileSync(join(workspaceRoot(), 'packages/client/awbotdsh-market/catalog.json'), 'utf8')) as {
      plugins: Array<{ name: string; spec: string; sources?: unknown }>
    }
    const shipped = catalog.plugins.filter(plugin => plugin.spec.startsWith('https://github.com/'))
    expect(shipped.length).toBeGreaterThanOrEqual(5)
    for (const plugin of shipped) {
      expect(plugin.spec.startsWith(ROLLING_ASSET_PREFIX), plugin.name).toBe(true)
      expect(plugin.sources, plugin.name).toEqual([{ kind: 'index', url: ROLLING_INDEX_URL }])
    }
  })
})

describe('plugin index documents and remote verification', () => {
  it('renders plugin and dependency documents with release URLs and digests', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-publish-index-'))
    roots.push(root)
    const packagesRoot = join(root, 'desktop-packages')
    mkdirSync(packagesRoot)
    const pluginBody = 'plugin tarball'
    const dependencyBody = 'dependency tarball'
    writeFileSync(join(packagesRoot, 'pkg-1.2.3.tgz'), pluginBody)
    writeFileSync(join(packagesRoot, 'dep-1.0.0.tgz'), dependencyBody)
    const plugin = { name: '@aipdd/pkg', version: '1.2.3', file: 'pkg-1.2.3.tgz', bytes: Buffer.byteLength(pluginBody), integrity: 'sha512-x' }
    const dependency = { name: '@dsh-remote/crypto', version: '1.0.0', file: 'dep-1.0.0.tgz', bytes: Buffer.byteLength(dependencyBody), integrity: 'sha512-y' }
    const documents = buildPluginIndexDocuments([plugin], [dependency], packagesRoot, 'plugins', 'owner/repo', '2026-12-21T00:00:00.000Z')
    expect(documents.plugins).toEqual({
      schemaVersion: 1, generatedAt: '2026-12-21T00:00:00.000Z', repository: 'owner/repo', release: 'plugins',
      plugins: [{
        name: '@aipdd/pkg', version: '1.2.3',
        tarball: 'https://github.com/owner/repo/releases/download/plugins/pkg-1.2.3.tgz',
        sha256: createHash('sha256').update(pluginBody).digest('hex'),
        bytes: Buffer.byteLength(pluginBody), release: 'plugins',
      }],
    })
    expect(documents.dependencies.packages).toHaveLength(1)
    expect(comparePluginIndexEntries(documents.plugins.plugins, documents.plugins, 'plugins')).toEqual([])
    expect(comparePluginIndexEntries(documents.dependencies.packages, documents.dependencies, 'packages')).toEqual([])
    const written = writePluginIndexDocuments(packagesRoot, documents)
    expect(written.plugins).toBe(join(root, 'plugins-index.json'))
    expect(written.dependencies).toBe(join(root, 'dependencies-index.json'))
    expect(readdirSync(packagesRoot).sort()).toEqual(['dep-1.0.0.tgz', 'pkg-1.2.3.tgz'])
    expect(JSON.parse(readFileSync(written.plugins, 'utf8'))).toEqual(documents.plugins)
  })

  it('reports missing, differing and extra remote entries', () => {
    const entry = { name: '@aipdd/pkg', version: '1.2.3', tarball: 'https://example.test/pkg.tgz', sha256: 'a'.repeat(64), bytes: 10, release: 'plugins' }
    expect(comparePluginIndexEntries([entry], { plugins: [] }, 'plugins')).toEqual(['@aipdd/pkg: missing (expected 1.2.3)'])
    expect(comparePluginIndexEntries([entry], { plugins: [{ ...entry, version: '1.2.2', sha256: 'b'.repeat(64) }] }, 'plugins'))
      .toEqual([
        `@aipdd/pkg: version expected 1.2.3, remote 1.2.2`,
        `@aipdd/pkg: sha256 expected ${'a'.repeat(64)}, remote ${'b'.repeat(64)}`,
      ])
    expect(comparePluginIndexEntries([entry], { plugins: [{ ...entry, name: '@aipdd/extra' }] }, 'plugins'))
      .toEqual(['@aipdd/pkg: missing (expected 1.2.3)', '@aipdd/extra: extra entry in remote index'])
    expect(comparePluginIndexEntries([entry], {}, 'plugins')).toEqual(['plugins: remote document has no plugins array'])
  })

  it('fetches the rolling index URLs and compares both documents', async () => {
    const documents: PluginIndexDocuments = {
      plugins: { schemaVersion: 1, generatedAt: 't', repository: 'owner/repo', release: 'plugins', plugins: [
        { name: '@aipdd/pkg', version: '1.2.3', tarball: 'https://github.com/owner/repo/releases/download/plugins/pkg-1.2.3.tgz', sha256: 'a'.repeat(64), bytes: 10, release: 'plugins' },
      ] },
      dependencies: { schemaVersion: 1, generatedAt: 't', repository: 'owner/repo', release: 'plugins', packages: [] },
    }
    const requested: string[] = []
    const fetchImpl = (async (url: string | URL | Request) => {
      const address = String(url)
      requested.push(address)
      const body = address.endsWith('/dependencies-index.json') ? { packages: [] } : { plugins: documents.plugins.plugins }
      return new Response(JSON.stringify(body), { status: 200 })
    }) as typeof fetch
    await expect(compareRemotePluginIndex(documents, 'owner/repo', 'plugins', fetchImpl)).resolves.toEqual([])
    expect(requested).toEqual([
      'https://github.com/owner/repo/releases/download/plugins/plugins-index.json',
      'https://github.com/owner/repo/releases/download/plugins/dependencies-index.json',
    ])
  })

  it('fails reading a missing remote index with the URL and HTTP status', async () => {
    const fetchImpl = (async () => new Response('missing', { status: 404 })) as typeof fetch
    await expect(fetchRemotePluginIndex('owner/repo', 'plugins', 'plugins-index.json', fetchImpl))
      .rejects.toThrow('HTTP 404')
  })

  it('retries a transient network failure when reading a remote index', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      if (calls === 1) throw new TypeError('fetch failed')
      return new Response(JSON.stringify({ plugins: [] }), { status: 200 })
    }) as typeof fetch
    await expect(fetchRemotePluginIndex('owner/repo', 'plugins', 'plugins-index.json', fetchImpl))
      .resolves.toEqual({ plugins: [] })
    expect(calls).toBe(2)
  })

  it('keeps profile and market catalog pins on the packaged plugin versions', () => {
    const root = workspaceRoot()
    const catalog = JSON.parse(readFileSync(join(root, 'packages/client/awbotdsh-market/catalog.json'), 'utf8')) as {
      plugins: Array<{ name: string; spec: string; version: string }>
    }
    const profile = readFileSync(join(root, 'packages/boot/app-boot/src/profile.ts'), 'utf8')
    const shippedNames = new Set(catalog.plugins.map(plugin => plugin.name))
    for (const manifestPath of globSync('packages/client/*/package.json', { cwd: root })) {
      const manifest = JSON.parse(readFileSync(join(root, manifestPath), 'utf8')) as {
        name: string; version: string; dsh?: { version?: string; update?: unknown }
      }
      if (manifest.dsh?.update === undefined || !shippedNames.has(manifest.name)) continue
      const catalogEntry = catalog.plugins.find(plugin => plugin.name === manifest.name)
      expect(catalogEntry, manifest.name).toBeDefined()
      expect(catalogEntry?.version, manifest.name).toBe(manifest.version)
      expect(catalogEntry?.spec.endsWith(`-${manifest.version}.tgz`), manifest.name).toBe(true)
      const pin = new RegExp(`'${manifest.name}': '([^']+)'`, 'u').exec(profile)
      if (pin) expect(pin[1], manifest.name).toBe(manifest.version)
    }
  })
})
