/**
 * 平台任务同步：平台状态映射到本地、按平台任务 id 幂等镜像到「个人任务」、本地办结回写平台。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { TaskBoard } from '../src/tasks/board.ts'
import { PlatformTaskSync, PLATFORM_TASK_PREFIX, localStatusOfCenter } from '../src/tasks/platform-sync.ts'

let home = ''
let previousHome: string | undefined
let last: TaskBoard | null = null

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-platform-sync-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
})

afterAll(async () => {
  await last?.idle()
  // 还原而非删除：同进程里后续 spec 不能退回真实用户目录。
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
})

beforeEach(async () => {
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

describe('平台任务同步', () => {
  it('平台中心状态映射到本地状态：EXPIRED 归已关闭，DOING 为执行中', () => {
    expect(localStatusOfCenter('OPEN')).toBe('queued')
    expect(localStatusOfCenter('DOING')).toBe('running')
    expect(localStatusOfCenter('DONE')).toBe('done')
    expect(localStatusOfCenter('CANCELED')).toBe('canceled')
    expect(localStatusOfCenter('EXPIRED')).toBe('canceled')
  })

  it('同步进个人任务页签：同一平台任务只保留一条，状态随平台前进', async () => {
    const board = await fresh()
    let status = 'OPEN'
    const calls: string[] = []
    const sync = new PlatformTaskSync({
      call: async (pathname) => {
        calls.push(pathname)
        return { list: [{ id: 42, title: '签约待确认', status, sourceLabel: '签约', description: 'CT-001' }] }
      },
      board,
      paired: () => true,
      logger: { info: () => undefined, warn: () => undefined },
    })
    await sync.sync()
    expect(board.list()).toHaveLength(1)
    expect(board.list()[0]).toMatchObject({
      group: 'personal', source: 'platform', commandCode: `${PLATFORM_TASK_PREFIX}42`, status: 'queued', title: '签约待确认',
    })
    status = 'DOING'
    await sync.sync()
    expect(board.list()).toHaveLength(1)
    expect(board.list()[0]?.status).toBe('running')
    expect(calls[0]).toContain('/enterprise/my-tasks')
  })

  it('本地办结平台任务时回写平台关闭接口', async () => {
    const board = await fresh()
    const closed: string[] = []
    const sync = new PlatformTaskSync({
      call: async (pathname, init) => {
        if (init?.method === 'POST') closed.push(pathname)
        return { list: [] }
      },
      board,
      paired: () => true,
      logger: { info: () => undefined, warn: () => undefined },
    })
    await sync.report('42', 'done')
    expect(closed).toEqual(['/enterprise/my-tasks/42/close'])
    // 标记失败不替用户关平台任务。
    await sync.report('42', 'failed')
    expect(closed).toHaveLength(1)
  })

  it('未配对时不拉取也不回写', async () => {
    const board = await fresh()
    let called = 0
    const sync = new PlatformTaskSync({
      call: async () => { called += 1; return { list: [] } },
      board,
      paired: () => false,
      logger: { info: () => undefined, warn: () => undefined },
    })
    await sync.sync()
    await sync.report('42', 'done')
    expect(called).toBe(0)
    expect(board.list()).toHaveLength(0)
  })
})
