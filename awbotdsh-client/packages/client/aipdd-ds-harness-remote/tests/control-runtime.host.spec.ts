/**
 * Remote 控制面的主机配对桥：`hostPairing` 把 4 个动作原样交给既有的
 * `host.pairing.*` 端点分发，失败按端点给出的错误码抛 {@link ClientModeError}。
 * 手机直连配对复用这个方法，在同一次扫码里顺带建立 Remote 配对。
 */
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { PluginControlRuntime } from '../src/control-runtime.ts'
import { HostRpcRegistry } from '../src/host-rpc.ts'
import { resolveConfig } from '../src/config.ts'
import { ClientModeError, type HostAuthorizationControl } from '../src/client-runtime-contract.ts'
import type { HostPairingView } from '../src/pairing-contract.ts'

/** 一次 `start` 的配对视图：`created` 状态才带可扫的 `qrPayload`。 */
const createdView: HostPairingView = {
  sessionId: '6f1d2c3b-4a59-4e7f-8a90-1b2c3d4e5f60',
  state: 'created',
  expiresAt: 1_900_000_000_000,
  serverUrl: 'https://platform.test',
  hostFingerprint: 'fp-host',
  qrPayload: 'https://platform.test/pair#v1.scan-secret',
  canRetry: false,
  localSaved: false,
}

/**
 * 只实现配对路径会用到的主机控件：其余成员给空实现，
 * 免得为了一个配对调用去搭整套 Server 会话。
 * @param pairingControl - 配对端点实现；省略时模拟「主机不支持配对」。
 * @returns 可交给 {@link PluginControlRuntime} 的主机控件。
 */
function hostControl(pairingControl?: HostAuthorizationControl['pairingControl']): HostAuthorizationControl {
  return {
    ...(pairingControl === undefined ? {} : { pairingControl }),
    hostStatus: () => ({ configured: true, online: true, reconnecting: false, authorized: true, accountRequired: false }),
    reconnectHost: () => undefined,
    clearHostAuthorization: () => Promise.resolve(),
    authorizeHostAsOwned: () => Promise.resolve(undefined),
    authorizeHostWithAccount: () => Promise.resolve(undefined),
    authorizeHostWithCode: () => Promise.resolve(undefined),
  }
}

/** 只搭配对路径需要的控制面：没有 settings，也没有 Client 运行时。 */
function runtime(host: HostAuthorizationControl | undefined): PluginControlRuntime {
  return new PluginControlRuntime(resolveConfig({}), join(tmpdir(), 'dsh-remote-pairing'), undefined, undefined, host)
}

describe('hostPairing', () => {
  it('start 返回配对视图，并把动作原样交给 pairingControl', async () => {
    const pairingControl = vi.fn<NonNullable<HostAuthorizationControl['pairingControl']>>(() => Promise.resolve(createdView))
    const view = await runtime(hostControl(pairingControl)).hostPairing('start', {})
    expect(view).toEqual(createdView)
    expect(pairingControl).toHaveBeenCalledWith('start', {})
  })

  it('confirm 把 verificationCode 与 sessionId 交给 pairingControl', async () => {
    const { qrPayload: _qrPayload, ...rest } = createdView
    const approved: HostPairingView = { ...rest, state: 'approved' }
    const pairingControl = vi.fn<NonNullable<HostAuthorizationControl['pairingControl']>>(() => Promise.resolve(approved))
    const view = await runtime(hostControl(pairingControl)).hostPairing('confirm', {
      sessionId: createdView.sessionId,
      verificationCode: '123456',
    })
    expect(view).toEqual(approved)
    expect(pairingControl).toHaveBeenCalledWith('confirm', { sessionId: createdView.sessionId, verificationCode: '123456' })
  })

  it('主机不支持配对时抛出端点给的错误码', async () => {
    await expect(runtime(hostControl()).hostPairing('start', {})).rejects.toBeInstanceOf(ClientModeError)
    await expect(runtime(undefined).hostPairing('status', {})).rejects.toMatchObject({
      code: 'METHOD_NOT_ALLOWED',
      message: 'Host device pairing is unavailable.',
    })
  })

  it('pairingControl 失败时保留它的业务错误码与原因', async () => {
    const failing = vi.fn(() => Promise.reject(Object.assign(new Error('本次配对已过期，请重新生成二维码'), { code: 'PAIRING_EXPIRED' })))
    await expect(runtime(hostControl(failing)).hostPairing('status', {})).rejects.toMatchObject({
      code: 'PAIRING_EXPIRED',
      message: '本次配对已过期，请重新生成二维码',
    })
  })

  it('端点拒绝非法请求字段', async () => {
    const pairingControl = vi.fn<NonNullable<HostAuthorizationControl['pairingControl']>>(() => Promise.resolve(createdView))
    await expect(runtime(hostControl(pairingControl)).hostPairing('start', { verificationCode: 123 })).rejects.toMatchObject({ code: 'INVALID_MESSAGE' })
    expect(pairingControl).not.toHaveBeenCalled()
  })
})

describe('awbot 扩展面', () => {
  /**
   * 带上共用注册表的控件面：注册的方法要能让每个 Host 运行时看到。
   * @param host - 主机控件；省略时模拟本机只作 Client。
   * @param hostRpc - 与 Host 运行时共用的扩展注册表。
   * @returns 可交给用例的控件面。
   */
  function control(host: HostAuthorizationControl | undefined, hostRpc: HostRpcRegistry): PluginControlRuntime {
    return new PluginControlRuntime(
      resolveConfig({}), join(tmpdir(), 'dsh-remote-awbot'), undefined, undefined, host, undefined, undefined, false, undefined, hostRpc,
    )
  }

  it('registerHostRpc 写进共用注册表，解绑后方法消失', () => {
    const hostRpc = new HostRpcRegistry()
    const dispose = control(hostControl(), hostRpc).registerHostRpc('awbot.message.send', () => Promise.resolve({ ok: true }))
    expect(hostRpc.names()).toEqual(['awbot.message.send'])
    dispose()
    expect(hostRpc.names()).toEqual([])
  })

  it('emitHostEvent 转给 Host 运行时；本机只作 Client 时返回 0', () => {
    const emitHostEvent = vi.fn(() => 2)
    expect(control({ ...hostControl(), emitHostEvent }, new HostRpcRegistry()).emitHostEvent('awbot.message', { id: 'm1' })).toBe(2)
    expect(emitHostEvent).toHaveBeenCalledWith('awbot.message', { id: 'm1' })
    expect(control(undefined, new HostRpcRegistry()).emitHostEvent('awbot.message', { id: 'm1' })).toBe(0)
  })
})
