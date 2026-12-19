/**
 * 飞书官方 lark-cli 适配层：二进制发现与版本校验、无 shell 子进程调用、JSON 信封解析、
 * 失败脱敏与可行动错误，以及自管升级（检查 → 下载 → 校验和 → 版本校验 → 暂存 → 原子切换）。
 *
 * 约束：
 * - 不打包二进制；查找顺序：显式路径 → 插件包 `runtime/vendor/lark-cli` → `process.resourcesPath/lark-cli`
 *   → 自管目录 `$DSH_HOME/awbotdsh-ecosystem/feishu/bin/<version>` → PATH；每个候选都要 `--version` 匹配。
 * - 子进程只用参数数组（无 shell）、关闭 stdin（除非显式给了 stdin）、Windows 无窗口、限时 kill、输出限额。
 * - appSecret 只经环境变量 `LARKSUITE_CLI_APP_SECRET` 传入，绝不出现在参数、日志、返回值或错误文本里。
 * - 升级失败不破坏现有二进制：先在临时暂存目录验证 `--version`，通过后才原子切换到版本目录并更新 active.json，
 *   旧版本目录保留以便回滚。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/feishu/cli
 */
import { spawn, type SpawnOptions } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, unzipSync } from 'fflate'

/** 期望的官方 CLI 版本。 */
export const LARK_CLI_VERSION = '1.0.101'
/** bundled / 随包版本的校验基准。 */
export const LARK_CLI_EXPECTED_VERSION = LARK_CLI_VERSION
/** npm 包名与最新版本接口。 */
export const LARK_CLI_NPM_PACKAGE = '@larksuite/cli'
export const LARK_CLI_NPM_LATEST_URL = 'https://registry.npmjs.org/@larksuite/cli/latest'
export const LARK_CLI_NPM_TARBALL_BASE = 'https://registry.npmjs.org/@larksuite/cli/-'
/** GitHub Releases 下载前缀（后接 `v<version>/<asset>`）。 */
export const LARK_CLI_RELEASE_BASE = 'https://github.com/larksuite/cli/releases/download'

/** 官方 CLI 识别的凭据与配置环境变量名。 */
export const LARK_CLI_ENV = {
  appId: 'LARKSUITE_CLI_APP_ID',
  appSecret: 'LARKSUITE_CLI_APP_SECRET',
  brand: 'LARKSUITE_CLI_BRAND',
  defaultAs: 'LARKSUITE_CLI_DEFAULT_AS',
  configDir: 'LARKSUITE_CLI_CONFIG_DIR',
} as const

export const LARK_CLI_DEFAULT_TIMEOUT_MS = 30_000
export const LARK_CLI_VERSION_TIMEOUT_MS = 10_000
export const LARK_CLI_MAX_OUTPUT_BYTES = 2 * 1024 * 1024
export const LARK_CLI_MAX_STDERR_BYTES = 16 * 1024
export const LARK_CLI_MAX_ARCHIVE_BYTES = 256 * 1024 * 1024
export const LARK_CLI_MAX_BINARY_BYTES = 320 * 1024 * 1024
export const LARK_CLI_UPDATE_CACHE_MS = 10 * 60_000
export const LARK_CLI_REDACTED = '***'

/** 官方退出码：10 表示高风险操作需要 `--yes` 确认。 */
export const LARK_CLI_EXIT = {
  ok: 0,
  api: 1,
  validation: 2,
  auth: 3,
  network: 4,
  internal: 5,
  policy: 6,
  confirmation: 10,
} as const

export type FeishuIdentity = 'user' | 'bot'
export type FeishuBrand = 'feishu' | 'lark'
export type FeishuCliSource = 'explicit' | 'bundled' | 'resources' | 'managed' | 'path' | 'none'

/** fetch 响应最小结构：真实 Response 满足它，测试桩只需实现用到的成员。 */
export interface FeishuFetchResponse {
  ok: boolean
  status: number
  json(): Promise<unknown>
  arrayBuffer(): Promise<ArrayBuffer>
  text(): Promise<string>
}

export interface FeishuFetchInit {
  method?: string
  headers?: Record<string, string>
  signal?: AbortSignal
}

/** 可注入的 fetch（测试不访问真实网络）。 */
export type FeishuFetch = (url: string, init?: FeishuFetchInit) => Promise<FeishuFetchResponse>

/** 子进程最小接口：Node 的 ChildProcess 结构性满足它，测试用事件发射器模拟。 */
export interface LarkCliChild {
  readonly stdout: NodeJS.ReadableStream | null
  readonly stderr: NodeJS.ReadableStream | null
  readonly stdin: NodeJS.WritableStream | null
  kill(signal?: NodeJS.Signals): boolean
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
}

export interface LarkCliSpawnOptions {
  env: NodeJS.ProcessEnv
  cwd?: string
  shell: false
  windowsHide: true
  stdio: ['ignore' | 'pipe', 'pipe', 'pipe']
}

export type LarkCliSpawn = (binary: string, args: string[], options: LarkCliSpawnOptions) => LarkCliChild

export interface LarkCliCredentials {
  appId?: string
  appSecret?: string
  brand?: FeishuBrand
  defaultIdentity?: FeishuIdentity
}

export interface LarkCliRunOptions {
  credentials?: LarkCliCredentials
  env?: Record<string, string | undefined>
  timeoutMs?: number
  identity?: FeishuIdentity | 'auto'
  dryRun?: boolean
  cwd?: string
  stdin?: string
  /** 额外需要脱敏的值（如测试或调用方持有的密钥）；appSecret 会自动加入。 */
  secrets?: readonly string[]
  /** shortcut 子命令未显式带 `--format`/`--json` 时自动补 `--format json`，默认 true。 */
  autoFormat?: boolean
}

export interface LarkCliResult {
  ok: boolean
  /** 进程退出码；内部错误（找不到二进制、超时、输出超限等）为负数。 */
  code: number
  /** 稳定的错误码（CLI error.subtype / CONFIRMATION_REQUIRED / CLI_TIMEOUT 等）。 */
  errorCode: string
  errorType: string
  upstreamCode: number
  data: unknown
  stdout: string
  stderr: string
  error: string
  hint: string
  missingScopes: string[]
  confirmationRequired: boolean
  retryable: boolean
  truncated: boolean
  durationMs: number
}

export interface LarkCliResolution {
  available: boolean
  version: string
  expectedVersion: string
  path: string
  source: FeishuCliSource
  bundled: boolean
  lastError?: string
}

export interface LarkCliUpdateInfo {
  ok: boolean
  available: boolean
  currentVersion: string
  latestVersion: string
  asset?: string
  url?: string
  error?: string
  hint?: string
}

export interface LarkCliStagedUpgrade {
  ok: boolean
  version: string
  stageDir?: string
  stagedBinary?: string
  error?: string
  hint?: string
}

export interface LarkCliApplyResult {
  ok: boolean
  updated: boolean
  version?: string
  previousVersion?: string
  binary?: string
  error?: string
  hint?: string
}

export interface LarkCliInstallResult {
  ok: boolean
  copied: boolean
  version: string
  path: string
  source: FeishuCliSource
  activeVersion: string
  error?: string
  hint?: string
}

export interface LarkCliRunnerOptions {
  /** 插件包根目录（含 package.json / runtime）。默认按模块位置向上查找。 */
  packageRoot?: string
  /** 生态数据根 `$DSH_HOME/awbotdsh-ecosystem`。 */
  dataRoot?: string
  dshHome?: string
  explicitPath?: string
  bundledDir?: string
  resourcesPath?: string
  platform?: NodeJS.Platform
  arch?: string
  env?: NodeJS.ProcessEnv
  spawn?: LarkCliSpawn
  fetch?: FeishuFetch
  now?: () => number
  timeoutMs?: number
  maxOutputBytes?: number
  /** 随包二进制期望版本；默认 {@link LARK_CLI_VERSION}。 */
  version?: string
  /** 自定义校验和来源：返回安装包的 SHA-256（64 位十六进制）。 */
  checksumProvider?: (version: string, assetName: string) => Promise<string>
}

export interface LarkCliActiveState {
  version: string
  previousVersion?: string
  updatedAt?: number
}

interface VersionCheck {
  ok: boolean
  version: string
  output: string
}

interface SpawnOutcome {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  truncated: boolean
  spawnError: Error | null
}

const defaultFetch: FeishuFetch = (url, init) => fetch(url, init ?? {})

/** 比较两个语义化版本：a 比 b 新时返回大于 0。 */
export function compareVersions(a: string, b: string): number {
  const parse = (value: string): number[] => value.replace(/^v/i, '').split(/[.+-]/).slice(0, 3).map(part => Number(part) || 0)
  const left = parse(a)
  const right = parse(b)
  for (let index = 0; index < 3; index += 1) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0)
    if (delta !== 0) return delta
  }
  return 0
}

/** 脱敏：抹掉显式密钥值以及常见令牌形态；输出与错误文本都经过它。 */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  if (!text) return text
  let out = text
  for (const secret of secrets) {
    const value = secret.trim()
    if (value.length < 4) continue
    out = out.split(value).join(LARK_CLI_REDACTED)
  }
  return out
    .replace(/([?&](?:api_key|apikey|key|access_token|token|secret|password|authorization|signature)=)[^&\s"']+/gi, '$1***')
    .replace(/\b(Bearer|Basic|bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 ***')
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

function numberField(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function stringArrayOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(item => item.trim()) : []
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function safeStat(path: string): { exists: boolean; mtimeMs: number } {
  try {
    const info = statSync(path)
    return info.isFile() ? { exists: true, mtimeMs: info.mtimeMs } : { exists: false, mtimeMs: 0 }
  } catch {
    return { exists: false, mtimeMs: 0 }
  }
}

function isFile(path: string): boolean {
  return safeStat(path).exists
}

function defaultPackageRoot(): string {
  let dir = fileURLToPath(new URL('.', import.meta.url))
  for (let level = 0; level < 5; level += 1) {
    if (existsSync(join(dir, 'package.json')) && existsSync(join(dir, 'runtime'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return fileURLToPath(new URL('../../', import.meta.url))
}

/**
 * 飞书官方 CLI 运行器。
 * @param options - 路径、平台、注入的 spawn/fetch 与超时/输出限制。
 */
export class LarkCliRunner {
  readonly packageRoot: string
  readonly dshHome: string
  readonly dataRoot: string
  readonly accountDir: string
  readonly managedBinRoot: string
  readonly expectedVersion: string
  private readonly options: LarkCliRunnerOptions
  private readonly platform: NodeJS.Platform
  private readonly archName: string
  private readonly env: NodeJS.ProcessEnv
  private readonly spawnImpl: LarkCliSpawn
  private readonly fetchImpl: FeishuFetch
  private readonly now: () => number
  private readonly timeoutMs: number
  private readonly maxOutputBytes: number
  private cache: { path: string; mtimeMs: number; version: string; source: FeishuCliSource; bundled: boolean } | null = null
  private updateCache: LarkCliUpdateInfo | null = null
  private updateCheckedAt = 0

  constructor(options: LarkCliRunnerOptions = {}) {
    this.options = options
    this.packageRoot = options.packageRoot ?? defaultPackageRoot()
    this.env = options.env ?? process.env
    this.dshHome = options.dshHome ?? this.env.DSH_HOME ?? process.env.DSH_HOME ?? join(homedir(), '.dsh')
    this.dataRoot = options.dataRoot ?? join(this.dshHome, 'awbotdsh-ecosystem')
    this.accountDir = join(this.dataRoot, 'feishu', 'account')
    this.managedBinRoot = join(this.dataRoot, 'feishu', 'bin')
    this.expectedVersion = options.version ?? LARK_CLI_VERSION
    this.platform = options.platform ?? process.platform
    this.archName = options.arch ?? process.arch
    this.spawnImpl = options.spawn ?? ((binary, args, spawnOptions) => {
      const stdio: LarkCliSpawnOptions['stdio'] = spawnOptions.stdio
      const nodeOptions: SpawnOptions = { shell: false, windowsHide: true, stdio, env: spawnOptions.env }
      if (spawnOptions.cwd) nodeOptions.cwd = spawnOptions.cwd
      return spawn(binary, args, nodeOptions)
    })
    this.fetchImpl = options.fetch ?? defaultFetch
    this.now = options.now ?? Date.now
    this.timeoutMs = options.timeoutMs ?? LARK_CLI_DEFAULT_TIMEOUT_MS
    this.maxOutputBytes = options.maxOutputBytes ?? LARK_CLI_MAX_OUTPUT_BYTES
  }

  /** 可执行文件名：Windows 为 `lark-cli.exe`，其它平台为 `lark-cli`。 */
  binaryName(): string {
    return this.platform === 'win32' ? 'lark-cli.exe' : 'lark-cli'
  }

  /** 插件数据域目录 `$DSH_HOME/awbotdsh-ecosystem/feishu`。 */
  feishuDir(): string {
    return join(this.dataRoot, 'feishu')
  }

  /** 随包内置二进制目录（`runtime/vendor/lark-cli`，可被 options 覆盖）。 */
  bundledDir(): string {
    const override = this.options.bundledDir?.trim()
    return override ? override : join(this.packageRoot, 'runtime', 'vendor', 'lark-cli')
  }

  /** 随包二进制路径。 */
  bundledBinaryPath(): string {
    return join(this.bundledDir(), this.binaryName())
  }

  /** 自管目录里某个版本的二进制路径：`feishu/bin/<version>/<exe>`。 */
  managedBinaryPath(version: string): string {
    return join(this.managedBinRoot, version, this.binaryName())
  }

  /** active.json 路径（当前启用版本与上一版本，供回滚使用）。 */
  activeFile(): string {
    return join(this.managedBinRoot, 'active.json')
  }

  /** 读取 active.json；缺失或损坏返回 null。 */
  readActiveState(): LarkCliActiveState | null {
    try {
      const raw: unknown = JSON.parse(readFileSync(this.activeFile(), 'utf8'))
      if (!isRecord(raw)) return null
      const version = stringOf(raw.version).trim()
      if (!version) return null
      const state: LarkCliActiveState = { version }
      const previousVersion = stringOf(raw.previousVersion).trim()
      if (previousVersion) state.previousVersion = previousVersion
      if (typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)) state.updatedAt = raw.updatedAt
      return state
    } catch {
      return null
    }
  }

  private writeActiveState(state: LarkCliActiveState): void {
    mkdirSync(this.managedBinRoot, { recursive: true, mode: 0o700 })
    const target = this.activeFile()
    const temp = `${target}.tmp-${process.pid}-${this.now()}`
    writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
    try {
      renameSync(temp, target)
    } catch (error) {
      rmSync(temp, { force: true })
      throw error
    }
  }

  /** 清除解析缓存（安装/升级/切换后调用）。 */
  invalidate(): void {
    this.cache = null
  }

  /** 最近一次 checkUpdate 的结果（可能为空）。 */
  lastUpdateInfo(): LarkCliUpdateInfo | null {
    return this.updateCache
  }

  /** 组装 CLI 环境：独立配置目录 + 宿主凭据 + 品牌/默认身份；关闭更新与技能提示。 */
  buildEnv(credentials: LarkCliCredentials = {}, extra?: Record<string, string | undefined>): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      ...this.env,
      ...extra,
      [LARK_CLI_ENV.configDir]: this.accountDir,
      LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
      LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
      NO_COLOR: '1',
    }
    if (credentials.appId) env[LARK_CLI_ENV.appId] = credentials.appId
    if (credentials.appSecret) env[LARK_CLI_ENV.appSecret] = credentials.appSecret
    if (credentials.brand) env[LARK_CLI_ENV.brand] = credentials.brand
    if (credentials.defaultIdentity) env[LARK_CLI_ENV.defaultAs] = credentials.defaultIdentity
    return env
  }

  private candidateList(): Array<{ path: string; source: FeishuCliSource; expectedVersion: string; bundled: boolean }> {
    const exe = this.binaryName()
    const candidates: Array<{ path: string; source: FeishuCliSource; expectedVersion: string; bundled: boolean }> = []
    const explicit = this.options.explicitPath?.trim()
    if (explicit) {
      const isDir = (() => {
        try { return statSync(explicit).isDirectory() } catch { return false }
      })()
      candidates.push({ path: isDir ? join(explicit, exe) : explicit, source: 'explicit', expectedVersion: this.expectedVersion, bundled: false })
    }
    candidates.push({ path: this.bundledBinaryPath(), source: 'bundled', expectedVersion: this.expectedVersion, bundled: true })
    const resources = this.options.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
    if (resources) {
      const resDir = join(resources, 'lark-cli')
      candidates.push({ path: join(resDir, exe), source: 'resources', expectedVersion: this.expectedVersion, bundled: true })
      candidates.push({ path: join(resDir, 'bin', exe), source: 'resources', expectedVersion: this.expectedVersion, bundled: true })
      candidates.push({ path: join(resources, exe), source: 'resources', expectedVersion: this.expectedVersion, bundled: true })
    }
    const active = this.readActiveState()?.version ?? ''
    if (active) {
      candidates.push({ path: join(this.managedBinRoot, active, exe), source: 'managed', expectedVersion: active, bundled: false })
    }
    if (active !== this.expectedVersion) {
      candidates.push({ path: join(this.managedBinRoot, this.expectedVersion, exe), source: 'managed', expectedVersion: this.expectedVersion, bundled: false })
    }
    const pathEnv = this.env.PATH ?? this.env.Path ?? ''
    const delimiter = this.platform === 'win32' ? ';' : ':'
    for (const dir of pathEnv.split(delimiter)) {
      const trimmed = dir.trim().replace(/^"|"$/g, '')
      if (trimmed) candidates.push({ path: join(trimmed, exe), source: 'path', expectedVersion: this.expectedVersion, bundled: false })
    }
    return candidates
  }

  /** 查找并校验可执行文件：按优先级逐个检查存在性与 `--version`。 */
  async resolve(): Promise<LarkCliResolution> {
    const exe = this.binaryName()
    let lastError = ''
    for (const candidate of this.candidateList()) {
      const info = safeStat(candidate.path)
      if (!info.exists) continue
      if (this.cache && this.cache.path === candidate.path && this.cache.mtimeMs === info.mtimeMs) {
        return {
          available: true,
          version: this.cache.version,
          expectedVersion: this.expectedVersion,
          path: candidate.path,
          source: this.cache.source,
          bundled: this.cache.bundled,
        }
      }
      const checked = await this.checkBinaryVersion(candidate.path, candidate.expectedVersion)
      if (checked.ok) {
        this.cache = {
          path: candidate.path,
          mtimeMs: info.mtimeMs,
          version: checked.version,
          source: candidate.source,
          bundled: candidate.bundled,
        }
        return {
          available: true,
          version: checked.version,
          expectedVersion: this.expectedVersion,
          path: candidate.path,
          source: candidate.source,
          bundled: candidate.bundled,
        }
      }
      const outputLine = checked.output.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? '无输出'
      lastError = `已找到 ${candidate.path}，但版本不匹配：期望 ${this.expectedVersion}，实际「${outputLine.slice(0, 160)}」`
    }
    this.cache = null
    return {
      available: false,
      version: '',
      expectedVersion: this.expectedVersion,
      path: '',
      source: 'none',
      bundled: false,
      ...(lastError ? { lastError } : { lastError: `未找到可用的 ${exe}（期望版本 ${this.expectedVersion}）；请运行 feishu cli install 或使用包含 runtime/vendor/lark-cli 的安装包` }),
    }
  }

  /** 运行 `--version` 并校验是否包含 `lark-cli version <expected>`。 */
  async checkBinaryVersion(binaryPath: string, expectedVersion = this.expectedVersion): Promise<VersionCheck> {
    const outcome = await this.spawnRaw(binaryPath, ['--version'], {
      env: { ...this.env, NO_COLOR: '1' },
      timeoutMs: LARK_CLI_VERSION_TIMEOUT_MS,
      maxOutputBytes: 64 * 1024,
    })
    const output = `${outcome.stdout}${outcome.stderr ? `\n${outcome.stderr}` : ''}`.trim()
    if (outcome.spawnError || outcome.timedOut) return { ok: false, version: '', output }
    const match = /lark-cli version\s+v?([0-9][A-Za-z0-9.+-]*)/.exec(output)
    const version = match?.[1] ?? ''
    const ok = (output.includes(`lark-cli version ${expectedVersion}`) || output.includes(`lark-cli version v${expectedVersion}`)) && outcome.code === 0
    return { ok, version: version || (ok ? expectedVersion : ''), output }
  }

  private spawnRaw(
    binary: string,
    args: string[],
    options: { env: NodeJS.ProcessEnv; cwd?: string; stdin?: string; timeoutMs: number; maxOutputBytes: number },
  ): Promise<SpawnOutcome> {
    return new Promise((resolve) => {
      let settled = false
      let timedOut = false
      let truncated = false
      let stdoutBytes = 0
      let stderrBytes = 0
      const stdoutChunks: Buffer[] = []
      const stderrChunks: Buffer[] = []
      const stdinEnabled = options.stdin !== undefined
      let child: LarkCliChild
      try {
        const spawnOptions: LarkCliSpawnOptions = {
          env: options.env,
          shell: false,
          windowsHide: true,
          stdio: [stdinEnabled ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        }
        if (options.cwd) spawnOptions.cwd = options.cwd
        child = this.spawnImpl(binary, args, spawnOptions)
      } catch (error) {
        resolve({ code: -1, stdout: '', stderr: '', timedOut: false, truncated: false, spawnError: error instanceof Error ? error : new Error(String(error)) })
        return
      }
      const finish = (outcome: SpawnOutcome): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(outcome)
      }
      const timer = setTimeout(() => {
        timedOut = true
        try { child.kill() } catch { /* 进程可能已退出；close 事件会收敛结果 */ }
      }, Math.max(1, options.timeoutMs))
      const killForLimit = (): void => {
        truncated = true
        try { child.kill() } catch { /* 进程可能已退出；close 事件会收敛结果 */ }
      }
      child.stdout?.on('data', (chunk: Buffer | string) => {
        const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
        const remaining = options.maxOutputBytes - stdoutBytes
        if (remaining <= 0) {
          killForLimit()
          return
        }
        const slice = buffer.length > remaining ? buffer.subarray(0, remaining) : buffer
        stdoutChunks.push(slice)
        stdoutBytes += slice.length
        if (buffer.length > remaining) killForLimit()
      })
      child.stderr?.on('data', (chunk: Buffer | string) => {
        const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
        const remaining = LARK_CLI_MAX_STDERR_BYTES - stderrBytes
        if (remaining <= 0) return
        const slice = buffer.length > remaining ? buffer.subarray(0, remaining) : buffer
        stderrChunks.push(slice)
        stderrBytes += slice.length
      })
      child.on('error', (error: Error) => {
        finish({
          code: -1,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          timedOut,
          truncated,
          spawnError: error,
        })
      })
      child.on('close', (code: number | null) => {
        finish({
          code,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          timedOut,
          truncated,
          spawnError: null,
        })
      })
      if (stdinEnabled && child.stdin) {
        child.stdin.on('error', () => { /* 子进程提前退出时忽略 EPIPE；结果由 close/error 收敛 */ })
        try {
          child.stdin.end(options.stdin ?? '', 'utf8')
        } catch { /* stdin 已关闭；结果由 close/error 收敛 */ }
      }
    })
  }

  private failureResult(
    code: number,
    errorCode: string,
    error: string,
    hint: string,
    startedAt: number,
    extra: Partial<LarkCliResult> = {},
  ): LarkCliResult {
    return {
      ok: false,
      code,
      errorCode,
      errorType: '',
      upstreamCode: 0,
      data: null,
      stdout: '',
      stderr: '',
      error,
      hint,
      missingScopes: [],
      confirmationRequired: errorCode === 'CONFIRMATION_REQUIRED',
      retryable: false,
      truncated: false,
      durationMs: Math.max(0, this.now() - startedAt),
      ...extra,
    }
  }

  /**
   * 运行一条 lark-cli 命令。
   * @param args - 参数数组（如 `['im', '+messages-send', '--chat-id', 'oc_x', '--text', 'hi']`）。
   * @param options - 身份、环境、stdin、脱敏与超时。
   * @returns 解析后的结果；失败统一带 errorCode/hint/missingScopes/confirmationRequired。
   */
  async run(args: readonly string[], options: LarkCliRunOptions = {}): Promise<LarkCliResult> {
    const startedAt = this.now()
    const resolution = await this.resolve()
    if (!resolution.available) {
      return this.failureResult(
        -1,
        'CLI_NOT_FOUND',
        '未找到可用的 lark-cli 可执行文件',
        resolution.lastError ?? `请运行 cli/install 安装随包版本，或安装 lark-cli ${this.expectedVersion}`,
        startedAt,
        { errorType: 'environment' },
      )
    }
    const argv = [...args]
    const isShortcut = argv.some(token => token.startsWith('+'))
    if (options.autoFormat !== false && isShortcut && !argv.includes('--format') && !argv.includes('--json')) {
      argv.push('--format', 'json')
    }
    if (options.dryRun === true && !argv.includes('--dry-run')) argv.push('--dry-run')
    if (isShortcut && options.identity && options.identity !== 'auto' && !argv.includes('--as')) {
      argv.push('--as', options.identity)
    }
    const credentials = options.credentials ?? {}
    const env = this.buildEnv(credentials, options.env)
    const secrets = [credentials.appSecret ?? '', ...(options.secrets ?? [])].map(value => value.trim()).filter(value => value.length >= 4)
    const timeoutMs = options.timeoutMs ?? this.timeoutMs
    const outcome = await this.spawnRaw(resolution.path, argv, {
      env,
      timeoutMs,
      maxOutputBytes: this.maxOutputBytes,
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
    })
    const durationMs = Math.max(0, this.now() - startedAt)
    const redactedStdout = redactSecrets(outcome.stdout, secrets)
    const redactedStderr = redactSecrets(outcome.stderr, secrets)
    if (outcome.spawnError) {
      return this.failureResult(
        -1,
        'CLI_SPAWN_FAILED',
        redactSecrets(`启动 lark-cli 失败：${outcome.spawnError.message}`, secrets),
        '确认 lark-cli 可执行文件完整且当前用户有执行权限；必要时重新安装',
        startedAt,
        { stderr: redactedStderr, durationMs, errorType: 'environment' },
      )
    }
    if (outcome.timedOut) {
      return this.failureResult(
        -1,
        'CLI_TIMEOUT',
        `lark-cli 执行超时（${timeoutMs}ms）`,
        '命令未在时限内完成；请稍后重试，或检查网络与授权状态',
        startedAt,
        { stdout: redactedStdout, stderr: redactedStderr, durationMs, retryable: true, errorType: 'timeout' },
      )
    }
    if (outcome.truncated) {
      return this.failureResult(
        -1,
        'CLI_OUTPUT_LIMIT',
        `lark-cli 输出超过 ${this.maxOutputBytes} 字节上限，已终止`,
        '缩小查询范围（分页、时间窗或字段过滤）后重试',
        startedAt,
        { stdout: redactedStdout, stderr: redactedStderr, durationMs, truncated: true, errorType: 'output' },
      )
    }
    const exitCode = outcome.code ?? -1
    const stdoutPayload = parseJsonObject(outcome.stdout)
    const stderrPayload = parseJsonObject(outcome.stderr)
    const base = {
      stdout: redactedStdout,
      stderr: redactedStderr,
      durationMs,
    }
    if (exitCode === 0 && stdoutPayload?.ok !== false) {
      const data = stdoutPayload
        ? (stdoutPayload.ok === true && stdoutPayload.data !== undefined ? stdoutPayload.data : stdoutPayload)
        : (outcome.stdout.trim() ? outcome.stdout.trim() : null)
      return {
        ok: true,
        code: 0,
        errorCode: '',
        errorType: '',
        upstreamCode: 0,
        data,
        error: '',
        hint: '',
        missingScopes: [],
        confirmationRequired: false,
        retryable: false,
        truncated: false,
        ...base,
      }
    }
    const parsed = this.parseFailure(stderrPayload ?? stdoutPayload, exitCode, redactedStderr, secrets)
    const failureData = stdoutPayload
      ? (stdoutPayload.ok === true && stdoutPayload.data !== undefined ? stdoutPayload.data : stdoutPayload)
      : null
    return {
      ok: false,
      code: exitCode,
      errorCode: parsed.errorCode,
      errorType: parsed.errorType,
      upstreamCode: parsed.upstreamCode,
      data: failureData,
      error: parsed.message,
      hint: parsed.hint,
      missingScopes: parsed.missingScopes,
      confirmationRequired: parsed.confirmationRequired,
      retryable: parsed.retryable,
      truncated: false,
      ...base,
    }
  }

  private parseFailure(
    payload: Record<string, unknown> | null,
    exitCode: number,
    fallbackStderr: string,
    secrets: readonly string[],
  ): {
    errorCode: string
    errorType: string
    upstreamCode: number
    message: string
    hint: string
    missingScopes: string[]
    confirmationRequired: boolean
    retryable: boolean
  } {
    const errorRow = payload && isRecord(payload.error) ? payload.error : payload
    const errorType = stringOf(errorRow?.type ?? errorRow?.category).trim()
    const subtype = stringOf(errorRow?.subtype).trim()
    const upstreamCode = numberField(errorRow?.code ?? errorRow?.error_code, 0)
    const confirmationRequired = exitCode === LARK_CLI_EXIT.confirmation || errorType === 'confirmation' || subtype === 'confirmation_required'
    const missingScopes = stringArrayOf(errorRow?.missing_scopes ?? errorRow?.missingScopes)
    let message = stringOf(errorRow?.message ?? errorRow?.msg ?? errorRow?.error).trim()
    let hint = stringOf(errorRow?.hint).trim()
    if (!message) {
      if (confirmationRequired) message = '该操作属于高风险写操作，需要显式确认'
      else if (exitCode === LARK_CLI_EXIT.auth) message = '飞书授权缺失或已过期'
      else if (exitCode === LARK_CLI_EXIT.network) message = '调用飞书服务时网络失败'
      else if (exitCode === LARK_CLI_EXIT.validation) message = '飞书 CLI 参数校验失败'
      else message = fallbackStderr.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? `lark-cli 退出码 ${exitCode}`
    }
    if (!hint) {
      if (confirmationRequired) hint = '请向用户确认后重试（确认参数 confirm=true）；可先用 dryRun=true 预览请求'
      else if (missingScopes.length > 0) hint = `缺少权限 ${missingScopes.join(' ')}：请重新授权并授予这些 scopes（auth/start 可带 scope 或 domains）`
      else if (errorType === 'authentication' || errorType === 'config') hint = '请先保存 AppID/AppSecret 并完成用户授权（auth/start）'
      else if (errorType === 'authorization') hint = '当前身份或应用缺少权限：检查应用权限范围，或换用合适的 as 身份（user/bot）'
      else if (errorType === 'network') hint = '检查本机网络或代理设置后重试'
    }
    const errorCode = confirmationRequired
      ? 'CONFIRMATION_REQUIRED'
      : (subtype || errorType || (upstreamCode !== 0 ? `API_${upstreamCode}` : `EXIT_${exitCode}`))
    return {
      errorCode,
      errorType: errorType || (confirmationRequired ? 'confirmation' : ''),
      upstreamCode,
      message: redactSecrets(message, secrets),
      hint: redactSecrets(hint, secrets),
      missingScopes,
      confirmationRequired,
      retryable: errorRow?.retryable === true,
    }
  }

  private async fetchWithTimeout(url: string, init: FeishuFetchInit, timeoutMs: number): Promise<FeishuFetchResponse> {
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, timeoutMs)
    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal })
    } finally {
      clearTimeout(timer)
    }
  }

  private async fetchJson(url: string, timeoutMs = 10_000): Promise<unknown> {
    const response = await this.fetchWithTimeout(url, { method: 'GET', headers: { accept: 'application/json' } }, timeoutMs)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.json()
  }

  private async fetchBytes(url: string, timeoutMs: number, maxBytes: number): Promise<Uint8Array> {
    const response = await this.fetchWithTimeout(url, { method: 'GET', headers: { accept: '*/*' } }, timeoutMs)
    if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`)
    const buffer = await response.arrayBuffer()
    const bytes = new Uint8Array(buffer)
    if (bytes.byteLength > maxBytes) throw new Error(`下载内容超过 ${maxBytes} 字节上限`)
    if (bytes.byteLength === 0) throw new Error('下载内容为空')
    return bytes
  }

  /** 当前平台的发行包命名：`lark-cli-<version>-<platform>-<arch>.<zip|tar.gz>`。 */
  releaseAsset(version: string): { asset: string; url: string; platformName: string; archName: string } {
    const platformName = this.platform === 'win32' ? 'windows' : this.platform === 'darwin' ? 'darwin' : 'linux'
    const archName = this.archName === 'x64' ? 'amd64' : this.archName === 'arm64' ? 'arm64' : this.archName === 'riscv64' ? 'riscv64' : this.archName
    const extension = platformName === 'windows' ? '.zip' : '.tar.gz'
    const asset = `lark-cli-${version}-${platformName}-${archName}${extension}`
    return { asset, url: `${LARK_CLI_RELEASE_BASE}/v${version}/${asset}`, platformName, archName }
  }

  /**
   * 查询 npm 最新版本并与当前版本比较；结果缓存 10 分钟，失败不影响现有版本。
   */
  async checkUpdate(): Promise<LarkCliUpdateInfo> {
    const resolution = await this.resolve()
    const currentVersion = resolution.version || ''
    try {
      const payload = await this.fetchJson(LARK_CLI_NPM_LATEST_URL)
      const latestVersion = isRecord(payload) ? stringOf(payload.version).trim() : ''
      if (!/^\d+\.\d+\.\d+$/.test(latestVersion)) {
        return { ok: false, available: false, currentVersion, latestVersion: '', error: `npm 最新版本号异常：${latestVersion || '空'}`, hint: '稍后重试；不影响当前已安装版本' }
      }
      const baseline = currentVersion || this.expectedVersion
      const available = compareVersions(latestVersion, baseline) > 0
      const release = this.releaseAsset(latestVersion)
      const info: LarkCliUpdateInfo = {
        ok: true,
        available,
        currentVersion,
        latestVersion,
        ...(available ? { asset: release.asset, url: release.url } : {}),
      }
      this.updateCache = info
      this.updateCheckedAt = this.now()
      return info
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        available: false,
        currentVersion,
        latestVersion: '',
        error: `检查更新失败：${redactSecrets(message, [])}`,
        hint: '检查网络或代理设置后重试；不影响当前已安装版本',
      }
    }
  }

  /** 最近一次成功检查的结果（10 分钟内有效），不发起网络请求。 */
  cachedUpdate(): LarkCliUpdateInfo | null {
    if (!this.updateCache) return null
    if (this.now() - this.updateCheckedAt > LARK_CLI_UPDATE_CACHE_MS) return null
    return this.updateCache
  }

  private async defaultChecksumProvider(version: string, assetName: string): Promise<string> {
    const url = `${LARK_CLI_NPM_TARBALL_BASE}/cli-${version}.tgz`
    const bytes = await this.fetchBytes(url, 30_000, 8 * 1024 * 1024)
    let tar: Uint8Array
    try {
      tar = gunzipSync(bytes)
    } catch (error) {
      throw new Error(`读取官方校验清单失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const checksums = extractTarFile(tar, name => name === 'package/checksums.txt' || name.endsWith('/checksums.txt'))
    if (!checksums) throw new Error('官方 npm 包内缺少 checksums.txt，无法校验安装包')
    const text = new TextDecoder().decode(checksums)
    return parseChecksumsText(text, assetName)
  }

  /**
   * 下载并暂存新版本：校验和核对、解包出可执行文件、验证 `--version` 后才算成功；
   * 任何一步失败都清理暂存目录，不触碰现有版本。
   */
  async stageUpgrade(info?: LarkCliUpdateInfo): Promise<LarkCliStagedUpgrade> {
    try {
      const update = info ?? await this.checkUpdate()
      const version = update.latestVersion
      if (!update.ok) {
        return { ok: false, version, error: update.error ?? '检查更新失败', hint: update.hint ?? '稍后重试' }
      }
      if (!update.available) return { ok: false, version, error: '当前已是最新版本', hint: '' }
      if (!/^\d+\.\d+\.\d+$/.test(version)) return { ok: false, version, error: `版本号不合法：${version}`, hint: '检查 npm registry 返回' }
      const release = this.releaseAsset(version)
      const url = update.url ?? release.url
      const asset = update.asset ?? release.asset
      let archive: Uint8Array
      try {
        archive = await this.fetchBytes(url, 300_000, LARK_CLI_MAX_ARCHIVE_BYTES)
      } catch (error) {
        return {
          ok: false,
          version,
          error: `下载安装包失败：${error instanceof Error ? error.message : String(error)}`,
          hint: '网络不可用或镜像受限时保持现有版本；稍后可重试升级',
        }
      }
      const provider = this.options.checksumProvider
        ?? ((targetVersion: string, name: string) => this.defaultChecksumProvider(targetVersion, name))
      let expected = ''
      try {
        expected = (await provider(version, asset)).trim().toLowerCase()
      } catch (error) {
        return {
          ok: false,
          version,
          error: `获取安装包校验和失败：${error instanceof Error ? error.message : String(error)}`,
          hint: '校验和不可用时不安装新版本，现有版本保持不变',
        }
      }
      if (!/^[0-9a-f]{64}$/.test(expected)) {
        return { ok: false, version, error: '官方校验和格式不合法（需要 64 位十六进制 SHA-256）', hint: '已中止升级，现有版本保持不变' }
      }
      const actual = createHash('sha256').update(archive).digest('hex')
      if (actual !== expected) {
        return { ok: false, version, error: '安装包 SHA-256 校验失败，已中止升级', hint: '现有版本保持不变；请稍后重试' }
      }
      let binaryBytes: Uint8Array
      try {
        binaryBytes = extractBinaryFromArchive(archive, asset, this.binaryName())
      } catch (error) {
        return {
          ok: false,
          version,
          error: `解包安装包失败：${error instanceof Error ? error.message : String(error)}`,
          hint: '发行包格式不兼容，已中止升级，现有版本保持不变',
        }
      }
      if (binaryBytes.byteLength === 0 || binaryBytes.byteLength > LARK_CLI_MAX_BINARY_BYTES) {
        return { ok: false, version, error: '解包出的可执行文件大小异常', hint: '已中止升级，现有版本保持不变' }
      }
      const stageDir = join(this.managedBinRoot, `.staging-${version}-${process.pid}`)
      const stagedBinary = join(stageDir, this.binaryName())
      try {
        rmSync(stageDir, { recursive: true, force: true })
        mkdirSync(stageDir, { recursive: true, mode: 0o700 })
        writeFileSync(stagedBinary, binaryBytes, { mode: 0o755 })
        if (this.platform !== 'win32') chmodSync(stagedBinary, 0o755)
      } catch (error) {
        rmSync(stageDir, { recursive: true, force: true })
        return {
          ok: false,
          version,
          error: `写入暂存目录失败：${error instanceof Error ? error.message : String(error)}`,
          hint: '检查磁盘权限后重试；现有版本保持不变',
        }
      }
      const verified = await this.checkBinaryVersion(stagedBinary, version)
      if (!verified.ok) {
        rmSync(stageDir, { recursive: true, force: true })
        return {
          ok: false,
          version,
          error: `新版本可执行文件校验失败（--version 不是 lark-cli version ${version}）`,
          hint: '已删除暂存文件，现有版本保持不变',
        }
      }
      return { ok: true, version, stageDir, stagedBinary }
    } catch (error) {
      return {
        ok: false,
        version: info?.latestVersion ?? '',
        error: `暂存升级失败：${error instanceof Error ? error.message : String(error)}`,
        hint: '现有版本保持不变',
      }
    }
  }

  /**
   * 把已暂存的新版本原子切到 `feishu/bin/<version>` 并更新 active.json；
   * 旧版本目录保留，active.json 记录 previousVersion 以便回滚。
   */
  async applyStagedUpgrade(staged?: LarkCliStagedUpgrade): Promise<LarkCliApplyResult> {
    if (!staged || !staged.ok || !staged.stageDir || !staged.stagedBinary) {
      return { ok: false, updated: false, error: staged?.error ?? '没有已通过校验的暂存版本', hint: staged?.hint ?? '请先执行升级下载与校验' }
    }
    const version = staged.version
    if (!/^\d+\.\d+\.\d+$/.test(version)) return { ok: false, updated: false, error: `版本号不合法：${version}` }
    if (!isFile(staged.stagedBinary)) return { ok: false, updated: false, error: '暂存的可执行文件不存在', hint: '请重新执行升级' }
    const targetDir = join(this.managedBinRoot, version)
    const targetBinary = this.managedBinaryPath(version)
    try {
      mkdirSync(targetDir, { recursive: true, mode: 0o700 })
      const temp = `${targetBinary}.tmp-${process.pid}-${this.now()}`
      copyFileSync(staged.stagedBinary, temp)
      if (this.platform !== 'win32') chmodSync(temp, 0o755)
      const verifiedTemp = await this.checkBinaryVersion(temp, version)
      if (!verifiedTemp.ok) {
        rmSync(temp, { force: true })
        return { ok: false, updated: false, error: `切换前校验失败：目标二进制未报告 lark-cli version ${version}`, hint: '现有版本保持不变' }
      }
      if (isFile(targetBinary)) rmSync(targetBinary, { force: true })
      renameSync(temp, targetBinary)
      if (this.platform !== 'win32') chmodSync(targetBinary, 0o755)
      const verifiedTarget = await this.checkBinaryVersion(targetBinary, version)
      if (!verifiedTarget.ok) {
        rmSync(targetDir, { recursive: true, force: true })
        return { ok: false, updated: false, error: '切换后校验失败，已回退为未安装状态', hint: '请重新执行升级或继续使用旧版本' }
      }
      const previous = this.readActiveState()
      const previousVersion = previous?.version && previous.version !== version ? previous.version : undefined
      const state: LarkCliActiveState = { version, updatedAt: this.now() }
      if (previousVersion) state.previousVersion = previousVersion
      this.writeActiveState(state)
      this.invalidate()
      rmSync(staged.stageDir, { recursive: true, force: true })
      return {
        ok: true,
        updated: true,
        version,
        ...(previousVersion ? { previousVersion } : {}),
        binary: targetBinary,
      }
    } catch (error) {
      return {
        ok: false,
        updated: false,
        error: `切换新版本失败：${error instanceof Error ? error.message : String(error)}`,
        hint: '现有 active 版本保持不变；可清理 feishu/bin 下残留的 .tmp 或 .staging 文件后重试',
      }
    }
  }

  /**
   * 把随包内置的 lark-cli 复制到自管目录 `feishu/bin/<expected>/` 并设为 active（仅在不低于当前 active 时）。
   */
  async installBundled(): Promise<LarkCliInstallResult> {
    const bundled = this.bundledBinaryPath()
    const exe = this.binaryName()
    if (!isFile(bundled)) {
      return {
        ok: false,
        copied: false,
        version: this.expectedVersion,
        path: '',
        source: 'none',
        activeVersion: this.readActiveState()?.version ?? '',
        error: `当前安装包未内置 ${exe}（期望位置 ${bundled}）`,
        hint: '使用包含 runtime/vendor/lark-cli 的安装包，或把 lark-cli 放进 PATH',
      }
    }
    const checked = await this.checkBinaryVersion(bundled, this.expectedVersion)
    if (!checked.ok) {
      return {
        ok: false,
        copied: false,
        version: this.expectedVersion,
        path: bundled,
        source: 'bundled',
        activeVersion: this.readActiveState()?.version ?? '',
        error: `内置 lark-cli 版本不符：期望 ${this.expectedVersion}，实际「${checked.output.split(/\r?\n/)[0]?.slice(0, 120) ?? ''}」`,
        hint: '请更新插件安装包到与 CLI 匹配的版本',
      }
    }
    const targetDir = join(this.managedBinRoot, this.expectedVersion)
    const target = join(targetDir, exe)
    try {
      mkdirSync(targetDir, { recursive: true, mode: 0o700 })
      const temp = `${target}.tmp-${process.pid}-${this.now()}`
      copyFileSync(bundled, temp)
      if (this.platform !== 'win32') chmodSync(temp, 0o755)
      if (isFile(target)) rmSync(target, { force: true })
      renameSync(temp, target)
      const active = this.readActiveState()
      const activeVersion = active?.version ?? ''
      let nextActive = activeVersion
      if (!activeVersion || compareVersions(this.expectedVersion, activeVersion) >= 0) {
        const state: LarkCliActiveState = { version: this.expectedVersion, updatedAt: this.now() }
        if (activeVersion && activeVersion !== this.expectedVersion) state.previousVersion = activeVersion
        this.writeActiveState(state)
        nextActive = this.expectedVersion
      }
      this.invalidate()
      return { ok: true, copied: true, version: this.expectedVersion, path: target, source: 'managed', activeVersion: nextActive }
    } catch (error) {
      return {
        ok: false,
        copied: false,
        version: this.expectedVersion,
        path: target,
        source: 'bundled',
        activeVersion: this.readActiveState()?.version ?? '',
        error: `复制内置 lark-cli 失败：${error instanceof Error ? error.message : String(error)}`,
        hint: '检查数据目录写权限后重试',
      }
    }
  }
}

/**
 * 从官方压缩包里取出目标可执行文件：zip 用 fflate，tar.gz 先 gunzip 再扫描 ustar 头。
 * @param bytes - 完整压缩包字节。
 * @param assetName - 发行包文件名（用于判断格式）。
 * @param exeName - 包内可执行文件名（`lark-cli.exe` / `lark-cli`）。
 */
export function extractBinaryFromArchive(bytes: Uint8Array, assetName: string, exeName: string): Uint8Array {
  if (assetName.toLowerCase().endsWith('.zip')) {
    let entries: Record<string, Uint8Array>
    try {
      entries = unzipSync(bytes)
    } catch (error) {
      throw new Error(`zip 解析失败：${error instanceof Error ? error.message : String(error)}`)
    }
    for (const [name, data] of Object.entries(entries)) {
      if (name === exeName || name.endsWith(`/${exeName}`)) return data
    }
    throw new Error(`压缩包内缺少 ${exeName}`)
  }
  if (assetName.toLowerCase().endsWith('.tar.gz') || assetName.toLowerCase().endsWith('.tgz')) {
    let tar: Uint8Array
    try {
      tar = gunzipSync(bytes)
    } catch (error) {
      throw new Error(`gzip 解析失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const found = extractTarFile(tar, name => name === exeName || name.endsWith(`/${exeName}`))
    if (!found) throw new Error(`压缩包内缺少 ${exeName}`)
    return found
  }
  throw new Error(`不支持的发行包格式：${assetName}`)
}

/** 扫描 ustar 里的普通文件，返回第一个满足 matcher 的内容。 */
export function extractTarFile(tar: Uint8Array, matcher: (name: string) => boolean): Uint8Array | null {
  const decoder = new TextDecoder()
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512)
    const name = decoder.decode(header.subarray(0, 100)).replace(/\0.*$/s, '').trim()
    const sizeText = decoder.decode(header.subarray(124, 136)).replace(/\0.*$/s, '').trim()
    const size = Number.parseInt(sizeText || '0', 8) || 0
    const dataStart = offset + 512
    if (name && matcher(name)) {
      if (dataStart + size > tar.length) throw new Error('tar 数据截断')
      return new Uint8Array(tar.subarray(dataStart, dataStart + size))
    }
    if (!name && size === 0 && header.every(byte => byte === 0)) break
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  return null
}

/**
 * 解析 npm 包内 `checksums.txt`（每行 `<sha256>  <file>`），返回目标文件的哈希。
 */
export function parseChecksumsText(text: string, assetName: string): string {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const index = trimmed.search(/\s+/)
    if (index === -1) continue
    const hash = trimmed.slice(0, index).trim().toLowerCase()
    const name = trimmed.slice(index).trim().replace(/^\*/, '')
    if (name === assetName) {
      if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('官方校验清单中的哈希格式不合法')
      return hash
    }
  }
  throw new Error(`官方校验清单中未找到 ${assetName}`)
}
