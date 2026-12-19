/**
 * 实验：模型把方案写成 Python 脚本，宿主 shell 在项目工作区里运行，捕获日志与产物。
 * 运行有 30 分钟上限，超时强制结束并标记失败。
 */
import { copyFile, mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { LlmRunner } from '../../llm.ts'
import type { CodeExecutor } from '../code/service.ts'
import type { ExperimentRun } from './types.ts'

/** 一次实验运行的最长时长（毫秒）。 */
export const EXPERIMENT_TIMEOUT_MS = 30 * 60_000
/** 日志保留上限（字符）。 */
export const MAX_LOG_CHARS = 20_000
/** 单个产物的复制上限（字节）。 */
const MAX_ARTIFACT_BYTES = 20 * 1024 * 1024

export const EXPERIMENT_SCRIPT_PROMPT = [
  '你是科研实验工程师。请把实验方案写成一段可直接运行的 Python 脚本（只用标准库；需要 matplotlib / numpy / pandas 时先 try import，缺失就跳过绘图）。',
  '要求：',
  '- 脚本开头写清实验假设与步骤注释；',
  '- 用固定随机种子，结果可复现；',
  '- 打印关键指标（每行一个「指标名: 值」）；',
  '- 图表与数据产物写到当前目录下的 output/ 子目录（os.makedirs 创建）；',
  '- 只输出 Python 代码，不要 Markdown 代码块，不要解释。',
].join('\n')

/** 从模型回复里取出 Python 代码：去掉围栏与解释文字。 */
export function parseScript(reply: string): string {
  const fenced = reply.match(/```(?:python|py)?\s*([\s\S]*?)```/i)
  const raw = (fenced?.[1] ?? reply).trim()
  if (!raw) throw new Error('模型没有返回实验脚本，请重试或补充实验方案')
  return raw
}

/** 日志裁剪：只留末尾，避免超长输出撑爆库文件。 */
export function tailLog(text: string): string {
  return text.length > MAX_LOG_CHARS ? `…（已截断前 ${text.length - MAX_LOG_CHARS} 字）\n${text.slice(-MAX_LOG_CHARS)}` : text
}

export interface ExperimentPlanInput {
  projectTitle: string
  goal: string
  kind: string
  literature: string
  title: string
  plan: string
}

/**
 * 让模型把实验方案写成 Python 脚本。
 * @returns 脚本正文；命令固定为 `python main.py`。
 */
export async function planExperimentScript(llm: LlmRunner, input: ExperimentPlanInput, signal?: AbortSignal): Promise<{ script: string; command: string }> {
  const title = input.title.trim()
  const plan = input.plan.trim()
  if (!title) throw new Error('请填写实验标题')
  if (!plan) throw new Error('请先写实验方案（假设、数据、指标）')
  const reply = await llm.complete({
    system: EXPERIMENT_SCRIPT_PROMPT,
    user: [
      `项目：${input.projectTitle}（${input.kind}）`,
      `目标：${input.goal}`,
      input.literature ? `参考文献摘要：\n${input.literature.slice(0, 6000)}` : '',
      `实验标题：${title}`,
      `实验方案：\n${plan.slice(0, 12_000)}`,
    ].filter(Boolean).join('\n\n'),
    maxTokens: 6000,
    signal,
  })
  return { script: parseScript(reply), command: 'python main.py' }
}

export interface ExperimentRunInput {
  executor: CodeExecutor
  /** experiments/<id> 目录：main.py 与 output/ 都在这里。 */
  dir: string
  /** artifacts/<id> 目录：运行后把 output/ 里的文件复制过来。 */
  artifactsDir: string
  run: ExperimentRun
}

/** 运行结果：状态、退出码、日志与产物。 */
export interface ExperimentRunResult {
  status: ExperimentRun['status']
  exitCode: number | null
  log: string
  artifacts: string[]
}

/**
 * 在工作区里执行实验脚本并收集结果。
 * 超时或外部终止时 kill 进程，状态记为 failed。
 */
export async function runExperimentScript(input: ExperimentRunInput): Promise<ExperimentRunResult> {
  const { executor, dir, artifactsDir, run } = input
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'main.py'), run.script, 'utf8')
  let output = ''
  const handle = await executor.start({
    command: run.command,
    cwd: dir,
    onData: (chunk) => { output = (output + chunk).slice(-MAX_LOG_CHARS * 2) },
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const outcome = await Promise.race([
    handle.done,
    new Promise<{ exitCode: number | null }>((resolve) => {
      timer = setTimeout(() => { resolve({ exitCode: null }) }, EXPERIMENT_TIMEOUT_MS)
      if (typeof timer.unref === 'function') timer.unref()
    }),
  ]).finally(() => { if (timer) clearTimeout(timer) })
  if (outcome.exitCode === null) {
    handle.kill()
    output += `\n[超时终止] 实验运行超过 ${EXPERIMENT_TIMEOUT_MS / 60_000} 分钟，进程已被强制结束。`
  }
  const artifacts = await collectExperimentArtifacts(join(dir, 'output'), artifactsDir)
  return {
    status: outcome.exitCode === 0 ? 'done' : 'failed',
    exitCode: outcome.exitCode,
    log: tailLog(output.trim()),
    artifacts,
  }
}

/** 把 output/ 下的文件复制到 artifacts/<id>/，返回相对产物目录的路径。 */
async function collectExperimentArtifacts(from: string, to: string): Promise<string[]> {
  const entries = await readdir(from, { withFileTypes: true }).catch(() => [])
  const files = entries.filter(entry => entry.isFile()).map(entry => entry.name).slice(0, 50)
  if (!files.length) return []
  await mkdir(to, { recursive: true })
  const copied: string[] = []
  for (const name of files) {
    const source = join(from, name)
    const info = await stat(source).catch(() => null)
    if (!info?.isFile() || info.size > MAX_ARTIFACT_BYTES) continue
    await copyFile(source, join(to, name))
    copied.push(name)
  }
  return copied
}
