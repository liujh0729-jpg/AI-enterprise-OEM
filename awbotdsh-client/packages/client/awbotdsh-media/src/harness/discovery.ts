/**
 * 能力发现：这台机器上装了哪些可被 agent 操作的桌面软件，缺的怎么装。
 *
 * 每个应用声明自己的「探测方式」（可执行文件名、或一个 HTTP 端口），发现过程
 * 不联网、不打开 GUI、不打印任何凭据值。结果供工具与界面共用：
 * `available` 可直接接适配器，`missing` 带可操作的安装建议。
 *
 * @module harness/discovery
 */
import { runProcess } from '../reverse/process.js'

/** 一个可被 harness 操作的应用声明。 */
export interface AppDescriptor {
  /** 稳定 id（工具命名空间用），小写连字符。 */
  readonly id: string
  /** 显示名。 */
  readonly title: string
  /** 一句话说明它能做什么。 */
  readonly summary: string
  /** 可执行文件名（PATH 探测）；与 `http` 二选一。 */
  readonly executable?: string
  /** 本地服务探测（如 ComfyUI 的 http://127.0.0.1:8188）。 */
  readonly http?: { readonly origin: string; readonly path: string }
  /** 缺失时的安装建议。 */
  readonly installHint: string
  /** 适用的业务分组。 */
  readonly group: 'creation' | 'editing' | 'office' | 'development'
}

/** 探测结果。 */
export interface AppProbe {
  readonly id: string
  readonly available: boolean
  /** 可执行文件版本行或服务的响应摘要（有界）。 */
  readonly detail?: string
  /** 不可用原因。 */
  readonly reason?: string
}

/** 探测选项：测试可注入进程执行与 HTTP 请求。 */
export interface DiscoveryOptions {
  readonly run?: typeof runProcess
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>
  readonly timeoutMs?: number
}

/** 探测一个可执行文件：`<exe> --version`，失败再试 `-version`、`-v`。 */
async function probeExecutable (descriptor: AppDescriptor, run: typeof runProcess, timeoutMs: number): Promise<AppProbe> {
  const executable = descriptor.executable as string
  for (const flag of ['--version', '-version', '-v']) {
    try {
      const result = await run(executable, [flag], { timeoutMs })
      if (result.code === 0) {
        const line = (result.stdout || result.stderr).trim().split(/\r?\n/)[0] ?? ''
        return { id: descriptor.id, available: true, ...line === '' ? {} : { detail: line.slice(0, 120) } }
      }
    } catch (error) {
      // ENOENT：这个可执行文件不存在，换下一个探测方式没有意义。
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes('未找到') || message.includes('ENOENT')) break
    }
  }
  return { id: descriptor.id, available: false, reason: `未找到 ${executable}`, }
}

/** 探测一个本地 HTTP 服务。 */
async function probeHttp (descriptor: AppDescriptor, fetchImpl: (url: string, init: RequestInit) => Promise<Response>, timeoutMs: number): Promise<AppProbe> {
  const target = descriptor.http as { origin: string; path: string }
  try {
    const response = await fetchImpl(`${target.origin.replace(/\/+$/, '')}${target.path}`, { signal: AbortSignal.timeout(timeoutMs) })
    // 服务在场即可：部分接口对未认证请求返回 4xx，那仍说明服务在运行。
    return { id: descriptor.id, available: true, detail: `HTTP ${String(response.status)} ${target.origin}` }
  } catch {
    return { id: descriptor.id, available: false, reason: `服务未运行：${target.origin}` }
  }
}

/**
 * 探测一组应用。
 * @param descriptors - 应用声明。
 * @param options - 注入的进程执行、HTTP 与超时。
 * @returns 每个应用的可用状态。
 */
export async function discoverApps (descriptors: readonly AppDescriptor[], options: DiscoveryOptions = {}): Promise<AppProbe[]> {
  const run = options.run ?? runProcess
  const fetchImpl = options.fetch ?? ((url: string, init: RequestInit) => fetch(url, init))
  const timeoutMs = options.timeoutMs ?? 8_000
  return await Promise.all(descriptors.map(async (descriptor) => {
    if (descriptor.http !== undefined) return await probeHttp(descriptor, fetchImpl, timeoutMs)
    if (descriptor.executable !== undefined) return await probeExecutable(descriptor, run, timeoutMs)
    return { id: descriptor.id, available: false, reason: '没有声明探测方式' }
  }))
}

/**
 * 渲染发现结果为人读文本：可用的一行一条，缺失的附安装建议。
 * @param descriptors - 应用声明（用于取出标题与安装建议）。
 * @param probes - 探测结果。
 */
export function formatDiscovery (descriptors: readonly AppDescriptor[], probes: readonly AppProbe[]): string {
  const byId = new Map(descriptors.map(descriptor => [descriptor.id, descriptor]))
  const lines = probes.map((probe) => {
    const descriptor = byId.get(probe.id)
    const title = descriptor?.title ?? probe.id
    return probe.available
      ? `- ${title}：可用${probe.detail === undefined ? '' : `（${probe.detail}）`}`
      : `- ${title}：不可用（${probe.reason ?? '未知原因'}）${descriptor === undefined ? '' : `；安装：${descriptor.installHint}`}`
  })
  const ready = probes.filter(probe => probe.available).length
  return [`可被 Agent 操作的软件：${String(ready)}/${String(probes.length)}`, ...lines].join('\n')
}
