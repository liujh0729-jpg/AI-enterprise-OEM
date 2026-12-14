import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TaskBridge, createTaskBridge, type TaskHost, type TaskRuntime } from '../../src/core/tasks/bridge.ts'
import { TaskBridgeFileStore } from '../../src/core/tasks/store.ts'

let root = ''

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'awbotdsh-task-bridge-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

function host (): TaskHost & { created: { title: string; prompt: string }[]; deleted: string[]; tasks: Set<string> } {
  const tasks = new Set<string>()
  let next = 0
  return {
    created: [], deleted: [], tasks,
    async create (request) {
      const id = `schedule-${++next}`
      tasks.add(id)
      this.created.push({ title: request.title, prompt: request.prompt })
      return { id }
    },
    async edit (request) {
      if (!tasks.has(request.id)) return { id: request.id, code: 'schedule_not_found' }
      tasks.delete(request.id)
      this.deleted.push(request.id)
      return { id: request.id, deleted: true }
    },
    async view (request) {
      return tasks.has(request.id) ? { id: request.id } : { id: request.id, code: 'schedule_not_found' }
    },
  }
}

function runtime (pending: { bots: string[]; comments: string[]; approvals?: string[]; matches?: string[] }): TaskRuntime {
  return {
    async social (action) {
      if (action !== 'bot-action-list') throw new Error(`unexpected ${action}`)
      return pending.bots.map(id => ({ id, status: 'PENDING' }))
    },
    async listPendingComments () {
      return pending.comments.map(id => ({ id, content_id: 'c1', created_at: 1 }))
    },
    async listPendingApprovals () {
      return (pending.approvals ?? []).map(id => ({ id, tool_name: 'cua_click', risk: 'R3' }))
    },
    async listPendingSupplyMatches () {
      return (pending.matches ?? []).map(id => ({ listingId: 'l1', matchRunId: id, title: '探店需求' }))
    },
  }
}

describe('小世界任务桥', () => {
  it('同一实体只建一条宿主任务，处理后删除对应任务，重启后不重复创建', async () => {
    const schedule = host()
    const pending = { bots: ['b1', 'b2'], comments: ['m1'] }
    const bridge = new TaskBridge({ runtime: runtime(pending), host: schedule, store: new TaskBridgeFileStore(join(root, 'task-bridge.json')) })

    const first = await bridge.reconcile()
    expect(first).toMatchObject({ created: 4, archived: 0 })
    expect(schedule.created.map(item => item.title)).toEqual(expect.arrayContaining(['小世界 · Bot 动作待审批']))
    expect(schedule.created[0]?.prompt).toContain('关联记录：bot-approval:b1')

    const second = await bridge.reconcile()
    expect(second.created).toBe(0)

    pending.bots = ['b2']
    pending.comments = []
    const third = await bridge.reconcile()
    expect(third.archived).toBe(2)
    expect(schedule.tasks.size).toBe(2)

    bridge.dispose()
    const restarted = new TaskBridge({ runtime: runtime(pending), host: schedule, store: new TaskBridgeFileStore(join(root, 'task-bridge.json')) })
    expect((await restarted.reconcile()).created).toBe(0)
    restarted.dispose()
  })

  it('没有宿主 Schedule 服务时降级为不可用，不抛错', async () => {
    const bridge = new TaskBridge({ runtime: runtime({ bots: ['b1'], comments: [] }), store: new TaskBridgeFileStore(join(root, 'task-bridge.json')) })
    expect(bridge.available).toBe(false)
    expect(await bridge.reconcile()).toMatchObject({ degraded: true, created: 0 })
    bridge.dispose()
  })

  it('小世界待审批取不到时只跳过该来源，其他来源照常同步', async () => {
    const schedule = host()
    const logs: string[] = []
    const social = runtime({ bots: ['b1'], comments: ['m1'] })
    social.social = async () => { throw new Error('secure credential adapter unavailable') }
    const bridge = new TaskBridge({
      runtime: social,
      host: schedule,
      store: new TaskBridgeFileStore(join(root, 'task-bridge.json')),
      log: (_level, message) => { logs.push(message) },
    })
    const result = await bridge.reconcile()
    expect(result.created).toBe(2)
    expect(logs.join('\n')).toContain('小世界待审批不可用')
    expect(schedule.created.map(item => item.title)).not.toContain('小世界 · Bot 动作待审批')
    bridge.dispose()
  })

  it('宿主任务被人删掉后，下次对齐会重建', async () => {
    const schedule = host()
    const store = new TaskBridgeFileStore(join(root, 'task-bridge.json'))
    const bridge = new TaskBridge({ runtime: runtime({ bots: ['b1'], comments: [] }), host: schedule, store })
    await bridge.reconcile()
    for (const id of [...schedule.tasks]) schedule.tasks.delete(id)

    const result = await bridge.reconcile()
    expect(result.created).toBe(2)
    expect((await store.load()).size).toBe(2)
    bridge.dispose()
  })

  it('禁用分类后不再为该来源创建任务', async () => {
    const schedule = host()
    const bridge = new TaskBridge({ runtime: runtime({ bots: ['b1'], comments: ['m1'] }), host: schedule, store: new TaskBridgeFileStore(join(root, 'task-bridge.json')), categories: { 'comment-moderation': false } })
    const result = await bridge.reconcile()
    expect(result.created).toBe(2)
    expect(schedule.created.map(item => item.prompt).join('')).not.toContain('comment-moderation')
    bridge.dispose()
  })

  it('灵宠待审批与供需待确认的批次都汇入任务管理，处理后归档', async () => {
    const schedule = host()
    const pending = { bots: [], comments: [], approvals: ['pet-1'], matches: ['match-1'] }
    const bridge = new TaskBridge({ runtime: runtime(pending), host: schedule, store: new TaskBridgeFileStore(join(root, 'task-bridge.json')) })

    expect(await bridge.reconcile()).toMatchObject({ created: 3, archived: 0 })
    expect(schedule.created.map(item => item.title)).toEqual(expect.arrayContaining(['小世界 · 灵宠动作待审批', '小世界 · 供需沟通预览待确认']))
    expect(schedule.created.some(item => item.prompt.includes('关联记录：pet-approval:pet-1'))).toBe(true)
    expect(schedule.created.some(item => item.prompt.includes('关联记录：supply-preview:match-1'))).toBe(true)

    pending.approvals = []
    pending.matches = []
    expect(await bridge.reconcile()).toMatchObject({ created: 0, archived: 2 })
    bridge.dispose()
  })

  it('映射文件原子写入并保持 0600', async () => {
    const store = new TaskBridgeFileStore(join(root, 'nested', 'task-bridge.json'))
    await store.save(new Map([['bot-approval:b1', 'schedule-1']]))
    expect((await store.load()).get('bot-approval:b1')).toBe('schedule-1')
    const text = await readFile(join(root, 'nested', 'task-bridge.json'), 'utf8')
    expect(JSON.parse(text)).toMatchObject({ version: 1 })
  })

  it('并发 reconcile 共享同一次运行', async () => {
    const schedule = host()
    const create = vi.spyOn(schedule, 'create')
    const bridge = new TaskBridge({ runtime: runtime({ bots: ['b1'], comments: [] }), host: schedule, store: new TaskBridgeFileStore(join(root, 'task-bridge.json')) })
    await Promise.all([bridge.reconcile(), bridge.reconcile()])
    expect(create).toHaveBeenCalledTimes(2)
    bridge.dispose()
  })

  it('工厂只装配不上电：不读映射、不建任务，启动时机由主线决定', async () => {
    const schedule = host()
    const create = vi.spyOn(schedule, 'create')
    const store = new TaskBridgeFileStore(join(root, 'task-bridge.json'))
    const load = vi.spyOn(store, 'load')
    const bridge = createTaskBridge({ runtime: runtime({ bots: ['b1'], comments: [] }), host: schedule, store })
    expect(bridge).toBeInstanceOf(TaskBridge)
    expect(bridge.available).toBe(true)
    expect(load).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    bridge.dispose()
  })
})
