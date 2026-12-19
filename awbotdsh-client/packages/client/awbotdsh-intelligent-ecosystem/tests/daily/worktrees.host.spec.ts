import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree } from '../helpers/cleanup.host.ts'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CodeExecutor } from '../../src/daily/code/service.ts'
import {
  createWorktree,
  ensureWorktreeExcluded,
  listWorktrees,
  parseWorktreeList,
  planWorktreePath,
  removeWorktree,
  slugifyWorktreeName,
  WORKTREE_EXCLUDE_LINE,
} from '../../src/daily/code/worktrees.ts'

/**
 * 真实执行器：把 gitCommand 生成的整串命令交给平台 shell
 * （Windows 上是 PowerShell，与 shellQuote 的引号规则一致；其它平台是 POSIX sh），
 * 让工作树策略跑在真正的 git 上，而不是回放固定输出。
 */
class RealExecutor implements CodeExecutor {
  readonly commands: string[] = []

  async start (input: { command: string; cwd: string; onData: (chunk: string) => void }) {
    this.commands.push(input.command)
    const child = process.platform === 'win32'
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', input.command], { cwd: input.cwd, windowsHide: true })
      : spawn('bash', ['-c', input.command], { cwd: input.cwd })
    child.stdout.on('data', (chunk: Buffer) => input.onData(chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => input.onData(chunk.toString()))
    const done = new Promise<{ exitCode: number | null }>((resolve) => {
      child.on('error', () => resolve({ exitCode: null }))
      child.on('close', code => resolve({ exitCode: code }))
    })
    return { kill: () => child.kill(), done }
  }
}

/** 直接跑 git（测试自己的准备与断言，不经过被测代码）。 */
function git (cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  return result.stdout
}

let dir = ''
let repo = ''
let executor: RealExecutor

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-worktree-'))
  repo = join(dir, 'shop')
  git(dir, 'init', '-b', 'main', 'shop')
  git(repo, 'config', 'user.email', 'dev@example.com')
  git(repo, 'config', 'user.name', 'Dev')
  await writeFile(join(repo, 'README.md'), '# shop\n', 'utf8')
  git(repo, 'add', 'README.md')
  git(repo, 'commit', '-m', 'init')
  executor = new RealExecutor()
}, 60_000)

afterEach(async () => {
  if (repo && existsSync(repo)) spawnSync('git', ['worktree', 'prune'], { cwd: repo })
  await removeTree(dir)
}, 60_000)

describe('worktree naming and parsing', () => {
  it('slugifies a task name into a safe branch/directory segment', () => {
    expect(slugifyWorktreeName('Fix Login Page!')).toBe('fix-login-page')
    expect(slugifyWorktreeName('  --多语言 mixed  ')).toBe('mixed')
    expect(slugifyWorktreeName('')).toBe('work')
    expect(slugifyWorktreeName('a'.repeat(80))).toHaveLength(40)
  })

  it('plans in-repo, sibling and custom locations', () => {
    const root = join(dir, 'shop')
    expect(planWorktreePath(root, 'task')).toBe(join(root, '.awbotdsh', 'worktrees', 'task'))
    expect(planWorktreePath(root, 'task', { location: 'sibling' })).toBe(join(dir, 'shop-worktrees', 'task'))
    expect(planWorktreePath(root, 'task', { location: 'custom', customDir: join(dir, 'pool') })).toBe(join(dir, 'pool', 'shop', 'task'))
    expect(() => planWorktreePath(root, 'task', { location: 'custom' })).toThrow(/自定义位置/)
  })

  it('parses porcelain output, marking the first entry as the main worktree', () => {
    const text = [
      'worktree C:/repo',
      'HEAD 1111111',
      'branch refs/heads/main',
      '',
      'worktree C:/repo/.awbotdsh/worktrees/task',
      'HEAD 2222222',
      'branch refs/heads/awbotdsh/task',
      '',
      'worktree C:/repo/detached',
      'HEAD 3333333',
      'detached',
      '',
    ].join('\n')
    expect(parseWorktreeList(text)).toEqual([
      { path: 'C:/repo', head: '1111111', branch: 'main', detached: false, bare: false, main: true },
      { path: 'C:/repo/.awbotdsh/worktrees/task', head: '2222222', branch: 'awbotdsh/task', detached: false, bare: false, main: false },
      { path: 'C:/repo/detached', head: '3333333', branch: '', detached: true, bare: false, main: false },
    ])
  })
})

describe('worktree policy on a real repository', () => {
  it('creates a worktree on awbotdsh/<slug>, excludes it via .git/info/exclude and lists it', async () => {
    const created = await createWorktree(executor, repo, 'Feature Login')
    expect(created.ok).toBe(true)
    expect(created.branch).toBe('awbotdsh/feature-login')
    expect(created.base).toBe('main')
    expect(created.start).toBe('main')
    expect(created.fetched).toBe(false)
    // Windows 临时目录是 8.3 短名（ADMINI~1），git 输出长名：按真实路径比较同一目录。
    expect(realpathSync.native(created.path!)).toBe(realpathSync.native(join(repo, '.awbotdsh', 'worktrees', 'feature-login')))
    expect(existsSync(join(created.path!, 'README.md'))).toBe(true)
    // 没有 origin 时明确报告跳过了拉取，而不是假装拉过。
    expect(created.warnings?.join('\n')).toContain('没有配置 origin')
    // 只写 .git/info/exclude，绝不碰用户的 .gitignore。
    expect(await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8')).toContain(WORKTREE_EXCLUDE_LINE)
    expect(existsSync(join(repo, '.gitignore'))).toBe(false)
    // 主工作树里看不到工作树目录的未跟踪条目。
    expect(git(repo, 'status', '--porcelain').trim()).toBe('')

    const listed = await listWorktrees(executor, repo)
    expect(listed.ok).toBe(true)
    expect(listed.worktrees[0]?.main).toBe(true)
    expect(listed.worktrees.map(item => item.branch)).toEqual(['main', 'awbotdsh/feature-login'])
  }, 60_000)

  it('appends the exclude line once and reuses a suffixed branch and path on name collisions', async () => {
    await ensureWorktreeExcluded(executor, repo)
    expect(await ensureWorktreeExcluded(executor, repo)).toBe(false)
    const first = await createWorktree(executor, repo, 'task')
    const second = await createWorktree(executor, repo, 'task')
    expect(first.branch).toBe('awbotdsh/task')
    expect(second.branch).toBe('awbotdsh/task-2')
    expect(second.path).toBe(first.path + '-2')
    const exclude = await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8')
    expect(exclude.split(/\r?\n/).filter(line => line === WORKTREE_EXCLUDE_LINE)).toHaveLength(1)
  }, 60_000)

  it('fetches the base branch from origin before cutting, falling back to the local branch', async () => {
    const bare = join(dir, 'origin.git')
    git(dir, 'init', '--bare', 'origin.git')
    git(repo, 'remote', 'add', 'origin', bare.replace(/\\/g, '/'))
    git(repo, 'push', '-u', 'origin', 'main')
    const created = await createWorktree(executor, repo, 'from-origin')
    expect(created.ok).toBe(true)
    expect(created.fetched).toBe(true)
    expect(created.start).toBe('origin/main')
    expect(executor.commands.some(command => command.includes('fetch origin main'))).toBe(true)
  }, 60_000)

  it('refuses to remove a dirty worktree, removes it when forced, and never removes the main worktree', async () => {
    const created = await createWorktree(executor, repo, 'wip')
    await writeFile(join(created.path!, 'draft.txt'), 'dirty\n', 'utf8')

    const refused = await removeWorktree(executor, repo, created.path!)
    expect(refused.ok).toBe(false)
    expect(refused.reason).toContain('未提交改动')
    expect(existsSync(created.path!)).toBe(true)

    const forced = await removeWorktree(executor, repo, created.path!, { force: true })
    expect(forced).toEqual({ ok: true, removed: true })
    expect(existsSync(created.path!)).toBe(false)
    // 分支保留：强制删除工作树不会删掉未合并的分支。
    expect(git(repo, 'branch', '--list', 'awbotdsh/wip').trim()).toContain('awbotdsh/wip')

    const main = await removeWorktree(executor, repo, repo)
    expect(main.ok).toBe(false)
    expect(main.reason).toContain('主工作树')
    expect(existsSync(repo)).toBe(true)
  }, 60_000)

  it('removes a clean worktree and prunes the registration of a vanished directory', async () => {
    const created = await createWorktree(executor, repo, 'clean')
    expect(await removeWorktree(executor, repo, created.path!)).toEqual({ ok: true, removed: true })
    const listed = await listWorktrees(executor, repo)
    expect(listed.worktrees.map(item => item.branch)).toEqual(['main'])

    const other = await createWorktree(executor, repo, 'gone')
    await removeTree(other.path!)
    const pruned = await removeWorktree(executor, repo, other.path!)
    expect(pruned.ok).toBe(true)
    expect(pruned.reason).toContain('已清理登记')
  }, 60_000)

  it('returns readable sentences instead of throwing outside a repository or for unknown paths', async () => {
    const plain = join(dir, 'plain')
    git(dir, 'init', 'plain')
    // 一个没有提交、也不是工作树登记的空仓库：创建时报可读错误，不抛异常。
    const created = await createWorktree(executor, plain, 'nope')
    expect(created.ok).toBe(false)
    expect(typeof created.error).toBe('string')

    const outside = await createWorktree(executor, dir, 'nope')
    expect(outside.ok).toBe(false)
    expect(outside.error).toContain('不是 Git 仓库')

    const unknown = await removeWorktree(executor, repo, join(dir, 'not-a-worktree'))
    expect(unknown.ok).toBe(false)
    expect(unknown.reason).toContain('不是这个仓库登记的工作树')

    const blank = await removeWorktree(executor, repo, '')
    expect(blank.ok).toBe(false)
    const listed = await listWorktrees(executor, dir)
    expect(listed.ok).toBe(false)
    expect(listed.error).toContain('无法读取工作树列表')
  }, 60_000)
})
