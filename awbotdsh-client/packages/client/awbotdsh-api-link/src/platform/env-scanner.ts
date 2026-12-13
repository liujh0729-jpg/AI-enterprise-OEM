import { join } from 'node:path'
import { statfs } from 'node:fs/promises'
import { totalmem } from 'node:os'
import type { BilingualText, DramaRuntimeSettings, EnvCheckItem, EnvGroup, EnvReport, EnvStatus, Ipv6Check } from './env-types.js'
import {
  currentHome, currentPlatformName, dshHome as defaultDshHome, existsFile,
  findChrome, findEditors, PLUGIN_RENDERER_URL, probeHealth, readDramaRuntimeSettings, runCommand,
  type CommandResult, type CommandRunner, type CredentialProbe, type HealthProbe,
} from './env-probe.js'
import { readRuntimePorts } from './env-ports.js'
import { scanIpv6 } from './env-ipv6.js'
import { OLLAMA_BASE_URL, listOllamaModels, locateOllama } from './ollama.js'
import { strOf } from '../narrow.js'


export interface ScanOptions {
  dshHome?: string
  home?: string
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  settings?: DramaRuntimeSettings
  run?: CommandRunner
  probe?: HealthProbe
  hasCredential?: CredentialProbe
  release?: (repo: string) => Promise<{ tag: string; url: string } | null>
  ipv6?: () => Promise<Ipv6Check>
  ollamaModels?: () => Promise<string[]>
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

function item(
  id: string,
  group: EnvGroup,
  status: EnvStatus,
  required: boolean,
  detail: BilingualText,
  extra: Pick<EnvCheckItem, 'version' | 'path' | 'hint' | 'installable' | 'upgradeable' | 'updateUrl' | 'repair'> = {},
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

function localProbeUrl(raw: string, path: string): string {
  const base = strOf(raw).trim().replace(/\/+$/, '')
  return `${base}${path}`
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
  const settings = options.settings ?? await readDramaRuntimeSettings(dshHome)
  const run = options.run ?? runCommand
  const probe = options.probe ?? probeHealth
  const hasCredential = options.hasCredential ?? (() => Promise.resolve(false))
  const releaseLookup = options.release ?? latestRelease
  const ipv6Probe = (options.ipv6 ?? (() => scanIpv6({ platform })))()

  const ffmpegEnv = settings.ffmpegPath || env.FFMPEG_PATH || ''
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
  const chromeUrl = settings.chromeCdpUrl || env.ST_CHROME_CDP_URL || 'http://127.0.0.1:9222'
  const faceswapUrl = (env.AWBOTDSH_FACESWAP_URL || 'http://127.0.0.1:18999').replace(/\/+$/, '')
  const configuredChrome = settings.chromePath && await existsFile(settings.chromePath) ? settings.chromePath : ''
  const runtimePorts = await readRuntimePorts(dshHome)
  const rendererProbeUrl = runtimePorts.find(state => state.kind === 'renderer')?.url || PLUGIN_RENDERER_URL

  const [python, uv, ffmpeg, ffprobe, ytdlp, chromeInstalled, editors, aipddKey] = await Promise.all([
    detectPython(run, platform),
    run('uv', ['--version'], { timeoutMs: 4000 }),
    run(ffmpegCommand, ['-version'], { timeoutMs: 4000 }),
    run(ffprobeCommand, ['-version'], { timeoutMs: 4000 }),
    run(ytdlpCommand, ['--version'], { timeoutMs: 4000 }),
    findChrome(home, platform, env).then(found => configuredChrome || found),
    findEditors(home, platform, env),
    hasCredential('AIPDD_API_KEY'),
  ])
  const [chromeCdp, rendererHealth, faceswapHealth] = await Promise.all([
    probe(localProbeUrl(chromeUrl, '/json/version'), 1600),
    probe(localProbeUrl(rendererProbeUrl, '/health'), 1600),
    probe(localProbeUrl(faceswapUrl, '/state'), 1200),
  ])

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
      { hint: text('影视合成、MG 与音频处理依赖 FFmpeg；也可在「应用设置 → 创作」填写 FFmpeg 路径', 'Compose, MG and audio pipelines require FFmpeg; you can also set its path in Settings → App settings → Create') }))

  const ffprobeLine = firstLine(ffprobe)
  const ffprobeVersion = /ffprobe version\s+(\S+)/i.exec(ffprobeLine)?.[1] || ''
  items.push(ffprobe.ok && ffprobeVersion
    ? item('ffprobe', 'runtime', 'ok', true, text(`FFprobe ${ffprobeVersion}`, `FFprobe ${ffprobeVersion}`), { version: ffprobeVersion, path: ffprobeCommand })
    : item('ffprobe', 'runtime', 'missing', true,
      text('未找到 FFprobe', 'FFprobe was not found'),
      { hint: text('FFprobe 与 FFmpeg 同包提供；安装后重启客户端再检测', 'FFprobe ships with FFmpeg; install it and restart the client before rescanning') }))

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
      { path: chromeUrl, hint: text('安装 Chrome 并以调试端口启动；或在「应用设置 → 创作」填写 CDP 地址', 'Install Chrome and start it with a debugging port, or set the CDP URL in Settings → App settings → Create') }))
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

  items.push(item('vectcut', 'vectcut', 'ok', true, text('VectCut 本地草稿引擎已内置', 'VectCut local draft engine is bundled')))
  items.push(editors.length
    ? item('vectcut-editor', 'vectcut', 'ok', false, text(`已检测到：${editors.join('、')}`, `Detected: ${editors.join(', ')}`))
    : item('vectcut-editor', 'vectcut', 'info', false,
      text('未检测到剪映 / CapCut 草稿目录', 'No Jianying / CapCut draft directory was detected'),
      { hint: text('仍可保存草稿到自定义目录；安装并启动一次剪映或 CapCut 后会自动识别', 'Drafts can still be saved to a custom directory; install and open Jianying or CapCut once to enable detection') }))

  items.push(aipddKey
    ? item('key-aipdd', 'credentials', 'ok', false, text('AIPDD_API_KEY 已配置', 'AIPDD_API_KEY is configured'))
    : item('key-aipdd', 'credentials', 'warn', false,
      text('AIPDD_API_KEY 未配置，图片/视频/语音阶段不可用', 'AIPDD_API_KEY is missing; image/video/speech stages are unavailable'),
      { hint: text('在「设置 → 模型 → AIPDD」或凭据管理里配置；只检查是否存在，不读取值', 'Configure it under Settings → Models → AIPDD; only existence is checked, never the value') }))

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

  const summary = { ok: 0, warn: 0, missing: 0, info: 0 }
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
  return { checkedAt: new Date().toISOString(), overall, items, summary }
}
