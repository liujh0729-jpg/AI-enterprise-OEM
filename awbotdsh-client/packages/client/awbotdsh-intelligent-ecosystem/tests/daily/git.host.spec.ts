import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree } from '../helpers/cleanup.host.ts'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gitCommand, gitInit, gitStatus, parseGitStatus } from '../../src/daily/code/git.ts'
import type { CodeExecutor } from '../../src/daily/code/service.ts'

interface FakeReply {
  output?: string
  exitCode?: number | null
}

/** 只按命令文本回放固定输出的 fake executor，不调用真实 git。 */
class FakeGit implements CodeExecutor {
  readonly starts: Array<{ command: string; cwd: string }> = []

  constructor (private readonly respond: (command: string) => FakeReply = () => ({ exitCode: 0 })) {}

  async start (input: {
    command: string
    cwd: string
    env?: Record<string, string>
    onData: (chunk: string) => void
  }) {
    this.starts.push({ command: input.command, cwd: input.cwd })
    const reply = this.respond(input.command)
    let finish: (value: { exitCode: number | null }) => void = () => undefined
    const done = new Promise<{ exitCode: number | null }>((resolve) => { finish = resolve })
    setTimeout(() => {
      if (reply.output) input.onData(reply.output)
      finish({ exitCode: reply.exitCode === undefined ? 0 : reply.exitCode })
    }, 0)
    return { kill: () => { finish({ exitCode: null }); return true }, done }
  }
}

let dir = ''

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-git-'))
})

afterEach(async () => {
  await removeTree(dir)
})

describe('git status card helpers', () => {
  it('parses porcelain output into status and path pairs', () => {
    expect(parseGitStatus(' M src/a.ts\n?? b.txt\nA  c.ts')).toEqual([
      { status: 'M', path: 'src/a.ts' },
      { status: '??', path: 'b.txt' },
      { status: 'A', path: 'c.ts' },
    ])
  })

  it('builds git -C commands with quoted path and arguments', () => {
    expect(gitCommand('C:/work/my app', 'status --porcelain=v1'))
      .toBe("git -C 'C:/work/my app' status --porcelain=v1")
    expect(gitCommand('/tmp/shop', 'log -1 "--pretty=%h %s"'))
      .toBe("git -C '/tmp/shop' log -1 '--pretty=%h %s'")
  })

  it('returns repo false outside a git work tree', async () => {
    const executor = new FakeGit(() => ({
      output: 'fatal: not a git repository (or any of the parent directories): .git\n',
      exitCode: 128,
    }))
    const state = await gitStatus(executor, dir)
    expect(state).toEqual({ repo: false, branch: '', head: '', changes: [] })
    expect(state.error).toBeUndefined()
    expect(executor.starts[0]?.command).toBe(`git -C '${dir}' rev-parse --is-inside-work-tree`)
  })

  it('keeps the output tail as an actionable error for other failures', async () => {
    const executor = new FakeGit(() => ({ output: 'fatal: bad config line 1 in file .git/config\n', exitCode: 128 }))
    const state = await gitStatus(executor, dir)
    expect(state.repo).toBe(false)
    expect(state.error).toContain('bad config line 1')
    expect(state.error).toContain('请确认目录存在且已安装 Git')
  })

  it('reads branch, head and changes inside a repository', async () => {
    const executor = new FakeGit((command) => {
      if (command.includes('rev-parse')) return { output: 'true\n' }
      if (command.includes('branch --show-current')) return { output: 'main\n' }
      if (command.includes('log -1')) return { output: 'abc1234 feat: init git card\n' }
      if (command.includes('status --porcelain')) return { output: ' M src/a.ts\n?? b.txt\n' }
      return { exitCode: 0 }
    })
    const state = await gitStatus(executor, dir)
    expect(state).toEqual({
      repo: true,
      branch: 'main',
      head: 'abc1234 feat: init git card',
      changes: [
        { status: 'M', path: 'src/a.ts' },
        { status: '??', path: 'b.txt' },
      ],
    })
    expect(state.error).toBeUndefined()
    expect(executor.starts.every(start => start.cwd === dir)).toBe(true)
    expect(executor.starts).toHaveLength(4)
  })

  it('initializes the repository before reading state', async () => {
    let repo = false
    const executor = new FakeGit((command) => {
      if (command.includes('rev-parse')) {
        return repo
          ? { output: 'true\n' }
          : { output: 'fatal: not a git repository (or any of the parent directories): .git\n', exitCode: 128 }
      }
      if (command.includes(' init')) {
        repo = true
        return { output: 'Initialized empty Git repository in .git/\n' }
      }
      if (command.includes('branch --show-current')) return { output: 'main\n' }
      if (command.includes('log -1')) return { output: '', exitCode: 128 }
      return { output: '' }
    })
    const state = await gitInit(executor, dir)
    expect(executor.starts[0]?.command).toBe(`git -C '${dir}' init`)
    expect(state.repo).toBe(true)
    expect(state.branch).toBe('main')
    expect(state.head).toBe('')
    expect(state.changes).toEqual([])
  })

  it('throws when git init fails', async () => {
    const executor = new FakeGit((command) => (command.includes(' init')
      ? { output: 'fatal: cannot mkdir .git: Permission denied\n', exitCode: 128 }
      : { output: 'true\n' }))
    await expect(gitInit(executor, dir)).rejects.toThrow(/git init 失败/)
  })
})
