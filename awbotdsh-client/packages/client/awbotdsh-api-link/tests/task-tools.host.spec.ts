/**
 * awbotdsh_mytask 工具：Agent 代用户管理「我的任务」同一张表；
 * 关闭平台任务时经共享动作同时向平台取消。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TaskBoard } from '../src/platform/task-board.ts'
import { taskBoardTools } from '../src/platform/task-tools.ts'

let home = ''
let previousHome: string | undefined

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-task-tools-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
})

afterAll(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  // 任务表持久写可能留句柄，Windows 短暂占用 Temp 目录：重试后仍占用就交给系统清理。
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await rm(home, { recursive: true, force: true })
      return
    } catch {
      await new Promise((resolve) => { setTimeout(resolve, 250) })
    }
  }
})

type Exec = (args: Record<string, unknown>) => Promise<string>

function executor(board = new TaskBoard(), close: (id: string) => void = () => {}): Exec {
  const definition = board === undefined ? null : taskBoardTools(board, close)[0]
  if (!definition) throw new Error('任务工具未定义')
  return (args: Record<string, unknown>) => (definition as unknown as { execute: Exec }).execute(args)
}

describe('awbotdsh_mytask', () => {
  it('create 落进任务表并带 Agent 来源标', async () => {
    const board = new TaskBoard()
    const tool = executor(board)
    const created = JSON.parse(await tool({ action: 'create', title: '整理周报', detail: '本周 xlsx 汇总' })) as Record<string, unknown>
    expect(created).toMatchObject({ title: '整理周报', source: 'local', sourceLabel: '本机 · Agent', status: 'queued' })
    expect(board.list()).toHaveLength(1)
  })

  it('list 返回快照，缺标题的 create 报可操作错误', async () => {
    const tool = executor()
    expect(JSON.parse(await tool({ action: 'create' }))).toMatchObject({ ok: false, error: expect.stringContaining('title') })
    expect(JSON.parse(await tool({ action: 'list' }))).toEqual([])
  })

  it('update 走状态推进，close 调用共享关闭动作', async () => {
    const board = new TaskBoard()
    const closed: string[] = []
    const tool = executor(board, (id: string) => { closed.push(id); board.close(id) })
    const created = JSON.parse(await tool({ action: 'create', title: '回电话' })) as { id: string }
    await tool({ action: 'update', id: created.id, status: 'running' })
    expect(board.get(created.id)?.status).toBe('running')
    await tool({ action: 'close', id: created.id })
    expect(closed).toEqual([created.id])
    expect(board.get(created.id)?.status).toBe('canceled')
    expect(JSON.parse(await tool({ action: 'close', id: 'nope' }))).toMatchObject({ ok: false })
  })
})
