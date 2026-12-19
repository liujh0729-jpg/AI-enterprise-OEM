/**
 * Remote 组合点的回归测试。
 *
 * fork 构建的 bundle 只导出 name / apply（不导出 inject），
 * 加载期若把它当数组展开会得到 "module.inject is not iterable"，
 * 整张插件卡被判定异常。这里守住两个方向：
 * ① 无 inject 的 bundle 照常挂载；
 * ② 上游一旦导出 inject / Config，原样转发而不是吞掉。
 */
import assert from 'node:assert/strict'
import { describe, it, vi } from 'vitest'

const mocked = vi.hoisted(() => ({
  name: 'ds-harness-remote',
  inject: undefined as readonly string[] | undefined,
  Config: undefined as unknown,
  apply: () => undefined,
  mounts: [] as ((entryId: string) => { readonly prefix: readonly string[] } | undefined)[],
  setSettingsBindingMount: (resolve: (entryId: string) => { readonly prefix: readonly string[] } | undefined) => {
    mocked.mounts.push(resolve)
    return () => { mocked.mounts.pop() }
  },
}))

vi.mock('@aipdd/aipdd-ds-harness-remote', () => mocked)

const { mountRemote } = await import('../src/integrations/remote.ts')

type Mounted = { name?: string; inject?: readonly string[]; Config?: unknown; apply?: unknown }
type MountCall = { definition: Mounted; config: unknown }

type Harness = {
  ctx: { plugin(definition: Mounted, config?: unknown): void; effect(execute: () => () => void): void }
  mounted: Mounted[]
  calls: MountCall[]
}

function harness(): Harness {
  const mounted: Mounted[] = []
  const calls: MountCall[] = []
  return {
    ctx: {
      plugin: (definition: Mounted, config?: unknown) => { mounted.push(definition); calls.push({ definition, config }) },
      effect: (execute: () => () => void) => { execute() },
    },
    mounted,
    calls,
  }
}

describe('Remote 组合点', () => {
  it('bundle 不导出 inject 时照常挂成子 fiber', async () => {
    const { ctx, mounted } = harness()
    await mountRemote(ctx as never)
    assert.equal(mounted.length, 1)
    assert.equal(mounted[0]?.name, 'ds-harness-remote')
    assert.equal('inject' in (mounted[0] ?? {}), false)
    assert.equal(mounted[0]?.apply, mocked.apply)
  })

  it('bundle 导出 inject 与 Config 时原样转发', async () => {
    mocked.inject = ['settings', 'connection']
    mocked.Config = { schema: true }
    try {
      const { ctx, mounted } = harness()
      await mountRemote(ctx as never)
      assert.deepEqual(mounted[0]?.inject, ['settings', 'connection'])
      assert.deepEqual(mounted[0]?.Config, { schema: true })
    } finally {
      mocked.inject = undefined
      mocked.Config = undefined
    }
  })

  it('把条目配置原样传给子 fiber', async () => {
    const { ctx, calls } = harness()
    await mountRemote(ctx as never, { acp: { enabled: true }, reconnect: { maxDelayMs: 30000 } })
    assert.deepEqual(calls[0]?.config, { acp: { enabled: true }, reconnect: { maxDelayMs: 30000 } })
  })

  it('未配置 serverUrl 时用平台地址补上', async () => {
    const saved = process.env.AIPDD_REMOTE_SERVER_URL
    process.env.AIPDD_REMOTE_SERVER_URL = 'https://ae.zzxxit.cn'
    try {
      const { ctx, calls } = harness()
      await mountRemote(ctx as never, { acp: { enabled: true } })
      assert.deepEqual(calls[0]?.config, { acp: { enabled: true }, serverUrl: 'https://ae.zzxxit.cn' })
    } finally {
      if (saved === undefined) delete process.env.AIPDD_REMOTE_SERVER_URL
      else process.env.AIPDD_REMOTE_SERVER_URL = saved
    }
  })

  it('已显式配置 serverUrl 时不覆盖；空串按未配置交给平台地址', async () => {
    const saved = process.env.AIPDD_REMOTE_SERVER_URL
    process.env.AIPDD_REMOTE_SERVER_URL = 'https://env.example.cn'
    try {
      const configured = harness()
      await mountRemote(configured.ctx as never, { serverUrl: 'https://explicit.example.cn' })
      assert.equal((configured.calls[0]?.config as { serverUrl?: string }).serverUrl, 'https://explicit.example.cn')
      const empty = harness()
      await mountRemote(empty.ctx as never, { serverUrl: '' })
      assert.equal((empty.calls[0]?.config as { serverUrl?: string }).serverUrl, 'https://env.example.cn')
    } finally {
      if (saved === undefined) delete process.env.AIPDD_REMOTE_SERVER_URL
      else process.env.AIPDD_REMOTE_SERVER_URL = saved
    }
  })

  it('把 Remote 的设置写入路径声明为父条目下的 remote 子节', async () => {
    mocked.mounts.length = 0
    await mountRemote(harness().ctx as never)
    assert.equal(mocked.mounts.length, 1)
    assert.deepEqual(mocked.mounts[0]?.('awbotdsh-api-link'), { prefix: ['remote'] })
    mocked.mounts.length = 0
  })
})
