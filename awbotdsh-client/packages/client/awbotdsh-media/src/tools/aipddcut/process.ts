import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'

/** ffmpeg 可执行文件：`FFMPEG_PATH` 优先，否则用 PATH 里的命令名。 */
export function ffmpegCommand(): string {
  return (process.env.FFMPEG_PATH ?? '').trim() || 'ffmpeg'
}

/** 找不到 ffmpeg / ffprobe 时的统一提示（与仓库其它工具同一口径）。 */
export const FFMPEG_MISSING_MESSAGE = '未找到 ffmpeg：请到「应用设置 → 环境监测」一键安装 FFmpeg，或在创作设置里填写 FFmpeg 路径后重启客户端'

/** ffprobe 可执行文件：优先与已配置的 ffmpeg 同目录，否则用 PATH 里的 ffprobe。 */
export function ffprobeCommand(): string {
  const ffmpegPath = ffmpegCommand()
  if (ffmpegPath === 'ffmpeg') return 'ffprobe'
  const dir = dirname(ffmpegPath)
  return join(dir, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')
}

/** 运行一个子进程并收集输出；超时或取消时杀掉子进程并拒绝。 */
export function runProcess(
  command: string,
  args: string[],
  signal: AbortSignal,
  timeoutMs: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolveProcess, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${command} 超时`)) }, timeoutMs)
    const abort = () => { child.kill(); reject(new Error('操作已取消')) }
    signal.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => { stdout = (stdout + chunk.toString()).slice(-4000) })
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000) })
    child.on('error', (error) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      resolveProcess({ code: code ?? -1, stdout, stderr })
    })
  })
}

/** 本机是否有可用的 ffmpeg；探测失败按没有处理。 */
export async function hasFfmpeg(signal: AbortSignal): Promise<boolean> {
  try {
    return (await runProcess(ffmpegCommand(), ['-version'], signal, 10_000)).code === 0
  } catch {
    return false
  }
}
