/**
 * 闭源证据签名 sidecar 的客户端：负责二进制完整性校验、进程启停与 IPC。
 *
 * 安全边界：
 * - 启动前先流式计算可执行文件的 SHA-256，与期望值不符时拒绝启动。
 * - IPC 只走回环 HTTP：127.0.0.1 上随机端口，每次启动生成随机 bearer token，
 *   token 只经 stdin 交给子进程，不进命令行、环境变量或日志。
 * - `signEvidence` 只传平台任务凭证与目录路径；指标、耗时、文件内容都由 sidecar
 *   自己读盘、自己计算、自己签名，插件这一侧不参与。
 *
 * 不负责：网络访问、日志解析、指标计算（那是 sidecar 的事）。
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import type { Readable, Writable } from 'node:stream'
import { parseEvidence, type SignedEvidence, type TaskCredential } from '../session/evidence.js'

/** 通过环境变量传给 sidecar 的数据目录键名（设备私钥存放处）。 */
export const SIDECAR_DATA_DIR_ENV = 'AWBOTDSH_SIDECAR_DATA_DIR'

/** 以 Node 脚本形式发布的 sidecar 扩展名：这类产物用当前 Node 可执行文件启动。 */
const SIDECAR_SCRIPT_EXTENSION = /\.(?:mjs|cjs|js)$/i

/** 启动所需的配置：可执行文件与期望摘要。 */
export interface SidecarConfig {
  /** sidecar 可执行文件路径（原生二进制或 Node 脚本）。 */
  readonly executable: string
  /** 期望的二进制 SHA-256（64 位十六进制，大小写不敏感）。 */
  readonly sha256: string
  /** sidecar 数据目录（经环境变量传给子进程）；未提供时由 sidecar 自行回退。 */
  readonly dataDir?: string
  /** 启动超时（毫秒），默认 20 秒。 */
  readonly startupTimeoutMs?: number
  /** 单次 IPC 超时（毫秒），默认 60 秒。 */
  readonly ipcTimeoutMs?: number
}

/** 一个已启动的 sidecar 代理。 */
export interface SidecarProxy {
  /** 子进程 pid（未启动时为 undefined）。 */
  readonly pid: number | undefined
  /** 是否已启动并完成握手。 */
  readonly running: boolean
  /** 启动后获取的设备公钥（dev_pub）。 */
  devicePublicKey(): Promise<string>
  /** 请求 sidecar 对一次任务证据签名（只传路径与凭证）。 */
  signEvidence(request: { credential: TaskCredential; logDir: string; outputDir: string }): Promise<SignedEvidence>
  /** 停止子进程并清理 IPC。 */
  stop(): Promise<void>
  /** 停止并释放全部资源；之后不可再用。 */
  dispose(): Promise<void>
}

/** 子进程的最小接口：由宿主 subprocess 服务或测试替身提供。 */
export interface SidecarSpawn {
  (spec: {
    readonly argv: readonly string[]
    readonly cwd: string
    readonly stdio: { readonly stdin: 'pipe'; readonly stdout: 'pipe'; readonly stderr: 'pipe' }
    readonly graceMs: number
    readonly env?: Readonly<Record<string, string>>
  }): SidecarChild
}

/** 子进程句柄的最小接口。 */
export interface SidecarChild {
  readonly pid?: number
  readonly stdin: Writable | undefined
  readonly stdout: Readable | undefined
  readonly stderr: Readable | undefined
  readonly done: Promise<{ exitCode: number | null; signal: string | null }>
  terminate(): void
}

/** sidecar 就绪时在 stdout 上打印的一行握手信息。 */
interface HandshakeLine {
  readonly port: number
  readonly token?: string
}

/** 解析 sidecar 的握手行：`{ "port": 12345 }`，token 由插件生成。 */
export function parseHandshake(line: string): HandshakeLine | null {
  try {
    const parsed: unknown = JSON.parse(line)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const row = parsed as Record<string, unknown>
    const port = typeof row.port === 'number' ? row.port : Number(row.port)
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
    return { port }
  } catch {
    return null
  }
}

/**
 * 流式计算文件 SHA-256。
 * @param path - 文件路径。
 * @returns 64 位十六进制摘要（小写）。
 */
export async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) hash.update(chunk)
  return hash.digest('hex')
}

/**
 * 校验 sidecar 二进制：存在、是普通文件、摘要与期望值一致。
 * @param config - 可执行文件与期望摘要。
 * @returns 实际摘要。
 */
export async function verifySidecarBinary(config: Pick<SidecarConfig, 'executable' | 'sha256'>): Promise<string> {
  if (!config.executable.trim()) throw new Error('未配置 sidecar 可执行文件路径')
  const expected = config.sha256.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error('未配置有效的 sidecar SHA-256（需要 64 位十六进制）')
  const info = await stat(config.executable)
  if (!info.isFile()) throw new Error('sidecar 路径不是普通文件')
  const actual = await fileSha256(config.executable)
  if (actual !== expected) throw new Error(`sidecar 二进制完整性校验失败：期望 ${expected.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…`)
  return actual
}

/** 默认启动与 IPC 超时。 */
const DEFAULT_STARTUP_TIMEOUT_MS = 20_000
const DEFAULT_IPC_TIMEOUT_MS = 60_000

/**
 * 组装 sidecar 启动 argv：Node 脚本用当前 Node 可执行文件拉起（跨平台，不依赖可执行位），
 * 原生二进制仍直接作为 argv[0]。token 永远只经 stdin 传递，不出现在 argv 里。
 * @param executable - 已通过完整性校验的 sidecar 路径。
 * @returns 传给子进程的启动参数数组。
 */
export function resolveSidecarArgv(executable: string): readonly string[] {
  return SIDECAR_SCRIPT_EXTENSION.test(executable) ? [process.execPath, executable] : [executable]
}

/** 握手等待多久读一行 stdout。 */
function readLine(stream: Readable, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => { cleanup(); reject(new Error('sidecar 启动超时：未收到握手行')) }, timeoutMs)
    const onData = (chunk: Buffer | string): void => {
      buffer += chunk.toString()
      const index = buffer.indexOf('\n')
      if (index < 0) return
      const line = buffer.slice(0, index)
      cleanup()
      resolve(line)
    }
    const onError = (error: Error): void => { cleanup(); reject(error) }
    const onEnd = (): void => { cleanup(); reject(new Error('sidecar 在握手前退出')) }
    function cleanup(): void {
      clearTimeout(timer)
      stream.off('data', onData)
      stream.off('error', onError)
      stream.off('end', onEnd)
    }
    stream.on('data', onData)
    stream.on('error', onError)
    stream.on('end', onEnd)
  })
}

/** 带超时的 JSON 请求；失败统一转成可诊断错误。 */
async function postJson(base: string, token: string, path: string, body: unknown, timeoutMs: number): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw new Error(`sidecar IPC 超时（${path}）`)
    throw new Error(`sidecar IPC 失败（${path}）：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw new Error(`sidecar IPC 返回 HTTP ${response.status}（${path}）`)
  return response.json()
}

/**
 * 启动 sidecar：先校验二进制，再拉起进程、完成握手。
 * @param config - 可执行文件、期望摘要与超时。
 * @param spawn - 拉起子进程的函数（宿主 subprocess 或测试替身）。
 * @returns 已握手的代理；任何一步失败都会终止子进程并抛错。
 */
export async function startSidecar(config: SidecarConfig, spawn: SidecarSpawn): Promise<SidecarProxy> {
  await verifySidecarBinary(config)
  const token = randomBytes(32).toString('base64url')
  // 写盘数据目录显式传入；Node 脚本在 Electron 打包后经 process.execPath（AWBotDSH.exe）
  // 运行时必须带 ELECTRON_RUN_AS_NODE=1，否则会再次启动客户端而不是运行脚本。
  const env: Record<string, string> = {}
  if (SIDECAR_SCRIPT_EXTENSION.test(config.executable)) env.ELECTRON_RUN_AS_NODE = '1'
  if (config.dataDir) env[SIDECAR_DATA_DIR_ENV] = config.dataDir
  const child = spawn({
    argv: resolveSidecarArgv(config.executable),
    cwd: process.cwd(),
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    graceMs: 3_000,
    ...(Object.keys(env).length ? { env } : {}),
  })
  const startupTimeoutMs = config.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS
  const ipcTimeoutMs = config.ipcTimeoutMs ?? DEFAULT_IPC_TIMEOUT_MS
  let exited = false
  void child.done.finally(() => { exited = true }).catch(() => undefined)
  try {
    if (!child.stdin || !child.stdout) throw new Error('sidecar 子进程缺少 stdin/stdout 管道')
    // token 只经 stdin 传入：不出现在命令行与环境变量里。
    child.stdin.write(`${JSON.stringify({ token })}\n`)
    const handshake = parseHandshake(await readLine(child.stdout, startupTimeoutMs))
    if (!handshake) throw new Error('sidecar 握手行无效')
    const base = `http://127.0.0.1:${handshake.port}`
    let publicKey: string | null = null
    let stopped = false
    const stop = async (): Promise<void> => {
      if (stopped) return
      stopped = true
      child.terminate()
      await child.done.catch(() => undefined)
    }
    /** 停止后（或子进程已退出）代理一律不可用。 */
    const unavailable = (): Error => {
      if (stopped || exited) return new Error('sidecar 未运行')
      return new Error('sidecar 状态异常')
    }
    return {
      get pid() { return child.pid },
      get running() { return !stopped && !exited },
      async devicePublicKey(): Promise<string> {
        // 每次先判可用：停止后再问不得命中缓存。
        if (stopped || exited) throw unavailable()
        if (publicKey) return publicKey
        const body = await postJson(base, token, '/device', {}, ipcTimeoutMs) as { publicKey?: unknown }
        const key = typeof body.publicKey === 'string' ? body.publicKey.trim() : ''
        if (!key) throw new Error('sidecar 未返回设备公钥')
        publicKey = key
        return key
      },
      async signEvidence(request): Promise<SignedEvidence> {
        if (stopped || exited) throw unavailable()
        // 入参只有凭证与路径：指标、耗时、文件内容都由 sidecar 自行读盘得到。
        const body = await postJson(base, token, '/sign', {
          credential: { assignmentId: request.credential.assignmentId, taskNonce: request.credential.taskNonce, inputHash: request.credential.inputHash },
          logDir: request.logDir,
          outputDir: request.outputDir,
        }, ipcTimeoutMs)
        const evidence = parseEvidence(body)
        if (!evidence) throw new Error('sidecar 返回的证据不合法')
        return evidence
      },
      stop,
      async dispose(): Promise<void> {
        await stop()
      },
    }
  } catch (error) {
    child.terminate()
    await child.done.catch(() => undefined)
    throw error
  }
}
