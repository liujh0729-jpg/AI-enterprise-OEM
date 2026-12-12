/**
 * Host 扩展 RPC 与事件广播：`awbot.*` 方法挂在同一条 Host 业务通道上，
 * 未注册的方法仍是 METHOD_NOT_FOUND，非 awbot 命名空间在注册时就被拒；
 * `awbot.*` 事件只发给已连接的客户端。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createMessage, type RemoteMessage } from '@dsh-remote/protocol'
import { ConnectionController } from '../src/connection-controller.ts'
import { emitHostEventTo, HostRpcRegistry } from '../src/host-rpc.ts'
import { IdentityStore } from '../src/identity-store.ts'
import { SafeLogger, type LogSink } from '../src/logging.ts'
import { RpcRouter } from '../src/rpc-router.ts'
import { RpcError } from '../src/safe-error.ts'
import type { AuthenticatedPeerChannel } from '../src/types.ts'

const payloadSchema = z.record(z.string(), z.unknown())

/** 读线上消息的 payload：路由与事件都按记录取字段。 */
function payloadOf(message: RemoteMessage): Record<string, unknown> {
  return payloadSchema.parse(message.payload)
}

/** 认证通道的替身：记录主机发回的每条消息，准入照常按 Noise 上下文校验。 */
class FakeChannel implements AuthenticatedPeerChannel {
  readonly security: AuthenticatedPeerChannel['security']
  readonly sent: RemoteMessage[] = []
  readonly closed: string[] = []
  private handler: ((message: RemoteMessage) => void) | null = null

  constructor(
    readonly peerDeviceId: string,
    readonly peerIdentityKey: string,
    connectionId: string,
    readonly mode: 'LAN' | 'P2P' | 'TURN' | 'Relay' = 'Relay',
  ) {
    this.security = { protocol: 'Noise_IK_25519_ChaChaPoly_SHA256', connectionId, membershipId: 'member-1' }
  }

  onMessage(handler: (message: RemoteMessage) => void): () => void {
    this.handler = handler
    return () => { this.handler = null }
  }

  /** 模拟客户端发来一条消息（主机侧由 ConnectionController 接住）。 */
  deliver(message: RemoteMessage): void {
    this.handler?.(message)
  }

  send(message: RemoteMessage): Promise<void> {
    this.sent.push(message)
    return Promise.resolve()
  }

  close(code?: string): Promise<void> {
    this.closed.push(code ?? 'closed')
    return Promise.resolve()
  }
}

/** 只带扩展注册表的 Host RPC 路由：其余能力在这些用例里都用不到。 */
function router(hostRpc?: HostRpcRegistry): RpcRouter {
  return new RpcRouter(
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    hostRpc,
  )
}

let directory = ''

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'dsh-remote-host-rpc-'))
})

afterAll(async () => {
  await rm(directory, { recursive: true, force: true })
})

/** 一台已信任的手机身份：ConnectionController 只接受台账里的 peer。 */
async function trustedIdentities(): Promise<IdentityStore> {
  const identities = new IdentityStore({ directory: join(directory, `store-${String(Math.random()).slice(2)}`), role: 'host' })
  await identities.loadOrCreate('测试主机')
  return identities
}

describe('HostRpcRegistry', () => {
  it('只接受 awbot 命名空间：其他方法名在注册时就被拒', () => {
    const registry = new HostRpcRegistry()
    const failure = ((): unknown => {
      try {
        registry.register('msg/send', () => Promise.resolve(undefined))
        return undefined
      } catch (error: unknown) {
        return error
      }
    })()
    expect(failure).toBeInstanceOf(RpcError)
    expect(failure).toMatchObject({ code: 'FEATURE_NOT_SUPPORTED' })
    expect(registry.names()).toEqual([])
  })

  it('注册返回的解绑函数撤掉方法，重复解绑无副作用', () => {
    const registry = new HostRpcRegistry()
    const dispose = registry.register('awbot.message.send', () => Promise.resolve({ ok: true }))
    expect(registry.names()).toEqual(['awbot.message.send'])
    dispose()
    dispose()
    expect(registry.handler('awbot.message.send')).toBeUndefined()
    expect(registry.names()).toEqual([])
  })

  it('同名方法重新注册后，旧解绑函数不会撤掉新实现', () => {
    const registry = new HostRpcRegistry()
    const disposeFirst = registry.register('awbot.message.send', () => Promise.resolve({ version: 1 }))
    const second = () => Promise.resolve({ version: 2 })
    registry.register('awbot.message.send', second)
    disposeFirst()
    expect(registry.handler('awbot.message.send')).toBe(second)
  })
})

describe('RpcRouter 的扩展方法分发', () => {
  it('已注册的 awbot 方法按请求参数调用，结果进 rpc.response', async () => {
    const registry = new HostRpcRegistry()
    const handler = vi.fn((params: unknown) => Promise.resolve({ echoed: params }))
    registry.register('awbot.message.send', handler)
    const reply = await router(registry).handle(createMessage('rpc.request', { method: 'awbot.message.send', params: { text: '你好' } }))
    expect(reply.type).toBe('rpc.response')
    expect(payloadOf(reply).result).toEqual({ echoed: { text: '你好' } })
    expect(handler).toHaveBeenCalledWith({ text: '你好' })
  })

  it('未注册的方法仍是 METHOD_NOT_FOUND', async () => {
    const reply = await router(new HostRpcRegistry()).handle(createMessage('rpc.request', { method: 'awbot.message.send', params: {} }))
    expect(reply.type).toBe('rpc.error')
    expect(payloadOf(reply)).toMatchObject({ code: 'METHOD_NOT_FOUND' })
  })

  it('没有注册表时 awbot 方法与内置未知方法一样是 METHOD_NOT_FOUND', async () => {
    const reply = await router().handle(createMessage('rpc.request', { method: 'awbot.task.result', params: {} }))
    expect(payloadOf(reply)).toMatchObject({ code: 'METHOD_NOT_FOUND' })
  })

  it('登记之后又解绑的方法回到 METHOD_NOT_FOUND', async () => {
    const registry = new HostRpcRegistry()
    const dispose = registry.register('awbot.message.send', () => Promise.resolve({ ok: true }))
    dispose()
    const reply = await router(registry).handle(createMessage('rpc.request', { method: 'awbot.message.send', params: {} }))
    expect(payloadOf(reply)).toMatchObject({ code: 'METHOD_NOT_FOUND' })
  })

  it('扩展方法抛出的 RpcError 走与内置方法相同的错误应答', async () => {
    const registry = new HostRpcRegistry()
    registry.register('awbot.message.send', () => Promise.reject(new RpcError('INVALID_MESSAGE', '消息不能为空')))
    const reply = await router(registry).handle(createMessage('rpc.request', { method: 'awbot.message.send', params: {} }))
    expect(reply.type).toBe('rpc.error')
    expect(payloadOf(reply)).toMatchObject({ code: 'INVALID_MESSAGE', message: '消息不能为空' })
  })

  it('扩展方法抛出的普通错误保留自己的文案，手机拿得到失败原因', async () => {
    const registry = new HostRpcRegistry()
    registry.register('awbot.message.send', () => Promise.reject(new Error('无法确定消息来源的手机')))
    const reply = await router(registry).handle(createMessage('rpc.request', { method: 'awbot.message.send', params: {} }))
    expect(payloadOf(reply)).toMatchObject({ code: 'INTERNAL_ERROR', message: '无法确定消息来源的手机' })
  })

  it('扩展方法抛出的空文案回落到通用失败文案', async () => {
    const registry = new HostRpcRegistry()
    registry.register('awbot.message.send', () => Promise.reject(new Error('   ')))
    const reply = await router(registry).handle(createMessage('rpc.request', { method: 'awbot.message.send', params: {} }))
    expect(payloadOf(reply)).toMatchObject({ code: 'INTERNAL_ERROR', message: 'The Host could not complete the request.' })
  })

  it('内置方法名不会被注册表劫持', async () => {
    const registry = new HostRpcRegistry()
    const handler = vi.fn(() => Promise.resolve({ hijacked: true }))
    registry.register('awbot.message.send', handler)
    const reply = await router(registry).handle(createMessage('rpc.request', { method: 'harness.transport.describe', params: {} }))
    expect(reply.type).toBe('rpc.response')
    expect(handler).not.toHaveBeenCalled()
  })
})

describe('awbot 事件广播', () => {
  it('主题只允许 awbot 命名空间', () => {
    const target = { clientCount: () => 1, send: () => Promise.resolve() }
    expect(() => emitHostEventTo(target, 'attention.follow.event', {})).toThrow(RpcError)
  })

  it('没有客户端时不发包并返回 0', () => {
    const send = vi.fn(() => Promise.resolve())
    expect(emitHostEventTo({ clientCount: () => 0, send }, 'awbot.message', { text: '你好' })).toBe(0)
    expect(send).not.toHaveBeenCalled()
  })

  it('事件以 protocol event 下发：event 是主题、data 是负载', async () => {
    const sent: RemoteMessage[] = []
    const reached = emitHostEventTo({ clientCount: () => 1, send: (message) => { sent.push(message); return Promise.resolve() } }, 'awbot.message', { id: 'm1', at: '2026-12-01T00:00:00.000Z', text: '你好' })
    expect(reached).toBe(1)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.type).toBe('event')
    expect(payloadOf(sent[0]!)).toMatchObject({ event: 'awbot.message', data: { id: 'm1', text: '你好' } })
  })

  it('广播到每个已连接客户端：两台手机各自收到同一条事件', async () => {
    const identities = await trustedIdentities()
    const hostRpc = new HostRpcRegistry()
    await identities.trustPeer({ deviceId: 'phone-1', name: '手机一', platform: 'android', publicKey: 'pk-1' })
    await identities.trustPeer({ deviceId: 'phone-2', name: '手机二', platform: 'android', publicKey: 'pk-2' })
    const controller = new ConnectionController(identities, () => router(hostRpc))
    const first = new FakeChannel('phone-1', 'pk-1', 'connection-1', 'P2P')
    const second = new FakeChannel('phone-2', 'pk-2', 'connection-2')
    await controller.accept(first)
    await controller.accept(second)

    const reached = emitHostEventTo({
      clientCount: () => controller.connectionCount(),
      send: message => controller.send(message),
    }, 'awbot.message', { id: 'm1', text: '你好' })
    expect(reached).toBe(2)
    for (const channel of [first, second]) {
      expect(channel.sent).toHaveLength(1)
      expect(channel.sent[0]?.type).toBe('event')
      expect(payloadOf(channel.sent[0]!)).toMatchObject({ event: 'awbot.message', data: { id: 'm1' } })
    }
    await controller.close()
  })

  it('下发失败只记日志，不影响产出事件的调用方', async () => {
    const lines = captureLog()
    const send = () => Promise.reject(new Error('channel closed'))
    expect(emitHostEventTo({ clientCount: () => 1, send }, 'awbot.message', { id: 'm1' }, lines.logger)).toBe(1)
    await Promise.resolve()
    expect(lines.warned()).toEqual(['[ds-harness-remote] host event delivery failed {"topic":"awbot.message","reason":"channel closed"}'])
  })

})

/**
 * 捕获 SafeLogger 输出的替身：断言失败下发只记一条 warn，不再向上抛。
 * @returns 记录器与已记下的 warn 行。
 */
function captureLog(): { logger: SafeLogger; warned(): string[] } {
  const warn: string[] = []
  const sink: LogSink = {
    debug: () => undefined,
    info: () => undefined,
    warn: (line) => { warn.push(line) },
    error: () => undefined,
  }
  return { logger: new SafeLogger(sink), warned: () => warn }
}
