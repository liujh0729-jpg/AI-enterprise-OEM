/**
 * 本机诊断：端口占用、数据目录存储统计与缓存清理。
 *
 * - 端口只读系统网络表（Windows `netstat`，其余 `lsof`），不杀进程。
 * - 存储统计与清理都限定在 `$DSH_HOME/awbotdsh-local-compute` 之内，
 *   不跟随符号链接、不越过受管根目录。
 */
import { execFile } from 'node:child_process'
import { lstat, mkdir, readdir, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/** 一行的端口占用。 */
export interface PortUsage {
  readonly port: number
  readonly pid: number | null
  readonly address: string
}

/** 本插件关心的端口：Ollama 与 ComfyUI 的默认端口。 */
export const WATCHED_PORTS: readonly number[] = [11434, 8188, 8190]

/** 数据根目录：插件状态与缓存都放这里。 */
export function dataRoot(): string {
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'awbotdsh-local-compute')
}

/**
 * 解析 Windows `netstat -ano` 输出。
 * @param stdout - 命令输出。
 * @returns 监听中的端口占用。
 */
export function parseNetstat(stdout: string): PortUsage[] {
  const rows: PortUsage[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 5 || !(parts[0] ?? '').startsWith('TCP')) continue
    if (parts[3] !== 'LISTENING' && parts[3] !== 'LISTEN') continue
    const local = parts[1] ?? ''
    const port = Number(local.slice(local.lastIndexOf(':') + 1))
    const pid = Number(parts[4] ?? '')
    if (Number.isFinite(port)) rows.push({ port, pid: Number.isFinite(pid) ? pid : null, address: local })
  }
  return rows
}

/**
 * 解析 `lsof -nP -iTCP -sTCP:LISTEN` 输出。
 * @param stdout - 命令输出。
 * @returns 监听中的端口占用。
 */
export function parseLsof(stdout: string): PortUsage[] {
  const rows: PortUsage[] = []
  for (const line of stdout.split('\n').slice(1)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 9) continue
    const name = parts[8] ?? ''
    const port = Number(name.slice(name.lastIndexOf(':') + 1))
    const pid = Number(parts[1])
    if (Number.isFinite(port)) rows.push({ port, pid: Number.isFinite(pid) ? pid : null, address: name })
  }
  return rows
}

/**
 * 列出受关注端口的占用情况。
 * @returns 每个被占用端口一行；命令失败时为空。
 */
export async function listWatchedPorts(): Promise<PortUsage[]> {
  try {
    const { stdout } = process.platform === 'win32'
      ? await exec('netstat', ['-ano'], { timeout: 5_000, windowsHide: true })
      : await exec('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], { timeout: 5_000 })
    const rows = process.platform === 'win32' ? parseNetstat(stdout) : parseLsof(stdout)
    return rows.filter((row) => WATCHED_PORTS.includes(row.port))
  } catch {
    // 系统命令缺失或权限受限：按无数据返回，不影响其他功能。
    return []
  }
}

/** 一个目录的占用：总字节数与文件数。 */
export interface StorageUsage {
  readonly path: string
  readonly bytes: number
  readonly files: number
}

async function measure(dir: string, depth = 0): Promise<{ bytes: number; files: number }> {
  if (depth > 8) return { bytes: 0, files: 0 }
  let bytes = 0
  let files = 0
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return { bytes: 0, files: 0 }
  }
  for (const entry of entries) {
    const path = join(dir, entry.name)
    // 不跟随符号链接：只统计普通文件与真实子目录。
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      const nested = await measure(path, depth + 1)
      bytes += nested.bytes
      files += nested.files
    } else if (entry.isFile()) {
      let info
      try {
        info = await lstat(path)
      } catch (error) {
        // 文件在统计期间被删除（ENOENT）：跳过，不影响总量。
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        continue
      }
      bytes += info.size
      files += 1
    }
  }
  return { bytes, files }
}

/**
 * 统计本插件数据目录的占用。
 * @returns 路径、字节数与文件数。
 */
export async function storageUsage(): Promise<StorageUsage> {
  const root = dataRoot()
  await mkdir(root, { recursive: true })
  const { bytes, files } = await measure(root)
  return { path: root, bytes, files }
}

/** 可清理的缓存子目录：只清缓存，不动状态。 */
const CACHE_DIRS = ['cache', 'tmp', 'logs'] as const

/**
 * 清理本插件缓存目录。
 * @returns 清理的目录名与释放的字节数。
 */
export async function clearCaches(): Promise<{ cleared: string[]; freedBytes: number }> {
  const root = dataRoot()
  const cleared: string[] = []
  let freedBytes = 0
  for (const name of CACHE_DIRS) {
    const dir = join(root, name)
    const before = await measure(dir)
    if (before.files === 0) continue
    await rm(dir, { recursive: true, force: true })
    cleared.push(name)
    freedBytes += before.bytes
  }
  return { cleared, freedBytes }
}
