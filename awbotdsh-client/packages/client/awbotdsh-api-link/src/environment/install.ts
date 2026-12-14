import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { open, chmod, copyFile, cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { dshHome, existsFile, prependInstalledTools, toolsDir } from './probe.js'
import { detectAndroidSdk, wechatCliCandidates } from './scanner.js'
import { strOf } from '../core/json.js'


const exec = promisify(execFile)
const MAX_DOWNLOAD = 600 * 1024 * 1024
/** 单次下载的总超时：GitHub 被墙时 fetch 会一直挂着，让面板看起来「点了没反应」。 */
const DOWNLOAD_TIMEOUT_MS = 150_000

/**
 * 官方下载源白名单（主机 + 路径前缀）：所有下载都必须先命中这里。
 * 版本清单、发布 API、下载跳转里拿到的地址都是外部数据，不允许拼出白名单外的地址。
 */
const OFFICIAL_DOWNLOAD_SOURCES: ReadonlyArray<{ host: string; prefix: string }> = [
  { host: 'nodejs.org', prefix: '/dist/' },
  { host: 'registry.npmmirror.com', prefix: '/-/binary/' },
  { host: 'github.com', prefix: '/' },
  { host: 'api.github.com', prefix: '/repos/' },
  { host: 'files.pythonhosted.org', prefix: '/' },
  { host: 'pypi.org', prefix: '/pypi/' },
  { host: 'www.gyan.dev', prefix: '/ffmpeg/builds/' },
  { host: 'aka.ms', prefix: '/download-jdk/' },
  { host: 'ollama.com', prefix: '/download/' },
  { host: 'dl.google.com', prefix: '/android/repository/' },
  { host: 'storage.flutter-io.cn', prefix: '/flutter_infra_release/releases/' },
  { host: 'dldir1.qq.com', prefix: '/WechatWebDev/release/' },
  { host: 'devtools.wxqcloud.qq.com.cn', prefix: '/WechatWebDev/release/' },
]

function httpsUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' ? parsed : null
  } catch {
    return null
  }
}

/** 下载地址是否落在官方白名单里（https + 预期域名 + 预期路径前缀）。 */
export function isOfficialDownloadUrl(raw: string): boolean {
  const parsed = httpsUrl(raw)
  if (!parsed) return false
  return OFFICIAL_DOWNLOAD_SOURCES.some(source => source.host === parsed.hostname && parsed.pathname.startsWith(source.prefix))
}

function assertOfficialDownloadUrl(raw: string): void {
  if (isOfficialDownloadUrl(raw)) return
  throw new Error(`下载地址不在官方白名单，已拒绝：${raw.slice(0, 300)}（请检查网络代理是否改写了下载地址）`)
}

export interface InstallResult {
  id: string
  path: string
  version: string
  detail: string
}

/** 下载一个官方安装包到临时文件；非白名单地址在联网前就拒绝。 */
export async function download(
  url: string,
  destination: string,
  signal: AbortSignal,
  timeoutMs: number = DOWNLOAD_TIMEOUT_MS,
): Promise<void> {
  assertOfficialDownloadUrl(url)
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    redirect: 'follow',
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`下载失败（HTTP ${response.status}）：${url}`)
  const length = Number(response.headers.get('content-length') || 0)
  if (length > MAX_DOWNLOAD) throw new Error(`安装包超过 600MB：${url}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.byteLength > MAX_DOWNLOAD) throw new Error(`安装包超过 600MB：${url}`)
  await writeFile(destination, bytes)
}

/** 流式下载大安装包：Ollama 安装器约 1GB，不能整包读进内存。 */
async function downloadStreaming(
  url: string,
  destination: string,
  signal: AbortSignal,
  maxBytes: number,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
): Promise<void> {
  assertOfficialDownloadUrl(url)
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    redirect: 'follow',
    cache: 'no-store',
  })
  if (!response.ok || !response.body) throw new Error(`下载失败（HTTP ${response.status}）：${url}`)
  const declared = Number(response.headers.get('content-length') || 0)
  if (declared > maxBytes) throw new Error(`安装包超过 ${Math.round(maxBytes / 1024 ** 3)}GB：${url}`)
  const handle = await open(destination, 'w')
  try {
    let total = 0
    for await (const chunk of response.body) {
      const bytes = chunk as Uint8Array
      total += bytes.byteLength
      if (total > maxBytes) throw new Error(`安装包超过 ${Math.round(maxBytes / 1024 ** 3)}GB：${url}`)
      await handle.write(bytes)
    }
  } finally {
    await handle.close()
  }
}

async function extract(archive: string, directory: string, timeoutMs = 180_000, signal?: AbortSignal): Promise<void> {
  await mkdir(directory, { recursive: true })
  try {
    await exec('tar', ['-xf', archive, '-C', directory], {
      windowsHide: true,
      timeout: timeoutMs,
      ...(signal ? { signal } : {}),
    })
  } catch (error) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : error
    throw new Error(`解压失败（需要系统 tar）：${error instanceof Error ? error.message : String(error)}`)
  }
}

async function findFile(root: string, name: string): Promise<string> {
  const entries = await readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) {
      const nested = await findFile(path, name).catch(() => '')
      if (nested) return nested
    } else if (entry.name.toLowerCase() === name.toLowerCase()) {
      return path
    }
  }
  return ''
}

/** 版本号只用于展示：取不到（含 spawn 同步抛错）就返回空串，不影响安装结果。 */
async function versionOf(command: string, args: string[]): Promise<string> {
  try {
    const result = await exec(command, args, { windowsHide: true, timeout: 20_000 })
    return strOf(result.stdout || result.stderr).split(/\r?\n/).find(Boolean)?.trim().slice(0, 120) || ''
  } catch {
    return ''
  }
}

/** uv 官方发行版只挂在 GitHub；PyPI 上的 win_amd64 wheel 内含同一个 uv.exe，作为备用源。 */
async function pypiUvWheelUrls(signal: AbortSignal): Promise<string[]> {
  try {
    const response = await fetch('https://pypi.org/pypi/uv/json', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      cache: 'no-store',
    })
    if (!response.ok) return []
    const data = await response.json() as { urls?: Array<{ filename?: unknown; url?: unknown }> }
    return (data.urls ?? [])
      .filter(file => typeof file.filename === 'string' && /win_amd64\.whl$/i.test(file.filename) && typeof file.url === 'string')
      .map(file => strOf(file.url))
      .filter(url => isOfficialDownloadUrl(url))
      .slice(0, 2)
  } catch {
    return []
  }
}

export type ArchiveToolId = 'node' | 'ffmpeg' | 'uv'

async function archiveUrls(id: ArchiveToolId, signal: AbortSignal): Promise<string[]> {
  if (id === 'node') {
    return [
      'https://nodejs.org/dist/v22.14.0/node-v22.14.0-win-x64.zip',
      'https://registry.npmmirror.com/-/binary/node/v22.14.0/node-v22.14.0-win-x64.zip',
    ]
  }
  if (id === 'uv') {
    return [
      'https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip',
      ...await pypiUvWheelUrls(signal),
    ]
  }
  return [
    'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
    'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
  ]
}

/**
 * 归档安装的下载/解压入口：生产实现走官方白名单下载与系统 tar。
 * 测试注入 fake，用来验证取消清理、临时目录与解压后校验，不联网、不真正执行安装包。
 */
export interface ArchiveInstallIo {
  urls(id: ArchiveToolId, signal: AbortSignal): Promise<string[]>
  download(url: string, destination: string, signal: AbortSignal, timeoutMs?: number): Promise<void>
  extract(archive: string, directory: string, timeoutMs?: number, signal?: AbortSignal): Promise<void>
  target(id: ArchiveToolId): string
  temp(id: ArchiveToolId): string
}

export const archiveInstallIo: ArchiveInstallIo = {
  urls: archiveUrls,
  download: (url, destination, signal, timeoutMs) => download(url, destination, signal, timeoutMs),
  extract: (archive, directory, timeoutMs, signal) => extract(archive, directory, timeoutMs, signal),
  target: id => join(toolsDir(), id),
  temp: id => join(dshHome(), 'awbotdsh-link', 'downloads', `${id}-${Date.now()}`),
}

export async function installArchive(
  id: ArchiveToolId,
  signal: AbortSignal,
  io: ArchiveInstallIo = archiveInstallIo,
): Promise<InstallResult> {
  if (process.platform !== 'win32') {
    throw new Error('当前平台暂不支持一键安装；请在系统中安装后重新检测')
  }
  const target = io.target(id)
  const temp = io.temp(id)
  const archive = join(temp, `${id}.zip`)
  /** FFmpeg 发行包约 100MB，150 秒总超时在国内网络下经常不够。 */
  const timeoutMs = id === 'ffmpeg' ? 10 * 60_000 : undefined
  await mkdir(temp, { recursive: true })
  try {
    let downloaded = false
    const failures: string[] = []
    for (const url of await io.urls(id, signal)) {
      try {
        await io.download(url, archive, signal, timeoutMs)
        downloaded = true
        break
      } catch (error: unknown) {
        signal.throwIfAborted()
        failures.push(`${url}：${error instanceof Error ? error.message : String(error)}`)
        await rm(archive, { force: true })
      }
    }
    if (!downloaded) throw new Error(`所有下载源都失败（需要能访问 GitHub、PyPI 或镜像）：${failures.join('；').slice(0, 400)}`)
    await io.extract(archive, temp, undefined, signal)
    await rm(target, { recursive: true, force: true })
    await mkdir(target, { recursive: true })
    if (id === 'ffmpeg') {
      const ffmpeg = await findFile(temp, 'ffmpeg.exe')
      const ffprobe = await findFile(temp, 'ffprobe.exe')
      if (!ffmpeg || !ffprobe) throw new Error('FFmpeg 安装包里没有 ffmpeg.exe / ffprobe.exe')
      await copyFile(ffmpeg, join(target, 'ffmpeg.exe'))
      await copyFile(ffprobe, join(target, 'ffprobe.exe'))
      const license = await findFile(temp, 'LICENSE.txt')
      if (license) await copyFile(license, join(target, 'FFMPEG-LICENSE.txt'))
    } else if (id === 'node') {
      // 整份 Node 发行版：保留 npm/npx，后续 HyperFrames 等组件可直接用本地 npm 安装。
      const nodeExe = await findFile(temp, 'node.exe')
      if (!nodeExe) throw new Error('node 安装包里没有 node.exe')
      const root = dirname(nodeExe)
      for (const entry of await readdir(root, { withFileTypes: true })) {
        await cp(join(root, entry.name), join(target, entry.name), { recursive: entry.isDirectory(), force: true })
      }
    } else {
      const found = await findFile(temp, 'uv.exe')
      if (!found) throw new Error('uv 安装包里没有 uv.exe')
      await copyFile(found, join(target, 'uv.exe'))
    }
    prependInstalledTools()
    const command = join(target, id === 'node' ? 'node.exe' : id === 'uv' ? 'uv.exe' : 'ffmpeg.exe')
    if (!await existsFile(command)) {
      throw new Error(`${id} 已解压但没有找到 ${basename(command)}：请重试或从官方渠道手动安装`)
    }
    const version = await versionOf(command, id === 'ffmpeg' ? ['-version'] : ['--version'])
    return { id, path: command, version, detail: `${id} 已安装到 ${target}` }
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function installPython(signal: AbortSignal): Promise<InstallResult> {
  let uv = join(toolsDir(), 'uv', 'uv.exe')
  try {
    await stat(uv)
  } catch {
    await installArchive('uv', signal)
  }
  uv = join(toolsDir(), 'uv', 'uv.exe')
  prependInstalledTools()
  const result = await exec(uv, ['python', 'install', '3.12'], {
    windowsHide: true,
    timeout: 10 * 60_000,
    signal,
    env: {
      ...process.env,
      PATH: [join(toolsDir(), 'uv'), join(toolsDir(), 'node'), process.env.PATH || ''].filter(Boolean).join(';'),
    },
  })
  const find = await exec(uv, ['python', 'find', '3.12'], { windowsHide: true, timeout: 30_000, signal }).catch(() => ({ stdout: '' }))
  const path = strOf(find.stdout).trim().split(/\r?\n/)[0] || ''
  // uv 成功退出但找不到解释器时不能当成装好了：面板会一直显示缺失，用户不知道发生了什么。
  if (!path) throw new Error('uv 已执行 python install，但没有返回解释器路径：请运行 uv python list 检查，或重试')
  return { id: 'python', path, version: strOf(result.stdout).trim().slice(0, 160), detail: 'Python 3.12 已由 uv 安装' }
}

async function hasProducer(dir: string): Promise<boolean> {
  return await stat(join(dir, 'node_modules', '@hyperframes', 'producer', 'package.json'))
    .then(info => info.isFile())
    .catch(() => false)
}

/** 用本机/随包 npm 安装 HyperFrames producer；没有 npm 时给出可行动的错误。 */
async function installHyperframesWithNpm(target: string, signal: AbortSignal): Promise<void> {
  const bundledNode = join(toolsDir(), 'node', 'node.exe')
  const bundledNpmCli = join(toolsDir(), 'node', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const run = async (args: string[]): Promise<void> => {
    const options = { windowsHide: true, timeout: 15 * 60_000, maxBuffer: 8 * 1024 * 1024, signal }
    if (await existsFile(bundledNode) && await existsFile(bundledNpmCli)) {
      await exec(bundledNode, [bundledNpmCli, ...args], options)
      return
    }
    if (process.platform === 'win32') {
      // cmd.exe /c 的每个参数必须分开传：Node 会自动给含空格的路径加引号；
      // 手工拼成一整条带引号的命令会被 cmd 的 /s 规则改坏。
      await exec('cmd.exe', ['/d', '/s', '/c', 'npm', ...args], options)
      return
    }
    await exec('npm', args, options)
  }
  const failureDetail = (error: unknown): string => {
    const fields = error instanceof Error
      ? error as Error & { stderr?: unknown; stdout?: unknown }
      : undefined
    const text = [fields?.stderr, fields?.stdout, fields?.message, typeof error === 'string' ? error : '']
      .map(value => typeof value === 'string' ? value.trim() : '')
      .filter(Boolean)
    return (text[0] ?? '未知错误').slice(0, 400)
  }
  // latest 发布过一次依赖断版的包（producer 0.10.40 依赖未发布的 core 0.10.40），
  // 失败时回退到依赖齐全的 0.10.39。
  const specs = ['@hyperframes/producer@latest', '@hyperframes/producer@0.10.39']
  const registries: Array<string | undefined> = ['https://registry.npmmirror.com', undefined]
  let lastError: unknown
  for (const spec of specs) {
    for (const registry of registries) {
      const args = ['install', '--prefix', target, '--no-audit', '--no-fund', '--loglevel=error', spec,
        ...(registry ? ['--registry', registry] : [])]
      try {
        await run(args)
        return
      } catch (error: unknown) {
        signal.throwIfAborted()
        lastError = error
      }
    }
  }
  throw new Error(`npm 安装 @hyperframes/producer 失败：${failureDetail(lastError)}。请确认本机 Node.js（含 npm）可用，或检查 npm 源是否可达。`)
}

async function installHyperframes(signal: AbortSignal): Promise<InstallResult> {
  if (process.platform !== 'win32') throw new Error('当前平台暂不支持一键安装 HyperFrames')
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath || ''
  const target = join(dshHome(), 'awbotdsh-media', 'hyperframes-renderer')
  let source = ''
  for (const candidate of [
    process.env.AWBOTDSH_HYPERFRAMES_DIR || '',
    resources ? join(resources, 'hyperframes-renderer') : '',
  ]) {
    if (candidate && candidate !== target && await hasProducer(candidate)) {
      source = candidate
      break
    }
  }
  if (source) {
    signal.throwIfAborted()
    await rm(target, { recursive: true, force: true })
    await cp(source, target, { recursive: true, force: true })
    if (!await hasProducer(target)) throw new Error('HyperFrames 资源不完整：缺少 @hyperframes/producer，请改用 npm 安装')
    return { id: 'hyperframes', path: target, version: '', detail: 'HyperFrames 已安装到 ' + target }
  }
  if (await hasProducer(target)) return { id: 'hyperframes', path: target, version: '', detail: 'HyperFrames 已就绪' }
  await mkdir(target, { recursive: true })
  await writeFile(join(target, 'package.json'), JSON.stringify({
    name: 'awbotdsh-hyperframes-renderer',
    private: true,
    version: '0.0.0',
    description: 'Local renderer installed by the AWBotDSH environment monitor',
  }, null, 2) + '\n')
  await installHyperframesWithNpm(target, signal)
  if (!await hasProducer(target)) throw new Error('npm 安装完成但缺少 @hyperframes/producer，请重新检测')
  return { id: 'hyperframes', path: target, version: '', detail: 'HyperFrames 已安装到 ' + target }
}

async function installYtDlp(signal: AbortSignal): Promise<InstallResult> {
  const target = join(toolsDir(), 'yt-dlp')
  const binary = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
  const remote = process.platform === 'win32' ? 'yt-dlp.exe' : process.platform === 'darwin' ? 'yt-dlp_macos' : 'yt-dlp_linux'
  const temp = join(dshHome(), 'awbotdsh-link', 'downloads', `yt-dlp-${Date.now()}`)
  await mkdir(temp, { recursive: true })
  try {
    const downloadPath = join(temp, remote)
    await download(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${remote}`, downloadPath, signal)
    // 代理/网关返回的 HTML 错误页也会是 200：用体积挡住，避免把网页当可执行文件装进去。
    const size = await stat(downloadPath).then(info => info.size).catch(() => 0)
    if (size < 1024 * 1024) {
      throw new Error(`yt-dlp 安装包不完整（${size} 字节）：请检查网络或代理后重试`)
    }
    await rm(target, { recursive: true, force: true })
    await mkdir(target, { recursive: true })
    const command = join(target, binary)
    await copyFile(downloadPath, command)
    if (process.platform !== 'win32') await chmod(command, 0o755)
    prependInstalledTools()
    const version = await versionOf(command, ['--version'])
    return { id: 'yt-dlp', path: command, version: version.slice(0, 120), detail: `yt-dlp 已安装到 ${target}` }
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** 安装最新版 Ollama（Windows 官方安装器），随后拉起本机服务。 */
async function installOllama(signal: AbortSignal): Promise<InstallResult> {
  if (process.platform !== 'win32') {
    throw new Error('一键安装 Ollama 目前仅支持 Windows；请从 https://ollama.com/download 安装后重新检测')
  }
  const temp = join(dshHome(), 'awbotdsh-link', 'downloads', `ollama-${Date.now()}`)
  const setup = join(temp, 'OllamaSetup.exe')
  await mkdir(temp, { recursive: true })
  try {
    // 安装器约 1GB：150 秒总超时会在慢网下必然失败，这里给 20 分钟并受取消信号约束。
    await downloadStreaming('https://ollama.com/download/OllamaSetup.exe', setup, signal, 2 * 1024 ** 3, 20 * 60_000)
    await exec(setup, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], {
      windowsHide: true,
      timeout: 15 * 60_000,
      signal,
    })
    const directory = join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama')
    const binary = join(directory, 'ollama.exe')
    if (!await stat(binary).then(info => info.isFile()).catch(() => false)) {
      throw new Error('Ollama 安装完成但未找到 ollama.exe：请手动打开 Ollama 后再重新检测')
    }
    spawn(binary, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
    const version = await versionOf(binary, ['--version'])
    return { id: 'ollama', path: binary, version, detail: `Ollama 已安装到 ${directory}` }
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * GitHub 发布 API 给出的资产地址必须是 github.com/<repo>/releases/download/ 下的 https 地址；
 * API 返回的外部数据不能直接把下载引到白名单外。空串表示拒绝。
 */
export function githubReleaseDownloadUrl(repo: string, value: unknown): string {
  const raw = strOf(value).trim()
  const parsed = httpsUrl(raw)
  if (!parsed || parsed.hostname !== 'github.com') return ''
  if (!parsed.pathname.startsWith(`/${repo}/releases/download/`)) return ''
  return parsed.toString()
}

async function githubReleaseAsset(repo: string, pattern: RegExp, signal: AbortSignal): Promise<string> {
  const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    headers: { accept: 'application/vnd.github+json' },
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`读取最新版本失败（HTTP ${response.status}）：${repo}`)
  const data = await response.json() as { assets?: Array<{ name?: unknown; browser_download_url?: unknown }> }
  const asset = (data.assets ?? []).find(file => typeof file.name === 'string' && pattern.test(file.name) && typeof file.browser_download_url === 'string')
  if (!asset) throw new Error(`${repo} 最新发布里没有匹配 ${pattern} 的安装包`)
  const url = githubReleaseDownloadUrl(repo, asset.browser_download_url)
  if (!url) {
    throw new Error(`${repo} 的最新发布给出了非官方下载地址：${strOf(asset.browser_download_url).slice(0, 200)}`)
  }
  return url
}

/** MinGit：免安装的 Git 发行版，只包含命令行与必要组件。 */
async function installGit(signal: AbortSignal): Promise<InstallResult> {
  if (process.platform !== 'win32') throw new Error('一键安装 Git 目前仅支持 Windows；请用系统包管理器安装后重新检测')
  const url = await githubReleaseAsset('git-for-windows/git', /^MinGit-\d+\.\d+\.\d+-64-bit\.zip$/i, signal)
  const target = join(toolsDir(), 'git')
  const temp = join(dshHome(), 'awbotdsh-link', 'downloads', `git-${Date.now()}`)
  const archive = join(temp, 'mingit.zip')
  await mkdir(temp, { recursive: true })
  try {
    await download(url, archive, signal, 10 * 60_000)
    await extract(archive, temp, 180_000, signal)
    const cmdGit = join(temp, 'cmd', 'git.exe')
    const gitExe = await existsFile(cmdGit) ? cmdGit : await findFile(temp, 'git.exe')
    if (!gitExe) throw new Error('MinGit 安装包里没有 git.exe')
    const cmdDir = dirname(gitExe)
    const root = basename(cmdDir).toLowerCase() === 'cmd' ? dirname(cmdDir) : dirname(dirname(cmdDir))
    await rm(target, { recursive: true, force: true })
    await cp(root, target, { recursive: true, force: true })
    prependInstalledTools()
    const command = join(target, 'cmd', 'git.exe')
    const version = await versionOf(command, ['--version'])
    return { id: 'git', path: command, version, detail: `Git 已安装到 ${target}` }
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Microsoft OpenJDK 17：安卓 Gradle 构建的默认 JDK。 */
async function installAndroidJdk(signal: AbortSignal): Promise<InstallResult> {
  if (process.platform !== 'win32') throw new Error('一键安装 JDK 目前仅支持 Windows；请从 https://learn.microsoft.com/java/openjdk/download 安装后重新检测')
  const target = join(toolsDir(), 'android-jdk')
  const temp = join(dshHome(), 'awbotdsh-link', 'downloads', `android-jdk-${Date.now()}`)
  const archive = join(temp, 'jdk.zip')
  await mkdir(temp, { recursive: true })
  try {
    await download('https://aka.ms/download-jdk/microsoft-jdk-17-windows-x64.zip', archive, signal, 10 * 60_000)
    await extract(archive, temp, 10 * 60_000, signal)
    const javaExe = await findFile(temp, 'java.exe')
    if (!javaExe) throw new Error('JDK 安装包里没有 java.exe')
    const root = dirname(dirname(javaExe))
    await rm(target, { recursive: true, force: true })
    await cp(root, target, { recursive: true, force: true })
    prependInstalledTools()
    const command = join(target, 'bin', 'java.exe')
    const version = await versionOf(command, ['-version'])
    return { id: 'android-jdk', path: command, version, detail: `JDK 已安装到 ${target}` }
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Google 官方 SDK 仓库清单：cmdline-tools 与平台包的下载地址都以它为准。 */
const ANDROID_REPOSITORY_INDEX = 'https://dl.google.com/android/repository/repository2-3.xml'
/** Google APIs 系统镜像清单：AVD 用的 system-images 包名从它核对。 */
const ANDROID_SYSTEM_IMAGE_INDEX = 'https://dl.google.com/android/repository/sys-img/google_apis/sys-img2-3.xml'
/** 只接受官方分发域名：清单里的 url 是相对文件名，按这个根拼绝对地址。 */
const ANDROID_DOWNLOAD_ROOT = 'https://dl.google.com/android/repository/'
/** 清单不可达时的兜底：2026-12 从 repository2-3.xml 核对的 cmdline-tools 24.0 Windows 包。 */
const ANDROID_CMDLINE_TOOLS_FALLBACK: AndroidCommandLineToolsPick = {
  url: 'https://dl.google.com/android/repository/commandlinetools-win-17093898_latest.zip',
  revision: '24.0',
}
/** sdkmanager 包路径：取自官方清单 stable 渠道（platform-tools、platforms;android-35、build-tools;35.0.0）。 */
const ANDROID_SDK_PACKAGES = ['platform-tools', 'platforms;android-35', 'build-tools;35.0.0'] as const
/** 官方系统镜像：清单里 system-images;android-35;google_apis;x86_64 是 stable 渠道。 */
const ANDROID_SYSTEM_IMAGE = 'system-images;android-35;google_apis;x86_64'
/** 模拟器 AVD 名字：固定一个，便于重复安装时跳过创建。 */
const ANDROID_AVD_NAME = 'awbotdsh'

/** 官方清单选出的 cmdline-tools 包：Windows 下载地址与版本号。 */
export interface AndroidCommandLineToolsPick {
  /** 官方清单解析出的 Windows 下载地址（dl.google.com）。 */
  url: string
  /** cmdline-tools 版本号，例如 24.0。 */
  revision: string
}

/** 把清单切成一堆 remotePackage 文本块，避免为几十万字节的清单引入 XML 依赖。 */
function remotePackageBlocks(xml: string): string[] {
  const blocks: string[] = []
  let cursor = 0
  for (;;) {
    const start = xml.indexOf('<remotePackage ', cursor)
    if (start < 0) break
    const end = xml.indexOf('</remotePackage>', start)
    if (end < 0) break
    blocks.push(xml.slice(start, end))
    cursor = end + 1
  }
  return blocks
}

function packagePathOf(block: string): string {
  return /^<remotePackage\s[^>]*path="([^"]+)"/.exec(block)?.[1] ?? ''
}

function revisionOf(block: string): string {
  const matched = /<revision>\s*<major>(\d+)<\/major>(?:\s*<minor>(\d+)<\/minor>)?(?:\s*<micro>(\d+)<\/micro>)?/.exec(block)
  return [matched?.[1], matched?.[2], matched?.[3]].filter((part): part is string => Boolean(part)).join('.')
}

function channelOf(block: string): string {
  return [...block.matchAll(/<channelRef ref="([^"]+)"/g)].at(-1)?.[1] ?? ''
}

/** 取 Windows x64 归档的相对文件名；其它宿主平台与架构一律跳过。 */
function windowsArchiveUrl(block: string): string {
  for (const archive of block.matchAll(/<archive>([\s\S]*?)<\/archive>/g)) {
    const body = archive[1] ?? ''
    if (!/<host-os>\s*windows\s*<\/host-os>/i.test(body)) continue
    const arch = /<host-arch>\s*([^<\s]+)\s*<\/host-arch>/i.exec(body)?.[1] ?? ''
    if (arch && !/^(x64|x86_64)$/i.test(arch)) continue
    const url = /<url>\s*([^<\s]+)\s*<\/url>/i.exec(body)?.[1] ?? ''
    if (url) return url
  }
  return ''
}

/** 相对文件名 → 官方绝对地址；非 https、非 dl.google.com/android/repository/ 一律拒绝。 */
function officialDownloadUrl(raw: string): string {
  if (!raw) return ''
  let absolute: string
  try {
    absolute = new URL(raw, ANDROID_DOWNLOAD_ROOT).toString()
  } catch {
    return ''
  }
  return isOfficialDownloadUrl(absolute) ? absolute : ''
}

/**
 * 从官方 repository2-3.xml 里选 cmdline-tools 的 Windows 包：
 * 优先 `cmdline-tools;latest`，没有 Windows 归档时按清单顺序退回其它稳定版本。
 */
export function pickCommandLineToolsArchive(xml: string): AndroidCommandLineToolsPick | null {
  const candidates = remotePackageBlocks(xml)
    .map(block => ({ path: packagePathOf(block), block }))
    .filter(entry => entry.path === 'cmdline-tools;latest' || /^cmdline-tools;\d+\.\d+$/.test(entry.path))
  const latest = candidates.find(entry => entry.path === 'cmdline-tools;latest')
  const ordered = latest ? [latest, ...candidates.filter(entry => entry.path !== 'cmdline-tools;latest')] : candidates
  for (const entry of ordered) {
    const url = officialDownloadUrl(windowsArchiveUrl(entry.block))
    if (!url) continue
    return { url, revision: revisionOf(entry.block) }
  }
  return null
}

/** 从官方 sys-img2-3.xml 里确认系统镜像包存在且在 stable 渠道，返回 sdkmanager 包路径。 */
export function pickSystemImage(xml: string, apiLevel: number, tag: string, abi: string): { path: string; revision: string } | null {
  const wanted = `system-images;android-${apiLevel};${tag};${abi}`
  for (const block of remotePackageBlocks(xml)) {
    if (packagePathOf(block) !== wanted) continue
    const channel = channelOf(block)
    if (channel && channel !== 'channel-0') continue
    const archive = /<archive>([\s\S]*?)<\/archive>/.exec(block)?.[1] ?? ''
    if (Number(/<size>\s*(\d+)\s*<\/size>/i.exec(archive)?.[1] ?? 0) <= 0) continue
    return { path: wanted, revision: revisionOf(block) }
  }
  return null
}

interface BatchOptions {
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  /** 交互提示的应答内容：许可证输入 y、AVD 自定义硬件输入 no。 */
  stdin?: string
  signal?: AbortSignal
}

/**
 * 拼 cmd.exe 的命令行：每个参数各自包一对引号（cmd 在引号内不解释 & | < > ^ 等元字符），
 * 整条再交给 runBatch 加一层外层引号。引号/换行无法安全表达，直接拒绝。
 */
export function buildBatchCommandLine(script: string, args: readonly string[]): string {
  return [script, ...args].map((value) => {
    if (/["\r\n\0]/.test(value)) throw new Error(`安装命令参数包含非法字符，已拒绝：${value.slice(0, 200)}`)
    return `"${value}"`
  }).join(' ')
}

/** 结束整个进程树：cmd.exe 只是外壳，sdkmanager/avdmanager 真正干活的是 java 子进程。 */
function killProcessTree(child: ChildProcess): void {
  if (!child.pid || process.platform !== 'win32') {
    child.kill()
    return
  }
  const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })
  killer.on('error', () => { child.kill() })
}

/**
 * 在 cmd.exe 里跑 .bat：Windows 不能直接 CreateProcess 批处理，
 * 且 sdkmanager --licenses / avdmanager create 需要从 stdin 应答提示。
 */
export async function runBatch(script: string, args: string[], options: BatchOptions = {}): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 5 * 60_000
  const name = basename(script)
  // cmd /s /c 会剥掉整条命令的首尾引号；把每个参数先各自引起来、外层再加一对，
  // 含空格的脚本路径才不会在第一个空格处被拆开（分开传参时 Node 的自动加引号会被 /s 规则改坏）。
  const commandLine = `"${buildBatchCommandLine(script, args)}"`
  return await new Promise<string>((resolve, reject) => {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', commandLine], {
      windowsHide: true,
      windowsVerbatimArguments: true,
      env: { ...process.env, ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    function finish(error: Error | null, value = ''): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve(value)
    }
    function onAbort(): void {
      killProcessTree(child)
      finish(options.signal?.reason instanceof Error ? options.signal.reason : new Error('已取消'))
    }
    const timer = setTimeout(() => {
      killProcessTree(child)
      finish(new Error(`${name} 执行超时（${Math.round(timeoutMs / 60_000)} 分钟）`))
    }, timeoutMs)
    if (options.signal?.aborted) {
      onAbort()
      return
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdin.on('error', () => undefined)
    child.stdout.on('data', (chunk: string) => { stdout += chunk })
    child.stderr.on('data', (chunk: string) => { stderr += chunk })
    child.on('error', (reason: Error) => { finish(reason) })
    child.on('close', (code) => {
      if (code === 0) {
        finish(null, `${stdout}${stderr}`)
        return
      }
      const detail = `${stderr}\n${stdout}`
        .split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-6).join(' ')
      finish(new Error(`${name} 退出码 ${code}：${detail.slice(0, 400) || '未知错误'}`))
    })
    child.stdin.end(options.stdin ?? '')
  })
}

/**
 * sdkmanager / avdmanager 需要 JAVA_HOME；tools/android-jdk 就是前面装好的 Microsoft OpenJDK 17。
 * 同时把 SDK 根写进子进程的 ANDROID_HOME / ANDROID_SDK_ROOT，只影响本次调用，不改系统 PATH。
 */
function androidBuildEnv(sdkRoot: string): NodeJS.ProcessEnv {
  const jdk = join(toolsDir(), 'android-jdk')
  return {
    JAVA_HOME: jdk,
    ANDROID_HOME: sdkRoot,
    ANDROID_SDK_ROOT: sdkRoot,
    PATH: [join(jdk, 'bin'), process.env.PATH || ''].filter(Boolean).join(';'),
  }
}

async function readSdkRevision(directory: string): Promise<string> {
  try {
    const text = await readFile(join(directory, 'source.properties'), 'utf8')
    return /^Pkg\.Revision\s*=\s*(\S+)/m.exec(text)?.[1] ?? ''
  } catch {
    return ''
  }
}

async function fetchIndex(url: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`读取官方清单失败（HTTP ${response.status}）：${url}`)
  return await response.text()
}

/** 先读官方清单选包；清单不可达时用 2026-12 核对过的兜底地址。 */
async function androidCommandLineToolsSource(signal: AbortSignal): Promise<AndroidCommandLineToolsPick> {
  try {
    const picked = pickCommandLineToolsArchive(await fetchIndex(ANDROID_REPOSITORY_INDEX, signal))
    if (picked) return picked
  } catch {
    signal.throwIfAborted()
  }
  return ANDROID_CMDLINE_TOOLS_FALLBACK
}

/** 系统镜像优先按官方清单核对，失败时用已核对的 stable 包名。 */
async function androidSystemImage(signal: AbortSignal): Promise<string> {
  try {
    const picked = pickSystemImage(await fetchIndex(ANDROID_SYSTEM_IMAGE_INDEX, signal), 35, 'google_apis', 'x86_64')
    if (picked) return picked.path
  } catch {
    signal.throwIfAborted()
  }
  return ANDROID_SYSTEM_IMAGE
}

/** AVD 是否已存在：avdmanager 会把 <name>.ini 写到 ~/.android/avd。 */
async function avdExists(name: string): Promise<boolean> {
  return await existsFile(join(homedir(), '.android', 'avd', `${name}.ini`))
}

async function createAndroidAvd(avdmanager: string, image: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<void> {
  const base = ['create', 'avd', '-n', ANDROID_AVD_NAME, '-k', image]
  const options: BatchOptions = { env, stdin: 'no\n'.repeat(4), timeoutMs: 15 * 60_000, signal }
  try {
    await runBatch(avdmanager, [...base, '--device', 'pixel_5', '--force'], options)
  } catch {
    signal.throwIfAborted()
    // 设备定义随 emulator 版本变化：pixel_5 不可用时退回默认硬件配置再建一次。
    await runBatch(avdmanager, [...base, '--force'], options)
  }
  if (!await avdExists(ANDROID_AVD_NAME)) {
    throw new Error('avdmanager 已结束但未创建 AVD：请在 Android Studio Device Manager 里手动创建后重新检测')
  }
}

/**
 * Android SDK（Windows）：官方 command-line tools 解压成 cmdline-tools/latest 布局，
 * 再用 sdkmanager 安装 platform-tools / platforms / build-tools 并接受 SDK 许可证。
 * 只写到 toolsDir()/android-sdk，不动系统 PATH。
 */
async function installAndroidSdk(signal: AbortSignal): Promise<InstallResult> {
  if (process.platform !== 'win32') {
    throw new Error('一键安装 Android SDK 目前仅支持 Windows；请用 Android Studio 的 SDK Manager 安装后重新检测')
  }
  const jdk = join(toolsDir(), 'android-jdk')
  if (!await existsFile(join(jdk, 'bin', 'java.exe'))) await installAndroidJdk(signal)
  signal.throwIfAborted()
  const root = join(toolsDir(), 'android-sdk')
  const temp = join(dshHome(), 'awbotdsh-link', 'downloads', `android-sdk-${Date.now()}`)
  const archive = join(temp, 'cmdline-tools.zip')
  await mkdir(temp, { recursive: true })
  try {
    const source = await androidCommandLineToolsSource(signal)
    await downloadStreaming(source.url, archive, signal, 400 * 1024 ** 2, 30 * 60_000)
    await extract(archive, temp, 10 * 60_000, signal)
    const unpacked = join(temp, 'cmdline-tools')
    if (!await existsFile(join(unpacked, 'bin', 'sdkmanager.bat'))) {
      throw new Error('command-line tools 包里没有 cmdline-tools/bin/sdkmanager.bat：请稍后重试')
    }
    // sdkmanager 只认 <root>/cmdline-tools/latest 布局，zip 根目录名是 cmdline-tools。
    const latest = join(root, 'cmdline-tools', 'latest')
    await rm(latest, { recursive: true, force: true })
    await mkdir(dirname(latest), { recursive: true })
    await cp(unpacked, latest, { recursive: true, force: true })
    const sdkmanager = join(latest, 'bin', 'sdkmanager.bat')
    const env = androidBuildEnv(root)
    await runBatch(sdkmanager, [`--sdk_root=${root}`, '--licenses'], {
      env, stdin: 'y\r\n'.repeat(40), timeoutMs: 5 * 60_000, signal,
    })
    await runBatch(sdkmanager, [`--sdk_root=${root}`, ...ANDROID_SDK_PACKAGES], {
      env, stdin: 'y\r\n'.repeat(40), timeoutMs: 45 * 60_000, signal,
    })
    if (!await existsFile(join(root, 'platform-tools', 'adb.exe'))) {
      throw new Error('sdkmanager 已结束但未找到 platform-tools/adb.exe：请检查网络后重试')
    }
    prependInstalledTools()
    const version = await readSdkRevision(latest)
    return {
      id: 'android-sdk',
      path: root,
      version,
      detail: `Android SDK 已安装到 ${root}（${ANDROID_SDK_PACKAGES.join('、')}）`,
    }
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Android 模拟器（Windows）：依赖 Android SDK；先用 sdkmanager 装 emulator 与
 * google_apis 系统镜像，再用 avdmanager 创建（或复用）名为 awbotdsh 的 AVD。
 */
async function installAndroidEmulator(signal: AbortSignal): Promise<InstallResult> {
  if (process.platform !== 'win32') {
    throw new Error('一键安装 Android 模拟器目前仅支持 Windows；请在 Android Studio 的 Device Manager 里安装后重新检测')
  }
  const managed = join(toolsDir(), 'android-sdk')
  let hit = await detectAndroidSdk(homedir(), 'win32', process.env)
  if (!hit || !hit.sdkmanager) {
    await installAndroidSdk(signal)
    // 刚装好的 SDK 在 toolsDir()/android-sdk；优先用它，避免又选中缺 cmdline-tools 的老目录。
    hit = await detectAndroidSdk(homedir(), 'win32', { ...process.env, ANDROID_HOME: managed })
  }
  if (!hit) throw new Error('Android SDK 安装后仍未找到 platform-tools/adb：请重新检测或手动安装')
  const root = hit.root
  const sdkmanager = hit.sdkmanager || join(root, 'cmdline-tools', 'latest', 'bin', 'sdkmanager.bat')
  if (!await existsFile(sdkmanager)) {
    throw new Error('Android SDK 缺少 cmdline-tools/sdkmanager.bat：请先一键安装 Android SDK')
  }
  const env = androidBuildEnv(root)
  await runBatch(sdkmanager, [`--sdk_root=${root}`, '--licenses'], {
    env, stdin: 'y\r\n'.repeat(40), timeoutMs: 5 * 60_000, signal,
  })
  const image = await androidSystemImage(signal)
  await runBatch(sdkmanager, [`--sdk_root=${root}`, 'emulator', image], {
    env, stdin: 'y\r\n'.repeat(40), timeoutMs: 45 * 60_000, signal,
  })
  const emulator = join(root, 'emulator', 'emulator.exe')
  if (!await existsFile(emulator)) {
    throw new Error('sdkmanager 已结束但未找到 emulator/emulator.exe：请检查网络后重试')
  }
  const avdmanager = join(dirname(sdkmanager), 'avdmanager.bat')
  if (!await existsFile(avdmanager)) {
    throw new Error('cmdline-tools 里没有 bin/avdmanager.bat：请重新一键安装 Android SDK')
  }
  if (!await avdExists(ANDROID_AVD_NAME)) await createAndroidAvd(avdmanager, image, env, signal)
  prependInstalledTools()
  const version = await readSdkRevision(join(root, 'emulator'))
  return { id: 'android-emulator', path: emulator, version, detail: `Android 模拟器已安装到 ${root}（AVD ${ANDROID_AVD_NAME}｜${image}）` }
}

/** 官方镜像根：清单里的 archive 只是相对路径。 */
const FLUTTER_MIRROR = 'https://storage.flutter-io.cn/flutter_infra_release/releases'

/**
 * 版本清单里的 archive 是相对路径：只允许解析到官方镜像 releases 目录下。
 * 清单是外部数据，`https://evil/...` 或 `../../` 一律拒绝。
 */
export function flutterReleaseUrl(mirror: string, archivePath: string): string {
  const base = mirror.endsWith('/') ? mirror : `${mirror}/`
  let resolved: string
  try {
    resolved = new URL(archivePath, base).toString()
  } catch {
    throw new Error(`Flutter 版本清单里的安装包路径无效：${archivePath.slice(0, 200)}`)
  }
  if (!resolved.startsWith(base) || !isOfficialDownloadUrl(resolved)) {
    throw new Error(`Flutter 版本清单里的安装包地址不在官方镜像，已拒绝：${resolved.slice(0, 300)}`)
  }
  return resolved
}

/** Flutter 稳定版：优先国内镜像，避免 storage.googleapis.com 在国内不可达。 */
async function installFlutter(signal: AbortSignal): Promise<InstallResult> {
  if (process.platform !== 'win32') throw new Error('一键安装 Flutter 目前仅支持 Windows；请按官方文档安装后重新检测')
  const mirror = FLUTTER_MIRROR
  const response = await fetch(`${mirror}/releases_windows.json`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`读取 Flutter 版本清单失败（HTTP ${response.status}）`)
  const data = await response.json() as {
    current_release?: { stable?: unknown }
    releases?: Array<{ hash?: unknown; archive?: unknown }>
  }
  const stable = strOf(data.current_release?.stable)
  const release = (data.releases ?? []).find(row => strOf(row.hash) === stable && strOf(row.archive))
  const archivePath = release ? strOf(release.archive) : ''
  if (!archivePath) throw new Error('Flutter 版本清单里没有可用的 Windows 稳定版')
  const target = join(toolsDir(), 'flutter')
  const temp = join(dshHome(), 'awbotdsh-link', 'downloads', `flutter-${Date.now()}`)
  const archive = join(temp, 'flutter.zip')
  await mkdir(temp, { recursive: true })
  try {
    await downloadStreaming(flutterReleaseUrl(mirror, archivePath), archive, signal, 2 * 1024 ** 3, 30 * 60_000)
    await extract(archive, temp, 15 * 60_000, signal)
    const flutterBat = await findFile(temp, 'flutter.bat')
    if (!flutterBat) throw new Error('Flutter 安装包里没有 flutter.bat')
    const root = dirname(dirname(flutterBat))
    await rm(target, { recursive: true, force: true })
    await cp(root, target, { recursive: true, force: true })
    prependInstalledTools()
    let version = ''
    try {
      version = (await readFile(join(target, 'version'), 'utf8')).trim().split(/\r?\n/)[0] || ''
    } catch {
      version = await versionOf(join(target, 'bin', 'flutter.bat'), ['--version'])
    }
    return { id: 'flutter', path: join(target, 'bin', 'flutter.bat'), version, detail: `Flutter 已安装到 ${target}` }
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * 微信开发者工具官方下载入口：官方文档页的下载按钮使用的就是它，
 * 不传版本号时 302 跳到当前最新稳定版的安装包。
 */
const WECHAT_DEVTOOLS_REDIRECT = 'https://servicewechat.com/wxa-dev-logic/download_redirect?type=win32_x64&from=mpwiki&version_type=1'
/** 官方下载页（developers.weixin.qq.com）自用的版本清单，stable 渠道里有直链。 */
const WECHAT_DEVTOOLS_CONFIG = 'https://devtools.wxqcloud.qq.com.cn/WechatWebDev/nightly/versions/config.json'
/** 只接受官方 CDN：下载页跳转到的 dldir1.qq.com 与版本清单所在的 devtools.wxqcloud.qq.com.cn。 */
const WECHAT_DEVTOOLS_HOSTS = new Set(['dldir1.qq.com', 'devtools.wxqcloud.qq.com.cn'])
/** 官方 CDN 上的安装包路径：/WechatWebDev/release/<构建号>/wechat_devtools_<版本>_win32_x64.exe。 */
const WECHAT_DEVTOOLS_PATH = '/WechatWebDev/release/'

/**
 * 从官方下载链接解析出 Windows x64 安装包地址与版本号；非官方域名或非 Windows 包返回 null。
 * 微信开发者工具安装包由 NSIS（Nullsoft Install System v3）打包，`/S` 是 NSIS 运行时内置的静默参数。
 */
export function wechatDevtoolsInstallerFrom(location: unknown): { url: string; version: string } | null {
  const raw = strOf(location).trim()
  if (!raw) return null
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' || !WECHAT_DEVTOOLS_HOSTS.has(parsed.hostname)) return null
  if (!parsed.pathname.startsWith(WECHAT_DEVTOOLS_PATH)) return null
  const file = decodeURIComponent(parsed.pathname).split('/').filter(Boolean).pop() || ''
  const matched = /^wechat_devtools_(.+)_win32_x64\.exe$/i.exec(file)
  if (!matched) return null
  const version = strOf(matched[1]).trim()
  if (!version) return null
  return { url: parsed.toString(), version }
}

/** 先走官方跳转拿最新稳定版，失败再读官方版本清单；两条都验过域名。 */
async function wechatDevtoolsSource(signal: AbortSignal): Promise<{ url: string; version: string }> {
  try {
    const response = await fetch(WECHAT_DEVTOOLS_REDIRECT, {
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      cache: 'no-store',
    })
    const jumped = wechatDevtoolsInstallerFrom(response.headers.get('location'))
    if (jumped) return jumped
  } catch {
    signal.throwIfAborted()
  }
  const response = await fetch(WECHAT_DEVTOOLS_CONFIG, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`读取微信开发者工具版本清单失败（HTTP ${response.status}）`)
  const data = await response.json() as {
    channels?: Array<{ id?: unknown; downloads?: Array<{ os?: unknown; arch?: unknown; url?: unknown }> }>
  }
  const stable = (data.channels ?? []).find(channel => strOf(channel.id) === 'stable')
  for (const file of stable?.downloads ?? []) {
    if (strOf(file.os) !== 'Windows' || strOf(file.arch) !== '64') continue
    const found = wechatDevtoolsInstallerFrom(file.url)
    if (found) return found
  }
  throw new Error('官方清单里没有 Windows x64 稳定版安装包；请从 https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html 手动下载')
}

/** 安装后定位 cli.bat：先查常见安装目录，再在 Tencent 目录下按名字兜底。 */
async function locateWechatCli(): Promise<string> {
  for (const candidate of wechatCliCandidates(homedir(), 'win32', process.env)) {
    if (await existsFile(candidate)) return candidate
  }
  const roots = [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs') : '',
  ].filter((value): value is string => Boolean(value))
  for (const root of roots) {
    for (const parent of [join(root, 'Tencent'), root]) {
      for (const entry of await readdir(parent, { withFileTypes: true }).catch(() => [])) {
        if (!entry.isDirectory() || !/微信|wechat/i.test(entry.name)) continue
        const cli = join(parent, entry.name, 'cli.bat')
        if (await existsFile(cli)) return cli
      }
    }
  }
  return ''
}

/** PowerShell 单引号字符串：内部单引号翻倍转义。 */
function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/**
 * 用 ShellExecute 的 runas 提权启动安装器：安装器清单声明 requireAdministrator，
 * 直接 CreateProcess 会返回 740，必须经 UAC 授权。已提权时不会弹窗。
 */
async function runWechatDevtoolsSetup(setup: string, signal: AbortSignal): Promise<void> {
  const command = [
    `$p = Start-Process -FilePath ${psQuote(setup)} -ArgumentList '/S' -Verb RunAs -PassThru -WindowStyle Hidden`,
    '$p.WaitForExit()',
    'exit $p.ExitCode',
  ].join('; ')
  try {
    await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true,
      timeout: 15 * 60_000,
      signal,
    })
  } catch (error: unknown) {
    signal.throwIfAborted()
    const fields = error instanceof Error ? error as Error & { stderr?: unknown } : undefined
    const detail = [strOf(fields?.stderr).trim(), error instanceof Error ? error.message : String(error)]
      .filter(Boolean).join(' ').trim()
    if (/取消|cancel/i.test(detail)) {
      throw new Error('静默安装需要管理员授权，UAC 弹窗被取消；请重试并在系统弹窗里点击「是」')
    }
    throw new Error(`微信开发者工具静默安装失败：${detail.slice(0, 300) || '未知错误'}`)
  }
}

/** 微信开发者工具：官方稳定版安装包 + NSIS `/S` 静默安装，安装后定位 cli.bat。 */
async function installWechatDevtools(signal: AbortSignal): Promise<InstallResult> {
  if (process.platform !== 'win32') {
    throw new Error('一键安装微信开发者工具目前仅支持 Windows；请从 https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html 下载后重新检测')
  }
  const source = await wechatDevtoolsSource(signal)
  const temp = join(dshHome(), 'awbotdsh-link', 'downloads', `wechat-devtools-${Date.now()}`)
  const setup = join(temp, 'wechat_devtools_setup.exe')
  await mkdir(temp, { recursive: true })
  try {
    await downloadStreaming(source.url, setup, signal, 1024 ** 3, 20 * 60_000)
    const size = await stat(setup).then(info => info.size).catch(() => 0)
    if (size < 50 * 1024 * 1024) throw new Error(`微信开发者工具安装包不完整（${size} 字节）：请稍后重试或从官方页面手动下载`)
    await runWechatDevtoolsSetup(setup, signal)
    const cli = await locateWechatCli()
    if (!cli) throw new Error('安装器已结束但未找到 cli.bat：请确认安装目录，或从官方页面手动安装后重新检测')
    return { id: 'wechat-devtools', path: cli, version: source.version, detail: `微信开发者工具 ${source.version} 已安装到 ${dirname(cli)}` }
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function installTool(id: string, signal: AbortSignal): Promise<InstallResult> {
  if (id === 'node' || id === 'ffmpeg' || id === 'uv') return installArchive(id, signal)
  if (id === 'python') return installPython(signal)
  if (id === 'hyperframes') return installHyperframes(signal)
  if (id === 'yt-dlp') return installYtDlp(signal)
  if (id === 'ollama') return installOllama(signal)
  if (id === 'git') return installGit(signal)
  if (id === 'android-jdk') return installAndroidJdk(signal)
  if (id === 'android-sdk') return installAndroidSdk(signal)
  if (id === 'android-emulator') return installAndroidEmulator(signal)
  if (id === 'flutter') return installFlutter(signal)
  if (id === 'wechat-devtools') return installWechatDevtools(signal)
  throw new Error(`没有一键安装器：${id}`)
}
