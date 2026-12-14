/**
 * 世界域凭据适配器（Desktop 1.8.3 崩溃回归）：
 * - 上游 runtime 的 SocialService.ensureIdentity 要求 adapter.getCredential/setCredential，
 *   缺一即抛 `secure credential adapter unavailable`；
 * - 宿主只提供 credentials.resolve/set，且只接受环境变量式 CredentialRef；
 * - 上游凭据名是连字符式（small-world-social-identity），必须在这里翻译。
 * 这里只用最小 fake Context，不读任何真实用户凭据。
 */
import { readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { isCredentialRefName, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import { describe, expect, it, vi } from 'vitest'
import { runtimeCredentialAdapter, runtimeCredentialRef } from '../../src/world/session.ts'

/** 宿主凭据服务里适配器用到的那一面。 */
interface HostCredentials {
  resolve (ref: CredentialRef): Promise<{ value: string; source: string } | undefined>
  set (ref: CredentialRef, value: string): Promise<void>
}

/** 最小 Context：适配器只读 `get('credentials')`，其余成员不参与。 */
function fakeContext (credentials?: HostCredentials): Context {
  return {
    get: (name: string) => (name === 'credentials' ? credentials : undefined),
  } as unknown as Context
}

describe('世界域凭据适配器', () => {
  it('凭据服务缺席时给出可操作错误，而不是伪装成空适配器', async () => {
    const adapter = runtimeCredentialAdapter(fakeContext())
    expect(adapter.getCredential).toBeTypeOf('function')
    expect(adapter.setCredential).toBeTypeOf('function')
    await expect(adapter.getCredential?.('small-world-social-identity')).rejects.toThrow(/凭据服务不可用/u)
    await expect(adapter.setCredential?.('small-world-social-identity', 'pem')).rejects.toThrow(/凭据服务不可用/u)
  })

  it('凭据服务晚激活后无需重建会话即可读写', async () => {
    // 晚激活：先用一个可变的持有者占位，适配器建好后再挂上凭据服务。
    const holder: { credentials?: HostCredentials } = {}
    const resolve = vi.fn<HostCredentials['resolve']>(async () => ({ value: 'pem', source: 'file' }))
    const set = vi.fn<HostCredentials['set']>(async () => undefined)
    const context = {
      get: (name: string) => (name === 'credentials' ? holder.credentials : undefined),
    } as unknown as Context
    const adapter = runtimeCredentialAdapter(context)
    await expect(adapter.getCredential?.('small-world-social-identity')).rejects.toThrow(/凭据服务不可用/u)

    holder.credentials = { resolve, set }
    await expect(adapter.getCredential?.('small-world-social-identity')).resolves.toBe('pem')
    await adapter.setCredential?.('small-world-social-identity', 'pem')
    expect(set).toHaveBeenCalledWith('SMALL_WORLD_SOCIAL_IDENTITY', 'pem')
  })

  it('连字符名称映射为合法的大写下划线 CredentialRef', () => {
    expect(runtimeCredentialRef('small-world-social-identity')).toBe('SMALL_WORLD_SOCIAL_IDENTITY')
    // 上游现有的凭据名都在会话内可用，转换结果必须满足宿主的引用语法。
    for (const name of ['small-world-social-identity', 'small-world-device-token', 'small-world-aiworkin-token']) {
      expect(isCredentialRefName(runtimeCredentialRef(name))).toBe(true)
    }
  })

  it('getCredential 调用 credentials.resolve，有值给 value、无值给 null', async () => {
    const resolve = vi.fn<HostCredentials['resolve']>(async () => ({ value: 'pem', source: 'file' }))
    const adapter = runtimeCredentialAdapter(fakeContext({ resolve, set: async () => undefined }))

    await expect(adapter.getCredential?.('small-world-social-identity')).resolves.toBe('pem')
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith('SMALL_WORLD_SOCIAL_IDENTITY')

    const empty = vi.fn<HostCredentials['resolve']>(async () => undefined)
    const missing = runtimeCredentialAdapter(fakeContext({ resolve: empty, set: async () => undefined }))
    await expect(missing.getCredential?.('small-world-device-token')).resolves.toBeNull()
    expect(empty).toHaveBeenCalledWith('SMALL_WORLD_DEVICE_TOKEN')
  })

  it('setCredential 调用 credentials.set，引用名同样按环境变量式翻译', async () => {
    const set = vi.fn<HostCredentials['set']>(async () => undefined)
    const adapter = runtimeCredentialAdapter(fakeContext({ resolve: async () => undefined, set }))

    await adapter.setCredential?.('small-world-social-identity', 'pem')
    expect(set).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenCalledWith('SMALL_WORLD_SOCIAL_IDENTITY', 'pem')
  })

  it('会话加载 vendored runtime 时把适配器传进去', async () => {
    // 原始故障就是加载 runtime 时漏传 adapter；这条守住接线点本身。
    const text = await readFile(new URL('../../src/world/session.ts', import.meta.url), 'utf8')
    expect(text).toMatch(/adapter:\s*runtimeCredentialAdapter\(this\.context\)/)
  })
})
