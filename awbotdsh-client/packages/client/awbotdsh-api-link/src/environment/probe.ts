import { execFile } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { homedir, platform as currentPlatform } from 'node:os'
import { delimiter, join } from 'node:path'
import type { DramaRuntimeSettings } from './types.js'
import { dshHome } from '../core/fs.js'
import { strOf } from '../core/json.js'

/** DSH home 由公共内核定义；这里继续 re-export，保持既有导入方（scanner / install / ipv6 / monitor）不变。 */
export { dshHome }

export interface CommandResult {
  ok: boolean
  code: number
  stdout: string
  stderr: string
  error: string
}

export interface CommandOptions {
  cwd?: string
  timeoutMs?: number
}

export type CommandRunner = (command: string, args: readonly string[], options?: CommandOptions) => Promise<CommandResult>

export type HealthProbe = (url: string, timeoutMs?: number) => Promise<boolean>

export type CredentialProbe = (ref: string) => Promise<boolean>

/** execFile 回调的异常：类型面的 Error 接口没有声明 toString，运行时走的是 Error.prototype.toString。 */
type CommandFailure = Error & { toString(): string }

const COMMAND_ENV_NAMES = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'HOME', 'USERPROFILE',
  'APPDATA', 'LOCALAPPDATA', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
])

function commandEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && COMMAND_ENV_NAMES.has(name.toUpperCase())) env[name] = value
  }
  return env
}

export const runCommand: CommandRunner = (command, args, options = {}) => new Promise((resolve) => {
  execFile(command, [...args], {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    timeout: options.timeoutMs ?? 5000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
    env: commandEnvironment(),
  }, (error, stdout, stderr) => {
    const rawCode = (error as { code?: unknown } | null)?.code
    const failure = error === null ? null : error as CommandFailure
    const code = typeof rawCode === 'number' ? rawCode : failure === null ? 0 : 1
    resolve({
      ok: failure === null,
      code,
      stdout: strOf(stdout),
      stderr: strOf(stderr),
      error: failure === null ? '' : failure.message || String(failure),
    })
  })
})

export const probeHealth: HealthProbe = async (url, timeoutMs = 1500) => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' })
    return response.ok
  } catch {
    return false
  }
}

/**
 * 可达性探测：只要服务返回了 HTTP 响应（包含 400/405 等非 2xx）就认为在线；
 * 连接被拒绝、超时或网络错误才算不可达。用于 MCP 这类 GET 不返回 200 的端点。
 */
export const probeReachable: HealthProbe = async (url, timeoutMs = 1500) => {
  try {
    await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' })
    return true
  } catch {
    return false
  }
}

export async function existsFile(path: string): Promise<boolean> {
  return stat(path).then(info => info.isFile()).catch(() => false)
}

export async function existsDir(path: string): Promise<boolean> {
  return stat(path).then(info => info.isDirectory()).catch(() => false)
}

export const PLUGIN_BACKEND_URL = 'http://127.0.0.1:18780'
export const PLUGIN_RENDERER_URL = 'http://127.0.0.1:9847'

export function defaultDramaSettings(): DramaRuntimeSettings {
  return {
    ffmpegPath: '',
    chromeCdpUrl: '',
    chromePath: '',
    backendAutoStart: true,
  }
}

/** 按深度查找目录内的可执行文件；只读目录名，不执行任何程序。 */
function firstFileBelow(directory: string, names: readonly string[], depth: number): string {
  if (depth < 0) return ''
  let entries: import('node:fs').Dirent[]
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return ''
  }
  const wanted = new Set(names.map(name => name.toLowerCase()))
  for (const entry of entries) {
    if (entry.isFile() && wanted.has(entry.name.toLowerCase())) return join(directory, entry.name)
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const found = firstFileBelow(join(directory, entry.name), names, depth - 1)
    if (found) return found
  }
  return ''
}

/** 一个桌面软件的安装候选：环境变量可指向可执行文件或安装目录，roots 是安装根目录（可含带版本号的子目录）。 */
export interface DesktopAppSpec {
  /** 界面显示名。 */
  name: string
  /** 可执行文件名（Windows 带 .exe）。 */
  exe: string
  /** JIANYING_PATH / BLENDER_PATH 一类环境变量的值。 */
  envPaths: string[]
  /** 常见安装根目录。 */
  roots: string[]
  /** 在安装根目录下递归查找的最大深度，默认 2。 */
  rootDepth?: number
}

async function locateDesktopApp(spec: DesktopAppSpec): Promise<string> {
  for (const value of spec.envPaths) {
    const path = value.trim()
    if (!path) continue
    if (await existsFile(path)) return path
    if (await existsDir(path)) {
      const found = firstFileBelow(path, [spec.exe], 3)
      if (found) return found
    }
  }
  const rootDepth = spec.rootDepth ?? 2
  for (const root of spec.roots) {
    const found = firstFileBelow(root, [spec.exe], rootDepth)
    if (found) return found
  }
  return ''
}

/** 剪映专业版 / CapCut 客户端程序候选；Linux 没有桌面版，返回空数组。 */
export function editorAppSpecs(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): DesktopAppSpec[] {
  const jianyingEnv = [env.JIANYING_EXE || '', env.JIANYING_PATH || '']
  const capcutEnv = [env.CAPCUT_EXE || '', env.CAPCUT_PATH || '']
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    const programFiles = env.ProgramFiles || 'C:\\Program Files'
    const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    return [
      {
        name: '剪映专业版',
        exe: 'JianyingPro.exe',
        envPaths: jianyingEnv,
        roots: [join(local, 'JianyingPro'), join(programFiles, 'JianyingPro'), join(programFilesX86, 'JianyingPro'), join(programFiles, 'Jianying Pro')],
      },
      {
        name: 'CapCut',
        exe: 'CapCut.exe',
        envPaths: capcutEnv,
        roots: [join(local, 'CapCut'), join(programFiles, 'CapCut'), join(programFilesX86, 'CapCut')],
      },
    ]
  }
  if (platform === 'darwin') {
    return [
      {
        name: '剪映专业版',
        exe: 'JianyingPro',
        envPaths: jianyingEnv,
        roots: ['/Applications/剪映专业版.app/Contents/MacOS', '/Applications/JianyingPro.app/Contents/MacOS', join(home, 'Applications', '剪映专业版.app', 'Contents', 'MacOS')],
      },
      {
        name: 'CapCut',
        exe: 'CapCut',
        envPaths: capcutEnv,
        roots: ['/Applications/CapCut.app/Contents/MacOS', join(home, 'Applications', 'CapCut.app', 'Contents', 'MacOS')],
      },
    ]
  }
  return []
}

/** Blender（白模 / 3D 预演）候选：BLENDER_PATH、常见安装目录；找不到时调用方回退到 PATH 里的 blender。 */
export function blenderSpec(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): DesktopAppSpec {
  const envPaths = [env.BLENDER_PATH || '', env.BLENDER_EXE || '']
  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || 'C:\\Program Files'
    const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    return {
      name: 'Blender',
      exe: 'blender.exe',
      envPaths,
      roots: [join(programFiles, 'Blender Foundation'), join(local, 'Programs', 'Blender Foundation'), join(local, 'Blender Foundation')],
    }
  }
  if (platform === 'darwin') {
    return {
      name: 'Blender',
      exe: 'Blender',
      envPaths,
      roots: ['/Applications/Blender.app/Contents/MacOS', join(home, 'Applications', 'Blender.app', 'Contents', 'MacOS')],
    }
  }
  return { name: 'Blender', exe: 'blender', envPaths, roots: [] }
}

export function findDesktopApp(spec: DesktopAppSpec): Promise<string> {
  return locateDesktopApp(spec)
}

export function chromeCandidates(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') {
    return [
      env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA,
    ].filter((value): value is string => Boolean(value)).map(base => join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  }
  if (platform === 'darwin') {
    return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', join(home, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')]
  }
  const dirs = strOf(env.PATH).split(delimiter).filter(Boolean)
  return dirs.flatMap(dir => ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].map(name => join(dir, name)))
}

export async function findChrome(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Promise<string> {
  for (const candidate of chromeCandidates(home, platform, env)) {
    if (await existsFile(candidate)) return candidate
  }
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const roots = [
    resources ? join(resources, 'kernels') : '',
    join(dshHome(), 'awbotdsh-browser', 'kernels'),
  ].filter(Boolean)
  for (const root of roots) {
    if (!existsSync(root)) continue
    const found = firstFileBelow(root, ['chrome.exe', 'chrome', 'headless_shell.exe'], 4)
    if (found) return found
  }
  return ''
}

export function editorCandidates(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Array<{ name: string; dir: string }> {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    return [
      { name: '剪映专业版', dir: join(local, 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft') },
      { name: 'CapCut', dir: join(local, 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft') },
    ]
  }
  if (platform === 'darwin') {
    return [
      { name: '剪映专业版', dir: join(home, 'Library', 'Containers', 'com.lemon.lvpro', 'Data', 'Documents', 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft') },
      { name: 'CapCut', dir: join(home, 'Movies', 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft') },
    ]
  }
  return []
}

export async function findEditors(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Promise<string[]> {
  const found: string[] = []
  for (const candidate of editorCandidates(home, platform, env)) {
    if (await existsDir(candidate.dir)) found.push(candidate.name)
  }
  return found
}

export function currentHome(): string {
  return homedir()
}

export function currentPlatformName(): NodeJS.Platform {
  return currentPlatform()
}

export function toolsDir(): string {
  return join(dshHome(), 'awbotdsh-link', 'tools')
}

export function prependInstalledTools(): void {
  const dirs = [
    join(toolsDir(), 'node'),
    join(toolsDir(), 'ffmpeg'),
    join(toolsDir(), 'uv'),
    join(toolsDir(), 'yt-dlp'),
    join(toolsDir(), 'git', 'cmd'),
    join(toolsDir(), 'android-jdk', 'bin'),
    join(toolsDir(), 'android-sdk', 'cmdline-tools', 'latest', 'bin'),
    join(toolsDir(), 'android-sdk', 'platform-tools'),
    join(toolsDir(), 'android-sdk', 'emulator'),
    join(toolsDir(), 'flutter', 'bin'),
  ].filter(path => existsSync(path))
  if (dirs.length === 0) return
  const key = Object.keys(process.env).find(name => name.toUpperCase() === 'PATH') || 'PATH'
  const current = strOf(process.env[key])
  process.env[key] = [...dirs, current].filter(Boolean).join(delimiter)
}
