/**
 * 已有 ComfyUI 探测：读取创作插件保存的配置与本机目录，
 * 识别用户自己安装的 ComfyUI，供「本地算力」直接复用。
 *
 * 配置要求与内置 ComfyUI 对齐：必须是包含 main.py、comfy 与自带 Python
 * （python_embeded / python / venv）的安装目录，确保点击「启动」即可一键启动；
 * 仅配置 .lnk 快捷方式或缺少 Python 的目录一律拒绝。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, extname, isAbsolute, join, resolve } from 'node:path'

/** 创作插件保存的 ComfyUI 配置（只读）。 */
export interface MediaComfyConfig {
  readonly path: string
  readonly url: string
  readonly launcherPath: string
  readonly launcherKind: string
  readonly customNodesDir: string
}

/** 一次探测到的已有 ComfyUI 信息。 */
export interface DetectedComfyUI {
  /** ComfyUI 源码根目录（包含 main.py 与 comfy/）。 */
  readonly dir: string
  /** 读取到的版本号；读不到为空串。 */
  readonly version: string
  /** 找到的内置 Python 解释器；没有为空串。 */
  readonly python: string
  /** 保留字段：创作插件保存的启动器路径（仅作信息展示，不用于启动）。 */
  readonly launcherPath: string
  /** 创作插件保存的服务地址。 */
  readonly url: string
  /** 发现来源：configured 本插件配置，media-config 创作插件配置，auto-detected 自动搜索常见目录。 */
  readonly source: 'configured' | 'media-config' | 'auto-detected'
  /** 是否满足一键启动条件（包含 main.py 与可用 Python）。 */
  readonly launchable: boolean
}

/** 探测结果：媒体配置原文、命中的已有 ComfyUI 以及显式目录的校验错误。 */
export interface ExternalComfyDetection {
  readonly media: MediaComfyConfig
  readonly detected: DetectedComfyUI | null
  readonly configuredError: string
}

const PYTHON_CANDIDATES = [
  ['python_embeded', 'python.exe'],
  ['python_embedded', 'python.exe'],
  ['python', 'python.exe'],
  ['venv', 'Scripts', 'python.exe'],
  ['.venv', 'Scripts', 'python.exe'],
  ['venv', 'bin', 'python'],
  ['.venv', 'bin', 'python'],
] as const

const MISSING_PYTHON_ERROR = '所选 ComfyUI 目录缺少内置 Python（需要 python_embeded/python.exe、python/python.exe 或 venv/.venv），无法一键启动'
const LNK_ERROR = '不支持使用 .lnk 快捷方式启动 ComfyUI；请选择包含 main.py、comfy 与内置 Python 的 ComfyUI 安装目录'

function defaultDshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory() } catch { return false }
}

function isFile(path: string): boolean {
  try { return statSync(path).isFile() } catch { return false }
}

function isLnkPath(path: string): boolean {
  return extname(path).toLowerCase() === '.lnk'
}

function readComfyVersionSync(dir: string): string {
  try {
    const text = readFileSync(join(dir, 'comfyui_version.py'), 'utf8')
    const match = /__version__\s*=\s*["']([^"']+)["']/.exec(text)
    if (match?.[1]) return match[1].trim().replace(/^v/i, '')
  } catch {
    // 继续读取 pyproject.toml。
  }
  try {
    const text = readFileSync(join(dir, 'pyproject.toml'), 'utf8')
    const section = /\[project\]([\s\S]*?)(?:\n\[|$)/.exec(text)?.[1] ?? ''
    const match = /^\s*version\s*=\s*["']([^"']+)["']/m.exec(section)
    if (match?.[1]) return match[1].trim().replace(/^v/i, '')
  } catch {
    // 读不到版本时返回空串。
  }
  return ''
}

/** 读取创作插件保存的 ComfyUI 配置；缺失或损坏时返回空字段。 */
export function readMediaComfyConfig(dshHome = defaultDshHome()): MediaComfyConfig {
  const path = join(dshHome, 'comfyui', 'config.json')
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as {
      url?: unknown
      launcher?: { path?: unknown; kind?: unknown }
      customNodesDir?: unknown
    }
    const url = typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim().replace(/\/+$/, '') : ''
    const launcherPath = typeof raw.launcher?.path === 'string' ? raw.launcher.path.trim() : ''
    const launcherKind = typeof raw.launcher?.kind === 'string' ? raw.launcher.kind.trim() : ''
    const customNodesDir = typeof raw.customNodesDir === 'string' ? raw.customNodesDir.trim() : ''
    return { path, url, launcherPath, launcherKind, customNodesDir }
  } catch {
    return { path, url: '', launcherPath: '', launcherKind: '', customNodesDir: '' }
  }
}

function findPython(...bases: string[]): string {
  const seen = new Set<string>()
  for (const base of bases) {
    if (!base) continue
    for (const parts of PYTHON_CANDIDATES) {
      const candidate = resolve(base, ...parts)
      if (seen.has(candidate)) continue
      seen.add(candidate)
      if (isFile(candidate)) return candidate
    }
  }
  return ''
}

/**
 * 检查一个输入路径（目录、main.py 或启动器所在目录）是否指向可一键启动的 ComfyUI。
 * @param input - 用户填写的目录或文件路径。
 * @returns 识别到的目录、版本与 Python；启动条件不满足时为 null。
 */
function inspectComfyPath(input: string): { dir: string; version: string; python: string } | null {
  const trimmed = input.trim()
  if (!trimmed || !isAbsolute(trimmed) || trimmed.includes('\0')) return null
  const selected = resolve(trimmed)
  if (!existsSync(selected)) return null
  const base = isDirectory(selected) ? selected : dirname(selected)
  const roots: string[] = [base]
  for (const child of ['ComfyUI', 'comfyui']) roots.push(join(base, child))
  try {
    const appPath = readFileSync(join(base, '.app_path'), 'utf8').trim()
    if (appPath && !isAbsolute(appPath) && !appPath.split(/[\\/]/).includes('..')) roots.unshift(join(base, appPath))
  } catch {
    // 无 .app_path 时按常见目录继续检查。
  }
  for (const root of roots) {
    if (!isFile(join(root, 'main.py')) || !isDirectory(join(root, 'comfy'))) continue
    const python = findPython(root, dirname(root), base)
    if (!python) continue
    return { dir: root, version: readComfyVersionSync(root), python }
  }
  return null
}

/** 判断路径是否包含 ComfyUI 结构（用于给出缺少 Python 的精确提示）。 */
function hasComfyLayout(input: string): boolean {
  const trimmed = input.trim()
  if (!trimmed || !isAbsolute(trimmed) || trimmed.includes('\0')) return false
  const selected = resolve(trimmed)
  if (!existsSync(selected)) return false
  const base = isDirectory(selected) ? selected : dirname(selected)
  for (const root of [base, join(base, 'ComfyUI'), join(base, 'comfyui')]) {
    if (isFile(join(root, 'main.py')) && isDirectory(join(root, 'comfy'))) return true
  }
  return false
}

/**
 * 校验用户显式填写的 ComfyUI 安装目录。
 * 必须与内置 ComfyUI 配置要求一致：包含 main.py、comfy 与自带 Python，可直接一键启动。
 */
export function validateExternalComfyDir(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('请填写 ComfyUI 安装目录（需要包含 main.py、comfy 与内置 Python）')
  if (!isAbsolute(trimmed)) throw new Error('ComfyUI 安装目录需要填写本机绝对路径')
  if (!existsSync(trimmed)) throw new Error(`ComfyUI 安装目录不存在：${trimmed}`)
  const inspected = inspectComfyPath(trimmed)
  if (inspected === null) {
    if (hasComfyLayout(trimmed)) throw new Error(MISSING_PYTHON_ERROR)
    throw new Error('所选目录不是有效的 ComfyUI 安装目录（需要包含 main.py、comfy 与内置 Python）')
  }
  return inspected.dir
}

/** 自动搜索选项：默认关闭，只有用户点击「自动检测」时才扫描常见目录。 */
export interface ExternalComfySearchOptions {
  readonly search?: boolean
  /** 测试可覆盖搜索根目录；缺省为家目录、桌面/下载/文档与各磁盘根目录。 */
  readonly searchRoots?: readonly string[]
}

const SEARCH_NAME = /comfy|aki|绘世/i
const SEARCH_IGNORED = new Set([
  '$recycle.bin', 'system volume information', 'windows', 'winsxs', 'node_modules', '.git',
  'programdata', 'recovery', 'perflogs', 'msocache', '__pycache__',
])

function listDirectories(parent: string, limit: number): string[] {
  try {
    return readdirSync(parent, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .slice(0, limit)
      .map(entry => entry.name)
  } catch {
    return []
  }
}

/** 收集可能包含 ComfyUI 的候选目录：只读目录名，最多两层，避免全盘深扫。 */
function discoverComfyCandidates(searchRoots: readonly string[]): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const add = (path: string): void => {
    const key = resolve(path)
    if (!seen.has(key)) {
      seen.add(key)
      found.push(key)
    }
  }
  for (const root of searchRoots) {
    if (!root || !existsSync(root)) continue
    // 根目录本身可能就是 ComfyUI 便携包。
    for (const name of listDirectories(root, 160)) {
      const lower = name.toLowerCase()
      if (SEARCH_IGNORED.has(lower)) continue
      const full = join(root, name)
      if (SEARCH_NAME.test(name)) add(full)
      if (SEARCH_NAME.test(name) || found.length > 80) continue
      for (const child of listDirectories(full, 120)) {
        if (SEARCH_IGNORED.has(child.toLowerCase())) continue
        if (SEARCH_NAME.test(child)) add(join(full, child))
      }
    }
  }
  return found
}

function defaultSearchRoots(): string[] {
  const home = homedir()
  const roots = [
    home,
    join(home, 'Desktop'),
    join(home, 'Downloads'),
    join(home, 'Documents'),
  ]
  if (process.platform === 'win32') {
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') roots.push(`${letter}:/`)
  } else {
    roots.push('/')
  }
  return roots
}

function toDetected(
  inspected: { dir: string; version: string; python: string },
  url: string,
  source: DetectedComfyUI['source'],
): DetectedComfyUI {
  return { ...inspected, launcherPath: '', url, source, launchable: true }
}

/**
 * 检测已有 ComfyUI：显式配置的目录优先，其次创作插件保存的启动器与 custom_nodes；
 * 开启自动搜索时再扫描家目录、桌面/下载/文档与各磁盘根目录下的常见 ComfyUI 目录。
 * 仅接受可一键启动（包含 main.py 与内置 Python）的目录；.lnk 快捷方式不参与检测。
 * @param configuredDir - 本插件配置的已有 ComfyUI 目录（可为空）。
 * @param dshHome - DSH 数据根目录（测试可覆盖）。
 * @param options - 是否自动搜索以及搜索根目录（测试可覆盖）。
 */
export function detectExternalComfyUI(
  configuredDir = '',
  dshHome = defaultDshHome(),
  options: ExternalComfySearchOptions = {},
): ExternalComfyDetection {
  const media = readMediaComfyConfig(dshHome)
  const configured = configuredDir.trim()
  let configuredError = ''
  let detected: DetectedComfyUI | null = null
  let mediaLnkIgnored = false
  let mediaMissingPython = false
  if (configured) {
    if (existsSync(configured) && hasComfyLayout(configured) && inspectComfyPath(configured) === null) {
      configuredError = MISSING_PYTHON_ERROR
    } else {
      const inspected = inspectComfyPath(configured)
      if (inspected !== null) {
        detected = toDetected(inspected, media.url, 'configured')
      } else {
        configuredError = isAbsolute(configured) && existsSync(configured)
          ? '所选目录不是有效的 ComfyUI 安装目录（需要包含 main.py、comfy 与内置 Python）'
          : isAbsolute(configured)
            ? `ComfyUI 安装目录不存在：${configured}`
            : 'ComfyUI 安装目录需要填写本机绝对路径'
      }
    }
  }
  if (detected === null) {
    const candidates: string[] = []
    if (media.launcherPath) {
      if (isLnkPath(media.launcherPath)) mediaLnkIgnored = true
      else candidates.push(media.launcherPath)
    }
    if (media.customNodesDir) candidates.push(dirname(media.customNodesDir))
    for (const candidate of candidates) {
      const inspected = inspectComfyPath(candidate)
      if (inspected !== null) {
        detected = toDetected(inspected, media.url, 'media-config')
        break
      }
      if (hasComfyLayout(candidate)) mediaMissingPython = true
    }
  }
  let searchedMissingPython = false
  if (detected === null && options.search === true) {
    for (const candidate of discoverComfyCandidates(options.searchRoots ?? defaultSearchRoots())) {
      const inspected = inspectComfyPath(candidate)
      if (inspected !== null) {
        detected = toDetected(inspected, media.url, 'auto-detected')
        break
      }
      if (hasComfyLayout(candidate)) searchedMissingPython = true
    }
  }
  if (!configuredError && detected === null) {
    if (mediaMissingPython || searchedMissingPython) configuredError = MISSING_PYTHON_ERROR
    else if (mediaLnkIgnored) configuredError = LNK_ERROR
  }
  return { media, detected, configuredError }
}

/** 外部启动请求：可执行文件、参数与工作目录。 */
export interface ExternalComfyLaunch {
  readonly executable: string
  readonly args: readonly string[]
  readonly cwd: string
}

/**
 * 根据已探测到的已有 ComfyUI 生成启动命令。
 * 与内置模式一致，始终使用其内置 Python 启动 main.py，保证「启动」按钮一键可用。
 * @param detected - 探测结果。
 * @param url - 配置的本地回环服务地址。
 * @returns 启动请求；无法构造时为 null。
 */
export function buildExternalComfyLaunch(detected: DetectedComfyUI, url: string): ExternalComfyLaunch | null {
  const mainPy = join(detected.dir, 'main.py')
  if (!detected.python || !isFile(detected.python) || !isFile(mainPy)) return null
  const parsed = new URL(url)
  const host = parsed.hostname === 'localhost' || parsed.hostname === '::1' || parsed.hostname === '[::1]'
    ? '127.0.0.1'
    : parsed.hostname
  const port = parsed.port || '8188'
  return {
    executable: detected.python,
    args: ['-s', mainPy, '--listen', host, '--port', port],
    cwd: detected.dir,
  }
}
