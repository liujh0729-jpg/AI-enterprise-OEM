/**
 * 语音识别（STT）的独立提供方链：本机 whisper CLI → 远程网关回调。
 *
 * 设计取自 OpenWorker（MIT）的 stt 思路（离线优先、可取消、返回分段），
 * 但不引入 Rust/whisper.cpp 原生构建：本机通道只调用用户安装的 whisper 命令，
 * 远程通道由调用方注入（AIPDD 网关）。
 */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile as readFileBytes, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'

/** 一段带起止时间的识别文本（秒）。 */
export interface SttSegment {
  readonly start: number
  readonly end: number
  readonly text: string
}

/** 一次语音识别的结果。 */
export interface SttResult {
  /** 完整识别文本；没有识别出内容时提供方必须报错，而不是返回空串。 */
  readonly text: string
  /** 逐段时间轴；提供方不返回分段时省略。 */
  readonly segments?: SttSegment[]
  /** 实际产出结果的提供方标识，例如 `whisper-cli` 或网关名。 */
  readonly provider: string
  /** 识别语言；调用方未指定时取提供方报告的语言。 */
  readonly language?: string
}

/** 一次识别请求。 */
export interface SttInput {
  /** 待识别音频文件的绝对路径。 */
  readonly file: string
  /** 语言代码（如 `zh`、`en`）；本机通道缺省传 `auto`。 */
  readonly language?: string
  /** whisper 模型名（本机通道），缺省 `base`。 */
  readonly model?: string
  /** 取消信号：传给注入的 runner 与远程回调。 */
  readonly signal?: AbortSignal
}

/** 子进程运行结果：退出码与截断保留的标准输出 / 标准错误。 */
export interface SttProcessResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** 运行子进程时的可选参数。 */
export interface SttRunOptions {
  readonly signal?: AbortSignal
}

/**
 * 可注入的子进程执行器：参数始终是数组，绝不经过 shell。
 * 默认实现用 `node:child_process.spawn`（`shell: false`）。
 */
export type SttRunner = (
  command: string,
  args: readonly string[],
  options: SttRunOptions,
) => Promise<SttProcessResult>

/** 远程识别回调的入参：文件字节、文件名与语言。 */
export interface SttRemoteInput {
  readonly file: Uint8Array
  readonly name: string
  readonly language?: string
  readonly signal?: AbortSignal
}

/** 远程识别提供方（由调用方接 AIPDD 网关）。 */
export type SttRemote = (input: SttRemoteInput) => Promise<SttResult>

/** 可注入的文件读取器；默认实现读本地文件系统。 */
export type SttReadFile = (path: string) => Promise<Uint8Array>

/** `transcribe` 的可注入依赖。 */
export interface SttOptions {
  /** 本机 whisper 执行器；传 `null` 显式关闭本机通道。省略时用默认 spawn 实现。 */
  readonly runner?: SttRunner | null
  /** 远程识别通道；省略时不尝试。 */
  readonly remote?: SttRemote
  /** 文件读取器（用于读取 whisper 产出的 JSON 与远程通道的音频字节）。 */
  readonly readFile?: SttReadFile
}

const INSTALL_HINT =
  '可安装本机 whisper（pip install openai-whisper）或设置 AWBOTDSH_WHISPER_BIN 指向 whisper 可执行文件，或在 AIPDD 网关中配置语音识别模型。'

/** 截断标记；`boundedResult` 在结果被裁剪时追加。 */
const TRUNCATION_MARK = '…（已截断）'

/** 本机 whisper 命令：环境变量优先，否则用 PATH 上的 `whisper`。 */
function whisperCommand(): string {
  return (process.env.AWBOTDSH_WHISPER_BIN ?? '').trim() || 'whisper'
}

/** 保留字符串末尾若干字符，用于错误信息里的 stderr 尾巴。 */
function tail(value: string, size = 800): string {
  const text = value.trim()
  return text.length <= size ? text : `…${text.slice(-size)}`
}

/** 把任意抛出值变成一行可读原因。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 默认执行器：spawn 参数数组，禁止 shell，支持取消。 */
const defaultRunner: SttRunner = (command, args, options) =>
  new Promise((resolve, reject) => {
    const signal = options.signal
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('已取消'))
      return
    }
    const child = spawn(command, [...args], { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const onAbort = (): void => {
      try {
        child.kill()
      } catch {
        // 进程已退出：无需再杀。
      }
      reject(signal?.reason instanceof Error ? signal.reason : new Error('已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort)
    }
    child.stdout.on('data', (chunk: Buffer) => {
      stdout = (stdout + chunk.toString()).slice(-8000)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-8000)
    })
    child.once('error', (error: Error) => {
      cleanup()
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new Error(`未找到可执行文件「${command}」（ENOENT）`))
        return
      }
      reject(new Error(`「${command}」启动失败：${error.message}`))
    })
    child.once('close', (code) => {
      cleanup()
      resolve({ code: code ?? 1, stdout, stderr })
    })
  })

/** 默认文件读取器：Buffer 本身就是 Uint8Array。 */
const defaultReadFile: SttReadFile = path => readFileBytes(path)

/**
 * 解析 whisper CLI 产出的 JSON（`--output-json`）。
 * 只接受提供方真实给出的字段：没有 `text` 就报错，绝不从分段拼造文本。
 * @param raw - JSON 原文。
 * @returns 文本、分段与可选语言。
 */
function parseWhisperJson(raw: string): { text: string; segments: SttSegment[]; language?: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('whisper 输出的 JSON 无法解析')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('whisper 输出的 JSON 不是对象')
  }
  const record = parsed as Record<string, unknown>
  const text = typeof record.text === 'string' ? record.text.trim() : ''
  const segments: SttSegment[] = []
  if (Array.isArray(record.segments)) {
    for (const item of record.segments) {
      if (item === null || typeof item !== 'object') continue
      const segment = item as Record<string, unknown>
      const start = typeof segment.start === 'number' ? segment.start : Number(segment.start)
      const end = typeof segment.end === 'number' ? segment.end : Number(segment.end)
      if (!Number.isFinite(start) || !Number.isFinite(end) || typeof segment.text !== 'string') continue
      segments.push({ start, end, text: segment.text.trim() })
    }
  }
  const language = typeof record.language === 'string' && record.language.trim() ? record.language.trim() : undefined
  if (!text) throw new Error('whisper 没有返回文本（JSON 中 text 为空）')
  return { text, segments, ...(language === undefined ? {} : { language }) }
}

/** 本机 whisper 通道：在临时输出目录跑 CLI，再读回 JSON。 */
async function transcribeLocal(input: SttInput, runner: SttRunner, readFile: SttReadFile): Promise<SttResult> {
  const command = whisperCommand()
  const language = (input.language ?? '').trim() || 'auto'
  const model = (input.model ?? '').trim() || 'base'
  const dir = await mkdtemp(join(tmpdir(), 'awbotdsh-stt-'))
  try {
    const args = ['--output-json', '--output_dir', dir, '--language', language, '--model', model, input.file]
    const result = await runner(command, args, input.signal === undefined ? {} : { signal: input.signal })
    if (result.code !== 0) {
      throw new Error(`whisper 退出码 ${result.code}：${tail(result.stderr || result.stdout) || '没有输出'}`)
    }
    const name = basename(input.file)
    const stem = basename(input.file, extname(input.file))
    const candidates = [...new Set([join(dir, `${stem}.json`), join(dir, `${name}.json`)])]
    let raw = ''
    let lastError: unknown
    for (const candidate of candidates) {
      try {
        raw = Buffer.from(await readFile(candidate)).toString('utf8')
        break
      } catch (error) {
        lastError = error
      }
    }
    if (!raw) throw new Error(`whisper 没有在输出目录生成 JSON：${describeError(lastError)}`)
    const parsed = parseWhisperJson(raw)
    const reported = input.language ?? parsed.language
    return {
      text: parsed.text,
      ...(parsed.segments.length > 0 ? { segments: parsed.segments } : {}),
      provider: 'whisper-cli',
      ...(reported ? { language: reported } : {}),
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** 远程通道：把文件字节交给注入的回调，并校验它确实返回了文本。 */
async function transcribeRemote(input: SttInput, remote: SttRemote, readFile: SttReadFile): Promise<SttResult> {
  const bytes = await readFile(input.file)
  const result = await remote({
    file: bytes,
    name: basename(input.file),
    ...(input.language === undefined ? {} : { language: input.language }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  if ((result.text ?? '').trim() === '') throw new Error('远程语音识别没有返回文本')
  return { ...result, provider: result.provider.trim() || 'remote' }
}

/**
 * 按顺序尝试语音识别提供方：本机 whisper CLI → 远程网关回调。
 * 每个通道的失败都会被收集；全部失败时抛出包含所有原因与安装提示的错误。
 * @param input - 音频路径、语言、模型与取消信号。
 * @param options - 可注入的 runner / remote / readFile。
 * @returns 第一个成功的识别结果。
 */
export async function transcribe(input: SttInput, options: SttOptions = {}): Promise<SttResult> {
  const file = (input.file ?? '').trim()
  if (!file) throw new Error('请提供待识别的音频文件路径')
  const request: SttInput = { ...input, file }
  const readFile = options.readFile ?? defaultReadFile
  const runner = options.runner === undefined ? defaultRunner : options.runner
  const reasons: string[] = []
  if (runner !== null) {
    try {
      return await transcribeLocal(request, runner, readFile)
    } catch (error) {
      reasons.push(`本机 whisper：${describeError(error)}`)
      request.signal?.throwIfAborted()
    }
  }
  if (options.remote !== undefined) {
    try {
      return await transcribeRemote(request, options.remote, readFile)
    } catch (error) {
      reasons.push(`远程网关：${describeError(error)}`)
      request.signal?.throwIfAborted()
    }
  }
  if (reasons.length === 0) throw new Error(`没有可用的语音识别通道：${INSTALL_HINT}`)
  throw new Error(`语音识别失败（所有通道均不可用）：${reasons.map(reason => `\n- ${reason}`).join('')}\n${INSTALL_HINT}`)
}

/** 把文本裁到预算内；超长时保留前缀并追加截断标记。 */
function truncateText(text: string, max: number): string {
  if (text.length <= max) return text
  if (max <= TRUNCATION_MARK.length) return TRUNCATION_MARK.slice(0, Math.max(0, max))
  return text.slice(0, max - TRUNCATION_MARK.length) + TRUNCATION_MARK
}

/**
 * 把识别结果裁到预算内：`text` 与 `segments` 各自不超过 `max` 个字符。
 * 任一字段被裁剪时，文本末尾带「…（已截断）」标记（分段按累计文本长度保留前缀）。
 * 完全在预算内时原样返回同一个对象。
 * @param result - 原始识别结果。
 * @param max - 每个字段的字符预算，默认 12000。
 * @returns 裁剪后的结果。
 */
export function boundedResult(result: SttResult, max = 12000): SttResult {
  const limit = Math.max(0, Math.floor(max))
  const segments = result.segments ?? []
  let cost = 0
  const kept: SttSegment[] = []
  for (const segment of segments) {
    if (cost + segment.text.length > limit) break
    cost += segment.text.length
    kept.push(segment)
  }
  const textCut = result.text.length > limit
  const segmentsCut = kept.length < segments.length
  if (!textCut && !segmentsCut) return result
  let text = truncateText(result.text, limit)
  if (segmentsCut && text === result.text && text.length + TRUNCATION_MARK.length <= limit) {
    text += TRUNCATION_MARK
  }
  return {
    ...result,
    text,
    ...(result.segments === undefined ? {} : { segments: kept }),
  }
}
