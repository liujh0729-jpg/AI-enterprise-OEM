/**
 * Git 只读状态：解析 porcelain 输出、查询当前分支与最近提交，并可按需初始化仓库。
 * 只读：不暂存、不提交、不推送、不切换分支。
 */
import type { CodeExecutor } from './service.ts'
import type { CodeGitChange, CodeGitState } from './types.ts'
import { shellQuote } from './shell-quote.ts'

export function parseGitStatus (text: string): CodeGitChange[] {
  return text
    .split(/\r?\n/)
    .filter(line => line.trim().length > 3)
    .map(line => ({
      status: line.slice(0, 2).trim() || '?',
      path: line.slice(3).trim(),
    }))
    .filter(change => Boolean(change.path))
}

function quote (value: string): string {
  return shellQuote(value)
}

/** 含空格或 shell 特殊字符的参数加双引号，普通参数保持原样。 */
function quoteArg (value: string): string {
  return /^[\w./=:@%+,-]+$/.test(value) ? value : shellQuote(value)
}

/** 按 shell 习惯拆分参数，双引号里的空格留在同一个参数里（例如 --pretty=%h %s）。 */
function splitArgs (text: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quoted = false
  let started = false
  for (const char of text.trim()) {
    if (char === '"') {
      quoted = !quoted
      started = true
      continue
    }
    if (!quoted && /\s/.test(char)) {
      if (started) tokens.push(current)
      current = ''
      started = false
      continue
    }
    current += char
    started = true
  }
  if (started) tokens.push(current)
  return tokens
}

/** 生成 `git -C "<cwd>" <args>`，路径与含空格/特殊字符的参数分别加引号。 */
export function gitCommand (cwd: string, args: string): string {
  const tokens = splitArgs(args).map(quoteArg).join(' ')
  return tokens ? `git -C ${quote(cwd)} ${tokens}` : `git -C ${quote(cwd)}`
}

function tail (value: string, max = 400): string {
  return value.trim().slice(-max)
}

function exitText (exitCode: number | null): string {
  return exitCode === null ? '被中断' : `退出码 ${exitCode}`
}

/**
 * 一条 git 命令的执行入口（工作树策略也复用它）：收集输出、超时 kill。
 * 启动失败或超时抛错，普通非零退出码原样返回给调用方判断。
 */
export async function runGit (
  executor: CodeExecutor,
  cwd: string,
  args: string,
  timeoutMs: number,
): Promise<{ exitCode: number | null; output: string }> {
  let output = ''
  let handle: Awaited<ReturnType<CodeExecutor['start']>>
  try {
    handle = await executor.start({
      command: gitCommand(cwd, args),
      cwd,
      onData: (chunk) => { output = (output + chunk).slice(-8000) },
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`无法执行 git ${args}：${reason}；请确认本机已安装 Git 且终端里能直接运行 git`)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<false>((resolve) => {
    timer = setTimeout(() =>{  resolve(false) }, timeoutMs)
  })
  const outcome = await Promise.race([handle.done, expired])
  if (timer !== undefined) clearTimeout(timer)
  if (outcome === false) {
    handle.kill()
    throw new Error(`git ${args} 超过 ${Math.round(timeoutMs / 1000)} 秒没有结束，已停止；请确认该目录与 Git 是否可用后重试`)
  }
  return { exitCode: outcome.exitCode, output }
}

/** 非仓库提示：git 在英文与中文环境下写法不同，两种都认。 */
const NOT_REPO = /not a git repository|不是(一个)?\s*git\s*仓库/i

/** 读取只读 Git 状态；不是仓库时 repo 为 false，其它失败把输出尾部放进 error。 */
export async function gitStatus (executor: CodeExecutor, cwd: string, timeoutMs = 20_000): Promise<CodeGitState> {
  const probe = await runGit(executor, cwd, 'rev-parse --is-inside-work-tree', timeoutMs)
  if (probe.exitCode !== 0 || !/true/i.test(probe.output)) {
    if (NOT_REPO.test(probe.output)) return { repo: false, branch: '', head: '', changes: [] }
    const detail = tail(probe.output) || '没有输出'
    return {
      repo: false,
      branch: '',
      head: '',
      changes: [],
      error: `git 无法确认仓库状态（${exitText(probe.exitCode)}）：${detail}；请确认目录存在且已安装 Git`,
    }
  }
  const [branch, head, status] = await Promise.all([
    runGit(executor, cwd, 'branch --show-current', timeoutMs),
    runGit(executor, cwd, 'log -1 "--pretty=%h %s"', timeoutMs),
    runGit(executor, cwd, 'status --porcelain=v1', timeoutMs),
  ])
  const state: CodeGitState = {
    repo: true,
    // 空仓库还没有提交，分支或提交读不到就留空，不当作失败。
    branch: branch.exitCode === 0 ? branch.output.trim() : '',
    head: head.exitCode === 0 ? head.output.trim() : '',
    changes: status.exitCode === 0 ? parseGitStatus(status.output) : [],
  }
  if (status.exitCode !== 0) {
    const detail = tail(status.output) || '没有输出'
    state.error = `无法读取改动（${exitText(status.exitCode)}）：${detail}；请确认 git 可以正常运行`
  }
  return state
}

/** 在当前目录执行 git init，失败时抛错，成功后返回最新只读状态。 */
/** 工作区 + 暂存区的 diff 统计；只读，返回 git 的 --stat 文本。 */
export async function gitDiffStat (executor: CodeExecutor, cwd: string, timeoutMs = 20_000): Promise<string> {
  const [unstaged, staged] = await Promise.all([
    runGit(executor, cwd, 'diff --stat', timeoutMs),
    runGit(executor, cwd, 'diff --cached --stat', timeoutMs),
  ])
  return [unstaged.output, staged.output].map(text => text.trim()).filter(Boolean).join('\n')
}

export async function gitInit (executor: CodeExecutor, cwd: string): Promise<CodeGitState> {  const result = await runGit(executor, cwd, 'init', 60_000)
  if (result.exitCode !== 0) {
    const detail = tail(result.output) || '没有输出'
    throw new Error(`git init 失败（${exitText(result.exitCode)}）：${detail}；请确认目录可写且已安装 Git`)
  }
  return await gitStatus(executor, cwd)
}
