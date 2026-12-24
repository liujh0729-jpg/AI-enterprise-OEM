import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { EditorId, EditorTarget, AIPDDCutProfile } from './types.js'

/** 剪辑器 id 的唯一出处是 aipddcut-types；这里保留导出，既有 import 无需改动。 */
export type { EditorId }

export interface DetectedEditor {
  readonly id: EditorId
  readonly name: string
  readonly path: string
}

/**
 * 本机剪辑器平台。安装位置、草稿目录与拉起方式都只在这里判断一次，
 * 检测（本文件）与安装（aipddcut-install）共用同一份平台知识。
 */
type EditorPlatform = 'mac' | 'win'

function currentPlatform(): EditorPlatform | null {
  if (process.platform === 'darwin') return 'mac'
  if (process.platform === 'win32') return 'win'
  return null
}

const EDITOR_IDS = ['jianying', 'capcut'] as const

const NAMES: Readonly<Record<EditorId, string>> = { jianying: '剪映专业版', capcut: 'CapCut' }

/** 各剪辑器支持的草稿格式。 */
const PROFILES_OF: Readonly<Record<EditorId, readonly AIPDDCutProfile[]>> = {
  jianying: ['jianying_pro_10', 'jianying_legacy'],
  capcut: ['capcut_legacy'],
}

/** 剪辑器可执行文件的常见安装位置。 */
function installCandidates(id: EditorId, platform: EditorPlatform): string[] {
  const home = homedir()
  if (platform === 'mac') {
    if (id === 'capcut') {
      return ['/Applications/CapCut.app', join(home, 'Applications', 'CapCut.app')]
    }
    return [
      '/Applications/JianyingPro.app',
      '/Applications/剪映专业版.app',
      '/Applications/VideoFusion-macOS.app',
      join(home, 'Applications', 'JianyingPro.app'),
      join(home, 'Applications', '剪映专业版.app'),
      join(home, 'Applications', 'VideoFusion-macOS.app'),
    ]
  }
  if (id === 'capcut') {
    return [
      'C:\\Program Files\\CapCut\\CapCut.exe',
      'C:\\Program Files (x86)\\CapCut\\CapCut.exe',
      'D:\\CapCut\\CapCut.exe',
    ]
  }
  return [
    'C:\\Program Files\\JianyingPro\\JianyingPro.exe',
    'C:\\Program Files (x86)\\JianyingPro\\JianyingPro.exe',
    'D:\\JianyingPro\\JianyingPro.exe',
    'D:\\JianyingPro_high\\JianyingPro.exe',
  ]
}

/** 剪辑器草稿目录的常见位置；安装草稿时按顺序取第一个存在的目录。 */
function draftDirCandidates(id: EditorId, platform: EditorPlatform): string[] {
  if (platform === 'win') {
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    const product = id === 'capcut' ? 'CapCut' : 'JianyingPro'
    return [join(local, product, 'User Data', 'Projects', 'com.lveditor.draft')]
  }
  if (id === 'capcut') {
    return [join(homedir(), 'Movies', 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft')]
  }
  return [join(homedir(), 'Library', 'Containers', 'com.lemon.lvpro', 'Data', 'Documents', 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft')]
}

/** Environment override first, then the platform's usual install locations. */
export function editorCandidates(id: EditorId): string[] {
  const override = id === 'jianying'
    ? (process.env.JIANYING_PATH || process.env.JIANYING_EXE || '')
    : (process.env.CAPCUT_EXE || process.env.CAPCUT_PATH || '')
  const platform = currentPlatform()
  const installed = platform === null ? [] : installCandidates(id, platform)
  return [...(override.trim() ? [override.trim()] : []), ...installed]
}

/**
 * First existing install for one editor.
 * @param id - editor to look for.
 * @param exists - file probe; tests pass their own so the result never depends
 *   on what this machine has installed.
 * @returns the detected editor, or undefined when no candidate exists.
 */
export function detectEditor(
  id: EditorId,
  exists: (path: string) => boolean = existsSync,
): DetectedEditor | undefined {
  const path = editorCandidates(id).find(candidate => exists(candidate))
  return path === undefined ? undefined : { id, name: NAMES[id], path }
}

/**
 * Editors installed on this machine, in jianying → capcut order.
 * @param exists - file probe; tests pass their own.
 * @returns detected editors; empty when neither is installed.
 */
export function detectEditors(exists: (path: string) => boolean = existsSync): DetectedEditor[] {
  return EDITOR_IDS
    .map(id => detectEditor(id, exists))
    .filter((item): item is DetectedEditor => item !== undefined)
}

/**
 * Editors whose draft directory exists on this machine, in jianying → capcut order.
 * Draft installation targets these directories; unsupported platforms report none.
 * @returns existing targets; empty when neither editor ran on this machine yet.
 */
export function editorTargets(): EditorTarget[] {
  const platform = currentPlatform()
  if (platform === null) return []
  return EDITOR_IDS.flatMap((id) => {
    const draftDir = draftDirCandidates(id, platform).find(path => existsSync(path))
    return draftDir === undefined ? [] : [{
      id,
      name: NAMES[id],
      draftDir,
      profiles: PROFILES_OF[id],
      exists: true,
    }]
  })
}

/** `.app` bundle containing a macOS executable path, so `open` can activate it. */
export function macAppBundle(executable: string): string {
  if (executable.endsWith('.app')) return executable
  const marker = '/Contents/MacOS/'
  const index = executable.indexOf(marker)
  return index >= 0 ? executable.slice(0, index) : executable
}

function run(command: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true })
    const abort = () => {
      child.kill()
      reject(new Error('操作已取消'))
    }
    signal?.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`${command} 超时`))
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (code === 0) resolve()
      else reject(new Error(`${command} 退出码 ${code ?? 'unknown'}`))
    })
  })
}

/**
 * Launch the local editor with no arguments so it opens its own draft list.
 * Draft installation already copied the project into the editor's draft directory.
 * @param id - editor to start.
 * @param signal - cancellation; a cancelled automation must not open an editor.
 */
export async function launchEditor(id: EditorId, signal?: AbortSignal): Promise<DetectedEditor> {
  signal?.throwIfAborted()
  const platform = currentPlatform()
  if (platform === null) {
    throw new Error('拉起剪映/CapCut 目前只支持 macOS 与 Windows')
  }
  const editor = detectEditor(id)
  if (editor === undefined) {
    throw new Error(`没有找到${NAMES[id]}：请先安装，或设置环境变量 ${id === 'jianying' ? 'JIANYING_PATH' : 'CAPCUT_EXE'}`)
  }
  if (platform === 'mac') {
    await run('open', [macAppBundle(editor.path)], 20_000, signal)
  } else {
    signal?.throwIfAborted()
    const child = spawn(editor.path, [], { detached: true, stdio: 'ignore', windowsHide: false })
    child.unref()
  }
  return editor
}
