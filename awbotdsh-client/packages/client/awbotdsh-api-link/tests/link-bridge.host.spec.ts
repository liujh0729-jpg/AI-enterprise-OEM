/**
 * 手机消息桥：入站 RPC `awbot.message.send` 落进与 /direct/send 相同的收件箱，
 * 出站消息同时以 `awbot.message` 事件推给已连接的手机，`awbot.settings.get` 下发本机配置；
 * 桥接面缺失时既有 HTTP 帧路径照旧（登记/解绑、没连接时不出事件）。
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DirectLink } from '../src/platform/direct-link.ts'
import {
  PHONE_COMMAND_CANCEL_RPC,
  PHONE_COMMAND_PROGRESS_TOPIC,
  PHONE_COMMAND_RESULT_TOPIC,
  PHONE_COMMAND_STATUS_RPC,
  PHONE_COMMAND_SUBMIT_RPC,
  PHONE_MESSAGE_ACK_RPC,
  PHONE_MESSAGE_PULL_RPC,
  PHONE_MESSAGE_RPC,
  PHONE_MESSAGE_TEXT_MAX,
  PHONE_MESSAGE_TOPIC,
  PHONE_SETTINGS_RPC,
  PHONE_TASK_PROGRESS_RPC,
  PHONE_TASK_RESULT_RPC,
  PHONE_WORKSPACE_LIST_RPC,
  PhoneMessageBridge,
  type RemoteExtensionControl,
} from '../src/platform/link-bridge.ts'

let homes: string[] = []
let home = ''
let previousHome: string | undefined

beforeAll(() => {
  previousHome = process.env.DSH_HOME
})

afterAll(async () => {
  // 还原而非删除：同一进程里后续 spec 不能退回真实用户目录。
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  // 每个用例一台独立的 DSH_HOME，收尾时再统一清掉：与直连台账的异步写入错开。
  const pending = homes
  homes = []
  await Promise.all(pending.map(async (directory) => {
    try {
      await rm(directory, { recursive: true, force: true })
    } catch (error) {
      // Windows 上台账写入有时仍占着句柄，临时目录留给操作系统回收即可。
      void error
    }
  }))
})

/** 一份已配对的设备台账：免去每个用例都跑一次 X25519 配对。 */
const PEERS = {
  peers: [
    { id: 'phone-1', name: '小米手机', platform: 'android', publicKey: 'pk-1', tokenHash: 'hash-1', pairedAt: '2026-12-01T00:00:00.000Z', lastSeenAt: '', outbox: [], inbox: [], signalsIn: [], signalsOut: [] },
    { id: 'phone-2', name: '另一台手机', platform: 'android', publicKey: 'pk-2', tokenHash: 'hash-2', pairedAt: '2026-12-01T00:00:00.000Z', lastSeenAt: '', outbox: [], inbox: [], signalsIn: [], signalsOut: [] },
  ],
}

let link: DirectLink | null = null

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-link-bridge-'))
  homes.push(home)
  process.env.DSH_HOME = home
  await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
  await writeFile(join(home, 'awbotdsh-link', 'direct-peers.json'), JSON.stringify(PEERS), 'utf8')
  link = new DirectLink({ name: () => '测试主机' })
  await link.start()
})

afterEach(async () => {
  await link?.stop()
  link = null
})

/** Remote 控件替身：记下注册的方法名与解绑次数，出站事件收进队列。 */
function fakeControl(): {
  control: RemoteExtensionControl
  handlers: Map<string, (params: unknown) => Promise<unknown>>
  events: Array<{ topic: string; payload: unknown }>
  dispose: ReturnType<typeof vi.fn>
} {
  const handlers = new Map<string, (params: unknown) => Promise<unknown>>()
  const events: Array<{ topic: string; payload: unknown }> = []
  const dispose = vi.fn()
  const control: RemoteExtensionControl = {
    registerHostRpc: (name, handler) => {
      handlers.set(name, handler)
      return () => {
        dispose()
        handlers.delete(name)
      }
    },
    emitHostEvent: (topic, payload) => {
      events.push({ topic, payload })
      return 1
    },
  }
  return { control, handlers, events, dispose }
}

/** 只带一台手机的台账：用来覆盖「唯一已配对手机」的归属规则。 */
function singlePeerBook(): Pick<DirectLink, 'acceptMessage' | 'list'> {
  return {
    acceptMessage: vi.fn((peerId: string, text: string) => ({ id: `m-${peerId}`, at: '2026-12-01T00:00:00.000Z', text })),
    list: () => [{ id: 'phone-1', name: '小米手机', platform: 'android', deviceCode: '', clientVersion: '', capabilities: [], pairedAt: '', lastSeenAt: '', online: true, outbox: 0, inbox: 0 }],
  }
}

describe('入站 awbot.message.send', () => {
  it('注册十个 awbot.* 方法，插件停用时逐个解绑', () => {
    const { control, handlers, dispose } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control })
    bridge.start()
    bridge.start()
    expect([...handlers.keys()]).toEqual([
      PHONE_MESSAGE_RPC,
      PHONE_TASK_RESULT_RPC,
      PHONE_SETTINGS_RPC,
      PHONE_TASK_PROGRESS_RPC,
      PHONE_COMMAND_SUBMIT_RPC,
      PHONE_COMMAND_CANCEL_RPC,
      PHONE_COMMAND_STATUS_RPC,
      PHONE_MESSAGE_PULL_RPC,
      PHONE_MESSAGE_ACK_RPC,
      PHONE_WORKSPACE_LIST_RPC,
    ])
    bridge.stop()
    expect(dispose).toHaveBeenCalledTimes(10)
    expect([...handlers.keys()]).toEqual([])
    // 重复 stop 不再解绑第二次
    bridge.stop()
    expect(dispose).toHaveBeenCalledTimes(10)
  })

  it('手机发来的消息落进该手机的收件箱（与 /direct/send 同一条）', async () => {
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control })
    bridge.start()
    const result = await handlers.get(PHONE_MESSAGE_RPC)!({ text: '  帮我看看报表  ', peerId: 'phone-1' })
    expect(result).toMatchObject({ text: '帮我看看报表' })
    expect(link!.messages('phone-1').map(message => message.text)).toEqual(['帮我看看报表'])
    expect(link!.messages('phone-2')).toEqual([])
  })

  it('空消息与超长消息被拒收，收件箱保持原样', async () => {
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control })
    bridge.start()
    const receive = handlers.get(PHONE_MESSAGE_RPC)!
    await expect(receive({ text: '   ', peerId: 'phone-1' })).rejects.toThrow('消息不能为空')
    await expect(receive({ text: 'x'.repeat(PHONE_MESSAGE_TEXT_MAX + 1), peerId: 'phone-1' })).rejects.toThrow(`消息不能超过 ${PHONE_MESSAGE_TEXT_MAX} 字`)
    await expect(receive(undefined)).rejects.toThrow('消息不能为空')
    expect(link!.messages('phone-1')).toEqual([])
  })

  it('多台手机且没带 peerId 时拒绝猜测来源', async () => {
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control })
    bridge.start()
    await expect(handlers.get(PHONE_MESSAGE_RPC)!({ text: '你好' })).rejects.toThrow('无法确定消息来源的手机')
    // 带上 peerId 就能归属
    const result = await handlers.get(PHONE_MESSAGE_RPC)!({ text: '你好', peerId: 'phone-2' })
    expect(result).toMatchObject({ text: '你好' })
    expect(link!.messages('phone-2').map(message => message.text)).toEqual(['你好'])
    await expect(handlers.get(PHONE_MESSAGE_RPC)!({ text: '你好', peerId: 'phone-9' })).rejects.toThrow('手机未配对或已解除')
  })

  it('只有一台已配对手机时按它归属', async () => {
    const book = singlePeerBook()
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: book, control: () => control })
    bridge.start()
    await expect(handlers.get(PHONE_MESSAGE_RPC)!({ text: '你好' })).resolves.toMatchObject({ id: 'm-phone-1' })
    expect(book.acceptMessage).toHaveBeenCalledWith('phone-1', '你好')
  })

  it('awbot.task.result：失败结果在主机日志留痕，其余静默确认', async () => {
    const warn = vi.fn<(message: string) => void>()
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, warn })
    bridge.start()
    const report = handlers.get(PHONE_TASK_RESULT_RPC)!
    await expect(report({ taskId: 't-1', status: 'failed', text: '引擎未运行' })).resolves.toEqual({ ok: true })
    expect(warn).toHaveBeenCalledWith('手机任务执行失败（t-1）：引擎未运行')
    await expect(report({ taskId: 't-2', status: 'done' })).resolves.toEqual({ ok: true })
    await expect(report({ status: 'canceled' })).resolves.toEqual({ ok: true })
    expect(warn).toHaveBeenCalledTimes(1)
    await expect(report({ status: 'weird' })).rejects.toThrow('任务结果状态无效')
  })

  it('Remote 控件还没有注册面时只记日志，不抛给调用方', () => {
    const warn = vi.fn<(message: string) => void>()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => undefined, warn })
    expect(() => { bridge.start() }).not.toThrow()
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('设置下发 awbot.settings.get', () => {
  const grant = { baseUrl: 'https://gw.example/v1', protocol: 'openai', apiKey: 'lk_test_key', model: 'gpt-test' }

  it('只下发 AIPDD Key，模型授权不传给手机', async () => {
    const info = vi.fn<(message: string) => void>()
    const warn = vi.fn<(message: string) => void>()
    const readSettings = vi.fn(async () => ({ aipddApiKey: ' sk-raw-key ', model: grant }))
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, readSettings, info, warn })
    bridge.start()
    await expect(handlers.get(PHONE_SETTINGS_RPC)!({})).resolves.toEqual({ ok: true, aipddApiKey: 'sk-raw-key' })
    expect(readSettings).toHaveBeenCalledTimes(1)
    expect(warn).not.toHaveBeenCalled()
    expect(info.mock.calls.map(call => call[0])).toContainEqual(
      '下发本机配置给手机：AIPDD Key 已配置',
    )
  })

  it('空 Key 与无效授权都省略，只回 { ok: true }', async () => {
    const info = vi.fn<(message: string) => void>()
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({
      link: link!,
      control: () => control,
      readSettings: async () => ({ aipddApiKey: '   ', model: { baseUrl: '', protocol: '', apiKey: '', model: 'gpt-test' } }),
      info,
    })
    bridge.start()
    await expect(handlers.get(PHONE_SETTINGS_RPC)!({})).resolves.toEqual({ ok: true })
    expect(info.mock.calls.map(call => call[0])).toContainEqual(
      '下发本机配置给手机：AIPDD Key 未配置',
    )
  })

  it('没有读取面时也只回 { ok: true }', async () => {
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control })
    bridge.start()
    await expect(handlers.get(PHONE_SETTINGS_RPC)!({})).resolves.toEqual({ ok: true })
  })

  it('读取失败回 { ok: true } 并记 warn，不抛给手机', async () => {
    const warn = vi.fn<(message: string) => void>()
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({
      link: link!,
      control: () => control,
      readSettings: async () => { throw new Error('凭据服务不可用') },
      warn,
    })
    bridge.start()
    await expect(handlers.get(PHONE_SETTINGS_RPC)!({})).resolves.toEqual({ ok: true })
    expect(warn).toHaveBeenCalledWith('下发本机配置给手机失败：凭据服务不可用')
  })
})

describe('远程调用日志', () => {
  it('成功时 info 记完成与耗时', async () => {
    const info = vi.fn<(message: string) => void>()
    const warn = vi.fn<(message: string) => void>()
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, info, warn })
    bridge.start()
    await handlers.get(PHONE_MESSAGE_RPC)!({ text: '你好', peerId: 'phone-1' })
    expect(info.mock.calls.map(call => call[0])).toContainEqual(
      expect.stringMatching(/^远程调用 awbot\.message\.send 完成 \d+ms$/),
    )
    expect(warn).not.toHaveBeenCalled()
  })

  it('失败时 warn 记失败与原因，错误照原样抛回手机', async () => {
    const info = vi.fn<(message: string) => void>()
    const warn = vi.fn<(message: string) => void>()
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, info, warn })
    bridge.start()
    // 注册成功的说明行不算这次远程调用：清掉后再看失败路径有没有误记成功。
    info.mockClear()
    await expect(handlers.get(PHONE_MESSAGE_RPC)!({ text: '  ', peerId: 'phone-1' })).rejects.toThrow('消息不能为空')
    expect(warn.mock.calls.map(call => call[0])).toContainEqual(
      expect.stringMatching(/^远程调用 awbot\.message\.send 失败 \d+ms：消息不能为空$/),
    )
    expect(info).not.toHaveBeenCalled()
  })
})

describe('出站 awbot.message 事件', () => {
  it('下发消息时把 {id, at, text} 推给已连接的手机', () => {
    const { control, events } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control })
    const message = link!.enqueue('phone-1', '电脑你好')
    bridge.publish(message)
    expect(events).toEqual([{ topic: PHONE_MESSAGE_TOPIC, payload: { id: message.id, at: message.at, text: '电脑你好' } }])
  })

  it('推送成功后在主机日志留一行（id、字数与连接数）', () => {
    const info = vi.fn<(message: string) => void>()
    const { control } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, info })
    const message = link!.enqueue('phone-1', '电脑你好')
    bridge.publish(message)
    expect(info).toHaveBeenCalledWith(`推送消息给已连接手机：${message.id}（4 字，连接 1 台）`)
  })

  it('没有连接时留在 outbox 等拉取，并记一条 warn', () => {
    const warn = vi.fn<(message: string) => void>()
    const control = { emitHostEvent: () => 0 }
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, warn })
    const message = link!.enqueue('phone-1', '电脑你好')
    bridge.publish(message)
    expect(warn).toHaveBeenCalledWith(`手机消息推送：当前没有已连接的手机，${message.id} 留在 outbox 等手机拉取`)
    expect(link!.list().find(peer => peer.id === 'phone-1')?.outbox).toBe(1)
  })

  it('没有 Remote 控件时照旧只进 outbox', () => {
    const bridge = new PhoneMessageBridge({ link: link!, control: () => undefined })
    const message = link!.enqueue('phone-1', '电脑你好')
    expect(() => { bridge.publish(message) }).not.toThrow()
    expect(link!.list().find(peer => peer.id === 'phone-1')?.outbox).toBe(1)
  })

  it('推送失败只记日志，消息仍在 outbox', () => {
    const warn = vi.fn<(message: string) => void>()
    const control = {
      emitHostEvent: () => { throw new Error('channel closed') },
    }
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, warn })
    const message = link!.enqueue('phone-1', '电脑你好')
    expect(() => { bridge.publish(message) }).not.toThrow()
    expect(warn).toHaveBeenCalledWith('手机消息推送失败：channel closed')
    expect(link!.list().find(peer => peer.id === 'phone-1')?.outbox).toBe(1)
  })
})

describe('手机 → 电脑指令', () => {
  /** 执行端替身：记住受理与取消的入参，状态按脚本返回。 */
  function fakeCommand() {
    const submit = vi.fn((_request: { peerId: string; commandId: string; text: string; workspaceId?: string }) => ({ taskId: 'task-1', sessionId: 'session-9' }))
    const cancel = vi.fn((_peerId: string, _commandId: string) => true)
    const status = vi.fn((_peerId: string, _commandId: string): {
      status: 'running'
      progress: string
      taskId: string
      sessionId: string
    } | null => ({ status: 'running' as const, progress: '正在执行', taskId: 'task-1', sessionId: 'session-9' }))
    return { command: { submit, cancel, status }, submit, cancel, status }
  }

  it('awbot.command.submit 交给执行端，回任务与会话编号', async () => {
    const { command, submit } = fakeCommand()
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, command })
    bridge.start()
    await expect(handlers.get(PHONE_COMMAND_SUBMIT_RPC)!({
      commandId: 'command-0001', text: '把报表汇总', workspaceId: 'ws-1', peerId: 'phone-1',
    })).resolves.toEqual({ ok: true, taskId: 'task-1', sessionId: 'session-9' })
    expect(submit).toHaveBeenCalledWith({ peerId: 'phone-1', commandId: 'command-0001', text: '把报表汇总', workspaceId: 'ws-1' })
  })

  it('没带工作区时只传来源与正文', async () => {
    const { command, submit } = fakeCommand()
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, command })
    bridge.start()
    await handlers.get(PHONE_COMMAND_SUBMIT_RPC)!({ commandId: 'command-0002', text: '你好', peerId: 'phone-2' })
    expect(submit).toHaveBeenCalledWith({ peerId: 'phone-2', commandId: 'command-0002', text: '你好' })
  })

  it('执行端的拒绝原因原样回给手机，多台手机没带来源时拒绝猜测', async () => {
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({
      link: link!,
      control: () => control,
      command: { submit: () => { throw new Error('工作区不存在：ws-2') }, cancel: () => true, status: () => null },
    })
    bridge.start()
    const submit = handlers.get(PHONE_COMMAND_SUBMIT_RPC)!
    await expect(submit({ commandId: 'command-0003', text: '你好', workspaceId: 'ws-2', peerId: 'phone-1' })).rejects.toThrow('工作区不存在：ws-2')
    await expect(submit({ commandId: 'command-0003', text: '你好' })).rejects.toThrow('无法确定消息来源的手机')
  })

  it('awbot.command.cancel 交给执行端；已结束的只记日志', async () => {
    const warn = vi.fn<(message: string) => void>()
    const { command, cancel } = fakeCommand()
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, command, warn })
    bridge.start()
    const stop = handlers.get(PHONE_COMMAND_CANCEL_RPC)!
    await expect(stop({ commandId: 'command-0004', peerId: 'phone-1' })).resolves.toEqual({ ok: true })
    expect(cancel).toHaveBeenCalledWith('phone-1', 'command-0004')
    cancel.mockReturnValue(false)
    await expect(stop({ commandId: 'command-0005', peerId: 'phone-1' })).resolves.toEqual({ ok: true })
    expect(warn).toHaveBeenCalledWith('手机指令取消：command-0005 不存在或已结束')
    await expect(stop({ peerId: 'phone-1' })).rejects.toThrow('缺少指令编号')
  })

  it('awbot.command.status 回同一份快照，未知指令明确报错', async () => {
    const { command, status } = fakeCommand()
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, command })
    bridge.start()
    const read = handlers.get(PHONE_COMMAND_STATUS_RPC)!
    await expect(read({ commandId: 'command-0007', peerId: 'phone-1' })).resolves.toEqual({
      ok: true, status: 'running', progress: '正在执行', taskId: 'task-1', sessionId: 'session-9',
    })
    expect(status).toHaveBeenCalledWith('phone-1', 'command-0007')
    status.mockReturnValueOnce(null)
    await expect(read({ commandId: 'command-0008', peerId: 'phone-1' })).rejects.toThrow('指令不存在或已过期')
    await expect(read({ peerId: 'phone-1' })).rejects.toThrow('缺少指令编号')
  })

  it('没有执行端时两个方法都明确报未接入', async () => {
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control })
    bridge.start()
    await expect(handlers.get(PHONE_COMMAND_SUBMIT_RPC)!({ commandId: 'command-0006', text: '你好', peerId: 'phone-1' }))
      .rejects.toThrow('本机未接入手机指令执行')
    await expect(handlers.get(PHONE_COMMAND_CANCEL_RPC)!({ commandId: 'command-0006', peerId: 'phone-1' }))
      .rejects.toThrow('本机未接入手机指令执行')
  })

  it('进度与终态以 awbot.command.* 事件推给已连接的手机', () => {
    const info = vi.fn<(message: string) => void>()
    const warn = vi.fn<(message: string) => void>()
    const { control, events } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, info, warn })
    bridge.publishCommandProgress('command-0007', '正在读取报表')
    expect(events[0]).toEqual({ topic: PHONE_COMMAND_PROGRESS_TOPIC, payload: { commandId: 'command-0007', text: '正在读取报表' } })
    bridge.publishCommandResult('command-0007', 'done', '已汇总 12 份', 'session-9')
    expect(events[1]).toEqual({
      topic: PHONE_COMMAND_RESULT_TOPIC,
      payload: { commandId: 'command-0007', status: 'done', text: '已汇总 12 份', sessionId: 'session-9' },
    })
    expect(info).toHaveBeenCalledWith('推送指令结果给已连接手机：command-0007 done（连接 1 台）')
    expect(warn).not.toHaveBeenCalled()
    // 没有连接时结果留一行日志，进度不刷屏
    const offline = new PhoneMessageBridge({ link: link!, control: () => ({ emitHostEvent: () => 0 }), warn })
    offline.publishCommandProgress('command-0008', '进行中')
    offline.publishCommandResult('command-0008', 'failed', '模型不可用', '')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith('指令结果推送：当前没有已连接的手机，command-0008 结果留在直连状态查询里')
  })

  it('推送失败只记日志', () => {
    const warn = vi.fn<(message: string) => void>()
    const bridge = new PhoneMessageBridge({
      link: link!,
      control: () => ({ emitHostEvent: () => { throw new Error('channel closed') } }),
      warn,
    })
    expect(() => { bridge.publishCommandProgress('command-0009', '进度') }).not.toThrow()
    expect(() => { bridge.publishCommandResult('command-0009', 'done', '结果', '') }).not.toThrow()
    expect(warn).toHaveBeenCalledWith('指令进度推送失败：channel closed')
    expect(warn).toHaveBeenCalledWith('指令结果推送失败：channel closed')
  })
})

describe('outbox 兜底', () => {
  it('pull 只读不清空，ack 之后才清', async () => {
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({
      link: link!,
      control: () => control,
      outbox: {
        pull: (peerId, limit) => link!.pullOutbox(peerId, limit),
        ack: (peerId, ids) => link!.ackOutbox(peerId, ids),
      },
    })
    bridge.start()
    const first = link!.enqueue('phone-1', '第一条')
    const second = link!.enqueue('phone-1', '第二条')
    const pulled = await handlers.get(PHONE_MESSAGE_PULL_RPC)!({ peerId: 'phone-1' })
    expect(pulled).toEqual({ ok: true, messages: [{ id: first.id, at: first.at, text: '第一条' }, { id: second.id, at: second.at, text: '第二条' }] })
    // 拉取不清空
    expect(link!.list().find(peer => peer.id === 'phone-1')?.outbox).toBe(2)
    await expect(handlers.get(PHONE_MESSAGE_ACK_RPC)!({ peerId: 'phone-1', ids: [first.id] })).resolves.toEqual({ ok: true, acked: 1 })
    expect(link!.pullOutbox('phone-1').map(message => message.text)).toEqual(['第二条'])
  })

  it('limit 只回最近的若干条', async () => {
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({
      link: link!,
      control: () => control,
      outbox: { pull: (peerId, limit) => link!.pullOutbox(peerId, limit), ack: (peerId, ids) => link!.ackOutbox(peerId, ids) },
    })
    bridge.start()
    for (const text of ['一', '二', '三']) link!.enqueue('phone-1', text)
    const pulled = await handlers.get(PHONE_MESSAGE_PULL_RPC)!({ peerId: 'phone-1', limit: 2 }) as { messages: Array<{ text: string }> }
    expect(pulled.messages.map(message => message.text)).toEqual(['二', '三'])
  })

  it('ack 需要至少一条编号；没有队列时明确报未接入', async () => {
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({
      link: link!,
      control: () => control,
      outbox: { pull: (peerId, limit) => link!.pullOutbox(peerId, limit), ack: (peerId, ids) => link!.ackOutbox(peerId, ids) },
    })
    bridge.start()
    await expect(handlers.get(PHONE_MESSAGE_ACK_RPC)!({ peerId: 'phone-1', ids: [] })).rejects.toThrow('需要至少一条消息编号')
    // 没有注入 outbox 时两个方法都明确报未接入，而不是静默返回空。
    const bare = fakeControl()
    const bareBridge = new PhoneMessageBridge({ link: link!, control: () => bare.control })
    bareBridge.start()
    await expect(bare.handlers.get(PHONE_MESSAGE_PULL_RPC)!({ peerId: 'phone-1' })).rejects.toThrow('本机未接入消息队列')
    await expect(bare.handlers.get(PHONE_MESSAGE_ACK_RPC)!({ peerId: 'phone-1', ids: ['x'] })).rejects.toThrow('本机未接入消息队列')
  })
})

describe('手机回报电脑下发任务', () => {
  it('awbot.task.progress 写进任务板', async () => {
    const reportTask = vi.fn<(report: unknown) => void>()
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, reportTask })
    bridge.start()
    await expect(handlers.get(PHONE_TASK_PROGRESS_RPC)!({ taskId: 'm-1', text: '下载中', peerId: 'phone-1' })).resolves.toEqual({ ok: true })
    expect(reportTask).toHaveBeenCalledWith({ peerId: 'phone-1', taskId: 'm-1', status: 'running', progress: '下载中' })
    await expect(handlers.get(PHONE_TASK_PROGRESS_RPC)!({ taskId: 'm-1', text: '  ', peerId: 'phone-1' })).rejects.toThrow('进度不能为空')
    await expect(handlers.get(PHONE_TASK_PROGRESS_RPC)!({ text: '下载中', peerId: 'phone-1' })).rejects.toThrow('缺少任务编号')
  })

  it('awbot.task.result 接受 running / blocked，并把回报写进任务板', async () => {
    const reportTask = vi.fn<(report: unknown) => void>()
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, reportTask })
    bridge.start()
    const report = handlers.get(PHONE_TASK_RESULT_RPC)!
    await expect(report({ taskId: 'm-2', status: 'running', peerId: 'phone-2' })).resolves.toEqual({ ok: true })
    expect(reportTask).toHaveBeenLastCalledWith({ peerId: 'phone-2', taskId: 'm-2', status: 'running' })
    await expect(report({ taskId: 'm-2', status: 'blocked', text: '等待确认发送', peerId: 'phone-2' })).resolves.toEqual({ ok: true })
    expect(reportTask).toHaveBeenLastCalledWith({ peerId: 'phone-2', taskId: 'm-2', status: 'blocked', text: '等待确认发送' })
    await expect(report({ taskId: 'm-2', status: 'queued', peerId: 'phone-2' })).rejects.toThrow('任务结果状态无效')
  })
})

describe('手机选择下发目标的工作区列表', () => {
  it('awbot.workspace.list 无参，回工作区列表', async () => {
    const workspaces = vi.fn(() => [{ id: 'ws-1', title: '企业后台', path: 'C:/work/enterprise' }])
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control, browse: { workspaces } })
    bridge.start()
    await expect(handlers.get(PHONE_WORKSPACE_LIST_RPC)!({})).resolves.toEqual({
      ok: true,
      workspaces: [{ id: 'ws-1', title: '企业后台', path: 'C:/work/enterprise' }],
    })
    expect(workspaces).toHaveBeenCalledTimes(1)
  })

  it('没有读取面时明确报未接入', async () => {
    const { control, handlers } = fakeControl()
    const bridge = new PhoneMessageBridge({ link: link!, control: () => control })
    bridge.start()
    await expect(handlers.get(PHONE_WORKSPACE_LIST_RPC)!({})).rejects.toThrow('本机未接入手机只读浏览')
  })
})
