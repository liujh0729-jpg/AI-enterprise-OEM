/**
 * 断点续传下载：移植自 AIPDD `model_asset/download.rs` 的
 * `download_remote_file` / `download_remote_file_once`。
 *
 * - 写入 `<target>.<ext>.part`，完成后原子改名为目标文件；
 * - 已有部分文件时用 `Range: bytes=<已下载>-` 续传，服务器不支持（200 而非 206）则从头写；
 * - 有最大尝试次数、停滞超时与退避重试；
 * - 服务器返回 416 且本地文件已完整时视为成功。
 */
import { appendFile, open, rename, stat, writeFile } from 'node:fs/promises'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

/** 下载参数。 */
export interface ResumableDownloadOptions {
  readonly url: string
  /** 半成品文件路径。 */
  readonly partial: string
  /** 最终目标路径。 */
  readonly target: string
  /** 期望大小；有值时用于判断完成与进度。 */
  readonly expectedSize?: number | undefined
  /** 最大尝试次数（默认 5）。 */
  readonly maxAttempts?: number
  /** 连接 / 停滞超时毫秒（默认 60 秒）。 */
  readonly stallTimeoutMs?: number
  /** 进度回调。 */
  readonly onProgress?: (progress: { downloaded: number; total?: number; attempt: number }) => void
  /** 中止信号。 */
  readonly signal?: AbortSignal | undefined
  /** 测试注入的 fetch。 */
  readonly fetch?: typeof fetch
}

/** 文件长度；不存在时为 0。 */
async function lengthOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size
  } catch {
    return 0
  }
}

/**
 * 下载文件并支持续传。
 * @param options - 地址、路径、期望大小与回调。
 * @returns 目标文件路径。
 */
export async function resumableDownload(options: ResumableDownloadOptions): Promise<string> {
  const doFetch = options.fetch ?? fetch
  const maxAttempts = options.maxAttempts ?? 5
  const stallTimeoutMs = options.stallTimeoutMs ?? 60_000
  await mkdir(dirname(options.partial), { recursive: true })

  if (options.expectedSize !== undefined && await lengthOf(options.partial) === options.expectedSize) {
    await rename(options.partial, options.target)
    return options.target
  }

  let lastError = ''
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await downloadOnce(doFetch, options, stallTimeoutMs, attempt)
      return options.target
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      if (options.signal?.aborted || attempt >= maxAttempts) break
      // 指数退避：1s、2s、4s…最多 30s。
      await new Promise((resolve) => setTimeout(resolve, Math.min(1_000 * 2 ** (attempt - 1), 30_000)))
    }
  }
  throw new Error(`模型下载失败，已重试 ${maxAttempts} 次：${lastError || '未知错误'}`)
}

async function downloadOnce(doFetch: typeof fetch, options: ResumableDownloadOptions, stallTimeoutMs: number, attempt: number): Promise<void> {
  const existing = await lengthOf(options.partial)
  const headers: Record<string, string> = existing > 0 ? { range: `bytes=${existing}-` } : {}
  const timeout = AbortSignal.timeout(stallTimeoutMs)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  const response = await doFetch(options.url, { headers, signal, redirect: 'follow' })
  if (response.status === 416) {
    if (options.expectedSize !== undefined && existing === options.expectedSize) {
      await rename(options.partial, options.target)
      return
    }
    throw new Error('服务器拒绝断点续传，且本地文件未完成')
  }
  if (!response.ok) throw new Error(`模型下载请求返回错误：HTTP ${response.status}`)
  const append = existing > 0 && response.status === 206
  const total = options.expectedSize ?? (response.headers.get('content-length')
    ? Number(response.headers.get('content-length')) + (append ? existing : 0)
    : undefined)
  let downloaded = append ? existing : 0
  if (!append && existing > 0) await writeFile(options.partial, Buffer.alloc(0))
  options.onProgress?.({ downloaded, ...(total !== undefined ? { total } : {}), attempt })
  if (!response.body) {
    const bytes = Buffer.from(await response.arrayBuffer())
    await appendFile(options.partial, bytes)
    options.onProgress?.({ downloaded: bytes.length, ...(total !== undefined ? { total } : {}), attempt })
  } else {
    const file = await open(options.partial, append ? 'a' : 'w')
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        await file.write(chunk)
        downloaded += chunk.length
        options.onProgress?.({ downloaded, ...(total !== undefined ? { total } : {}), attempt })
      }
    } finally {
      await file.close()
    }
  }
  if (total !== undefined && downloaded !== total) {
    throw new Error(`下载内容不完整：期望 ${total} 字节，实际 ${downloaded} 字节`)
  }
  await rename(options.partial, options.target)
}
