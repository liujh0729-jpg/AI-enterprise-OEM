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
}))

vi.mock('@aipdd/aipdd-ds-harness-remote', () => mocked)

const { mountRemote } = await import('../src/integrations/remote.ts')

type Mounted = { name?: string; inject?: readonly string[]; Config?: unknown; apply?: unknown }

function harness(): { ctx: { plugin(definition: Mounted): void }; mounted: Mounted[] } {
  const mounted: Mounted[] = []
  return { ctx: { plugin: (definition: Mounted) => { mounted.push(definition) } }, mounted }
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
})
