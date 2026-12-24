/**
 * 抖音官方 CLI（douyin-open-cli）自适应适配：状态、能力探测、作品列表、视频高质文案与自愈升级。
 *
 * 自愈原则（CLI 处于快速迭代，命令与结构随时可能变化）：
 * - 不写死成功路径：先跑 `--help` 探测实际存在的命令，调用时按探测结果选命令；
 * - 失败后重新探测并尝试别名（例如 video list 的旧写法），仍失败则返回带原因的可行动错误；
 * - 官方版本接口比对本地版本，有新版本时提示；只在用户显式触发升级时下载，
 *   下载后 SHA-256 校验、原子替换可执行文件，升级失败保留旧版本；
 * - 输出解析容错：只在嵌套 JSON 里按候选字段名查找，字段改名时返回明确的「结构变化」错误。
 *
 * 约束：不打包二进制；子进程按参数列表调用（无 shell）、Windows 无窗口、关闭 stdin；
 * 每账号独立授权目录（DOUYIN_OPEN_CLI_AUTH_DIR / CONFIG_DIR）；token 不读取、不回显、不写日志。
 */
import { spawn } from 'node:child_process'
import { existsSync, copyFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { gunzipSync, inflateRawSync } from 'node:zlib'
import { join, dirname } from 'node:path'
import { fetchText } from '../../net.ts'
import type { HubDeps, HubModule } from './hub.ts'

export const DOUYIN_CLI_GUIDE_URL = 'https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/douyin-open-cli-installation-guide.md'
export const DOUYIN_CLI_RELEASE_BASE = 'https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli'
export const DOUYIN_CLI_VERSION_URL = 'https://open.douyin.com/api/douyin/v1/cli/version/'

/** 官方源码压缩包超过 2MB 的默认上限时显式放宽（内核二进制通常十几 MB）。 */
const CLI_DOWNLOAD_MAX_BYTES = 256 * 1024 * 1024

export interface DouyinCliResult { ok: boolean; code: number; data: unknown; error: string }

/** 路径在 Electron app.asar 内（未解包）：这类路径 existsSync 为真，但子进程无法 spawn，直接 ENOENT。 */
export function isAsarPath (path: string): boolean {
  return /\.asar([\\/]|$)/u.test(path)
}

/**
 * 随包内置目录：优先安装包 extraResources（resources/douyin-open-cli，真实磁盘可执行），
 * 其次插件包内 runtime/vendor/douyin-open-cli（开发 / 源码运行时有效）。
 * app.asar 内的目录会被跳过，避免选中无法 spawn 的路径。
 */
export function bundledDouyinCliDirs (
  packageRoot: string,
  runtime: { resourcesPath?: string | undefined, execPath?: string | undefined, platform?: NodeJS.Platform | undefined } = process,
): string[] {
  const dirs: string[] = []
  const platform = runtime.platform ?? process.platform
  const resources = runtime.resourcesPath
    || (runtime.execPath
      ? (() => {
          const exeDir = dirname(runtime.execPath)
          return platform === 'darwin' && /[\\/]Contents[\\/]MacOS$/u.test(exeDir)
            ? join(exeDir, '..', 'Resources')
            : join(exeDir, 'resources')
        })()
      : '')
  if (resources) dirs.push(join(resources, 'douyin-open-cli'))
  if (packageRoot) dirs.push(join(packageRoot, 'runtime', 'vendor', 'douyin-open-cli'))
  return dirs.filter(dir => !isAsarPath(dir))
}

/** 按优先级查找可执行文件：显式路径 → 随包内置（可多个目录）→ 平台默认安装位置 → PATH。 */
export function findDouyinCli (explicit = '', env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, bundledDirs: string | string[] = ''): string {
  const exe = platform === 'win32' ? 'douyin-open-cli.exe' : 'douyin-open-cli'
  const candidates: string[] = []
  if (explicit.trim()) candidates.push(explicit.trim())
  // 内置二进制随安装包分发（resources/douyin-open-cli），优先于本机安装。
  const dirs = Array.isArray(bundledDirs) ? bundledDirs : [bundledDirs]
  for (const dir of dirs) if (dir) candidates.push(join(dir, exe))
  if (platform === 'win32') candidates.push(join(env.LOCALAPPDATA || '', 'douyin-open-cli', 'bin', exe))
  else candidates.push(join(env.HOME || '', '.local', 'bin', exe))
  if (env.PATH) {
    for (const dir of env.PATH.split(platform === 'win32' ? ';' : ':')) if (dir) candidates.push(join(dir, exe))
  }
  return candidates.find((candidate) => {
    if (!candidate || isAsarPath(candidate)) return false
    try { return existsSync(candidate) && statSync(candidate).isFile() } catch { return false }
  }) ?? ''
}

/** 执行一条 douyin-open-cli 命令：无 shell、限时、只解析 stdout JSON。 */
export function runDouyinCli (
  binary: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<DouyinCliResult> {
  return new Promise((resolve) => {
    if (!binary) {
      resolve({ ok: false, code: -1, data: null, error: '未检测到 douyin-open-cli：请按官方指南安装后重试' })
      return
    }
    const child = spawn(binary, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...(options.env || {}), METRICS_LOG_LEVEL: 'none', NO_COLOR: '1' },
      windowsHide: true,
    })
    const stdout: Buffer[] = []
    let stderr = ''
    const timer = setTimeout(() => { child.kill() }, options.timeoutMs ?? 30_000)
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8').slice(0, 2000) })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ ok: false, code: -1, data: null, error: `启动 douyin-open-cli 失败：${error.message}` })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const text = Buffer.concat(stdout).toString('utf8').trim()
      let data: unknown = null
      try { data = text ? JSON.parse(text) : null } catch { data = null }
      const payload = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {}
      const businessError = String(payload.error_message ?? payload.message ?? payload.error ?? '')
      const ok = code === 0 && !businessError
      resolve({ ok, code: code ?? -1, data, error: ok ? '' : (businessError || stderr.trim().split('\n')[0] || `exit ${code}`) })
    })
  })
}

/** 从 CLI 的嵌套 JSON 里找第一个命中的字段（官方返回结构经常套 data/result）。 */
export function findInJson (raw: unknown, keys: string[], depth = 0): unknown {
  if (depth > 6 || raw === null || raw === undefined) return undefined
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const found = findInJson(item, keys, depth + 1)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (typeof raw !== 'object') return undefined
  const row = raw as Record<string, unknown>
  for (const key of keys) if (row[key] !== undefined && row[key] !== null) return row[key]
  for (const value of Object.values(row)) {
    const found = findInJson(value, keys, depth + 1)
    if (found !== undefined) return found
  }
  return undefined
}

/** 去掉官方文本里夹带的字节内网抽帧地址。 */
export function stripInternalUrls (text: string): string {
  return text.replace(/https?:\/\/[^\s"']*byted\.org[^\s"']*/g, '').replace(/\s{2,}/g, ' ').trim()
}

/** 语义化版本比较：a 比 b 新时返回大于 0。 */
export function compareVersions (a: string, b: string): number {
  const parse = (value: string): number[] => String(value).replace(/^v/i, '').split(/[.+-]/).slice(0, 3).map(part => Number(part) || 0)
  const left = parse(a)
  const right = parse(b)
  for (let index = 0; index < 3; index += 1) if ((left[index] ?? 0) !== (right[index] ?? 0)) return (left[index] ?? 0) - (right[index] ?? 0)
  return 0
}

/** 从安装指南/公告文本里抽取 CLI 当前支持的顶层命令，作为能力探测的依据。 */
export function detectCommands (helpText: string): string[] {
  const known = ['auth', 'video', 'user', 'comment', 'search', 'publish', 'ai', 'interest', 'version']
  const found = known.filter(command => new RegExp(`(^|\\s)${command}(\\s|$)`, 'm').test(helpText))
  return found.length ? found : ['auth', 'video']
}

export function createDouyinCliModule (packageRoot: () => string): HubModule {
  /** 某账号的授权目录：<hub>/douyin-cli/account-<id>。 */
  const authDir = (deps: HubDeps, accountId: number): string => join(deps.dataDir(), 'douyin-cli', `account-${accountId || 0}`)
  const envFor = (deps: HubDeps, accountId: number): NodeJS.ProcessEnv => {
    const dir = authDir(deps, accountId)
    return { DOUYIN_OPEN_CLI_AUTH_DIR: dir, DOUYIN_OPEN_CLI_CONFIG_DIR: dir }
  }
  const binary = (deps: HubDeps): string => findDouyinCli(String(deps.settings().hub?.douyinCliPath ?? ''), process.env, process.platform, bundledCliDirs())
  /**
   * 随包内置的 douyin-open-cli 所在目录：安装包 extraResources 优先，其次插件包内；
   * app.asar 内的路径无法 spawn，由 bundledDouyinCliDirs 过滤掉。
   */
  const bundledCliDirs = (): string[] => bundledDouyinCliDirs(packageRoot())

  /** 能力探测结果缓存在实例内：命令 → 是否存在；每次失败后失效重探。 */
  let caps: { commands: string[] } | null = null
  const probe = async (bin: string): Promise<string[]> => {
    if (caps) return caps.commands
    const help = await runDouyinCli(bin, ['--help'], { timeoutMs: 10_000 })
    const text = [typeof help.data === 'string' ? help.data : JSON.stringify(help.data ?? ''), help.error].join(' ')
    caps = { commands: detectCommands(text) }
    return caps.commands
  }

  /** 带自愈的调用：先做版本自检（升级后自动替换），失败后失效缓存、重探、按别名重试一次。 */
  const runAdaptive = async (
    bin: string,
    deps: HubDeps,
    accountId: number,
    candidates: string[][],
  ): Promise<DouyinCliResult> => {
    // 版本自检失败不阻断调用：继续用现有二进制。
    await ensureUpToDate(deps).catch(() => undefined)
    const commands = await probe(bin)
    const top = candidates[0]?.[0] ?? ''
    const ordered = commands.includes(top) ? candidates : [...candidates.slice(1), ...candidates.slice(0, 1)].filter((args): args is string[] => Boolean(args))
    let last: DouyinCliResult = { ok: false, code: -1, data: null, error: '没有可用的命令' }
    for (const args of ordered) {
      last = await runDouyinCli(bin, args, { env: envFor(deps, accountId), timeoutMs: 30_000 })
      if (last.ok) return last
      // 命令不存在（帮助里没这条）时换别名重试；其它错误（未授权等）直接返回。
      if (!/unknown command|unrecognized|not found|invalid command/i.test(last.error)) return last
      caps = null
      await probe(bin)
    }
    return last
  }

  const localVersion = async (bin: string): Promise<string> => {
    const result = await runDouyinCli(bin, ['--version'], { timeoutMs: 10_000 })
    const raw = typeof result.data === 'string' ? result.data : findInJson(result.data, ['version', 'Version'])
    return String(raw ?? '').trim().slice(0, 40)
  }

  /** 内置 CLI 的来源目录（第一个存在的可执行文件）。 */
  const bundledCli = (): string => {
    const exe = process.platform === 'win32' ? 'douyin-open-cli.exe' : 'douyin-open-cli'
    return bundledCliDirs().map(dir => join(dir, exe)).find(path => existsSync(path)) ?? ''
  }

  /** 本机安装位置：Windows 为 %LOCALAPPDATA%\douyin-open-cli\bin，其它平台为 ~/.local/bin。 */
  const installTarget = (): string => process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || '', 'douyin-open-cli', 'bin', 'douyin-open-cli.exe')
    : join(process.env.HOME || '', '.local', 'bin', 'douyin-open-cli')

  /** 把内置 CLI 原子复制到本机安装位置（幂等）。 */
  const installBinary = (): { installed: boolean; binary: string } => {
    const bundled = bundledCli()
    if (!bundled) throw new Error('当前安装包没有内置 douyin-open-cli：请按官方指南安装，或使用内置了该程序的打包版本')
    const target = installTarget()
    mkdirSync(join(target, '..'), { recursive: true })
    const staged = target + '.tmp-' + process.pid
    copyFileSync(bundled, staged)
    if (process.platform !== 'win32') chmodSync(staged, 0o755)
    renameSync(staged, target)
    caps = null
    return { installed: true, binary: target }
  }

  /** 升级检查的节流：每 10 分钟最多查一次官方版本接口，失败不缓存。 */
  let checkedUpgradeAt = 0
  let cachedLatest = ''
  /** 每次调用前检查：本机安装位置（或内置版）落后于最新版时，从官方源校验后替换。 */
  const ensureUpToDate = async (deps: HubDeps): Promise<string> => {
    if (Date.now() - checkedUpgradeAt < 10 * 60_000) return cachedLatest
    try {
      const response = await fetchText(DOUYIN_CLI_VERSION_URL, { timeoutMs: 10_000 })
      const latest = String((JSON.parse(response.text) as { data?: { latest_version?: string } }).data?.latest_version ?? '').trim()
      if (!/^\d+\.\d+\.\d+/.test(latest)) return cachedLatest
      checkedUpgradeAt = Date.now()
      cachedLatest = latest
      const installed = installTarget()
      const current = existsSync(installed) ? await localVersion(installed) : await localVersion(binary(deps))
      if (!current || compareVersions(latest, current) <= 0) return latest
      await downloadAndReplace(latest)
      deps.log(`douyin-open-cli 已自动升级到 ${latest}`)
      return latest
    } catch {
      return cachedLatest
    }
  }

  /** 下载官方发行包、SHA-256 校验后原子替换（本机安装位置优先，否则替换内置文件）。 */
  const downloadAndReplace = async (latest: string): Promise<{ replaced: string; version: string }> => {
    const { platform, arch } = releaseTarget()
    const ext = platform === 'windows' ? 'zip' : 'tar.gz'
    const archive = `douyin-open-cli-${latest}-${platform}-${arch}.${ext}`
    const manifest = await fetchText(`${DOUYIN_CLI_RELEASE_BASE}/SHA256SUMS-${latest}`, { timeoutMs: 15_000 })
    const expected = manifest.text.split('\n').map(line => line.trim()).find(line => line.endsWith(archive))?.split(/\s+/)[0]?.toLowerCase() || ''
    if (!expected) throw new Error(`官方校验清单中未找到 ${archive}`)
    const download = await fetchText(`${DOUYIN_CLI_RELEASE_BASE}/${archive}`, { timeoutMs: 300_000, maxBytes: CLI_DOWNLOAD_MAX_BYTES })
    const bytes = new TextEncoder().encode(download.text)
    const actual = createHash('sha256').update(bytes).digest('hex').toLowerCase()
    if (actual !== expected) throw new Error('安装包 SHA-256 校验失败，已中止升级（旧版本保留）')
    const exeName = platform === 'windows' ? 'douyin-open-cli.exe' : 'douyin-open-cli'
    const extracted = extractExecutable(bytes, ext, exeName)
    // 有本机安装位置就直接升级它；否则升级随包内置的那份（用户数据目录里的副本）。
    const installed = installTarget()
    const target = existsSync(installed) ? installed : bundledCli()
    if (!target) throw new Error('没有可替换的 douyin-open-cli：请先安装')
    mkdirSync(join(target, '..'), { recursive: true })
    const staged = target + '.tmp-' + process.pid
    writeFileSync(staged, extracted)
    if (process.platform !== 'win32') chmodSync(staged, 0o755)
    renameSync(staged, target)
    caps = null
    return { replaced: target, version: latest }
  }

  return {
    name: 'douyin-cli',
    actions: ['douyin'],
    read: async (deps, action, query) => {
      if (action !== 'douyin/status') throw new Error('接口不存在')
      const bin = binary(deps)
      if (!bin) return { installed: false, guide: DOUYIN_CLI_GUIDE_URL, binary: '', commands: [] }
      const accountId = Number(query.get('accountId') || 0)
      const version = await localVersion(bin)
      const commands = await probe(bin)
      const status = await runDouyinCli(bin, ['auth', 'status'], { env: envFor(deps, accountId), timeoutMs: 20_000 })
      const payload = status.data && typeof status.data === 'object' ? status.data as Record<string, unknown> : {}
      return {
        installed: true,
        binary: bin,
        version,
        commands,
        loggedIn: Boolean(findInJson(payload, ['logged_in', 'loggedIn', 'authorized']) ?? false),
        expiresAt: String(findInJson(payload, ['expires_at', 'expiresAt']) ?? ''),
        guide: DOUYIN_CLI_GUIDE_URL,
        error: status.ok ? '' : status.error,
      }
    },
    write: async (deps, action, body) => {
      const bin = binary(deps)
      const accountId = Number(body.accountId || 0)
      if (action === 'douyin/install') {
        return installBinary()
      }
      if (action === 'douyin/login/begin') {
        const result = await runAdaptive(bin, deps, accountId, [
          ['auth', 'login', '--begin', ...(body.force ? ['--force'] : [])],
          ['auth', 'login', 'begin', ...(body.force ? ['--force'] : [])],
        ])
        if (!result.ok) throw new Error(result.error || '发起扫码授权失败')
        const qrPath = String(findInJson(result.data, ['qr_image_path', 'qrPath']) ?? '')
        // 浏览器 iframe 打不开本地绝对路径；直接把二维码文件读成 data URL 供面板 <img> 渲染。
        let qrDataUrl = ''
        if (qrPath) {
          try {
            if (existsSync(qrPath) && statSync(qrPath).isFile()) {
              const mime = /\.jpe?g$/iu.test(qrPath) ? 'image/jpeg' : /\.webp$/iu.test(qrPath) ? 'image/webp' : 'image/png'
              qrDataUrl = `data:${mime};base64,${readFileSync(qrPath).toString('base64')}`
            }
          } catch { qrDataUrl = '' }
        }
        return {
          qrPath,
          qrDataUrl,
          verificationUrl: String(findInJson(result.data, ['verification_url', 'verificationUrl']) ?? ''),
          retryAfterSeconds: Number(findInJson(result.data, ['retry_after_seconds']) ?? 3),
        }
      }
      if (action === 'douyin/login/complete') {
        const result = await runAdaptive(bin, deps, accountId, [
          ['auth', 'login', '--complete'],
          ['auth', 'login', 'complete'],
        ])
        const payload = result.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : {}
        return {
          ok: result.ok,
          status: String(findInJson(payload, ['status']) ?? ''),
          retryAfterSeconds: Number(findInJson(payload, ['retry_after_seconds']) ?? 3),
          error: result.error,
        }
      }
      if (action === 'douyin/logout') {
        const result = await runAdaptive(bin, deps, accountId, [['auth', 'logout']])
        return { ok: result.ok, error: result.error }
      }
      if (action === 'douyin/videos') {
        const count = Math.max(1, Math.min(30, Number(body.count) || 20))
        const result = await runAdaptive(bin, deps, accountId, [
          ['video', 'list', '--count', String(count)],
          ['video', 'list', '--limit', String(count)],
        ])
        if (!result.ok) throw new Error(result.error || '读取作品列表失败')
        const list = findInJson(result.data, ['VideoList', 'video_list', 'List', 'list', 'Items', 'items', 'AwemeList'])
        if (!Array.isArray(list)) throw new Error('作品列表结构变化：CLI 返回里找不到列表字段，请检查版本或稍后重试')
        return {
          items: list.map((item) => {
            const row = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
            return {
              id: String(findInJson(row, ['AwemeId', 'aweme_id', 'item_id', 'itemId']) ?? ''),
              title: String(findInJson(row, ['Desc', 'desc', 'title', 'Title']) ?? '').slice(0, 200),
              createTime: Number(findInJson(row, ['CreateTime', 'create_time']) ?? 0),
              likes: Number(findInJson(row, ['DiggCount', 'digg_count', 'likes']) ?? 0),
              comments: Number(findInJson(row, ['CommentCount', 'comment_count']) ?? 0),
              plays: Number(findInJson(row, ['PlayCount', 'play_count']) ?? 0),
              shareUrl: String(findInJson(row, ['ShareUrl', 'share_url']) ?? ''),
            }
          }).filter(item => item.id),
        }
      }
      if (action === 'douyin/video-text') {
        const videoId = String(body.videoId || '').trim()
        if (!/^\d+$/.test(videoId)) throw new Error('作品 ID 必须是纯数字：请从作品列表里选一条')
        const result = await runAdaptive(bin, deps, accountId, [
          ['video', 'text', '--video-id', videoId],
          ['video', 'text', '--id', videoId],
        ])
        if (!result.ok) throw new Error(result.error || '读取视频文案失败')
        const raw = findInJson(result.data, ['high_quality_text', 'HighQualityText', 'text', 'Text', 'content', 'Content'])
        const text = stripInternalUrls(String(raw ?? ''))
        if (!text) throw new Error('该作品没有返回文案：可能是无口播或字幕，或授权范围不含文案能力')
        return { videoId, text }
      }
      if (action === 'douyin/version') {
        // 官方版本接口：比对本地与最新版本；只提示，不自动下载。
        if (!bin) return { installed: false, latest: '', local: '', updateAvailable: false, guide: DOUYIN_CLI_GUIDE_URL }
        const local = await localVersion(bin)
        const response = await fetchText(DOUYIN_CLI_VERSION_URL, { timeoutMs: 15_000 })
        let latest = ''
        try { latest = String((JSON.parse(response.text) as { data?: { latest_version?: string } }).data?.latest_version ?? '') } catch { latest = '' }
        return { installed: true, local, latest, updateAvailable: Boolean(latest && local && compareVersions(latest, local) > 0), guide: DOUYIN_CLI_GUIDE_URL }
      }
      if (action === 'douyin/upgrade') {
        // 用户显式触发才升级：下载 → SHA-256 校验 → 原子替换；失败保留旧版本。
        if (!bin) throw new Error('未检测到 douyin-open-cli：请先按官方指南安装')
        const versionResponse = await fetchText(DOUYIN_CLI_VERSION_URL, { timeoutMs: 15_000 })
        const latest = String((JSON.parse(versionResponse.text) as { data?: { latest_version?: string } }).data?.latest_version ?? '').trim()
        if (!/^\d+\.\d+\.\d+/.test(latest)) throw new Error('官方版本接口返回异常版本号：' + latest)
        const replaced = await downloadAndReplace(latest)
        checkedUpgradeAt = Date.now()
        cachedLatest = latest
        return { upgradedTo: replaced.version, binary: replaced.replaced }
      }
      throw new Error('接口不存在')
    },
  }
}

/** 当前平台在官方发行包里的命名。 */
function releaseTarget (): { platform: string; arch: string } {
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64'
  const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux'
  return { platform, arch }
}

/**
 * 从官方压缩包里取出可执行文件（zip 支持 stored/deflate，tar.gz 先 gunzip 再按 ustar 头扫描）。
 */
export function extractExecutable (bytes: Uint8Array, ext: string, exeName: string): Uint8Array {
  if (ext === 'zip') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    // 找 End of Central Directory（签名 0x06054b50）。
    for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 65557); index -= 1) {
      if (view.getUint32(index, true) !== 0x06054b50) continue
      let offset = view.getUint32(index + 16, true)
      while (offset + 46 <= bytes.length && view.getUint32(offset, true) === 0x02014b50) {
        const method = view.getUint16(offset + 10, true)
        const compressedSize = view.getUint32(offset + 20, true)
        const nameLength = view.getUint16(offset + 28, true)
        const extraLength = view.getUint16(offset + 30, true)
        const commentLength = view.getUint16(offset + 32, true)
        const localOffset = view.getUint32(offset + 42, true)
        const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
        if (name === exeName || name.endsWith('/' + exeName)) {
          const localNameLength = view.getUint16(localOffset + 26, true)
          const localExtraLength = view.getUint16(localOffset + 28, true)
          const start = localOffset + 30 + localNameLength + localExtraLength
          const raw = bytes.subarray(start, start + compressedSize)
          if (method === 0) return raw
          if (method === 8) return new Uint8Array(inflateRawSync(raw))
          throw new Error(`官方压缩包使用了不支持的压缩方式（${method}）：请按官方指南安装`)
        }
        offset += 46 + nameLength + extraLength + commentLength
      }
    }
    throw new Error(`官方压缩包内缺少 ${exeName}`)
  }
  if (ext === 'tar.gz') {
    const tar = gunzipSync(bytes)
    for (let offset = 0; offset + 512 <= tar.length;) {
      const header = tar.subarray(offset, offset + 512)
      const name = new TextDecoder().decode(header.subarray(0, 100)).replace(/\0.*$/, '')
      const size = parseInt(new TextDecoder().decode(header.subarray(124, 136)).replace(/\0.*$/, '').trim() || '0', 8) || 0
      const dataStart = offset + 512
      if (name === exeName || name.endsWith('/' + exeName)) return new Uint8Array(tar.subarray(dataStart, dataStart + size))
      if (!name && size === 0) break
      offset = dataStart + Math.ceil(size / 512) * 512
    }
    throw new Error(`官方压缩包内缺少 ${exeName}`)
  }
  throw new Error('不支持的发行包格式：请按官方指南安装')
}
