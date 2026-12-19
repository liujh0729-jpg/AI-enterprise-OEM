/**
 * 市场远程目录：拉取 plugins-index.json / catalog.json / GitHub releases，与随包 catalog 合并并缓存。
 *
 * 信任边界：目录来源由部署配置指定；条目里的 spec 只接受 http(s) 且必须命中允许前缀，
 * 防止远端目录把安装命令指向任意下载地址。缓存放在市场自己的数据目录，读取失败时回退。
 *
 * 来源优先级：GitHub releases > 现有远程目录 > 随包 catalog。同一插件只保留一行，
 * 高优先级来源的版本优先；排序按优先级再按名称，保证重复加载顺序稳定。
 */
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export type CatalogSource = 'github-releases' | 'remote' | 'bundled'

export interface CatalogPlugin {
  name: string
  spec: string
  version: string
  description: string
  homepage?: string
  tags?: string[]
  builtin?: boolean
  sha256?: string
  source?: CatalogSource
}

export interface RemoteCatalogOptions {
  url: string
  cacheFile: string
  ttlMs: number
  allowedSpecPrefixes: readonly string[]
  userAgent: string
  timeoutMs: number
  fetchImpl?: typeof fetch
  now?: () => number
  /** 只读缓存、不发请求：首屏立即渲染时使用。 */
  offline?: boolean
}

export interface RemoteCatalogResult {
  plugins: CatalogPlugin[]
  fetchedAt: number | null
  stale: boolean
  error: string | null
  url: string
}

interface CacheDocument {
  url: string
  fetchedAt: number
  plugins: CatalogPlugin[]
}

const MAX_CATALOG_BYTES = 1024 * 1024
const MAX_PLUGINS = 500

/** 来源优先级：数值越小越靠前。 */
const SOURCE_RANK: Record<CatalogSource, number> = { 'github-releases': 0, remote: 1, bundled: 2 }

function cleanText(value: unknown, max: number): string {
  return (typeof value === 'string' ? value : '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function nameAllowed(name: string): boolean {
  return /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)
}

function versionAllowed(version: string): boolean {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version) || /^\d+\.\d+\.\d+\.\d+$/.test(version)
}

function specAllowed(spec: string, prefixes: readonly string[]): boolean {
  if (!/^https?:\/\//i.test(spec)) return false
  return prefixes.some(prefix => spec.startsWith(prefix))
}

function versionParts(version: string): number[] {
  return version.split('.').map(part => Number.parseInt(part, 10) || 0)
}

function isNewer(candidate: string, current: string): boolean {
  const left = versionParts(candidate)
  const right = versionParts(current)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] || 0) - (right[index] || 0)
    if (difference !== 0) return difference > 0
  }
  return false
}

function rankOf(item: CatalogPlugin): number {
  return SOURCE_RANK[item.source ?? 'bundled']
}

/** Stable order: source priority first, then the catalog's own order preserved by name. */
export function sortBySource(plugins: readonly CatalogPlugin[]): CatalogPlugin[] {
  return plugins
    .map((item, index) => ({ item, index }))
    .sort((left, right) => rankOf(left.item) - rankOf(right.item) || left.index - right.index)
    .map(entry => entry.item)
}

/**
 * Cross-source identity of a plugin.
 *
 * 同一插件在不同来源里的写法不同：目录用 `@aipdd/dsh-awbotdsh-media`，release 资产名用
 * pnpm pack 的扁平形式 `aipdd-dsh-awbotdsh-media-<版本>.tgz`。去掉 scope 并把 `/` 换成 `-`
 * 后两者一致，合并时据此去重。
 * @param name - 包名或资产名里的包名部分。
 * @returns 小写的扁平标识。
 */
export function pluginIdentity(name: string): string {
  return name.trim().toLowerCase().replace(/^@([^/]+)\//, '$1-')
}

/** Normalize either the release index or a full market catalog into market entries. */
export function normalizeRemoteCatalog(
  raw: unknown,
  allowedSpecPrefixes: readonly string[],
  source: CatalogSource = 'remote',
): CatalogPlugin[] {
  const body = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const rows = Array.isArray(body.plugins) ? body.plugins : []
  const entries: CatalogPlugin[] = []
  for (const row of rows.slice(0, MAX_PLUGINS)) {
    if (!row || typeof row !== 'object') continue
    const item = row as Record<string, unknown>
    const name = cleanText(item.name, 200)
    const version = cleanText(item.version, 80)
    const spec = cleanText(item.spec ?? item.tarball, 2000)
    if (!nameAllowed(name) || !versionAllowed(version) || !specAllowed(spec, allowedSpecPrefixes)) continue
    const tags = Array.isArray(item.tags)
      ? item.tags.map(tag => cleanText(tag, 40)).filter(Boolean).slice(0, 10)
      : []
    entries.push({
      name,
      spec,
      version,
      description: cleanText(item.description, 500),
      ...(typeof item.homepage === 'string' && /^https?:\/\//i.test(item.homepage) ? { homepage: cleanText(item.homepage, 500) } : {}),
      ...(tags.length ? { tags } : {}),
      ...(typeof item.builtin === 'boolean' ? { builtin: item.builtin } : {}),
      ...(typeof item.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(item.sha256) ? { sha256: item.sha256.toLowerCase() } : {}),
      source,
    })
  }
  return entries
}

/**
 * GitHub releases 原始载荷归一化。
 *
 * 同时接受三种形态：GitHub REST API 的 releases 数组、单个 release 对象（`assets` 数组），
 * 以及已发布的 plugins-index.json（`plugins` 数组）。资产名里带版本的 tgz 生成
 * `<release 下载前缀>/<资产名>` 的 spec；`plugins-index.json` 资产只作为形状提示，不展开。
 * @param raw - GitHub API 或索引 JSON 解析后的值。
 * @param allowedSpecPrefixes - 可信 spec 前缀。
 * @returns 归一化后的目录条目，source 为 `github-releases`。
 */
export function normalizeGithubReleases(raw: unknown, allowedSpecPrefixes: readonly string[]): CatalogPlugin[] {
  const entries: CatalogPlugin[] = []
  const seen = new Set<string>()
  const pushAsset = (asset: Record<string, unknown>, downloadBase: string): void => {
    const assetName = cleanText(asset.name, 200)
    const match = /^(.+?)-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.tgz$/.exec(assetName)
    if (!match) return
    const name = String(match[1])
    const version = String(match[2])
    const spec = downloadBase + assetName
    if (!nameAllowed(name) || !versionAllowed(version) || !specAllowed(spec, allowedSpecPrefixes)) return
    const key = name.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    entries.push({
      name,
      spec,
      version,
      description: '',
      source: 'github-releases',
    })
  }
  const visitRelease = (release: Record<string, unknown>): void => {
    const assets = Array.isArray(release.assets) ? release.assets : []
    const browserUrl = cleanText(release.html_url, 500).replace(/\/+$/, '').replace(/\/tag\/[^/]+$/i, '')
    // tag 是发布标识（v1.8.4），资产下载固定走 releases/download/<tag>/。
    const tag = cleanText(release.tag_name, 120)
    const downloadBase = tag && browserUrl
      ? `${browserUrl}/download/${encodeURIComponent(tag)}/`
      : ''
    if (!downloadBase) return
    for (const asset of assets) {
      if (asset && typeof asset === 'object') pushAsset(asset as Record<string, unknown>, downloadBase)
    }
  }
  if (Array.isArray(raw)) {
    for (const release of raw.slice(0, 200)) if (release && typeof release === 'object') visitRelease(release as Record<string, unknown>)
    return entries
  }
  const body = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  if (Array.isArray(body.assets)) {
    visitRelease(body)
    return entries
  }
  if (Array.isArray(body.plugins)) return normalizeRemoteCatalog(body, allowedSpecPrefixes, 'github-releases')
  return entries
}

/** Merge remote entries over the bundled catalog; bundled metadata wins, newer specs replace older ones. */
export function mergeCatalogs(bundled: readonly CatalogPlugin[], remote: readonly CatalogPlugin[]): CatalogPlugin[] {
  const merged: CatalogPlugin[] = bundled.map(item => ({ ...item, source: item.source ?? 'bundled' }))
  // 以跨来源身份去重：GitHub 资产名与目录包名写法不同，但指向同一插件。
  const byName = new Map<string, CatalogPlugin>(merged.map(item => [pluginIdentity(item.name), item]))
  for (const candidate of remote) {
    const key = pluginIdentity(candidate.name)
    const current = byName.get(key)
    if (!current) {
      const added: CatalogPlugin = { ...candidate, source: candidate.source ?? 'remote' }
      merged.push(added)
      byName.set(key, added)
      continue
    }
    // GitHub releases 覆盖其它来源；其余来源之间仍只在版本更新时替换。
    const wins = candidate.source === 'github-releases'
      ? current.source !== 'github-releases' || isNewer(candidate.version, current.version)
      : isNewer(candidate.version, current.version)
    if (!wins) continue
    Object.assign(current, {
      // 保留已有序目的规范包名；资产名只是扁平写法，替换显示名会让安装入口改名。
      spec: candidate.spec,
      version: candidate.version,
      source: candidate.source,
      ...(candidate.description && !current.description ? { description: candidate.description } : {}),
      ...(candidate.sha256 ? { sha256: candidate.sha256 } : {}),
      ...(candidate.homepage && !current.homepage ? { homepage: candidate.homepage } : {}),
    })
  }
  return sortBySource(merged)
}

function cacheOf(value: unknown): CacheDocument | null {
  if (!value || typeof value !== 'object') return null
  const doc = value as Record<string, unknown>
  if (typeof doc.url !== 'string' || typeof doc.fetchedAt !== 'number' || !Array.isArray(doc.plugins)) return null
  return { url: doc.url, fetchedAt: doc.fetchedAt, plugins: doc.plugins as CatalogPlugin[] }
}

async function readCache(cacheFile: string): Promise<CacheDocument | null> {
  try {
    return cacheOf(JSON.parse(await readFile(cacheFile, 'utf8')))
  } catch {
    return null
  }
}

async function writeCache(cacheFile: string, document: CacheDocument): Promise<void> {
  await mkdir(dirname(cacheFile), { recursive: true })
  await writeFile(cacheFile, JSON.stringify(document, null, 2) + '\n', { mode: 0o600 })
  await chmod(cacheFile, 0o600).catch(() => undefined)
}

async function fetchJsonText(options: RemoteCatalogOptions): Promise<string> {
  const response = await (options.fetchImpl ?? fetch)(options.url, {
    headers: { accept: 'application/json', 'user-agent': options.userAgent },
    signal: AbortSignal.timeout(options.timeoutMs),
    redirect: 'follow',
  })
  if (!response.ok) throw new Error(`目录请求失败 HTTP ${response.status}`)
  const length = Number(response.headers.get('content-length') || 0)
  if (length > MAX_CATALOG_BYTES) throw new Error('目录响应过大')
  const text = await response.text()
  if (Buffer.byteLength(text) > MAX_CATALOG_BYTES) throw new Error('目录响应过大')
  return text
}

const inflight = new Map<string, Promise<RemoteCatalogResult>>()

/**
 * Read the remote catalog through its cache. A fresh cache is returned without a request; a
 * failed refresh falls back to any cached copy, and an absent cache yields an empty list.
 * @param options Source URL, cache path, TTL, trusted spec prefixes and request settings.
 * @param refresh Ignore the TTL and ask the source again.
 * @returns Remote entries with cache freshness and failure detail.
 */
export function readRemoteCatalog(options: RemoteCatalogOptions, refresh = false): Promise<RemoteCatalogResult> {
  const key = options.cacheFile
  const running = inflight.get(key)
  if (running) return running
  const task = loadRemoteCatalog(options, refresh).finally(() => inflight.delete(key))
  inflight.set(key, task)
  return task
}

async function loadRemoteCatalog(options: RemoteCatalogOptions, refresh: boolean): Promise<RemoteCatalogResult> {
  const now = options.now ?? (() => Date.now())
  const cache = await readCache(options.cacheFile)
  const cached = cache && cache.url === options.url
    ? { ...cache, plugins: normalizeRemoteCatalog({ plugins: cache.plugins }, options.allowedSpecPrefixes) }
    : null
  if (!refresh && cached && now() - cached.fetchedAt < options.ttlMs) {
    return { plugins: cached.plugins, fetchedAt: cached.fetchedAt, stale: false, error: null, url: options.url }
  }
  if (options.offline) {
    return { plugins: cached?.plugins ?? [], fetchedAt: cached?.fetchedAt ?? null, stale: cached !== null, error: null, url: options.url }
  }
  try {
    const plugins = normalizeRemoteCatalog(JSON.parse(await fetchJsonText(options)), options.allowedSpecPrefixes)
    const fetchedAt = now()
    await writeCache(options.cacheFile, { url: options.url, fetchedAt, plugins })
    return { plugins, fetchedAt, stale: false, error: null, url: options.url }
  } catch (error) {
    return {
      plugins: cached?.plugins ?? [],
      fetchedAt: cached?.fetchedAt ?? null,
      stale: cached !== null,
      error: error instanceof Error ? error.message : String(error),
      url: options.url,
    }
  }
}

export interface GithubCatalogOptions extends RemoteCatalogOptions {
  /** GitHub REST API 的 releases 地址；为空时只读 `url`。 */
  apiUrl?: string
}

export interface GithubCatalogResult extends RemoteCatalogResult {
  /** 本次请求命中的地址（API 或索引）。 */
  attempted: readonly string[]
}

const githubInflight = new Map<string, Promise<GithubCatalogResult>>()

/**
 * Read GitHub releases with the shared cache and failure fallback of {@link readRemoteCatalog}.
 *
 * 先请求 REST API，失败再退回 release 索引地址；两者都不通时返回缓存或空列表并带 error，
 * 调用方据此只显示一行提示并在后台退避重试。
 * @param options Cache path, TTL, trusted spec prefixes, request settings and the API address.
 * @param refresh Ignore the TTL and ask GitHub again.
 * @returns GitHub entries with freshness, failure detail and the attempted addresses.
 */
export function readGithubCatalog(options: GithubCatalogOptions, refresh = false): Promise<GithubCatalogResult> {
  const key = options.cacheFile
  const running = githubInflight.get(key)
  if (running) return running
  const task = loadGithubCatalog(options, refresh).finally(() => githubInflight.delete(key))
  githubInflight.set(key, task)
  return task
}

async function loadGithubCatalog(options: GithubCatalogOptions, refresh: boolean): Promise<GithubCatalogResult> {
  const now = options.now ?? (() => Date.now())
  const attempted: string[] = []
  const cache = await readCache(options.cacheFile)
  const cached = cache && cache.url === options.url
    ? { ...cache, plugins: normalizeGithubReleases({ plugins: cache.plugins }, options.allowedSpecPrefixes) }
    : null
  if (!refresh && cached && now() - cached.fetchedAt < options.ttlMs) {
    return { plugins: cached.plugins, fetchedAt: cached.fetchedAt, stale: false, error: null, url: options.url, attempted }
  }
  if (options.offline) {
    return {
      plugins: cached?.plugins ?? [], fetchedAt: cached?.fetchedAt ?? null,
      stale: cached !== null, error: null, url: options.url, attempted,
    }
  }
  const urls = [...new Set([options.apiUrl ?? '', options.url].filter(Boolean))]
  let error: string | null = null
  for (const url of urls) {
    attempted.push(url)
    try {
      const text = await fetchJsonText({ ...options, url })
      const plugins = normalizeGithubReleases(JSON.parse(text), options.allowedSpecPrefixes)
      const fetchedAt = now()
      await writeCache(options.cacheFile, { url: options.url, fetchedAt, plugins })
      return { plugins, fetchedAt, stale: false, error: null, url, attempted }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
    }
  }
  return {
    plugins: cached?.plugins ?? [],
    fetchedAt: cached?.fetchedAt ?? null,
    stale: cached !== null,
    error,
    url: options.url,
    attempted,
  }
}
