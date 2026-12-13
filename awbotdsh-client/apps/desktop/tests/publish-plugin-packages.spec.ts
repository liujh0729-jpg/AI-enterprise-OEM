import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selectPrivateWorkspaceClosure, workspaceRoot } from '../scripts/private-workspace-closure.ts'
import { buildDependencyIndex, assertPublishableVersion, selectDependencyPackages } from '../scripts/publish-plugin-packages.ts'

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

  it('ships every plugin pointing at the rolling release index', () => {
    const manifests = clientManifests()
    expect(manifests.length).toBeGreaterThanOrEqual(7)
    for (const manifest of manifests) {
      expect(manifest.dsh?.update, manifest.name).toEqual({ sources: [{ kind: 'index', url: ROLLING_INDEX_URL }] })
    }
  })

  it('keeps the bundled market catalog on the rolling release assets', () => {
    const catalog = JSON.parse(readFileSync(join(workspaceRoot(), 'packages/client/awbotdsh-market/catalog.json'), 'utf8')) as {
      plugins: Array<{ name: string; spec: string; sources?: unknown }>
    }
    const shipped = catalog.plugins.filter(plugin => plugin.spec.startsWith('https://github.com/'))
    expect(shipped.length).toBeGreaterThanOrEqual(7)
    for (const plugin of shipped) {
      expect(plugin.spec.startsWith(ROLLING_ASSET_PREFIX), plugin.name).toBe(true)
      expect(plugin.sources, plugin.name).toEqual([{ kind: 'index', url: ROLLING_INDEX_URL }])
    }
  })
})
