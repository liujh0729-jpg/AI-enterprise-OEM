/**
 * 页面步骤的指针动作与矩形读取：hover / dblclick / rightclick 在命中元素上派发
 * 正确的 pointer/mouse 事件，bbox 返回圆整且有界的 getBoundingClientRect。
 * STEP_RUNNER 是注入页面的源码字符串，测试只能 eval 出入口函数再喂假 document。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STEP_RUNNER } from '../src/browser/browser-step.ts'

afterEach(() => vi.unstubAllGlobals())

type StepRunner = (options: Record<string, unknown>) => Promise<unknown>

function stepRunner (): StepRunner {
  // oxlint-disable-next-line no-implied-eval -- 被测对象就是页面内联脚本源码
  const factory = new Function('return (' + STEP_RUNNER + ')') as unknown as () => StepRunner
  return factory()
}

interface PointerResult {
  ok: boolean
  matched: boolean
  tag: string
}

describe('pointer actions on the matched element', () => {
  it('hover dispatches mouseover/mouseenter/mousemove without a press', async () => {
    const { JSDOM } = await import('jsdom')
    const dom = new JSDOM('<body><button id="go">Go</button></body>')
    vi.stubGlobal('document', dom.window.document)
    vi.stubGlobal('window', dom.window)
    const button = dom.window.document.querySelector('#go') as HTMLElement
    const seen: string[] = []
    for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove', 'mousedown', 'mouseup', 'click']) {
      button.addEventListener(type, () => seen.push(type))
    }
    const result = await stepRunner()({ op: 'hover', selectors: ['#go'] }) as PointerResult
    expect(result).toMatchObject({ ok: true, matched: true, tag: 'BUTTON' })
    expect(seen).toEqual(['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove'])
  })

  it('dblclick dispatches two press rounds and a dblclick with detail', async () => {
    const { JSDOM } = await import('jsdom')
    const dom = new JSDOM('<body><div id="cell">cell</div></body>')
    vi.stubGlobal('document', dom.window.document)
    vi.stubGlobal('window', dom.window)
    const cell = dom.window.document.querySelector('#cell') as HTMLElement
    const seen: Array<{ type: string; detail: number }> = []
    for (const type of ['mousedown', 'mouseup', 'click', 'dblclick']) {
      cell.addEventListener(type, (event: Event) => seen.push({ type, detail: (event as MouseEvent).detail }))
    }
    const result = await stepRunner()({ op: 'dblclick', selectors: ['#cell'] }) as PointerResult
    expect(result.ok).toBe(true)
    expect(seen.map(item => item.type)).toEqual(['mousedown', 'mouseup', 'click', 'mousedown', 'mouseup', 'click', 'dblclick'])
    expect(seen.filter(item => item.type === 'click').map(item => item.detail)).toEqual([1, 2])
    expect(seen.at(-1)).toEqual({ type: 'dblclick', detail: 2 })
  })

  it('rightclick uses the secondary button and ends with contextmenu', async () => {
    const { JSDOM } = await import('jsdom')
    const dom = new JSDOM('<body><span id="row">row</span></body>')
    vi.stubGlobal('document', dom.window.document)
    vi.stubGlobal('window', dom.window)
    const row = dom.window.document.querySelector('#row') as HTMLElement
    const buttons: number[] = []
    const seen: string[] = []
    for (const type of ['mousedown', 'mouseup', 'click', 'contextmenu']) {
      row.addEventListener(type, (event: Event) => { seen.push(type); buttons.push((event as MouseEvent).button) })
    }
    const result = await stepRunner()({ op: 'rightclick', selectors: ['#row'] }) as PointerResult
    expect(result.ok).toBe(true)
    expect(seen).toEqual(['mousedown', 'mouseup', 'click', 'contextmenu'])
    expect(buttons).toEqual([2, 2, 2, 2])
  })

  it('reports a bounded miss for a pointer action on an unmatched selector', async () => {
    vi.stubGlobal('document', { querySelector: () => null, querySelectorAll: () => [] })
    const result = await stepRunner()({ op: 'hover', selectors: ['#missing'] }) as { ok: boolean; error: string }
    expect(result.ok).toBe(false)
    expect(result.error.length).toBeLessThanOrEqual(500)
  })
})

describe('bbox read mode', () => {
  it('returns the rounded viewport rect of the first match', async () => {
    const element = {
      getBoundingClientRect: () => ({ x: 10.4, y: -20.6, width: 300.5, height: 44.49, left: 10.4, top: -20.6 }),
      innerText: 'box',
      querySelectorAll: () => [],
      closest: () => null,
    }
    vi.stubGlobal('document', { querySelector: () => element, querySelectorAll: () => [element] })
    const result = await stepRunner()({ op: 'read', selectors: ['#box'], mode: 'bbox' }) as { ok: boolean; bbox: { x: number; y: number; width: number; height: number }; count: number }
    expect(result.ok).toBe(true)
    expect(result.count).toBe(1)
    expect(result.bbox).toEqual({ x: 10, y: -21, width: 301, height: 44 })
    for (const value of Object.values(result.bbox)) expect(Number.isInteger(value)).toBe(true)
  })

  it('clamps absurd geometry to a bounded range', async () => {
    const element = {
      getBoundingClientRect: () => ({ x: 1e12, y: -1e12, width: 1e12, height: Number.NaN }),
      innerText: 'huge',
      querySelectorAll: () => [],
      closest: () => null,
    }
    vi.stubGlobal('document', { querySelector: () => element, querySelectorAll: () => [element] })
    const result = await stepRunner()({ op: 'read', selectors: ['#huge'], mode: 'bbox' }) as { bbox: { x: number; y: number; width: number; height: number } }
    expect(result.bbox).toEqual({ x: 100000, y: -100000, width: 100000, height: 0 })
  })

  it('reports a miss when bbox matches nothing', async () => {
    vi.stubGlobal('document', { querySelector: () => null, querySelectorAll: () => [] })
    const result = await stepRunner()({ op: 'read', selectors: ['#none'], mode: 'bbox' }) as { ok: boolean; matched: boolean }
    expect(result).toMatchObject({ ok: false, matched: false })
  })
})
