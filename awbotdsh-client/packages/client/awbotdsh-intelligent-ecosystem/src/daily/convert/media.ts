/**
 * 音视频转换：把附件交给本机 ffmpeg 处理。桌面端有终端（宿主 shell 执行器）时可用；
 * 没有执行器或 ffmpeg 时返回可行动的错误，而不是静默失败。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/convert/media
 */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pluginRoot } from '../../settings.ts'
import type { ConvertOutput } from './types.ts'

/** 需要视频容器/编码的目标格式；其余按音频处理。 */
const VIDEO_TARGETS = new Set(['mp4', 'mkv', 'mov', 'webm', 'avi', 'wmv', 'flv', 'ts', 'mpeg', '3gp', 'gif'])

/** 目标格式对应的 MIME。 */
function mimeOf (ext: string): string {
  const map: Record<string, string> = {
    mp4: 'video/mp4', mkv: 'video/x-matroska', mov: 'video/quicktime', webm: 'video/webm',
    avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv', flv: 'video/x-flv', ts: 'video/mp2t',
    mpeg: 'video/mpeg', '3gp': 'video/3gpp', gif: 'image/gif',
    mp3: 'audio/mpeg', wav: 'audio/wav', aac: 'audio/aac', flac: 'audio/flac',
    ogg: 'audio/ogg', m4a: 'audio/mp4', opus: 'audio/opus', wma: 'audio/x-ms-wma', amr: 'audio/amr',
  }
  return map[ext] ?? 'application/octet-stream'
}

/** 是否媒体目标格式（视频或音频扩展名都在这里判定）。 */
export function isMediaTarget (ext: string): boolean {
  return VIDEO_TARGETS.has(ext) || ['mp3', 'wav', 'aac', 'flac', 'ogg', 'm4a', 'opus', 'wma', 'amr'].includes(ext)
}

/** ffmpeg 可执行文件：环境变量 AWBOT_FFMPEG 优先，否则取 PATH 里的 ffmpeg。 */
function ffmpegCommand (): string {
  return process.env.AWBOT_FFMPEG?.trim() || 'ffmpeg'
}

interface ShellExecutor {
  start(input: { command: string; cwd: string; env?: Record<string, string>; onData: (chunk: string) => void }): Promise<{ done?: Promise<unknown>; stop?(): void }>
}

/**
 * 转换一个媒体文件。
 * @param job - 文件名、源 / 目标扩展名与 base64 内容。
 * @param executor - 宿主的 shell 执行器；缺省时报告「需桌面客户端」。
 * @returns 一个输出文件。
 */
export async function convertMedia (
  job: { name: string; from: string; to: string; base64: string },
  executor: ShellExecutor | undefined,
): Promise<ConvertOutput> {
  if (!executor) throw new Error('音视频转换需要桌面客户端的终端能力；请在桌面端打开本页')
  const work = await mkdtemp(join(tmpdir(), 'awbot-convert-'))
  const input = join(work, `input.${job.from}`)
  const output = join(work, `output.${job.to}`)
  try {
    await writeFile(input, Buffer.from(job.base64, 'base64'))
    const video = VIDEO_TARGETS.has(job.to)
    const args = [
      '-y', '-hide_banner', '-loglevel', 'error', '-i', input,
      ...(video ? ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac'] : ['-vn']),
      output,
    ]
    const command = `${quote(ffmpegCommand())} ${args.map(quote).join(' ')}`
    let log = ''
    const handle = await executor.start({ command, cwd: work, onData: chunk => { log = (log + chunk).slice(-4000) } })
    if (handle.done) await handle.done
    const bytes = await readFile(output).catch(() => null)
    if (!bytes) throw new Error(`ffmpeg 未生成输出：${log.trim() || '请确认已安装 ffmpeg'}（数据目录 ${pluginRoot()}）`)
    return { name: `output.${job.to}`, mime: mimeOf(job.to), base64: bytes.toString('base64') }
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {})
  }
}

/** 没有执行器时的本机兜底：直接起 ffmpeg 子进程（仅桌面端有意义）。 */
export function localExecutor (): ShellExecutor {
  return {
    start: ({ command, cwd, onData }) => new Promise(resolve => {
      const child = spawn(command, { cwd, shell: true, windowsHide: true })
      child.stdout.on('data', chunk => onData(String(chunk)))
      child.stderr.on('data', chunk => onData(String(chunk)))
      const done = new Promise<void>(resolveDone => child.on('close', () => resolveDone()))
      resolve({ done })
    }),
  }
}

function quote (value: string): string {
  return /[\s"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value
}
