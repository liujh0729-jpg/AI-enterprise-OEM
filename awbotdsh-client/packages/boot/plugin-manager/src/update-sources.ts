/**
 * Per-package update sources, as each plugin declares them in its own manifest under
 * `dsh.update.sources`. A bundle may list several, in the order it wants them asked; the
 * first source that answers with a newer semver version wins. Nothing here gates a host:
 * an operator or a user decides what they install, and this module only reads what a
 * package says about where its own releases live.
 * @module @deepseek-ai/dsh-plugin-manager/update-sources
 */

import semver from 'semver'

/** A GitHub release channel: the newest release, or one named tag. */
export interface GithubUpdateSource {
  readonly kind: 'github'
  /** `owner/repository`. */
  readonly repo: string
  /** `'latest'` (default) or one release tag. */
  readonly release?: string | undefined
  /** Asset name pattern; `*` matches any run of characters. Defaults to `*.tgz`. */
  readonly asset?: string | undefined
}

/** A public or self-hosted npm registry packument. */
export interface NpmUpdateSource {
  readonly kind: 'npm'
  /** Registry root URL; defaults to npm itself. */
  readonly registry?: string | undefined
}

/** One JSON catalog the operator publishes, carrying explicit tarball URLs and digests. */
export interface IndexUpdateSource {
  readonly kind: 'index'
  /** Absolute https URL of the index document. */
  readonly url: string
}

/** The plugin only moves with the client package that carries it. */
export interface BundledUpdateSource {
  readonly kind: 'bundled'
}

/** A source kind this build does not know how to ask; kept so its declaration is shown, never asked. */
export interface UnknownUpdateSource {
  readonly kind: 'unknown'
  /** The kind the manifest declared, verbatim. */
  readonly declared: string
  /** What the reader could not use, for display beside the plugin. */
  readonly warning: string
}

/** Where one plugin says its newer versions live; a kind this build does not know is carried as `UnknownUpdateSource`. */
export type PluginUpdateSource = GithubUpdateSource | NpmUpdateSource | IndexUpdateSource | BundledUpdateSource | UnknownUpdateSource

/** One newer release a source offered, in a form pnpm can install. */
export interface ResolvedPluginUpdate {
  readonly version: string
  /** Install spec: a tarball URL, or `name@version` for a registry. */
  readonly spec: string
  /** Lower-case SHA-256 hex, when the source published one. */
  readonly sha256?: string | undefined
  /** The source that answered. */
  readonly source: PluginUpdateSource
}

/** Why a source could not answer, kept so the UI can say what was tried. */
export interface UpdateSourceFailure {
  readonly kind: PluginUpdateSource['kind']
  readonly reason: 'unreachable' | 'no-asset' | 'no-version' | 'invalid' | 'not-newer'
}

/** npm's own registry, used when an `npm` source names none. */
const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org/'

/** GitHub API host the `github` kind reads release metadata from. */
const GITHUB_API = 'https://api.github.com'

/** Trailing semver of a pnpm tarball name, e.g. `aipdd-dsh-awbotdsh-drama-1.8.2.tgz`. */
const TARBALL_VERSION = /-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\.tgz$/

/**
 * Read and normalize the sources one manifest declares. Malformed entries are dropped
 * rather than thrown, because a bad declaration must not hide the rest of a bundle's row.
 * @param manifest - a bundle manifest, read without validation.
 * @returns the declared sources, in the declared order; empty when none are usable.
 */
export function readUpdateSources(manifest: unknown): PluginUpdateSource[] {
  const declared = (manifest as { dsh?: { update?: unknown } } | undefined)?.dsh?.update
  const list = (declared as { sources?: unknown } | undefined)?.sources
  if (!Array.isArray(list)) return []
  const sources: PluginUpdateSource[] = []
  for (const entry of list) {
    const source = normalizeSource(entry)
    if (source !== undefined) sources.push(source)
  }
  return sources
}

/**
 * Name where one declared source keeps a plugin's code, as the bundle detail states it.
 * @param source - one source read from a bundle manifest.
 * @returns a `github:<repo>` label, a registry or index URL, or undefined when the plugin
 * only moves with the client package that carries it.
 */
export function describeUpdateSource(source: PluginUpdateSource): string | undefined {
  switch (source.kind) {
    case 'bundled':
      return undefined
    case 'github':
      return source.release === undefined || source.release === 'latest'
        ? `github:${source.repo}`
        : `github:${source.repo}@${source.release}`
    case 'npm':
      return source.registry ?? DEFAULT_NPM_REGISTRY
    case 'index':
      return source.url
    default:
      // An unknown kind has no address this build can name; its warning carries the declaration instead.
      return undefined
  }
}

/** One declared entry as a typed source, or undefined when it cannot be read. */
function normalizeSource(entry: unknown): PluginUpdateSource | undefined {
  if (entry === null || typeof entry !== 'object') return undefined
  const record = entry as Record<string, unknown>
  switch (record.kind) {
    case 'bundled':
      return { kind: 'bundled' }
    case 'github': {
      if (typeof record.repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(record.repo)) return undefined
      const release = typeof record.release === 'string' && record.release.trim() !== '' ? record.release.trim() : undefined
      const asset = typeof record.asset === 'string' && record.asset.trim() !== '' ? record.asset.trim() : undefined
      return { kind: 'github', repo: record.repo, ...release === undefined ? {} : { release }, ...asset === undefined ? {} : { asset } }
    }
    case 'npm': {
      if (record.registry !== undefined && (typeof record.registry !== 'string' || !isHttpUrl(record.registry))) return undefined
      return { kind: 'npm', ...record.registry === undefined ? {} : { registry: record.registry } }
    }
    case 'index': {
      if (typeof record.url !== 'string' || !isHttpUrl(record.url)) return undefined
      return { kind: 'index', url: record.url }
    }
    default: {
      // A kind this build does not know is kept, so the plugin's row still shows where it says its releases
      // live; it is never asked, and the warning says so instead of dropping the declaration silently.
      const declared = typeof record.kind === 'string' && record.kind !== '' ? record.kind : 'unknown'
      return { kind: 'unknown', declared, warning: `update source kind ${JSON.stringify(declared)} is not supported by this DSH; it is shown but never asked` }
    }
  }
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

/** An asset pattern as a matcher; `*` spans any characters, and a bare name matches exactly. */
function assetMatcher(pattern: string | undefined): (name: string) => boolean {
  const value = pattern ?? '*.tgz'
  if (!value.includes('*')) return name => name === value
  const parts = value.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`))
  const expression = new RegExp(`^${parts.join('.*')}$`)
  return name => expression.test(name)
}

/** The GitHub `asset.digest` form is `sha256:<hex>`; other digests are ignored. */
function digestSha256(digest: unknown): string | undefined {
  if (typeof digest !== 'string') return undefined
  const match = /^sha256:([0-9a-f]{64})$/i.exec(digest.trim())
  return match?.[1]?.toLowerCase()
}

/** Where one lookup stopped: an unreachable host, or a release with nothing matching. */
type SourceMiss = 'unreachable' | 'no-asset'

/** Ask one GitHub release channel for the newest matching tarball asset. */
async function resolveGithub(source: GithubUpdateSource, signal: AbortSignal): Promise<ResolvedPluginUpdate | SourceMiss> {
  const release = source.release ?? 'latest'
  let response: Response
  try {
    response = await fetch(`${GITHUB_API}/repos/${source.repo}/releases/${encodeURIComponent(release)}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'deepseek-harness-plugin-manager' },
      cache: 'no-store',
      signal,
    })
  } catch {
    return 'unreachable'
  }
  if (!response.ok) return 'unreachable'
  const body = await response.json().catch(() => null) as { tag_name?: unknown; assets?: unknown } | null
  const assets = Array.isArray(body?.assets) ? body.assets as Record<string, unknown>[] : []
  const matches = assets.filter(asset => typeof asset.name === 'string' && assetMatcher(source.asset)(asset.name))
  // Release assets are newest-last by upload order, but a re-upload can break that; sort by
  // parsed version so the release that actually carries the highest version answers.
  const ranked = matches
    .map(asset => ({
      name: String(asset.name), version: TARBALL_VERSION.exec(String(asset.name))?.[1],
      sha256: digestSha256(asset.digest), url: asset.browser_download_url,
    }))
    .filter((entry): entry is { name: string; version: string; sha256: string | undefined; url: unknown } =>
      typeof entry.version === 'string' && semver.valid(entry.version) !== null)
    .sort((left, right) => semver.rcompare(left.version, right.version))
  const best = ranked[0]
  if (best === undefined || typeof best.url !== 'string') return 'no-asset'
  return { version: best.version, spec: best.url, ...best.sha256 === undefined ? {} : { sha256: best.sha256 }, source }
}

/** Ask one index document for the entry that names this package. */
async function resolveIndex(source: IndexUpdateSource, name: string, signal: AbortSignal): Promise<ResolvedPluginUpdate | SourceMiss> {
  let response: Response
  try {
    response = await fetch(source.url, { headers: { accept: 'application/json' }, cache: 'no-store', signal })
  } catch {
    return 'unreachable'
  }
  if (!response.ok) return 'unreachable'
  const body = await response.json().catch(() => null) as { plugins?: unknown } | null
  const entries = Array.isArray(body?.plugins) ? body.plugins as Record<string, unknown>[] : []
  const entry = entries.find(item => item.name === name)
  if (entry === undefined) return 'unreachable'
  const version = typeof entry.version === 'string' && semver.valid(entry.version) !== null ? entry.version : undefined
  const tarball = typeof entry.tarball === 'string' ? entry.tarball : undefined
  if (version === undefined || tarball === undefined) return 'unreachable'
  const sha256 = typeof entry.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(entry.sha256) ? entry.sha256.toLowerCase() : undefined
  return { version, spec: tarball, ...sha256 === undefined ? {} : { sha256 }, source }
}

/** Ask one npm registry packument for the package's newest version. */
async function resolveNpm(source: NpmUpdateSource, name: string, signal: AbortSignal): Promise<ResolvedPluginUpdate | SourceMiss> {
  const registry = (source.registry ?? DEFAULT_NPM_REGISTRY).replace(/\/+$/, '')
  const path = name.startsWith('@') ? `/${name.slice(0, name.indexOf('/'))}%2F${name.slice(name.indexOf('/') + 1)}` : `/${name}`
  let response: Response
  try {
    response = await fetch(`${registry}${path}`, { headers: { accept: 'application/vnd.npm.install-v1+json' }, cache: 'no-store', signal })
  } catch {
    return 'unreachable'
  }
  if (!response.ok) return 'unreachable'
  const body = await response.json().catch(() => null) as { 'dist-tags'?: Record<string, unknown>; versions?: Record<string, unknown> } | null
  const tagged = body?.['dist-tags']?.latest
  const candidates = [...new Set([
    typeof tagged === 'string' && semver.valid(tagged) !== null ? tagged : undefined,
    ...Object.keys(body?.versions ?? {}).filter(version => semver.valid(version) !== null),
  ].filter((version): version is string => version !== undefined))]
    .sort((left, right) => semver.rcompare(left, right))
  const version = candidates[0]
  if (version === undefined) return 'unreachable'
  return { version, spec: `${name}@${version}`, source }
}

/**
 * Resolve the newest version a plugin's sources offer.
 *
 * Sources are asked in declared order; the first that answers with a version greater than
 * `installed` wins. An unreachable source falls through to the next one, and its reason is
 * returned so a caller can report what was tried instead of a bare failure.
 * @param sources - the plugin's declared sources.
 * @param name - the package name being updated.
 * @param installed - the installed version, or undefined when it cannot be read.
 * @param signal - ends an in-flight lookup.
 * @returns the resolved update, or the reasons no source produced one.
 */
export async function resolvePluginUpdate(
  sources: readonly PluginUpdateSource[], name: string, installed: string | undefined, signal: AbortSignal,
): Promise<{ update?: ResolvedPluginUpdate; failures: UpdateSourceFailure[] }> {
  const failures: UpdateSourceFailure[] = []
  for (const source of sources) {
    if (signal.aborted) break
    if (source.kind === 'bundled') continue
    // An unknown kind is shown with its warning but cannot be asked; the next source still gets its turn.
    if (source.kind === 'unknown') {
      failures.push({ kind: 'unknown', reason: 'invalid' })
      continue
    }
    const answer = source.kind === 'github'
      ? await resolveGithub(source, signal)
      : source.kind === 'index'
        ? await resolveIndex(source, name, signal)
        : await resolveNpm(source, name, signal)
    if (answer === 'unreachable') {
      failures.push({ kind: source.kind, reason: 'unreachable' })
      continue
    }
    if (answer === 'no-asset') {
      failures.push({ kind: source.kind, reason: 'no-asset' })
      continue
    }
    if (installed === undefined || semver.valid(installed) === null) {
      failures.push({ kind: source.kind, reason: 'no-version' })
      continue
    }
    if (!semver.gt(answer.version, installed)) {
      failures.push({ kind: source.kind, reason: 'not-newer' })
      continue
    }
    return { update: answer, failures }
  }
  return { failures }
}
