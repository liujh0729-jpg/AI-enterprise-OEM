/**
 * 系统任务桥：把宿主与各插件的执行面（Agent 运行、后台作业、子代理、工作流、目标）
 * 镜像进「我的任务」的「系统任务」页签。
 *
 * 只订阅既有事件，不改内核：
 * - Agent 运行：agent/status（running ⇄ idle）；子代理自身的运行由 subagent/start|end 单独记录。
 * - 后台作业：ctx.jobs.events 的 registered / progress / settled。
 * - 子代理：subagent/start → subagent/end。
 * - 工作流：workflow/start → workflow/phase → workflow/end。
 * - 目标：goal/changed 的 create/resume → pause/block/complete/clear。
 *
 * 每类执行用「类别:编号」作镜像键，状态只随执行前进；用户关掉后不再被系统改写。
 * 关闭系统任务只收起这条记录，不会中断正在执行的作业。
 */
import type { Context } from '@deepseek-ai/cordis'
// 事件契约的声明合并：subagent/start|end、workflow/* 与 goal/changed 由这些包扩展 Events。
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-workflow'
import type {} from '@deepseek-ai/dsh-goal'
import type { JobEvent, JobView } from '@deepseek-ai/dsh-jobs'
import type { TaskBoard, TaskStatus } from './board.ts'

/** 各类执行的展示名与镜像键前缀。 */
const LABELS = {
  agent: 'Agent 运行',
  job: '后台作业',
  subagent: '子代理',
  workflow: '工作流',
  goal: '目标',
} as const

/** 后台作业的 JobView 状态 → 任务板状态。 */
function jobStatusOf(view: JobView): TaskStatus {
  switch (view.status) {
    case 'running':
    case 'stopping':
      return 'running'
    case 'completed':
      return 'done'
    case 'killed':
      return 'canceled'
    case 'failed':
      return 'failed'
  }
}

/** 一次执行的常驻元信息：登记后标题/来源不再变化。 */
type Execution = { title: string; label: string }

/**
 * 订阅执行面事件并镜像到任务板。
 * @param ctx - 宿主上下文，用于订阅事件与读取 jobs 服务。
 * @param board - 共享任务板。
 * @returns 取消全部订阅的函数（插件卸载时调用）。
 */
export function bridgeSystemExecutions(ctx: Context, board: TaskBoard): () => void {
  const disposers: Array<() => unknown> = []
  const executions = new Map<string, Execution>()

  const mirror = (
    key: string,
    status: TaskStatus,
    meta: Execution,
    extra: { detail?: string; progress?: string } = {},
  ): void => {
    executions.set(key, meta)
    board.registerSystem({ key, title: meta.title, sourceLabel: meta.label, status, ...extra })
  }

  // ---- Agent 运行 ----
  // 子代理有独立的 subagent 记录，这里只记顶层会话，避免一位两行。
  const childAgents = new Set<string>()
  disposers.push(ctx.on('subagent/start', (info) => { childAgents.add(info.id) }))
  disposers.push(ctx.on('subagent/end', (info) => { childAgents.delete(info.id) }))
  disposers.push(ctx.on('agent/created', ({ agent }) => {
    if (agent.session.header.origin === 'subagent') childAgents.add(agent.session.id)
  }))
  disposers.push(ctx.on('agent/status', ({ agent, status }) => {
    const id = agent.session.id
    if (childAgents.has(id)) return
    const cwd = agent.session.header.cwd
    const name = cwd ? cwd.slice(Math.max(cwd.lastIndexOf('/'), cwd.lastIndexOf('\\')) + 1) : ''
    const meta: Execution = { title: name || 'Agent 会话', label: LABELS.agent }
    mirror(`agent:${id}`, status === 'running' ? 'running' : 'done', meta)
  }))
  // 插件可能晚于会话加载：先对齐已存在的运行中 Agent，再靠事件跟随变化。
  for (const agent of ctx.get('agents')?.list() ?? []) {
    if (agent.status !== 'running' || agent.session.header.origin === 'subagent') continue
    const cwd = agent.session.header.cwd
    const name = cwd ? cwd.slice(Math.max(cwd.lastIndexOf('/'), cwd.lastIndexOf('\\')) + 1) : ''
    mirror(`agent:${agent.session.id}`, 'running', { title: name || 'Agent 会话', label: LABELS.agent })
  }

  // ---- 后台作业 ----
  const jobs = ctx.get('jobs')
  if (jobs) {
    disposers.push(jobs.events.subscribe({ owners: 'all' }, (event: JobEvent) => {
      if (event.type === 'output') return
      const view = event.job
      mirror(`job:${view.id}`, jobStatusOf(view), { title: view.label || view.kind, label: LABELS.job }, {
        ...(view.progress ? { progress: view.progress } : {}),
        ...(view.detail ? { detail: view.detail } : {}),
      })
    }))
  }

  // ---- 子代理 ----
  disposers.push(ctx.on('subagent/start', (info) => {
    mirror(`subagent:${info.runId}`, 'running', { title: info.provider || '子代理', label: LABELS.subagent })
  }))
  disposers.push(ctx.on('subagent/end', (info) => {
    const status: TaskStatus = info.stopReason === 'completed' ? 'done' : info.stopReason === 'aborted' ? 'canceled' : 'failed'
    mirror(`subagent:${info.runId}`, status, { title: info.provider || '子代理', label: LABELS.subagent }, { detail: info.stopReason })
  }))

  // ---- 工作流 ----
  disposers.push(ctx.on('workflow/start', (info) => {
    mirror(`workflow:${info.id}`, 'running', { title: info.meta.name || '工作流', label: LABELS.workflow })
  }))
  disposers.push(ctx.on('workflow/phase', (info, title) => {
    mirror(`workflow:${info.id}`, 'running', { title: info.meta.name || '工作流', label: LABELS.workflow }, { progress: title })
  }))
  disposers.push(ctx.on('workflow/end', (info, result) => {
    const status: TaskStatus = result.stopReason === 'completed' ? 'done' : result.stopReason === 'cancelled' ? 'canceled' : 'failed'
    mirror(`workflow:${info.id}`, status, { title: info.meta.name || '工作流', label: LABELS.workflow }, {
      ...(result.error ? { detail: result.error } : {}),
    })
  }))

  // ---- 目标（长时持续执行） ----
  disposers.push(ctx.on('goal/changed', ({ change }) => {
    const goal = change.goal
    if (!goal) return
    const key = `goal:${goal.id}`
    const meta: Execution = { title: goal.objective.slice(0, 120) || '目标', label: LABELS.goal }
    const status: TaskStatus =
      goal.phase === 'active' ? 'running'
        : goal.phase === 'paused' ? 'paused'
          : goal.phase === 'blocked' ? 'failed'
            : 'done'
    mirror(key, status, meta, goal.blockedReason ? { detail: goal.blockedReason.message } : {})
  }))

  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // 单个订阅取消失败不影响其余
      }
    }
  }
}
