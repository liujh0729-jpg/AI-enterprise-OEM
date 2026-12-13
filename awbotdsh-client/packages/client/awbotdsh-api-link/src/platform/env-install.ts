import { execFile, spawn } from 'node:child_process'
import { open, chmod, copyFile, cp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { promisify } from 'node:util'
import { dshHome, existsFile, prependInstalledTools, toolsDir } from './env-probe.js'
import { strOf } from '../narrow.js'


const exec = promisify(execFile)
const MAX_DOWNLOAD = 600 * 1024 * 1024
/** 单次下载的空闲超时：GitHub 被墙时 fetch 会一直挂着，让面板看起来「点了没反应」。 */
const DOWNLOAD_TIMEOUT_MS = 150_000

export interface InstallResult {
  id: string
  path: string
  version: string
  detail: string
}

async function download(url: string, destination: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]),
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
async function downloadStreaming(url: string, destination: string, signal: AbortSignal, maxBytes: number): Promise<void> {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]),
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

async function extract(archive: string, directory: string): Promise<void> {
  await mkdir(directory, { recursive: true })
  try {
    await exec('tar', ['-xf', archive, '-C', directory], { windowsHide: true, timeout: 180_000 })
  } catch (error) {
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

async function versionOf(command: string, args: string[]): Promise<string> {
  const result = await exec(command, args, { windowsHide: true, timeout: 20_000 }).catch(() => ({ stdout: '', stderr: '' }))
  return strOf(result.stdout || result.stderr).split(/\r?\n/).find(Boolean)?.trim().slice(0, 120) || ''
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
      .filter(url => url.startsWith('https://'))
      .slice(0, 2)
  } catch {
    return []
  }
}

async function archiveUrls(id: 'node' | 'ffmpeg' | 'uv', signal: AbortSignal): Promise<string[]> {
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

async function installArchive(id: 'node' | 'ffmpeg' | 'uv', signal: AbortSignal): Promise<InstallResult> {
  if (process.platform !== 'win32') {
    throw new Error('当前平台暂不支持一键安装；请在系统中安装后重新检测')
  }
  const target = join(toolsDir(), id)
  const temp = join(dshHome(), 'awbotdsh-link', 'downloads', `${id}-${Date.now()}`)
  const archive = join(temp, `${id}.zip`)
  await mkdir(temp, { recursive: true })
  try {
    let downloaded = false
    const failures: string[] = []
    for (const url of await archiveUrls(id, signal)) {
      try {
        await download(url, archive, signal)
        downloaded = true
        break
      } catch (error: unknown) {
        signal.throwIfAborted()
        failures.push(`${url}：${error instanceof Error ? error.message : String(error)}`)
        await rm(archive, { force: true })
      }
    }
    if (!downloaded) throw new Error(`所有下载源都失败（需要能访问 GitHub、PyPI 或镜像）：${failures.join('；').slice(0, 400)}`)
    await extract(archive, temp)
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
    env: {
      ...process.env,
      PATH: [join(toolsDir(), 'uv'), join(toolsDir(), 'node'), process.env.PATH || ''].filter(Boolean).join(';'),
    },
  })
  const find = await exec(uv, ['python', 'find', '3.12'], { windowsHide: true, timeout: 30_000 }).catch(() => ({ stdout: '' }))
  const path = strOf(find.stdout).trim().split(/\r?\n/)[0] || ''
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
    await downloadStreaming('https://ollama.com/download/OllamaSetup.exe', setup, signal, 2 * 1024 ** 3)
    await exec(setup, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], {
      windowsHide: true,
      timeout: 15 * 60_000,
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

export async function installTool(id: string, signal: AbortSignal): Promise<InstallResult> {
  if (id === 'node' || id === 'ffmpeg' || id === 'uv') return installArchive(id, signal)
  if (id === 'python') return installPython(signal)
  if (id === 'hyperframes') return installHyperframes(signal)
  if (id === 'yt-dlp') return installYtDlp(signal)
  if (id === 'ollama') return installOllama(signal)
  throw new Error(`没有一键安装器：${id}`)
}
