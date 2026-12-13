/**
 * 旧数据目录 → 智慧生态目录的一次性迁移器。
 *
 * 只搬运文件，不解析 SQLite 内容、不改动任何库结构：目标若已有 `files` 表（由 assets-service 建）就保持原样。
 *
 * - 来源：`$DSH_HOME/awbotdsh-insight`（整目录合并）、旧小世界数据目录（`world.sqlite`、`files`、`keys` 除外）、
 *   `$DSH_HOME/awbotdsh-supply`（合并进 `supply/`）。
 * - 目标：`$DSH_HOME/<DATA_DIR>/{world,social,supply,assets,p2p,apps,market,tickets,tasks}`——目录名取自
 *   `settings.ts` 的 `DATA_DIR`，与 `pluginRoot()` 是同一个根，避免两套迁移各写一个目录。
 * - 安全：源与目标都必须落在注入的 root 下；符号链接一律拒绝（不跟随、不复制）；目标已有文件绝不覆盖。
 * - 幂等：同内容的重跑不算变更（不移动、不记冲突、不去重），第二次运行报告计数全 0。
 * - 失败不破坏源：迁移前把每个存在的源复制到 `backups/pre-migrate-<ts>/<label>/`；迁移本身只读源。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/core/migrate/ecosystem-migration
 */
import { createHash } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { createReadStream } from 'node:fs'
import { copyFile, cp, lstat, mkdir, readdir, realpath, rename, writeFile } from 'node:fs/promises'
import type { Dirent, Stats } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { DATA_DIR } from '../../settings.ts'

/** 旧智慧工作目录名（`settings.ts` 的 `LEGACY_DATA_DIR` 是同一目录，逐文件合并由它负责）。 */
const LEGACY_INSIGHT_DIR = 'awbotdsh-insight'
/** 旧供需目录名。 */
const LEGACY_SUPPLY_DIR = 'awbotdsh-supply'
/** 旧小世界目录里不迁移的顶层条目：库文件由 assets-service 按需处理，blob 走内容寻址，`keys` 是私钥。 */
const WORLD_OMIT = ['world.sqlite', 'files', 'keys'] as const
/** 迁移报告文件名（写在生态目录根，0600）。 */
const REPORT_FILE = 'migration-report.json'
/** 目标目录布局（文档 §8.1）：迁移时一次性建齐，空目录也让下游服务有稳定根。 */
const TARGET_DIRS = ['world', 'social', 'supply', 'assets', 'p2p', 'apps', 'market', 'tickets', 'tasks'] as const

/** 迁移参数；root 是测试与部署共同注入的父目录，源与目标都必须落在它下面。 */
export interface EcosystemMigrationOptions {
  /** 注入的根目录（沙箱边界）。 */
  root: string
  /** 宿主 `$DSH_HOME`，默认 `<root>/dsh-home`。 */
  dshHome?: string
  /** 旧小世界数据目录，默认取 `AWBOT_SMALL_WORLD_DATA_DIR`，否则 `%APPDATA%/AWBotDSH/data/plugins/xiaoshijie`。 */
  legacyWorldDir?: string
  /** 备份目录名里的时间戳，默认取本次运行时刻（ISO 归一化）。 */
  stamp?: string
}

/** 冲突原因：目标已有同内容以外的文件、源侧符号链接，或逃逸出注入的 root。 */
export type ConflictReason =
  | 'content-differs'
  | 'source-symlink'
  | 'source-not-directory'
  | 'target-symlink'
  | 'target-not-file'
  | 'outside-root'

/** 一条跳过记录：源路径、目标路径与原因，供运维对账。 */
export interface SkippedConflict {
  /** 源的绝对路径。 */
  source: string
  /** 目标的绝对路径（逃逸源没有目标时为空串）。 */
  target: string
  /** 跳过原因。 */
  reason: ConflictReason
  /** 补充说明，例如符号链接指向的位置。 */
  detail: string
}

/** 每个来源的处理结果。 */
export interface MigrationSourceSummary {
  /** 来源标签：`insight` / `legacy-world` / `supply`。 */
  label: string
  /** 源的绝对路径。 */
  path: string
  /** 目标绝对路径。 */
  target: string
  /** `missing` 不存在、`migrated` 已合并、`skipped` 被安全检查拒绝、`failed` 中途出错。 */
  status: 'missing' | 'migrated' | 'skipped' | 'failed'
  /** 本次从该源搬到目标的文件数。 */
  moved: number
  /** 该源里因规则省略的顶层条目（例如小世界的 `keys`）。 */
  omitted: string[]
  /** 迁移前快照目录；没有快照时为空串。 */
  snapshot: string
}

/** 迁移报告：`{ moved, skippedConflicts, deduped, sources[], errors[] }` 加对账用的 counts。 */
export interface EcosystemMigrationReport {
  /** 没有错误即 true；符号链接被拒绝也算错误（需要人工确认）。 */
  ok: boolean
  /** 开始时刻（ISO）。 */
  startedAt: string
  /** 结束时刻（ISO）。 */
  finishedAt: string
  /** 本次复制的文件数。 */
  moved: number
  /** 被跳过的冲突清单。 */
  skippedConflicts: SkippedConflict[]
  /** 本次按 sha256 去重而未复制的资产数。 */
  deduped: number
  /** 计数视图：`{ moved, skippedConflicts, deduped }`，重跑全 0。 */
  counts: { moved: number; skippedConflicts: number; deduped: number }
  /** 每个来源的处理结果。 */
  sources: MigrationSourceSummary[]
  /** 错误信息（一条一行）。 */
  errors: string[]
  /** 报告文件绝对路径。 */
  reportFile: string
}

interface SourcePlan {
  label: string
  path: string
  target: string
  omit: ReadonlySet<string>
}

interface WalkState {
  root: string
  moved: number
  deduped: number
  /** 本次已落到目标的资产内容（sha256 → 来源），用于跨来源去重。 */
  assets: Map<string, string>
  conflicts: SkippedConflict[]
  errors: string[]
}

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : ''
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 文件名里不能出现的字符替换掉，得到 Windows 也能用的目录名。 */
function stampOf(iso: string): string {
  return iso.replace(/[:.]/gu, '-')
}

/** 路径归一到绝对形式；只做字符串层归一，不解析符号链接。 */
function normalizePath(input: string): string {
  return resolve(input)
}

/** child 是否在 parent 之内（相等也算）；两者都必须已归一或绝对。 */
function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** 旧小世界目录的默认位置，允许环境变量覆盖以配合迁移工具。 */
function defaultLegacyWorldDir(): string {
  const override = process.env.AWBOT_SMALL_WORLD_DATA_DIR
  if (override) return normalizePath(override)
  const base = process.env.APPDATA || process.env.HOME || homedir()
  return normalizePath(join(base, 'AWBotDSH', 'data', 'plugins', 'xiaoshijie'))
}

async function lstatOrNull(file: string): Promise<Stats | null> {
  try {
    return await lstat(file)
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return null
    throw error
  }
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** 目标在 `assets/` 下才算资产文件：那里按内容寻址，重复内容只保留一份。 */
function isAssetPath(ecosystemRoot: string, target: string): boolean {
  return relative(ecosystemRoot, target).split(/[\\/]/u).includes('assets')
}

/**
 * 复制单个文件，绝不覆盖目标。
 * 目标已有同内容文件时视为已完成（重跑幂等）；资产路径下同内容记一次去重。
 */
async function copyFileEntry(from: string, to: string, state: WalkState): Promise<void> {
  const existing = await lstatOrNull(to)
  if (existing) {
    if (existing.isSymbolicLink()) {
      state.conflicts.push({ source: from, target: to, reason: 'target-symlink', detail: '目标已是符号链接，拒绝覆盖' })
      return
    }
    if (!existing.isFile()) {
      state.conflicts.push({ source: from, target: to, reason: 'target-not-file', detail: '目标同名条目不是普通文件' })
      return
    }
    const [sourceHash, targetHash] = await Promise.all([sha256File(from), sha256File(to)])
    if (sourceHash !== targetHash) {
      state.conflicts.push({ source: from, target: to, reason: 'content-differs', detail: '目标已有同名文件且内容不同' })
      return
    }
    // 目标已是同内容：重跑的常态，不计去重、不算变更。
    return
  }

  if (isAssetPath(state.root, to)) {
    const hash = await sha256File(from)
    const known = state.assets.get(hash)
    if (known !== undefined) {
      state.deduped += 1
      return
    }
    await mkdir(dirname(to), { recursive: true })
    await copyFile(from, to, fsConstants.COPYFILE_EXCL)
    state.assets.set(hash, to)
    state.moved += 1
    return
  }

  await mkdir(dirname(to), { recursive: true })
  await copyFile(from, to, fsConstants.COPYFILE_EXCL)
  state.moved += 1
}

/** 递归搬运目录；符号链接与逃逸目标一律拒绝，不做跟随。 */
async function copyTree(fromDir: string, toDir: string, omit: ReadonlySet<string>, state: WalkState): Promise<void> {
  let entries: Dirent[]
  try {
    entries = await readdir(fromDir, { withFileTypes: true })
  } catch (error) {
    state.errors.push(`读取目录失败：${fromDir}：${message(error)}`)
    return
  }
  for (const entry of entries) {
    const from = join(fromDir, entry.name)
    const to = join(toDir, entry.name)
    if (!isInside(state.root, to)) {
      state.conflicts.push({ source: from, target: to, reason: 'outside-root', detail: '目标解析到注入的 root 之外' })
      state.errors.push(`拒绝越界目标：${to}`)
      continue
    }
    let stats: Stats
    try {
      stats = await lstat(from)
    } catch (error) {
      state.errors.push(`读取条目失败：${from}：${message(error)}`)
      continue
    }
    if (stats.isSymbolicLink()) {
      state.conflicts.push({ source: from, target: to, reason: 'source-symlink', detail: '源条目是符号链接，拒绝跟随' })
      state.errors.push(`拒绝符号链接：${from}`)
      continue
    }
    if (stats.isDirectory()) {
      if (omit.has(entry.name)) continue
      await mkdir(to, { recursive: true })
      await copyTree(from, to, EMPTY_OMIT, state)
      continue
    }
    if (!stats.isFile()) continue
    if (omit.has(entry.name)) continue
    try {
      await copyFileEntry(from, to, state)
    } catch (error) {
      state.errors.push(`复制失败：${from} → ${to}：${message(error)}`)
    }
  }
}

const EMPTY_OMIT: ReadonlySet<string> = new Set<string>()

/**
 * 把旧目录迁入生态目录。
 * 每个存在的源先做快照；迁移失败时源保持原样（迁移过程对源只读）。
 * @param options 注入的根目录与可选覆盖项。
 * @returns 结构化报告；同时把同一份内容写到 `<生态目录>/migration-report.json`（0600）。
 */
export async function migrateEcosystem(options: EcosystemMigrationOptions): Promise<EcosystemMigrationReport> {
  const startedAt = new Date().toISOString()
  const errors: string[] = []
  const conflicts: SkippedConflict[] = []
  const sourceSummaries: MigrationSourceSummary[] = []
  let deduped = 0
  /** 边界检查失败时不再落盘（报告路径本身可能已在 root 之外）。 */
  let persist = true
  let reportFile = ''
  /** 跨来源共享：同内容资产只落一份，其余记入 deduped。 */
  const assets = new Map<string, string>()

  const root = normalizePath(options.root)
  await mkdir(root, { recursive: true })
  const realRoot = await realpath(root)

  const dshHome = normalizePath(options.dshHome ?? join(root, 'dsh-home'))
  // 先做声明式边界检查：dshHome 不在注入的 root 下就什么都不建、什么都不写。
  if (!isInside(realRoot, dshHome)) {
    errors.push(`拒绝在注入的 root 之外建生态目录：${dshHome}`)
    persist = false
    return finalize()
  }
  const ecosystem = join(dshHome, DATA_DIR)
  await mkdir(ecosystem, { recursive: true })
  for (const dir of TARGET_DIRS) await mkdir(join(ecosystem, dir), { recursive: true })
  reportFile = join(ecosystem, REPORT_FILE)
  const backupRoot = join(ecosystem, 'backups', `pre-migrate-${options.stamp ?? stampOf(startedAt)}`)

  const plans: SourcePlan[] = [
    { label: 'insight', path: join(dshHome, LEGACY_INSIGHT_DIR), target: ecosystem, omit: EMPTY_OMIT },
    {
      label: 'legacy-world',
      path: normalizePath(options.legacyWorldDir ?? defaultLegacyWorldDir()),
      target: join(ecosystem, 'world'),
      omit: new Set<string>(WORLD_OMIT),
    },
    { label: 'supply', path: join(dshHome, LEGACY_SUPPLY_DIR), target: join(ecosystem, 'supply'), omit: EMPTY_OMIT },
  ]

  // 目标自身也必须落在 root 内（分区挂载或符号链接可能让 mkdir 逃逸）。
  try {
    const realEcosystem = await realpath(ecosystem)
    if (!isInside(realRoot, realEcosystem)) {
      errors.push(`生态目录逃逸注入的 root：${realEcosystem}`)
      persist = false
      return await finalize()
    }
  } catch (error) {
    errors.push(`解析生态目录失败：${message(error)}`)
    return finalize()
  }

  for (const plan of plans) {
    const summary: MigrationSourceSummary = {
      label: plan.label,
      path: plan.path,
      target: plan.target,
      status: 'missing',
      moved: 0,
      omitted: plan.label === 'legacy-world' ? [...WORLD_OMIT] : [],
      snapshot: '',
    }
    sourceSummaries.push(summary)

    const stats = await lstatOrNull(plan.path)
    if (!stats) continue
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      const link = stats.isSymbolicLink()
      summary.status = link ? 'skipped' : 'failed'
      const detail = link ? `源目录是符号链接，拒绝跟随：${plan.path}` : `源不是目录：${plan.path}`
      conflicts.push({ source: plan.path, target: plan.target, reason: link ? 'source-symlink' : 'source-not-directory', detail })
      errors.push(detail)
      continue
    }
    if (!isInside(realRoot, await realpath(plan.path))) {
      summary.status = 'skipped'
      conflicts.push({ source: plan.path, target: plan.target, reason: 'outside-root', detail: '源不在注入的 root 下' })
      errors.push(`源逃逸注入的 root：${plan.path}`)
      continue
    }

    // 快照失败就放弃这个源：宁可什么都不搬，也不能在没有快照的情况下动数据。
    const snapshot = join(backupRoot, plan.label)
    try {
      await cp(plan.path, snapshot, { recursive: true, force: true, errorOnExist: false, dereference: false, verbatimSymlinks: true })
      summary.snapshot = snapshot
    } catch (error) {
      summary.status = 'failed'
      errors.push(`快照失败，跳过该源：${plan.path}：${message(error)}`)
      continue
    }

    const state: WalkState = {
      root: ecosystem,
      moved: 0,
      deduped: 0,
      assets,
      conflicts,
      errors,
    }
    await mkdir(plan.target, { recursive: true })
    try {
      await copyTree(plan.path, plan.target, plan.omit, state)
      summary.status = 'migrated'
    } catch (error) {
      summary.status = 'failed'
      errors.push(`迁移失败：${plan.path}：${message(error)}`)
    }
    summary.moved = state.moved
    deduped += state.deduped
  }

  return finalize()

  /** 组装报告并落盘；写盘失败也把报告返回给调用方。 */
  async function finalize(): Promise<EcosystemMigrationReport> {
    const finishedAt = new Date().toISOString()
    const moved = sourceSummaries.reduce((sum, item) => sum + item.moved, 0)
    const report: EcosystemMigrationReport = {
      ok: errors.length === 0,
      startedAt,
      finishedAt,
      moved,
      skippedConflicts: conflicts,
      deduped,
      counts: { moved, skippedConflicts: conflicts.length, deduped },
      sources: sourceSummaries,
      errors,
      reportFile,
    }
    if (!persist) return report
    try {
      await mkdir(dirname(reportFile), { recursive: true })
      const temp = `${reportFile}.${process.pid}.tmp`
      await writeFile(temp, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
      await rename(temp, reportFile)
    } catch (error) {
      report.errors.push(`写迁移报告失败：${message(error)}`)
      report.ok = false
    }
    return report
  }
}
