/**
 * yt-dlp 集成：参数构造、格式选择与 `--dump-json` 输出解析。
 *
 * 移植自 Videdown 的 electron/main.ts 纯逻辑部分（并修正其缺陷：argv 加 `--` 终止符、
 * 不关闭证书校验、按平台取可执行文件扩展名）。yt-dlp / ffmpeg 是外部程序，
 * 由用户安装或随安装包提供；本模块不下载、不打包二进制。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { HubModule } from './hub.ts'

export interface YtDlpFormat {
  formatId: string
  ext: string
  height: number | null
  filesize: number
  vcodec: string
  acodec: string
  fps: number | null
  tbr: number | null
}

/** 解析后的媒体信息（统一模型）。 */
export interface YtDlpInfo {
  id: string
  title: string
  uploader: string
  duration: number
  thumbnail: string
  webpageUrl: string
  extractor: string
  formats: YtDlpFormat[]
  audioFormats: YtDlpFormat[]
  subtitles: string[]
  audioTracks: Array<{ name: string; language: string }>
}

/** 用户在面板选择的格式或模式。 */
export interface YtDlpChoice {
  mode: 'video' | 'audio' | 'subtitle'
  formatId?: string
  subtitleLang?: string
  audioOnly?: boolean
}

/**
 * 构造 yt-dlp 参数（不含可执行文件本身）。
 * @param modeInfo - 下载模式、URL、输出目录/模板、cookie 文件、代理与额外参数。
 */
export function buildYtDlpArgs (input: {
  mode: 'parse' | 'video' | 'audio' | 'subtitle'
  url: string
  formatId?: string
  subtitleLang?: string
  outputTemplate?: string
  cookiesFile?: string
  proxy?: string
  ffmpegLocation?: string
}): string[] {
  const args: string[] = []
  if (input.cookiesFile) args.push('--cookies', input.cookiesFile)
  if (input.proxy) args.push('--proxy', input.proxy)
  if (input.ffmpegLocation) args.push('--ffmpeg-location', input.ffmpegLocation)
  if (input.mode === 'parse') {
    args.push('--dump-json', '--no-warnings', '--no-playlist', '--skip-download')
  } else if (input.mode === 'audio') {
    args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0', '--embed-metadata')
  } else if (input.mode === 'subtitle') {
    args.push('--skip-download', '--write-subs', '--write-auto-subs', '--sub-langs', input.subtitleLang || 'zh.*,en.*', '--convert-subs', 'srt')
  } else {
    // 视频 + 最佳音频：指定格式时要求它加最佳音频，否则用通用回退链。
    args.push('-f', input.formatId ? `${input.formatId}+bestaudio/best` : 'bestvideo+bestaudio/best')
    args.push('--merge-output-format', 'mp4')
  }
  if (input.mode !== 'parse') {
    args.push('--newline', '--progress', '--print', 'after_move:filepath')
    args.push('-o', input.outputTemplate || join('%USERDIR%', '%(title).80B [%(id)s].%(ext)s'))
  }
  // `--` 终止选项解析，防止粘贴的链接被当成参数（例如 --exec）。
  args.push('--', input.url)
  return args
}

/** 校验 URL：只允许 http/https。 */
export function assertMediaUrl (url: string): string {
  let parsed: URL
  try { parsed = new URL(url) } catch { throw new Error('请输入有效的链接') }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('只支持 http / https 链接')
  return parsed.toString()
}

/** 在 PATH 与常见位置查找 yt-dlp。 */
export function findYtDlp (explicit = '', env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const exe = platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
  const candidates: string[] = []
  if (explicit.trim()) candidates.push(explicit.trim())
  if (platform === 'win32') candidates.push(join(env.LOCALAPPDATA || '', 'yt-dlp', exe))
  else candidates.push(join(env.HOME || '', '.local', 'bin', exe))
  if (env.PATH) for (const dir of env.PATH.split(platform === 'win32' ? ';' : ':')) if (dir) candidates.push(join(dir, exe))
  return candidates.find(path => {
    try { return existsSync(path) } catch { return false }
  }) ?? ''
}

/** 运行 yt-dlp 并收集输出；非零退出码返回错误。 */
export function runYtDlp (binary: string, args: string[], options: { signal?: AbortSignal; onLine?: (line: string) => void } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (!binary) { reject(new Error('未找到 yt-dlp：请安装后重试（可放到 PATH 或在设置里指定路径）')); return }
    const child = spawn(binary, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stdout += text
      if (options.onLine) for (const line of text.split(/\r?\n/)) if (line.trim()) options.onLine(line.trim())
    })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8').slice(0, 8000) })
    options.signal?.addEventListener('abort', () => child.kill())
    child.on('error', reject)
    child.on('close', code => resolve({ code: code ?? -1, stdout, stderr }))
  })
}

/** 从 `--dump-json` 输出构造统一媒体信息。 */
export function parseYtDlpInfo(json: Record<string, unknown>): YtDlpInfo {
  const text = (value: unknown): string => typeof value === 'string' ? value : ''
  const number = (value: unknown): number => Number.isFinite(Number(value)) ? Number(value) : 0
  const formats = Array.isArray(json.formats) ? json.formats as Array<Record<string, unknown>> : []
  const mapped: YtDlpFormat[] = formats.map(format => ({
    formatId: text(format.format_id),
    ext: text(format.ext),
    height: format.height === undefined || format.height === null ? null : number(format.height),
    filesize: number(format.filesize) || number(format.filesize_approx),
    vcodec: text(format.vcodec),
    acodec: text(format.acodec),
    fps: format.fps === undefined || format.fps === null ? null : number(format.fps),
    tbr: format.tbr === undefined || format.tbr === null ? null : number(format.tbr),
  }))
  const subtitles = json.subtitles && typeof json.subtitles === 'object' ? Object.keys(json.subtitles as Record<string, unknown>) : []
  const audioTracks = Array.isArray(json.audio_tracks)
    ? (json.audio_tracks as Array<Record<string, unknown>>).map(track => ({ name: text(track.display_name) || text(track.name), language: text(track.language) }))
    : []
  return {
    id: text(json.id),
    title: text(json.title) || '未命名作品',
    uploader: text(json.uploader) || text(json.channel),
    duration: number(json.duration),
    thumbnail: text(json.thumbnail),
    webpageUrl: text(json.webpage_url),
    extractor: text(json.extractor_key) || text(json.extractor),
    formats: mapped.filter(format => format.vcodec !== 'none').sort((a, b) => (b.height || 0) - (a.height || 0)),
    audioFormats: mapped.filter(format => format.acodec !== 'none' && format.vcodec === 'none'),
    subtitles,
    audioTracks,
  }
}

/** 从进度行 `[download]  12.3% of 100.00MiB at 2.00MiB/s ETA 00:30` 解析进度。 */
export function parseProgressLine (line: string): { percent: number; size: string; speed: string; eta: string } | null {
  const match = /\[download\]\s+([\d.]+)%\s+of\s+~?\s*([\d.]+\s*\w+)(?:\s+at\s+([\d.]+\s*\w+\/s))?(?:\s+ETA\s+([\d:]+))?/.exec(line)
  if (!match) return null
  return { percent: Number(match[1]) || 0, size: match[2] || '', speed: match[3] || '', eta: match[4] || '' }
}

/** yt-dlp 常见错误 → 中文可行动提示。 */
export function classifyYtDlpError (stderr: string): string {
  const text = String(stderr || '')
  if (/is not a valid URL|Unsupported URL/i.test(text)) return '请输入有效的链接'
  if (/Video unavailable|has been deleted|does not exist/i.test(text)) return '视频不存在或已被删除'
  if (/login required|Sign in to confirm|private video|cookies/i.test(text)) return '该视频需要登录才能访问：请导入 cookies'
  if (/timed out|Temporary failure|getaddrinfo/i.test(text)) return '网络连接超时：请检查网络后重试'
  if (/ffmpeg not found|ffprobe|merge/i.test(text)) return 'FFmpeg 未找到：请安装 FFmpeg 以合并音视频'
  if (/HTTP Error 429/i.test(text)) return '请求过于频繁（429）：稍后再试'
  return (text.split('\n').find(line => /ERROR/i.test(line)) || text.split('\n')[0] || '下载失败').slice(0, 200)
}

/** 在 PATH 里查找一个可执行文件名（如 ffmpeg）。 */
export function findOnPath (name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  const exts = platform === 'win32' ? ['.exe', '.cmd', ''] : ['']
  for (const dir of String(env.PATH || '').split(platform === 'win32' ? ';' : ':')) {
    if (!dir) continue
    for (const ext of exts) if (existsSync(join(dir, name + ext))) return true
  }
  return false
}

/**
 * yt-dlp 模块：把外部 yt-dlp 的能力接入矩阵运营。
 * - parse：只解析作品信息（标题、格式列表、字幕、音轨），不下载；
 * - download：按用户选择的格式下载，保存到数字资产本地仓库；
 * - 二进制由用户安装或随安装包提供（findYtDlp），本模块不下载、不打包。
 */
export function createYtDlpModule (): HubModule {
  return {
    name: 'ytdlp',
    actions: ['ytdlp'],
    read: async (deps, action) => {
      if (action !== 'ytdlp') throw new Error('接口不存在')
      const binary = findYtDlp(String(deps.settings().hub?.ytdlpPath ?? ''))
      return { available: Boolean(binary), binary, ffmpegAvailable: findOnPath('ffmpeg') }
    },
    write: async (deps, action, body) => {
      const binary = findYtDlp(String(deps.settings().hub?.ytdlpPath ?? ''))
      if (!binary) throw new Error('未找到 yt-dlp：请安装 yt-dlp 后重试（官方地址 https://github.com/yt-dlp/yt-dlp）')
      if (action === 'ytdlp/parse') {
        const url = assertMediaUrl(String(body.url || ''))
        const cookiesFile = String(body.cookiesFile || '') || undefined
        const proxy = String(body.proxy || '') || undefined
        const result = await runYtDlp(binary, buildYtDlpArgs({ mode: 'parse', url, ...cookiesFile === undefined ? {} : { cookiesFile }, ...proxy === undefined ? {} : { proxy } }))
        if (result.code !== 0) throw new Error(classifyYtDlpError(result.stderr))
        const json = result.stdout.split('\n').map(line => line.trim()).find(line => line.startsWith('{'))
        if (!json) throw new Error('yt-dlp 没有返回作品信息')
        return parseYtDlpInfo(JSON.parse(json) as Record<string, unknown>)
      }
      if (action === 'ytdlp/download') {
        const url = assertMediaUrl(String(body.url || ''))
        if (!(await deps.assetRoot().catch(() => ''))) throw new Error('请先到数字资产设置里选择本地仓库目录')
        const mode = body.mode === 'audio' ? 'audio' : body.mode === 'subtitle' ? 'subtitle' : 'video'
        const dir = join(deps.dataDir(), 'ytdlp-tmp')
        mkdirSync(dir, { recursive: true })
        const template = join(dir, '%(title).80B [%(id)s].%(ext)s')
        const formatId = String(body.formatId || '') || undefined
        const subtitleLang = String(body.subtitleLang || '') || undefined
        const cookiesFile = String(body.cookiesFile || '') || undefined
        const proxy = String(body.proxy || '') || undefined
        const result = await runYtDlp(binary, buildYtDlpArgs({
          mode, url, outputTemplate: template,
          ...formatId === undefined ? {} : { formatId },
          ...subtitleLang === undefined ? {} : { subtitleLang },
          ...cookiesFile === undefined ? {} : { cookiesFile },
          ...proxy === undefined ? {} : { proxy },
        }))
        if (result.code !== 0) throw new Error(classifyYtDlpError(result.stderr))
        const filePath = result.stdout.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('[')).slice(-1)[0] || ''
        if (!filePath || !existsSync(filePath)) throw new Error('下载完成但没有找到输出文件')
        const name = filePath.split(/[\\/]/).pop() || 'media'
        const saved = await deps.saveAsset(name, new Uint8Array(readFileSync(filePath)))
        rmSync(filePath, { force: true })
        return { saved, fileName: name }
      }
      throw new Error('接口不存在')
    },
  }
}
