/**
 * 「我的任务」的模型侧工具：Agent 代用户创建、更新、关闭与查看任务。
 * 面板的「新建任务」跳转到新会话，任务由 Agent 经本工具落进同一张表。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { strOf } from '../narrow.js'
import type { TaskBoard, TaskStatus } from './task-board.js'

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

const STATUSES: TaskStatus[] = ['queued', 'running', 'paused', 'done', 'failed', 'canceled']

function escaped(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character).slice(0, 24_000)
}

/**
 * 任务表工具组。
 * @param board - 共享的任务表（与「我的任务」面板同一数据源）。
 * @param closeTask - 关闭任务的动作：平台任务同时向平台取消指令（与面板同源）。
 * @returns 供 ctx.tools.register 的定义列表。
 */
export function taskBoardTools(board: TaskBoard, closeTask: (id: string) => void): ToolDefinition[] {
  return [
    defineTool({
      name: 'awbotdsh_mytask',
      description: 'Manage the user\'s personal task list in AWBotDSH ("My Tasks" panel): add a to-do the user asks to record, update its status or note, close it, and list current rows. Tasks the platform dispatched to this host are mirrored into the same list, so listing shows both origins; closing a platform task also cancels it on the platform. Do not use this tool for background jobs or scheduled automations. 中文：管理用户在「我的任务」里的个人任务：新增要记录的事项、更新状态或说明、关闭、查看列表。平台下发到本主机的任务也在同一列表；关闭平台任务会同时向平台取消该指令。不要用它处理系统后台作业或自动化排程。',
      parameters: {
        action: { type: 'string' as const, enum: ['create', 'list', 'update', 'close'], description: 'Required. create adds a local task; list returns the newest rows with ids; update changes title/detail/status; close finishes a task (platform tasks are cancelled on the platform too).' },
        title: { type: 'string' as const, description: 'Task title. Required for create; optional replacement for update.' },
        detail: { type: 'string' as const, description: 'One-line note or latest result; optional for create/update.' },
        status: { type: 'string' as const, description: 'For update only: queued | running | paused | done | failed. Closing uses action=close, not status.' },
        id: { type: 'string' as const, description: 'Task id from list; required for update/close.' },
      },
      output,
      timeoutMs: 15_000,
      execute: async (args: Record<string, unknown>) => {
        // 让出一拍：任务表变更会同步通知面板订阅者，不在工具调用栈里直接执行。
        await Promise.resolve()
        const action = strOf(args.action)
        if (action === 'list') {
          return escaped(board.list().slice(0, 40).map(task => ({
            id: task.id, title: task.title, source: task.sourceLabel || task.source,
            status: task.status, progress: task.progress, detail: task.detail, updatedAt: task.updatedAt,
          })))
        }
        if (action === 'create') {
          const title = strOf(args.title)
          if (!title) return escaped({ ok: false, error: '创建任务需要 title。' })
          return escaped(board.create({ title, detail: strOf(args.detail), sourceLabel: '本机 · Agent' }))
        }
        const id = strOf(args.id)
        if (!id || !board.get(id)) return escaped({ ok: false, error: '任务不存在或已被删除：先用 action=list 取 id。' })
        if (action === 'close') {
          closeTask(id)
          return escaped({ ok: true, closed: id })
        }
        if (action === 'update') {
          const status = strOf(args.status)
          const patch: { title?: string; detail?: string; status?: TaskStatus } = {}
          if (strOf(args.title)) patch.title = strOf(args.title)
          if (strOf(args.detail)) patch.detail = strOf(args.detail)
          if (status && STATUSES.includes(status as TaskStatus)) patch.status = status as TaskStatus
          return escaped(board.update(id, patch))
        }
        return escaped({ ok: false, error: `不支持的 action：${action}` })
      },
    }),
  ]
}
