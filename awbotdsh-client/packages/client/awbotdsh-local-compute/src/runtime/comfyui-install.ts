/**
 * ComfyUI 便携版安装器：从官方 GitHub Release 下载 Windows 便携包并解压到插件数据目录。
 *
 * - 安装过程在后台执行，状态可轮询（下载字节数 / 解压阶段 / 失败原因）；
 * - .7z 解压优先使用系统 7-Zip，找不到时从 7-zip.org 下载官方 7zr.exe；
 * - 只接受 GitHub 官方地址，安装包完成后清理临时文件。
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { dataRoot } from './diagnose.js'

export type ComfyInstallPhase = 'idle' | 'downloading' | 'extracting' | 'verifying' | 'done' | 'failed' | 'cancelled'

export interface ComfyInstallStatus {
  readonly phase: ComfyInstallPhase
  readonly status: string
  readonly received: number
  readonly total: number | null
  readonly percent: number | null
  readonly dir?: string
  readonly comfyRoot?: string
  readonly error?: string
  readonly startedAt?: number
  readonly updatedAt: number
}

export interface ComfyReleaseSource {
  readonly url: string
  readonly digest?: string
  readonly version?: string
}

export interface ComfyInstallerDependencies {
  readonly platform?: string
  readonly fetch?: typeof fetch
  readonly spawn?: typeof nodeSpawn
  readonly targetDir?: string
  readonly resolveSource?: (fetchFn: typeof fetch) => Promise<ComfyReleaseSource>
}

const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024 * 1024
const SEVEN_ZIPR_URL = 'https://www.7-zip.org/a/7zr.exe'
const ASSET_NAME = 'ComfyUI_windows_portable_nvidia.7z'
const FALLBACK_URL = `https://github.com/Comfy-Org/ComfyUI/releases/latest/download/${ASSET_NAME}`

/** 默认安装根目录：`<dataRoot>/runtimes/comfyui`。 */
export function defaultComfyInstallDir(): string {
  return join(dataRoot(), 'runtimes', 'comfyui')
}

/** 在安装根目录下找 ComfyUI 主目录（包含 main.py）。 */
export function findComfyRootSync(root: string): string | null {
  const candidates = [
    join(root, 'ComfyUI_windows_portable', 'ComfyUI'),
    join(root, 'ComfyUI'),
    root,
  ]
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'main.py'))) return candidate
  }
  return null
}

function validateReleaseUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('ComfyUI 下载地址无效')
  }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com') {
    throw new Error(`ComfyUI 下载地址不在官方 GitHub 域名：${url.hostname}`)
  }
  return url.toString()
}

/**
 * 从 GitHub Release API 解析最新 Windows 便携包地址与摘要；API 不可用时回退到 latest 直链。
 * @param fetchFn - fetch 实现。
 * @returns 下载源。
 */
export async function resolveComfyRelease(fetchFn: typeof fetch = fetch): Promise<ComfyReleaseSource> {
  try {
    const response = await fetchFn('https://api.github.com/repos/Comfy-Org/ComfyUI/releases/latest', {
      headers: { accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(15_000),
      cache: 'no-store',
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const data = await response.json() as {
      tag_name?: unknown
      assets?: Array<{ name?: unknown; browser_download_url?: unknown; digest?: unknown }>
    }
    const assets = Array.isArray(data.assets) ? data.assets : []
    const asset = assets.find((row) => row.name === ASSET_NAME)
      ?? assets.find((row) => typeof row.name === 'string' && /^ComfyUI_windows_portable_nvidia.*\.7z$/i.test(row.name))
    if (asset && typeof asset.browser_download_url === 'string') {
      const rawDigest = typeof asset.digest === 'string' ? asset.digest.trim().toLowerCase() : ''
      const digest = /^sha256:[0-9a-f]{64}$/.test(rawDigest) ? rawDigest.slice(7) : undefined
      return {
        url: validateReleaseUrl(asset.browser_download_url),
        ...(digest ? { digest } : {}),
        ...(typeof data.tag_name === 'string' ? { version: data.tag_name } : {}),
      }
    }
  } catch {
    // API 不可达时使用 latest 直链：下载阶段仍会校验地址与安装包结构。
  }
  return { url: validateReleaseUrl(FALLBACK_URL) }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export class ComfyUIInstaller {
  private status: ComfyInstallStatus = { phase: 'idle', status: '未安装', received: 0, total: null, percent: null, updatedAt: Date.now() }
  private controller: AbortController | null = null
  private readonly fetchFn: typeof fetch
  private readonly spawnFn: typeof nodeSpawn
  private readonly platform: string
  private readonly targetDir: string
  private running: Promise<void> | null = null

  constructor(private readonly deps: ComfyInstallerDependencies = {}) {
    this.fetchFn = deps.fetch ?? fetch
    this.spawnFn = deps.spawn ?? nodeSpawn
    this.platform = deps.platform ?? process.platform
    this.targetDir = deps.targetDir ?? defaultComfyInstallDir()
  }

  getStatus(): ComfyInstallStatus {
    return { ...this.status }
  }

  /** 已安装的 ComfyUI 主目录（含 main.py）。 */
  installedRoot(): string | null {
    return findComfyRootSync(this.targetDir)
  }

  private setStatus(next: Partial<ComfyInstallStatus> & { phase: ComfyInstallPhase; status: string }): void {
    this.status = { ...this.status, ...next, updatedAt: Date.now() }
  }

  /** 取消进行中的安装。 */
  cancel(): ComfyInstallStatus {
    if (!['downloading', 'extracting', 'verifying'].includes(this.status.phase)) return this.getStatus()
    this.controller?.abort(new Error('已取消安装'))
    return this.getStatus()
  }

  /**
   * 开始后台安装；立即返回当前状态，进度通过 getStatus 轮询。
   * @returns 初始状态。
   */
  async start(): Promise<ComfyInstallStatus> {
    if (this.platform !== 'win32') throw new Error('ComfyUI 一键安装目前仅支持 Windows')
    if (['downloading', 'extracting', 'verifying'].includes(this.status.phase)) {
      throw new Error('已有 ComfyUI 安装任务正在进行，请等待完成')
    }
    const controller = new AbortController()
    this.controller = controller
    const startedAt = Date.now()
    await mkdir(this.targetDir, { recursive: true })
    this.status = {
      phase: 'downloading', status: '准备下载 ComfyUI', received: 0, total: null, percent: 0,
      dir: this.targetDir, startedAt, updatedAt: Date.now(),
    }
    const run = this.run(this.targetDir, controller, startedAt)
      .finally(() => {
        if (this.controller === controller) this.controller = null
        this.running = null
      })
    this.running = run
    return this.getStatus()
  }

  /** 等待当前安装结束（测试与脚本使用）。 */
  async settled(): Promise<ComfyInstallStatus> {
    await this.running
    return this.getStatus()
  }

  private async run(dir: string, controller: AbortController, startedAt: number): Promise<void> {
    const temp = join(dir, '.dsh-comfyui-install')
    const archive = join(temp, 'comfyui.7z')
    try {
      const source = await (this.deps.resolveSource?.(this.fetchFn) ?? resolveComfyRelease(this.fetchFn))
      const url = validateReleaseUrl(source.url)
      await this.download(dir, url, archive, controller, source.digest)
      if (controller.signal.aborted) throw new Error('已取消安装')
      this.setStatus({ phase: 'extracting', status: '正在解压 ComfyUI', percent: null })
      const extractor = await this.sevenZip()
      await this.extract(extractor, archive, dir, controller)
      this.setStatus({ phase: 'verifying', status: '正在校验安装', percent: null })
      const comfyRoot = findComfyRootSync(dir)
      if (!comfyRoot) throw new Error('解压完成，但目录里没有 ComfyUI（缺少 main.py）')
      this.setStatus({ phase: 'done', status: 'ComfyUI 安装完成', percent: 100, comfyRoot, dir, startedAt })
      await rm(temp, { recursive: true, force: true }).catch(() => undefined)
    } catch (error) {
      const cancelled = controller.signal.aborted
      const message = cancelled
        ? 'ComfyUI 安装已取消'
        : error instanceof Error ? error.message : String(error)
      this.setStatus({
        phase: cancelled ? 'cancelled' : 'failed',
        status: `ComfyUI 安装失败：${message}`,
        error: message,
        percent: null,
      })
      await rm(archive, { force: true }).catch(() => undefined)
    }
  }

  private async download(
    dir: string,
    url: string,
    archive: string,
    controller: AbortController,
    expectedDigest?: string,
  ): Promise<void> {
    const temp = join(dir, '.dsh-comfyui-install')
    await mkdir(temp, { recursive: true })
    const response = await this.fetchFn(url, { signal: controller.signal, redirect: 'follow' })
      .catch((error: unknown) => {
        throw new Error(`下载失败：${error instanceof Error ? error.message : String(error)}`)
      })
    if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`)
    if (!response.body) throw new Error('下载失败：响应没有内容')
    const totalHeader = Number(response.headers.get('content-length') || 0)
    const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : null
    this.setStatus({ phase: 'downloading', status: '正在下载 ComfyUI', received: 0, total, percent: 0 })
    const handle = createWriteStream(archive)
    const hash = createHash('sha256')
    const reader = response.body.getReader()
    let received = 0
    let lastPercent = 0
    const opened = new Promise<void>((resolve, reject) => {
      handle.once('open', () => resolve())
      handle.once('error', reject)
    })
    await opened
    try {
      for (;;) {
        if (controller.signal.aborted) throw new Error('已取消安装')
        const { done, value } = await reader.read()
        if (done) break
        received += value.byteLength
        if (received > MAX_ARCHIVE_BYTES) throw new Error('安装包超过 20 GB，已停止下载')
        hash.update(value)
        const ok = handle.write(value)
        if (!ok) await new Promise<void>((resolve) => { handle.once('drain', () => { resolve() }) })
        const percent = total && total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : null
        if (percent === null || percent >= lastPercent + 1) {
          if (percent !== null) lastPercent = percent
          this.setStatus({
            phase: 'downloading',
            status: percent === null ? '正在下载 ComfyUI' : `正在下载 ComfyUI ${percent}%`,
            received,
            total,
            percent,
          })
        }
      }
    } finally {
      await new Promise<void>((resolve) => handle.end(() => resolve()))
    }
    if (expectedDigest) {
      const actual = hash.digest('hex')
      if (actual.toLowerCase() !== expectedDigest.toLowerCase()) {
        throw new Error(`ComfyUI 安装包校验失败：sha256 ${actual} 与发布摘要不一致`)
      }
    }
  }

  private async sevenZip(): Promise<string> {
    const candidates = [
      process.env.SEVEN_ZIP_PATH || '',
      join(process.env.ProgramFiles || '', '7-Zip', '7z.exe'),
      join(process.env['ProgramFiles(x86)'] || '', '7-Zip', '7z.exe'),
      join(process.env.LOCALAPPDATA || '', 'Programs', '7-Zip', '7z.exe'),
    ].filter(Boolean)
    for (const candidate of candidates) {
      if (await exists(candidate)) return candidate
    }
    const bundled = join(dataRoot(), 'bin', '7zr.exe')
    if (await exists(bundled)) {
      const info = await stat(bundled)
      if (info.size > 100_000) return bundled
      await rm(bundled, { force: true })
    }
    await mkdir(join(dataRoot(), 'bin'), { recursive: true })
    const response = await this.fetchFn(SEVEN_ZIPR_URL, { signal: AbortSignal.timeout(120_000), redirect: 'follow' })
    if (!response.ok || !response.body) throw new Error(`下载 7zr.exe 失败：HTTP ${response.status}`)
    await mkdir(join(dataRoot(), 'bin'), { recursive: true })
    const handle = createWriteStream(bundled)
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const ok = handle.write(value)
      if (!ok) await new Promise<void>((resolve) => { handle.once('drain', () => { resolve() }) })
    }
    await new Promise<void>((resolve) => handle.end(() => resolve()))
    if (!await exists(bundled) || (await stat(bundled)).size < 100_000) {
      throw new Error('7zr.exe 下载不完整，无法解压 ComfyUI')
    }
    return bundled
  }

  private async extract(command: string, archive: string, dir: string, controller: AbortController): Promise<void> {
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const child = this.spawnFn(command, ['x', `-o${dir}`, '-y', archive], {
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stderr = ''
      child.stderr?.on('data', (chunk: unknown) => { stderr = `${stderr}${String(chunk)}`.slice(-4000) })
      const abort = (): void => { child.kill() }
      controller.signal.addEventListener('abort', abort, { once: true })
      child.once('error', (error) => {
        controller.signal.removeEventListener('abort', abort)
        rejectPromise(new Error(`无法执行解压命令：${error.message}`))
      })
      child.once('close', (code) => {
        controller.signal.removeEventListener('abort', abort)
        if (controller.signal.aborted) rejectPromise(new Error('已取消安装'))
        else if (code !== 0) rejectPromise(new Error(`解压失败（退出码 ${code}）${stderr ? `：${stderr.slice(0, 400)}` : ''}`))
        else resolvePromise()
      })
    })
  }
}
