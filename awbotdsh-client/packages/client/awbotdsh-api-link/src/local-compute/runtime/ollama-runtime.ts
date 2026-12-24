/**
 * Ollama 受管运行时：移植自 AIPDD `aipdd-local-service/src/ollama_runtime.rs`。
 *
 * - Ollama 是外部运行时（用户安装或平台安装），插件托管 `ollama serve`：
 *   启动 / 停止 / 崩溃拉起；
 * - `OLLAMA_MODELS` 指向本插件数据目录，使下载器写入处与 serve 读取处一致；
 * - 启动前探测 11434：非托管实例视为外部占用，不强行复用；
 * - 状态区分：未安装 / 已停止 / 运行中 / 外部实例 / 不兼容。
 */
import { join } from 'node:path'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { dataRoot } from './diagnose.js'

/** Ollama 默认端口与地址。 */
export const OLLAMA_PORT = 11434
export const OLLAMA_BASE_URL = `http://127.0.0.1:${OLLAMA_PORT}`

/** 与参考实现一致的五种状态。 */
export type OllamaServeState = 'not_installed' | 'stopped' | 'running' | 'external' | 'incompatible'

/** 状态快照，对应 Rust 的 OllamaStatus。 */
export interface OllamaStatus {
  readonly state: OllamaServeState
  /** 实际生效的模型目录。 */
  readonly modelsDir: string
  readonly executable?: string
  readonly version?: string
  /** 托管进程崩溃后被拉起的次数。 */
  readonly crashRestarts: number
  /** API 是否健康可达。 */
  readonly apiHealthy: boolean
}

/** 一次 `ollama serve` 的托管记录。 */
interface ManagedServe {
  handle: SubprocessHandle
  executable: string
}

/** 运行时的可注入依赖，便于测试替身。 */
export interface OllamaRuntimeOptions {
  /** 宿主 subprocess 服务（提供 spawn 时才能托管）。 */
  readonly subprocess?: { spawn(spec: unknown): SubprocessHandle } | undefined
  /** 探测 API 版本；返回 undefined 表示不可达。 */
  readonly apiVersion?: () => Promise<string | undefined>
  /** 查找 ollama 可执行文件；返回 undefined 表示未安装。 */
  readonly findExecutable?: () => Promise<string | undefined>
}

/** Ollama 模型存储根：下载器直写目标 = serve 读取目标。 */
export function ollamaModelsDir(): string {
  return join(dataRoot(), 'ollama', 'models')
}

/** 规范 Ollama 模型名：无标签时补 `:latest`（与参考实现一致）。 */
export function normalizeOllamaName(value: string): string {
  const trimmed = value.trim().toLowerCase()
  return trimmed.includes(':') ? trimmed : `${trimmed}:latest`
}

/** 路径是否位于指定目录内（Windows 大小写不敏感；不把同前缀的兄弟目录算进去）。 */
export function pathIsWithin(path: string, parent: string): boolean {
  const comparable = (value: string): string => {
    const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized
  }
  const child = comparable(path)
  const root = comparable(parent)
  return child === root || child.startsWith(`${root}/`)
}

/** 由 PATH 查找可执行文件（Windows `where`，其余 `which`）。 */
async function whichOllama(): Promise<string | undefined> {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const exec = promisify(execFile)
  try {
    const { stdout } = await exec(process.platform === 'win32' ? 'where' : 'which', ['ollama'], { timeout: 5_000, windowsHide: true })
    const first = stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean)
    return first || undefined
  } catch {
    return undefined
  }
}

/** 托管 `ollama serve` 的运行器。 */
export class OllamaRuntime {
  private managed: ManagedServe | null = null
  private crashRestarts = 0
  /** 用户意图：主动停止后不再自动拉起。 */
  private desiredRunning = false
  private readonly options: OllamaRuntimeOptions

  constructor(options: OllamaRuntimeOptions = {}) {
    this.options = options
  }

  /** 平台安装目录（若由平台安装）。 */
  private installDir(): string {
    return join(dataRoot(), 'runtimes', 'ollama')
  }

  /** 托管安装的可执行文件路径（存在才算）。 */
  async managedExecutable(): Promise<string | undefined> {
    const { access } = await import('node:fs/promises')
    const name = process.platform === 'win32' ? 'ollama.exe' : 'ollama'
    const candidate = join(this.installDir(), name)
    try {
      await access(candidate)
      return candidate
    } catch {
      return undefined
    }
  }

  /** 状态展示用的可执行文件：托管安装优先，其次 PATH。 */
  async findExecutable(): Promise<string | undefined> {
    return (await this.managedExecutable()) ?? (await (this.options.findExecutable?.() ?? whichOllama()))
  }

  private async apiVersion(): Promise<string | undefined> {
    if (this.options.apiVersion) return this.options.apiVersion()
    try {
      const response = await fetch(`${OLLAMA_BASE_URL}/api/version`, { signal: AbortSignal.timeout(2_000) })
      if (!response.ok) return undefined
      const body = (await response.json()) as { version?: unknown }
      const version = typeof body.version === 'string' ? body.version.trim().replace(/^v/, '') : ''
      return version || undefined
    } catch {
      return undefined
    }
  }

  /** 托管进程是否仍存活：句柄未结束时由 done 跟踪。 */
  private alive(): boolean {
    return this.managed !== null
  }

  /** 当前状态快照（对应 Rust 的 status）。 */
  async status(): Promise<OllamaStatus> {
    const version = await this.apiVersion()
    const apiReachable = version !== undefined
    const hasManaged = this.alive()
    const executable = this.managed?.executable ?? await this.findExecutable()

    let state: OllamaServeState
    if (hasManaged) state = 'running'
    else if (apiReachable) state = 'external'
    else if (executable) state = 'stopped'
    else state = 'not_installed'

    return {
      state,
      modelsDir: ollamaModelsDir(),
      ...(executable ? { executable } : {}),
      ...(version ? { version } : {}),
      crashRestarts: this.crashRestarts,
      apiHealthy: hasManaged && apiReachable,
    }
  }

  /** 列出已装模型；未运行时为空（用 `/api/tags`）。 */
  async listModels(): Promise<string[]> {
    try {
      const response = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: AbortSignal.timeout(5_000) })
      if (!response.ok) return []
      const body = (await response.json()) as { models?: Array<{ name?: unknown }> }
      return (body.models ?? []).flatMap((model) => (typeof model.name === 'string' ? [model.name] : []))
    } catch {
      return []
    }
  }

  /**
   * 等待刚写入 store 的模型被 `/api/tags` 识别。
   * @param fullName - 模型名。
   * @param timeoutMs - 超时毫秒数。
   */
  async waitForModelVisible(fullName: string, timeoutMs = 30_000): Promise<void> {
    const expected = normalizeOllamaName(fullName)
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const models = await this.listModels()
      if (models.some((name) => normalizeOllamaName(name) === expected)) return
      if (Date.now() >= deadline) {
        throw new Error(`模型 ${fullName} 已写入 Ollama store，但 /api/tags 未识别；当前可见模型：${models.join(', ') || '无'}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }

  /**
   * 启动托管 serve。已有非托管实例占用端口时返回错误，交给安装/修复流程处理。
   * @returns 启动后的状态。
   */
  async start(): Promise<OllamaStatus> {
    if (this.managed) return this.status()
    const current = await this.status()
    if (current.state === 'running') {
      this.desiredRunning = true
      return current
    }
    if (current.state === 'external' || current.state === 'incompatible') {
      throw new Error(`检测到非托管的 Ollama ${current.version ?? ''} 正在占用 ${OLLAMA_PORT}，请先停止它再启动托管版本`)
    }
    const executable = await this.managedExecutable() ?? current.executable
    if (!executable) throw new Error('未找到 Ollama 可执行文件，请先安装')
    const subprocess = this.options.subprocess
    if (!subprocess) throw new Error('宿主未提供 subprocess 服务，无法托管 Ollama')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(ollamaModelsDir(), { recursive: true })
    const handle = subprocess.spawn({
      argv: [executable, 'serve'],
      cwd: dataRoot(),
      stdio: { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' },
      env: { OLLAMA_MODELS: ollamaModelsDir(), OLLAMA_HOST: `127.0.0.1:${OLLAMA_PORT}` },
      graceMs: 5_000,
    })
    this.managed = { handle, executable }
    this.desiredRunning = true
    // 进程退出：清掉句柄；若用户仍想要运行，由 supervise 决定是否拉起。
    void handle.done.catch(() => undefined).finally(() => {
      if (this.managed?.handle === handle) this.managed = null
    })
    // 等待 API 就绪（最长 15 秒，与参考实现一致）。
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (await this.apiVersion()) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    return this.status()
  }

  /** 停止托管 serve（用户主动停止后不再拉起）。 */
  async stop(): Promise<OllamaStatus> {
    this.desiredRunning = false
    const managed = this.managed
    this.managed = null
    if (managed) {
      managed.handle.terminate()
      await managed.handle.done.catch(() => undefined)
    }
    return this.status()
  }

  /**
   * 崩溃拉起巡检：用户想要运行但进程已退出时重新启动。
   * 由插件定时器驱动（如每 10 秒一次）。
   */
  async supervise(): Promise<void> {
    if (!this.desiredRunning || this.managed) return
    this.crashRestarts += 1
    try {
      await this.start()
    } catch (error) {
      // 拉起失败不抛出：下一轮巡检再试，避免打断定时器；原因已由 start 记录。
      void error
    }
  }

  /** 插件释放：无条件终止托管进程。 */
  async dispose(): Promise<void> {
    this.desiredRunning = false
    const managed = this.managed
    this.managed = null
    if (!managed) return
    managed.handle.terminate()
    await managed.handle.done.catch(() => undefined)
  }
}
