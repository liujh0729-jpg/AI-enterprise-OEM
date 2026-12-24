/**
 * 编程卡片服务：绑定本机工程、识别技术栈、把安装/开发/构建/测试交给宿主 shell，
 * 运行输出落日志并按需识别本机端口；工具链状态只读环境监测（awbotdsh-api-link）。
 */
import { appendFile, mkdir, open, readdir, readFile, rm, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { pluginRoot } from '../../settings.ts'
import { CodeStore } from './store.ts'
import { detectProject } from './detect.ts'
import { createProjectFromTemplate, listTemplates } from './templates.ts'
import { gitDiffStat, gitInit as gitInitOf, gitStatus as gitStatusOf } from './git.ts'
import { createWorktree, listWorktrees, removeWorktree, type WorktreeCreateResult, type WorktreeListResult, type WorktreeOptions, type WorktreeRemoveResult } from './worktrees.ts'
import { androidKey as androidKeyDevice, androidLogcat, androidLook, androidOpen, androidScroll as androidScrollDevice, androidTap as androidTapDevice, androidType as androidTypeDevice, ensureAndroidSerial } from './android.ts'
import { lookWechatDevtools, openWechatDevtools, WxAutomation } from './wechat.ts'
import { runProbePlan, type ProbePlanItem, type ProbeReport } from './wechat-probe.ts'
import { bootIosDevice, keyIos, lookIos, openIosApp, scrollIos, tapIos, typeIos } from './ios.ts'
import { ApiTestService } from './apitest/service.ts'
import type { ApiTestRunnerDeps } from './apitest/runner.ts'
import type {
  CodeArtifact,
  CodeCapabilities,
  CodeEnvItem,
  CodeGitState,
  CodePlanTask,
  CodePlanTaskStatus,
  CodePlanVerification,
  CodeProject,
  CodeRun,
  CodeRunKind,
  CodeState,
  CodeWorkflowPlan,
} from './types.ts'
import { findSkill, parsePlanMarkdown, skillSummaries, type SuperpowersSkill } from './superpowers.ts'
import { assertSafeRepoUrl, shellQuote } from './shell-quote.ts'
import { CodeSelfHealService } from './self-heal.ts'
import {
  buildReversePrompt,
  normalizeReverseMode,
  ReverseMcpService,
  type ReverseMcpState,
} from './reverse.ts'

export interface CodeRunHandle {
  kill(): boolean
  done: Promise<{ exitCode: number | null }>
}

export interface CodeExecutor {
  start(input: {
    command: string
    cwd: string
    env?: Record<string, string>
    onData: (chunk: string) => void
  }): Promise<CodeRunHandle>
}

interface EnvItemLike {
  id: string
  status: 'ok' | 'warn' | 'missing' | 'info'
  required: boolean
  version?: string
  path?: string
  detail: { zh: string; en: string }
  hint?: { zh: string; en: string }
  installable?: string
  updateUrl?: string
}

interface EnvReportLike {
  items: EnvItemLike[]
}

export interface CodeEnvProvider {
  scan(force?: boolean): Promise<EnvReportLike>
  install?(id: string, signal?: AbortSignal): Promise<{ result: unknown; report: EnvReportLike }>
}

const CODE_ENV_IDS = [
  'node',
  'python',
  'code-git',
  'code-wechat-devtools',
  'code-android-jdk',
  'code-android-sdk',
  'code-android-emulator',
  'code-flutter',
  'chromium-render',
] as const

/**
 * 单次运行的最长时长：默认 2 小时，调用方可在 1..480 分钟之间指定。
 * 只约束编程卡片自己的运行，不改宿主 shell 服务的全局 24 小时上限。
 */
const RUN_TIMEOUT_MINUTES = 120
const RUN_TIMEOUT_MAX_MINUTES = 480

export interface CodeServiceOptions {
  executor?: CodeExecutor
  env?: CodeEnvProvider
  store?: CodeStore
  reverse?: ReverseMcpService
  selfHeal?: CodeSelfHealService
  /** API/UI 测试框架的宿主依赖（工具、模型网关、shell）；缺省时只支持纯 HTTP 与内置函数。 */
  apiTest?: ApiTestRunnerDeps
  /** 可选注入的测试服务实例（测试用）。 */
  apiTestService?: ApiTestService
}

export class CodeService {
  readonly reverse: ReverseMcpService
  readonly selfHeal: CodeSelfHealService
  readonly apiTest: ApiTestService
  private readonly store: CodeStore
  private readonly executor: CodeExecutor | undefined
  private readonly env: CodeEnvProvider | undefined
  private readonly active = new Map<number, CodeRunHandle>()
  private readonly stopped = new Set<number>()
  private readonly deadlines = new Map<number, ReturnType<typeof setTimeout>>()

  constructor (options: CodeServiceOptions = {}) {
    this.store = options.store ?? new CodeStore()
    this.executor = options.executor
    this.env = options.env
    this.reverse = options.reverse ?? new ReverseMcpService()
    this.selfHeal = options.selfHeal ?? new CodeSelfHealService({ code: this })
    this.apiTest = options.apiTestService ?? new ApiTestService({
      code: this,
      ...(options.apiTest ? { runner: options.apiTest } : {}),
    })
  }

  async init (): Promise<void> {
    await this.store.init()
  }

  capabilities (): CodeCapabilities {
    return { shell: Boolean(this.executor), env: Boolean(this.env) }
  }

  async state (): Promise<CodeState> {
    return {
      projects: this.store.listProjects(),
      runs: this.store.listRuns(undefined, 20),
      env: await this.envItems(false),
      capabilities: this.capabilities(),
    }
  }

  listProjects (): CodeProject[] {
    return this.store.listProjects()
  }

  templates (): ReturnType<typeof listTemplates> {
    return listTemplates()
  }

  /* ------------------------------ Superpowers 研发流程 ------------------------------ */

  superpowersSkills (): ReturnType<typeof skillSummaries> {
    return skillSummaries()
  }

  superpowersSkill (id: string): SuperpowersSkill {
    const skill = findSkill(id.trim())
    if (!skill) throw new Error(`Superpowers 技能不存在：${id}`)
    return skill
  }

  workflowState (projectId: number): {
    projectId: number
    skills: ReturnType<typeof skillSummaries>
    plans: CodeWorkflowPlan[]
  } {
    this.store.getProject(projectId)
    return { projectId, skills: skillSummaries(), plans: this.store.listPlans(projectId) }
  }

  listPlans (projectId: number): CodeWorkflowPlan[] {
    this.store.getProject(projectId)
    return this.store.listPlans(projectId)
  }

  getPlan (projectId: number, planId: number): CodeWorkflowPlan {
    const plan = this.store.getPlan(planId)
    if (plan.projectId !== projectId) throw new Error(`研发计划 #${planId} 不属于工程 #${projectId}`)
    return plan
  }

  async createPlan (projectId: number, input: Record<string, unknown>): Promise<CodeWorkflowPlan> {
    this.store.getProject(projectId)
    const title = textField(input.title, 200) || '未命名计划'
    const goal = textField(input.goal, 2000) || title
    let tasks = normalizePlanTasks(input.tasks)
    if (!tasks.length && typeof input.planText === 'string') {
      tasks = parsePlanMarkdown(input.planText).map((item, index) => normalizePlanTask({
        ...item,
        id: `task-${index + 1}`,
      }, index)).filter((task): task is CodePlanTask => Boolean(task))
    }
    if (!tasks.length) throw new Error('计划至少需要一个任务：请填写任务数组，或粘贴包含 Task 标题 / - [ ] 清单的计划文本')
    const executionMode = input.executionMode === 'subagent' ? 'subagent' : 'inline'
    const status = input.status === 'active' || input.status === 'draft' ? input.status : 'draft'
    return await this.store.addPlan({
      projectId,
      title,
      goal,
      ...(textField(input.architecture, 4000) ? { architecture: textField(input.architecture, 4000) } : {}),
      ...(textField(input.spec, 20000) ? { spec: textField(input.spec, 20000) } : {}),
      ...(stringList(input.constraints).length ? { constraints: stringList(input.constraints) } : {}),
      ...(stringList(input.reviewFocus).length ? { reviewFocus: stringList(input.reviewFocus) } : {}),
      executionMode,
      status,
      tasks,
    })
  }

  async updatePlan (projectId: number, planId: number, patch: Record<string, unknown>): Promise<CodeWorkflowPlan> {
    this.getPlan(projectId, planId)
    return await this.store.updatePlan(planId, (plan) => {
      if (typeof patch.title === 'string' && patch.title.trim()) plan.title = patch.title.trim().slice(0, 200)
      if (typeof patch.goal === 'string' && patch.goal.trim()) plan.goal = patch.goal.trim().slice(0, 2000)
      if (patch.architecture !== undefined) {
        const value = typeof patch.architecture === 'string' ? patch.architecture.trim().slice(0, 4000) : ''
        if (value) plan.architecture = value
        else delete plan.architecture
      }
      if (patch.spec !== undefined) {
        const value = typeof patch.spec === 'string' ? patch.spec.slice(0, 20000) : ''
        if (value) plan.spec = value
        else delete plan.spec
      }
      if (patch.constraints !== undefined) {
        const list = stringList(patch.constraints)
        if (list.length) plan.constraints = list
        else delete plan.constraints
      }
      if (patch.reviewFocus !== undefined) {
        const list = stringList(patch.reviewFocus)
        if (list.length) plan.reviewFocus = list
        else delete plan.reviewFocus
      }
      if (patch.executionMode !== undefined) plan.executionMode = patch.executionMode === 'subagent' ? 'subagent' : 'inline'
      if (typeof patch.status === 'string' && ['draft', 'active', 'completed', 'archived'].includes(patch.status)) {
        plan.status = patch.status as CodeWorkflowPlan['status']
      }
      if (Array.isArray(patch.tasks)) {
        const tasks = normalizePlanTasks(patch.tasks)
        if (tasks.length) plan.tasks = tasks
      }
    })
  }

  async removePlan (projectId: number, planId: number): Promise<{ removed: boolean }> {
    this.getPlan(projectId, planId)
    return await this.store.removePlan(planId)
  }

  async startPlanTask (projectId: number, planId: number, taskId: string, input: Record<string, unknown> = {}): Promise<{
    plan: CodeWorkflowPlan
    task: CodePlanTask
    worktree?: WorktreeCreateResult
  }> {
    const existing = this.getPlan(projectId, planId)
    const target = existing.tasks.find(task => task.id === taskId)
    if (!target) throw new Error(`任务 ${taskId} 不存在`)
    if (target.status === 'done') throw new Error('任务已经完成；如需重做请先重置为待办')
    let worktree: WorktreeCreateResult | undefined
    if (input.worktree === true) {
      worktree = await this.worktreeCreate(projectId, `plan-${planId}-${taskId}`)
      if (!worktree.ok) throw new Error(worktree.error || '创建工作树失败')
    }
    const plan = await this.store.updatePlan(planId, (draft) => {
      const task = draft.tasks.find(item => item.id === taskId)
      if (!task) throw new Error(`任务 ${taskId} 不存在`)
      draft.status = 'active'
      task.status = 'in_progress'
      task.startedAt = new Date().toISOString()
      delete task.completedAt
      if (worktree?.ok && worktree.path) task.worktreePath = worktree.path
    })
    return {
      plan,
      task: plan.tasks.find(task => task.id === taskId) as CodePlanTask,
      ...(worktree ? { worktree } : {}),
    }
  }

  async updatePlanTask (projectId: number, planId: number, taskId: string, patch: Record<string, unknown>): Promise<{
    plan: CodeWorkflowPlan
    task: CodePlanTask
  }> {
    const existing = this.getPlan(projectId, planId)
    if (!existing.tasks.some(task => task.id === taskId)) throw new Error(`任务 ${taskId} 不存在`)
    if (patch.status === 'done') throw new Error('任务完成前必须运行 verify-task 并取得成功证据')
    const plan = await this.store.updatePlan(planId, (draft) => {
      const task = draft.tasks.find(item => item.id === taskId)
      if (!task) throw new Error(`任务 ${taskId} 不存在`)
      if (typeof patch.title === 'string' && patch.title.trim()) task.title = patch.title.trim().slice(0, 300)
      if (patch.description !== undefined) {
        const value = typeof patch.description === 'string' ? patch.description.trim().slice(0, 4000) : ''
        if (value) task.description = value
        else delete task.description
      }
      if (patch.testCommand !== undefined) {
        const value = typeof patch.testCommand === 'string' ? patch.testCommand.trim().slice(0, 500) : ''
        if (value) task.testCommand = value
        else delete task.testCommand
      }
      if (patch.acceptance !== undefined) {
        const value = typeof patch.acceptance === 'string' ? patch.acceptance.trim().slice(0, 1000) : ''
        if (value) task.acceptance = value
        else delete task.acceptance
      }
      if (patch.notes !== undefined) {
        const value = typeof patch.notes === 'string' ? patch.notes.trim().slice(0, 4000) : ''
        if (value) task.notes = value
        else delete task.notes
      }
      if (Array.isArray(patch.files)) {
        const files = stringList(patch.files)
        if (files.length) task.files = files
        else delete task.files
      }
      if (typeof patch.status === 'string' && ['pending', 'in_progress', 'blocked'].includes(patch.status)) {
        task.status = patch.status as CodePlanTaskStatus
        if (task.status === 'pending') {
          delete task.startedAt
          delete task.completedAt
        }
        if (task.status === 'in_progress' && !task.startedAt) task.startedAt = new Date().toISOString()
      }
    })
    return { plan, task: plan.tasks.find(task => task.id === taskId) as CodePlanTask }
  }

  /**
   * 完成前验证：真实执行任务测试命令并记录证据；只有退出码 0 才把任务标记完成。
   * 自定义命令与现有运行一致：非已知脚本必须带 confirm: true。
   */
  async verifyPlanTask (projectId: number, planId: number, taskId: string, input: Record<string, unknown>): Promise<{
    plan: CodeWorkflowPlan
    task: CodePlanTask
    verification: CodePlanVerification
  }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法运行验证命令；请使用桌面客户端')
    const project = this.store.getProject(projectId)
    const existing = this.getPlan(projectId, planId)
    const target = existing.tasks.find(task => task.id === taskId)
    if (!target) throw new Error(`任务 ${taskId} 不存在`)
    const command = (typeof input.command === 'string' ? input.command.trim() : '')
      || target.testCommand
      || project.scripts.test
      || ''
    if (!command) throw new Error('该任务没有测试命令：请先填写 testCommand，或在调用里传入 command')
    assertCommandText(command)
    if (input.confirm !== true && !await this.isKnownCommand(project, command)) {
      throw new Error(`验证命令需要二次确认：${command}；确认后带 confirm: true 重试`)
    }
    const timeoutMs = runTimeoutMinutes(input.timeoutMinutes) * 60_000
    let output = ''
    let timedOut = false
    const handle = await this.executor.start({
      command,
      cwd: project.path,
      onData: (chunk) => { output = (output + chunk).slice(-12000) },
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const expired = new Promise<false>((resolve) => { timer = setTimeout(() => { resolve(false) }, timeoutMs) })
    const outcome = await Promise.race([handle.done, expired])
    if (timer !== undefined) clearTimeout(timer)
    let exitCode: number | null
    if (outcome === false) {
      timedOut = true
      handle.kill()
      exitCode = null
      output = `${output}\n[验证超时，已停止]`.slice(-12000)
    } else {
      exitCode = outcome.exitCode
    }
    const passed = exitCode === 0 && !timedOut
    const verification: CodePlanVerification = {
      command, passed, exitCode, output: redactLogText(output).slice(-12000), at: new Date().toISOString(),
    }
    const plan = await this.store.updatePlan(planId, (draft) => {
      const task = draft.tasks.find(item => item.id === taskId)
      if (!task) throw new Error(`任务 ${taskId} 不存在`)
      task.verification = verification
      if (passed) {
        task.status = 'done'
        task.completedAt = verification.at
        if (!task.startedAt) task.startedAt = verification.at
        draft.status = draft.status === 'draft' ? 'active' : draft.status
      } else {
        task.status = 'in_progress'
        delete task.completedAt
      }
    })
    return { plan, task: plan.tasks.find(task => task.id === taskId) as CodePlanTask, verification }
  }

  /** 完成计划门禁：所有任务必须已完成且带有通过的真实验证证据。 */
  async completePlan (projectId: number, planId: number): Promise<CodeWorkflowPlan> {
    const existing = this.getPlan(projectId, planId)
    const blockers: string[] = []
    for (const task of existing.tasks) {
      if (task.status !== 'done') blockers.push(`${task.id} ${task.title}：状态为 ${task.status}`)
      else if (task.verification?.passed !== true) blockers.push(`${task.id} ${task.title}：缺少通过的验证证据`)
    }
    if (blockers.length) {
      throw new Error(`计划还不能完成，存在 ${blockers.length} 个阻塞项：\n- ${blockers.join('\n- ')}`)
    }
    return await this.store.updatePlan(planId, (plan) => { plan.status = 'completed' })
  }

  /** 生成可直接复制给 AI 的 Superpowers 任务提示词：技能规则 + 计划上下文 + 待办任务。 */
  planPrompt (projectId: number, input: Record<string, unknown> = {}): { prompt: string; planId: number | null } {
    const project = this.store.getProject(projectId)
    const plans = this.store.listPlans(projectId)
    const wantedPlanId = Math.floor(Number(input.planId) || 0)
    const plan = wantedPlanId
      ? this.getPlan(projectId, wantedPlanId)
      : plans.find(item => item.status === 'active') ?? plans.find(item => item.status === 'draft') ?? plans[0]
    const skillIds = Array.isArray(input.skillIds) && input.skillIds.length
      ? input.skillIds.flatMap(item => typeof item === 'string' && findSkill(item) ? [item] : [])
      : ['using-superpowers']
    const skills = skillIds.map(id => findSkill(id)).filter((skill): skill is SuperpowersSkill => Boolean(skill))
    const lines: string[] = [
      `请在工程 ${project.name}（${project.path}）中完成研发任务，并严格使用下面启用的 Superpowers 技能与验证门禁。`,
      '',
      '## 启用的技能',
    ]
    for (const skill of skills.length ? skills : [findSkill('using-superpowers') as SuperpowersSkill]) {
      lines.push(`### ${skill.name}（${skill.id}）`, skill.content, '')
    }
    if (plan) {
      lines.push(`## 当前计划 #${plan.id}：${plan.title}`, `目标：${plan.goal}`)
      if (plan.architecture) lines.push(`架构：${plan.architecture}`)
      if (plan.constraints?.length) lines.push('全局约束：', ...plan.constraints.map(item => `- ${item}`))
      if (plan.reviewFocus?.length) lines.push('重点复查：', ...plan.reviewFocus.map(item => `- ${item}`))
      lines.push(`执行方式：${plan.executionMode === 'subagent' ? '子代理驱动开发（每任务实现 + 审查 + 最后整分支复审）' : '内联执行（按任务逐项 TDD，最后统一审查）'}`)
      const pending = plan.tasks.filter(task => task.status !== 'done')
      const current = plan.tasks.find(task => task.status === 'in_progress') ?? pending[0]
      if (current) {
        lines.push('', `### 当前任务（${current.id}）：${current.title}`)
        if (current.description) lines.push(current.description)
        if (current.files?.length) lines.push(`涉及文件：${current.files.join('、')}`)
        if (current.testCommand) lines.push(`测试命令：${current.testCommand}`)
        if (current.acceptance) lines.push(`验收标准：${current.acceptance}`)
      } else {
        lines.push('', '所有任务已完成：请生成整分支审查包，运行完成前验证，再执行收尾检查。')
      }
      if (plan.tasks.length) {
        lines.push('', '### 任务清单')
        for (const task of plan.tasks) {
          const mark = task.status === 'done' ? 'x' : ' '
          lines.push(`- [${mark}] ${task.id}：${task.title}${task.testCommand ? `（验证：${task.testCommand}）` : ''}`)
        }
      }
      lines.push('', `请使用 daily_code_superpowers 工具更新计划 #${plan.id} 的任务状态并调用 verify-task 运行真实验证；只有退出码为 0 才能标记完成。`)
    } else {
      lines.push('当前工程还没有研发计划。请先用 daily_code_superpowers 的 create-plan 创建计划，再按任务执行并验证。')
    }
    return { prompt: lines.join('\n').trim() + '\n', planId: plan?.id ?? null }
  }

  async createProject (input: { template: string; path: string; name?: string }): Promise<{ project: CodeProject; template: string }> {
    const created = await createProjectFromTemplate(input)
    const project = await this.openProject({
      path: created.path,
      ...(input.name?.trim() ? { name: input.name.trim() } : {}),
    })
    return { project, template: created.template }
  }

  async gitState (projectId: number): Promise<CodeGitState> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法读取 Git 状态；请使用桌面客户端')
    const project = this.store.getProject(projectId)
    return await gitStatusOf(this.executor, project.path)
  }

  async gitInit (projectId: number): Promise<CodeGitState> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法初始化 Git；请使用桌面客户端')
    const project = this.store.getProject(projectId)
    return await gitInitOf(this.executor, project.path)
  }

  async gitDiff (projectId: number): Promise<{ stat: string }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法读取 Git 改动；请使用桌面客户端')
    const project = this.store.getProject(projectId)
    return { stat: await gitDiffStat(this.executor, project.path) }
  }

  /** 为一个任务创建工作树（独立目录 + awbotdsh/<slug> 分支）；失败以 ok:false 的可读句子返回。 */
  async worktreeCreate (projectId: number, name: string, options: WorktreeOptions = {}): Promise<WorktreeCreateResult> {
    if (!this.executor) return { ok: false, error: '当前客户端未挂载终端能力，无法创建工作树；请使用桌面客户端' }
    const project = this.store.getProject(projectId)
    const clean = name.trim()
    if (!clean) return { ok: false, error: '请填写工作树名称' }
    return await createWorktree(this.executor, project.path, clean, options)
  }

  /** 列出工程的全部工作树（含主工作树）。 */
  async worktreeList (projectId: number): Promise<WorktreeListResult> {
    if (!this.executor) return { ok: false, worktrees: [], error: '当前客户端未挂载终端能力，无法读取工作树；请使用桌面客户端' }
    const project = this.store.getProject(projectId)
    return await listWorktrees(this.executor, project.path)
  }

  /** 删除一个工作树：主工作树永不删除，脏工作树需 force。 */
  async worktreeRemove (projectId: number, path: string, force = false): Promise<WorktreeRemoveResult> {
    if (!this.executor) return { ok: false, removed: false, error: '当前客户端未挂载终端能力，无法删除工作树；请使用桌面客户端' }
    const project = this.store.getProject(projectId)
    if (!path.trim()) return { ok: false, removed: false, reason: '请指定要删除的工作树路径' }
    return await removeWorktree(this.executor, project.path, path, { force })
  }

  getProject (id: number): CodeProject {
    return this.store.getProject(id)
  }

  listRuns (projectId?: number): CodeRun[] {
    return this.store.listRuns(projectId, 30)
  }

  async openProject (input: { path: string; name?: string }): Promise<CodeProject> {
    const raw = input.path.trim()
    if (!raw) throw new Error('请填写工程目录')
    const path = resolve(raw)
    const detected = await detectProject(path)
    return await this.store.upsertProject({
      name: input.name?.trim() || detected.name,
      path,
      kind: detected.kind,
      packageManager: detected.packageManager,
      scripts: detected.scripts,
    })
  }

  removeProject (id: number): Promise<{ removed: boolean }> {
    this.stopRunForProject(id)
    return this.store.removeProject(id)
  }

  async renameProject (id: number, name: string): Promise<CodeProject> {
    const clean = name.trim().slice(0, 60)
    if (!clean) throw new Error('工程名不能为空')
    return await this.store.renameProject(id, clean)
  }

  async openFolder (projectId: number): Promise<{ path: string }> {
    const project = this.store.getProject(projectId)
    await this.openPath(project.path)
    return { path: project.path }
  }

  async revealArtifact (projectId: number, path: string): Promise<{ path: string }> {
    const project = this.store.getProject(projectId)
    const target = resolve(path.trim())
    const roots = [resolve(project.path), resolve(join(pluginRoot(), 'code-artifacts'))]
    const inside = roots.some(root => target === root || target.startsWith(root.endsWith(sep) ? root : root + sep))
    if (!inside) throw new Error('只能打开工程目录或编程产物目录里的文件')
    await this.openPath(dirname(target))
    return { path: target }
  }

  async scripts (projectId: number): Promise<Array<{ name: string; command: string }>> {
    const project = this.store.getProject(projectId)
    const detected = await readPackageScripts(project.path)
    if (Object.keys(detected).length) {
      const manager = project.packageManager || 'npm'
      return Object.keys(detected).map(name => ({ name, command: `${manager} run ${name}` }))
    }
    return Object.entries(project.scripts)
      .flatMap(([name, command]) => typeof command === 'string' ? [{ name, command }] : [])
  }

  async cloneProject (input: { url: string; path: string; name?: string }): Promise<{ project: CodeProject }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法克隆仓库；请使用桌面客户端')
    const url = assertSafeRepoUrl(input.url)
    const target = resolve(input.path.trim())
    if (!input.path.trim()) throw new Error('请填写克隆到的目录')
    await mkdir(dirname(target), { recursive: true })
    let output = ''
    const handle = await this.executor.start({
      command: `git clone --depth 1 ${quote(url)} ${quote(target)}`,
      cwd: dirname(target),
      onData: (chunk) => { output = (output + chunk).slice(-8000) },
    })
    const outcome = await Promise.race([
      handle.done,
      new Promise<{ exitCode: number | null }>(resolve => setTimeout(() =>{  resolve({ exitCode: null }) }, 10 * 60_000)),
    ])
    if (outcome.exitCode === null) handle.kill()
    if (outcome.exitCode !== 0) {
      throw new Error(`克隆失败（退出码 ${outcome.exitCode ?? '超时'}）：${output.trim().slice(-500) || '没有输出'}`)
    }
    const project = await this.openProject({
      path: target,
      ...(input.name?.trim() ? { name: input.name.trim() } : {}),
    })
    return { project }
  }

  /**
   * 启动一次运行。package.json 里的已知 scripts 与识别/模板预设命令直接执行；
   * 其余都属于自定义命令，必须带 confirm: true，否则只返回将执行的命令与 cwd。
   * 每次运行都有最长时长（默认 120 分钟），到时强制结束并标记 timeout。
   */
  async startRun (input: {
    projectId: number
    kind: CodeRunKind
    command?: string
    confirm?: boolean
    timeoutMinutes?: number
  }): Promise<CodeRun> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法在编程卡片里运行命令；请使用桌面客户端')
    const project = this.store.getProject(input.projectId)
    const command = input.command?.trim() || project.scripts[input.kind] || ''
    if (!command) throw new Error(`工程没有可用的「${input.kind}」命令；请先识别工程或手填命令`)
    assertCommandText(command)
    const timeoutMinutes = runTimeoutMinutes(input.timeoutMinutes)
    if (input.confirm !== true && !await this.isKnownCommand(project, command)) {
      throw new Error([
        '自定义命令需要二次确认，本次没有启动任何进程：',
        `- 命令：${command}`,
        `- cwd：${project.path}`,
        '确认后在调用里带 confirm: true 重试；package.json 里的已知 scripts 与模板预设命令不需要确认。',
      ].join('\n'))
    }
    const running = this.store.listRuns(project.id, 20).find(run => run.status === 'running' && run.kind === input.kind)
    if (running) return running
    await this.store.logDir()
    const run = await this.store.addRun({ projectId: project.id, kind: input.kind, command, cwd: project.path })
    if (input.kind === 'custom') await this.store.rememberCommand(project.id, command).catch(() => undefined)
    const logPath = run.logPath
    await touchLogFile(logPath)
    let tail = ''
    let lastPort = 0
    const onData = (chunk: string): void => {
      tail = (tail + chunk).slice(-8000)
      void appendFile(logPath, chunk, LOG_WRITE).catch(() => undefined)
      const port = parsePort(tail)
      if (port && port !== lastPort) {
        lastPort = port
        void this.store.updateRun(run.id, { port }).catch(() => undefined)
      }
    }
    try {
      const runEnv = await this.runEnv(project.kind)
      const handle = await this.executor.start({
        command,
        cwd: project.path,
        ...(runEnv ? { env: runEnv } : {}),
        onData,
      })
      this.active.set(run.id, handle)
      this.armDeadline(run.id, logPath, timeoutMinutes)
      void handle.done.then(async (outcome) => {
        this.disarmDeadline(run.id)
        this.active.delete(run.id)
        if (this.stopped.delete(run.id)) return
        const port = parsePort(tail)
        await this.store.updateRun(run.id, {
          status: outcome.exitCode === 0 ? 'completed' : 'failed',
          exitCode: outcome.exitCode,
          endedAt: new Date().toISOString(),
          ...(port ? { port } : {}),
        }).catch(() => undefined)
      }).catch(async (error: unknown) => {
        this.disarmDeadline(run.id)
        this.active.delete(run.id)
        await appendFile(logPath, `\n[执行失败] ${messageOf(error)}\n`, LOG_WRITE).catch(() => undefined)
        await this.store.updateRun(run.id, {
          status: 'failed',
          endedAt: new Date().toISOString(),
        }).catch(() => undefined)
      })
    } catch (error: unknown) {
      await appendFile(logPath, `[启动失败] ${messageOf(error)}\n`, LOG_WRITE).catch(() => undefined)
      await this.store.updateRun(run.id, { status: 'failed', endedAt: new Date().toISOString() })
      throw error
    }
    return this.store.getRun(run.id)
  }

  async stopRun (id: number): Promise<CodeRun> {
    const handle = this.active.get(id)
    if (handle) {
      this.stopped.add(id)
      this.disarmDeadline(id)
      handle.kill()
      this.active.delete(id)
      await this.store.updateRun(id, { status: 'killed', endedAt: new Date().toISOString() })
    }
    return this.store.getRun(id)
  }

  async runLog (id: number, tail = 80): Promise<{ run: CodeRun; text: string; lines: number }> {
    const run = this.store.getRun(id)
    let content = ''
    try {
      const handle = await open(run.logPath, 'r')
      try {
        const info = await handle.stat()
        const size = Math.min(info.size, 256 * 1024)
        const buffer = Buffer.alloc(size)
        await handle.read(buffer, 0, size, Math.max(0, info.size - size))
        content = buffer.toString('utf8')
      } finally {
        await handle.close()
      }
    } catch {
      content = ''
    }
    const lines = content.split(/\r?\n/)
    const count = Math.max(1, Math.min(Math.floor(tail) || 80, 500))
    return { run, text: redactLogText(lines.slice(-count).join('\n')), lines: lines.length }
  }

  preview (id: number): { runId: number; port: number; url: string; status: CodeRun['status'] } {
    const run = this.store.getRun(id)
    if (!run.port) throw new Error('这次运行还没有识别到端口；等开发服务器输出 Local/Listening 后再试')
    return { runId: run.id, port: run.port, url: `http://127.0.0.1:${run.port}`, status: run.status }
  }

  async webScreenshot (runId: number): Promise<{ url: string; screenshot: string }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法截图；请使用桌面客户端')
    const run = this.store.getRun(runId)
    if (!run.port) throw new Error('这次运行还没有识别到端口；等开发服务器启动后再试')
    const env = await this.envItems(false)
    const chrome = env.find(item => item.id === 'chromium-render')?.path || ''
    if (!chrome) throw new Error('未找到 Chrome/Chromium 渲染内核；请先在环境监测里安装，或配置本机 Chrome')
    const url = `http://127.0.0.1:${run.port}`
    await fetch(url, { signal: AbortSignal.timeout(3000) }).catch(() => undefined)
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
    const out = join(pluginRoot(), 'code-artifacts', `web-${runId}-${stamp}.png`)
    const profile = join(pluginRoot(), 'code-artifacts', `chrome-${stamp}`)
    await mkdir(dirname(out), { recursive: true })
    let lastOutput = ''
    try {
      for (const headless of ['--headless=new', '--headless']) {
        const command = [
          quote(chrome),
          headless,
          '--disable-gpu',
          '--hide-scrollbars',
          '--no-first-run',
          '--no-default-browser-check',
          '--window-size=1280,800',
          '--virtual-time-budget=3000',
          `--user-data-dir=${quote(profile)}`,
          `--screenshot=${quote(out)}`,
          quote(url),
        ].join(' ')
        const handle = await this.executor.start({
          command,
          cwd: run.cwd,
          onData: (chunk) => { lastOutput = (lastOutput + chunk).slice(-4000) },
        })
        const outcome = await Promise.race([
          handle.done,
          new Promise<{ exitCode: number | null }>(resolve => setTimeout(() =>{  resolve({ exitCode: null }) }, 60_000)),
        ])
        if (outcome.exitCode === null) handle.kill()
        const exists = await stat(out).then(info => info.isFile() && info.size > 0).catch(() => false)
        if (exists) return { url, screenshot: out }
        if (outcome.exitCode === 0) break
      }
    } finally {
      await rm(profile, { recursive: true, force: true }).catch(() => undefined)
    }
    throw new Error(`网页截图失败：${lastOutput.trim().slice(-500) || 'Chrome 没有输出'}`)
  }

  async artifacts (projectId: number): Promise<CodeArtifact[]> {
    const project = this.store.getProject(projectId)
    const found: CodeArtifact[] = []
    for (const name of ['dist', 'build', 'out', '.next', 'target', 'release', 'coverage']) {
      await collectArtifacts(join(project.path, name), 0, found)
    }
    return found
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 120)
  }

  async packageArtifacts (projectId: number): Promise<{ path: string; command: string; exitCode: number | null }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法打包；请使用桌面客户端')
    const project = this.store.getProject(projectId)
    const artifacts = await this.artifacts(projectId)
    if (!artifacts.length) throw new Error('没有找到可打包的产物；先运行构建，再试一次')
    const tops = new Set<string>()
    for (const artifact of artifacts) {
      const rel = relative(project.path, artifact.path)
      if (!rel || rel.startsWith('..')) continue
      const top = rel.split(/[\\/]/)[0]
      if (top) tops.add(top)
    }
    if (!tops.size) throw new Error('产物不在工程目录内，无法打包')
    const outDir = join(pluginRoot(), 'code-artifacts')
    await mkdir(outDir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
    const out = join(outDir, `${safeName(project.name)}-${stamp}.tar.gz`)
    const command = `tar -czf ${quote(out)} -C ${quote(project.path)} ${[...tops].map(quote).join(' ')}`
    const handle = await this.executor.start({ command, cwd: project.path, onData: () => undefined })
    const outcome = await handle.done
    if (outcome.exitCode !== 0) throw new Error(`打包失败（退出码 ${outcome.exitCode ?? '未知'}）`)
    return { path: out, command, exitCode: outcome.exitCode }
  }

  async envItems (force = false): Promise<CodeEnvItem[]> {
    if (!this.env) return []
    const report = await this.env.scan(force).catch(() => null)
    if (!report) return []
    const wanted = new Set<string>(CODE_ENV_IDS)
    return report.items
      .filter(item => wanted.has(item.id))
      .map(item => ({
        id: item.id,
        status: item.status,
        required: item.required,
        ...(item.version ? { version: item.version } : {}),
        ...(item.path ? { path: item.path } : {}),
        detail: item.detail,
        ...(item.hint ? { hint: item.hint } : {}),
        ...(item.installable ? { installable: item.installable } : {}),
        ...(item.updateUrl ? { updateUrl: item.updateUrl } : {}),
      }))
  }

  async installTool (id: string): Promise<unknown> {
    if (!this.env?.install) throw new Error('当前客户端未挂载环境监测，无法安装工具链；请先安装 awbotdsh-api-link 插件')
    const outcome = await this.env.install(id)
    return {
      ok: true,
      installed: outcome.result,
      env: await this.envItems(false),
    }
  }

  async wechatOpen (projectId: number): Promise<{ port: number; output: string; project: CodeProject }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法打开微信开发者工具；请使用桌面客户端')
    const project = this.store.getProject(projectId)
    const env = await this.envItems(false)
    const cli = env.find(item => item.id === 'code-wechat-devtools')?.path || ''
    if (!cli) throw new Error('未找到微信开发者工具；请先在环境监测里安装，或从官方页面下载后重新检测')
    const result = await openWechatDevtools({
      executor: this.executor,
      cli,
      projectPath: project.path,
    })
    const updated = await this.store.setDevtoolsPort(project.id, result.port)
    return { ...result, project: updated }
  }

  async wechatLook (
    projectId: number,
    page?: string,
  ): Promise<{ page: string; screenshot: string; errors: string[]; project: CodeProject }> {
    const project = this.store.getProject(projectId)
    if (!project.devtoolsPort) throw new Error('还没有在微信开发者工具里打开这个工程；先点「打开微信开发者工具」')
    const result = await lookWechatDevtools({
      port: project.devtoolsPort,
      dataDir: join(pluginRoot(), 'code-artifacts'),
      ...(page ? { page } : {}),
    })
    return { ...result, project }
  }

  /**
   * 运行时探测：在已打开的开发者工具里注入 wx.request 探针，按计划导航、触发并捕获真实响应。
   * 依赖 wechatOpen 已经开好自动化端口。
   * @param projectId - 小程序工程。
   * @param plan - 探测计划（原子能力 → 目标页 → 触发步骤）。
   */
  async wechatProbe (projectId: number, plan: ProbePlanItem[]): Promise<ProbeReport & { outputPath: string }> {
    const project = this.store.getProject(projectId)
    if (!project.devtoolsPort) throw new Error('还没有在微信开发者工具里打开这个工程；先运行 daily_code_wechat(open)')
    if (!Array.isArray(plan) || !plan.length) throw new Error('探测计划为空：每条能力需要 api_name 与 target_page')
    const conn = await WxAutomation.connect(project.devtoolsPort)
    try {
      return await runProbePlan(conn, plan, project.path)
    } finally {
      conn.close()
    }
  }

  async androidLook (
    projectId: number,
    serial?: string,
  ): Promise<{ serial: string; screenshot: string; ui: string[]; crash: string[] }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法读取安卓模拟器；请使用桌面客户端')
    const project = this.store.getProject(projectId)
    const { adb, emulator } = await this.androidTools()
    return await androidLook({
      executor: this.executor,
      adb,
      emulator,
      cwd: project.path,
      dataDir: join(pluginRoot(), 'code-artifacts'),
      ...(serial ? { serial } : {}),
    })
  }

  async androidTap (
    projectId: number,
    x: number,
    y: number,
  ): Promise<{ serial: string; screenshot: string; ui: string[]; crash: string[] }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法操作安卓模拟器；请使用桌面客户端')
    const project = this.store.getProject(projectId)
    const { adb, emulator } = await this.androidTools()
    const serial = await ensureAndroidSerial(this.executor, adb, emulator, project.path)
    await androidTapDevice({ executor: this.executor, adb, serial, cwd: project.path, x, y })
    return await androidLook({ executor: this.executor, adb, emulator, cwd: project.path, dataDir: join(pluginRoot(), 'code-artifacts'), serial })
  }

  async androidType (projectId: number, text: string): Promise<{ serial: string; screenshot: string; ui: string[]; crash: string[] }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法操作安卓模拟器；请使用桌面客户端')
    const project = this.store.getProject(projectId)
    const { adb, emulator } = await this.androidTools()
    const serial = await ensureAndroidSerial(this.executor, adb, emulator, project.path)
    await androidTypeDevice({ executor: this.executor, adb, serial, cwd: project.path, text })
    return await androidLook({ executor: this.executor, adb, emulator, cwd: project.path, dataDir: join(pluginRoot(), 'code-artifacts'), serial })
  }

  async androidKey (projectId: number, key: 'back' | 'home' | 'enter' | 'delete'): Promise<{ serial: string; screenshot: string; ui: string[]; crash: string[] }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法操作安卓模拟器；请使用桌面客户端')
    const project = this.store.getProject(projectId)
    const { adb, emulator } = await this.androidTools()
    const serial = await ensureAndroidSerial(this.executor, adb, emulator, project.path)
    await androidKeyDevice({ executor: this.executor, adb, serial, cwd: project.path, key })
    return await androidLook({ executor: this.executor, adb, emulator, cwd: project.path, dataDir: join(pluginRoot(), 'code-artifacts'), serial })
  }

  async androidLogs (projectId: number, lines = 200): Promise<{ serial: string; lines: string[] }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法读取安卓日志；请使用桌面客户端')
    const project = this.store.getProject(projectId)
    const { adb, emulator } = await this.androidTools()
    const serial = await ensureAndroidSerial(this.executor, adb, emulator, project.path)
    const output = await androidLogcat({ executor: this.executor, adb, serial, cwd: project.path, lines })
    return { serial, lines: output }
  }

  async androidTapText (projectId: number, text: string): Promise<{ serial: string; screenshot: string; ui: string[]; crash: string[] }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法操作安卓模拟器；请使用桌面客户端')
    const needle = text.trim()
    if (!needle) throw new Error('请输入要点击的文字')
    const project = this.store.getProject(projectId)
    const { adb, emulator } = await this.androidTools()
    const first = await androidLook({ executor: this.executor, adb, emulator, cwd: project.path, dataDir: join(pluginRoot(), 'code-artifacts') })
    const matches = first.ui.filter(line => line.includes(needle))
    const line = matches.find(item => item.includes('可点')) || matches[0]
    if (!line) throw new Error(`模拟器界面上没有找到「${needle}」`)
    const point = /\((\d+),(\d+)\)/.exec(line)
    if (!point) throw new Error(`「${needle}」没有可点击的坐标`)
    await androidTapDevice({
      executor: this.executor,
      adb,
      serial: first.serial,
      cwd: project.path,
      x: Number(point[1]),
      y: Number(point[2]),
    })
    return await androidLook({
      executor: this.executor,
      adb,
      emulator,
      cwd: project.path,
      dataDir: join(pluginRoot(), 'code-artifacts'),
      serial: first.serial,
    })
  }

  async androidScroll (projectId: number, direction: 'up' | 'down'): Promise<{ serial: string; screenshot: string; ui: string[]; crash: string[] }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法操作安卓模拟器；请使用桌面客户端')
    const project = this.store.getProject(projectId)
    const { adb, emulator } = await this.androidTools()
    const serial = await ensureAndroidSerial(this.executor, adb, emulator, project.path)
    await androidScrollDevice({ executor: this.executor, adb, serial, cwd: project.path, direction })
    return await androidLook({ executor: this.executor, adb, emulator, cwd: project.path, dataDir: join(pluginRoot(), 'code-artifacts'), serial })
  }

  async androidOpen (
    projectId: number,
    apkPath?: string,
  ): Promise<{ serial: string; packageName: string; screenshot: string; ui: string[]; crash: string[] }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法安装安卓 APK；请使用桌面客户端')
    const project = this.store.getProject(projectId)
    const { adb, emulator } = await this.androidTools()
    const apk = apkPath?.trim()
      ? await this.resolveApkPath(project, apkPath.trim())
      : (await this.artifacts(projectId)).find(item => item.kind === 'apk')?.path || ''
    if (!apk) throw new Error('没有找到 APK 产物；先运行构建，或在卡片里指定一个 APK 路径')
    return await androidOpen({
      executor: this.executor,
      adb,
      emulator,
      cwd: project.path,
      dataDir: join(pluginRoot(), 'code-artifacts'),
      apk,
    })
  }

  /** 用户指定的 APK：必须是工程目录或编程产物目录里的 .apk 文件，避免把任意路径交给 adb。 */
  private async resolveApkPath (project: CodeProject, input: string): Promise<string> {
    const target = resolve(input)
    const roots = [resolve(project.path), resolve(join(pluginRoot(), 'code-artifacts'))]
    const inside = roots.some(root => target === root || target.startsWith(root.endsWith(sep) ? root : root + sep))
    if (!inside) throw new Error('只能安装工程目录或编程产物目录里的 APK')
    if (!/\.apk$/i.test(target)) throw new Error('只支持 .apk 文件')
    const info = await stat(target).catch(() => null)
    if (!info?.isFile()) throw new Error('指定的 APK 不存在')
    return target
  }

  private async androidTools (): Promise<{ adb: string; emulator: string }> {
    const env = await this.envItems(false)
    const sdk = env.find(item => item.id === 'code-android-sdk')?.path || ''
    if (!sdk) throw new Error('未找到 Android SDK；请先在环境监测里安装或用 Android Studio 配置后再试')
    const emulator = env.find(item => item.id === 'code-android-emulator')?.path || ''
    const adb = join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb')
    return { adb, emulator }
  }

  /** iOS 模拟器：只在 macOS + Xcode 命令行工具下可用，其余平台由 ios.ts 明确报错。 */
  async iosLook (): Promise<{ device: string; udid: string; screenshot: string; ui: string[] }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法读取 iOS 模拟器；请使用桌面客户端')
    return await lookIos({ executor: this.executor, cwd: pluginRoot(), dataDir: join(pluginRoot(), 'code-artifacts') })
  }

  async iosBoot (): Promise<{ udid: string; name: string; booted: boolean }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法启动 iOS 模拟器；请使用桌面客户端')
    return await bootIosDevice(this.executor, pluginRoot())
  }

  async iosOpen (appPath: string): Promise<{ udid: string; name: string; bundleId: string; app: string }> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法安装 iOS App；请使用桌面客户端')
    const app = appPath.trim() || (await this.artifactsOfKind('.app')) || ''
    if (!app) throw new Error('没有找到 .app 产物；先运行构建，或指定一个 .app 路径')
    return await openIosApp({ executor: this.executor, cwd: pluginRoot(), appPath: app })
  }

  async iosTap (x: number, y: number): Promise<void> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法操作 iOS 模拟器；请使用桌面客户端')
    await tapIos({ executor: this.executor, cwd: pluginRoot(), x, y })
  }

  async iosType (text: string): Promise<void> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法操作 iOS 模拟器；请使用桌面客户端')
    await typeIos({ executor: this.executor, cwd: pluginRoot(), text })
  }

  async iosKey (key: 'home' | 'back'): Promise<void> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法操作 iOS 模拟器；请使用桌面客户端')
    await keyIos({ executor: this.executor, cwd: pluginRoot(), key })
  }

  async iosScroll (direction: 'up' | 'down'): Promise<void> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法操作 iOS 模拟器；请使用桌面客户端')
    await scrollIos({ executor: this.executor, cwd: pluginRoot(), direction })
  }

  /** 产物里第一个 .app 目录，用于 iOS 安装的默认值。 */
  private async artifactsOfKind (suffix: string): Promise<string | undefined> {
    for (const project of this.store.listProjects()) {
      const found = (await this.artifacts(project.id)).find(item => item.path.toLowerCase().endsWith(suffix))
      if (found) return found.path
    }
    return undefined
  }

  private async openPath (path: string): Promise<void> {
    if (!this.executor) throw new Error('当前客户端未挂载终端能力，无法打开目录；请使用桌面客户端')
    const command = process.platform === 'win32'
      ? `explorer.exe ${quote(path)}`
      : process.platform === 'darwin'
        ? `open ${quote(path)}`
        : `xdg-open ${quote(path)}`
    const handle = await this.executor.start({ command, cwd: dirname(path), onData: () => undefined })
    await Promise.race([
      handle.done,
      new Promise(resolve => setTimeout(resolve, 5_000)),
    ])
  }

  reverseState (): Promise<ReverseMcpState> {
    return Promise.resolve(this.reverse.state())
  }

  async reverseProbe (): Promise<{ ok: true; result: unknown; state: ReverseMcpState }> {
    return await this.reverse.probe()
  }

  async reverseRestart (): Promise<{ ok: true; state: ReverseMcpState }> {
    return await this.reverse.restart()
  }

  /** 生成逆向工程任务提示词：目标默认取绑定工程目录，可指定任意本机绝对路径。 */
  reversePrompt (input: {
    projectId?: number
    targetPath?: string
    question?: string
    mode?: unknown
  }): { prompt: string; targetPath: string; mode: string; state: ReverseMcpState } {
    const project = input.projectId ? this.store.getProject(input.projectId) : undefined
    const targetPath = (input.targetPath?.trim() || project?.path || '').trim()
    if (!targetPath) throw new Error('请填写逆向目标路径，或先绑定一个工程')
    const state = this.reverse.state()
    const mode = normalizeReverseMode(input.mode)
    return {
      targetPath,
      mode,
      state,
      prompt: buildReversePrompt({
        targetPath,
        ...(input.question ? { question: input.question } : {}),
        mode,
        ...(project ? { projectPath: project.path } : {}),
        mcpReady: state.ready,
        ...(state.detail || state.message ? { mcpDetail: state.detail || state.message } : {}),
      }),
    }
  }

  dispose (): void {
    this.reverse.dispose()
    for (const id of [...this.deadlines.keys()]) this.disarmDeadline(id)
    for (const handle of this.active.values()) {
      try {
        handle.kill()
      } catch {
        // 进程可能已经退出；释放阶段不再抛错。
      }
    }
    this.active.clear()
  }

  private stopRunForProject (projectId: number): void {
    for (const run of this.store.listRuns(projectId, 200)) {
      if (run.status === 'running') {
        const handle = this.active.get(run.id)
        if (handle) {
          this.stopped.add(run.id)
          this.disarmDeadline(run.id)
          handle.kill()
          this.active.delete(run.id)
          void this.store.updateRun(run.id, { status: 'killed', endedAt: new Date().toISOString() }).catch(() => undefined)
        }
      }
    }
  }

  /**
   * 命令是否来自已知来源：package.json 里的 scripts，或识别/模板写进工程的预设。
   * 已知命令后面只允许跟普通参数；一旦出现 shell 组合、重定向或命令替换，就按自定义命令处理。
   */
  private async isKnownCommand (project: CodeProject, command: string): Promise<boolean> {
    const normalized = normalizeCommand(command)
    const known = new Set<string>()
    for (const preset of Object.values(project.scripts)) {
      if (typeof preset === 'string' && preset.trim()) known.add(normalizeCommand(preset))
    }
    const manager = project.packageManager || 'npm'
    for (const name of Object.keys(await readPackageScripts(project.path))) {
      known.add(normalizeCommand(`${manager} run ${name}`))
      if (name === 'test') known.add(normalizeCommand(`${manager} test`))
    }
    for (const candidate of known) {
      if (normalized === candidate) return true
      if (normalized.startsWith(`${candidate} `) && !SHELL_COMPOSITION.test(normalized.slice(candidate.length))) return true
    }
    return false
  }

  /** 给一次运行装上最长时长；到点由 expireRun 结束进程并标记 timeout。 */
  private armDeadline (runId: number, logPath: string, minutes: number): void {
    this.disarmDeadline(runId)
    const timer = setTimeout(() => { this.expireRun(runId, logPath, minutes) }, minutes * 60_000)
    if (typeof timer.unref === 'function') timer.unref()
    this.deadlines.set(runId, timer)
  }

  private disarmDeadline (runId: number): void {
    const timer = this.deadlines.get(runId)
    if (!timer) return
    clearTimeout(timer)
    this.deadlines.delete(runId)
  }

  /** 超过最长时长：结束进程，把 run 标记成 timeout，并在日志里写明原因。 */
  private expireRun (runId: number, logPath: string, minutes: number): void {
    this.deadlines.delete(runId)
    const handle = this.active.get(runId)
    if (!handle) return
    this.stopped.add(runId)
    this.active.delete(runId)
    try {
      handle.kill()
    } catch {
      // 进程可能刚好自己退出；终态仍按超时记录。
    }
    void appendFile(logPath, `\n[超时终止] 已运行超过 ${minutes} 分钟，进程已被强制结束；需要更长时间时用 timeoutMinutes（1-480）重新运行。\n`, LOG_WRITE).catch(() => undefined)
    void this.store.updateRun(runId, { status: 'timeout', exitCode: null, endedAt: new Date().toISOString() }).catch(() => undefined)
  }

  /** 安卓 / Flutter 需要的环境变量由环境监测的路径推导；不改变系统 PATH。 */
  private async runEnv (kind: CodeProject['kind']): Promise<Record<string, string> | undefined> {
    if (kind !== 'android' && kind !== 'flutter') return undefined
    if (!this.env) return undefined
    const report = await this.env.scan(false).catch(() => null)
    if (!report) return undefined
    const item = (id: string): EnvItemLike | undefined => report.items.find(row => row.id === id)
    const env: Record<string, string> = {}
    const additions: string[] = []
    const java = item('code-android-jdk')?.path
    if (java && /[\\/]/.test(java)) {
      const home = /java(?:\.exe)?$/i.test(java) ? dirname(dirname(java)) : java
      env.JAVA_HOME = home
      additions.push(join(home, 'bin'))
    }
    const sdk = item('code-android-sdk')?.path
    if (sdk) {
      env.ANDROID_HOME = sdk
      env.ANDROID_SDK_ROOT = sdk
      additions.push(join(sdk, 'platform-tools'), join(sdk, 'emulator'))
    }
    const flutter = item('code-flutter')?.path
    if (flutter && /[\\/]/.test(flutter)) {
      const root = /flutter(?:\.bat|\.exe)?$/i.test(flutter) ? dirname(dirname(flutter)) : flutter
      env.FLUTTER_ROOT = root
      additions.push(join(root, 'bin'))
    }
    if (!additions.length) return undefined
    const separator = process.platform === 'win32' ? ';' : ':'
    env.PATH = [...additions, process.env.PATH || ''].filter(Boolean).join(separator)
    return env
  }
}

/** 打码后的占位文本，与知识库提示词保持同一套说法。 */
const REDACTED = '[已隐藏凭据]'

const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g
const JWT_VALUE = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g
const AUTH_SCHEME = /\b(Bearer|Basic|Token)\s+[a-z0-9._~+/=-]{8,}/gi
const SECRET_KEY_NAMES = [
  'api[_-]?key', 'apikey', 'access[_-]?key', 'access[_-]?token', 'refresh[_-]?token',
  'auth[_-]?token', 'client[_-]?secret', 'secret', 'password', 'passwd', 'pwd', 'token',
]
const SECRET_ASSIGNMENT = new RegExp(
  `\\b(${SECRET_KEY_NAMES.join('|')})\\b(\\s*[:=]\\s*|"\\s*:\\s*)(["']?)[^\\s"',;}]{6,}`,
  'gi',
)
const SK_VALUE = /\bsk-[A-Za-z0-9_-]{16,}/g

/**
 * 日志回显前的凭据打码：Bearer/Basic 令牌、JWT、sk- 密钥、api_key/password/secret
 * 赋值与私钥块统一替换成占位文本；日志文件本身保持原样，只影响返回给界面的内容。
 */
export function redactLogText (text: string): string {
  return text
    .replace(PRIVATE_KEY_BLOCK, `-----BEGIN PRIVATE KEY-----\n${REDACTED}\n-----END PRIVATE KEY-----`)
    .replace(JWT_VALUE, REDACTED)
    .replace(AUTH_SCHEME, `$1 ${REDACTED}`)
    .replace(SECRET_ASSIGNMENT, (_match: string, key: string, sep: string, quote: string) => `${key}${sep}${quote}${REDACTED}`)
    .replace(SK_VALUE, REDACTED)
}

function parsePort (text: string): number {
  const patterns = [
    /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})/i,
    /(?:listening|running|started|available|serving)\s+(?:on|at)?\s*(?:port\s*)?(\d{2,5})/i,
    /port\s*[:=]\s*(\d{2,5})/i,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (match) {
      const port = Number(match[1])
      if (port > 0 && port < 65_536) return port
    }
  }
  return 0
}

function messageOf (error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 日志写入参数：权限只给当前用户（Windows 的 NTFS 不认 POSIX mode，会忽略这一项）。 */
const LOG_WRITE = { encoding: 'utf8', mode: 0o600 } as const

/** 提前用 0600 建好日志文件；已存在时不改已有权限，失败也不影响运行。 */
async function touchLogFile (path: string): Promise<void> {
  const handle = await open(path, 'a', 0o600).catch(() => null)
  if (handle) await handle.close().catch(() => undefined)
}

/** 命令参数的边界校验：拒绝 NUL，限制长度，避免把任意大段文本塞进 shell 卡片。 */
function assertCommandText (command: string): string {
  if (command.includes('\0')) throw new Error('命令包含 NUL 字符，已拒绝')
  if (command.length > 8000) throw new Error('命令过长（超过 8000 字符），请保存成脚本再用 npm / node 调用')
  return command
}

/** 只比较可执行部分：折叠多余空白，避免同一命令因空格不同被判成自定义命令。 */
function normalizeCommand (command: string): string {
  return command.trim().replace(/\s+/g, ' ')
}

/** 已知命令后面出现 shell 组合、重定向或命令替换时，就不再算「已知脚本」。 */
const SHELL_COMPOSITION = /[;&|<>`$()\n\r]/

/** 读取工程 package.json 的 scripts（只保留字符串值）；没有 package.json 时返回空表。 */
async function readPackageScripts (path: string): Promise<Record<string, string>> {
  const packageJson = await readFile(join(path, 'package.json'), 'utf8')
    .then(text => JSON.parse(text) as { scripts?: Record<string, unknown> })
    .catch(() => null)
  const scripts = packageJson?.scripts
  if (!scripts || typeof scripts !== 'object') return {}
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(scripts)) {
    if (typeof value === 'string') result[name] = value
  }
  return result
}

/** 单次运行的时长校验：缺省 2 小时；显式传入时必须是 1..480 的整数分钟。 */
function runTimeoutMinutes (value: unknown): number {
  if (value === undefined || value === null || value === '') return RUN_TIMEOUT_MINUTES
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new Error(`timeoutMinutes 必须是 1 到 ${RUN_TIMEOUT_MAX_MINUTES} 之间的分钟数`)
  const minutes = Math.floor(parsed)
  if (minutes < 1 || minutes > RUN_TIMEOUT_MAX_MINUTES) {
    throw new Error(`timeoutMinutes 需在 1 到 ${RUN_TIMEOUT_MAX_MINUTES} 分钟之间，当前为 ${parsed}`)
  }
  return minutes
}

const ARTIFACT_SKIP = new Set(['node_modules', '.git', '.cache', '.turbo'])
const ARTIFACT_EXT = /\.(apk|aab|zip|tar|tgz|gz|exe|msi|dmg|appimage|whl|jar|pdf|png|jpe?g|webp|mp4)$/i

async function collectArtifacts (dir: string, depth: number, out: CodeArtifact[]): Promise<void> {
  if (depth > 3 || out.length >= 120) return
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (out.length >= 120) return
    if (ARTIFACT_SKIP.has(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      await collectArtifacts(path, depth + 1, out)
      continue
    }
    if (!entry.isFile() || !ARTIFACT_EXT.test(entry.name)) continue
    try {
      const info = await stat(path)
      out.push({ path, name: entry.name, size: info.size, updatedAt: info.mtime.toISOString(), kind: artifactKind(entry.name) })
    } catch {
      // 文件在扫描时被删除或不可读；跳过，不影响其它产物。
    }
  }
}

function artifactKind (name: string): CodeArtifact['kind'] {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  if (ext === 'apk') return 'apk'
  if (ext === 'aab') return 'aab'
  if (ext === 'zip') return 'zip'
  if (ext === 'tar' || ext === 'tgz' || ext === 'gz') return 'tar'
  if (ext === 'exe' || ext === 'msi' || ext === 'dmg' || ext === 'appimage') return 'exe'
  return 'file'
}

function safeName (name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'project'
}

function quote (value: string): string {
  return shellQuote(value)
}

function textField (value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function stringList (value: unknown): string[] {
  if (Array.isArray(value)) {
    return [...new Set(value.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim().slice(0, 500)] : []))].slice(0, 50)
  }
  if (typeof value === 'string') {
    return stringList(value.split(/\r?\n/).map(line => line.replace(/^\s*[-*]\s*/, '').trim()).filter(Boolean))
  }
  return []
}

function normalizePlanTask (raw: unknown, index: number): CodePlanTask | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const title = textField(row.title, 300) || textField(row.name, 300)
  if (!title) return null
  const id = textField(row.id, 80) || `task-${index + 1}`
  const files = stringList(row.files ?? row.paths).slice(0, 40)
  const description = textField(row.description, 4000)
  const testCommand = textField(row.testCommand, 500)
  const acceptance = textField(row.acceptance, 1000)
  const status = typeof row.status === 'string' && ['pending', 'in_progress', 'blocked'].includes(row.status)
    ? row.status as CodePlanTaskStatus : 'pending'
  return {
    id, title, status,
    ...(description ? { description } : {}),
    ...(files.length ? { files } : {}),
    ...(testCommand ? { testCommand } : {}),
    ...(acceptance ? { acceptance } : {}),
  }
}

function normalizePlanTasks (raw: unknown): CodePlanTask[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const tasks: CodePlanTask[] = []
  raw.slice(0, 200).forEach((item, index) => {
    let task: CodePlanTask | null
    if (typeof item === 'string') task = normalizePlanTask({ title: item }, index)
    else task = normalizePlanTask(item, index)
    if (!task) return
    let id = task.id
    let suffix = 2
    while (seen.has(id)) { id = `${task.id}-${suffix++}` }
    seen.add(id)
    tasks.push({ ...task, id })
  })
  return tasks
}
