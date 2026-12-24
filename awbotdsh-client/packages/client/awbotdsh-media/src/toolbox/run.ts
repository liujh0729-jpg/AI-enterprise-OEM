import { spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join, normalize, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { AipddMediaService } from '@aipdd/dsh-awbotdsh-api-link'
import type { DramaSettings } from '../types.js'
import type { LlmRunner } from '../llm.js'
import { insideRoot } from '../harness/validate.js'
import { projectDir } from '../store.js'
import { newAssetPath, saveAssetBytes, saveNamedAssetBytes } from './assets.js'
import { creationDefaultOf, missingModelError, modelChoiceOf, pickHostModel, type ToolMediaKind } from './models.js'
import { imagePixelSize, videoPixelSize } from '../media/pixel-size.js'
import { uploadTosFile } from '../media/tos.js'

/** One file the toolbox produced or accepted, described project-relatively. */
export interface ToolFile {
  readonly relative: string
  readonly url: string
  readonly path: string
  readonly bytes?: number
  /** 图片/视频的像素宽度；回读失败时省略。 */
  readonly width?: number
  /** 图片/视频的像素高度；回读失败时省略。 */
  readonly height?: number
}

/** Everything one toolbox executor may use while running a submission. */
export interface ToolRun {
  readonly ctx: Context
  readonly workspaceDir: string
  readonly projectId: string
  readonly settings: DramaSettings
  readonly signal: AbortSignal
  progress(done: number, total: number, label: string): void
  log(line: string): void
  /**
   * Resolve the model for one media call: an explicit pick wins, then the
   * creation default, then the host/platform default.
   * @param kind - media capability the call needs.
   * @param explicit - model the user picked, if any.
   * @returns the model id to send with the request.
   */
  pickModel(kind: ToolMediaKind, explicit?: string): string
  /** 本次运行实际解析出的模型（按解析顺序去重），供工具结果回填 `resolvedModel`。 */
  readonly resolvedModels: readonly string[]
  text(input: { system?: string; user: string; model?: string; maxTokens?: number }): Promise<string>
  vision(input: { prompt: string; images: Array<{ name: string; bytes: Buffer }>; system?: string; model?: string }): Promise<string>
  image(input: {
    prompt: string
    model?: string
    size?: string
    images?: Array<{ name: string; bytes: Buffer }>
    mask?: { name: string; bytes: Buffer }
  }): Promise<ToolFile[]>
  video(input: {
    prompt: string
    model?: string
    ratio?: string
    duration?: number
    resolution?: string
    image?: { name: string; bytes: Buffer }
    audioUrl?: string
    referenceUrls?: string[]
  }): Promise<ToolFile>
  speech(input: {
    text: string
    model?: string
    voice?: string
    referenceAudioUrl?: string
    speed?: number
    format?: string
  }): Promise<ToolFile>
  music(input: {
    mode: 'one_sentence' | 'lyrics' | 'instrumental' | 'cover' | 'humming'
    model: string
    prompt?: string
    lyrics?: string
    reference?: { name: string; bytes: Buffer }
    source?: 'plaza' | 'newapi'
    format?: string
  }): Promise<ToolFile>
  transcribe(input: { name: string; bytes: Buffer; model?: string; language?: string; prompt?: string; format?: 'json' | 'text' | 'srt' | 'vtt' }): Promise<{ text: string; raw?: unknown }>
  save(name: string, bytes: Uint8Array): Promise<ToolFile>
  /** Save under a fixed asset name so a later stage can find the same file. */
  saveNamed(name: string, bytes: Uint8Array): Promise<ToolFile>
  /** Write text to an absolute path inside the project (manifests, ASS/SRT sidecars). */
  writeText(path: string, content: string): Promise<void>
  asset(name: string): Promise<ToolFile>
  publicUrl(relative: string): Promise<string>
  download(url: string, name: string): Promise<ToolFile>
  read(relative: string): Promise<Buffer>
  absolute(relative: string): string
  frames(relative: string, count: number): Promise<ToolFile[]>
  fetchMedia(url: string, name: string): Promise<ToolFile>
  render(html: string, input: { width: number; height: number; name: string }): Promise<ToolFile>
  ffmpeg(args: string[], label?: string): Promise<void>
  /** Run ffmpeg and keep its exit code plus stdout/stderr (silencedetect reports on stderr). */
  ffmpegCapture(args: string[], label?: string): Promise<{ code: number; stdout: string; stderr: string }>
  probe(relative: string): Promise<{ durationSec: number; width: number; height: number }>
  /** Probe that fails with actionable guidance instead of returning zeroes. */
  probeStrict(relative: string): Promise<{ durationSec: number; width: number; height: number }>
}

export interface ToolRunOptions {
  ctx: Context
  workspaceDir: string
  projectId: string
  settings: DramaSettings
  llm: LlmRunner
  media?: AipddMediaService
  signal: AbortSignal
  progress(done: number, total: number, label: string): void
  log(line: string): void
}

const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000
const FFMPEG_TIMEOUT_MS = 60 * 60 * 1000

/** 官方 POST /v1/audio/speech 的 input 上限（Unicode 字符）；更长的文本走异步语音任务。 */
const SPEECH_SYNC_MAX_CHARS = 100
/** 官方 POST /v1/audio/speech/jobs 的 input 上限（Unicode 字符）。 */
const SPEECH_JOB_MAX_CHARS = 2000

/**
 * 提交异步语音任务 POST /audio/speech/jobs（官方文档要求 Idempotency-Key），返回任务 id。
 * 官方文档：https://app.aipdd.work/docs/openai/speech-jobs/
 * @param api - AIPDD 网关客户端。
 * @param model - 语音模型。
 * @param input - 正文（1–2000 字）。
 * @param voice - 预设音色 ID。
 * @param signal - 取消信号。
 * @returns 任务 id。
 */
async function submitSpeechJob(
  ctx: Context,
  api: AipddMediaService['api'],
  model: string,
  input: string,
  voice: string | undefined,
  signal: AbortSignal,
): Promise<{ readonly taskId: string }> {
  if (!voice) throw new Error('请提供音色 voice：可用 aipdd_speech_voices（设置 → 模型 → 音频）查看预设音色')
  if (input.length > SPEECH_JOB_MAX_CHARS) {
    throw new Error(`配音文本超过异步语音合成上限 ${SPEECH_JOB_MAX_CHARS} 字（当前 ${input.length} 字）：请拆成多段后重试`)
  }
  const key = `awbotdsh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const body = await api.apiJson(ctx, `${api.AIPDD_ENDPOINTS.speech}/jobs`, {
    json: { model, input, voice, language: 'ZH' },
    headers: { 'Idempotency-Key': key },
    signal,
    timeoutMs: 60_000,
  })
  const taskId = api.taskIdOf(body)
  if (taskId === undefined) throw new Error('异步语音任务没有返回任务 id')
  return { taskId }
}

/**
 * 轮询异步语音任务 GET /audio/speech/jobs/{id} 直到成功并返回 WAV 地址。
 * @param ctx - 宿主上下文。
 * @param api - AIPDD 网关客户端。
 * @param taskId - 任务 id。
 * @param signal - 取消信号。
 * @returns 音频下载地址。
 */
async function pollToSpeechUrl(
  ctx: Context,
  api: AipddMediaService['api'],
  taskId: string,
  signal: AbortSignal,
): Promise<string> {
  const polled = await api.pollTask(ctx, `${api.AIPDD_ENDPOINTS.speech}/jobs`, taskId, signal, 30 * 60 * 1000)
  if (polled.url === undefined) throw new Error(`语音任务 ${taskId} 没有返回音频（${polled.status || '未知状态'}）`)
  return polled.url
}

function mimeOf(name: string): string {
  const ext = extname(name).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.mp4') return 'video/mp4'
  if (ext === '.mov') return 'video/quicktime'
  if (ext === '.webm') return 'video/webm'
  if (ext === '.mp3') return 'audio/mpeg'
  if (ext === '.wav') return 'audio/wav'
  if (ext === '.m4a') return 'audio/mp4'
  if (ext === '.flac') return 'audio/flac'
  return 'application/octet-stream'
}

function dataUrl(name: string, bytes: Buffer): string {
  return `data:${mimeOf(name)};base64,${bytes.toString('base64')}`
}

function mediaBase(media: AipddMediaService): string {
  return media.api.aipddBaseUrl()
}

function absoluteMediaUrl(media: AipddMediaService, rawUrl: string): string {
  if (/^(?:https?:)?\/\//i.test(rawUrl)) return rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl
  const base = mediaBase(media)
  try {
    return new URL(rawUrl, base.endsWith('/') ? base : `${base}/`).toString()
  } catch {
    return rawUrl
  }
}

function extensionOf(url: string, contentType: string): string {
  const type = contentType.toLowerCase()
  if (type.includes('png')) return '.png'
  if (type.includes('jpeg') || type.includes('jpg')) return '.jpg'
  if (type.includes('webp')) return '.webp'
  if (type.includes('gif')) return '.gif'
  if (type.includes('mp4')) return '.mp4'
  if (type.includes('webm')) return '.webm'
  if (type.includes('wav')) return '.wav'
  if (type.includes('mpeg') || type.includes('mp3')) return '.mp3'
  if (type.includes('flac')) return '.flac'
  const match = /\.([a-z0-9]{2,5})(?:\?|$)/i.exec(url)
  return match?.[1] ? `.${match[1].toLowerCase()}` : '.bin'
}

interface ProcessResult {
  code: number
  stdout: string
  stderr: string
}

function runProcess(command: string, args: string[], signal: AbortSignal, timeoutMs: number): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`${command} 执行超时（${Math.round(timeoutMs / 1000)} 秒）`))
    }, timeoutMs)
    const abort = (): void => {
      child.kill('SIGKILL')
      reject(signal.reason instanceof Error ? signal.reason : new Error('任务已取消'))
    }
    if (signal.aborted) {
      clearTimeout(timer)
      child.kill('SIGKILL')
      reject(signal.reason instanceof Error ? signal.reason : new Error('任务已取消'))
      return
    }
    signal.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    child.once('error', (error) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new Error(`未找到 ${command}：请到「应用设置 → 环境监测」一键安装 FFmpeg（含 ffmpeg 与 ffprobe），或在创作设置里填写 FFmpeg 路径后重启客户端`))
        return
      }
      reject(new Error(`${command} 启动失败：${error.message}`))
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      resolve({ code: code ?? 1, stdout, stderr })
    })
  })
}

/** 网关 JSON 字段可能是任意值；只把字符串与数字当作文本，其余一律视为空，避免 `[object Object]`。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function textContent(raw: unknown): string {  if (typeof raw === 'string') return raw.trim()
  if (Array.isArray(raw)) {
    return raw
      .map((part: unknown) => {
        if (part === null || typeof part !== 'object') return ''
        const text = (part as { text?: unknown }).text
        return typeof text === 'string' ? text : ''
      })
      .join('')
      .trim()
  }
  return ''
}

function parseModel(value: string | undefined): { provider: string; model: string } | null {
  const raw = (value ?? '').trim()
  if (!raw) return null
  const index = raw.indexOf('|')
  if (index <= 0 || index === raw.length - 1) return null
  return { provider: raw.slice(0, index), model: raw.slice(index + 1) }
}

function splitName(name: string): { stem: string; ext: string } {
  const ext = extname(name)
  return { stem: (ext ? name.slice(0, -ext.length) : name) || 'artifact', ext }
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then(info => info.isFile()).catch(() => false)
}

async function findChromeBelow(directory: string, depth: number): Promise<string> {
  if (depth < 0) return ''
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (entry.isFile() && ['chrome.exe', 'chrome', 'headless_shell.exe'].includes(entry.name.toLowerCase())) {
      return join(directory, entry.name)
    }
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const found = await findChromeBelow(join(directory, entry.name), depth - 1)
    if (found) return found
  }
  return ''
}

let chromiumPath: Promise<string> | null = null

async function locateChromium(): Promise<string> {
  const configured = (process.env.AWBOTDSH_CHROMIUM_PATH || process.env.CHROME_PATH || '').trim()
  if (configured && await isFile(configured)) return configured
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath || ''
  if (resources) {
    const bundled = await findChromeBelow(join(resources, 'kernels'), 4)
    if (bundled) return bundled
  }
  const candidates = process.platform === 'win32'
    ? [
      process.env.PROGRAMFILES ? join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      process.env['PROGRAMFILES(X86)'] ? join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    ]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium']
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  for (const candidate of candidates.filter(Boolean)) {
    if (await isFile(candidate)) return candidate
  }
  throw new Error('未找到可用于渲染的 Chromium：请到 设置 → 环境检测 检查客户端内核或 Chrome')
}

function chromium(): Promise<string> {
  if (chromiumPath === null) {
    chromiumPath = locateChromium().catch((error: unknown) => {
      chromiumPath = null
      throw error
    })
  }
  return chromiumPath
}

/**
 * Bind one toolbox submission to the DSH model gateway, the AIPDD media service,
 * project asset storage and local ffmpeg.
 * @param options - run identity, services and progress sinks.
 * @returns the executor-facing capability surface.
 */
export function createToolRun(options: ToolRunOptions): ToolRun {
  const { ctx, signal } = options
  const root = projectDir(options.workspaceDir, options.projectId)
  /**
   * 把工具入参里的相对路径收进项目根目录，返回项目内的绝对路径。
   * 所有 `join(root, …)` 都必须经过这里：`..` 与绝对路径会让工具读写项目外的本机文件。
   * @param relativePath - 调用方给的相对路径（上传记录、模型参数等，均不可信）。
   * @param field - 字段名，写进越界错误里。
   */
  function insideProject(relativePath: string, field: string): string {
    return normalize(insideRoot(relativePath, root, field))
  }
  /** pickModel 解析出的模型，按首次使用顺序记录，供工具结果回填 resolvedModel。 */
  const resolvedModels: string[] = []
  const gateway = (): AipddMediaService => {
    if (options.media === undefined) throw new Error('媒体网关未接入：请安装并启用 AIPDD 多模态插件')
    return options.media
  }

  function pickModel(kind: ToolMediaKind, explicit?: string): string {
    // 显式 → 创作设置分类默认 → 全局（宿主/平台）默认；没有任何默认时统一报错。
    // 目录里“列出的模型”与“第一个模型”都不是默认值，绝不静默取首个。
    const picked = modelChoiceOf(options.settings, kind, explicit, pickHostModel(ctx, kind))
    if (picked === undefined) {
      // Models come only from Settings → Models; there is no separate media host.
      throw new Error(missingModelError(kind))
    }
    if (!resolvedModels.includes(picked.model)) resolvedModels.push(picked.model)
    return picked.model
  }

  async function complete(input: { system?: string; user: string; model?: string; maxTokens?: number }): Promise<string> {
    // 显式 → 创作设置文本默认；两者都没有时交给宿主默认模型（全局默认）。
    const requested = (input.model ?? '').trim() || creationDefaultOf(options.settings, 'text')
    const picked = parseModel(requested)
    if (picked === null) {
      return options.llm.complete({
        system: input.system || '你是专业的中文内容创作者。',
        user: input.user,
        ...(input.maxTokens === undefined ? {} : { maxTokens: input.maxTokens }),
        signal,
      })
    }
    if (!resolvedModels.includes(requested)) resolvedModels.push(requested)
    const call = await ctx.llm.prepareCall({ ...picked, maxTokens: input.maxTokens ?? 12000 }, signal)
    const messages = [{
      role: 'user' as const,
      content: [{
        type: 'text' as const,
        text: `${input.system || '你是专业的中文内容创作者。'}\n\n${input.user}`,
      }],
    }]
    let output = ''
    let finish: unknown = null
    for await (const chunk of call.stream({ ...call.config, messages, tools: [], signal })) {
      signal.throwIfAborted()
      if (chunk.type === 'text-delta') output += chunk.text
      if (chunk.type === 'finish') finish = chunk.reason
    }
    const reason = finish as { kind?: string; message?: string; error?: { message?: string } } | null
    if (reason?.kind !== 'stop') throw new Error(`文本模型未正常完成：${reason?.error?.message || reason?.message || reason?.kind || '流中断'}`)
    const text = output.trim()
    if (!text) throw new Error('文本模型返回了空内容')
    return text
  }

  async function vision(input: {
    prompt: string
    images: Array<{ name: string; bytes: Buffer }>
    system?: string
    model?: string
  }): Promise<string> {
    if (input.images.length === 0) throw new Error('请提供至少一张参考图')
    const api = gateway().api
    const model = pickModel('vision', input.model)
    const content: Array<Record<string, unknown>> = [{ type: 'text', text: input.prompt }]
    for (const image of input.images) content.push({ type: 'image_url', image_url: { url: dataUrl(image.name, image.bytes) } })
    const result = await api.apiJson(ctx, api.AIPDD_ENDPOINTS.chat, {
      json: {
        model,
        messages: [
          ...(input.system ? [{ role: 'system', content: input.system }] : []),
          { role: 'user', content },
        ],
      },
      signal,
      timeoutMs: 300_000,
    }) as Record<string, unknown>
    const choices: unknown[] = Array.isArray(result.choices) ? result.choices : []
    const first = choices[0]
    const message = first !== null && typeof first === 'object' && !Array.isArray(first) ? (first as Record<string, unknown>).message : undefined
    const text = message !== null && typeof message === 'object' && !Array.isArray(message) ? textContent((message as Record<string, unknown>).content) : ''
    if (!text) throw new Error('视觉模型没有返回文本')
    return text
  }

  async function download(url: string, name: string): Promise<ToolFile> {
    const media = gateway()
    const target = await newAssetPath(options.workspaceDir, options.projectId, name)
    const response = await fetch(
      absoluteMediaUrl(media, url),
      { signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]) },
    )
    if (!response.ok) throw new Error(`下载产物失败（HTTP ${response.status}）：${url.slice(0, 200)}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    const final = target.path.toLowerCase().endsWith(extname(target.path).toLowerCase())
      ? target
      : await newAssetPath(options.workspaceDir, options.projectId, `${splitName(name).stem}${extensionOf(url, response.headers.get('content-type') || '')}`)
    await writeFile(final.path, bytes)
    return { relative: final.relative, url: final.url, path: final.path, bytes: bytes.byteLength }
  }

  async function save(name: string, bytes: Uint8Array): Promise<ToolFile> {
    const file = await saveAssetBytes(options.workspaceDir, options.projectId, name, bytes)
    return { ...file, bytes: bytes.byteLength }
  }

  /**
   * 回读刚生成产物的像素尺寸，作为附加字段返回给工具任务。
   * 探测失败只记日志：产物本身仍然有效。
   * @param file - 已写入磁盘的产物。
   * @param kind - 按文件头解析图片，或用 ffprobe 读视频。
   * @returns 带 `width`/`height` 的产物；失败时原样返回。
   */
  async function withPixelSize(file: ToolFile, kind: 'image' | 'video'): Promise<ToolFile> {
    const size = await (kind === 'image' ? imagePixelSize(file.path) : videoPixelSize(file.path)).catch(() => null)
    if (size === null) {
      options.log(`像素尺寸回读失败：${file.relative}（产物已保留）`)
      return file
    }
    return { ...file, width: size.width, height: size.height }
  }

  async function asset(name: string): Promise<ToolFile> {
    return newAssetPath(options.workspaceDir, options.projectId, name)
  }

  async function saveNamed(name: string, bytes: Uint8Array): Promise<ToolFile> {
    const file = await saveNamedAssetBytes(options.workspaceDir, options.projectId, name, bytes)
    return { ...file, bytes: bytes.byteLength }
  }

  async function writeText(path: string, content: string): Promise<void> {
    await writeFile(path, content, 'utf8')
  }

  async function publicUrl(relativePath: string): Promise<string> {
    const filePath = insideProject(relativePath, 'file')
    const assets = ctx.get('awbotdshPlatformAssets') as { upload(input: { path: string; filename?: string }): Promise<{ url: string }> } | undefined
    let platformError: unknown
    if (assets !== undefined) {
      try {
        const filename = relativePath.split('/').pop()
        return (await assets.upload({ path: filePath, ...(filename ? { filename } : {}) })).url
      } catch (error) {
        platformError = error
      }
    }
    try {
      const uploaded = await uploadTosFile(ctx, options.settings, {
        filePath,
        projectId: options.projectId,
        relative: relativePath,
      })
      return uploaded.publicUrl || uploaded.url
    } catch (error) {
      if (platformError !== undefined) {
        const reason = platformError instanceof Error ? platformError.message : typeof platformError === 'string' ? platformError : '未知错误'
        const tos = error instanceof Error ? error.message : String(error)
        throw new Error(`素材上传失败：${reason}。如平台数字资产不可用，可在「应用设置 → 创作 → 火山 TOS」配置备选通道后重试（${tos}）`)
      }
      throw error
    }
  }

  /**
   * AIPDD 网关超时 / 5xx 时，响应头 `X-Task-ID` 可经 `GET /v1/logs/{id}` 查回结果。
   * 返回 `{ data: [{ url }] }` 与图片接口同形；没有可恢复的 id 或没查到则返回 undefined，
   * 由调用方抛出原始错误。
   */
  async function recoverImageFromLog(error: unknown): Promise<unknown> {
    const api = gateway().api
    if (typeof api.AipddHttpError !== 'function' || !(error instanceof api.AipddHttpError) || error.taskId === '') return undefined
    const recovered = await api.recoverImagesByLogId(ctx, error.taskId, signal)
    if (recovered === null || recovered.urls.length === 0) return undefined
    return { data: recovered.urls.map(url => ({ url })) }
  }

  async function image(input: {
    prompt: string
    model?: string
    size?: string
    images?: Array<{ name: string; bytes: Buffer }>
    mask?: { name: string; bytes: Buffer }
  }): Promise<ToolFile[]> {
    const api = gateway().api
    const prompt = input.prompt.trim()
    if (!prompt) throw new Error('请填写图片提示词')
    const model = pickModel('image', input.model)
    let result: unknown
    if (input.images && input.images.length > 0) {
      const form = new FormData()
      for (const entry of input.images.slice(0, 4)) {
        form.append('image', new Blob([new Uint8Array(entry.bytes)], { type: mimeOf(entry.name) }), entry.name)
      }
      if (input.mask) form.append('mask', new Blob([new Uint8Array(input.mask.bytes)], { type: mimeOf(input.mask.name) }), input.mask.name)
      form.append('model', model)
      form.append('prompt', prompt)
      form.append('n', '1')
      if (input.size) form.append('size', input.size)
      try {
        result = await api.apiJson(ctx, api.AIPDD_ENDPOINTS.imageEdits, { form, signal, timeoutMs: 300_000 })
      } catch (error) {
        result = await recoverImageFromLog(error)
        if (result === undefined) throw error
      }
    } else {
      try {
        result = await api.apiJson(ctx, api.AIPDD_ENDPOINTS.images, {
          json: { model, prompt, n: 1, ...(input.size ? { size: input.size } : {}) },
          signal,
          timeoutMs: 300_000,
        })
      } catch (error) {
        result = await recoverImageFromLog(error)
        if (result === undefined) throw error
      }
    }
    // 异步任务的查询路径随接口走：文生图查 /images/generations/{id}，图生图查 /images/edits/{id}。
    const taskBasePath = input.images && input.images.length > 0
      ? api.AIPDD_ENDPOINTS.imageEdits
      : api.AIPDD_ENDPOINTS.images
    let images = api.imageResults(result)
    const taskId = api.taskIdOf(result)
    if (images.length === 0 && taskId !== undefined) {
      const polled = await api.pollTask(ctx, taskBasePath, taskId, signal, 10 * 60 * 1000)
      if (polled.url !== undefined) images = [{ url: polled.url }]
    }
    if (images.length === 0) throw new Error('图片生成没有返回可用产物')
    const files: ToolFile[] = []
    for (const [index, item] of images.entries()) {
      if (item.url) files.push(await withPixelSize(await download(item.url, `image-${Date.now()}-${index + 1}.png`), 'image'))
      else if (item.b64) files.push(await withPixelSize(await save(`image-${Date.now()}-${index + 1}.png`, Buffer.from(item.b64, 'base64')), 'image'))
    }
    if (files.length === 0) throw new Error('图片生成没有返回可用产物')
    return files
  }

  async function video(input: {
    prompt: string
    model?: string
    ratio?: string
    duration?: number
    resolution?: string
    image?: { name: string; bytes: Buffer }
    audioUrl?: string
    referenceUrls?: string[]
  }): Promise<ToolFile> {
    const api = gateway().api
    const prompt = input.prompt.trim()
    if (!prompt) throw new Error('请填写视频提示词')
    const model = pickModel('video', input.model)
    // AIPDD /v1/videos 字段（见 https://app.aipdd.work/docs/openai/videos-create/）：
    // seconds（与 duration 同义，只传其一）、metadata.resolution/ratio、
    // 首帧 image / input_reference、参考图 images（公网 HTTPS URL 数组）；
    // 官方 image/images/content 的地址只接受公网 HTTPS 或 asset://，不接受内联 data URL，
    // 所以本机图片先落盘并上传为公网地址。
    // 参考音频没有顶层字段，只能放在 metadata.content 的 audio_url 项（与 image/images 互斥）。
    const imageUrl = input.image ? await publicUrl((await save(input.image.name, input.image.bytes)).relative) : ''
    const metadata: Record<string, unknown> = {
      ...(input.ratio ? { ratio: input.ratio } : {}),
      ...(input.resolution ? { resolution: input.resolution } : {}),
    }
    if (input.audioUrl) {
      metadata.content = [
        ...(imageUrl ? [{ type: 'image_url', role: 'first_frame', image_url: { url: imageUrl } }] : []),
        ...(input.referenceUrls ?? []).map(url => ({ type: 'image_url', role: 'reference_image', image_url: { url } })),
        { type: 'audio_url', role: 'reference_audio', audio_url: { url: input.audioUrl } },
      ]
    }
    const result = await api.apiJson(ctx, api.AIPDD_ENDPOINTS.videos, {
      json: {
        model,
        prompt,
        ...(input.duration === undefined ? {} : { seconds: String(Math.max(1, Math.round(input.duration))) }),
        ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
        ...(input.audioUrl
          ? {}
          : {
              ...(imageUrl ? { image: imageUrl } : {}),
              ...(input.referenceUrls && input.referenceUrls.length > 0 ? { images: input.referenceUrls } : {}),
            }),
      },
      signal,
      timeoutMs: 300_000,
    })
    const direct = api.extractUrl(result)
    if (direct !== undefined) return await withPixelSize(await download(direct, `video-${Date.now()}.mp4`), 'video')
    const taskId = api.taskIdOf(result)
    if (taskId === undefined) throw new Error('视频生成没有返回任务或产物')
    const polled = await api.pollTask(ctx, api.AIPDD_ENDPOINTS.videos, taskId, signal, 60 * 60 * 1000)
    if (polled.url === undefined) throw new Error(`视频任务 ${taskId} 没有返回产物（${polled.status || '未知状态'}）`)
    return await withPixelSize(await download(polled.url, `video-${Date.now()}.mp4`), 'video')
  }

  async function music(input: {
    mode: 'one_sentence' | 'lyrics' | 'instrumental' | 'cover' | 'humming'
    model: string
    prompt?: string
    lyrics?: string
    reference?: { name: string; bytes: Buffer }
    source?: 'plaza' | 'newapi'
    format?: string
  }): Promise<ToolFile> {
    const service = gateway()
    // 显式模型优先；留空时按创作默认 → 全局默认解析，都没有就统一报错（不取目录首项）。
    const model = pickModel('music', input.model)
    const source = await service.compute.resolveSource(ctx, input.source ?? 'newapi')
    const payload: Record<string, unknown> = { model }
    if (input.mode === 'one_sentence') {
      const prompt = (input.prompt ?? '').trim()
      if (!prompt) throw new Error('请填写一句话描述')
      payload.prompt = prompt
      payload.lyrics_optimizer = true
    } else if (input.mode === 'lyrics') {
      const lyrics = (input.lyrics ?? '').trim()
      if (!lyrics) throw new Error('请填写歌词')
      payload.lyrics = lyrics
      if (input.prompt) payload.prompt = input.prompt.trim()
    } else if (input.mode === 'instrumental') {
      const prompt = (input.prompt ?? '').trim()
      if (!prompt) throw new Error('纯音乐模式需要填写风格描述')
      payload.prompt = prompt
      payload.is_instrumental = true
    } else if (input.mode === 'cover') {
      if (input.reference === undefined) throw new Error('翻唱模式需要上传参考音频')
      if (!/cover/i.test(model)) throw new Error('翻唱模式需要选择翻唱模型（名称含 cover）')
      const prompt = (input.prompt ?? '').trim()
      if (prompt.length < 10) throw new Error('翻唱模式需要 10–300 字的目标风格描述')
      payload.prompt = prompt
      payload.audio_base64 = input.reference.bytes.toString('base64')
      if (input.lyrics) payload.lyrics = input.lyrics.trim()
    } else {
      if (input.reference === undefined) throw new Error('哼唱模式需要上传哼唱录音')
      const preprocessed = await service.compute.json(source, '/music_cover_preprocess', {
        json: {
          model,
          audio_base64: input.reference.bytes.toString('base64'),
        },
        signal,
        timeoutMs: 10 * 60 * 1000,
      })
      const preRecord = preprocessed !== null && typeof preprocessed === 'object' && !Array.isArray(preprocessed) ? preprocessed as Record<string, unknown> : {}
      const preData = preRecord.data !== null && typeof preRecord.data === 'object' && !Array.isArray(preRecord.data) ? preRecord.data as Record<string, unknown> : {}
      const featureId = asText(preData.cover_feature_id ?? preRecord.cover_feature_id).trim()
      if (!featureId) throw new Error('哼唱预处理没有返回 cover_feature_id')
      const formatted = asText(preData.formatted_lyrics ?? preRecord.formatted_lyrics).trim()
      payload.cover_feature_id = featureId
      const lyrics = (input.lyrics || formatted).trim()
      if (lyrics) payload.lyrics = lyrics
    }
    const body = await service.compute.json(source, '/music_generation', {
      json: payload,
      signal,
      timeoutMs: 10 * 60 * 1000,
    })
    const record = body !== null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
    const data = record.data !== null && typeof record.data === 'object' && !Array.isArray(record.data) ? record.data as Record<string, unknown> : {}
    const hex = typeof data.audio === 'string' ? data.audio : typeof record.audio === 'string' ? record.audio : ''
    const format = input.format === 'wav' ? 'wav' : 'mp3'
    if (hex && /^[0-9a-f]+$/i.test(hex.slice(0, 64))) {
      return await save(`music-${Date.now()}.${format}`, Buffer.from(hex, 'hex'))
    }
    const url = service.api.extractUrl(body)
    if (url !== undefined) return await download(url, `music-${Date.now()}.${format}`)
    // /music_generation 是自建扩展接口，官方文档没有定义它的异步查询路径：不猜路径，但把任务号带出来。
    const taskId = asText(record.task_id || record.taskId || (data.task_id ?? '') || record.id).trim()
    if (taskId) {
      throw new Error(`音乐生成已提交为异步任务（任务 ${taskId}），但当前渠道没有返回音频地址：请稍后查看该渠道的任务记录，或换用同步返回音频的渠道`)
    }
    throw new Error('音乐生成没有返回音频')
  }

  async function speech(input: {
    text: string
    model?: string
    voice?: string
    referenceAudioUrl?: string
    speed?: number
    format?: string
  }): Promise<ToolFile> {
    const api = gateway().api
    const text = input.text.trim()
    if (!text) throw new Error('请填写配音文本')
    const model = pickModel('audio', input.model)
    // 官方文档（https://app.aipdd.work/docs/openai/speech/）：/audio/speech 的 input 为 1-100 个 Unicode 字符，
    // response_format 当前固定为 wav；更长的文本走异步语音任务 POST /audio/speech/jobs（1-2000 字）。
    // 音色：显式选择优先，其次创作设置的 ttsVoice；声音复刻类模型可用参考音频代替音色。
    const voice = (input.voice ?? '').trim() || (options.settings.ttsVoice ?? '').trim()
    if (!voice && !input.referenceAudioUrl) {
      throw new Error('请提供音色 voice 或参考音频：可用 aipdd_speech_voices 查看预设音色，或在「设置 → 模型 → 音频」配置默认音色')
    }
    if (text.length > SPEECH_SYNC_MAX_CHARS) {
      const job = await submitSpeechJob(ctx, api, model, text, voice || undefined, signal)
      const url = await pollToSpeechUrl(ctx, api, job.taskId, signal)
      return await download(url, `speech-${Date.now()}.wav`)
    }
    const response = await api.apiResponse(ctx, api.AIPDD_ENDPOINTS.speech, {
      json: {
        model,
        input: text,
        response_format: 'wav',
        ...(voice ? { voice } : {}),
        // IndexTTS-style models require the reference clip as `audio`.
        ...(input.referenceAudioUrl ? { audio: input.referenceAudioUrl } : {}),
        ...(input.speed === undefined ? {} : { speed: input.speed }),
      },
      signal,
      timeoutMs: 300_000,
    })
    if (!response.ok) throw new Error(`语音合成失败（HTTP ${response.status}）`)
    const type = response.headers.get('content-type') || ''
    if (type.includes('json')) {
      const body = api.unwrapEnvelope(JSON.parse(await response.text()) as unknown) as Record<string, unknown>
      const url = api.extractUrl(body)
      if (url !== undefined) return await download(url, `speech-${Date.now()}.wav`)
      const b64 = asText(body.audio || body.b64_json || body.base64)
      if (b64) return await save(`speech-${Date.now()}.wav`, Buffer.from(b64, 'base64'))
      throw new Error('语音合成返回里没有音频')
    }
    return await save(`speech-${Date.now()}.wav`, Buffer.from(await response.arrayBuffer()))
  }

  async function transcribe(input: { name: string; bytes: Buffer; model?: string; language?: string; prompt?: string; format?: 'json' | 'text' | 'srt' | 'vtt' }): Promise<{ text: string; raw?: unknown }> {
    const api = gateway().api
    const model = pickModel('asr', input.model)
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(input.bytes)], { type: mimeOf(input.name) }), input.name)
    form.append('model', model)
    if (input.language) form.append('language', input.language)
    if (input.prompt) form.append('prompt', input.prompt)
    form.append('response_format', input.format || 'json')
    const response = await api.apiResponse(ctx, api.AIPDD_ENDPOINTS.transcriptions, { form, signal, timeoutMs: 60 * 60 * 1000 })
    if (!response.ok) throw new Error(`语音识别失败（HTTP ${response.status}）：${(await response.text()).slice(0, 300)}`)
    const body = await response.text()
    if ((response.headers.get('content-type') || '').includes('json')) {
      const raw = JSON.parse(body) as unknown
      const value = api.unwrapEnvelope(raw) as Record<string, unknown>
      const text = asText(value.text || value.transcript).trim()
      if (text) return { text, raw: value }
      // 官方共享算力异步转写（funasr-c）：202 {id,status:"queued"}，
      // 之后 GET /v1/audio/transcriptions/{id}，succeeded 时读取 text。
      const taskId = asText(value.task_id || value.id).trim()
      if (taskId && typeof api.pollTranscription === 'function') {
        const polled = await api.pollTranscription(ctx, api.AIPDD_ENDPOINTS.transcriptions, taskId, signal, 30 * 60 * 1000)
        return { text: polled.text.trim(), raw: polled.body }
      }
      return { text: '', raw: value }
    }
    return { text: body.trim() }
  }

  async function ffmpeg(args: string[], label = 'ffmpeg'): Promise<void> {
    const result = await runProcess('ffmpeg', args, signal, FFMPEG_TIMEOUT_MS)
    if (result.code !== 0) throw new Error(`${label} 失败：${(result.stderr || result.stdout).trim().slice(-800)}`)
  }

  /**
   * 跑一次 ffmpeg 并原样返回退出码与输出，用于 silencedetect 这类
   * “正常退出、信息只写在 stderr”的分析命令；是否算失败由调用方判定。
   * @param args - 传给 ffmpeg 的参数。
   * @param label - 步骤名，非零退出时写进运行日志。
   * @returns 退出码与标准输出 / 标准错误。
   */
  async function ffmpegCapture(args: string[], label = 'ffmpeg'): Promise<{ code: number; stdout: string; stderr: string }> {
    const result = await runProcess('ffmpeg', args, signal, FFMPEG_TIMEOUT_MS)
    if (result.code !== 0) options.log(`${label} 退出码 ${result.code}：${(result.stderr || result.stdout).trim().slice(-400)}`)
    return result
  }

  async function probe(relative: string): Promise<{ durationSec: number; width: number; height: number }> {
    const result = await runProcess('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-show_entries', 'stream=width,height', '-of', 'json', insideProject(relative, 'file')], signal, 60_000).catch(() => null)
    if (result === null || result.code !== 0) return { durationSec: 0, width: 0, height: 0 }
    try {
      const parsed = JSON.parse(result.stdout) as { format?: { duration?: string }; streams?: Array<{ width?: number; height?: number }> }
      const stream = parsed.streams?.[0] || {}
      return {
        durationSec: Number(parsed.format?.duration || 0) || 0,
        width: stream.width ?? 0,
        height: stream.height ?? 0,
      }
    } catch {
      return { durationSec: 0, width: 0, height: 0 }
    }
  }

  async function probeStrict(relative: string): Promise<{ durationSec: number; width: number; height: number }> {
    const result = await runProcess('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-show_entries', 'stream=width,height', '-of', 'json', insideProject(relative, 'file')], signal, 60_000)
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout).trim().slice(-400)
      throw new Error(`无法读取媒体信息：请确认文件没有损坏且是常见音视频格式；仍失败请到「应用设置 → 环境监测」安装或修复 FFmpeg${detail ? `（ffprobe：${detail}）` : ''}`)
    }
    let parsed: { format?: { duration?: string }; streams?: Array<{ width?: number; height?: number }> }
    try {
      parsed = JSON.parse(result.stdout) as typeof parsed
    } catch {
      throw new Error('无法读取媒体信息：ffprobe 返回内容无法解析，请确认文件没有损坏')
    }
    const stream = parsed.streams?.[0] || {}
    const info = {
      durationSec: Number(parsed.format?.duration || 0) || 0,
      width: stream.width ?? 0,
      height: stream.height ?? 0,
    }
    if (info.durationSec <= 0) {
      throw new Error('无法读取媒体时长：请确认文件包含完整音视频轨道且没有损坏；如果是图片或纯文本，请换用对应工具')
    }
    return info
  }

  async function render(html: string, input: { width: number; height: number; name: string }): Promise<ToolFile> {
    const chrome = await chromium()
    const work = await mkdtemp(join(tmpdir(), 'awbotdsh-media-render-'))
    try {
      const page = join(work, 'page.html')
      await writeFile(page, html, 'utf8')
      const shot = await newAssetPath(options.workspaceDir, options.projectId, `${input.name}.png`)
      const width = Math.max(16, Math.round(input.width))
      const height = Math.max(16, Math.round(input.height))
      const base = [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        `--user-data-dir=${join(work, 'profile')}`,
        `--window-size=${width},${height}`,
        '--force-device-scale-factor=1',
        '--virtual-time-budget=1200',
        `--screenshot=${shot.path}`,
        pathToFileURL(page).toString(),
      ]
      let result = await runProcess(chrome, base, signal, 120_000)
      if (result.code !== 0 || !await isFile(shot.path)) {
        const legacy = base.map(arg => arg === '--headless=new' ? '--headless' : arg)
        result = await runProcess(chrome, legacy, signal, 120_000)
      }
      if (!await isFile(shot.path)) throw new Error(`Chromium 渲染失败：${(result.stderr || result.stdout).trim().slice(-600)}`)
      const size = (await stat(shot.path)).size
      if (size === 0) throw new Error('Chromium 渲染没有产出图片')
      return { relative: shot.relative, url: shot.url, path: shot.path, bytes: size }
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  async function frames(relativePath: string, count: number): Promise<ToolFile[]> {
    const info = await probe(relativePath)
    const total = Math.max(1, Math.min(60, Math.round(count)))
    const files: ToolFile[] = []
    for (let index = 0; index < total; index += 1) {
      const target = await newAssetPath(options.workspaceDir, options.projectId, `frame-${Date.now().toString(36)}-${index}.jpg`)
      const args = ['-y']
      if (info.durationSec > 0) args.push('-ss', String((info.durationSec * (index + 0.5)) / total))
      args.push(
        '-i', insideProject(relativePath, 'file'),
        '-frames:v', '1',
        '-vf', 'scale=min(1280\\,iw):-2',
        '-q:v', '3',
        target.path,
      )
      await ffmpeg(args, `抽帧 ${index + 1}/${total}`)
      const size = (await stat(target.path)).size
      files.push({ relative: target.relative, url: target.url, path: target.path, bytes: size })
    }
    return files
  }

  async function fetchMedia(url: string, name: string): Promise<ToolFile> {
    // yt-dlp 会把以 `-` 开头的参数当成选项（如 --exec 可执行命令），所以先限定协议，再用 `--` 终止选项解析。
    const link = url.trim()
    if (!/^https?:\/\//i.test(link)) throw new Error('链接下载只支持 http:// 或 https:// 开头的视频链接')
    const target = await newAssetPath(options.workspaceDir, options.projectId, name)
    const base = target.path.replace(/\.[^.]+$/, '')
    const result = await runProcess('yt-dlp', [
      '--no-playlist',
      '-f', 'bv*+ba/b',
      '--merge-output-format', 'mp4',
      '-o', `${base}.%(ext)s`,
      '--print', 'after_move:filepath',
      '--',
      link,
    ], signal, 60 * 60 * 1000).catch((error: unknown) => {
      throw new Error(`链接下载失败（yt-dlp 未安装或不可用）：${error instanceof Error ? error.message : String(error)}`)
    })
    if (result.code !== 0) throw new Error(`链接下载失败：${(result.stderr || result.stdout).trim().slice(-600)}`)
    const lines = result.stdout.trim().split('\n').map(line => line.trim()).filter(Boolean)
    const finalPath = lines[lines.length - 1] || ''
    if (!finalPath) throw new Error('链接下载没有返回文件路径')
    const relativePath = relative(root, finalPath).split('\\').join('/')
    if (relativePath.startsWith('..')) throw new Error('下载文件落在项目目录之外')
    const size = (await stat(finalPath)).size
    return {
      relative: relativePath,
      url: `/drama-media/${encodeURIComponent(options.projectId)}/${relativePath}`,
      path: finalPath,
      bytes: size,
    }
  }

  return {
    ctx,
    workspaceDir: options.workspaceDir,
    projectId: options.projectId,
    settings: options.settings,
    signal,
    progress: (done, total, label) => { options.progress(done, total, label) },
    log: (line) => { options.log(line) },
    pickModel,
    resolvedModels,
    text: complete,
    vision,
    image,
    video,
    speech,
    music,
    transcribe,
    save,
    saveNamed,
    writeText,
    asset,
    publicUrl,
    download,
    read: relative => readFile(insideProject(relative, 'file')),
    absolute: relative => insideProject(relative, 'file'),
    frames,
    fetchMedia,
    render,
    ffmpeg,
    ffmpegCapture,
    probe,
    probeStrict,
  }
}
