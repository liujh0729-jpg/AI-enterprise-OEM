import { constants as fsConstants } from 'node:fs'
import { dirname, join } from 'node:path'
import { access, readFile, readdir, statfs } from 'node:fs/promises'
import { totalmem } from 'node:os'
import type { BilingualText, EnvCheckItem, EnvGroup, EnvReport, EnvStatus, Ipv6Check } from './types.js'
import {
  blenderSpec, currentHome, currentPlatformName, dshHome as defaultDshHome, editorAppSpecs, editorCandidates, existsDir, existsFile,
  findChrome, findDesktopApp, findEditors, PLUGIN_RENDERER_URL, probeHealth,
  runCommand,
  toolsDir,
  type CommandResult, type CommandRunner, type CredentialProbe, type HealthProbe,
} from './probe.js'
import { readRuntimePorts } from './ports.js'
import { scanIpv6 } from './ipv6.js'
import { OLLAMA_BASE_URL, listOllamaModels, locateOllama } from '../models/ollama.js'
import { MEDIAKIT_API_KEY_REF, MEDIAKIT_DISPLAY_NAME, MEDIAKIT_LEGACY_API_KEY_REF } from '../models/mediakit.js'
import { capabilityReports } from './requirements.js'
import { strOf } from '../core/json.js'

export interface ScanOptions {
  dshHome?: string
  home?: string
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  run?: CommandRunner
  probe?: HealthProbe
  hasCredential?: CredentialProbe
  release?: (repo: string) => Promise<{ tag: string; url: string } | null>
  ipv6?: () => Promise<Ipv6Check>
  ollamaModels?: () => Promise<string[]>
  /** 模型页添加的 MediaKit 提供商声明的凭据引用；未添加时返回 undefined。 */
  mediakitRef?: () => Promise<string | undefined>
  /** 共享算力插件当前使用的 ComfyUI 源码目录；未提供时回退默认数据目录。 */
  comfyuiSourceDir?: () => string | null | undefined | Promise<string | null | undefined>
  /** 共享算力插件当前的 ComfyUI 来源：bundled 或 external。 */
  comfyuiMode?: () => string | null | undefined | Promise<string | null | undefined>
  /** 宿主模型通道是否有可用模型（只检查有无，不读取密钥）；未注入时报告为 info，不伪造 ok。 */
  modelAvailable?: () => Promise<boolean> | boolean
  /** 接口能力插件的媒体接口状态（小红书/抖音/微信公众号）；未注入时报告为 info。 */
  mediaApiStatus?: () => Promise<{ available?: boolean; reason?: string }> | { available?: boolean; reason?: string }
}

/** 从 ComfyUI 源码目录读取版本号（comfyui_version.py 优先，其次 pyproject.toml）。 */
async function readComfySourceVersion(dir: string): Promise<string> {
  try {
    const text = await readFile(join(dir, 'comfyui_version.py'), 'utf8')
    const match = /__version__\s*=\s*["']([^"']+)["']/.exec(text)
    if (match?.[1]) return match[1].trim().replace(/^v/i, '')
  } catch {
    // 继续尝试 pyproject.toml。
  }
  try {
    const text = await readFile(join(dir, 'pyproject.toml'), 'utf8')
    const section = /\[project\]([\s\S]*?)(?:\n\[|$)/.exec(text)?.[1] ?? ''
    const match = /^\s*version\s*=\s*["']([^"']+)["']/m.exec(section)
    if (match?.[1]) return match[1].trim().replace(/^v/i, '')
  } catch {
    // 读不到版本时返回空串。
  }
  return ''
}

interface PythonHit {
  version: string
  command: string
}

function text(zh: string, en: string): BilingualText {
  return { zh, en }
}

function firstLine(result: CommandResult): string {
  return strOf(result.stdout || result.stderr).split(/\r?\n/).map(line => line.trim()).find(Boolean) || ''
}

/**
 * 探测一个 Node 模块是否可解析（可选依赖，不 require 执行）。
 * @returns ok / 版本 / 解析到的路径；找不到时 ok=false。
 */
async function probeNodeModule (specifier: string): Promise<{ ok: boolean; version?: string; path?: string }> {
  try {
    const { createRequire } = await import('node:module')
    const resolver = createRequire(import.meta.url)
    const path = resolver.resolve(specifier) as string
    const manifest = join(dirname(path), '..', 'package.json')
    const parsed = JSON.parse(await readFile(manifest, 'utf8')) as { version?: string }
    return { ok: true, ...(parsed.version ? { version: parsed.version } : {}), path }
  } catch {
    return { ok: false }
  }
}

function item(
  id: string,
  group: EnvGroup,
  status: EnvStatus,
  required: boolean,
  detail: BilingualText,
  extra: Pick<EnvCheckItem, 'version' | 'path' | 'hint' | 'installable' | 'upgradeable' | 'updateUrl' | 'downloadUrl' | 'repair'> = {},
): EnvCheckItem {
  return {
    id,
    group,
    status,
    required,
    detail,
    ...(extra.version ? { version: extra.version } : {}),
    ...(extra.path ? { path: extra.path } : {}),
    ...(extra.hint ? { hint: extra.hint } : {}),
    ...(extra.installable ? { installable: extra.installable } : {}),
    ...(extra.upgradeable ? { upgradeable: extra.upgradeable } : {}),
    ...(extra.updateUrl ? { updateUrl: extra.updateUrl } : {}),
    ...(extra.downloadUrl ? { downloadUrl: extra.downloadUrl } : {}),
    ...(extra.repair ? { repair: extra.repair } : {}),
  }
}

async function detectPython(run: CommandRunner, platform: NodeJS.Platform): Promise<PythonHit | null> {
  try {
    const found = await run('uv', ['python', 'find', '3.12'], { timeoutMs: 5000 })
    const path = firstLine(found)
    if (path) {
      const probed = await run(path, ['--version'], { timeoutMs: 4000 })
      const version = /Python\s+(\d+)\.(\d+)\.(\d+)/i.exec(firstLine(probed))
      if (version) return { version: `${version[1]}.${version[2]}.${version[3]}`, command: path }
    }
  } catch {
    // uv 未安装时继续探测系统 Python
  }
  const attempts: Array<[string, string[]]> = platform === 'win32'
    ? [
      ['py', ['-3.12', '--version']], ['py', ['-3.11', '--version']],
      ['python', ['--version']], ['python3', ['--version']], ['py', ['-3', '--version']],
    ]
    : [
      ['python3.12', ['--version']], ['python3.11', ['--version']],
      ['python3', ['--version']], ['python', ['--version']],
    ]
  for (const [command, args] of attempts) {
    let result: CommandResult
    try {
      result = await run(command, args, { timeoutMs: 4000 })
    } catch {
      continue
    }
    const match = /Python\s+(\d+)\.(\d+)\.(\d+)/i.exec(firstLine(result))
    if (match) return { version: `${match[1]}.${match[2]}.${match[3]}`, command }
  }
  return null
}

function pythonRange(version: string): { major: number; minor: number } | null {
  const match = /^(\d+)\.(\d+)/.exec(version)
  return match ? { major: Number(match[1]), minor: Number(match[2]) } : null
}

interface ToolHit {
  path: string
  version: string
}

export interface AndroidSdkHit {
  /** SDK 根目录（sdkmanager 的 --sdk_root）。 */
  root: string
  /** platform-tools/adb 的绝对路径。 */
  adb: string
  /** cmdline-tools/latest/bin/sdkmanager 的绝对路径；缺失时为空串。 */
  sdkmanager: string
}

async function tryRun(run: CommandRunner, command: string, args: string[], timeoutMs = 4000): Promise<CommandResult | null> {
  try {
    return await run(command, args, { timeoutMs })
  } catch {
    return null
  }
}

function lineOf(result: CommandResult | null): string {
  return result ? firstLine(result) : ''
}

async function detectGit(run: CommandRunner, platform: NodeJS.Platform): Promise<ToolHit | null> {
  const local = join(toolsDir(), 'git', 'cmd', platform === 'win32' ? 'git.exe' : 'git')
  if (await existsFile(local)) {
    const result = await tryRun(run, local, ['--version'])
    if (result?.ok) return { path: local, version: lineOf(result).replace(/^git version\s+/i, '').trim() }
  }
  const result = await tryRun(run, 'git', ['--version'])
  if (result?.ok && /git version/i.test(lineOf(result))) {
    return { path: 'git', version: lineOf(result).replace(/^git version\s+/i, '').trim() }
  }
  return null
}

export function wechatCliCandidates(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || 'C:\\Program Files'
    const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const localAppData = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    return [
      join(programFilesX86, 'Tencent', '微信web开发者工具', 'cli.bat'),
      join(programFiles, 'Tencent', '微信web开发者工具', 'cli.bat'),
      join(programFilesX86, 'Tencent', '微信开发者工具', 'cli.bat'),
      join(programFiles, 'Tencent', '微信开发者工具', 'cli.bat'),
      join(localAppData, 'Programs', '微信开发者工具', 'cli.bat'),
      join(localAppData, '微信开发者工具', 'cli.bat'),
    ]
  }
  if (platform === 'darwin') return ['/Applications/wechatwebdevtools.app/Contents/MacOS/cli']
  return []
}

async function detectWechatCli(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Promise<string> {
  for (const candidate of wechatCliCandidates(home, platform, env)) {
    if (await existsFile(candidate)) return candidate
  }
  return ''
}

function javaMajorOf(line: string): number {
  const match = /version\s+"?(\d+)(?:\.(\d+))?/i.exec(line)
  if (!match) return 0
  return Number(match[1]) === 1 ? Number(match[2] || 0) : Number(match[1])
}

async function detectAndroidJdk(run: CommandRunner, platform: NodeJS.Platform): Promise<ToolHit | null> {
  const local = join(toolsDir(), 'android-jdk', 'bin', platform === 'win32' ? 'java.exe' : 'java')
  const commands = [await existsFile(local) ? local : '', 'java'].filter(Boolean)
  for (const command of commands) {
    const result = await tryRun(run, command, ['-version'])
    const line = lineOf(result)
    const major = javaMajorOf(line)
    if (major) return { path: command, version: String(major) }
  }
  return null
}

/** 定位已安装的 Android SDK：环境变量、系统默认目录与 toolsDir()/android-sdk 依次尝试，要求有 platform-tools/adb。 */
export async function detectAndroidSdk(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Promise<AndroidSdkHit | null> {
  const defaultRoot = platform === 'win32'
    ? join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Android', 'Sdk')
    : platform === 'darwin'
      ? join(home, 'Library', 'Android', 'sdk')
      : join(home, 'Android', 'Sdk')
  const roots = [env.ANDROID_HOME || '', env.ANDROID_SDK_ROOT || '', defaultRoot, join(toolsDir(), 'android-sdk')].filter(Boolean)
  for (const root of roots) {
    const adb = join(root, 'platform-tools', platform === 'win32' ? 'adb.exe' : 'adb')
    if (!await existsFile(adb)) continue
    const sdkmanager = join(root, 'cmdline-tools', 'latest', 'bin', platform === 'win32' ? 'sdkmanager.bat' : 'sdkmanager')
    return { root, adb, sdkmanager: await existsFile(sdkmanager) ? sdkmanager : '' }
  }
  return null
}

async function countAvds(home: string): Promise<number> {
  try {
    const entries = await readdir(join(home, '.android', 'avd'))
    return entries.filter(name => name.endsWith('.ini')).length
  } catch {
    return 0
  }
}

async function detectFlutter(run: CommandRunner, platform: NodeJS.Platform): Promise<ToolHit | null> {
  const root = join(toolsDir(), 'flutter')
  const bin = join(root, 'bin', platform === 'win32' ? 'flutter.bat' : 'flutter')
  if (await existsFile(bin)) {
    let version = ''
    try {
      version = (await readFile(join(root, 'version'), 'utf8')).trim().split(/\r?\n/)[0] || ''
    } catch {
      const result = await tryRun(run, bin, ['--version'], 20_000)
      version = lineOf(result).replace(/^Flutter\s+/i, '').trim()
    }
    return { path: bin, version }
  }
  const result = await tryRun(run, 'flutter', ['--version'], 20_000)
  if (result && /Flutter\s+\d/i.test(lineOf(result))) {
    return { path: 'flutter', version: lineOf(result).replace(/^Flutter\s+/i, '').trim() }
  }
  return null
}

function localProbeUrl(raw: string, path: string): string {
  const base = strOf(raw).trim().replace(/\/+$/, '')
  return `${base}${path}`
}

interface ComfyuiConfig {
  url: string
  customNodesDir: string
  frontendExtensionsDir: string
}

/**
 * 创作（awbotdsh-media）面板保存的 ComfyUI 配置；只读 $DSH_HOME/comfyui/config.json，
 * 不启动也不改写它。custom_nodes 路径用于判断桥接扩展能否写入。
 */
async function readComfyuiConfig(dshHome: string): Promise<ComfyuiConfig> {
  try {
    const raw = JSON.parse(await readFile(join(dshHome, 'comfyui', 'config.json'), 'utf8')) as {
      url?: unknown
      customNodesDir?: unknown
      frontendExtensionsDir?: unknown
    }
    return {
      url: strOf(raw.url).trim(),
      customNodesDir: strOf(raw.customNodesDir).trim(),
      frontendExtensionsDir: strOf(raw.frontendExtensionsDir).trim(),
    }
  } catch {
    return { url: '', customNodesDir: '', frontendExtensionsDir: '' }
  }
}

type DirectoryWriteState = 'ok' | 'denied' | 'missing'

/** 目录写入权限探测：只做 W_OK 访问检查，不创建、不删除、不改写目录内容。 */
async function directoryWriteState(path: string): Promise<DirectoryWriteState> {
  if (!path || !await existsDir(path)) return 'missing'
  return access(path, fsConstants.W_OK).then(() => 'ok' as const, () => 'denied' as const)
}

function versionParts(value: string): number[] {
  return value.replace(/^v/i, '').split(/[.-]/).map(part => Number.parseInt(part, 10)).filter(Number.isFinite)
}

function isNewer(latest: string, current: string): boolean {
  const left = versionParts(latest)
  const right = versionParts(current)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    if (a !== b) return a > b
  }
  return false
}

async function latestRelease(repo: string): Promise<{ tag: string; url: string } | null> {
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(4000),
      cache: 'no-store',
    })
    if (!response.ok) return null
    const data = await response.json() as { tag_name?: unknown; html_url?: unknown }
    const tag = typeof data.tag_name === 'string' ? data.tag_name : ''
    const url = typeof data.html_url === 'string' ? data.html_url : ''
    return tag ? { tag, url } : null
  } catch {
    return null
  }
}

export async function scanEnvironment(options: ScanOptions = {}): Promise<EnvReport> {
  const dshHome = options.dshHome ?? defaultDshHome()
  const home = options.home ?? currentHome()
  const platform = options.platform ?? currentPlatformName()
  const env = options.env ?? process.env
  const run = options.run ?? runCommand
  const probe = options.probe ?? probeHealth
  const hasCredential = options.hasCredential ?? (() => Promise.resolve(false))
  const releaseLookup = options.release ?? latestRelease
  const ipv6Probe = (options.ipv6 ?? (() => scanIpv6({ platform })))()

  const ffmpegEnv = env.FFMPEG_PATH || ''
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath || ''
  const ffmpegCandidates = [
    ffmpegEnv,
    join(dshHome, 'awbotdsh-link', 'tools', 'ffmpeg', platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
    resources ? join(resources, 'bin', platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg') : '',
  ].filter(Boolean)
  let ffmpegCommand = 'ffmpeg'
  for (const candidate of ffmpegCandidates) {
    if (await existsFile(candidate)) {
      ffmpegCommand = candidate
      break
    }
  }
  const ffprobeCommand = ffmpegCommand === 'ffmpeg'
    ? 'ffprobe'
    : ffmpegCommand.replace(/ffmpeg(\.exe)?$/i, (_whole, ext: string | undefined) => `ffprobe${ext || ''}`)
  const ytdlpBin = platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
  const ytdlpBundled = join(dshHome, 'awbotdsh-link', 'tools', 'yt-dlp', ytdlpBin)
  const ytdlpCommand = await existsFile(ytdlpBundled) ? ytdlpBundled : 'yt-dlp'
  // OCR 引擎：与智慧生态的 PDF 文字识别读同一个环境变量。
  const tesseractCommand = env.AWBOT_TESSERACT?.trim() || 'tesseract'
  const chromeUrl = env.ST_CHROME_CDP_URL || 'http://127.0.0.1:9222'
  const faceswapUrl = (env.AWBOTDSH_FACESWAP_URL || 'http://127.0.0.1:18999').replace(/\/+$/, '')
  const configuredChrome = env.CHROME_PATH && await existsFile(env.CHROME_PATH) ? env.CHROME_PATH : ''
  const runtimePorts = await readRuntimePorts(dshHome)
  const rendererProbeUrl = runtimePorts.find(state => state.kind === 'renderer')?.url || PLUGIN_RENDERER_URL
  // ComfyUI 由创作面板安装与启动；这里只读它保存的配置（或环境变量）确认服务与 custom_nodes 状态。
  const comfyuiConfig = await readComfyuiConfig(dshHome)
  const comfyuiUrl = (env.AWBOTDSH_COMFYUI_URL || env.COMFYUI_URL || comfyuiConfig.url || 'http://127.0.0.1:8188').replace(/\/+$/, '')
  let comfyuiSourceFromPlugin: string | null | undefined
  try {
    comfyuiSourceFromPlugin = await options.comfyuiSourceDir?.()
  } catch {
    comfyuiSourceFromPlugin = undefined
  }
  const comfyuiSourceCandidates = [
    env.COMFYUI_DIR || '',
    comfyuiSourceFromPlugin || '',
    join(dshHome, 'awbotdsh-local-compute', 'runtimes', 'comfyui', 'source'),
  ].filter(Boolean)
  let comfyuiSourceDir = ''
  for (const candidate of comfyuiSourceCandidates) {
    if (await existsFile(join(candidate, 'main.py'))) {
      comfyuiSourceDir = candidate
      break
    }
  }
  const comfyuiSourceVersion = comfyuiSourceDir ? await readComfySourceVersion(comfyuiSourceDir) : ''
  let comfyuiMode = 'bundled'
  try {
    const mode = await options.comfyuiMode?.()
    if (mode === 'external') comfyuiMode = 'external'
  } catch {
    // 模式读取失败按内置处理。
  }
  const comfyExternal = comfyuiMode === 'external'
  const editorSpecs = editorAppSpecs(home, platform, env)
  const blender = blenderSpec(home, platform, env)
  /**
   * MediaKit 凭据是否存在：模型页「第三方模型提供商」添加的档案声明的引用优先，
   * 其次旧面板写入的专用 Key，最后回退通用火山 Key。只检查存在性，不读取值。
   */
  const mediakitCredentialPresent = async (): Promise<boolean> => {
    const named = (await (options.mediakitRef?.() ?? Promise.resolve(undefined)).catch(() => undefined))?.trim()
    const candidates = [...new Set([
      ...(named === undefined || named === '' ? [] : [named]),
      MEDIAKIT_API_KEY_REF,
      MEDIAKIT_LEGACY_API_KEY_REF,
    ])]
    for (const ref of candidates) if (await hasCredential(ref)) return true
    return false
  }

  const [
    python, uv, ffmpeg, ffprobe, ytdlp, chromeInstalled, editors,
    aipddKey, mediakitKey, tosKey, editorApps, blenderApp,
    tesseract, canvasModule, sharpModule,
  ] = await Promise.all([
    detectPython(run, platform),
    run('uv', ['--version'], { timeoutMs: 4000 }),
    run(ffmpegCommand, ['-version'], { timeoutMs: 4000 }),
    run(ffprobeCommand, ['-version'], { timeoutMs: 4000 }),
    run(ytdlpCommand, ['--version'], { timeoutMs: 4000 }),
    findChrome(home, platform, env).then(found => configuredChrome || found),
    findEditors(home, platform, env),
    hasCredential('AIPDD_API_KEY'),
    // MediaKit 凭据：模型页添加的提供商档案优先，其次专用 Key，最后回退通用 VOLCENGINE_API_KEY。
    mediakitCredentialPresent(),
    hasCredential('VOLC_TOS_ACCESS_KEY_ID'),
    Promise.all(editorSpecs.map(spec => findDesktopApp(spec))),
    findDesktopApp(blender),
    run(tesseractCommand, ['--version'], { timeoutMs: 4000 }),
    probeNodeModule('@napi-rs/canvas'),
    probeNodeModule('sharp'),
  ])
  const blenderCommand = blenderApp || blender.exe
  const blenderProbe = await tryRun(run, blenderCommand, ['--version'], 8000)
  const [chromeCdp, rendererHealth, faceswapHealth, comfyuiHealth] = await Promise.all([
    probe(localProbeUrl(chromeUrl, '/json/version'), 1600),
    probe(localProbeUrl(rendererProbeUrl, '/health'), 1600),
    probe(localProbeUrl(faceswapUrl, '/state'), 1200),
    probe(localProbeUrl(comfyuiUrl, '/system_stats'), 1500),
  ])
  let comfyuiTorchVersion = ''
  let comfyPython = python
  const comfyPythonCandidates = [
    join(
      dshHome, 'awbotdsh-local-compute', 'runtimes', 'comfyui', 'venv',
      platform === 'win32' ? 'Scripts' : 'bin',
      platform === 'win32' ? 'python.exe' : 'python',
    ),
  ]
  if (comfyuiSourceDir) {
    const roots = [...new Set([comfyuiSourceDir, dirname(comfyuiSourceDir)])]
    const relativePythons = [
      ['python_embeded', 'python.exe'],
      ['python_embedded', 'python.exe'],
      ['python', 'python.exe'],
      ['venv', 'Scripts', 'python.exe'],
      ['.venv', 'Scripts', 'python.exe'],
      ['venv', 'bin', 'python'],
      ['.venv', 'bin', 'python'],
    ]
    for (const root of roots) {
      for (const parts of relativePythons) comfyPythonCandidates.push(join(root, ...parts))
    }
  }
  for (const candidate of [...new Set(comfyPythonCandidates)]) {
    if (!await existsFile(candidate)) continue
    const candidateVersion = await tryRun(run, candidate, ['--version'], 5000)
    const matched = /Python\s+(\d+)\.(\d+)(?:\.(\d+))?/i.exec(`${candidateVersion?.stdout ?? ''}\n${candidateVersion?.stderr ?? ''}`)
    if (candidateVersion?.ok && matched) {
      comfyPython = {
        version: `${matched[1]}.${matched[2]}${matched[3] ? `.${matched[3]}` : ''}`,
        command: candidate,
      }
      break
    }
  }
  if (comfyPython !== null) {
    const torchProbe = await tryRun(
      run, comfyPython.command,
      ['-c', 'import torch, torchvision, torchaudio; print(torch.__version__)'],
      20_000,
    )
    if (torchProbe?.ok) {
      const line = firstLine(torchProbe)
      if (/^\d+(?:\.\d+)+/.test(line)) comfyuiTorchVersion = line
    }
  }

  const items: EnvCheckItem[] = []
  const nodeVersion = process.version
  items.push(item('node', 'runtime', 'ok', true,
    text(`Node.js ${nodeVersion}（环境检查与渲染服务依赖）`, `Node.js ${nodeVersion} (environment checks and renderer)`),
    { version: nodeVersion }))

  if (python === null) {
    items.push(item('python', 'runtime', 'missing', true,
      text('未找到 Python', 'Python was not found'),
      { hint: text('安装 Python 3.11 或 3.12；Windows 可用 winget install Python.Python.3.12', 'Install Python 3.11 or 3.12; on Windows use winget install Python.Python.3.12') }))
  } else {
    const range = pythonRange(python.version)
    const supported = range?.major === 3 && (range.minor === 11 || range.minor === 12)
    items.push(item('python', 'runtime', supported ? 'ok' : 'warn', true,
      text(`Python ${python.version}`, `Python ${python.version}`),
      {
        version: python.version,
        path: python.command,
        ...(!supported ? { hint: text('影视后端要求 Python 3.11–3.12；当前版本可能无法安装依赖', 'The drama backend requires Python 3.11–3.12; this version may fail dependency installation') } : {}),
      }))
  }

  const uvLine = firstLine(uv)
  items.push(uv.ok && /uv\s+\d/i.test(uvLine)
    ? item('uv', 'runtime', 'ok', false, text(uvLine, uvLine), { path: 'uv' })
    : item('uv', 'runtime', 'missing', false,
      text('未找到 uv', 'uv was not found'),
      { hint: text('后端依赖安装需要 uv；环境管理页可一键安装', 'uv is needed to install backend dependencies; the environment page can install it') }))

  const ffmpegLine = firstLine(ffmpeg)
  const ffmpegVersion = /ffmpeg version\s+(\S+)/i.exec(ffmpegLine)?.[1] || ''
  items.push(ffmpeg.ok && ffmpegVersion
    ? item('ffmpeg', 'runtime', 'ok', true, text(`FFmpeg ${ffmpegVersion}`, `FFmpeg ${ffmpegVersion}`), { version: ffmpegVersion, path: ffmpegCommand })
    : item('ffmpeg', 'runtime', 'missing', true,
      text('未找到 FFmpeg', 'FFmpeg was not found'),
      { hint: text('影视合成、MG 与音频处理依赖 FFmpeg；可设置 FFMPEG_PATH 环境变量或使用一键安装', 'Compose, MG and audio pipelines require FFmpeg; set FFMPEG_PATH or use the one-click installer') }))

  const ffprobeLine = firstLine(ffprobe)
  const ffprobeVersion = /ffprobe version\s+(\S+)/i.exec(ffprobeLine)?.[1] || ''
  items.push(ffprobe.ok && ffprobeVersion
    ? item('ffprobe', 'runtime', 'ok', true, text(`FFprobe ${ffprobeVersion}`, `FFprobe ${ffprobeVersion}`), { version: ffprobeVersion, path: ffprobeCommand })
    : item('ffprobe', 'runtime', 'missing', true,
      text('未找到 FFprobe', 'FFprobe was not found'),
      { hint: text('FFprobe 与 FFmpeg 同包提供；安装后重启客户端再检测', 'FFprobe ships with FFmpeg; install it and restart the client before rescanning') }))

  // OCR 文字识别（AI PDF）：Tesseract 引擎 + 语言包。
  const tesseractLine = firstLine(tesseract)
  const tesseractVersion = /tesseract\s+v?(\d[\w.]*)/i.exec(tesseractLine)?.[1] || ''
  const tesseractLanguages = tesseract.ok ? await tryRun(run, tesseractCommand, ['--list-langs'], 5000) : null
  const languageList = tesseractLanguages
    ? `${tesseractLanguages.stdout}\n${tesseractLanguages.stderr}`.split(/\r?\n/).map(line => line.trim()).filter(line => line && !/^List of available/i.test(line))
    : []
  const hasChinese = languageList.some(language => /^chi_/i.test(language))
  items.push(!tesseract.ok
    ? item('tesseract', 'runtime', 'missing', false,
      text('未找到 Tesseract（OCR 不可用）', 'Tesseract was not found (OCR unavailable)'),
      {
        hint: text('AI PDF 的「文字识别」需要 Tesseract；安装后设置 AWBOT_TESSERACT 或加入 PATH 再检测', 'PDF text recognition needs Tesseract; install it, then set AWBOT_TESSERACT or add it to PATH'),
        downloadUrl: 'https://github.com/UB-Mannheim/tesseract/wiki',
      })
    : !hasChinese
      ? item('tesseract', 'runtime', 'warn', false,
        text(`Tesseract ${tesseractVersion || ''} 缺少中文语言包`, `Tesseract ${tesseractVersion || ''} is missing Chinese language data`),
        { version: tesseractVersion, path: tesseractCommand, hint: text('识别中文需安装 chi_sim（及 eng）语言包', 'Chinese recognition needs the chi_sim (and eng) language data') })
      : item('tesseract', 'runtime', 'ok', false,
        text(`Tesseract ${tesseractVersion}（${languageList.length} 种语言）`, `Tesseract ${tesseractVersion} (${languageList.length} languages)`),
        { version: tesseractVersion, path: tesseractCommand }))

  // OCR 的页面栅格化（AI PDF）：@napi-rs/canvas，桌面端可选依赖。
  items.push(canvasModule.ok
    ? item('pdf-canvas', 'runtime', 'ok', false, text('页面栅格化组件已就绪（@napi-rs/canvas）', 'Page rasterizer ready (@napi-rs/canvas)'), { version: canvasModule.version ?? '', path: canvasModule.path ?? '' })
    : item('pdf-canvas', 'runtime', 'missing', false,
      text('未找到 @napi-rs/canvas（OCR 无法栅格化页面）', '@napi-rs/canvas was not found (OCR cannot rasterize pages)'),
      { hint: text('OCR 需要先把页面渲染成图片；在桌面端安装该可选依赖后重试', 'OCR renders pages to images first; install this optional dependency on desktop and retry') }))

  // 图像栅格化（流程图 / 思维导图 / 原型导出 PNG/JPG）：sharp。
  items.push(sharpModule.ok
    ? item('image-raster', 'runtime', 'ok', false, text('图像导出组件已就绪（sharp）', 'Image export ready (sharp)'), { version: sharpModule.version ?? '', path: sharpModule.path ?? '' })
    : item('image-raster', 'runtime', 'missing', false,
      text('未找到 sharp（图片导出不可用，SVG 导出不受影响）', 'sharp was not found (image export unavailable; SVG export still works)'),
      { hint: text('导出 PNG/JPG 需要 sharp；可先在界面导出 SVG，或在桌面端启用图像组件后重试', 'PNG/JPG export needs sharp; export SVG first, or enable the image component on desktop and retry') }))

  {
    // 编码器决定合成成片的画质与兼容性：libx264 优先，缺失时合成会回退 mpeg4。
    const encoders = ffmpeg.ok ? await tryRun(run, ffmpegCommand, ['-hide_banner', '-encoders'], 5000) : null
    const encoderText = encoders ? `${encoders.stdout}\n${encoders.stderr}` : ''
    const hasX264 = /\blibx264\b/.test(encoderText)
    const hasX265 = /\blibx265\b/.test(encoderText)
    const hasMpeg4 = /\bmpeg4\b/.test(encoderText)
    if (!ffmpeg.ok) {
      items.push(item('ffmpeg-encoders', 'runtime', 'missing', false,
        text('FFmpeg 未安装，编码器不可用', 'FFmpeg is not installed, so encoders are unavailable')))
    } else if (!encoders) {
      items.push(item('ffmpeg-encoders', 'runtime', 'info', false,
        text('无法读取 FFmpeg 编码器列表', 'Could not read the FFmpeg encoder list')))
    } else if (hasX264) {
      items.push(item('ffmpeg-encoders', 'runtime', 'ok', false,
        text(
          `H.264 编码器 libx264 可用${hasX265 ? '，H.265 libx265 可用' : ''}`,
          `H.264 encoder libx264 is available${hasX265 ? '; H.265 libx265 is available' : ''}`,
        ),
        { path: ffmpegCommand }))
    } else {
      items.push(item('ffmpeg-encoders', 'runtime', 'warn', false,
        text(
          `FFmpeg 缺少 libx264，合成将回退 ${hasMpeg4 ? 'mpeg4' : '无可用 H.264 编码器'}`,
          `FFmpeg lacks libx264; compose falls back to ${hasMpeg4 ? 'mpeg4' : 'no available H.264 encoder'}`,
        ),
        {
          path: ffmpegCommand,
          hint: text('mpeg4 回退会降低画质与播放兼容性；建议换成带 libx264 的完整构建（如 gyan.dev full build），或用上方 FFmpeg 一键安装后重新检测', 'The mpeg4 fallback lowers quality and playback compatibility; use a full build with libx264 (e.g. gyan.dev full build) or reinstall FFmpeg above and rescan'),
          downloadUrl: 'https://www.gyan.dev/ffmpeg/builds/',
        }))
    }
  }

  const ytdlpLine = firstLine(ytdlp)
  items.push(ytdlp.ok && /\d{4}\.\d{2}\.\d{2}/.test(ytdlpLine)
    ? item('yt-dlp', 'drama', 'ok', false, text(`yt-dlp ${ytdlpLine.split(/\s+/).slice(-1)[0] || ''}`, `yt-dlp ${ytdlpLine.split(/\s+/).slice(-1)[0] || ''}`), { version: ytdlpLine, path: ytdlpCommand })
    : item('yt-dlp', 'drama', 'warn', false,
      text('未找到 yt-dlp', 'yt-dlp was not found'),
      { hint: text('「音视频提取文案」的链接下载、视频复刻的参考视频下载需要 yt-dlp；可一键安装', 'Link downloads for Media Script Extract and reference videos for Video Clone need yt-dlp; install it here'), installable: 'yt-dlp' }))

  items.push(item('drama-mcp', 'drama', 'ok', false, text('视频工具可执行', 'Video tools are executable'), { path: 'native toolbox' }))

  items.push(faceswapHealth
    ? item('faceswap-engine', 'drama', 'ok', false, text('换脸直播引擎在线', 'Face-swap engine is online'), { path: faceswapUrl })
    : item('faceswap-engine', 'drama', 'warn', false,
      text('换脸直播引擎未运行', 'Face-swap engine is not running'),
      { path: faceswapUrl, hint: text('换脸直播需要本机换脸引擎；先在设置里启动引擎，或安装随包引擎后重试', 'Face Swap Live needs the local engine; start it in settings or install the bundled engine and retry') }))

  items.push(chromeInstalled
    ? item('chromium-render', 'render', 'ok', false, text('Chromium 渲染内核可用', 'Chromium render kernel is available'), { path: chromeInstalled })
    : item('chromium-render', 'render', 'warn', false,
      text('未找到 Chromium 渲染内核', 'Chromium render kernel was not found'),
      { hint: text('白板动画、讲解视频、动效大片需要随包 Chromium 或本机 Chrome；安装后重新检测', 'Whiteboard, explainer and motion videos need the bundled Chromium or a local Chrome; install it and rescan') }))

  if (chromeCdp) {
    items.push(item('chrome-cdp', 'render', 'ok', false, text('Chrome/CDP 调试端口可用', 'Chrome/CDP debugging endpoint is reachable'), { path: chromeUrl }))
  } else if (chromeInstalled) {
    items.push(item('chrome-cdp', 'render', 'warn', false,
      text('已安装 Chrome，但调试端口未开启', 'Chrome is installed but its debugging endpoint is off'),
      { path: chromeInstalled, hint: text('MG 动效可用 ST_CHROME_PATH 拉起临时实例；抖音链路还需要常驻 CDP，可用 --remote-debugging-port=9222 启动或填写 CDP 地址', 'MG can launch this executable via ST_CHROME_PATH; the Douyin pipeline still needs a persistent CDP endpoint (start Chrome with --remote-debugging-port=9222 or set a CDP URL)') }))
  } else {
    items.push(item('chrome-cdp', 'render', 'missing', false,
      text('未检测到 Chrome 或 CDP 调试端口', 'Chrome or its CDP endpoint was not detected'),
      { path: chromeUrl, hint: text('安装 Chrome 并以调试端口启动；可设置 ST_CHROME_CDP_URL / CHROME_PATH 环境变量', 'Install Chrome and start it with a debugging port; set ST_CHROME_CDP_URL / CHROME_PATH if needed') }))
  }

  const rendererDetail = rendererHealth
    ? text('HyperFrames 渲染服务在线', 'HyperFrames renderer is online')
    : text('HyperFrames 渲染服务未运行（打开插件时自动启动）', 'HyperFrames renderer is not running (starts with the plugin)')
  const rendererStatus: EnvStatus = rendererHealth ? 'ok' : 'warn'
  items.push(item('hyperframes', 'render', rendererStatus, false, rendererDetail, {
    path: rendererProbeUrl,
    hint: text('讲解视频与渠道短视频依赖 HyperFrames；插件会在需要时启动随包渲染服务', 'Explainer and channel short videos use HyperFrames; the plugin starts the bundled renderer when needed'),
  }))

  {
    const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath || ''
    const serviceDirs = [
      env.AWBOTDSH_HYPERFRAMES_DIR || '',
      resources ? join(resources, 'hyperframes-renderer') : '',
      join(dshHome, 'awbotdsh-media', 'hyperframes-renderer'),
    ].filter(Boolean)
    let serviceDir = ''
    for (const candidate of serviceDirs) {
      const producer = join(candidate, 'node_modules', '@hyperframes', 'producer', 'package.json')
      if (await existsFile(producer)) {
        serviceDir = candidate
        break
      }
    }
    const existing = items.find(row => row.id === 'hyperframes-service')
    if (serviceDir) {
      if (existing) existing.status = 'ok'
      const row = item('hyperframes-service', 'render', 'ok', false,
        text('HyperFrames producer 已就绪（随包或本机）', 'HyperFrames producer is ready (bundled or local)'),
        { path: serviceDir })
      if (existing) items[items.indexOf(existing)] = row
      else items.push(row)
    } else {
      const row = item('hyperframes-service', 'render', 'warn', false,
        text('HyperFrames producer 未就绪', 'HyperFrames producer is not ready'),
        {
          hint: text('可一键安装：优先复制随包资源，没有随包资源时用本机 npm 安装 @hyperframes/producer', 'Install in one click: copy bundled resources when present, otherwise install @hyperframes/producer with the local npm'),
          installable: 'hyperframes',
        })
      if (existing) items[items.indexOf(existing)] = row
      else items.push(row)
    }
  }

  items.push(comfyuiHealth
    ? item('comfyui', 'render', 'ok', false, text('ComfyUI 服务在线', 'The ComfyUI service is online'), { path: comfyuiUrl })
    : item('comfyui', 'render', 'missing', false,
      text('ComfyUI 服务未运行', 'The ComfyUI service is not running'),
      {
        path: comfyuiUrl,
        hint: comfyuiSourceDir
          ? comfyExternal
            ? text(
              `检测到已有 ComfyUI${comfyuiSourceVersion ? ` v${comfyuiSourceVersion}` : ''}；请在「本地算力」面板启动它，或先在本机手动启动`,
              `Existing ComfyUI${comfyuiSourceVersion ? ` v${comfyuiSourceVersion}` : ''} was detected; start it in the Local compute panel or run it manually first`,
            )
            : text(
              `ComfyUI 源码${comfyuiSourceVersion ? ` v${comfyuiSourceVersion}` : ''}已随包安装；请在「本地算力」面板启动（地址也在那里改）`,
              `ComfyUI source${comfyuiSourceVersion ? ` v${comfyuiSourceVersion}` : ''} is bundled; start it in the Local compute panel (its address is set there too)`,
            )
          : text('ComfyUI 工作流与图片/视频生成需要本机 ComfyUI；请在「本地算力」面板检查环境并启动，或从官方 Release 手动安装后重新检测', 'ComfyUI workflows and image/video generation need a local ComfyUI; check the environment and start it in the Local compute panel, or install from the official releases and rescan'),
        downloadUrl: 'https://github.com/Comfy-Org/ComfyUI/releases',
      }))

  if (comfyuiSourceDir && comfyuiSourceVersion) {
    items.push(item('comfyui-source', 'render', 'ok', true,
      comfyExternal
        ? text(`已有 ComfyUI v${comfyuiSourceVersion} 已检测到`, `Existing ComfyUI v${comfyuiSourceVersion} detected`)
        : text(`ComfyUI 源码 v${comfyuiSourceVersion} 已安装`, `ComfyUI source v${comfyuiSourceVersion} is installed`),
      { version: comfyuiSourceVersion, path: comfyuiSourceDir }))
  } else if (comfyuiSourceDir) {
    items.push(item('comfyui-source', 'render', 'warn', true,
      text('ComfyUI 源码已存在，但读取版本失败', 'ComfyUI source exists but its version could not be read'),
      {
        path: comfyuiSourceDir,
        hint: text('检查源码目录中的 comfyui_version.py 或 pyproject.toml，或更新源码', 'Check comfyui_version.py or pyproject.toml in the source directory, or update the source'),
      }))
  } else {
    items.push(item('comfyui-source', 'render', 'missing', true,
      text('未找到 ComfyUI 源码', 'ComfyUI source was not found'),
      {
        hint: text('本地算力插件随包提供 ComfyUI 源码并在首次使用时安装到可写目录；若缺失请重新安装或更新插件', 'The Local compute plugin bundles ComfyUI source and installs it to a writable directory on first use; reinstall or update the plugin if missing'),
        downloadUrl: 'https://github.com/Comfy-Org/ComfyUI/releases',
      }))
  }

  if (comfyPython === null) {
    items.push(item('comfyui-python', 'render', 'missing', true,
      text('未找到 ComfyUI 所需 Python', 'Python required by ComfyUI was not found'),
      {
        hint: text('ComfyUI 需要 Python 3.10 及以上；安装 Python 后重新检测', 'ComfyUI requires Python 3.10 or newer; install Python and rescan'),
        installable: 'python',
      }))
  } else {
    const pyRange = pythonRange(comfyPython.version)
    const supported = pyRange !== null && pyRange.major === 3 && pyRange.minor >= 10
    items.push(item('comfyui-python', 'render', supported ? 'ok' : 'warn', true,
      text(`Python ${comfyPython.version}（ComfyUI 需要 ≥3.10）`, `Python ${comfyPython.version} (ComfyUI needs ≥3.10)`),
      {
        version: comfyPython.version,
        path: comfyPython.command,
        ...(!supported ? { hint: text('请安装 Python 3.10 或更高版本', 'Install Python 3.10 or newer') } : {}),
      }))
  }

  if (comfyPython === null) {
    items.push(item('comfyui-torch', 'render', 'missing', true,
      text('Python 未安装，无法检查 PyTorch', 'PyTorch cannot be checked because Python is missing')))
  } else if (comfyuiTorchVersion) {
    items.push(item('comfyui-torch', 'render', 'ok', true,
      text(`PyTorch ${comfyuiTorchVersion}（torchvision / torchaudio 已安装）`, `PyTorch ${comfyuiTorchVersion} (torchvision / torchaudio installed)`),
      { version: comfyuiTorchVersion, path: comfyPython.command }))
  } else {
    items.push(item('comfyui-torch', 'render', 'missing', true,
      text('缺少 ComfyUI 所需的 PyTorch / torchvision / torchaudio', 'PyTorch / torchvision / torchaudio required by ComfyUI are missing'),
      {
        path: comfyPython.command,
        hint: text('按 ComfyUI 官方手动安装指南，在当前 Python 环境执行：pip install torch torchvision torchaudio 与 pip install -r requirements.txt', 'Follow the official ComfyUI manual install guide and run pip install torch torchvision torchaudio and pip install -r requirements.txt in the ComfyUI Python environment'),
        downloadUrl: 'https://docs.comfy.org/zh/installation/manual_install',
      }))
  }

  {
    // 桥接扩展安装到配置的 custom_nodes（或 frontendExtensionsDir）；只读配置并检查写权限。
    const target = comfyuiConfig.customNodesDir || comfyuiConfig.frontendExtensionsDir
    if (!target) {
      items.push(item('comfyui-custom-nodes', 'render', 'info', false,
        text('尚未配置 ComfyUI custom_nodes 目录', 'The ComfyUI custom_nodes directory is not configured'),
        { hint: text('在 $DSH_HOME/comfyui/config.json 设置 customNodesDir（或 frontendExtensionsDir）后重新检测；环境页只读取配置，不修改文件', 'Set customNodesDir (or frontendExtensionsDir) in $DSH_HOME/comfyui/config.json and rescan; this page only reads the config') }))
    } else {
      const state = await directoryWriteState(target)
      items.push(state === 'ok'
        ? item('comfyui-custom-nodes', 'render', 'ok', false,
          text('ComfyUI custom_nodes 目录可写', 'The ComfyUI custom_nodes directory is writable'),
          { path: target })
        : item('comfyui-custom-nodes', 'render', 'warn', false,
          text(
            state === 'missing' ? '配置的 ComfyUI custom_nodes 目录不存在' : 'ComfyUI custom_nodes 目录不可写',
            state === 'missing' ? 'The configured ComfyUI custom_nodes directory does not exist' : 'The ComfyUI custom_nodes directory is not writable',
          ),
          {
            path: target,
            hint: text('桥接扩展安装会写入该目录；确认路径存在且当前用户可写（Docker 需挂载到容器的 custom_nodes）后重新检测', 'The bridge extension is written there; make sure the path exists and the current user can write it (Docker must mount it into the container custom_nodes), then rescan'),
          }))
    }
  }

  {
    const blenderLine = lineOf(blenderProbe)
    const blenderVersion = /Blender\s+(\d+(?:\.\d+)+)/i.exec(blenderLine)?.[1] || ''
    items.push(blenderVersion
      ? item('blender', 'render', 'ok', false,
        text(`Blender ${blenderVersion}（白模 / 3D 预演）`, `Blender ${blenderVersion} (blockout / 3D preview)`),
        { version: blenderVersion, path: blenderApp || 'blender' })
      : blenderApp
        ? item('blender', 'render', 'warn', false,
          text('已找到 Blender，但读取版本失败', 'Blender was found but its version could not be read'),
          { path: blenderApp, hint: text('直接运行该程序确认能启动；也可用 BLENDER_PATH 指向 blender.exe 后重新检测', 'Run the executable once to confirm it starts, or point BLENDER_PATH at blender.exe and rescan') })
        : item('blender', 'render', 'missing', false,
          text('未检测到 Blender（白模 / 3D 预演需要）', 'Blender was not found (blockout / 3D preview needs it)'),
          {
            hint: text('白模与 3D 预演依赖本机 Blender；请从官网下载安装，或设置 BLENDER_PATH 指向 blender.exe 后重新检测', 'Blockout and 3D preview use a local Blender; install it from the official site, or set BLENDER_PATH to blender.exe and rescan'),
            downloadUrl: 'https://www.blender.org/download/',
          }))
  }

  items.push(item('aipddcut', 'aipddcut', 'ok', true, text('AIPDDCut 本地草稿引擎已内置', 'AIPDDCut local draft engine is bundled')))
  items.push(editors.length
    ? item('aipddcut-editor', 'aipddcut', 'ok', false, text(`已检测到：${editors.join('、')}`, `Detected: ${editors.join(', ')}`))
    : item('aipddcut-editor', 'aipddcut', 'info', false,
      text('未检测到剪映 / CapCut 草稿目录', 'No Jianying / CapCut draft directory was detected'),
      { hint: text('仍可保存草稿到自定义目录；安装并启动一次剪映或 CapCut 后会自动识别', 'Drafts can still be saved to a custom directory; install and open Jianying or CapCut once to enable detection') }))

  {
    const foundApps = editorSpecs
      .map((spec, index) => ({ name: spec.name, path: editorApps[index] || '' }))
      .filter(app => app.path)
    if (platform === 'linux') {
      items.push(item('aipddcut-editor-app', 'aipddcut', 'unsupported', false,
        text('Linux 不支持剪映 / CapCut 客户端自动化', 'Jianying / CapCut client automation is not supported on Linux'),
        { hint: text('剪映专业版与 CapCut 没有 Linux 桌面版；自动化导出需在 Windows 或 macOS 上运行，草稿仍可导出到本地目录', 'Jianying and CapCut have no Linux desktop build; automated export needs Windows or macOS, and drafts can still be exported to a local directory') }))
    } else if (foundApps.length) {
      const names = foundApps.map(app => app.name)
      items.push(item('aipddcut-editor-app', 'aipddcut', 'ok', false,
        text(`已检测到客户端：${names.join('、')}`, `Detected client: ${names.join(', ')}`),
        { path: foundApps.map(app => app.path).join('\n') }))
    } else {
      items.push(item('aipddcut-editor-app', 'aipddcut', 'missing', false,
        text('未检测到剪映专业版 / CapCut 客户端', 'The Jianying / CapCut app was not found'),
        {
          hint: text('自动导出草稿需要已安装的剪映专业版或 CapCut；安装并打开一次，或用 JIANYING_EXE / JIANYING_PATH、CAPCUT_EXE / CAPCUT_PATH 指定可执行文件后重新检测', 'Automated draft export needs Jianying or CapCut installed; install and open it once, or point JIANYING_EXE / JIANYING_PATH (or CAPCUT_EXE / CAPCUT_PATH) at the executable and rescan'),
          downloadUrl: 'https://www.capcut.cn/',
        }))
    }
  }

  {
    // 草稿目录可写是 AI 剪映自动化的硬条件；只做 W_OK 访问检查，不写入用户草稿。
    let draft: { name: string; dir: string } | null = null
    for (const candidate of editorCandidates(home, platform, env)) {
      if (await existsDir(candidate.dir)) {
        draft = { name: candidate.name, dir: candidate.dir }
        break
      }
    }
    if (!draft) {
      items.push(item('aipddcut-draft-writable', 'aipddcut', 'info', false,
        text('未检测到剪映 / CapCut 草稿目录，无法验证写入权限', 'No Jianying / CapCut draft directory was detected, so write access cannot be verified'),
        { hint: text('安装并启动一次剪映或 CapCut 后重新检测；仍可把草稿保存到自定义目录', 'Install and open Jianying or CapCut once, then rescan; drafts can still be saved to a custom directory') }))
    } else {
      const state = await directoryWriteState(draft.dir)
      items.push(state === 'ok'
        ? item('aipddcut-draft-writable', 'aipddcut', 'ok', false,
          text(`草稿目录可写（${draft.name}）`, `The draft directory is writable (${draft.name})`),
          { path: draft.dir })
        : item('aipddcut-draft-writable', 'aipddcut', 'warn', false,
          text(`草稿目录不可写（${draft.name}）`, `The draft directory is not writable (${draft.name})`),
          {
            path: draft.dir,
            hint: text('AI 剪映自动化无法写入草稿；检查目录权限/只读属性，或用管理员身份运行一次剪映/CapCut，也可在 AIPDDCut 面板改用自定义草稿目录', 'AI Jianying automation cannot write drafts; check directory permissions or the read-only flag, run Jianying/CapCut as administrator once, or use a custom draft directory in the AIPDDCut panel'),
          }))
    }
  }

  items.push(aipddKey
    ? item('key-aipdd', 'credentials', 'ok', false, text('AIPDD_API_KEY 已配置', 'AIPDD_API_KEY is configured'))
    : item('key-aipdd', 'credentials', 'warn', false,
      text('AIPDD_API_KEY 未配置，图片/视频/语音阶段不可用', 'AIPDD_API_KEY is missing; image/video/speech stages are unavailable'),
      { hint: text('在「设置 → 模型 → AIPDD」或凭据管理里配置；只检查是否存在，不读取值', 'Configure it under Settings → Models → AIPDD; only existence is checked, never the value') }))

  items.push(mediakitKey
    ? item('key-mediakit', 'credentials', 'ok', false, text('MediaKit 凭据已配置（超清 / 媒体处理）', 'The MediaKit credential is configured (upscaling / media processing)'))
    : item('key-mediakit', 'credentials', 'warn', false,
      text('MediaKit 凭据未配置，超清与 MediaKit 媒体处理不可用', 'The MediaKit credential is missing; upscaling and MediaKit processing are unavailable'),
      {
        hint: text(
          `在「设置 → 模型 → 第三方模型提供商」添加「${MEDIAKIT_DISPLAY_NAME}」并填写 API Key（也兼容环境变量 ${MEDIAKIT_API_KEY_REF} / ${MEDIAKIT_LEGACY_API_KEY_REF}）；只检查是否存在，不读取值`,
          `Add "${MEDIAKIT_DISPLAY_NAME}" under Settings → Models → Third-party model provider and enter its API key (the ${MEDIAKIT_API_KEY_REF} / ${MEDIAKIT_LEGACY_API_KEY_REF} variables still work); only existence is checked, never the value`,
        ),
      }))

  items.push(tosKey
    ? item('key-tos', 'credentials', 'ok', false, text('TOS 凭据已配置（公网参考媒体）', 'The TOS credential is configured (public reference media)'))
    : item('key-tos', 'credentials', 'warn', false,
      text('TOS 凭据未配置，需要公网参考媒体的任务不可用', 'The TOS credential is missing; tasks needing public reference media are unavailable'),
      { hint: text('在「设置 → 创作 → 媒体存储」配置 VOLC_TOS_ACCESS_KEY_ID / VOLC_TOS_SECRET_ACCESS_KEY；本机文件任务不受影响，只检查是否存在', 'Configure VOLC_TOS_ACCESS_KEY_ID / VOLC_TOS_SECRET_ACCESS_KEY under Settings → Create → Media storage; local-file tasks are unaffected. Only existence is checked') }))

  // 宿主模型通道：只检查「有没有可用模型」，不读取任何密钥；未注入时报告 info，绝不伪造 ok。
  if (typeof options.modelAvailable === 'function') {
    let available: boolean | null = null
    try {
      available = await options.modelAvailable()
    } catch {
      available = null
    }
    if (available === true) {
      items.push(item('model-gateway', 'runtime', 'ok', false,
        text('宿主模型通道可用', 'Host model gateway is available')))
    } else if (available === false) {
      items.push(item('model-gateway', 'runtime', 'warn', false,
        text('宿主模型通道未配置可用模型', 'No model is configured for the host model gateway'),
        { hint: text('在「设置 → 模型」配置可用模型，或在「智慧分析 → 设置」里绑定模型', 'Configure a model under Settings → Models, or bind one in Smart Work → Settings') }))
    } else {
      items.push(item('model-gateway', 'runtime', 'info', false,
        text('未能读取宿主模型目录，无法确认模型通道', 'The host model catalog could not be read, so the model gateway cannot be verified'),
        { hint: text('在「设置 → 模型」确认已配置可用模型', 'Check that a model is configured under Settings → Models') }))
    }
  } else {
    items.push(item('model-gateway', 'runtime', 'info', false,
      text('宿主模型通道未检测（当前环境未注入模型目录）', 'Host model gateway not checked (no model catalog injected)'),
      { hint: text('在「设置 → 模型」配置可用模型', 'Configure a model under Settings → Models') }))
  }

  // AIPDD 媒体接口（小红书/抖音/微信公众号）：来自接口能力插件 awbotdshMediaApi 的状态；未注入时报告 info。
  if (typeof options.mediaApiStatus === 'function') {
    let status: { available?: boolean; reason?: string } | null = null
    try {
      status = await options.mediaApiStatus()
    } catch {
      status = null
    }
    if (status && status.available === true) {
      items.push(item('media-api', 'credentials', 'ok', false,
        text('AIPDD 媒体接口可用', 'AIPDD media API is available')))
    } else if (status && status.available === false) {
      items.push(item('media-api', 'credentials', 'warn', false,
        text('AIPDD 媒体接口不可用', 'AIPDD media API is unavailable'),
        {
          hint: text(
            '确认已安装并启用接口能力插件（awbotdsh-api-link），并在「设置 → 接口能力」完成平台配对、打开总开关'
              + (status.reason ? `（${status.reason}）` : ''),
            'Confirm the API capabilities plugin (awbotdsh-api-link) is installed and enabled, pair the platform under Settings → API capabilities and turn on the master switch'
              + (status.reason ? ` (${status.reason})` : ''),
          ),
        }))
    } else {
      items.push(item('media-api', 'credentials', 'info', false,
        text('未能读取 AIPDD 媒体接口状态', 'The AIPDD media API status could not be read'),
        { hint: text('在「设置 → 接口能力」检查总开关与平台配对', 'Check the master switch and platform pairing under Settings → API capabilities') }))
    }
  } else {
    items.push(item('media-api', 'credentials', 'info', false,
      text('AIPDD 媒体接口未检测（当前环境未注入接口状态）', 'AIPDD media API not checked (no API status injected)'),
      { hint: text('在「设置 → 接口能力」检查总开关与平台配对', 'Check the master switch and platform pairing under Settings → API capabilities') }))
  }

  const electron = strOf(process.versions.electron)
  items.push(item('client-runtime', 'runtime', electron ? 'ok' : 'info', false,
    electron ? text(`AWBotDSH Electron ${electron} / Node ${process.versions.node}`, `AWBotDSH Electron ${electron} / Node ${process.versions.node}`) : text('Web 预览：未检测 Electron 运行壳', 'Web preview: Electron shell not detected')))

  const memoryGb = totalmem() / (1024 ** 3)
  items.push(item('memory', 'runtime', memoryGb >= 4 ? 'ok' : 'warn', false,
    text(`物理内存 ${memoryGb.toFixed(1)} GB`, `Physical memory ${memoryGb.toFixed(1)} GB`),
    { ...(memoryGb < 4 ? { hint: text('视频生成、HyperFrames 渲染与 Python 后端建议至少 4GB 内存', 'At least 4GB RAM is recommended for video generation, HyperFrames and the Python backend') } : {}) }))

  const ollamaRunner = async (command: string, args: string[], timeoutMs: number): Promise<string> => {
    try {
      return firstLine(await run(command, args, { timeoutMs }))
    } catch {
      return ''
    }
  }
  const ollamaFound = await locateOllama({ platform, env, home, run: ollamaRunner })
  const ollamaRunning = ollamaFound ? await probe(`${OLLAMA_BASE_URL}/api/version`, 1200) : false
  const ollamaModels = ollamaRunning ? await (options.ollamaModels ?? (() => listOllamaModels()))() : []
  const ollamaRelease = ollamaFound ? await releaseLookup('ollama/ollama') : null
  if (ollamaFound === null) {
    items.push(item('ollama', 'runtime', 'info', false,
      text('未检测到 Ollama（可选，本地大模型运行环境）', 'Ollama was not found (optional local LLM runtime)'),
      {
        hint: text(
          '安装最新版 Ollama 后，可在本页拉取模型并把它们接入模型选择',
          'Install the latest Ollama, then pull models on this page and add them to model selection',
        ),
        ...(platform === 'win32'
          ? { installable: 'ollama' as const }
          : { updateUrl: 'https://ollama.com/download' }),
      }))
  } else {
    const newer = ollamaRelease !== null && isNewer(ollamaRelease.tag, ollamaFound.version)
    items.push(item('ollama', 'runtime', 'ok', false,
      text(
        ollamaRunning
          ? `Ollama ${ollamaFound.version} 运行中 · ${ollamaModels.length} 个本地模型`
          : `Ollama ${ollamaFound.version} 已安装，服务未运行`,
        ollamaRunning
          ? `Ollama ${ollamaFound.version} is running with ${ollamaModels.length} local model(s)`
          : `Ollama ${ollamaFound.version} is installed but its service is not running`,
      ),
      {
        version: ollamaFound.version,
        path: ollamaFound.path,
        ...(newer
          ? {
            upgradeable: 'ollama' as const,
            hint: text(
              `GitHub 已有新版 ${ollamaRelease.tag}，可一键升级`,
              `A newer GitHub release ${ollamaRelease.tag} is available; upgrade in one click`,
            ),
          }
          : !ollamaRunning
            ? {
              hint: text(
                '在本页点「启动服务」，或打开 Ollama 应用后重新检测',
                'Start the service on this page, or open the Ollama app and rescan',
              ),
            }
            : {}),
      }))
  }

  const installedVersion = strOf(env.DSH_CLIENT_VERSION).trim()
  const releaseRepo = (env.AWBOTDSH_RELEASE_REPOSITORY || 'liujh0729-jpg/AI-enterprise-OEM').trim()
  const release = await releaseLookup(releaseRepo)
  const update = installedVersion && release && isNewer(release.tag, installedVersion)
    ? item('client-update', 'runtime', 'warn', false,
      text(`GitHub 上已有新版客户端/插件包 ${release.tag}（当前 ${installedVersion}）`, `A newer client/plugin release ${release.tag} is available on GitHub (current ${installedVersion})`),
      { hint: text('插件随客户端发布；是否升级由你决定，点击「查看更新」打开 Release', 'Bundled plugins ship with the client; you decide whether to upgrade. Open the release page to review it') })
    : item('client-update', 'runtime', 'ok', false,
      release
        ? text(`GitHub 最新发布 ${release.tag}，当前客户端 ${installedVersion || '未知'}`, `Latest GitHub release ${release.tag}; current client ${installedVersion || 'unknown'}`)
        : text('暂时无法读取 GitHub 最新 Release（离线或网络受限）', 'Could not read the latest GitHub release (offline or network restricted)'))
  if (release?.url || releaseRepo) update.updateUrl = release?.url || `https://github.com/${releaseRepo}/releases`
  items.push(update)

  try {
    const fs = await statfs(dshHome)
    const freeGb = (fs.bavail * fs.bsize) / (1024 ** 3)
    items.push(item('disk', 'runtime', freeGb >= 2 ? 'ok' : 'warn', false,
      text(`数据目录可用空间 ${freeGb.toFixed(1)} GB`, `Data directory free space ${freeGb.toFixed(1)} GB`),
      { path: dshHome, ...(freeGb < 2 ? { hint: text('建议至少保留 2GB 用于视频、模型输出与 HyperFrames 临时帧', 'Keep at least 2GB for videos, model outputs and HyperFrames temporary frames') } : {}) }))
  } catch {
    items.push(item('disk', 'runtime', 'info', false, text('无法读取磁盘可用空间', 'Could not read free disk space')))
  }

  const [git, wechatCli, androidJdk, androidSdk, flutter, avdCount] = await Promise.all([
    detectGit(run, platform),
    detectWechatCli(home, platform, env),
    detectAndroidJdk(run, platform),
    detectAndroidSdk(home, platform, env),
    detectFlutter(run, platform),
    countAvds(home),
  ])
  items.push(git
    ? item('code-git', 'code', 'ok', false, text(`Git ${git.version || '已安装'}`, `Git ${git.version || 'installed'}`), { version: git.version, path: git.path })
    : item('code-git', 'code', 'missing', false,
      text('未找到 Git', 'Git was not found'),
      {
        hint: text('编程卡片的版本管理与 AI 改代码需要 Git；可一键安装便携版 MinGit', 'The coding card needs Git for version control and AI edits; MinGit can be installed here'),
        ...(platform === 'win32' ? { installable: 'git' as const } : { updateUrl: 'https://git-scm.com/downloads' }),
      }))
  items.push(wechatCli
    ? item('code-wechat-devtools', 'code', 'ok', false, text('微信开发者工具已安装', 'WeChat DevTools is installed'), { path: wechatCli })
    : item('code-wechat-devtools', 'code', 'missing', false,
      text('未找到微信开发者工具', 'WeChat DevTools was not found'),
      {
        hint: text('小程序预览、截图与报错日志需要微信开发者工具；安装后在「设置 → 安全设置」开启服务端口', 'Mini-program preview, screenshots and error logs need WeChat DevTools; enable its service port under Settings → Security after installing'),
        ...(platform === 'win32' ? { installable: 'wechat-devtools' as const } : {}),
        updateUrl: 'https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html',
      }))
  {
    const major = Number(androidJdk?.version || 0)
    items.push(androidJdk
      ? item('code-android-jdk', 'code', major >= 17 ? 'ok' : 'warn', false,
        text(`Java ${androidJdk.version}`, `Java ${androidJdk.version}`),
        {
          version: androidJdk.version,
          path: androidJdk.path,
          ...(major >= 17 ? {} : { hint: text('安卓构建要求 JDK 17 或更高；可一键安装 Microsoft OpenJDK 17', 'Android builds require JDK 17+; Microsoft OpenJDK 17 can be installed here') }),
          ...(platform === 'win32' ? { installable: 'android-jdk' as const } : {}),
        })
      : item('code-android-jdk', 'code', 'missing', false,
        text('未找到 JDK 17+', 'JDK 17+ was not found'),
        {
          hint: text('安卓构建需要 JDK 17 或更高；可一键安装 Microsoft OpenJDK 17', 'Android builds require JDK 17+; Microsoft OpenJDK 17 can be installed here'),
          ...(platform === 'win32' ? { installable: 'android-jdk' as const } : { updateUrl: 'https://learn.microsoft.com/java/openjdk/download' }),
        }))
  }
  items.push(androidSdk
    ? item('code-android-sdk', 'code', androidSdk.sdkmanager ? 'ok' : 'warn', false,
      text('Android SDK 已安装', 'Android SDK is installed'),
      {
        path: androidSdk.root,
        ...(androidSdk.sdkmanager
          ? {}
          : {
            hint: text('缺少 cmdline-tools/sdkmanager，无法安装平台包和模拟器；可一键补齐官方命令行工具', 'cmdline-tools/sdkmanager is missing; install the official command-line tools here to add platform packages and the emulator'),
            ...(platform === 'win32' ? { installable: 'android-sdk' as const } : {}),
          }),
      })
    : item('code-android-sdk', 'code', 'missing', false,
      text('未找到 Android SDK', 'Android SDK was not found'),
      {
        hint: text('安卓构建与模拟器需要 Android SDK（platform-tools、platforms、build-tools）；可一键安装官方命令行工具', 'Android builds and the emulator need the Android SDK (platform-tools, platforms, build-tools); install the official command-line tools here'),
        ...(platform === 'win32'
          ? { installable: 'android-sdk' as const }
          : { updateUrl: 'https://developer.android.com/studio' }),
      }))
  {
    const emulator = androidSdk ? join(androidSdk.root, 'emulator', platform === 'win32' ? 'emulator.exe' : 'emulator') : ''
    const hasEmulator = emulator ? await existsFile(emulator) : false
    items.push(!androidSdk
      ? item('code-android-emulator', 'code', 'info', false,
        text('Android 模拟器：先安装 Android SDK', 'Android emulator: install the Android SDK first'),
        { hint: text('SDK 就绪后再用 sdkmanager 安装 emulator 与系统镜像，并创建 AVD', 'After the SDK is ready, install the emulator and a system image with sdkmanager, then create an AVD') })
      : !hasEmulator
        ? item('code-android-emulator', 'code', 'missing', false,
          text('未找到 Android 模拟器', 'The Android emulator was not found'),
          {
            hint: text('在 Android SDK 里安装 emulator 与系统镜像后重新检测；Windows 可一键安装并创建 AVD', 'Install the emulator and a system image in the Android SDK, then rescan; on Windows this can be automated here'),
            ...(platform === 'win32' ? { installable: 'android-emulator' as const } : {}),
          })
        : avdCount > 0
          ? item('code-android-emulator', 'code', 'ok', false,
            text(`Android 模拟器可用（${avdCount} 个 AVD）`, `Android emulator is ready (${avdCount} AVD(s))`),
            { path: emulator })
          : item('code-android-emulator', 'code', 'warn', false,
            text('已安装模拟器，但还没有 AVD', 'The emulator is installed but no AVD exists'),
            {
              path: emulator,
              hint: text('用 Android Studio Device Manager 或 avdmanager 创建一个 AVD 后重新检测；Windows 可一键创建', 'Create an AVD with Android Studio Device Manager or avdmanager, then rescan; on Windows this can be automated here'),
              ...(platform === 'win32' ? { installable: 'android-emulator' as const } : {}),
            }))
  }
  items.push(flutter
    ? item('code-flutter', 'code', 'ok', false, text(`Flutter ${flutter.version || '已安装'}`, `Flutter ${flutter.version || 'installed'}`), { version: flutter.version, path: flutter.path })
    : item('code-flutter', 'code', 'missing', false,
      text('未找到 Flutter', 'Flutter was not found'),
      {
        hint: text('跨平台手机 App 需要 Flutter；可一键从国内镜像安装', 'Cross-platform mobile apps need Flutter; it can be installed from the China mirror'),
        ...(platform === 'win32' ? { installable: 'flutter' as const } : { updateUrl: 'https://flutter.dev/docs/get-started/install' }),
      }))

  const ipv6 = await ipv6Probe.catch(() => null)
  if (ipv6) {
    const global6 = ipv6.globalAddresses
    const hasGlobal6 = global6.length > 0
    const preferred6 = ipv6.preferredAddress
    items.push(item('ipv6-stack', 'network',
      ipv6.stackEnabled === false ? 'warn' : ipv6.stackEnabled === null ? 'info' : 'ok', false,
      text(
        ipv6.stackEnabled === false ? 'IPv6 协议栈已在本机禁用' : ipv6.stackEnabled === null ? '无法读取 IPv6 协议栈状态' : 'IPv6 协议栈已启用',
        ipv6.stackEnabled === false ? 'The IPv6 stack is disabled on this machine' : ipv6.stackEnabled === null ? 'The IPv6 stack state is unavailable' : 'The IPv6 stack is enabled',
      ),
      {
        ...(ipv6.disabledComponents ? { path: `DisabledComponents=${ipv6.disabledComponents}` } : {}),
        ...(ipv6.stackEnabled === false
          ? { hint: text('可由本页或 Agent 执行开通，需要管理员提权（UAC）。', 'This page or the Agent can enable it; administrator elevation (UAC) is required.'), repair: 'ipv6-enable' as const }
          : {}),
      }))
    items.push(item('ipv6-address', 'network',
      hasGlobal6 ? 'ok' : ipv6.stackEnabled === false ? 'info' : 'warn', false,
      text(
        hasGlobal6 ? `全局 IPv6 地址 ${global6.length} 个${preferred6 ? `，首选 ${preferred6}` : ''}` : '未获取到全局 IPv6 地址',
        hasGlobal6 ? `${global6.length} global IPv6 address(es)${preferred6 ? `, preferred ${preferred6}` : ''}` : 'No global IPv6 address was detected',
      ),
      {
        ...(hasGlobal6 ? { path: global6.slice(0, 4).join('\n') } : {}),
        ...(!hasGlobal6
          ? { hint: text('路由器需开启 IPv6（DHCPv6/路由通告），或联系运营商；也可先用本页开通本机 IPv6。', 'Enable IPv6 on the router (DHCPv6/RA) or contact the ISP; this page can enable the local stack first.'), repair: 'ipv6-enable' as const }
          : {}),
      }))
    items.push(item('ipv6-route', 'network',
      ipv6.defaultRoute === null ? 'info' : ipv6.defaultRoute ? 'ok' : hasGlobal6 ? 'warn' : 'info', false,
      text(
        ipv6.defaultRoute === null ? '未读取 IPv6 默认路由' : ipv6.defaultRoute ? 'IPv6 默认路由存在' : '没有 IPv6 默认路由',
        ipv6.defaultRoute === null ? 'The IPv6 default route is unknown' : ipv6.defaultRoute ? 'An IPv6 default route exists' : 'No IPv6 default route',
      ),
      ipv6.defaultRoute === false && hasGlobal6
        ? { hint: text('确认网卡收到 ::/0 路由；可重新连接网络或重启路由器。', 'Confirm the adapter receives a ::/0 route; reconnect the network or restart the router.') }
        : {}))
    items.push(item('ipv6-dns', 'network',
      ipv6.dns.ok === true ? 'ok' : hasGlobal6 ? 'warn' : 'info', false,
      text(
        ipv6.dns.ok === true ? `AAAA 解析正常${ipv6.dns.addresses[0] ? `（${ipv6.dns.addresses[0]}）` : ''}` : `AAAA 解析失败${ipv6.dns.error ? `：${ipv6.dns.error}` : ''}`,
        ipv6.dns.ok === true ? `AAAA resolution works${ipv6.dns.addresses[0] ? ` (${ipv6.dns.addresses[0]})` : ''}` : `AAAA resolution failed${ipv6.dns.error ? `: ${ipv6.dns.error}` : ''}`,
      ),
      ipv6.dns.ok === true
        ? { path: ipv6.dns.addresses.slice(0, 3).join('\n') }
        : { hint: text('把 DNS 改为运营商或公共 IPv6 DNS 后再检测。', 'Switch to an ISP or public IPv6-capable DNS server and rescan.') }))
    items.push(item('ipv6-outbound', 'network',
      ipv6.outbound.ok === true ? 'ok' : hasGlobal6 ? 'warn' : 'info', false,
      text(
        ipv6.outbound.ok === true ? `IPv6 出口正常（${ipv6.outbound.address}）` : `IPv6 出口探测失败${ipv6.outbound.error ? `：${ipv6.outbound.error}` : ''}`,
        ipv6.outbound.ok === true ? `IPv6 egress works (${ipv6.outbound.address})` : `IPv6 egress probe failed${ipv6.outbound.error ? `: ${ipv6.outbound.error}` : ''}`,
      ),
      ipv6.outbound.ok === false && hasGlobal6
        ? { hint: text('确认防火墙、代理或 VPN 没有拦截 IPv6 出站。', 'Confirm the firewall, proxy or VPN does not block IPv6 egress.') }
        : {}))
  }

  const summary = { ok: 0, warn: 0, missing: 0, unsupported: 0, info: 0 }
  const installers: Record<string, EnvCheckItem['installable']> = {
    node: 'node', python: 'python', uv: 'uv', ffmpeg: 'ffmpeg', ffprobe: 'ffmpeg', ollama: 'ollama',
  }
  const upgrades: Record<string, EnvCheckItem['upgradeable']> = {
    ffmpeg: 'ffmpeg', ffprobe: 'ffmpeg', uv: 'uv', ollama: 'ollama',
  }
  for (const row of items) {
    const installer = installers[row.id]
    if (installer && row.status !== 'ok') row.installable = installer
    const upgrade = upgrades[row.id]
    if (upgrade && row.status === 'ok') row.upgradeable = upgrade
    if (row.id === 'python' && row.status === 'ok' && /^3\.11\./u.test(row.version || '')) row.upgradeable = 'python'
    summary[row.status] += 1
  }
  const required = items.filter(row => row.required)
  const overall: EnvReport['overall'] = required.some(row => row.status === 'missing')
    ? 'missing'
    : required.some(row => row.status === 'warn') || items.some(row => !row.required && (row.status === 'warn' || row.status === 'missing'))
      ? 'warn'
      : 'ok'
  return { checkedAt: new Date().toISOString(), overall, items, summary, capabilities: capabilityReports(items) }
}
