import { constants as fsConstants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { COLLECTION_LIMITS } from './constants.ts'
import type { InsightSettings, TextSelection } from './types.ts'
import { readJsonFile, writeJsonFile } from './shared/json-store.ts'

/** DSH 数据目录；与宿主其它插件保持同一约定。 */
export function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/** 生态数据目录名：与 `dsh.id`、README 的数据布局 `$DSH_HOME/<DATA_DIR>/{world,...}` 一致。 */
export const DATA_DIR = 'awbotdsh-ecosystem'
/** 智慧分析时期的目录名；仍需一次性并入生态目录。 */
export const LEGACY_DATA_DIR = 'awbotdsh-insight'
/** 上一版误用独立 intelligent-work 插件身份写入的目录名；只读合并，绝不删除（另一插件可能仍在用）。 */
export const PREVIOUS_DATA_DIR = 'awbotdsh-intelligent-work'

/** 需要并入生态目录的旧目录，按“越新越先”处理：同名文件冲突时保留上一版插件写下的内容。 */
const LEGACY_DIRS: readonly string[] = [PREVIOUS_DATA_DIR, LEGACY_DATA_DIR]

/** 本插件的数据根目录（生态根，与 `appcenter/config.ts` 的 `ecosystemRoot()` 是同一个路径）。 */
export function pluginRoot(): string {
  return join(dshHome(), DATA_DIR)
}

/** 一条未合并的记录：源路径、目标路径、原因与补充说明，供运维对账。 */
export interface LegacyMergeConflict {
  /** 源的绝对路径。 */
  source: string
  /** 目标的绝对路径（源整体不可用时为空串）。 */
  target: string
  /** `content-differs` 目标已有同名不同内容文件；`target-not-file` 目标同名条目不是普通文件；`source-symlink` / `source-not-directory` 旧目录本身不可合并。 */
  reason: 'content-differs' | 'target-not-file' | 'source-symlink' | 'source-not-directory'
  /** 补充说明。 */
  detail: string
}

/** 单个旧目录的合并结果。 */
export interface LegacyMergeSource {
  /** 旧目录绝对路径。 */
  path: string
  /** `missing` 不存在；`merged` 已合并完（新写入与既有同内容文件数见 copied / kept）；`skipped` 源不是可合并的目录；`partial` 有文件因冲突或错误未合并。 */
  status: 'missing' | 'merged' | 'skipped' | 'partial'
  /** 本次新写入目标的文件数。 */
  copied: number
  /** 目标已有同内容文件、本次跳过的文件数。 */
  kept: number
}

/** 一次性合并的结果：启动流程用它写日志，失败可诊断而不抛错。 */
export interface LegacyMergeReport {
  /** 目标生态根绝对路径。 */
  target: string
  /** 每个旧目录的处理结果。 */
  sources: LegacyMergeSource[]
  /** 未合并的条目。 */
  conflicts: LegacyMergeConflict[]
  /** 读写错误（一条一行）；有错误说明合并未完成，旧目录保持原样。 */
  errors: string[]
}

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : ''
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface MergeState {
  report: LegacyMergeReport
  source: LegacyMergeSource
  /** 该源是否出过冲突或错误；出了就不算完整合并。 */
  dirty: boolean
}

/** 两个文件字节是否一致；读取失败按“不一致”处理，交给冲突分支记录。 */
function sameContent(from: string, to: string): boolean {
  try {
    return readFileSync(from).equals(readFileSync(to))
  } catch {
    return false
  }
}

/**
 * 合并单个文件：目标已存在就只比对，绝不覆盖。
 * 同内容视为已完成（重跑幂等）；不同内容记冲突，留给人工确认。
 */
function mergeFile(from: string, to: string, state: MergeState): void {
  let existing: ReturnType<typeof lstatSync> | null = null
  try {
    existing = lstatSync(to)
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') {
      state.report.errors.push(`检查目标失败：${to}：${message(error)}`)
      state.dirty = true
      return
    }
  }
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isFile()) {
      state.report.conflicts.push({ source: from, target: to, reason: 'target-not-file', detail: '目标同名条目不是普通文件，拒绝覆盖' })
      state.dirty = true
      return
    }
    if (sameContent(from, to)) {
      state.source.kept += 1
      return
    }
    state.report.conflicts.push({ source: from, target: to, reason: 'content-differs', detail: '目标已有同名文件且内容不同' })
    state.dirty = true
    return
  }
  try {
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(from, to, fsConstants.COPYFILE_EXCL)
    state.source.copied += 1
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
      state.report.conflicts.push({ source: from, target: to, reason: 'content-differs', detail: '合并期间目标被其它进程写入' })
      state.dirty = true
      return
    }
    state.report.errors.push(`复制失败：${from} → ${to}：${message(error)}`)
    state.dirty = true
  }
}

/** 递归合并目录；符号链接一律拒绝，不跟随、不复制。 */
function mergeTree(fromDir: string, toDir: string, state: MergeState): void {
  let entries: string[]
  try {
    entries = readdirSync(fromDir)
  } catch (error) {
    state.report.errors.push(`读取目录失败：${fromDir}：${message(error)}`)
    state.dirty = true
    return
  }
  for (const name of entries) {
    const from = join(fromDir, name)
    const to = join(toDir, name)
    let stats: ReturnType<typeof lstatSync>
    try {
      stats = lstatSync(from)
    } catch (error) {
      state.report.errors.push(`读取条目失败：${from}：${message(error)}`)
      state.dirty = true
      continue
    }
    if (stats.isSymbolicLink()) {
      state.report.conflicts.push({ source: from, target: to, reason: 'source-symlink', detail: '源条目是符号链接，拒绝跟随' })
      state.dirty = true
      continue
    }
    if (stats.isDirectory()) {
      mergeTree(from, to, state)
      continue
    }
    if (!stats.isFile()) continue
    mergeFile(from, to, state)
  }
}

/**
 * 把旧目录一次性并入生态根：`awbotdsh-intelligent-work`（上一版误用的插件目录）与
 * `awbotdsh-insight`（更早的目录名）。
 *
 * - 只加文件：目标已有同名文件一律不覆盖；同内容跳过（重跑幂等），不同内容记冲突。
 * - 源保持原样：`awbotdsh-intelligent-work` 可能被独立插件继续使用，任何情况下都不删除；源目录本身就是迁移前的快照。
 * - 不再整目录 `cp`：逐文件复制并跳过既有内容，避免同一份数据在目标里重复落盘。
 * @returns 结构化报告；不抛错，调用方按 `errors` / `conflicts` 写日志。
 */
export function migrateLegacyDataDir(): LegacyMergeReport {
  const report: LegacyMergeReport = { target: pluginRoot(), sources: [], conflicts: [], errors: [] }
  for (const dirName of LEGACY_DIRS) {
    const path = join(dshHome(), dirName)
    const source: LegacyMergeSource = { path, status: 'missing', copied: 0, kept: 0 }
    report.sources.push(source)
    if (!existsSync(path)) continue
    let stats: ReturnType<typeof lstatSync>
    try {
      stats = lstatSync(path)
    } catch (error) {
      report.errors.push(`读取旧目录失败：${path}：${message(error)}`)
      source.status = 'skipped'
      continue
    }
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      const reason = stats.isSymbolicLink() ? 'source-symlink' : 'source-not-directory'
      report.conflicts.push({ source: path, target: report.target, reason, detail: '旧目录不是普通目录，未合并' })
      source.status = 'skipped'
      continue
    }
    const state: MergeState = { report, source, dirty: false }
    mergeTree(path, report.target, state)
    source.status = state.dirty ? 'partial' : 'merged'
  }
  return report
}

export function settingsFile(): string {
  return join(pluginRoot(), 'settings.json')
}

export function storeFile(): string {
  return join(pluginRoot(), 'store.json')
}

export function reportsDir(): string {
  return join(pluginRoot(), 'reports')
}

export function defaultSettings(): InsightSettings {
  return {
    appearance: 'follow',
    parserSelection: null,
    collectionEnabled: true,
    autoCollectEnabled: true,
    maxItemsPerRun: 10,
    mediaApiEnabled: false,
  }
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function selectionOf(value: unknown): TextSelection | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const provider = text(row.provider, 200)
  const model = text(row.model, 200)
  return provider && model ? { provider, model } : null
}

/** 设置只做结构性校验；模型是否存在由宿主网关在调用时判定。 */
export function normalizeSettings(raw: unknown, base: InsightSettings = defaultSettings()): InsightSettings {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  // null 表示“未提交该字段”（面板未渲染的控件），不能当成 0 被钳到下限 1。
  const max = input.maxItemsPerRun === undefined || input.maxItemsPerRun === null ? Number.NaN : Number(input.maxItemsPerRun)
  return {
    appearance: input.appearance === 'light' || input.appearance === 'dark' || input.appearance === 'follow' ? input.appearance : (base.appearance ?? 'follow'),
    parserSelection: input.parserSelection === undefined ? base.parserSelection : selectionOf(input.parserSelection),
    collectionEnabled: input.collectionEnabled === undefined || input.collectionEnabled === null ? base.collectionEnabled : input.collectionEnabled === true,
    autoCollectEnabled: input.autoCollectEnabled === undefined || input.autoCollectEnabled === null ? base.autoCollectEnabled : input.autoCollectEnabled === true,
    maxItemsPerRun: Number.isFinite(max)
      ? Math.min(COLLECTION_LIMITS.maxItemsPerRunLimit, Math.max(1, Math.floor(max)))
      : base.maxItemsPerRun,
    mediaApiEnabled: input.mediaApiEnabled === undefined || input.mediaApiEnabled === null ? base.mediaApiEnabled : input.mediaApiEnabled === true,
  }
}

export async function loadSettings(): Promise<InsightSettings> {
  const raw = await readJsonFile(settingsFile())
  return raw === null ? defaultSettings() : normalizeSettings(raw)
}

/** 原子写入设置；文件权限仅当前用户可读。 */
export async function saveSettings(next: InsightSettings): Promise<InsightSettings> {
  const clean = normalizeSettings(next)
  await writeJsonFile(settingsFile(), clean)
  return clean
}
