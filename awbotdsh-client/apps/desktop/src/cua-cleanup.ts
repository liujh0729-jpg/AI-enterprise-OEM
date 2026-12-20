/**
 * 退出兜底：强制结束本次安装目录下拉起的 Windows CUA 共享服务。
 *
 * CUA 的 `dsh-cua-windows.exe --shared-server` 是 Explorer 拥有的共享进程，
 * 正常退出路径不一定会回收它；这里只按可执行文件路径匹配，绝不结束其它安装的进程。
 * 失败不阻断退出。
 */
import { execFile } from 'node:child_process'

/** 依赖注入面：测试不执行真实系统命令。 */
export interface CuaCleanupOptions {
  /** 当前平台；默认 process.platform。 */
  platform?: NodeJS.Platform
  /** 安装目录（大小写不敏感的前缀匹配）。 */
  installDir: string
  /** 执行系统命令；默认 execFile。 */
  run?: (command: string, args: readonly string[], timeoutMs: number) => Promise<string>
}

/** 要清理的 CUA 共享服务可执行文件名。 */
export const CUA_HELPER_NAME = 'dsh-cua-windows.exe'

/**
 * 查找属于安装目录的 CUA 共享服务进程。
 * @param queryOutput - PowerShell 输出：每行 `PID<TAB>PATH`。
 * @param installDir - 安装根目录。
 * @returns 匹配的进程 id。
 */
export function parseOwnedCuaProcesses(queryOutput: string, installDir: string): number[] {
  const prefix = installDir.replace(/[\\/]+$/, '').toLowerCase() + '\\'
  const ids: number[] = []
  for (const line of queryOutput.split(/\r?\n/)) {
    const match = /^\s*(\d+)\t(.+?)\s*$/.exec(line)
    if (!match) continue
    const pid = Number(match[1])
    const path = (match[2] ?? '').replaceAll('/', '\\').toLowerCase()
    if (Number.isInteger(pid) && pid > 0 && path.startsWith(prefix) && path.endsWith(`\\${CUA_HELPER_NAME}`)) ids.push(pid)
  }
  return [...new Set(ids)]
}

const defaultRun = (command: string, args: readonly string[], timeoutMs: number): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(command, [...args], { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })

/**
 * 强制结束属于当前安装目录的 CUA 共享服务。
 * @param options - 平台、安装目录与命令执行器。
 * @returns 已结束的进程 id（没有则为空数组）。
 */
export async function terminateOwnedCuaHelper(options: CuaCleanupOptions): Promise<number[]> {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') return []
  const installDir = options.installDir.trim()
  if (!installDir) return []
  const run = options.run ?? defaultRun
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `Get-CimInstance Win32_Process -Filter "Name='${CUA_HELPER_NAME}'" | ForEach-Object { (@($_.ProcessId, $_.ExecutablePath) -join [char]9) }`,
  ].join('; ')
  const output = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 10_000).catch(() => '')
  const pids = parseOwnedCuaProcesses(output, installDir)
  for (const pid of pids) {
    await run('taskkill.exe', ['/PID', String(pid), '/T', '/F'], 10_000).catch(() => '')
  }
  return pids
}
