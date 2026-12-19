/**
 * 编程卡片的工作树策略（借鉴 OpenWorker 的 coworker/worktrees.py）：
 * 每个任务在自己的工作树里改代码，用户的检出不被动。
 *
 * - 位置：默认仓库内 `<repo>/.awbotdsh/worktrees/<slug>`；也可选同级目录或自定义目录。
 * - 创建前先拉取基线分支（尽力而为，失败只记警告，改用本地分支）。
 * - 分支名固定 `awbotdsh/<slug>`，重名自动加后缀。
 * - 仓库内的工作树目录写进 `.git/info/exclude`（只追加一次），绝不改用户的 `.gitignore`。
 * - 删除前检查工作树是否干净；不干净时除非 force 否则拒绝；主工作树永远不删。
 *
 * 所有 git 调用都走 git.ts 的 runGit；失败以可读句子返回，不向调用方抛裸错误。
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import type { CodeExecutor } from './service.ts'
import { runGit } from './git.ts'

export type WorktreeLocation = 'in_repo' | 'sibling' | 'custom'

export interface WorktreeOptions {
  /** 工作树位置策略；默认 in_repo。 */
  location?: WorktreeLocation
  /** location=custom 时的根目录。 */
  customDir?: string
  /** 创建前是否先 fetch origin 的基线分支；默认 true。 */
  fetchFirst?: boolean
}

export interface WorktreeInfo {
  path: string
  head: string
  /** 分支短名；分离 HEAD 或 bare 时为空串。 */
  branch: string
  detached: boolean
  bare: boolean
  /** 是否为主工作树（用户自己的检出）：永远不删。 */
  main: boolean
}

export interface WorktreeCreateResult {
  ok: boolean
  path?: string
  branch?: string
  /** 基线分支名。 */
  base?: string
  /** 实际切出用的起点（origin/<base> 或本地 <base>）。 */
  start?: string
  fetched?: boolean
  /** 是否新写入 .git/info/exclude。 */
  excluded?: boolean
  warnings?: string[]
  error?: string
}

export interface WorktreeListResult {
  ok: boolean
  worktrees: WorktreeInfo[]
  error?: string
}

export interface WorktreeRemoveResult {
  ok: boolean
  removed?: boolean
  /** 未删除时的可读原因（脏工作树、主工作树、路径未登记等）。 */
  reason?: string
  error?: string
}

/** 仓库内工作树目录（相对仓库根）。 */
export const IN_REPO_WORKTREE_DIR = join('.awbotdsh', 'worktrees')
/** 写进 .git/info/exclude 的行：只忽略本插件自己的目录。 */
export const WORKTREE_EXCLUDE_LINE = '.awbotdsh/'
/** 分支名前缀。 */
export const WORKTREE_BRANCH_PREFIX = 'awbotdsh/'

const FETCH_TIMEOUT_MS = 120_000
const GIT_TIMEOUT_MS = 20_000
const ADD_TIMEOUT_MS = 120_000

interface GitOutcome {
  ok: boolean
  output: string
  exitCode: number | null
}

function messageOf (error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function tail (value: string, max = 400): string {
  return value.trim().slice(-max)
}

/** 统一的 git 调用：超时与启动失败也收成 { ok:false }，不让异常冒出去。 */
async function git (executor: CodeExecutor, cwd: string, args: string, timeoutMs = GIT_TIMEOUT_MS): Promise<GitOutcome> {
  try {
    const outcome = await runGit(executor, cwd, args, timeoutMs)
    return { ok: outcome.exitCode === 0, output: outcome.output, exitCode: outcome.exitCode }
  } catch (error) {
    return { ok: false, output: messageOf(error), exitCode: null }
  }
}

/** 名字转 slug：只留小写字母、数字与连字符，最长 40 个字符。 */
export function slugifyWorktreeName (text: string, limit = 40): string {
  const slug = (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-{2,}/g, '-')
    .slice(0, limit)
    .replace(/^-+|-+$/g, '')
  return slug || 'work'
}

/** 解析 `git worktree list --porcelain`；第一条是主工作树。 */
export function parseWorktreeList (text: string): WorktreeInfo[] {
  const rows: WorktreeInfo[] = []
  let current: WorktreeInfo | null = null
  const flush = (): void => {
    if (current) rows.push(current)
    current = null
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) {
      flush()
      continue
    }
    const space = line.indexOf(' ')
    const key = space < 0 ? line : line.slice(0, space)
    const value = space < 0 ? '' : line.slice(space + 1)
    if (key === 'worktree') {
      flush()
      current = { path: value, head: '', branch: '', detached: false, bare: false, main: rows.length === 0 }
    } else if (!current) {
      continue
    } else if (key === 'HEAD') {
      current.head = value
    } else if (key === 'branch') {
      current.branch = value.replace(/^refs\/heads\//, '')
    } else if (key === 'detached') {
      current.detached = true
    } else if (key === 'bare') {
      current.bare = true
    }
  }
  flush()
  return rows
}

/** Windows 路径大小写不敏感，比较前统一成 `/` 分隔的小写形式；存在时先取真实路径（消除 8.3 短名与符号链接差异）。 */
function pathKey (path: string): string {
  let value = path
  try {
    value = realpathSync.native(path)
  } catch {
    // 路径本身不存在（已删除的工作树目录）时取最近的存在祖先做真实化，再拼回剩余部分。
    try {
      const parent = realpathSync.native(dirname(path))
      value = join(parent, path.slice(dirname(path).length))
    } catch {
      // 祖先也不存在：按原样比较。
    }
  }
  const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function isInside (child: string, parent: string): boolean {
  const base = pathKey(parent)
  const target = pathKey(child)
  return target === base || target.startsWith(base.endsWith('/') ? base : base + '/')
}

/** 基线分支：origin 的 HEAD，其次当前分支，最后 main。 */
async function defaultBranch (executor: CodeExecutor, repo: string): Promise<string> {
  const symbolic = await git(executor, repo, 'symbolic-ref --short refs/remotes/origin/HEAD')
  if (symbolic.ok && symbolic.output.trim()) return symbolic.output.trim().split('/').slice(1).join('/') || 'main'
  const head = await git(executor, repo, 'rev-parse --abbrev-ref HEAD')
  const name = head.output.trim()
  if (head.ok && name && name !== 'HEAD') return name
  return 'main'
}

async function hasRemote (executor: CodeExecutor, repo: string, name = 'origin'): Promise<boolean> {
  const result = await git(executor, repo, `remote get-url ${name}`)
  return result.ok && Boolean(result.output.trim())
}

async function branchExists (executor: CodeExecutor, repo: string, branch: string): Promise<boolean> {
  const result = await git(executor, repo, `branch --list ${branch}`)
  return result.ok && Boolean(result.output.trim())
}

/** 计划路径：按位置策略给出工作树目录。 */
export function planWorktreePath (repo: string, slug: string, options: WorktreeOptions = {}): string {
  const location = options.location ?? 'in_repo'
  const root = resolve(repo)
  if (location === 'sibling') return join(dirname(root), `${root.split(sep).pop()}-worktrees`, slug)
  if (location === 'custom') {
    const custom = (options.customDir ?? '').trim()
    if (!custom) throw new Error('自定义位置需要先填写目录')
    return join(resolve(custom), root.split(sep).pop() ?? 'repo', slug)
  }
  return join(root, IN_REPO_WORKTREE_DIR, slug)
}

/** .git 公共目录：工作树里也指向主仓库的 .git。 */
async function commonDir (executor: CodeExecutor, repo: string): Promise<string> {
  const result = await git(executor, repo, 'rev-parse --git-common-dir')
  const raw = result.output.trim() || '.git'
  return resolve(repo, raw)
}

/**
 * 把仓库内的工作树目录写进 `.git/info/exclude`（只追加一次）。
 * 绝不改用户的 `.gitignore`。返回是否新写入了一行。
 */
export async function ensureWorktreeExcluded (executor: CodeExecutor, repo: string, line = WORKTREE_EXCLUDE_LINE): Promise<boolean> {
  const exclude = join(await commonDir(executor, repo), 'info', 'exclude')
  try {
    const existing = existsSync(exclude) ? await readFile(exclude, 'utf8') : ''
    if (existing.split(/\r?\n/).includes(line)) return false
    await mkdir(dirname(exclude), { recursive: true })
    await appendFile(exclude, `${existing && !/\n$/.test(existing) ? '\n' : ''}${line}\n`, 'utf8')
    return true
  } catch {
    // 不可写时不影响工作树本身；调用方把结果当作「未忽略」报告。
    return false
  }
}

/**
 * 为一个任务创建工作树：先拉基线分支（尽力而为），再在新分支上 add。
 * 失败不抛错，返回 { ok:false, error } 的可读句子。
 */
export async function createWorktree (
  executor: CodeExecutor,
  repoPath: string,
  name: string,
  options: WorktreeOptions = {},
): Promise<WorktreeCreateResult> {
  const warnings: string[] = []
  const repoProbe = await git(executor, repoPath, 'rev-parse --show-toplevel')
  if (!repoProbe.ok) {
    return { ok: false, error: `无法在当前工程创建工作树：它不是 Git 仓库或 Git 不可用（${tail(repoProbe.output) || '没有输出'}）；请先初始化仓库` }
  }
  const repo = repoProbe.output.trim() || repoPath
  let plan: string
  try {
    plan = planWorktreePath(repo, slugifyWorktreeName(name), options)
  } catch (error) {
    return { ok: false, error: messageOf(error) }
  }
  const base = await defaultBranch(executor, repo)
  let start = base
  let fetched = false
  if (options.fetchFirst !== false && await hasRemote(executor, repo)) {
    const fetch = await git(executor, repo, `fetch origin ${base}`, FETCH_TIMEOUT_MS)
    const remoteRef = await git(executor, repo, `rev-parse --verify --quiet origin/${base}`)
    if (fetch.ok && remoteRef.ok) {
      start = `origin/${base}`
      fetched = true
    } else {
      warnings.push(`拉取 origin/${base} 失败（${tail(fetch.output) || '没有输出'}）；改用本地 ${base} 切出`)
    }
  } else if (options.fetchFirst !== false) {
    warnings.push(`没有配置 origin 远程，已跳过拉取；直接从本地 ${base} 切出`)
  }
  let branch = `${WORKTREE_BRANCH_PREFIX}${slugifyWorktreeName(name)}`
  let path = plan
  for (let n = 2; await branchExists(executor, repo, branch) || existsSync(path); n += 1) {
    branch = `${WORKTREE_BRANCH_PREFIX}${slugifyWorktreeName(name)}-${n}`
    path = `${plan}-${n}`
  }
  try {
    await mkdir(dirname(path), { recursive: true })
  } catch (error) {
    return { ok: false, error: `无法创建工作树目录：${messageOf(error)}` }
  }
  const added = await git(executor, repo, `worktree add -b ${branch} ${path} ${start}`, ADD_TIMEOUT_MS)
  if (!added.ok) {
    return { ok: false, error: `git 无法创建工作树（${tail(added.output) || '没有输出'}）；请确认分支 ${start} 存在且目录可写` }
  }
  const excluded = isInside(path, repo) ? await ensureWorktreeExcluded(executor, repo) : false
  if (isInside(path, repo) && !excluded) warnings.push(`未能在 .git/info/exclude 里忽略工作树目录；git status 里会看到它`)
  return {
    ok: true,
    path,
    branch,
    base,
    start,
    fetched,
    excluded,
    ...(warnings.length ? { warnings } : {}),
  }
}

/** 列出工程的全部工作树（含主工作树）；失败返回可读错误。 */
export async function listWorktrees (executor: CodeExecutor, repoPath: string): Promise<WorktreeListResult> {
  const result = await git(executor, repoPath, 'worktree list --porcelain')
  if (!result.ok) {
    return { ok: false, worktrees: [], error: `无法读取工作树列表（${tail(result.output) || '没有输出'}）；请确认工程是 Git 仓库且已安装 Git` }
  }
  return { ok: true, worktrees: parseWorktreeList(result.output) }
}

/**
 * 删除一个工作树：主工作树永远不删；不干净时除非 force 否则拒绝。
 * 分支保留，未合并的工作不会被删掉。
 */
export async function removeWorktree (
  executor: CodeExecutor,
  repoPath: string,
  target: string,
  options: { force?: boolean } = {},
): Promise<WorktreeRemoveResult> {
  if (!target.trim()) return { ok: false, removed: false, reason: '请指定要删除的工作树路径' }
  // Windows 短名（ADMINI~1）与长名指向同一目录：pathKey 统一大小写并取真实路径后比较。
  const wanted = pathKey(resolve(target.trim()))
  const listed = await listWorktrees(executor, repoPath)
  if (!listed.ok) return { ok: false, removed: false, ...(listed.error === undefined ? {} : { error: listed.error }) }
  const found = listed.worktrees.find(item => pathKey(item.path) === wanted)
  if (!found) return { ok: false, removed: false, reason: '该路径不是这个仓库登记的工作树，未删除' }
  if (found.main) return { ok: false, removed: false, reason: '不能删除主工作树（用户自己的检出）' }
  if (!existsSync(found.path)) {
    // 目录已被手动删除：登记仍在列表里，prune 后确认登记消失才算成功。
    const pruned = await git(executor, repoPath, 'worktree prune')
    const after = await listWorktrees(executor, repoPath)
    const cleared = after.ok && !after.worktrees.some(item => pathKey(item.path) === wanted)
    return pruned.ok && cleared
      ? { ok: true, removed: true, reason: '目录已不存在，已清理登记' }
      : { ok: false, removed: false, error: `清理失效登记失败（${tail(pruned.output) || '没有输出'}）` }
  }
  const dirty = await git(executor, found.path, 'status --porcelain')
  if (!dirty.ok) {
    return { ok: false, removed: false, error: `无法检查工作树是否干净（${tail(dirty.output) || '没有输出'}）；未删除` }
  }
  if (dirty.output.trim() && options.force !== true) {
    return { ok: false, removed: false, reason: '工作树里有未提交改动或未跟踪文件，未删除；确认不再需要后带 force 重试' }
  }
  const removed = await git(executor, repoPath, `worktree remove --force ${found.path}`, ADD_TIMEOUT_MS)
  if (!removed.ok) {
    return { ok: false, removed: false, error: `删除工作树失败（${tail(removed.output) || '没有输出'}）` }
  }
  await git(executor, repoPath, 'worktree prune')
  return { ok: true, removed: true }
}
