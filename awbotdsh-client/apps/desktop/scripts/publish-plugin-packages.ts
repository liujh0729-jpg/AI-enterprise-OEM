/**
 * Publish the profile plugin tarballs a desktop build already prepared, so a client can
 * update each plugin from the source that plugin declares in its own manifest.
 *
 * `prepare-package-set` copies every selected package into
 * `<target>/package-set/desktop-packages/` and records its name, version, file, byte count
 * and sha512 in `desktop-packages.json`. This script re-reads that manifest, keeps the
 * packages that declare `dsh.update.sources` (the product's own plugins), writes
 * `plugins-index.json` next to them, and uploads the index plus those tarballs to one
 * GitHub release. The upload is deliberately separate from the installer upload: an index
 * or a package can be republished without rebuilding the installer.
 *
 * The private workspace packages the family requires at runtime (the closure
 * `pack-private-workspace-packages.ts` packs because no registry can serve them) ride
 * along in the same release: their tarballs plus `dependencies-index.json`. A plugin
 * installed from GitHub therefore never needs a dependency that only exists locally.
 *
 * Everything lands in one rolling release (`--release`, default `plugins`) that the
 * shipped plugins and the market already name as their update source. The channel
 * mirrors one package set: assets uploaded earlier that the current set no longer
 * contains are removed, and the release is created on first publish without taking the
 * repository's `latest` slot.
 *
 * Usage: `pnpm --filter @deepseek-ai/dsh-desktop exec tsx scripts/publish-plugin-packages.ts win-x64 [--release <tag>] [--check] [--verify]`
 *
 * `--verify` writes the same local index documents and fails unless the remote channel
 * already serves identical plugin and dependency entries; packaging uses it before
 * building an installer so a shipped exe never points clients at a stale index.
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { desktopTargetBuildPaths } from './desktop-build-paths.mjs'
import { selectPrivateWorkspaceClosure } from './private-workspace-closure.ts'
import { DESKTOP_PACKAGES_DIR, DESKTOP_PACKAGE_SET_FILE } from '../src/core-package-set.ts'

/** The Desktop targets a package set can be prepared for. */
type BuildTarget = Parameters<typeof desktopTargetBuildPaths>[0]

const BUILD_TARGETS = ['mac-arm64', 'mac-x64', 'win-x64'] as const satisfies readonly BuildTarget[]

/** The package-set manifest `prepare-package-set` writes. */
interface PackageRecord {
  name: string
  version: string
  file: string
  bytes: number
  integrity: string
}

/** One release asset an index reader consumes: a plugin or a private dependency. */
interface ReleaseIndexEntry {
  name: string
  version: string
  tarball: string
  sha256: string
  bytes: number
  /** The release tag the asset was published under. */
  release: string
}

export const INDEX_FILE = 'plugins-index.json'

export const DEPENDENCIES_INDEX_FILE = 'dependencies-index.json'

/**
 * Require an updateable plugin's package version to equal the plugin version it
 * declares. The index and the client compare package versions, while `dsh.version`
 * is the identity the plugin releases on; a shared client bump that rewrites only
 * the package version would otherwise advertise the client release as an update.
 * @param record - Package-set record the index publishes.
 * @param manifest - Manifest read from the packed tarball.
 */
export function assertPublishableVersion(
  record: Pick<PackageRecord, 'name' | 'version'>,
  manifest: { version?: string; dsh?: { version?: unknown } },
): void {
  const pluginVersion = manifest.dsh?.version
  if (typeof pluginVersion !== 'string' || pluginVersion !== manifest.version || pluginVersion !== record.version) {
    throw new Error(
      `plugin publish: ${record.name} packs package version ${String(manifest.version)} `
      + `and plugin version ${String(pluginVersion)}; an updateable plugin's package version must equal its dsh.version`,
    )
  }
}

/**
 * The rolling release the plugins update from. Every plugin manifest and the market
 * default point their `dsh.update` index source at this tag's `plugins-index.json`, so
 * the channel never competes with the installer release line for the `latest` slot.
 */
export const PLUGIN_RELEASE_TAG = 'plugins'

/**
 * Read the packages that declare their own update sources. A package with no manifest, no
 * `dsh.bundle`, or no `dsh.update` block is a framework or transitive copy, not something a
 * client should update on its own, so it stays out of the index.
 * @param packagesRoot - the `desktop-packages` directory holding the tarballs.
 * @param records - the package-set manifest records.
 * @returns the records that ship an update declaration, in manifest order.
 */
export function selectPublishable(records: readonly PackageRecord[], packagesRoot: string): PackageRecord[] {
  return records.filter((record) => {
    const path = join(packagesRoot, record.file)
    if (!existsSync(path)) return false
    const manifest = readTarballManifest(path)
    if (typeof manifest?.name !== 'string' || manifest.dsh?.bundle === undefined || manifest.dsh?.update === undefined) return false
    assertPublishableVersion(record, manifest)
    return true
  })
}

/**
 * Build a release index: one entry per record, naming its release asset URL and SHA-256.
 * @param records - the records to index.
 * @param packagesRoot - directory the tarballs live in, used for SHA-256.
 * @param release - release tag the assets are published under.
 * @param repository - `owner/name` the release belongs to.
 * @returns the index entries, ordered by package name.
 */
function buildReleaseIndex(
  records: readonly PackageRecord[], packagesRoot: string, release: string, repository: string,
): ReleaseIndexEntry[] {
  return records.map(record => ({
    name: record.name,
    version: record.version,
    tarball: `https://github.com/${repository}/releases/download/${release}/${record.file}`,
    sha256: sha256File(join(packagesRoot, record.file)),
    bytes: record.bytes,
    release,
  })).sort((left, right) => left.name.localeCompare(right.name))
}

/**
 * Build the index document for the publishable plugins.
 * @param records - the publishable package records.
 * @param packagesRoot - directory the tarballs live in.
 * @param release - release tag the assets are published under.
 * @param repository - `owner/name` the release belongs to.
 * @returns the index entries, ordered by package name.
 */
export function buildPluginIndex(
  records: readonly PackageRecord[], packagesRoot: string, release: string, repository: string,
): ReleaseIndexEntry[] {
  return buildReleaseIndex(records, packagesRoot, release, repository)
}

/**
 * Read the private dependency tarballs that must travel with the release. The closure is
 * derived from the workspace, so this also proves the package set still carries it.
 * @param packagesRoot - the `desktop-packages` directory holding the tarballs.
 * @param records - the package-set manifest records.
 * @returns the records of the workspace closure, ordered by package name.
 */
export function selectDependencyPackages(records: readonly PackageRecord[], packagesRoot: string): PackageRecord[] {
  const closure = selectPrivateWorkspaceClosure()
  const names = new Set(closure.map(entry => entry.name))
  const selected = records.filter(record => names.has(record.name) && existsSync(join(packagesRoot, record.file)))
  const missing = closure.filter(entry => !selected.some(record => record.name === entry.name))
  if (missing.length > 0) {
    const list = missing.map(entry => entry.name).join(', ')
    throw new Error(`plugin publish: dependency closure not in the package set: ${list}; run prepare:packages first`)
  }
  return selected.sort((left, right) => left.name.localeCompare(right.name))
}

/**
 * Build the dependency index document for one release.
 * @param records - the published dependency records.
 * @param packagesRoot - directory the tarballs live in, used for SHA-256.
 * @param release - release tag the assets are published under.
 * @param repository - `owner/name` the release belongs to.
 * @returns the index entries, ordered by package name.
 */
export function buildDependencyIndex(
  records: readonly PackageRecord[], packagesRoot: string, release: string, repository: string,
): ReleaseIndexEntry[] {
  return buildReleaseIndex(records, packagesRoot, release, repository)
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** Rendered plugin and dependency index documents for one package set. */
export interface PluginIndexDocuments {
  readonly plugins: { schemaVersion: 1; generatedAt: string; repository: string; release: string; plugins: ReleaseIndexEntry[] }
  readonly dependencies: { schemaVersion: 1; generatedAt: string; repository: string; release: string; packages: ReleaseIndexEntry[] }
}

/**
 * Render both index documents for one package set without writing them.
 * @param plugins - publishable plugin records.
 * @param dependencies - private dependency records.
 * @param packagesRoot - directory holding the tarballs.
 * @param release - release tag the assets are published under.
 * @param repository - `owner/name` the release belongs to.
 * @param generatedAt - ISO timestamp stored in both documents.
 * @returns the plugin and dependency index documents.
 */
export function buildPluginIndexDocuments(
  plugins: readonly PackageRecord[], dependencies: readonly PackageRecord[], packagesRoot: string,
  release: string, repository: string, generatedAt: string = new Date().toISOString(),
): PluginIndexDocuments {
  return {
    plugins: {
      schemaVersion: 1, generatedAt, repository, release,
      plugins: buildPluginIndex(plugins, packagesRoot, release, repository),
    },
    dependencies: {
      schemaVersion: 1, generatedAt, repository, release,
      packages: buildDependencyIndex(dependencies, packagesRoot, release, repository),
    },
  }
}

/**
 * Compare expected index entries with the entries in a downloaded index document.
 * @param expected - entries this build would publish.
 * @param document - parsed remote index document.
 * @param field - property holding the entry array (`plugins` or `packages`).
 * @returns one human-readable difference per mismatch; empty when the index matches.
 */
export function comparePluginIndexEntries(
  expected: readonly ReleaseIndexEntry[], document: unknown, field: 'plugins' | 'packages',
): string[] {
  const raw = (document as Record<string, unknown> | undefined)?.[field]
  if (!Array.isArray(raw)) return [`${field}: remote document has no ${field} array`]
  const actual = new Map<string, Record<string, unknown>>()
  for (const item of raw) {
    if (item !== null && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
      actual.set((item as { name: string }).name, item as Record<string, unknown>)
    }
  }
  const differences: string[] = []
  for (const entry of expected) {
    const found = actual.get(entry.name)
    if (found === undefined) {
      differences.push(`${entry.name}: missing (expected ${entry.version})`)
      continue
    }
    actual.delete(entry.name)
    for (const key of ['version', 'tarball', 'sha256', 'bytes', 'release'] as const) {
      if (found[key] !== entry[key]) {
        differences.push(`${entry.name}: ${key} expected ${String(entry[key])}, remote ${String(found[key])}`)
      }
    }
  }
  for (const name of actual.keys()) differences.push(`${name}: extra entry in remote index`)
  return differences
}

/**
 * Fetch one published plugin index document from GitHub.
 * @param repository - `owner/name` the release belongs to.
 * @param release - release tag holding the index asset.
 * @param file - asset name to read.
 * @param fetchImpl - fetch implementation; defaults to global fetch.
 * @returns the parsed JSON index document.
 */
export async function fetchRemotePluginIndex(
  repository: string, release: string, file: string = INDEX_FILE, fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const url = `https://github.com/${repository}/releases/download/${release}/${file}`
  const attempts = 5
  let lastFailure = ''
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, { headers: { accept: 'application/json' } })
      if (!response.ok) {
        throw new Error(`plugin publish: cannot read remote ${file} at ${url}: HTTP ${String(response.status)}`)
      }
      return await response.json()
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('plugin publish:')) throw error
      lastFailure = error instanceof Error ? error.message : String(error)
      if (attempt + 1 < attempts) await delay(500 * (attempt + 1))
    }
  }
  throw new Error(`plugin publish: cannot read remote ${file} at ${url}: ${lastFailure}`)
}

/**
 * Check that the remote rolling channel already serves this package set.
 * @param documents - local index documents.
 * @param repository - `owner/name` the release belongs to.
 * @param release - release tag holding the index asset.
 * @param fetchImpl - fetch implementation; defaults to global fetch.
 * @returns differences; empty when the remote channel matches.
 */
export async function compareRemotePluginIndex(
  documents: PluginIndexDocuments, repository: string, release: string, fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const remotePlugins = await fetchRemotePluginIndex(repository, release, INDEX_FILE, fetchImpl)
  const remoteDependencies = await fetchRemotePluginIndex(repository, release, DEPENDENCIES_INDEX_FILE, fetchImpl)
  return [
    ...comparePluginIndexEntries(documents.plugins.plugins, remotePlugins, 'plugins'),
    ...comparePluginIndexEntries(documents.dependencies.packages, remoteDependencies, 'packages'),
  ]
}

/** The fields this publisher reads from a packed plugin manifest. */
interface PackedPluginManifest {
  name?: string
  version?: string
  dsh?: { version?: unknown; bundle?: unknown; update?: unknown }
}

/**
 * Read `package.json` out of a npm tarball without extracting it. Node can read a member of
 * a `.tgz` only through its own file layout, so the script lists the archive instead:
 * `package/package.json` is npm's fixed member path.
 * @param tarball - the packed `.tgz` path.
 * @returns the manifest, or undefined when the archive names none.
 */
function readTarballManifest(tarball: string): PackedPluginManifest | undefined {
  try {
    // Windows builds of GNU tar read a drive-qualified path as a remote host without this flag.
    const listing = execFileSync('tar', ['--force-local', '-tzf', tarball], { encoding: 'utf8' })
    const entry = listing.split('\n').find(line => /(?:^|\/)package\/package\.json$/u.test(line))
    if (entry === undefined) return undefined
    const body = execFileSync('tar', ['--force-local', '-xzOf', tarball, entry], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 })
    return JSON.parse(body) as PackedPluginManifest
  } catch {
    return undefined
  }
}

/** Resolve the package-set directory of one built target. */
function packagesRootFor(target: BuildTarget): string {
  const paths = desktopTargetBuildPaths(target)
  return join(paths.packageSet, DESKTOP_PACKAGES_DIR)
}

/** Name the target to publish, rejecting an unknown one before anything is uploaded. */
function selectedTarget(requested: string | undefined): BuildTarget {
  if (requested === undefined) return 'win-x64'
  const found = BUILD_TARGETS.find(name => name === requested)
  if (found === undefined) throw new Error(`plugin publish: unsupported target ${requested}`)
  return found
}

/** The repository slug the release belongs to. */
function repositorySlug(): string {
  const remote = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim()
  const match = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/u.exec(remote)
  if (match?.[1] === undefined) throw new Error('plugin publish: cannot read the origin repository slug')
  return match[1]
}

/**
 * Write rendered index documents next to the package-set manifest, not inside the
 * tarball directory: `prepare:dsh` copies that directory verbatim into the runtime and
 * requires it to contain exactly the tarballs named by the package-set descriptor.
 */
export function writePluginIndexDocuments(
  packagesRoot: string, documents: PluginIndexDocuments,
): { plugins: string; dependencies: string } {
  const root = dirname(packagesRoot)
  const plugins = join(root, INDEX_FILE)
  const dependencies = join(root, DEPENDENCIES_INDEX_FILE)
  writeFileSync(plugins, `${JSON.stringify(documents.plugins, null, 2)}\n`)
  writeFileSync(dependencies, `${JSON.stringify(documents.dependencies, null, 2)}\n`)
  return { plugins, dependencies }
}

/** Read one package set and select the records and index documents it would publish. */
export function readPackageSetIndexes(packagesRoot: string, release: string, repository: string): {
  records: PackageRecord[]
  publishable: PackageRecord[]
  dependencies: PackageRecord[]
  documents: PluginIndexDocuments
} {
  const manifestPath = join(packagesRoot, '..', DESKTOP_PACKAGE_SET_FILE)
  if (!existsSync(manifestPath)) {
    throw new Error(`plugin publish: no package set at ${packagesRoot}; run prepare:packages first`)
  }
  const records = JSON.parse(readFileSync(manifestPath, 'utf8')).packages as PackageRecord[]
  const publishable = selectPublishable(records, packagesRoot)
  if (publishable.length === 0) throw new Error('plugin publish: no package in the set declares dsh.update sources')
  const dependencies = selectDependencyPackages(records, packagesRoot)
  const documents = buildPluginIndexDocuments(publishable, dependencies, packagesRoot, release, repository)
  return { records, publishable, dependencies, documents }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2).filter(argument => argument !== '--'),
    allowPositionals: true,
    options: {
      release: { type: 'string' }, set: { type: 'string' },
      check: { type: 'boolean', default: false }, verify: { type: 'boolean', default: false },
    },
  })
  const target = selectedTarget(positionals[0])
  if (positionals.length > 1) throw new Error('plugin publish: expected at most one target')
  const release = values.release?.trim() || PLUGIN_RELEASE_TAG
  const packagesRoot = values.set === undefined ? packagesRootFor(target) : resolve(values.set)
  const repository = repositorySlug()
  const { publishable, dependencies, documents } = readPackageSetIndexes(packagesRoot, release, repository)
  const { plugins: indexPath, dependencies: dependencyIndexPath } = writePluginIndexDocuments(packagesRoot, documents)
  const index = documents.plugins.plugins
  console.log(`plugin publish: ${index.length} plugin(s) indexed for ${release} from ${repository}`)
  for (const entry of index) console.log(`  ${entry.name} ${entry.version} sha256=${entry.sha256.slice(0, 16)}… ${entry.bytes}B`)
  const dependencyIndex = documents.dependencies.packages
  console.log(`plugin publish: ${dependencyIndex.length} private dependenc(ies) staged with the release`)
  for (const entry of dependencyIndex) console.log(`  ${entry.name} ${entry.version} sha256=${entry.sha256.slice(0, 16)}… ${entry.bytes}B`)
  if (values.check === true) {
    console.log(`plugin publish: --check wrote ${indexPath} and ${dependencyIndexPath}; nothing was uploaded`)
    return
  }
  if (values.verify === true) {
    const differences = await compareRemotePluginIndex(documents, repository, release)
    if (differences.length > 0) {
      throw new Error(
        `plugin publish: remote ${INDEX_FILE} for ${release} does not match this package set:\n  ${differences.join('\n  ')}\n`
        + `Run: pnpm --filter @deepseek-ai/dsh-desktop exec tsx scripts/publish-plugin-packages.ts ${positionals[0] ?? 'win-x64'} --release ${release}`,
      )
    }
    console.log(`plugin publish: remote ${INDEX_FILE} matches ${index.length} plugin(s) for ${release}`)
    return
  }
  const files = [
    ...publishable.map(record => join(packagesRoot, record.file)),
    ...dependencies.map(record => join(packagesRoot, record.file)),
    indexPath,
    dependencyIndexPath,
  ]
  const missing = files.filter(file => !existsSync(file) || statSync(file).size === 0)
  if (missing.length > 0) throw new Error(`plugin publish: missing or empty asset(s): ${missing.map(file => basename(file)).join(', ')}`)
  ensureRelease(release)
  execFileSync('gh', ['release', 'upload', release, ...files, '--clobber'], { stdio: 'inherit' })
  console.log(`plugin publish: uploaded ${files.length} asset(s) to ${release}`)
  // The channel mirrors one package set: a tarball from an older set must not linger and
  // keep answering update lookups after its plugin or version left the set.
  const keep = new Set(files.map(file => basename(file)))
  const stale = releaseAssets(release).filter(name => !keep.has(name))
  for (const name of stale) {
    execFileSync('gh', ['release', 'delete-asset', release, name, '--yes'], { stdio: 'inherit' })
    console.log(`plugin publish: removed stale ${name}`)
  }
}

/** Create the rolling channel release once, without taking the repository's latest slot. */
function ensureRelease(tag: string): void {
  try {
    execFileSync('gh', ['release', 'view', tag], { stdio: 'ignore' })
    return
  } catch {
    // The channel release does not exist yet; create it below.
  }
  execFileSync('gh', [
    'release', 'create', tag,
    '--title', 'AWBotDSH 插件更新通道',
    '--notes', '插件、私有依赖与 plugins-index.json 的滚动更新通道；每次发布会整体替换为本批次资产。',
    '--latest=false',
  ], { stdio: 'inherit' })
  console.log(`plugin publish: created release ${tag}`)
}

/** The asset names currently uploaded to one release. */
function releaseAssets(tag: string): string[] {
  const listing = execFileSync('gh', ['release', 'view', tag, '--json', 'assets', '--jq', '.assets[].name'], { encoding: 'utf8' })
  return listing.split('\n').map(name => name.trim()).filter(name => name !== '')
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) await main()
