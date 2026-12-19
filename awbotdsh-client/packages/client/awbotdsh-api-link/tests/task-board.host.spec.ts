/**
 * 我的任务表：本机/平台任务同表、来源标记、状态机（用户关闭优先于迟到的平台回执）与落盘。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { TaskBoard, statusOf } from '../src/tasks/board.ts'

let home = ''
let previousHome: string | undefined
let last: TaskBoard | null = null

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-tasks-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
})

afterAll(async () => {
  await last?.idle()
  // 还原而非删除：同一进程里后续 spec 不能退回真实用户目录。
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
})

beforeEach(async () => {
  // 上一个用例的异步落盘要先结束，Windows 上目录被占用时删除会失败。
  await last?.idle()
  last = null
  await rm(join(home, 'awbotdsh-link'), { recursive: true, force: true })
})

async function fresh(): Promise<TaskBoard> {
  const board = new TaskBoard()
  await board.load()
  last = board
  return board
}

describe('我的任务', () => {
  it('本机任务带来源标记，平台任务按指令编号只保留一条', async () => {
    const board = await fresh()
    const local = board.create({ title: '整理素材' })
    expect(local).toMatchObject({ source: 'local', sourceLabel: '本机', status: 'queued' })
    board.syncPlatform({ commandCode: 'cmd-1', title: '平台指令', hostName: 'PC-1', status: 'queued' })
    board.syncPlatform({ commandCode: 'cmd-1', title: '平台指令', hostName: 'PC-1', status: 'running' })
    const platform = board.list().filter(task => task.source === 'platform')
    expect(platform).toHaveLength(1)
    expect(platform[0]).toMatchObject({ status: 'running', sourceLabel: '平台 · PC-1', commandCode: 'cmd-1' })
  })

  it('用户关掉任务后，迟到的平台回执不能把它改回完成', async () => {
    const board = await fresh()
    const task = board.syncPlatform({ commandCode: 'cmd-2', title: '长任务', hostName: 'PC-1', status: 'running' })
    board.close(task!.id)
    expect(board.get(task!.id)?.status).toBe('canceled')
    board.syncPlatform({ commandCode: 'cmd-2', title: '长任务', hostName: 'PC-1', status: 'done' })
    expect(board.get(task!.id)?.status).toBe('canceled')
  })

  it('更新只接受合法状态，未结束的任务可改标题与说明', async () => {
    const board = await fresh()
    const task = board.create({ title: '初始' })
    board.update(task.id, { status: 'running', title: '改名', detail: '第 1 步' })
    expect(board.get(task.id)).toMatchObject({ status: 'running', title: '改名', detail: '第 1 步' })
    expect(statusOf('bogus')).toBeUndefined()
    const bogus = statusOf('bogus')
    board.update(task.id, bogus === undefined ? {} : { status: bogus })
    expect(board.get(task.id)?.status).toBe('running')
  })

  it('记录落盘后可读回，订阅者收到快照', async () => {
    const board = await fresh()
    const seen: string[] = []
    const off = board.subscribe((tasks) => { seen.push(tasks.map(task => task.title).join(',')) })
    board.create({ title: '持久任务' })
    off()
    await board.idle()
    const reopened = await fresh()
    expect(reopened.list().map(task => task.title)).toContain('持久任务')
    expect(seen.at(-1)).toContain('持久任务')
  })

  it('不存在的任务给出明确错误', async () => {
    const board = await fresh()
    expect(() => board.close('nope')).toThrow('任务不存在或已被删除')
    expect(() => board.update('nope', { title: 'x' })).toThrow('任务不存在或已被删除')
  })

  it('本机/手机任务归个人任务，平台与系统执行归系统任务，分组计数只算未结束', async () => {
    const board = await fresh()
    board.create({ title: '我自己建的' })
    board.create({ title: '发给手机', sourceLabel: '发给手机' })
    board.syncPlatform({ commandCode: 'cmd-9', title: '平台指令', hostName: 'PC-1', status: 'running' })
    board.registerSystem({ key: 'job:1', title: '后台作业', sourceLabel: '后台作业', status: 'running' })
    board.registerSystem({ key: 'job:2', title: '已结束作业', sourceLabel: '后台作业', status: 'done' })
    expect(board.listByGroup('personal').map(task => task.title).sort()).toEqual(['发给手机', '我自己建的'])
    expect(board.listByGroup('system').map(task => task.title).sort()).toEqual(['后台作业', '已结束作业', '平台指令'])
    expect(board.groupCounts()).toEqual({ personal: 2, system: 2 })
  })

  it('平台同步给我的任务可指定为个人任务，状态随同步前进', async () => {
    const board = await fresh()
    board.syncPlatform({ commandCode: 'mytask:42', title: '平台流转任务', hostName: '签约', status: 'queued', group: 'personal' })
    expect(board.list()[0]).toMatchObject({ group: 'personal', source: 'platform', status: 'queued' })
    board.syncPlatform({ commandCode: 'mytask:42', title: '平台流转任务', hostName: '签约', status: 'running', group: 'personal' })
    expect(board.list().filter(task => task.commandCode === 'mytask:42')).toHaveLength(1)
    expect(board.list()[0]?.status).toBe('running')
  })

  it('系统执行登记同键只保留一条，用户关掉后迟到的结果不改写', async () => {
    const board = await fresh()
    const first = board.registerSystem({ key: 'agent:s1', title: 'Agent 会话', sourceLabel: 'Agent 运行', status: 'running' })
    board.registerSystem({ key: 'agent:s1', title: 'Agent 会话', sourceLabel: 'Agent 运行', status: 'running', progress: '写代码' })
    expect(board.list().filter(task => task.commandCode === 'agent:s1')).toHaveLength(1)
    expect(board.list()[0]?.progress).toBe('写代码')
    board.close(first!.id)
    board.registerSystem({ key: 'agent:s1', title: 'Agent 会话', sourceLabel: 'Agent 运行', status: 'done' })
    expect(board.get(first!.id)?.status).toBe('canceled')
  })

  it('trackExecution 包装长执行：执行中可见、完成收口', async () => {
    const board = await fresh()
    const seen: string[] = []
    const off = board.subscribe((tasks) => { seen.push(tasks.find(task => task.commandCode === 'rpa:1')?.status ?? '') })
    const value = await board.trackExecution(
      { key: 'rpa:1', title: '浏览器自动化', sourceLabel: '浏览器自动化' },
      async (_signal, report) => {
        report('运行工作流')
        return 'ok'
      },
    )
    off()
    expect(value).toBe('ok')
    expect(seen).toContain('running')
    expect(board.list().find(task => task.commandCode === 'rpa:1')?.status).toBe('done')
    expect(board.listByGroup('system')).toHaveLength(1)
  })

  it('trackExecution 失败收口为失败并保留原因', async () => {
    const board = await fresh()
    await expect(board.trackExecution(
      { key: 'rpa:2', title: '浏览器自动化', sourceLabel: '浏览器自动化' },
      async () => { throw new Error('工作流超时') },
    )).rejects.toThrow('工作流超时')
    expect(board.list().find(task => task.commandCode === 'rpa:2')).toMatchObject({ status: 'failed', detail: '工作流超时' })
  })

  it('trackExecution 中用户关闭任务会中止执行信号', async () => {
    const board = await fresh()
    let aborted = false
    const running = board.trackExecution(
      { key: 'rpa:3', title: '浏览器自动化', sourceLabel: '浏览器自动化' },
      (signal) => new Promise<string>((resolve) => {
        signal.addEventListener('abort', () => { aborted = true; resolve('aborted') })
      }),
    )
    const row = board.list().find(task => task.commandCode === 'rpa:3')
    board.close(row!.id)
    await running
    expect(aborted).toBe(true)
    expect(board.get(row!.id)?.status).toBe('canceled')
  })
})
