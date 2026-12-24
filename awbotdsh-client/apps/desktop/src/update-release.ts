/** GitHub release facts, used when the installed application sealed no updater feed. */

import { gt, valid } from 'semver'

/** Repository whose latest release carries the AWBotDSH installer and the bundled extension packages. */
export const DEFAULT_RELEASE_REPOSITORY = 'liujh0729-jpg/AI-enterprise-OEM'

/** Application-manifest field sealing a different release repository into one build. */
const releaseRepositoryField = 'awbotdshReleaseRepository'

/** GitHub rejects unauthenticated requests without a user agent and answers 404 before the first release. */
const releaseApiPath = '/releases/latest'

/** Asset names become download destinations, so nothing that climbs out of the release page. */
const assetNamePattern = /^[0-9A-Za-z][0-9A-Za-z._+-]*$/
/** GitHub names start with a letter or digit, so `..` cannot pass as an owner or repository. */
const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/
const maxAssets = 100

/** Release assets that replace an installed surface; the version sits between the product name and the suffix. */
const clientAssetPattern: Readonly<Record<'win32' | 'darwin', RegExp>> = {
  win32: /^AWBotDSH-(.+)-win-(?:x64|arm64)(?:-unsigned)?\.exe$/i,
  darwin: /^AWBotDSH-(.+?)(?:-(?:arm64|x64|universal|intel))?(?:-unsigned)?\.dmg$/i,
}
const extensionAssetPattern: Readonly<Record<'enterprise', RegExp>> = {
  enterprise: /^aipdd-enterprise-v(.+)\.zip$/i,
}

/** Timeout for one release metadata request. */
export const RELEASE_CHECK_TIMEOUT_MS = 15_000

/** File attached to the latest release, reduced to what a check and a download need. */
export interface ReleaseAsset {
  readonly name: string
  readonly downloadUrl: string
  readonly size: number
}

/** Upper bound on stored release-note text; dialogs show a shorter summary. */
const MAX_RELEASE_NOTES_CHARS = 4_000
/** Characters kept from the start of release notes in one dialog or notification. */
export const RELEASE_NOTES_SUMMARY_CHARS = 600

/** Newest published release of the configured repository. */
export interface LatestRelease {
  readonly tag: string
  readonly pageUrl: string
  readonly assets: readonly ReleaseAsset[]
  /** Release-note body published with the release, when the repository supplied text. */
  readonly releaseNotes?: string
}

/** Installed surface a release asset can replace. */
export type ReleaseComponentId = 'client' | 'enterprise'

/** Release asset newer than the version installed for that surface. */
export interface ReleaseUpdate {
  readonly id: ReleaseComponentId
  readonly version: string
  readonly downloadUrl: string
  readonly pageUrl: string
  readonly size: number
}

/** Installed version per surface; a surface without a known version is never reported. */
export type ReleaseInstalledVersions = Readonly<{ [Key in ReleaseComponentId]?: string | undefined }>

/** Why one check produced no release; network failures keep distinct user guidance. */
export type ReleaseCheckFailure = 'network' | 'no-release' | 'response'

/** Release check outcome without an exception reaching the presentation layer. */
export type ReleaseCheckResult =
  | { readonly kind: 'release'; readonly release: LatestRelease }
  | { readonly kind: 'failure'; readonly reason: ReleaseCheckFailure }

/**
 * Read the release repository sealed into an installed or packaged manifest.
 * @param manifest - Parsed application manifest.
 * @returns `owner/repository`. An absent field keeps the AWBotDSH release repository; an invalid one rejects.
 */
export function releaseRepository(manifest: unknown): string {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop release: invalid application manifest')
  if (!(releaseRepositoryField in manifest)) return DEFAULT_RELEASE_REPOSITORY
  const repository = (manifest as Record<string, unknown>)[releaseRepositoryField]
  if (typeof repository !== 'string' || !repositoryPattern.test(repository)) {
    throw new Error('desktop release: invalid packaged release repository')
  }
  return repository
}

/**
 * Public release metadata for one repository; unauthenticated requests are rate limited per address.
 * @param repository - `owner/repository`.
 * @returns Absolute API URL.
 */
export function releaseApiUrl(repository: string): string {
  if (!repositoryPattern.test(repository)) throw new Error('desktop release: invalid release repository')
  return `https://api.github.com/repos/${repository}${releaseApiPath}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** GitHub page and asset addresses share the `/owner/name/releases/...` path on the github.com host. */
function githubUrl(value: unknown, expected: readonly string[], minSegments: number): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2_048) return undefined
  let url: URL
  try { url = new URL(value) } catch { return undefined }
  const segments = url.pathname.split('/')
  const matches = url.protocol === 'https:' && url.host === 'github.com'
    && segments.length >= minSegments && expected.every((item, index) => segments[index + 3] === item)
  return matches ? url.href : undefined
}

/**
 * Reduce a GitHub release document to the fields the check uses.
 * @param value - Parsed response body.
 * @returns Release facts, or undefined when the document is not a usable release.
 */
export function parseLatestRelease(value: unknown): LatestRelease | undefined {
  if (!isRecord(value)) return undefined
  const tag = value.tag_name
  if (typeof tag !== 'string' || tag.length === 0 || tag.length > 128) return undefined
  const pageUrl = githubUrl(value.html_url, ['releases'], 5)
  if (pageUrl === undefined || !Array.isArray(value.assets) || value.assets.length > maxAssets) return undefined
  const assets: ReleaseAsset[] = []
  for (const entry of value.assets) {
    if (!isRecord(entry) || typeof entry.name !== 'string' || !assetNamePattern.test(entry.name)) return undefined
    const downloadUrl = githubUrl(entry.browser_download_url, ['releases', 'download'], 6)
    if (downloadUrl === undefined) return undefined
    const size = typeof entry.size === 'number' && Number.isSafeInteger(entry.size) && entry.size >= 0 ? entry.size : 0
    assets.push({ name: entry.name, downloadUrl, size })
  }
  const notes = normalizeReleaseNotes(value.body)
  return {
    tag,
    pageUrl,
    assets,
    ...(notes === undefined ? {} : { releaseNotes: notes }),
  }
}

/** Cut text to a character budget without leaving half of a surrogate pair behind. */
function sliceText(text: string, limit: number): string {
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '')
}

/**
 * Normalize release-note text from a release document or updater feed.
 * @param value - Candidate note text.
 * @returns Trimmed, newline-normalized text bounded to the stored limit, or undefined when empty.
 */
export function normalizeReleaseNotes(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.replace(/\r\n?/gu, '\n').trim()
  if (normalized === '') return undefined
  return normalized.length <= MAX_RELEASE_NOTES_CHARS ? normalized : sliceText(normalized, MAX_RELEASE_NOTES_CHARS)
}

/**
 * Compress published release notes into a short plain-text summary for one dialog or notification.
 * @param notes - Release-note text from GitHub or the updater feed.
 * @param limit - Maximum characters kept; longer text ends with an ellipsis.
 * @returns Trimmed summary, or undefined when no usable notes were supplied.
 */
export function releaseNotesSummary(notes: string | undefined, limit = RELEASE_NOTES_SUMMARY_CHARS): string | undefined {
  if (notes === undefined) return undefined
  const normalized = notes.replace(/\r\n?/gu, '\n').trim()
  if (normalized === '') return undefined
  if (normalized.length <= limit) return normalized
  return `${sliceText(normalized, limit).trimEnd()}…`
}

function assetVersion(pattern: RegExp, name: string): string | undefined {
  const match = pattern.exec(name)
  const version = match?.[1]
  if (version === undefined || valid(version, { loose: true }) === null) return undefined
  return version
}

/**
 * List release assets newer than the installed versions of the same surfaces.
 * @param release - Checked release.
 * @param installed - Version currently installed per surface.
 * @param platform - Platform whose installer asset the client can replace itself with.
 * @returns One entry per surface with a newer published asset, in client-then-extension order.
 */
export function releaseUpdates(release: LatestRelease, installed: ReleaseInstalledVersions,
  platform: NodeJS.Platform): ReleaseUpdate[] {
  const updates: ReleaseUpdate[] = []
  const clientPattern = platform === 'darwin' ? clientAssetPattern.darwin : clientAssetPattern.win32
  const rules: readonly { id: ReleaseComponentId; pattern: RegExp }[] = [
    { id: 'client', pattern: clientPattern },
    { id: 'enterprise', pattern: extensionAssetPattern.enterprise },
  ]
  for (const rule of rules) {
    const current = installed[rule.id]
    if (current === undefined || valid(current, { loose: true }) === null) continue
    let newest: { readonly version: string; readonly asset: ReleaseAsset } | undefined
    for (const asset of release.assets) {
      const version = assetVersion(rule.pattern, asset.name)
      if (version === undefined) continue
      if (newest === undefined || gt(version, newest.version, { loose: true })) newest = { version, asset }
    }
    if (newest !== undefined && gt(newest.version, current, { loose: true })) {
      updates.push({ id: rule.id, version: newest.version, downloadUrl: newest.asset.downloadUrl,
        pageUrl: release.pageUrl, size: newest.asset.size })
    }
  }
  return updates
}

/**
 * Fetch the latest release without downloading any asset.
 * @param repository - `owner/repository` from {@link releaseRepository}.
 * @param fetchImpl - Transport under test; defaults to the process fetch.
 * @param timeoutMs - Request deadline.
 * @returns The release, or the reason the check produced nothing.
 */
export async function checkLatestRelease(repository: string, fetchImpl: typeof fetch = fetch,
  timeoutMs: number = RELEASE_CHECK_TIMEOUT_MS): Promise<ReleaseCheckResult> {
  const url = releaseApiUrl(repository)
  try {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: 'application/vnd.github+json' },
      redirect: 'manual',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    })
    if (response.status === 404) return { kind: 'failure', reason: 'no-release' }
    if (response.status === 403 || response.status === 429) return { kind: 'failure', reason: 'response' }
    if (!response.ok) return { kind: 'failure', reason: 'response' }
    const release = parseLatestRelease(await response.json())
    return release === undefined ? { kind: 'failure', reason: 'response' } : { kind: 'release', release }
  } catch {
    // Rejected transport covers DNS, the request deadline, and a non-JSON body; all present as an unreachable check.
    return { kind: 'failure', reason: 'network' }
  }
}
