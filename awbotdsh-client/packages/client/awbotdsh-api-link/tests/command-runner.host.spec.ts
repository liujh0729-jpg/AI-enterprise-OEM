/**
 * 手机指令执行器：编号/正文校验、工作区只能来自登记表、按「来源 + commandId」去重，
 * 会话创建失败与缺服务都回失败结果；成功后任务板与终态回传同时收口。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CommandRunner, COMMAND_TEXT_MAX, type CommandRunnerOptions } from '../src/platform/command-runner.ts'
import { TaskBoard } from '../src/platform/task-board.ts'

type Listener = (...args: unknown[]) => void

/** 一条终态回传。 */
interface ResultCall {
  commandId: string
  status: string
  text: string
  sessionId: string
}

interface Harness {
  runner: CommandRunner
  board: TaskBoard
  /** agents.create 收到的入参。 */
  created: Array<Record<string, unknown>>
  /** 已写入会话的 approval/policy 事件。 */
  appended: unknown[][]
  /** 权限预设调用。 */
  presets: unknown[][]
  results: ResultCall[]
  progress: Array<{ commandId: string; text: string }>
  /** 等到下一条终态回传。 */
  nextResult: () => Promise<ResultCall>
  /** 等到会话建立、事件订阅就绪。 */
  ready: () => Promise<void>
  /** 在已建立的会话上模拟一段文本增量。 */
  stream: (text: string) => void
  /** 在已建立的会话上触发回合结束。 */
  finishTurn: (options: { text?: string; kind?: string }) => void
}

interface HarnessSpec {
  /** 省略时提供可驱动的 Agent 替身；'missing' 表示宿主没有该服务。 */
  agents?: 'missing' | {
    /** 每次 create 都以这个错误失败。 */
    failWith?: Error
    /** 不自发结束回合：只有 cancel 才让会话空下来。 */
    manual?: boolean
  }
  workspaces?: Array<{ id: string; path: string; updatedAt: string }>
  /** 模型选择：默认给一个；null 表示这台电脑还没选模型。 */
  agentOptions?: { provider: string; model: string } | null
}

/** 宿主替身：只提供执行器用到的 ctx.get / ctx.on，事件由用例手动触发。 */
async function harness(spec: HarnessSpec = {}): Promise<Harness> {
  const board = new TaskBoard()
  await board.load()
  last = board
  const listeners = new Map<string, Set<Listener>>()
  const emit = (event: string, ...args: unknown[]): void => {
    for (const listener of listeners.get(event) ?? []) listener(...args)
  }
  const created: Array<Record<string, unknown>> = []
  const appended: unknown[][] = []
  const presets: unknown[][] = []
  let releaseIdle: () => void = () => undefined
  let session: Record<string, unknown> | null = null
  const results: ResultCall[] = []
  const progress: Array<{ commandId: string; text: string }> = []
  const waiting: Array<(call: ResultCall) => void> = []
  const readyWaiting: Array<() => void> = []
  const record = (commandId: string, status: string, text: string, sessionId: string): void => {
    const call: ResultCall = { commandId, status, text, sessionId }
    results.push(call)
    const [resolve] = waiting.splice(0, 1)
    resolve?.(call)
  }
  const agents = spec.agents === 'missing' ? undefined : {
    create: async (options: Record<string, unknown>) => {
      created.push(options)
      const failWith = spec.agents === undefined || spec.agents === 'missing' ? undefined : spec.agents.failWith
      if (failWith) throw failWith
      const gate = new Promise<void>((resolve) => { releaseIdle = resolve })
      const current: Record<string, unknown> = {
        id: String(options.sessionId),
        seq: 0,
        append: (type: unknown, data: unknown) => { appended.push([type, data]) },
      }
      session = current
      const agent: Record<string, unknown> = {
        session: current,
        status: 'running',
        followup: () => {
          // followup 在订阅建立之后才被调用：这一刻起用例可以往会话里推事件。
          for (const notify of readyWaiting.splice(0)) notify()
          if (spec.agents === 'missing' || spec.agents?.manual) return
          emit('agent/assistant-stream', { agent: current, frame: { type: 'chunk', chunk: { type: 'text-delta', text: '已处理完毕' } } })
          emit('session/event', current, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已处理完毕' }] } } })
          emit('session/event', current, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
          releaseIdle()
        },
        whenIdle: async () => {
          await gate
          agent.status = 'idle'
        },
        cancel: () => { releaseIdle() },
      }
      return { agent, sessionId: options.sessionId }
    },
  }
  const services: Record<string, unknown> = {
    ...(agents === undefined ? {} : { agents }),
    permissionPresets: {
      set: (...args: unknown[]) => { presets.push(args) },
    },
    ...(spec.workspaces === undefined ? {} : { workspaceRegistry: { list: () => spec.workspaces } }),
  }
  const ctx = {
    get: (name: string) => services[name],
    on: (event: string, listener: Listener) => {
      const set = listeners.get(event) ?? new Set<Listener>()
      set.add(listener)
      listeners.set(event, set)
      return () => { set.delete(listener) }
    },
  }
  const chosen = spec.agentOptions === undefined ? { provider: 'awbotdsh-platform', model: 'deepseek-test' } : spec.agentOptions
  const options: CommandRunnerOptions = {
    ctx: ctx as never,
    board,
    agentOptions: async () => chosen ?? undefined,
    onProgress: (commandId, text) => { progress.push({ commandId, text }) },
    onResult: record,
  }
  return {
    runner: new CommandRunner(options),
    board,
    created,
    appended,
    presets,
    results,
    progress,
    nextResult: async () => await new Promise<ResultCall>((resolve) => { waiting.push(resolve) }),
    ready: async () => { await new Promise<void>((resolve) => { readyWaiting.push(resolve) }) },
    stream: (text: string) => {
      if (!session) throw new Error('还没有会话')
      emit('agent/assistant-stream', { agent: session, frame: { type: 'chunk', chunk: { type: 'text-delta', text } } })
    },
    finishTurn: ({ text, kind }) => {
      if (!session) throw new Error('还没有会话')
      if (text) {
        emit('agent/assistant-stream', { agent: session, frame: { type: 'chunk', chunk: { type: 'text-delta', text } } })
        emit('session/event', session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
      }
      emit('session/event', session, { type: 'turn/end', data: { reason: { kind: kind ?? 'completed' } } })
      releaseIdle()
    },
  }
}

let home = ''
let previousHome: string | undefined
let last: TaskBoard | null = null

async function removeHome(): Promise<void> {
  // Windows 上台账落盘偶尔还占着目录句柄：短暂重试，不让收尾把测试判失败。
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      await rm(join(home, 'awbotdsh-link'), { recursive: true, force: true })
      return
    } catch {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-command-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
})

afterAll(async () => {
  await last?.idle()
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await removeHome()
})

beforeEach(async () => {
  // 上一个用例的异步落盘要先结束，Windows 上目录被占用时删除会失败。
  await last?.idle()
  last = null
  await removeHome()
})

describe('指令受理校验', () => {
  it('编号格式与正文长度不合就拒收，不落任务', async () => {
    const { runner, board } = await harness()
    expect(() => runner.submit({ peerId: 'phone-1', commandId: 'short', text: '你好' })).toThrow('指令编号格式不正确')
    expect(() => runner.submit({ peerId: 'phone-1', commandId: 'has space!!', text: '你好' })).toThrow('指令编号格式不正确')
    expect(() => runner.submit({ peerId: 'phone-1', commandId: 'command-0001', text: '   ' })).toThrow('指令不能为空')
    expect(() => runner.submit({ peerId: 'phone-1', commandId: 'command-0001', text: 'x'.repeat(COMMAND_TEXT_MAX + 1) }))
      .toThrow(`指令不能超过 ${COMMAND_TEXT_MAX} 字`)
    expect(board.list()).toEqual([])
  })

  it('未知工作区拒绝受理，不落任务', async () => {
    const { runner, board } = await harness({ workspaces: [{ id: 'ws-1', path: 'C:/work/a', updatedAt: '2026-12-01T00:00:00.000Z' }] })
    expect(() => runner.submit({ peerId: 'phone-1', commandId: 'command-0001', text: '汇总报表', workspaceId: 'ws-2' }))
      .toThrow('工作区不存在：ws-2')
    expect(board.list()).toEqual([])
  })

  it('宿主没有 Agent 服务时明确回失败，不静默', async () => {
    const { runner } = await harness({ agents: 'missing' })
    expect(() => runner.submit({ peerId: 'phone-1', commandId: 'command-0001', text: '汇总报表' }))
      .toThrow('当前 DSH 没有可用的 Agent 服务')
  })
})

describe('在电脑工作区执行', () => {
  it('指定工作区作为 cwd，回合结束后任务板与终态都收口为 done', async () => {
    const { runner, board, created, appended, presets, nextResult } = await harness({
      workspaces: [{ id: 'ws-1', path: 'C:/work/a', updatedAt: '2026-12-01T00:00:00.000Z' }],
    })
    const accepted = runner.submit({ peerId: 'phone-1', commandId: 'command-0001', text: '把本周报表汇总成一张总表', workspaceId: 'ws-1' })
    expect(accepted.taskId).toBeTruthy()
    const result = await nextResult()
    expect(result).toMatchObject({ commandId: 'command-0001', status: 'done', text: '已处理完毕' })
    expect(created[0]).toMatchObject({ meta: { cwd: 'C:/work/a' } })
    expect(result.sessionId).toBe(String(created[0]?.sessionId))
    // 无人值守：权限预设 workspace-write，审批一律 never。
    expect(presets[0]?.[1]).toBe('workspace-write')
    expect(appended[0]).toEqual(['approval/policy', { policy: 'never' }])
    expect(board.get(accepted.taskId)).toMatchObject({
      title: '把本周报表汇总成一张总表',
      status: 'done',
      sourceLabel: '手机',
      detail: '已处理完毕',
    })
    expect(runner.status('phone-1', 'command-0001')).toMatchObject({
      status: 'done',
      result: '已处理完毕',
      taskId: accepted.taskId,
      sessionId: result.sessionId,
    })
  })

  it('没带 workspaceId 时用最近更新的工作区', async () => {
    const { runner, created, nextResult } = await harness({
      workspaces: [
        { id: 'ws-1', path: 'C:/work/old', updatedAt: '2026-11-01T00:00:00.000Z' },
        { id: 'ws-2', path: 'C:/work/new', updatedAt: '2026-12-01T00:00:00.000Z' },
      ],
    })
    runner.submit({ peerId: 'phone-1', commandId: 'command-0002', text: '看看最近的会话' })
    await nextResult()
    expect(created[0]).toMatchObject({ meta: { cwd: 'C:/work/new' } })
  })

  it('一个工作区都没有时按无 cwd 执行', async () => {
    const { runner, created, nextResult } = await harness()
    runner.submit({ peerId: 'phone-1', commandId: 'command-0003', text: '你好' })
    await nextResult()
    expect(created[0]).not.toHaveProperty('meta')
  })

  it('会话创建失败时回 failed，任务板同步失败原因', async () => {
    const { runner, board, nextResult } = await harness({
      agents: { failWith: new Error('没有可用的模型授权') },
      workspaces: [{ id: 'ws-1', path: 'C:/work/a', updatedAt: '2026-12-01T00:00:00.000Z' }],
    })
    const accepted = runner.submit({ peerId: 'phone-1', commandId: 'command-0004', text: '你好', workspaceId: 'ws-1' })
    const result = await nextResult()
    expect(result).toMatchObject({ commandId: 'command-0004', status: 'failed', text: '没有可用的模型授权' })
    expect(board.get(accepted.taskId)).toMatchObject({ status: 'failed', detail: '没有可用的模型授权' })
  })

  it('取消执行中的指令，终态是 canceled', async () => {
    const { runner, board, nextResult, ready } = await harness({ agents: { manual: true } })
    const accepted = runner.submit({ peerId: 'phone-1', commandId: 'command-0005', text: '长任务' })
    await ready()
    expect(runner.cancel('phone-1', 'command-0005')).toBe(true)
    const result = await nextResult()
    expect(result).toMatchObject({ commandId: 'command-0005', status: 'canceled' })
    expect(board.get(accepted.taskId)?.status).toBe('canceled')
    // 已经结束的指令不再接受取消
    expect(runner.cancel('phone-1', 'command-0005')).toBe(false)
  })

  it('进度按条回传，单条不超过 200 字', async () => {
    const { runner, progress, nextResult, ready, stream, finishTurn } = await harness({ agents: { manual: true } })
    runner.submit({ peerId: 'phone-1', commandId: 'command-0006', text: '长任务' })
    await ready()
    stream('进度'.repeat(150))
    finishTurn({})
    await nextResult()
    expect(progress).toHaveLength(1)
    expect(progress[0]?.text).toHaveLength(200)
  })
})

describe('按来源去重', () => {
  it('同一来源的同一编号只执行一次，重投沿用原任务并补发结果', async () => {
    const { runner, board, created, results, nextResult } = await harness()
    const first = runner.submit({ peerId: 'phone-1', commandId: 'command-0007', text: '汇总报表' })
    const settled = await nextResult()
    const again = runner.submit({ peerId: 'phone-1', commandId: 'command-0007', text: '汇总报表' })
    expect(again.taskId).toBe(first.taskId)
    expect(created).toHaveLength(1)
    expect(board.list()).toHaveLength(1)
    expect(results).toHaveLength(2)
    expect(results[1]).toEqual(settled)
  })

  it('不同来源的同一编号各执行一次', async () => {
    const { runner, board, created, nextResult } = await harness()
    runner.submit({ peerId: 'phone-1', commandId: 'command-0008', text: '汇总报表' })
    await nextResult()
    runner.submit({ peerId: 'phone-2', commandId: 'command-0008', text: '汇总报表' })
    await nextResult()
    expect(created).toHaveLength(2)
    expect(board.list()).toHaveLength(2)
  })

  it('未知编号的状态查询返回 null', async () => {
    const { runner } = await harness()
    expect(runner.status('phone-1', 'command-9999')).toBeNull()
  })
})

describe('指令台账持久化', () => {
  it('重启后认得已完成指令，重复投递沿用原任务不重跑', async () => {
    const first = await harness()
    const accepted = first.runner.submit({ peerId: 'phone-1', commandId: 'command-restart-0001', text: '打开小红书' })
    await first.ready()
    first.finishTurn({ text: '已打开小红书', kind: 'completed' })
    await first.nextResult()
    await first.runner.idle()

    const second = await harness()
    expect(second.runner.status('phone-1', 'command-restart-0001')).toMatchObject({
      status: 'done', result: '已打开小红书', taskId: accepted.taskId,
    })
    const again = second.runner.submit({ peerId: 'phone-1', commandId: 'command-restart-0001', text: '打开小红书' })
    expect(again.taskId).toBe(accepted.taskId)
    expect(second.created).toHaveLength(0)
    await second.runner.idle()
  })

  it('建 Agent 时带上电脑当前的模型选择', async () => {
    const { runner, created, nextResult } = await harness()
    const accepted = runner.submit({ peerId: 'phone-1', commandId: 'cmd-model-1', text: '你好' })
    const result = await nextResult()
    expect(result.status).toBe('done')
    expect(created[0]?.agentOptions).toEqual({ provider: 'awbotdsh-platform', model: 'deepseek-test' })
    expect(accepted.taskId).toBeTruthy()
  })

  it('电脑没有模型选择时给出可执行的失败原因', async () => {
    const { runner, created, nextResult } = await harness({ agentOptions: null })
    runner.submit({ peerId: 'phone-1', commandId: 'cmd-model-2', text: '你好' })
    const result = await nextResult()
    expect(result.status).toBe('failed')
    expect(result.text).toContain('模型选择')
    expect(created).toEqual([])
  })

  it('重启时未完成的指令按中断收口，不假装还在执行', async () => {
    const first = await harness({ agents: { manual: true } })
    const accepted = first.runner.submit({ peerId: 'phone-1', commandId: 'command-restart-0002', text: '长任务' })
    await first.ready()
    await first.runner.idle()

    const second = await harness()
    expect(second.runner.status('phone-1', 'command-restart-0002')).toMatchObject({
      status: 'failed', result: '主机重启，指令已中断',
    })
    expect(second.board.get(accepted.taskId)?.status).toBe('failed')
    await second.runner.idle()

    first.runner.dispose()
    await first.runner.idle()
  })
})
