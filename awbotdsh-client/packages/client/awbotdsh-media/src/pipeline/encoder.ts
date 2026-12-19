/**
 * H.264 编码器选择：能用硬件编码时用硬件（NVENC / QSV / AMF / VideoToolbox），否则 libx264。
 *
 * 逻辑移植自 AutoClip（MIT）：https://github.com/zhouxiaoka/autoclip
 * 每个候选编码器先用一次 0.2 秒的合成黑帧试编码验证；真实编码失败时把它标记为
 * broken 并回退软件编码。探测结果按主机指纹（平台、架构、ffmpeg 路径与大小/mtime）
 * 缓存到 JSON，避免每次启动都重试。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { arch, platform, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/** 软件编码器。 */
export const SOFTWARE_ENCODER = 'libx264'

/** 执行一次 ffmpeg 的注入函数；返回退出码，便于单测替换。 */
export type EncoderRunner = (args: string[]) => Promise<{ code: number }> | { code: number }

/** 探测结果：选中的编码器、来源与已确认不可用的编码器。 */
export interface EncoderProbeResult {
  readonly encoder: string
  readonly source: 'cache' | 'probed' | 'env_override'
  readonly broken: readonly string[]
}

/** 探测参数；全部可选，默认值面向真实运行。 */
export interface EncoderProbeOptions {
  /** 执行 ffmpeg 的函数；不传时在内部用 child_process 启动 ffmpegPath。 */
  readonly run?: EncoderRunner
  /** ffmpeg 可执行文件路径；只用于主机指纹与默认 runner。 */
  readonly ffmpegPath?: string
  /** 探测缓存文件；默认放在系统临时目录下。 */
  readonly cacheFile?: string
  /** 忽略缓存重新探测。 */
  readonly force?: boolean
}

interface ProbeCache {
  readonly fingerprint: Record<string, unknown>
  readonly encoder: string
  readonly broken: readonly string[]
}

let chosen: string | null = null
const broken = new Set<string>()

/** 环境变量强制软件编码时返回 true。 */
function forcedSoftware(): boolean {
  const value = (process.env.AWBOTDSH_VIDEO_ENCODER ?? '').trim().toLowerCase()
  return value === 'x264' || value === 'libx264' || value === 'software'
}

/** 平台候选编码器：macOS 用 VideoToolbox，其余依次 NVENC、QSV、AMF。 */
function candidates(): string[] {
  if (platform() === 'darwin') return ['h264_videotoolbox']
  return ['h264_nvenc', 'h264_qsv', 'h264_amf']
}

/** 默认缓存路径：系统临时目录下的 encoders/probe-cache.json。 */
function defaultCacheFile(): string {
  return join(tmpdir(), 'awbotdsh-media', 'encoders', 'probe-cache.json')
}

/** 主机指纹：缓存只在同一台机器、同一个 ffmpeg 上复用。 */
function fingerprint(ffmpegPath: string, candidatesList: readonly string[]): Record<string, unknown> {
  let statSig = ''
  try {
    const stat = statSync(ffmpegPath)
    statSig = `${stat.size}:${Math.floor(stat.mtimeMs)}`
  } catch {
    statSig = ''
  }
  return { platform: platform(), machine: arch(), ffmpeg: ffmpegPath, ffmpegStat: statSig, candidates: [...candidatesList] }
}

function readCache(cacheFile: string, fp: Record<string, unknown>): ProbeCache | null {
  if (!existsSync(cacheFile)) return null
  try {
    const parsed = JSON.parse(readFileSync(cacheFile, 'utf8')) as Partial<ProbeCache>
    if (parsed.fingerprint === undefined || JSON.stringify(parsed.fingerprint) !== JSON.stringify(fp)) return null
    const encoder = typeof parsed.encoder === 'string' ? parsed.encoder : ''
    if (!encoder) return null
    return { fingerprint: fp, encoder, broken: Array.isArray(parsed.broken) ? parsed.broken.filter((b): b is string => typeof b === 'string') : [] }
  } catch {
    return null
  }
}

function writeCache(cacheFile: string, fp: Record<string, unknown>, encoder: string, brokenList: ReadonlySet<string>): void {
  const temporary = `${cacheFile}.${process.pid}.${Date.now()}.tmp`
  try {
    mkdirSync(dirname(cacheFile), { recursive: true })
    const payload: ProbeCache = { fingerprint: fp, encoder, broken: [...brokenList].sort() }
    writeFileSync(temporary, JSON.stringify(payload), 'utf8')
    renameSync(temporary, cacheFile)
  } catch {
    // 缓存写入失败只影响下次启动的探测耗时，不影响本次编码。
  } finally {
    try {
      if (existsSync(temporary)) unlinkSync(temporary)
    } catch {
      // 临时文件清理失败可忽略。
    }
  }
}

/** 某编码器在该尺寸下的视频参数。 */
function encoderArgs(name: string, width: number, height: number, fps: number): string[] {
  const rate = bitrate(width, height, fps)
  const vbr = ['-b:v', String(rate), '-maxrate', String(Math.round(rate * 1.5)), '-bufsize', String(rate * 2)]
  if (name === 'h264_videotoolbox') return ['-c:v', name, ...vbr, '-profile:v', 'high', '-pix_fmt', 'yuv420p']
  if (name === 'h264_nvenc') return ['-c:v', name, '-preset', 'p4', '-rc', 'vbr', '-cq', '21', ...vbr, '-pix_fmt', 'yuv420p']
  if (name === 'h264_qsv') return ['-c:v', name, '-preset', 'medium', '-global_quality', '21', ...vbr, '-pix_fmt', 'nv12']
  if (name === 'h264_amf') return ['-c:v', name, '-quality', 'balanced', '-rc', 'vbr_peak', ...vbr, '-pix_fmt', 'yuv420p']
  return ['-c:v', SOFTWARE_ENCODER, '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p']
}

/** 码率：约 0.13 bit/像素/帧，对齐 libx264 crf 20；下限 1.5 Mbps。 */
function bitrate(width: number, height: number, fps: number): number {
  const effectiveFps = Number.isFinite(fps) && fps > 0 ? Math.round(fps) : 30
  return Math.max(1_500_000, Math.round(width * height * effectiveFps * 0.13))
}

/**
 * 把探测出的编码器换成一次编码的视频参数；未知编码器回落软件参数。
 * @param width - 输出宽。
 * @param height - 输出高。
 * @param encoder - 探测选中的编码器。
 * @param fps - 输出帧率，默认 30。
 * @returns 传给 ffmpeg 的 `-c:v` 参数组。
 */
export function h264Args(width: number, height: number, encoder: string, fps = 30): string[] {
  return encoderArgs(encoder, width, height, fps)
}

/** 默认 runner：真实启动 ffmpeg，仅关心退出码。 */
async function defaultRun(ffmpegPath: string): Promise<EncoderRunner> {
  const { spawn } = await import('node:child_process')
  return args => new Promise((resolve) => {
    const child = spawn(ffmpegPath, args, { windowsHide: true, stdio: 'ignore' })
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve({ code: 1 }) }, 6000)
    child.once('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1 }) })
    child.once('error', () => { clearTimeout(timer); resolve({ code: 1 }) })
  })
}

/** 试编码 0.2 秒黑帧，判断该编码器在这台机器上是否可用。 */
async function works(run: EncoderRunner, name: string): Promise<boolean> {
  const result = await run(['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x568:r=30:d=0.2', ...encoderArgs(name, 320, 568, 30), '-f', 'null', '-'])
  return result.code === 0
}

/** 硬件编码器的环境监测结果。 */
export interface EncoderAvailability {
  readonly available: boolean
  /** 给用户看的简短状态（中文）。 */
  readonly detail: string
  /** 实际可用的编码器；都不可用时是软件编码器。 */
  readonly encoder: string
}

/**
 * 探测本机硬件编码器，供「环境监测」展示。
 * 只做一次 0.2 秒试编码，不读视频、不联网；缓存与真实运行时共用。
 * @param options - 注入 runner 与 ffmpeg 路径；不传则用真实 ffmpeg。
 * @returns 可用性与一句中文说明。
 */
export async function probeEncoderAvailability(options: EncoderProbeOptions = {}): Promise<EncoderAvailability> {
  const result = await probeHardwareEncoder(options)
  if (result.encoder === SOFTWARE_ENCODER) {
    return { available: true, encoder: SOFTWARE_ENCODER, detail: '硬件编码不可用，使用 libx264 软件编码（会慢一些，但能出片）' }
  }
  return { available: true, encoder: result.encoder, detail: `硬件编码可用：${result.encoder}（${result.source === 'cache' ? '来自缓存' : '本次探测'}）` }
}

/**
 * 探测并缓存可用编码器。
 * @param options - 见 EncoderProbeOptions。
 * @returns 选中的编码器、来源与 broken 列表。
 */
export async function probeHardwareEncoder(options: EncoderProbeOptions = {}): Promise<EncoderProbeResult> {
  if (forcedSoftware()) return { encoder: SOFTWARE_ENCODER, source: 'env_override', broken: [...broken].sort() }
  const ffmpegPath = options.ffmpegPath ?? 'ffmpeg'
  const cacheFile = options.cacheFile ?? defaultCacheFile()
  const run = options.run ?? await defaultRun(ffmpegPath)
  const cands = candidates()
  const fp = fingerprint(ffmpegPath, cands)
  if (!options.force) {
    const cached = readCache(cacheFile, fp)
    if (cached) {
      for (const item of cached.broken) broken.add(item)
      if (cached.encoder === SOFTWARE_ENCODER || (cands.includes(cached.encoder) && !broken.has(cached.encoder))) {
        chosen = cached.encoder
        return { encoder: chosen, source: 'cache', broken: [...broken].sort() }
      }
    }
  }
  chosen = null
  let picked = SOFTWARE_ENCODER
  for (const name of cands) {
    if (broken.has(name)) continue
    if (await works(run, name)) { picked = name; break }
  }
  chosen = picked
  writeCache(cacheFile, fp, picked, broken)
  return { encoder: picked, source: 'probed', broken: [...broken].sort() }
}

/** 当前应使用的编码器；还没探测过就先探测。 */
export async function currentEncoder(options: EncoderProbeOptions = {}): Promise<string> {
  if (forcedSoftware()) return SOFTWARE_ENCODER
  if (chosen !== null && !broken.has(chosen)) return chosen
  return (await probeHardwareEncoder(options)).encoder
}

/**
 * 把硬件编码器标记为不可用，之后的调用回退软件编码。
 * @param name - 失败的编码器。
 */
export function markEncoderBroken(name: string): void {
  if (name === SOFTWARE_ENCODER) return
  broken.add(name)
  if (chosen === name) chosen = SOFTWARE_ENCODER
}

/**
 * 执行一次编码：硬件失败时用软件编码重试。
 * 只有软件编码在同一输入上成功时才标记硬件编码器 broken，避免坏源文件误伤硬件编码。
 * @param build - 按编码器名构造 ffmpeg 参数。
 * @param run - 执行参数并返回退出码。
 * @returns 实际执行的退出码。
 */
export async function runWithFallback(
  build: (encoder: string) => string[],
  run: EncoderRunner,
  options: EncoderProbeOptions = {},
): Promise<{ code: number; encoder: string }> {
  const name = await currentEncoder(options)
  if (name === SOFTWARE_ENCODER) return { code: (await run(build(SOFTWARE_ENCODER))).code, encoder: SOFTWARE_ENCODER }
  const first = await run(build(name))
  if (first.code === 0) return { code: 0, encoder: name }
  const retry = await run(build(SOFTWARE_ENCODER))
  if (retry.code === 0) markEncoderBroken(name)
  return { code: retry.code, encoder: SOFTWARE_ENCODER }
}
