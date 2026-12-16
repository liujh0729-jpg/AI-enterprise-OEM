/**
 * 本机运行时托管：通过宿主 `ctx.subprocess` 启动 / 停止 Ollama 与 ComfyUI。
 *
 * - Ollama / ComfyUI 是外部运行时，不是本插件的一部分；没装就跑不了，
 *   由环境监测如实报告缺失，而不是假装可用。
 * - 只托管明确的命令，不用 shell；子进程环境由 subprocess 服务统一清洗。
 * - 句柄按运行时名唯一保存，stop 幂等。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'

/** 可托管的运行时。 */
export type ManagedRuntime = 'ollama' | 'comfyui'

/** 启动请求：命令与参数由调用方明确给出，不猜测安装位置。 */
export interface StartRequest {
  readonly runtime: ManagedRuntime
  /** 可执行文件路径。 */
  readonly executable: string
  readonly args?: readonly string[]
  readonly cwd?: string
}

/** 托管结果。 */
export interface ManagedState {
  readonly runtime: ManagedRuntime
  readonly running: boolean
  readonly pid?: number
}

/** 一个运行时的托管记录。 */
interface Managed {
  handle: SubprocessHandle
}

/** 管理本插件的子进程生命周期；随插件 fiber 释放时全部终止。 */
export class RuntimeManager {
  private readonly processes = new Map<ManagedRuntime, Managed>()

  constructor(private readonly ctx: Context) {}

  /**
   * 启动一个运行时；已经运行时直接返回当前状态。
   * @param request - 可执行文件与参数。
   * @returns 启动后的状态。
   */
  async start(request: StartRequest): Promise<ManagedState> {
    const existing = this.processes.get(request.runtime)
    if (existing) return { runtime: request.runtime, running: true }
    const subprocess = this.ctx.get('subprocess')
    if (!subprocess || typeof subprocess.spawn !== 'function') throw new Error('宿主未提供 subprocess 服务，无法托管本机运行时')
    const handle = subprocess.spawn({
      argv: [request.executable, ...(request.args ?? [])],
      cwd: request.cwd ?? process.cwd(),
      stdio: { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' },
      graceMs: 5_000,
    })
    this.processes.set(request.runtime, { handle })
    // 进程自行退出时清掉记录，避免下一次 start 误判为仍在运行。
    void handle.done.catch(() => undefined).finally(() => {
      if (this.processes.get(request.runtime)?.handle === handle) this.processes.delete(request.runtime)
    })
    return { runtime: request.runtime, running: true }
  }

  /**
   * 停止一个运行时；未运行时为空操作。
   * @param runtime - 运行时名。
   */
  async stop(runtime: ManagedRuntime): Promise<ManagedState> {
    const managed = this.processes.get(runtime)
    if (!managed) return { runtime, running: false }
    this.processes.delete(runtime)
    managed.handle.terminate()
    await managed.handle.done.catch(() => undefined)
    return { runtime, running: false }
  }

  /** 当前受管运行时的状态快照。 */
  snapshot(): ManagedState[] {
    return (['ollama', 'comfyui'] as const).map((runtime) => ({ runtime, running: this.processes.has(runtime) }))
  }

  /** 停止全部运行时；插件释放时调用。 */
  async dispose(): Promise<void> {
    await Promise.all([...this.processes.keys()].map((runtime) => this.stop(runtime)))
  }
}
