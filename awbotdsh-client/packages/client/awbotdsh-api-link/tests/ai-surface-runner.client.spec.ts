// @vitest-environment jsdom
/** 页面执行器：观察与动作只走 DOM，密码框不读值，范围限定在根节点内。 */
import { describe, expect, it } from 'vitest'
import { runSurface } from '../src/client/ai-surface/runner.ts'

function mount(html: string): HTMLElement {
  document.body.innerHTML = html
  return document.body
}

describe('runSurface observe', () => {
  it('lists visible interactive elements with stable selectors and skips password values', async () => {
    const root = mount(`
      <div data-ai-surface="demo">
        <input aria-label="姓名" value="张三">
        <input type="password" aria-label="口令" value="secret">
        <button>提交</button>
        <button style="display:none">隐藏</button>
      </div>`)
    const result = await runSurface({ op: 'observe', kind: 'demo' }, root)
    const observation = result.observation
    expect(observation).toBeDefined()
    expect(observation?.elements).toHaveLength(3)
    const labels = observation?.elements.map(element => element.label)
    expect(labels).toEqual(['姓名', '口令', '提交'])
    const password = observation?.elements[1]
    expect(password?.value).toBeUndefined()
    const name = observation?.elements[0]
    expect(name?.writable).toBe(true)
    expect(name?.value).toBe('张三')
  })

  it('reuses the same selector for an element across observations', async () => {
    const root = mount('<div data-ai-surface="demo"><button>确定</button></div>')
    const first = await runSurface({ op: 'observe', kind: 'demo' }, root)
    const second = await runSurface({ op: 'observe', kind: 'demo' }, root)
    expect(first.observation?.elements[0]?.selector).toBe(second.observation?.elements[0]?.selector)
  })
})

describe('runSurface act', () => {
  it('fills an input through the native setter and reports the new value', async () => {
    const root = mount('<div data-ai-surface="demo"><input id="title" aria-label="标题"></div>')
    const observed = await runSurface({ op: 'observe', kind: 'demo' }, root)
    const selector = observed.observation?.elements[0]?.selector ?? ''
    const result = await runSurface({ op: 'act', action: { name: 'fill', selector, value: '新标题' } }, root)
    expect(result.outcome?.ok).toBe(true)
    expect((document.getElementById('title') as HTMLInputElement).value).toBe('新标题')
    expect(result.outcome?.element?.value).toBe('新标题')
  })

  it('clicks a button and rejects a missing selector', async () => {
    const root = mount('<div data-ai-surface="demo"><button id="go">执行</button></div>')
    let clicked = 0
    document.getElementById('go')?.addEventListener('click', () => { clicked += 1 })
    const observed = await runSurface({ op: 'observe', kind: 'demo' }, root)
    const selector = observed.observation?.elements[0]?.selector ?? ''
    const click = await runSurface({ op: 'act', action: { name: 'click', selector } }, root)
    expect(click.outcome?.ok).toBe(true)
    expect(clicked).toBe(1)
    const missing = await runSurface({ op: 'act', action: { name: 'click', selector: '#nope' } }, root)
    expect(missing.outcome?.ok).toBe(false)
    expect(missing.outcome?.error).toBe('element not found')
  })

  it('does not reach elements outside the given root', async () => {
    mount('<div data-ai-surface="a"><button id="inside">内</button></div><div id="outside"><button id="b">外</button></div>')
    const scope = document.querySelector('[data-ai-surface="a"]') as Element
    const result = await runSurface({ op: 'act', action: { name: 'click', selector: '#b' } }, scope)
    expect(result.outcome?.ok).toBe(false)
  })
})

describe('runSurface inspect', () => {
  it('explains that picking needs an interactive browser in a layout-less environment', async () => {
    const root = mount('<div data-ai-surface="demo"><button aria-label="确定">确定</button></div>')
    const result = await runSurface({ op: 'inspect', kind: 'demo' }, root, { inspectTimeoutMs: 5_000 })
    // jsdom 没有 PointerEvent：不挂监听，直接返回可读说明而不是挂起到超时。
    expect(result.inspection).toBeUndefined()
    expect(result.note).toMatch(/interactive browser/)
  })
})

describe('runSurface press scope', () => {
  it('refuses to send keys to a focused element outside the page root', async () => {
    mount('<div id="outside"><input id="chat" autofocus></div><div data-ai-surface="demo"><button>内</button></div>')
    const scope = document.querySelector('[data-ai-surface="demo"]') as Element
    const result = await runSurface({ op: 'act', action: { name: 'press', key: 'Enter' } }, scope)
    expect(result.outcome?.ok).toBe(false)
    expect(result.outcome?.error).toBe('no focused element inside the page')
  })
})
