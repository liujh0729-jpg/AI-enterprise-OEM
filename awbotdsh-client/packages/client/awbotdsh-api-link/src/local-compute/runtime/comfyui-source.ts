/**
 * ComfyUI 源码安装与更新管理。
 *
 * - 插件随包携带一份最新 ComfyUI 源码（`comfyui/`）；首次使用时复制到可写数据目录
 *   `runtimes/comfyui/source`，即默认已完成源码安装；
 * - 定时从 GitHub Release 读取最新版本号，只有本地版本低于 GitHub 版本时才允许更新；
 * - 更新时下载对应 tag 的源码包（GitHub 直连优先，失败自动切换备用加速源），
 *   解压验证版本后替换源码目录，并保留 models / custom_nodes / extra_model_paths.yaml 等用户数据。
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dataRoot } from './diagnose.js'

export type ComfyUpdatePhase =
  | 'idle'
  | 'preparing'
  | 'python'
  | 'venv'
  | 'torch'
  | 'requirements'
  | 'downloading'
  | 'extracting'
  | 'installing'
  | 'verifying'
  | 'done'
  | 'failed'
  | 'cancelled'

export interface ComfyUpdateProgress {
  readonly phase: ComfyUpdatePhase
  readonly status: string
  readonly received: number
  readonly total: number | null
  readonly percent: number | null
  readonly source?: string
  readonly version?: string
  readonly mode?: 'install' | 'update'
  readonly error?: string
  readonly startedAt?: number
  readonly updatedAt: number
}

export interface ComfyEnvironmentStatus {
  readonly installed: boolean
  readonly python: string
  readonly venvDir: string
  readonly markerVersion?: string
  readonly error?: string
}

export interface ComfySourceStatus {
  readonly installed: boolean
  readonly version: string
  readonly path: string
  readonly bundledPath: string | null
  readonly source: 'managed' | 'bundled' | 'none'
  readonly environment: ComfyEnvironmentStatus
}

export interface ComfyUpdateCheck {
  readonly sourceInstalled: boolean
  readonly localVersion: string
  readonly latestVersion: string | null
  readonly latestTag?: string
  readonly sourcePath: string
  readonly updateAvailable: boolean
  readonly error?: string
  readonly checkedAt: string
}

export interface ComfySourceRelease {
  readonly version: string
  readonly tag: string
  readonly url: string
}

export interface ComfyDownloadCandidate {
  readonly url: string
  readonly label: string
}

export interface ComfySourceManagerDependencies {
  readonly platform?: string
  readonly fetch?: typeof fetch
  readonly spawn?: typeof nodeSpawn
  /** 可写运行目录；默认 `<dataRoot>/runtimes/comfyui`。 */
  readonly rootDir?: string
  /** 随包源码目录；传 null 表示禁用随包回退（测试用）。 */
  readonly bundledDir?: string | null
  readonly resolveRelease?: (fetchFn: typeof fetch) => Promise<ComfySourceRelease>
  /** 显式指定用于创建虚拟环境的基础 Python（测试或自定义环境用）。 */
  readonly basePython?: string
}

const GITHUB_REPO = 'Comfy-Org/ComfyUI'
const RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`
const API_FALLBACK = `https://gh-proxy.com/${RELEASE_API}`
const RELEASES_LATEST = `https://github.com/${GITHUB_REPO}/releases/latest`
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024
const ATTEMPT_STALL_TIMEOUT_MS = 60_000
const LATEST_CACHE_MS = 10 * 60_000
const ACTIVE_PHASES: readonly ComfyUpdatePhase[] = [
  'preparing', 'python', 'venv', 'torch', 'requirements',
  'downloading', 'extracting', 'installing', 'verifying',
]
const BUNDLED_SOURCE_RELATIVE = 'comfyui'
const MAX_PARENT_DEPTH = 5

/** 备用 GitHub 加速镜像：把原始 GitHub 地址完整拼在前缀后，按顺序自动回退。 */
const DOWNLOAD_MIRRORS: readonly { prefix: string; label: string }[] = [
  { prefix: 'https://gh-proxy.com/', label: 'gh-proxy.com' },
  { prefix: 'https://fastgit.cc/', label: 'fastgit.cc' },
  { prefix: 'https://xsadwsd.kdns.fr/', label: 'xsadwsd.kdns.fr' },
  { prefix: 'https://github.ednovas.xyz/', label: 'github.ednovas.xyz' },
  { prefix: 'https://tvv.tw/', label: 'tvv.tw' },
]

/** 更新后需要保留的用户目录与文件（相对 ComfyUI 源码根目录）。 */
const PRESERVED_ENTRIES = [
  'models',
  'custom_nodes',
  'input',
  'output',
  'user',
  'temp',
  'extra_model_paths.yaml',
] as const

/** 把 asar 内路径映射到 app.asar.unpacked 真实路径。 */
function asarUnpackedDir(dir: string): string | null {
  const parts = resolve(dir).split(sep)
  const index = parts.lastIndexOf('app.asar')
  if (index < 0) return null
  const next = [...parts]
  next[index] = 'app.asar.unpacked'
  const candidate = next.join(sep)
  return existsSync(candidate) ? candidate : null
}

/**
 * 向上查找随包携带的 ComfyUI 源码目录（包含 main.py 与 comfyui_version.py）。
 * @param startDir - 查找起点，默认当前模块所在目录。
 * @returns 源码目录；找不到为 null。
 */
export function resolveBundledComfySource(startDir: string = dirname(fileURLToPath(import.meta.url))): string | null {
  let current = resolve(startDir)
  for (let depth = 0; depth <= MAX_PARENT_DEPTH; depth += 1) {
    const unpacked = asarUnpackedDir(current)
    for (const root of [unpacked, current]) {
      if (root === null) continue
      const candidate = join(root, BUNDLED_SOURCE_RELATIVE)
      if (existsSync(join(candidate, 'main.py')) && existsSync(join(candidate, 'comfyui_version.py'))) {
        return candidate
      }
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

/** 规范版本号：去掉前缀 v/V 与空白。 */
export function normalizeComfyVersion(value: string): string {
  return value.trim().replace(/^v/i, '')
}

/** 比较两个 x.y.z 版本号；无法解析时按字符串比较。 */
export function compareComfyVersions(left: string, right: string): number {
  const parse = (value: string): number[] | null => {
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(normalizeComfyVersion(value))
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
  }
  const a = parse(left)
  const b = parse(right)
  if (a !== null && b !== null) {
    for (let index = 0; index < 3; index += 1) {
      const diff = (a[index] ?? 0) - (b[index] ?? 0)
      if (diff !== 0) return diff < 0 ? -1 : 1
    }
    return 0
  }
  const na = normalizeComfyVersion(left)
  const nb = normalizeComfyVersion(right)
  return na === nb ? 0 : na < nb ? -1 : 1
}

/** 从 ComfyUI 源码目录读取版本号（comfyui_version.py 优先，其次 pyproject.toml）。 */
export async function readComfySourceVersion(sourceDir: string): Promise<string> {
  try {
    const versionFile = await readFile(join(sourceDir, 'comfyui_version.py'), 'utf8')
    const match = /__version__\s*=\s*["']([^"']+)["']/.exec(versionFile)
    if (match?.[1]) return normalizeComfyVersion(match[1])
  } catch {
    // 继续尝试 pyproject.toml。
  }
  try {
    const pyproject = await readFile(join(sourceDir, 'pyproject.toml'), 'utf8')
    const section = /\[project\]([\s\S]*?)(?:\n\[|$)/.exec(pyproject)?.[1] ?? ''
    const match = /^\s*version\s*=\s*["']([^"']+)["']/m.exec(section)
    if (match?.[1]) return normalizeComfyVersion(match[1])
  } catch {
    // 读不到版本时返回空串。
  }
  return ''
}

function validateGithubUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('ComfyUI 下载地址无效')
  }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com') {
    throw new Error(`ComfyUI 下载地址不在官方 GitHub 域名：${url.hostname}`)
  }
  return url.toString()
}

function sourceArchiveUrl(tag: string): string {
  return validateGithubUrl(`https://github.com/${GITHUB_REPO}/archive/refs/tags/${encodeURIComponent(tag)}.zip`)
}

/**
 * 由官方 GitHub 源码包地址生成候选列表：官方直连优先，其后依次为备用加速镜像。
 * @param primaryUrl - 官方 github.com 下载地址。
 * @returns 按尝试顺序排列的候选下载源。
 */
export function buildComfyDownloadCandidates(primaryUrl: string): ComfyDownloadCandidate[] {
  const official = validateGithubUrl(primaryUrl)
  const candidates: ComfyDownloadCandidate[] = [{ url: official, label: 'GitHub 官方直连' }]
  for (const mirror of DOWNLOAD_MIRRORS) {
    candidates.push({ url: `${mirror.prefix}${official}`, label: `备用源 ${mirror.label}` })
  }
  return candidates
}

function parseTagFromLocation(location: string | null): string {
  if (!location) return ''
  try {
    const path = new URL(location, 'https://github.com').pathname
    const match = /\/releases\/tag\/([^/]+)/.exec(path)
    return match?.[1] ? decodeURIComponent(match[1]) : ''
  } catch {
    return ''
  }
}

/**
 * 从 GitHub Release API 解析最新版本与源码包地址；API 不可用时尝试代理与 releases/latest 跳转。
 * @param fetchFn - fetch 实现。
 * @returns 最新发布信息。
 */
export async function resolveComfySourceRelease(fetchFn: typeof fetch = fetch): Promise<ComfySourceRelease> {
  const errors: string[] = []
  for (const endpoint of [RELEASE_API, API_FALLBACK]) {
    try {
      const response = await fetchFn(endpoint, {
        headers: { accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(12_000),
        cache: 'no-store',
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = await response.json() as { tag_name?: unknown }
      const tag = typeof data.tag_name === 'string' ? data.tag_name.trim() : ''
      if (!tag) throw new Error('发布信息缺少 tag_name')
      return { version: normalizeComfyVersion(tag), tag, url: sourceArchiveUrl(tag) }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error))
    }
  }
  for (const endpoint of [RELEASES_LATEST, `https://gh-proxy.com/${RELEASES_LATEST}`]) {
    try {
      const response = await fetchFn(endpoint, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
      const tag = parseTagFromLocation(response.headers.get('location'))
      if (tag) return { version: normalizeComfyVersion(tag), tag, url: sourceArchiveUrl(tag) }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error))
    }
  }
  throw new Error(`无法获取 ComfyUI 最新版本：${errors.slice(0, 2).join('；') || '网络不可用'}`)
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

/** ComfyUI 虚拟环境目录（位于可写运行根目录下）。 */
export function comfyVenvDir(rootDir: string): string {
  return join(rootDir, 'venv')
}

/** ComfyUI 虚拟环境 Python 可执行文件路径。 */
export function comfyVenvPython(rootDir: string, platform: string = process.platform): string {
  return platform === 'win32'
    ? join(comfyVenvDir(rootDir), 'Scripts', 'python.exe')
    : join(comfyVenvDir(rootDir), 'bin', 'python')
}

/** 环境安装完成标记文件。 */
export function comfyEnvironmentMarker(rootDir: string): string {
  return join(rootDir, 'environment.json')
}

interface EnvironmentMarker {
  readonly version: string
  readonly python: string
  readonly torchVersion?: string
  readonly installedAt: string
}

/** 读取环境安装标记；不存在或损坏时返回 null。 */
async function readEnvironmentMarker(rootDir: string): Promise<EnvironmentMarker | null> {
  try {
    const raw = JSON.parse(await readFile(comfyEnvironmentMarker(rootDir), 'utf8')) as Partial<EnvironmentMarker>
    if (typeof raw.version !== 'string' || typeof raw.python !== 'string' || typeof raw.installedAt !== 'string') return null
    return {
      version: raw.version,
      python: raw.python,
      ...(typeof raw.torchVersion === 'string' ? { torchVersion: raw.torchVersion } : {}),
      installedAt: raw.installedAt,
    }
  } catch {
    return null
  }
}

interface RunResult {
  readonly ok: boolean
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  readonly error: string
}

/** 在解压目录内查找 ComfyUI 源码根目录。 */
async function findExtractedSourceRoot(extractDir: string): Promise<string | null> {
  if (await isFile(join(extractDir, 'main.py')) && await isFile(join(extractDir, 'comfyui_version.py'))) {
    return extractDir
  }
  const { readdir } = await import('node:fs/promises')
  const entries = await readdir(extractDir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const candidate = join(extractDir, entry.name)
    if (await isFile(join(candidate, 'main.py')) && await isFile(join(candidate, 'comfyui_version.py'))) {
      return candidate
    }
  }
  return null
}

export class ComfySourceManager {
  private progress: ComfyUpdateProgress = {
    phase: 'idle', status: '未更新', received: 0, total: null, percent: null, updatedAt: Date.now(),
  }
  private readonly fetchFn: typeof fetch
  private readonly spawnFn: typeof nodeSpawn
  private readonly platform: string
  private readonly rootDir: string
  private readonly bundledDir: string | null
  private readonly basePython: string | undefined
  private readonly resolveRelease: (fetchFn: typeof fetch) => Promise<ComfySourceRelease>
  private controller: AbortController | null = null
  private running: Promise<void> | null = null
  private ensurePromise: Promise<void> | null = null
  private latestCache: { at: number; release: ComfySourceRelease } | null = null
  private latestError = ''

  constructor(deps: ComfySourceManagerDependencies = {}) {
    this.fetchFn = deps.fetch ?? fetch
    this.spawnFn = deps.spawn ?? nodeSpawn
    this.platform = deps.platform ?? process.platform
    this.rootDir = deps.rootDir ?? join(dataRoot(), 'runtimes', 'comfyui')
    this.bundledDir = deps.bundledDir === null ? null : deps.bundledDir ?? resolveBundledComfySource()
    this.basePython = deps.basePython
    this.resolveRelease = deps.resolveRelease ?? resolveComfySourceRelease
  }

  /** 可写源码目录。 */
  sourceDir(): string {
    return join(this.rootDir, 'source')
  }

  /** 可写运行目录（源码与未来虚拟环境统一放在这里）。 */
  homeDir(): string {
    return this.rootDir
  }

  /** 当前已解析的随包源码目录。 */
  bundledSourceDir(): string | null {
    return this.bundledDir
  }

  /** 当前更新进度。 */
  getProgress(): ComfyUpdateProgress {
    return { ...this.progress }
  }

  private setProgress(next: Partial<ComfyUpdateProgress> & { phase: ComfyUpdatePhase; status: string }): void {
    this.progress = { ...this.progress, ...next, updatedAt: Date.now() }
  }

  /** 取消进行中的更新/安装。 */
  cancel(): ComfyUpdateProgress {
    if (!ACTIVE_PHASES.includes(this.progress.phase)) {
      return this.getProgress()
    }
    this.controller?.abort(new Error('已取消'))
    return this.getProgress()
  }

  /** 等待后台更新结束（测试用）。 */
  async settled(): Promise<ComfyUpdateProgress> {
    await this.running
    return this.getProgress()
  }

  /** 首次使用时把随包源码复制到可写数据目录，形成默认安装。 */
  async ensureDefaultSource(): Promise<void> {
    if (await isFile(join(this.sourceDir(), 'main.py'))) return
    if (this.bundledDir === null || !await isFile(join(this.bundledDir, 'main.py'))) return
    if (this.ensurePromise !== null) return this.ensurePromise
    this.ensurePromise = (async () => {
      await mkdir(this.rootDir, { recursive: true })
      const temp = join(this.rootDir, '.source-default')
      await rm(temp, { recursive: true, force: true })
      try {
        await cp(this.bundledDir ?? '', temp, { recursive: true, force: true })
        if (await isFile(join(this.sourceDir(), 'main.py'))) {
          await rm(temp, { recursive: true, force: true })
          return
        }
        await rm(this.sourceDir(), { recursive: true, force: true })
        await rename(temp, this.sourceDir())
      } catch (error) {
        await rm(temp, { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
    })().finally(() => { this.ensurePromise = null })
    return this.ensurePromise
  }

  /** 源码安装状态：版本、路径、来源与 Python 环境状态。 */
  async sourceStatus(): Promise<ComfySourceStatus> {
    await this.ensureDefaultSource()
    const dir = this.sourceDir()
    const installed = await isFile(join(dir, 'main.py'))
    const version = installed ? await readComfySourceVersion(dir) : ''
    const environment = await this.environmentStatus(version)
    if (installed) {
      return { installed: true, version, path: dir, bundledPath: this.bundledDir, source: 'managed', environment }
    }
    if (this.bundledDir !== null && await isFile(join(this.bundledDir, 'main.py'))) {
      const bundledVersion = await readComfySourceVersion(this.bundledDir)
      return {
        installed: true, version: bundledVersion, path: this.bundledDir, bundledPath: this.bundledDir,
        source: 'bundled', environment: await this.environmentStatus(bundledVersion),
      }
    }
    return { installed: false, version: '', path: dir, bundledPath: this.bundledDir, source: 'none', environment }
  }

  /** ComfyUI Python 虚拟环境与依赖状态。 */
  async environmentStatus(sourceVersion?: string): Promise<ComfyEnvironmentStatus> {
    const python = comfyVenvPython(this.rootDir, this.platform)
    const venvDir = comfyVenvDir(this.rootDir)
    const hasPython = await isFile(python)
    const marker = await readEnvironmentMarker(this.rootDir)
    const version = sourceVersion ?? await readComfySourceVersion(this.sourceDir())
    if (!hasPython || marker === null) {
      return { installed: false, python: hasPython ? python : '', venvDir }
    }
    if (version !== '' && marker.version !== version) {
      return {
        installed: false, python, venvDir, markerVersion: marker.version,
        error: `环境安装于 v${marker.version}，当前源码为 v${version}`,
      }
    }
    return { installed: true, python, venvDir, markerVersion: marker.version }
  }

  /** 本地源码路径（同步，优先返回已复制目录；未复制时回退随包源码）。 */
  sourceDirSync(): string {
    const managed = this.sourceDir()
    if (existsSync(join(managed, 'main.py'))) return managed
    if (this.bundledDir !== null && existsSync(join(this.bundledDir, 'main.py'))) return this.bundledDir
    return managed
  }

  /** 刷新最新 GitHub Release 版本（带缓存）。 */
  async latestRelease(force = false): Promise<ComfySourceRelease | null> {
    if (!force && this.latestCache !== null && Date.now() - this.latestCache.at < LATEST_CACHE_MS) {
      return this.latestCache.release
    }
    try {
      const release = await this.resolveRelease(this.fetchFn)
      this.latestCache = { at: Date.now(), release }
      this.latestError = ''
      return release
    } catch (error) {
      this.latestError = error instanceof Error ? error.message : String(error)
      return this.latestCache?.release ?? null
    }
  }

  /** 比较本地与 GitHub 版本，决定是否显示可更新。 */
  async checkUpdate(force = false): Promise<ComfyUpdateCheck> {
    const status = await this.sourceStatus()
    const release = await this.latestRelease(force)
    const latestVersion = release?.version ?? null
    const updateAvailable = latestVersion !== null && (
      !status.installed || status.version === '' || compareComfyVersions(status.version, latestVersion) < 0
    )
    return {
      sourceInstalled: status.installed,
      localVersion: status.version,
      latestVersion,
      ...(release?.tag ? { latestTag: release.tag } : {}),
      sourcePath: status.path,
      updateAvailable,
      ...(this.latestError && release === null ? { error: this.latestError } : {}),
      checkedAt: new Date().toISOString(),
    }
  }

  /** 首次安装：基于已下载的源码创建 Python 虚拟环境并安装 PyTorch 与 ComfyUI 依赖。 */
  async startInstall(): Promise<ComfyUpdateProgress> {
    if (ACTIVE_PHASES.includes(this.progress.phase)) {
      throw new Error('已有 ComfyUI 安装或更新任务正在进行，请等待完成')
    }
    const controller = new AbortController()
    this.controller = controller
    const startedAt = Date.now()
    await mkdir(this.rootDir, { recursive: true })
    this.progress = {
      phase: 'preparing', status: '准备安装 ComfyUI 环境', received: 0, total: null, percent: 0,
      mode: 'install', startedAt, updatedAt: startedAt,
    }
    this.running = this.runInstall(controller, startedAt).finally(() => {
      if (this.controller === controller) this.controller = null
      this.running = null
    })
    return this.getProgress()
  }

  private async runInstall(controller: AbortController, startedAt: number): Promise<void> {
    try {
      await this.ensureDefaultSource()
      const status = await this.sourceStatus()
      if (!status.installed) throw new Error('ComfyUI 源码尚未安装，无法安装运行环境')
      await this.installDependencies(controller, status.version, startedAt)
      this.setProgress({
        phase: 'done', status: `ComfyUI v${status.version} 安装完成`, percent: 100,
        version: status.version, mode: 'install', startedAt,
      })
    } catch (error) {
      const cancelled = controller.signal.aborted
      const message = cancelled
        ? 'ComfyUI 安装已取消'
        : error instanceof Error ? error.message : String(error)
      this.setProgress({
        phase: cancelled ? 'cancelled' : 'failed',
        status: `ComfyUI 安装失败：${message}`,
        error: message,
        percent: null,
        mode: 'install',
      })
    }
  }

  /**
   * 开始后台更新到 GitHub 最新版本；已是最新时立即完成。
   * @returns 初始更新状态。
   */
  async startUpdate(): Promise<ComfyUpdateProgress> {
    if (ACTIVE_PHASES.includes(this.progress.phase)) {
      throw new Error('已有 ComfyUI 更新任务正在进行，请等待完成')
    }
    const controller = new AbortController()
    this.controller = controller
    const startedAt = Date.now()
    await mkdir(this.rootDir, { recursive: true })
    this.progress = {
      phase: 'downloading', status: '准备获取 ComfyUI 最新版本', received: 0, total: null, percent: 0,
      mode: 'update', startedAt, updatedAt: startedAt,
    }
    this.running = this.runUpdate(controller, startedAt).finally(() => {
      if (this.controller === controller) this.controller = null
      this.running = null
    })
    return this.getProgress()
  }

  private async runUpdate(controller: AbortController, startedAt: number): Promise<void> {
    const tempRoot = join(this.rootDir, '.source-update')
    try {
      let release: ComfySourceRelease
      try {
        release = await this.resolveRelease(this.fetchFn)
      } catch (error) {
        throw new Error(`无法获取 ComfyUI 最新版本：${error instanceof Error ? error.message : String(error)}`)
      }
      this.latestCache = { at: Date.now(), release }
      this.latestError = ''
      const localStatus = await this.sourceStatus().catch(() => null)
      const localVersion = localStatus?.installed ? localStatus.version : ''
      if (localVersion && compareComfyVersions(localVersion, release.version) >= 0) {
        const environment = localStatus?.environment
        if (environment?.installed !== true) {
          await this.installDependencies(controller, localVersion, startedAt)
        }
        this.setProgress({
          phase: 'done', status: `ComfyUI 已是最新版本 v${localVersion}`, percent: 100,
          version: release.version, mode: 'update', startedAt,
        })
        return
      }
      await rm(tempRoot, { recursive: true, force: true })
      await mkdir(tempRoot, { recursive: true })
      const archive = join(tempRoot, `ComfyUI-${release.version}.zip`)
      const candidates = buildComfyDownloadCandidates(release.url)
      let extractedRoot: string | null = null
      let downloadedSource = ''
      let lastError: unknown
      for (const candidate of candidates) {
        if (controller.signal.aborted) throw new Error('已取消更新')
        const extractDir = join(tempRoot, 'extract')
        try {
          await rm(extractDir, { recursive: true, force: true }).catch(() => undefined)
          await rm(archive, { force: true }).catch(() => undefined)
          await this.downloadArchive(archive, candidate, controller, release.version)
          this.setProgress({ phase: 'extracting', status: `正在解压 ComfyUI v${release.version}`, percent: null, version: release.version })
          await this.extractZip(archive, extractDir, controller)
          const found = await findExtractedSourceRoot(extractDir)
          if (found === null) throw new Error('源码包解压后没有找到 ComfyUI main.py / comfyui_version.py')
          const version = await readComfySourceVersion(found)
          if (!version) throw new Error('源码包缺少可读取的版本号')
          if (compareComfyVersions(version, release.version) !== 0) {
            throw new Error(`源码包版本 v${version} 与发布版本 v${release.version} 不一致`)
          }
          extractedRoot = found
          downloadedSource = candidate.label
          break
        } catch (error) {
          lastError = error
        }
      }
      // 中止时 downloadArchive 抛出的取消错误不能被当作下载源失败。
      if (controller.signal.aborted) throw new Error('已取消更新')
      if (extractedRoot === null) {
        const message = lastError instanceof Error ? lastError.message : '未知错误'
        throw new Error(`所有 ComfyUI 源码下载源均失败：${message}`)
      }
      this.setProgress({
        phase: 'installing', status: '正在安装 ComfyUI 新版本源码', percent: null,
        version: release.version, source: downloadedSource,
      })
      await this.swapSource(extractedRoot)
      this.setProgress({ phase: 'verifying', status: '正在校验 ComfyUI 安装', percent: null, version: release.version, source: downloadedSource })
      const installedVersion = await readComfySourceVersion(this.sourceDir())
      if (compareComfyVersions(installedVersion, release.version) !== 0) {
        throw new Error(`安装后版本校验失败：期望 v${release.version}，实际 v${installedVersion || '未知'}`)
      }
      await this.installDependencies(controller, release.version, startedAt)
      this.setProgress({
        phase: 'done', status: `ComfyUI 已更新到 v${release.version}`, percent: 100,
        version: release.version, source: downloadedSource, mode: 'update', startedAt,
      })
      await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
    } catch (error) {
      const cancelled = controller.signal.aborted
      const message = cancelled
        ? 'ComfyUI 更新已取消'
        : error instanceof Error ? error.message : String(error)
      this.setProgress({
        phase: cancelled ? 'cancelled' : 'failed',
        status: `ComfyUI 更新失败：${message}`,
        error: message,
        percent: null,
        mode: 'update',
      })
      await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private runCommand(
    command: string,
    args: readonly string[],
    options: {
      cwd?: string
      signal?: AbortSignal
      timeoutMs?: number
      onLine?: (line: string) => void
    } = {},
  ): Promise<RunResult> {
    return new Promise((resolvePromise) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const child = this.spawnFn(command, [...args], {
        windowsHide: true,
        ...(options.cwd ? { cwd: options.cwd } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      const finish = (result: RunResult): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        resolvePromise(result)
      }
      const onAbort = (): void => {
        child.kill()
        finish({ ok: false, code: -1, stdout, stderr, error: '已取消' })
      }
      if (options.signal) {
        if (options.signal.aborted) onAbort()
        else options.signal.addEventListener('abort', onAbort, { once: true })
      }
      if (options.timeoutMs !== undefined) {
        timer = setTimeout(() => {
          child.kill()
          finish({
            ok: false, code: -1, stdout, stderr,
            error: `执行超时（${Math.round((options.timeoutMs ?? 0) / 60_000)} 分钟）`,
          })
        }, options.timeoutMs)
      }
      const consume = (chunk: unknown, isError: boolean): void => {
        const text = String(chunk)
        if (isError) stderr = `${stderr}${text}`.slice(-30_000)
        else stdout = `${stdout}${text}`.slice(-30_000)
        for (const raw of text.split(/\r?\n/)) {
          const line = raw.trim()
          if (line) options.onLine?.(line)
        }
      }
      child.stdout.on('data', (chunk: unknown) => { consume(chunk, false) })
      child.stderr.on('data', (chunk: unknown) => { consume(chunk, true) })
      child.once('error', (error) => {
        finish({ ok: false, code: -1, stdout, stderr, error: error.message })
      })
      child.once('close', (code) => {
        const exitCode = code ?? -1
        const lastError = stderr.trim().split(/\r?\n/).filter(Boolean).at(-1)
        finish({
          ok: exitCode === 0,
          code: exitCode,
          stdout,
          stderr,
          error: exitCode === 0 ? '' : lastError || `退出码 ${String(code)}`,
        })
      })
    })
  }

  /** 查找可用于创建 ComfyUI 虚拟环境的 Python（优先随包 Python 3.12）。 */
  private async findBasePython(controller: AbortController): Promise<{ command: string; prefix: string[]; version: string } | null> {
    const candidates: Array<{ command: string; prefix: string[] }> = []
    if (this.basePython) candidates.push({ command: this.basePython, prefix: [] })
    if (process.env.AWBOTDSH_PYTHON) candidates.push({ command: process.env.AWBOTDSH_PYTHON, prefix: [] })
    const pythonRelative = this.platform === 'win32'
      ? join('dependencies', 'python', 'python.exe')
      : join('dependencies', 'python', 'bin', 'python3')
    const runtimeRoots = [
      process.env.DSH_DESKTOP_PRIMARY_RUNTIME_DIR || '',
      (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
        ? join((process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? '', 'runtime', 'primary-runtime')
        : '',
      join(dirname(process.execPath), 'resources', 'runtime', 'primary-runtime'),
      join(process.cwd(), 'apps', 'desktop', '.desktop-build', 'targets', `${this.platform}-${process.arch}`, 'runtime', 'primary-runtime'),
      join(process.cwd(), 'apps', 'desktop', '.desktop-build', 'targets', `${this.platform === 'win32' ? 'win' : this.platform}-${process.arch}`, 'runtime', 'primary-runtime'),
    ].filter(Boolean)
    for (const root of runtimeRoots) candidates.push({ command: join(root, pythonRelative), prefix: [] })
    if (this.platform === 'win32') {
      candidates.push(
        { command: 'py', prefix: ['-3.12'] },
        { command: 'py', prefix: ['-3.13'] },
        { command: 'py', prefix: ['-3.11'] },
        { command: 'py', prefix: ['-3.10'] },
        { command: 'python', prefix: [] },
        { command: 'python3', prefix: [] },
      )
    } else {
      candidates.push(
        { command: 'python3.12', prefix: [] },
        { command: 'python3.13', prefix: [] },
        { command: 'python3.11', prefix: [] },
        { command: 'python3.10', prefix: [] },
        { command: 'python3', prefix: [] },
        { command: 'python', prefix: [] },
      )
    }
    const seen = new Set<string>()
    let fallback: { command: string; prefix: string[]; version: string } | null = null
    for (const candidate of candidates) {
      const key = `${candidate.command} ${candidate.prefix.join(' ')}`
      if (seen.has(key)) continue
      seen.add(key)
      const result = await this.runCommand(candidate.command, [...candidate.prefix, '--version'], {
        signal: controller.signal,
        timeoutMs: 8_000,
      })
      if (!result.ok) continue
      const match = /Python\s+(\d+)\.(\d+)(?:\.(\d+))?/i.exec(`${result.stdout}\n${result.stderr}`)
      if (!match) continue
      const major = Number(match[1])
      const minor = Number(match[2])
      if (major !== 3 || minor < 10) continue
      const item = {
        ...candidate,
        version: `${match[1]}.${match[2]}${match[3] ? `.${match[3]}` : ''}`,
      }
      if (minor <= 13) return item
      fallback ??= item
    }
    return fallback
  }

  private async detectTorchVersion(python: string, controller: AbortController): Promise<string> {
    const result = await this.runCommand(
      python,
      ['-c', 'import torch, torchvision, torchaudio; print(torch.__version__)'],
      { signal: controller.signal, timeoutMs: 90_000 },
    )
    if (!result.ok) return ''
    return result.stdout.split(/\r?\n/).map(line => line.trim()).find(line => /^\d+\.\d+/.test(line)) ?? ''
  }

  /** 当前虚拟环境的 PyTorch 是否带 CUDA 且 GPU 可用。 */
  private async detectTorchCuda(python: string, controller: AbortController): Promise<boolean> {
    const result = await this.runCommand(
      python,
      ['-c', 'import torch; print("CUDA_OK" if torch.cuda.is_available() else "CUDA_NO")'],
      { signal: controller.signal, timeoutMs: 90_000 },
    )
    return result.ok && result.stdout.includes('CUDA_OK')
  }

  /**
   * 判断内置 ComfyUI 用 CPU 还是 GPU 启动：如果机器有 NVIDIA GPU 但当前 venv 是 CPU 版 torch，
   * 必须传 `--cpu`，否则 ComfyUI 启动时会因 `Torch not compiled with CUDA enabled` 直接退出。
   */
  async resolveComfyLaunchMode(): Promise<'cuda' | 'cpu'> {
    const python = comfyVenvPython(this.rootDir, this.platform)
    if (!await isFile(python)) return 'cpu'
    const controller = new AbortController()
    try {
      const version = await this.detectTorchVersion(python, controller)
      if (!version) return 'cpu'
      const nvidia = await this.runCommand(
        'nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'],
        { signal: controller.signal, timeoutMs: 8_000 },
      )
      if (!nvidia.ok) return 'cpu'
      return await this.detectTorchCuda(python, controller) ? 'cuda' : 'cpu'
    } finally {
      controller.abort()
    }
  }

  private async ensureVirtualEnv(
    basePython: { command: string; prefix: string[]; version: string },
    controller: AbortController,
  ): Promise<string> {
    const python = comfyVenvPython(this.rootDir, this.platform)
    if (await isFile(python)) {
      const check = await this.runCommand(python, ['--version'], { signal: controller.signal, timeoutMs: 10_000 })
      if (check.ok && /Python\s+3\./i.test(`${check.stdout}\n${check.stderr}`)) return python
    }
    const venvDir = comfyVenvDir(this.rootDir)
    await rm(venvDir, { recursive: true, force: true }).catch(() => undefined)
    await mkdir(this.rootDir, { recursive: true })
    this.setProgress({
      phase: 'venv', status: `正在用 Python ${basePython.version} 创建虚拟环境`, percent: 10,
    })
    const created = await this.runCommand(
      basePython.command,
      [...basePython.prefix, '-m', 'venv', venvDir],
      { signal: controller.signal, timeoutMs: 5 * 60_000 },
    )
    if (!created.ok) {
      throw new Error(`创建 Python 虚拟环境失败：${created.error || created.stderr.slice(-500) || '未知错误'}`)
    }
    if (!await isFile(python)) throw new Error('虚拟环境创建完成，但未找到 Python 可执行文件')
    let pipCheck = await this.runCommand(python, ['-m', 'pip', '--version'], { signal: controller.signal, timeoutMs: 30_000 })
    if (!pipCheck.ok) {
      const ensurePip = await this.runCommand(python, ['-m', 'ensurepip', '--upgrade'], {
        signal: controller.signal, timeoutMs: 120_000,
      })
      if (!ensurePip.ok) throw new Error(`虚拟环境缺少 pip：${ensurePip.error || ensurePip.stderr.slice(-300)}`)
      pipCheck = await this.runCommand(python, ['-m', 'pip', '--version'], { signal: controller.signal, timeoutMs: 30_000 })
      if (!pipCheck.ok) throw new Error(`虚拟环境缺少 pip：${pipCheck.error || pipCheck.stderr.slice(-300)}`)
    }
    return python
  }

  /** 在已安装的源码上创建虚拟环境并安装 PyTorch 与 ComfyUI 依赖。 */
  private async installDependencies(
    controller: AbortController,
    version: string,
    startedAt: number,
  ): Promise<void> {
    const sourceDir = this.sourceDir()
    if (!await isFile(join(sourceDir, 'main.py'))) throw new Error('未找到 ComfyUI 源码 main.py')
    this.setProgress({
      phase: 'python', status: '正在准备 Python 环境', percent: 5, version, startedAt,
    })
    const base = await this.findBasePython(controller)
    if (base === null) {
      throw new Error('未找到可用的 Python 3.10+；请先安装 Python，或使用客户端随包 Python 运行时')
    }
    const python = await this.ensureVirtualEnv(base, controller)
    this.setProgress({
      phase: 'venv', status: 'Python 虚拟环境已就绪', percent: 15, version, startedAt,
    })
    let torchVersion = await this.detectTorchVersion(python, controller)
    const nvidia = await this.runCommand(
      'nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'],
      { signal: controller.signal, timeoutMs: 8_000 },
    )
    const cudaAvailable = torchVersion ? await this.detectTorchCuda(python, controller) : false
    // 机器有 NVIDIA GPU 但已装的是 CPU 版 PyTorch：ComfyUI 会直接调用 CUDA 而崩溃，必须重装 CUDA 版。
    const needsCudaTorch = nvidia.ok && torchVersion !== '' && !cudaAvailable
    if (needsCudaTorch) {
      this.setProgress({
        phase: 'torch', status: '检测到 NVIDIA GPU，正在重装 CUDA 版 PyTorch', percent: 18, version, startedAt,
      })
    }
    if (!torchVersion || needsCudaTorch) {
      this.setProgress({
        phase: 'torch', status: '正在安装 PyTorch / torchvision / torchaudio', percent: 18, version, startedAt,
      })
      // 必须用 --index-url 指定 CUDA 源：--extra-index-url 在版本号相同时会挑到 PyPI 的 CPU 版。
      const args = [
        '-m', 'pip', 'install', '--disable-pip-version-check', '--force-reinstall',
        ...(nvidia.ok ? ['--index-url', 'https://download.pytorch.org/whl/cu130'] : []),
        'torch', 'torchvision', 'torchaudio',
      ]
      const installed = await this.runCommand(python, args, {
        signal: controller.signal,
        timeoutMs: 60 * 60_000,
        onLine: (line) => {
          if (/^(Downloading|Collecting|Installing|Successfully)\b/i.test(line)) {
            this.setProgress({
              phase: 'torch', status: line.slice(0, 200), percent: Math.max(18, this.progress.percent ?? 18), version, startedAt,
            })
          }
        },
      })
      if (!installed.ok) {
        throw new Error(`安装 PyTorch 失败：${installed.error || installed.stderr.slice(-800) || '未知错误'}`)
      }
      torchVersion = await this.detectTorchVersion(python, controller)
      if (!torchVersion) throw new Error('PyTorch 安装完成但无法导入，请检查 pip 输出')
      this.setProgress({
        phase: 'torch', status: `PyTorch ${torchVersion} 安装完成`, percent: 65, version, startedAt,
      })
    } else {
      this.setProgress({
        phase: 'torch', status: `PyTorch ${torchVersion} 已安装`, percent: 65, version, startedAt,
      })
    }
    this.setProgress({
      phase: 'requirements', status: '正在安装 ComfyUI Python 依赖', percent: 70, version, startedAt,
    })
    const requirements = await this.runCommand(
      python,
      ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', join(sourceDir, 'requirements.txt')],
      {
        cwd: sourceDir,
        signal: controller.signal,
        timeoutMs: 45 * 60_000,
        onLine: (line) => {
          if (/^(Downloading|Collecting|Installing|Successfully)\b/i.test(line)) {
            this.setProgress({
              phase: 'requirements', status: line.slice(0, 200), percent: Math.max(70, this.progress.percent ?? 70), version, startedAt,
            })
          }
        },
      },
    )
    if (!requirements.ok) {
      throw new Error(`安装 ComfyUI 依赖失败：${requirements.error || requirements.stderr.slice(-800) || '未知错误'}`)
    }
    this.setProgress({
      phase: 'verifying', status: '正在校验 ComfyUI Python 环境', percent: 95, version, startedAt,
    })
    const verify = await this.runCommand(
      python,
      ['-c', 'import torch, torchvision, torchaudio, aiohttp, transformers, safetensors; print(torch.__version__)'],
      { signal: controller.signal, timeoutMs: 120_000 },
    )
    if (!verify.ok) {
      throw new Error(`ComfyUI Python 环境校验失败：${verify.error || verify.stderr.slice(-500) || '未知错误'}`)
    }
    const verifiedTorch = verify.stdout.split(/\r?\n/).map(line => line.trim()).find(line => /^\d+\.\d+/.test(line)) ?? torchVersion
    const marker: EnvironmentMarker = {
      version,
      python,
      torchVersion: verifiedTorch,
      installedAt: new Date().toISOString(),
    }
    await mkdir(this.rootDir, { recursive: true })
    await writeFile(comfyEnvironmentMarker(this.rootDir), `${JSON.stringify(marker, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    })
    this.setProgress({
      phase: 'verifying', status: 'ComfyUI Python 环境校验通过', percent: 99, version, startedAt,
    })
  }

  private async downloadArchive(
    archive: string,
    candidate: ComfyDownloadCandidate,
    controller: AbortController,
    version: string,
  ): Promise<void> {
    await mkdir(dirname(archive), { recursive: true })
    this.setProgress({
      phase: 'downloading', status: `正在连接 ComfyUI v${version} 下载源`, received: 0, total: null,
      percent: 0, source: candidate.label, version,
    })
    const attempt = new AbortController()
    let stallTimer: ReturnType<typeof setTimeout> | undefined
    const abortFromParent = (): void => {
      const reason: unknown = controller.signal.reason
      attempt.abort(reason instanceof Error ? reason : new Error('已取消更新'))
    }
    if (controller.signal.aborted) abortFromParent()
    else controller.signal.addEventListener('abort', abortFromParent, { once: true })
    const armStall = (): void => {
      if (stallTimer) clearTimeout(stallTimer)
      stallTimer = setTimeout(() => {
        attempt.abort(new Error(`下载超时（${Math.round(ATTEMPT_STALL_TIMEOUT_MS / 1000)} 秒无数据）`))
      }, ATTEMPT_STALL_TIMEOUT_MS)
    }
    const describeError = (error: unknown): string => {
      if (controller.signal.aborted) return '已取消更新'
      const reason: unknown = attempt.signal.reason
      if (reason instanceof Error) return reason.message
      return error instanceof Error ? error.message : String(error)
    }
    armStall()
    let handle: ReturnType<typeof createWriteStream> | null = null
    let handleClosed = false
    try {
      const response = await this.fetchFn(candidate.url, { signal: attempt.signal, redirect: 'follow' })
        .catch((error: unknown) => {
          throw new Error(`下载失败：${describeError(error)}`)
        })
      if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`)
      if (!response.body) throw new Error('下载失败：响应没有内容')
      const contentType = response.headers.get('content-type') || ''
      if (contentType.toLowerCase().includes('text/html')) {
        throw new Error('下载失败：下载源返回了网页而不是源码包')
      }
      const totalHeader = Number(response.headers.get('content-length') || 0)
      const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : null
      this.setProgress({
        phase: 'downloading', status: `正在下载 ComfyUI v${version}`, received: 0, total, percent: 0,
        source: candidate.label, version,
      })
      const stream = createWriteStream(archive)
      handle = stream
      const reader = response.body.getReader()
      let received = 0
      let lastPercent = 0
      const opened = new Promise<void>((resolveOpened, rejectOpened) => {
        stream.once('open', () => { resolveOpened() })
        stream.once('error', rejectOpened)
      })
      await opened
      try {
        for (;;) {
          if (controller.signal.aborted) throw new Error('已取消更新')
          armStall()
          const { done, value } = await reader.read().catch((error: unknown) => {
            throw new Error(`下载失败：${describeError(error)}`)
          })
          if (done) break
          armStall()
          received += value.byteLength
          if (received > MAX_ARCHIVE_BYTES) throw new Error('源码包超过 2 GB，已停止下载')
          const ok = stream.write(value)
          if (!ok) await new Promise<void>((resolveDrain) => { stream.once('drain', () => { resolveDrain() }) })
          const percent = total && total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : null
          if (percent === null || percent >= lastPercent + 1) {
            if (percent !== null) lastPercent = percent
            this.setProgress({
              phase: 'downloading',
              status: percent === null
                ? `正在下载 ComfyUI v${version}`
                : `正在下载 ComfyUI v${version} ${percent}%`,
              received,
              total,
              percent,
              source: candidate.label,
              version,
            })
          }
        }
      } finally {
        handleClosed = true
        await new Promise<void>(resolveEnded => stream.end(() => { resolveEnded() }))
      }
      if (received === 0) throw new Error('下载失败：源码包为空')
    } finally {
      if (stallTimer) clearTimeout(stallTimer)
      controller.signal.removeEventListener('abort', abortFromParent)
      if (handle && !handleClosed) handle.destroy()
    }
  }

  private async extractZip(archive: string, destination: string, controller: AbortController): Promise<void> {
    await mkdir(destination, { recursive: true })
    const command = this.platform === 'win32' ? 'powershell.exe' : 'unzip'
    const commandArgs = this.platform === 'win32'
      ? ['-NoProfile', '-NonInteractive', '-Command',
        `Expand-Archive -LiteralPath ${JSON.stringify(archive)} -DestinationPath ${JSON.stringify(destination)} -Force`]
      : ['-q', '-o', archive, '-d', destination]
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const child = this.spawnFn(command, commandArgs, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      let stderr = ''
      child.stderr.on('data', (chunk: unknown) => { stderr = `${stderr}${String(chunk)}`.slice(-4000) })
      const abort = (): void => { child.kill() }
      controller.signal.addEventListener('abort', abort, { once: true })
      child.once('error', (error) => {
        controller.signal.removeEventListener('abort', abort)
        rejectPromise(new Error(`无法执行解压命令：${error.message}`))
      })
      child.once('close', (code) => {
        controller.signal.removeEventListener('abort', abort)
        if (controller.signal.aborted) rejectPromise(new Error('已取消更新'))
        else if (code !== 0) rejectPromise(new Error(`解压失败（退出码 ${code}）${stderr ? `：${stderr.slice(0, 400)}` : ''}`))
        else resolvePromise()
      })
    })
  }

  /** 用新源码替换当前源码目录，同时保留用户模型/节点等数据。 */
  private async swapSource(newSourceDir: string): Promise<void> {
    const active = this.sourceDir()
    const backup = join(this.rootDir, 'source.backup')
    const hadActive = await isFile(join(active, 'main.py'))
    await rm(backup, { recursive: true, force: true })
    try {
      if (hadActive) await rename(active, backup)
      await mkdir(dirname(active), { recursive: true })
      try {
        await rename(newSourceDir, active)
      } catch (error) {
        // 跨文件系统等场景下 rename 可能失败，改为复制。
        await cp(newSourceDir, active, { recursive: true, force: true })
        await rm(newSourceDir, { recursive: true, force: true }).catch(() => undefined)
        if (!await isFile(join(active, 'main.py'))) throw error
      }
      if (hadActive) {
        for (const name of PRESERVED_ENTRIES) {
          const source = join(backup, name)
          if (!await exists(source)) continue
          await cp(source, join(active, name), { recursive: true, force: true })
        }
      }
      await rm(backup, { recursive: true, force: true }).catch(() => undefined)
    } catch (error) {
      if (hadActive && await isFile(join(backup, 'main.py'))) {
        await rm(active, { recursive: true, force: true }).catch(() => undefined)
        await rename(backup, active).catch(() => undefined)
      }
      throw error
    }
  }
}
