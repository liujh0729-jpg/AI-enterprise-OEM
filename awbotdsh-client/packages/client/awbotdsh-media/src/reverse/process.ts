/**
 * 视频逆向的进程封装：ffmpeg / ffprobe 的唯一调用入口。
 *
 * 与工具箱的 runProcess 同一模式（spawn、超时、取消、可读的缺失提示），
 * 但由调用方显式传入取消信号与超时，便于单元测试。输出一律按 UTF-8 解码，
 * 不依赖控制台代码页。
 */
import { spawn } from 'node:child_process'

/** 一次进程执行的结果。 */
export interface ProcessResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** 执行参数。 */
export interface ProcessOptions {
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
  /** 写进 stdin 的内容（例如 ffmpeg 的 `-` 输入）。 */
  readonly input?: string
}

/** 可执行文件缺失时的统一提示。 */
function missingMessage (command: string): string {
  return command.startsWith('ff')
    ? `未找到 ${command}：请到「应用设置 → 环境监测」一键安装 FFmpeg（含 ffmpeg 与 ffprobe），或在创作设置里填写 FFmpeg 路径后重启客户端`
    : `未找到 ${command}`
}

/**
 * 运行一个子进程并收集输出。
 * @param command - 可执行文件名。
 * @param args - 参数数组（不经 shell，无注入面）。
 * @param options - 取消信号、超时与 stdin。
 * @returns 退出码与输出；超时或取消时拒绝。
 */
export function runProcess (command: string, args: readonly string[], options: ProcessOptions = {}): Promise<ProcessResult> {
  const { signal, timeoutMs = 10 * 60_000, input } = options
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('任务已取消'))
      return
    }
    const child = spawn(command, [...args], { windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`${command} 执行超时（${Math.round(timeoutMs / 1000)} 秒）`))
    }, timeoutMs)
    const abort = (): void => {
      child.kill('SIGKILL')
      reject(signal?.reason instanceof Error ? signal.reason : new Error('任务已取消'))
    }
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.once('error', (error) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { reject(new Error(missingMessage(command))); return }
      reject(new Error(`${command} 启动失败：${error.message}`))
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      resolve({ code: code ?? 1, stdout, stderr })
    })
    if (input !== undefined) child.stdin?.end(input)
  })
}

/**
 * 运行 ffprobe 并解析 JSON。
 * @param file - 媒体文件。
 * @param args - ffprobe 参数（不含 `-of json`）。
 * @param options - 取消与超时。
 * @returns 解析后的 JSON 对象。
 */
export async function ffprobeJson<T> (file: string, args: readonly string[], options: ProcessOptions = {}): Promise<T> {
  const result = await runProcess('ffprobe', ['-v', 'error', ...args, '-of', 'json', file], options)
  if (result.code !== 0) throw new Error(`ffprobe 失败：${result.stderr.trim().slice(-400)}`)
  return JSON.parse(result.stdout) as T
}

/**
 * 运行 ffmpeg，非零退出即失败。
 * @param args - ffmpeg 参数。
 * @param options - 取消、超时与 stdin。
 */
export async function ffmpeg (args: readonly string[], options: ProcessOptions = {}): Promise<ProcessResult> {
  const result = await runProcess('ffmpeg', ['-hide_banner', '-nostdin', ...args], options)
  if (result.code !== 0) throw new Error(`ffmpeg 失败：${(result.stderr || result.stdout).trim().slice(-600)}`)
  return result
}
