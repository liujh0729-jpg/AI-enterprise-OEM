import { afterEach, describe, expect, it, vi } from 'vitest'
import { STEP_RUNNER } from '../src/browser/browser-step.ts'

afterEach(() => vi.unstubAllGlobals())

/** read 步骤的返回。 */
interface ReadResult {
  count: number
  truncated: boolean
  values: string[]
}

/** snapshot 步骤的返回。 */
interface SnapshotResult {
  page: { url: string; title: string; text: string }
}

/** 动作步骤的返回。 */
interface ActionResult {
  ok: boolean
  error: string
}

type StepRunner = (options: Record<string, unknown>) => Promise<unknown>

/** STEP_RUNNER 本身就是注入页面的源码字符串，测试只能 eval 出它的入口函数再调用。 */
function stepRunner (): StepRunner {
  // oxlint-disable-next-line no-implied-eval -- 被测对象就是页面内联脚本源码，测试必须 eval 它才能覆盖真实执行路径
  const factory = new Function('return (' + STEP_RUNNER + ')') as unknown as () => StepRunner
  return factory()
}

describe('bounded page step results', () => {
  it('caps read arrays and per-item text before CDP serialization while retaining the exact count', async () => {
    const nodes = Array.from({ length: 150 }, () => ({
      innerText: '界'.repeat(30_000),
      querySelectorAll: () => [],
      closest: () => null,
    }))
    vi.stubGlobal('document', {
      querySelectorAll: (selector: string) => selector === '*' ? nodes : [],
      querySelector: () => null,
      title: 't'.repeat(1000),
    })
    vi.stubGlobal('location', { href: 'https://example.com/' + 'p'.repeat(5000) })
    const run = stepRunner()
    const result = await run({ op: 'read', selectors: ['*'], mode: 'all' }) as ReadResult
    expect(result.count).toBe(150)
    expect(result.truncated).toBe(true)
    expect(result.values).toHaveLength(100)
    expect(result.values.every((value: string) => value.length === 20_000)).toBe(true)
    const snapshot = await run({ op: 'snapshot', selectors: [], maxElements: 1 }) as SnapshotResult
    expect(snapshot.page.url.length).toBeLessThanOrEqual(2000)
    expect(snapshot.page.title.length).toBeLessThanOrEqual(300)
    expect(snapshot.page.text.length).toBeLessThanOrEqual(20_000)
  })

  it('bounds selector and action error text', async () => {
    vi.stubGlobal('document', { querySelectorAll: () => [], querySelector: () => null })
    const run = stepRunner()
    const result = await run({ op: 'click', selectors: ['x'.repeat(5000)] }) as ActionResult
    expect(result.ok).toBe(false)
    expect(result.error.length).toBeLessThanOrEqual(500)
  })
})
