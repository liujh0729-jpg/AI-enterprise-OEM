/**
 * 运行时激活与崩溃恢复：移植自 AIPDD `runtime_manager.rs` 的
 * staging → backup → active 换位协议。
 *
 * 不变式：
 * - 第一次 rename 之前原子写入 activation journal；
 * - 换位后验证新 active，失败则删除新版本并回滚 backup；
 * - 启动恢复覆盖每个崩溃窗口，没有 journal 的历史残留保守优先 backup。
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'

/** 激活日志阶段。 */
export type ActivationPhase = 'prepared' | 'active_swapped'

/** 激活日志：记录目标版本、阶段与换位前是否有 active。 */
export interface ActivationJournal {
  readonly runtimeId: string
  readonly version: string
  readonly phase: ActivationPhase
  readonly hadActive: boolean
}

/** 激活用到的三个同级路径。 */
export interface ActivationPaths {
  readonly active: string
  readonly staging: string
  readonly backup: string
  readonly journal: string
}

/**
 * 由 active 目录算出 staging / backup / journal 的同级路径：
 * `runtimes/<id>` → `runtimes/.<id>.staging` 等。
 * @param active - active 安装目录。
 * @returns 四个路径。
 */
export function activationPaths(active: string): ActivationPaths {
  const parent = dirname(active)
  const name = basename(active)
  return {
    active,
    staging: join(parent, `.${name}.staging`),
    backup: join(parent, `.${name}.backup`),
    journal: join(parent, `.${name}.activation.json`),
  }
}

/** 原子写激活日志：先写临时文件再 rename。 */
export async function writeJournal(paths: ActivationPaths, journal: ActivationJournal): Promise<void> {
  const temp = `${paths.journal}.tmp`
  await writeFile(temp, `${JSON.stringify(journal, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await rename(temp, paths.journal)
}

/** 删除激活日志（不存在时忽略）。 */
export async function removeJournal(paths: ActivationPaths): Promise<void> {
  await rm(paths.journal, { force: true })
}

/** 目录是否存在。 */
async function exists(path: string): Promise<boolean> {
  try {
    await readdir(path)
    return true
  } catch {
    return false
  }
}

/** 激活参数。 */
export interface ActivateOptions {
  readonly runtimeId: string
  readonly version: string
  /** 验证一个目录里的安装是否健康；抛错即无效。 */
  readonly validate: (dir: string) => Promise<void>
  /** 换位前停止占用该目录的进程。 */
  readonly stopProcesses?: (active: string | undefined) => Promise<void>
}

/**
 * 把 staging 激活为 active。
 * @param active - active 安装目录。
 * @param options - 运行时 id、版本、验证与进程清理。
 */
export async function activate(active: string, options: ActivateOptions): Promise<void> {
  const paths = activationPaths(active)
  const hadActive = await exists(paths.active)
  await writeJournal(paths, { runtimeId: options.runtimeId, version: options.version, phase: 'prepared', hadActive })
  await options.stopProcesses?.(hadActive ? paths.active : undefined)
  if (hadActive) await rename(paths.active, paths.backup)
  try {
    await rename(paths.staging, paths.active)
  } catch (error) {
    if (await exists(paths.backup)) await rename(paths.backup, paths.active)
    await removeJournal(paths)
    throw new Error(`激活 staging 版本失败：${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    await writeJournal(paths, { runtimeId: options.runtimeId, version: options.version, phase: 'active_swapped', hadActive })
  } catch (error) {
    await rm(paths.active, { recursive: true, force: true })
    if (await exists(paths.backup)) await rename(paths.backup, paths.active)
    await removeJournal(paths)
    throw error
  }
  try {
    await options.validate(paths.active)
  } catch (error) {
    await rm(paths.active, { recursive: true, force: true })
    if (await exists(paths.backup)) await rename(paths.backup, paths.active)
    await removeJournal(paths)
    throw error
  }
  // backup 清理失败不影响激活结果：下次启动恢复时再清。
  await rm(paths.backup, { recursive: true, force: true }).catch(() => undefined)
  await removeJournal(paths).catch(() => undefined)
}

/**
 * 启动时恢复未完成的激活。
 * @param runtimesDir - 运行时根目录。
 * @param validate - 验证 active 目录。
 */
export async function recoverIncompleteActivations(
  runtimesDir: string,
  validate: (runtimeId: string, dir: string) => Promise<void>,
): Promise<void> {
  await mkdir(runtimesDir, { recursive: true })
  const ids = new Set<string>()
  for (const entry of await readdir(runtimesDir)) {
    const match = /^\.(.+)\.(staging|backup|activation\.json)$/.exec(entry)
    if (match?.[1]) ids.add(match[1])
  }
  for (const runtimeId of ids) {
    const paths = activationPaths(join(runtimesDir, runtimeId))
    const journal = await readJournal(paths)
    if (journal) {
      if (journal.runtimeId !== runtimeId) throw new Error(`${runtimeId}: 激活日志 runtimeId 不匹配：${journal.runtimeId}`)
      if (journal.phase === 'prepared') await recoverPrepared(paths, journal, validate)
      else await recoverSwapped(paths, journal, validate)
      continue
    }
    // 无 journal 的历史残留：无法证明 active 已经验活，保守优先 backup。
    if (await exists(paths.backup)) {
      await rm(paths.active, { recursive: true, force: true })
      await rename(paths.backup, paths.active)
      await rm(paths.staging, { recursive: true, force: true })
    } else if (await exists(paths.active)) {
      await rm(paths.staging, { recursive: true, force: true })
    } else if (await exists(paths.staging)) {
      await rename(paths.staging, paths.active).catch(async () => { await rm(paths.staging, { recursive: true, force: true }) })
    }
  }
}

/** 读 journal；不存在或损坏时分别返回 undefined / 抛出。 */
async function readJournal(paths: ActivationPaths): Promise<ActivationJournal | undefined> {
  try {
    const raw = await readFile(paths.journal, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    const row = parsed as Partial<ActivationJournal> | null
    if (!row || typeof row.runtimeId !== 'string' || (row.phase !== 'prepared' && row.phase !== 'active_swapped')) {
      throw new Error('激活日志损坏')
    }
    return { runtimeId: row.runtimeId, version: String(row.version ?? ''), phase: row.phase, hadActive: row.hadActive === true }
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** `prepared` 阶段崩溃：换位可能发生在任意一步，按证据恢复。 */
async function recoverPrepared(
  paths: ActivationPaths,
  journal: ActivationJournal,
  validate: (runtimeId: string, dir: string) => Promise<void>,
): Promise<void> {
  if (await exists(paths.backup)) {
    await rm(paths.active, { recursive: true, force: true })
    await rename(paths.backup, paths.active)
    await rm(paths.staging, { recursive: true, force: true })
    await removeJournal(paths)
    return
  }
  if (await exists(paths.active)) {
    if (!journal.hadActive) {
      await validate(journal.runtimeId, paths.active).catch(async () => { await rm(paths.active, { recursive: true, force: true }) })
    }
    await rm(paths.staging, { recursive: true, force: true })
    await removeJournal(paths)
    return
  }
  if (await exists(paths.staging)) {
    await rename(paths.staging, paths.active)
    await validate(journal.runtimeId, paths.active).catch(async () => { await rm(paths.active, { recursive: true, force: true }) })
  }
  await removeJournal(paths)
}

/** `active_swapped` 阶段崩溃：active 已就位，验证后决定保留或回滚。 */
async function recoverSwapped(
  paths: ActivationPaths,
  journal: ActivationJournal,
  validate: (runtimeId: string, dir: string) => Promise<void>,
): Promise<void> {
  if (await exists(paths.active)) {
    try {
      await validate(journal.runtimeId, paths.active)
      await rm(paths.staging, { recursive: true, force: true })
      await rm(paths.backup, { recursive: true, force: true })
      await removeJournal(paths)
      return
    } catch {
      await rm(paths.active, { recursive: true, force: true })
    }
  }
  if (await exists(paths.backup)) {
    await rename(paths.backup, paths.active)
    await rm(paths.staging, { recursive: true, force: true })
    await removeJournal(paths)
    return
  }
  if (await exists(paths.staging)) {
    await rename(paths.staging, paths.active)
    try {
      await validate(journal.runtimeId, paths.active)
      await removeJournal(paths)
      return
    } catch {
      await rm(paths.active, { recursive: true, force: true })
    }
  }
  await removeJournal(paths)
}
