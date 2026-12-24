import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/** 每个用例独立 DSH_HOME，验证比较交换与并发写入不丢更新。 */
let home = ''
const previous = process.env.DSH_HOME

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'lc-instances-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (previous === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previous
  await rm(home, { recursive: true, force: true })
})

const record = (id: string, port: number | null) => ({
  instanceId: id, serviceId: 'funasr-python', port, lastHealthyPort: null,
  status: 'stopped' as const, lastError: '', generation: 1, updatedAt: 'now',
})

describe('服务实例台账（移植自参考实现的不变量）', () => {
  it('并发写入不丢更新', async () => {
    const { withInstances, readInstances } = await import('../../src/local-compute/runtime/service-instances.js')
    await Promise.all(Array.from({ length: 12 }, (_, index) => withInstances((rows) => ({
      rows: [...rows, record(`i${index}`, index)], result: null,
    }))))
    expect(await readInstances()).toHaveLength(12)
  })

  it('比较交换：旧记录不符时拒绝覆盖', async () => {
    const { withInstances, compareAndSwap, readInstances } = await import('../../src/local-compute/runtime/service-instances.js')
    await withInstances(() => ({ rows: [record('a', 1)], result: null }))
    const [current] = await readInstances()
    expect(current).toBeDefined()
    const stale = { ...current!, port: 1 }
    // 先由另一写入者把端口改掉。
    await compareAndSwap(current!, { ...current!, port: 2 })
    // 旧的期望值已失效，必须失败：健康探测不能覆盖更新的状态。
    expect(await compareAndSwap(stale, { ...stale, port: 3 })).toBe(false)
    expect((await readInstances())[0]?.port).toBe(2)
  })

  it('同一实例串行，不同实例并行', async () => {
    const { withInstanceLock } = await import('../../src/local-compute/runtime/service-instances.js')
    const order: string[] = []
    await Promise.all([
      withInstanceLock('a', async () => { order.push('a1-start'); await new Promise((r) => setTimeout(r, 20)); order.push('a1-end') }),
      withInstanceLock('a', async () => { order.push('a2') }),
      withInstanceLock('b', async () => { order.push('b') }),
    ])
    expect(order.indexOf('a1-end')).toBeLessThan(order.indexOf('a2'))
    expect(order.indexOf('b')).toBeLessThan(order.indexOf('a1-end'))
  })
})
