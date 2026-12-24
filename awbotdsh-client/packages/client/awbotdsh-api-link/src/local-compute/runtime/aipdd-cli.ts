/**
 * AIPDD 共享算力 CLI（@aipdd/cli）的随包定位与只读状态解析。
 *
 * 插件分发包在 `cli/<platform>-<arch>/` 下携带官方 CLI 二进制；
 * 本模块只定位、校验并解析它的 JSON 输出，不安装任何东西，
 * 也不把第三方代码写进源码树。
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 受支持的目标平台（与官方 @aipdd/cli 子包一致）。 */
export type AipddCliPlatform = 'win32-x64' | 'win32-arm64' | 'darwin-x64' | 'darwin-arm64'

/** 随包 CLI 的解析结果。 */
export type AipddCliResolution =
  | { readonly ok: true; readonly executable: string; readonly platform: AipddCliPlatform; readonly version: string }
  | { readonly ok: false; readonly reason: string }

/** CLI 清单：产物文件与版本。 */
export interface AipddCliManifest {
  readonly version: string
  readonly artifact: string
}

const MANIFEST_RELATIVE = join('cli', 'manifest.json')
const MAX_PARENT_DEPTH = 3
const ARTIFACT_NAME = /^[A-Za-z0-9._-]+$/

/** 当前进程对应的目标平台；不受支持时为 null。 */
export function currentAipddCliPlatform(platform = process.platform, arch = process.arch): AipddCliPlatform | null {
  const key = `${platform}-${arch}`
  if (key === 'win32-x64' || key === 'win32-arm64' || key === 'darwin-x64' || key === 'darwin-arm64') return key
  return null
}

/** 把 asar 内目录映射到 app.asar.unpacked。 */
function asarUnpackedDir(dir: string): string | null {
  const parts = resolve(dir).split(/[\\/]/)
  const index = parts.lastIndexOf('app.asar')
  if (index < 0) return null
  const next = [...parts]
  next[index] = 'app.asar.unpacked'
  const candidate = next.join('/')
  return existsSync(candidate) ? candidate : null
}

function readManifest(root: string): AipddCliManifest | null {
  try {
    const raw = JSON.parse(readFileSync(join(root, MANIFEST_RELATIVE), 'utf8')) as Record<string, unknown>
    const version = typeof raw.version === 'string' ? raw.version.trim() : ''
    const artifact = typeof raw.artifact === 'string' ? raw.artifact.trim() : ''
    if (!version || !artifact || artifact === '.' || artifact === '..' || !ARTIFACT_NAME.test(artifact)) return null
    return { version, artifact }
  } catch {
    return null
  }
}

/**
 * 解析随包 CLI 可执行文件。
 * @param platform - 目标平台标识；默认当前进程。
 * @param startDir - 查找起点，默认当前模块所在目录（测试可覆盖）。
 */
export function resolveAipddCli(
  platform: AipddCliPlatform | null = currentAipddCliPlatform(),
  startDir: string = dirname(fileURLToPath(import.meta.url)),
): AipddCliResolution {
  if (platform === null) return { ok: false, reason: `当前平台不支持 AIPDD CLI（${process.platform}-${process.arch}）` }
  let current = resolve(startDir)
  for (let depth = 0; depth <= MAX_PARENT_DEPTH; depth += 1) {
    const unpacked = asarUnpackedDir(current)
    for (const root of [unpacked, current]) {
      if (root === null) continue
      const manifest = readManifest(root)
      if (manifest === null) continue
      const executable = join(root, 'cli', platform, manifest.artifact)
      if (!existsSync(executable)) {
        return { ok: false, reason: `随包 AIPDD CLI 产物缺失（cli/${platform}/${manifest.artifact}）` }
      }
      return { ok: true, executable, platform, version: manifest.version }
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return { ok: false, reason: '未找到随包 AIPDD CLI 清单（cli/manifest.json）' }
}

/** CLI 输出的通用 JSON 形状。 */
export interface AipddCliJson {
  readonly ok?: boolean
  readonly code?: string
  readonly message?: string
  readonly [key: string]: unknown
}

/** 解析 CLI 的 `--json` 输出；尾部非 JSON 行（进度提示）会被忽略。 */
export function parseAipddCliJson(stdout: string): AipddCliJson | null {
  const text = stdout.trim()
  if (!text) return null
  const lines = text.split(/\r?\n/)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines.slice(index).join('\n').trim()
    if (!line.startsWith('{')) continue
    try {
      const parsed: unknown = JSON.parse(line)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as AipddCliJson
    } catch {
      // 继续尝试更短的后缀。
    }
  }
  return null
}

/**
 * 隐藏随包 CLI 及其后台 worker / Python 子进程带出的控制台窗口。
 * 只处理可执行文件等于本次启动的 aipdd.exe 的进程树，不影响其它进程；失败静默忽略。
 * @param executable - 本次启动的随包 CLI 可执行文件绝对路径。
 */
export function hideAipddWorkerWindows(executable: string): Promise<void> {
  if (process.platform !== 'win32' || !executable) return Promise.resolve()
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    'Add-Type @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class AipddWin { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); }',
    '"@',
    '$exe = $env:AIPDD_CLI_PATH',
    '$all = @(Get-CimInstance Win32_Process)',
    '$roots = @($all | Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -ieq $exe) })',
    '$targets = New-Object System.Collections.Generic.HashSet[int]',
    '$queue = New-Object System.Collections.Generic.Queue[object]',
    'foreach ($r in $roots) { $queue.Enqueue($r) }',
    'while ($queue.Count -gt 0) {',
    '  $p = $queue.Dequeue()',
    '  $pidValue = [int]$p.ProcessId',
    '  if (-not $targets.Add($pidValue)) { continue }',
    '  foreach ($c in $all | Where-Object { $_.ParentProcessId -eq $p.ProcessId }) { $queue.Enqueue($c) }',
    '}',
    'foreach ($id in $targets) {',
    '  $proc = Get-Process -Id $id -ErrorAction SilentlyContinue',
    '  if ($proc -and $proc.MainWindowHandle -ne 0) { [AipddWin]::ShowWindow($proc.MainWindowHandle, 0) | Out-Null }',
    '}',
  ].join('\n')
  return new Promise((resolvePromise) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
      timeout: 10_000,
      windowsHide: true,
      env: { ...process.env, AIPDD_CLI_PATH: executable },
    }, () => { resolvePromise() })
  })
}

/** 能力目录里的一项（CLI `list` / `doctor` 的 catalog.capabilities）。 */
export interface AipddCliCapability {
  readonly capability: string
  readonly taskType: string
  readonly executor: string
  readonly localReady: boolean
  readonly localCode: string
  readonly localMessage: string
  /** 本地环境缺失项（如 funasr_onnx、funasr_model）。 */
  readonly localMissing: readonly string[]
  /** CLI 检测到的本地 Python。 */
  readonly localPython: string
  /** CLI 检测到的模型目录。 */
  readonly localModel: string
  /** CLI 数据目录。 */
  readonly localDataDir: string
  /** 试单状态（untested / passed / failed 等）。 */
  readonly trial: string
  readonly trialId: string | null
}

/** CLI 日志中的一条事件。 */
export interface AipddCliEvent {
  readonly phase: string
  readonly taskId: string
  readonly time: string
  readonly code: string
}

/** 从 CLI `logs --json` 输出中提取事件列表（截取最近 100 条）。 */
export function aipddEvents(json: AipddCliJson | null): AipddCliEvent[] {
  const events = json?.events
  if (!Array.isArray(events)) return []
  return events.flatMap((raw: unknown) => {
    if (!raw || typeof raw !== 'object') return []
    const row = raw as Record<string, unknown>
    const phase = typeof row.phase === 'string' ? row.phase : ''
    if (!phase) return []
    return [{
      phase,
      taskId: typeof row.task_id === 'string' ? row.task_id : '',
      time: typeof row.time === 'string' ? row.time : '',
      code: typeof row.code === 'string' ? row.code : '',
    }]
  }).slice(-100)
}

/** 从 CLI JSON 中提取能力目录。 */
export function aipddCapabilities(json: AipddCliJson | null): AipddCliCapability[] {
  const catalog = json?.catalog
  if (!catalog || typeof catalog !== 'object') return []
  const rows = (catalog as { capabilities?: unknown }).capabilities
  if (!Array.isArray(rows)) return []
  return rows.flatMap((row: unknown) => {
    if (!row || typeof row !== 'object') return []
    const value = row as Record<string, unknown>
    const local = value.local && typeof value.local === 'object' ? value.local as Record<string, unknown> : {}
    const capability = typeof value.capability === 'string' ? value.capability : ''
    if (!capability) return []
    const localMissing = Array.isArray(local.missing)
      ? local.missing.filter((item): item is string => typeof item === 'string')
      : []
    return [{
      capability,
      taskType: typeof value.task_type === 'string' ? value.task_type : '',
      executor: typeof value.executor === 'string' ? value.executor : '',
      localReady: local.ready === true,
      localCode: typeof local.code === 'string' ? local.code : '',
      localMessage: typeof local.message === 'string' ? local.message : '',
      localMissing,
      localPython: typeof local.python === 'string' ? local.python : '',
      localModel: typeof local.model === 'string' ? local.model : '',
      localDataDir: typeof local.data_dir === 'string' ? local.data_dir : '',
      trial: typeof value.trial === 'string' ? value.trial : '',
      trialId: typeof value.trial_id === 'string' && value.trial_id ? value.trial_id : null,
    }]
  })
}
