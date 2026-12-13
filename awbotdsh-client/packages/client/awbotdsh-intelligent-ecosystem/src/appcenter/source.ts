/**
 * 应用中心目录的 GitHub 源读取（设计文档 §17.2、§17.3、§17.5）。
 *
 * - 索引位置按优先级：Release 资产 `appcenter-index.json`，其次仓库路径 `appcenter/index.json`。
 * - 只允许 https 与白名单域名；重定向逐跳校验，落到非白名单即拒绝（防 SSRF 与投毒）。
 * - 条件请求（ETag / If-None-Match）+ 本地缓存，缓存目录由调用方注入，0600 原子写。
 * - 单次请求 20 秒超时；网络实现用全局 fetch，不新增依赖。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/appcenter/source
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { AppCenterError, DEFAULT_MAX_PACKAGE_BYTES, DOWNLOAD_HOST_ALLOWLIST, isAllowedDownloadUrl, validateIndex, type AppCenterIndex, type ValidateIndexOptions } from './manifest.ts'
import { readJsonFile, writeJsonFile } from '../shared/json-store.ts'

/** 引用类型：分支跟随最新提交，标签与 latest 走 Release 资产。 */
export type SourceRefKind = 'branch' | 'tag' | 'latest'

/** 一个 GitHub 源：`owner/repo` 加上引用。 */
export interface SourceSpec {
  owner: string
  repo: string
  /** 分支名或标签名；`latest` 不用填写。 */
  ref?: string
  /** 缺省时：给了 `ref` 视为分支，否则视为 latest Release。 */
  refKind?: SourceRefKind
}

/**
 * 依赖注入：缓存目录由调用方给出；`fetch` 只给测试替换，
 * 生产路径始终使用全局 fetch。
 */
export interface SourceDeps {
  /** 本地缓存目录（不存在时由本模块创建）。 */
  cacheDir: string
  fetch?: typeof fetch
  now?: () => Date
  timeoutMs?: number
  maxIndexBytes?: number
  allowedHosts?: readonly string[]
  /** 索引校验参数，透传给 {@link validateIndex}。 */
  validation?: ValidateIndexOptions
}

/** `readIndex` 的返回值；`fetchedAt` 是本次取得索引的时间。 */
export interface SourceIndexResult {
  index: AppCenterIndex
  etag: string
  fetchedAt: string
  /** 真正返回索引的地址（重定向后的最终 URL）。 */
  url: string
  origin: 'release' | 'repo'
  /** true 表示 304，索引来自本地缓存。 */
  notModified: boolean
}

interface SourceCacheFile {
  schema: 1
  url: string
  etag: string
  fetchedAt: string
  index: unknown
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const RETRYABLE_CODES = new Set(['source.not-found', 'source.rate-limited', 'source.http-error'])
const MAX_REDIRECTS = 5
const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_MAX_INDEX_BYTES = 1024 * 1024
const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/
const REF_PATTERN = /^[A-Za-z0-9._/-]{1,200}$/

/** 把 `owner/repo` 或完整 GitHub URL 收成 owner/repo；非法返回 null。 */
export function parseRepoSpec(raw: string): { owner: string; repo: string } | null {
  const trimmed = raw.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '')
  const match = /^([^/]+)\/([^/]+)$/.exec(trimmed)
  if (!match) return null
  const owner = match[1] ?? ''
  const repo = match[2] ?? ''
  if (!OWNER_PATTERN.test(owner) || !REPO_PATTERN.test(repo)) return null
  return { owner, repo }
}

function refKindOf(spec: SourceSpec): SourceRefKind {
  return spec.refKind ?? (spec.ref ? 'branch' : 'latest')
}

/** 规范化后的候选地址：Release 资产在前，仓库路径在后。 */
export function candidateUrls(spec: SourceSpec): { url: string; origin: 'release' | 'repo' }[] {
  const { owner, repo } = spec
  const kind = refKindOf(spec)
  const ref = spec.ref?.replace(/^\/+|\/+$/g, '') ?? ''
  const release = kind === 'latest'
    ? `https://github.com/${owner}/${repo}/releases/latest/download/appcenter-index.json`
    : `https://github.com/${owner}/${repo}/releases/download/${ref}/appcenter-index.json`
  const repoPath = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/appcenter/index.json`
  if (kind === 'branch') return [{ url: repoPath, origin: 'repo' }]
  if (kind === 'latest') return [{ url: release, origin: 'release' }]
  return [{ url: release, origin: 'release' }, { url: repoPath, origin: 'repo' }]
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 边读边计数，超过上限立刻放弃，避免不可信的 Content-Length 或超大响应吃满内存。 */
async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  const body = response.body
  if (!body) {
    const buffer = new Uint8Array(await response.arrayBuffer())
    if (buffer.byteLength > maxBytes) throw new AppCenterError('index.too-large', `索引超过 ${maxBytes} 字节上限`)
    return buffer
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    total += chunk.value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new AppCenterError('index.too-large', `索引超过 ${maxBytes} 字节上限`)
    }
    chunks.push(chunk.value)
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

/**
 * GitHub 目录源：一个实例绑定一个缓存目录，按源分别缓存索引与 ETag。
 * 实例只持有不可变配置，不引入模块级单例。
 */
export class GitHubAppCenterSource {
  private readonly fetcher: typeof fetch
  private readonly now: () => Date
  private readonly timeoutMs: number
  private readonly maxIndexBytes: number
  private readonly allowedHosts: readonly string[]
  private readonly validation: ValidateIndexOptions

  constructor(private readonly deps: SourceDeps) {
    this.fetcher = deps.fetch ?? globalThis.fetch
    this.now = deps.now ?? (() => new Date())
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.maxIndexBytes = deps.maxIndexBytes ?? DEFAULT_MAX_INDEX_BYTES
    this.allowedHosts = deps.allowedHosts ?? DOWNLOAD_HOST_ALLOWLIST
    this.validation = { maxPackageBytes: DEFAULT_MAX_PACKAGE_BYTES, ...deps.validation }
  }

  /** 缓存文件路径：按源标识取短哈希，避免分支名里的斜杠污染路径。 */
  cacheFileOf(spec: SourceSpec): string {
    const key = createHash('sha256')
      .update(`${spec.owner}/${spec.repo}@${refKindOf(spec)}:${spec.ref ?? ''}`)
      .digest('hex')
      .slice(0, 16)
    return join(this.deps.cacheDir, `appcenter-index-${key}.json`)
  }

  /**
   * 读取索引。成功返回归一化索引与 ETag；网络/校验失败抛 {@link AppCenterError}，
   * `index.invalid` 时把逐条校验错误挂在 `issues` 上。
   */
  async readIndex(spec: SourceSpec): Promise<SourceIndexResult> {
    this.assertSpec(spec)
    const candidates = candidateUrls(spec)
    const cacheFile = this.cacheFileOf(spec)
    const cached = await this.readCache(cacheFile)
    const failures: string[] = []

    for (const candidate of candidates) {
      const ifNoneMatch = cached && cached.url === candidate.url ? cached.etag : ''
      try {
        return await this.fetchCandidate(candidate, ifNoneMatch, cached, cacheFile)
      } catch (error) {
        if (error instanceof AppCenterError && RETRYABLE_CODES.has(error.code)) {
          failures.push(`${candidate.url}：${error.message}`)
          continue
        }
        throw error
      }
    }
    throw new AppCenterError('source.unavailable', `目录源不可用：${failures.join('；') || '没有可用的索引位置'}`)
  }

  /** 只读本地缓存（离线安装用）；没有缓存或缓存校验失败返回 null。 */
  async readCachedIndex(spec: SourceSpec): Promise<SourceIndexResult | null> {
    this.assertSpec(spec)
    const cached = await this.readCache(this.cacheFileOf(spec))
    if (!cached) return null
    return {
      index: cached.index as AppCenterIndex,
      etag: cached.etag,
      fetchedAt: cached.fetchedAt,
      url: cached.url,
      origin: cached.url.includes('/releases/') ? 'release' : 'repo',
      notModified: true,
    }
  }

  private assertSpec(spec: SourceSpec): void {
    if (!OWNER_PATTERN.test(spec.owner) || !REPO_PATTERN.test(spec.repo)) {
      throw new AppCenterError('source.invalid-spec', '仓库地址必须是 owner/repo（只允许字母、数字、点、下划线、短划线）')
    }
    if (spec.ref !== undefined && !REF_PATTERN.test(spec.ref)) {
      throw new AppCenterError('source.invalid-spec', '引用（分支/标签）包含非法字符')
    }
  }

  private async readCache(file: string): Promise<SourceCacheFile | null> {
    const raw = await readJsonFile(file)
    if (typeof raw !== 'object' || raw === null) return null
    const record = raw as Partial<SourceCacheFile>
    if (record.schema !== 1 || typeof record.url !== 'string' || typeof record.etag !== 'string' || typeof record.fetchedAt !== 'string') return null
    const validation = validateIndex(record.index, this.validation)
    if (!validation.ok || !validation.index) return null
    return { schema: 1, url: record.url, etag: record.etag, fetchedAt: record.fetchedAt, index: validation.index }
  }

  /** 404 视为该位置没有索引，抛可重试错误交给下一个候选。 */
  private async fetchCandidate(
    candidate: { url: string; origin: 'release' | 'repo' },
    ifNoneMatch: string,
    cached: SourceCacheFile | null,
    cacheFile: string,
  ): Promise<SourceIndexResult> {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (ifNoneMatch) headers['if-none-match'] = ifNoneMatch

    const { response, url: finalUrl } = await this.request(candidate.url, headers)

    if (response.status === 304) {
      await response.body?.cancel().catch(() => undefined)
      if (!cached) throw new AppCenterError('source.cache-missing', '服务器返回 304 但本地没有可用缓存')
      return {
        index: cached.index as AppCenterIndex,
        etag: cached.etag,
        fetchedAt: this.now().toISOString(),
        url: finalUrl,
        origin: candidate.origin,
        notModified: true,
      }
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined)
      throw new AppCenterError('source.not-found', `该位置没有索引（404）：${candidate.url}`)
    }
    if (response.status === 403 || response.status === 429) {
      await response.body?.cancel().catch(() => undefined)
      const remaining = response.headers.get('x-ratelimit-remaining') ?? ''
      throw new AppCenterError('source.rate-limited', `GitHub 限流或拒绝（HTTP ${response.status}${remaining ? `，剩余配额 ${remaining}` : ''}）`)
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new AppCenterError('source.http-error', `索引请求失败（HTTP ${response.status}）：${candidate.url}`)
    }

    const bytes = await readCapped(response, this.maxIndexBytes)
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes))
    } catch {
      throw new AppCenterError('index.invalid', `索引不是合法 JSON：${candidate.url}`)
    }
    const validation = validateIndex(parsed, this.validation)
    if (!validation.ok || !validation.index) {
      throw new AppCenterError('index.invalid', `索引校验失败（${validation.errors.length} 项）：${candidate.url}`, validation.errors)
    }
    const etag = response.headers.get('etag') ?? ''
    const fetchedAt = this.now().toISOString()
    await writeJsonFile(cacheFile, { schema: 1, url: candidate.url, etag, fetchedAt, index: validation.index } satisfies SourceCacheFile)
    return { index: validation.index, etag, fetchedAt, url: finalUrl, origin: candidate.origin, notModified: false }
  }

  /** 手动跟随重定向：每一跳都要求 https + 白名单；超时与网络错误收口成结构化错误。 */
  private async request(url: string, headers: Record<string, string>): Promise<{ response: Response; url: string }> {
    let current = url
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!isAllowedDownloadUrl(current, this.allowedHosts)) {
        throw new AppCenterError('source.host-blocked', `只允许白名单 https 地址：${current}`)
      }
      let response: Response
      try {
        response = await this.fetcher(current, { headers, redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs) })
      } catch (error) {
        if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
          throw new AppCenterError('source.timeout', `请求超时（${this.timeoutMs}ms）：${current}`)
        }
        throw new AppCenterError('source.network', `网络请求失败：${errorText(error)}`)
      }
      if (!REDIRECT_STATUSES.has(response.status)) return { response, url: current }
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (!location) throw new AppCenterError('redirect.invalid', `重定向缺少 location：${current}`)
      const next = new URL(location, current).toString()
      if (!isAllowedDownloadUrl(next, this.allowedHosts)) {
        throw new AppCenterError('redirect.blocked', `拒绝重定向到非白名单地址：${next}`)
      }
      current = next
    }
    throw new AppCenterError('redirect.too-many', `重定向超过 ${MAX_REDIRECTS} 跳：${url}`)
  }
}

/** 便捷入口：`createGitHubAppCenterSource({ cacheDir, ... })`。 */
export function createGitHubAppCenterSource(deps: SourceDeps): GitHubAppCenterSource {
  return new GitHubAppCenterSource(deps)
}
