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

/** 指纹步骤的返回。 */
interface FingerprintResult {
  fingerprint?: { tag: string; attributes: Record<string, string>; text: string; path: string[]; parentTag: string }
  candidates?: Array<{ selector: string; fingerprint: { tag: string } }>
}

type StepRunner = (options: Record<string, unknown>) => Promise<unknown>

/** STEP_RUNNER 本身就是注入页面的源码字符串，测试只能 eval 出它的入口函数再调用。 */
function stepRunner (): StepRunner {
  // oxlint-disable-next-line no-implied-eval -- 被测对象就是页面内联脚本源码，测试必须 eval 它才能覆盖真实执行路径
  const factory = new Function('return (' + STEP_RUNNER + ')') as unknown as () => StepRunner
  return factory()
}

/** 页面元素的替身：指纹步骤只用到这些成员。 */
function element (tag: string, attributes: Record<string, string>, text: string, pool: unknown[] = []) {
  const parent = { tagName: 'FORM', nodeType: 1, parentElement: null as unknown }
  return {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    parentElement: parent,
    ownerDocument: { querySelectorAll: () => pool },
    offsetWidth: 10,
    getAttribute: (key: string) => attributes[key] ?? null,
    innerText: text,
    querySelectorAll: () => [],
    closest: () => null,
  }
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

  it('reports a bounded fingerprint and same-depth candidates for the matched element', async () => {
    const pool: unknown[] = []
    const target = element('button', { 'aria-label': 'Submit', class: 'primary' }, 'Submit', pool)
    const sibling = element('button', { 'aria-label': 'Cancel' }, 'Cancel', pool)
    pool.push(target, sibling)
    vi.stubGlobal('document', {
      querySelector: (selector: string) => selector === 'button.primary' ? target : null,
      querySelectorAll: () => [],
      title: 'Form',
    })
    vi.stubGlobal('location', { href: 'https://example.com/form' })
    const run = stepRunner()
    const result = await run({ op: 'fingerprint', selectors: ['button.primary'], candidates: 10 }) as FingerprintResult
    expect(result.fingerprint).toMatchObject({ tag: 'button', text: 'Submit', parentTag: 'form' })
    expect(result.fingerprint?.attributes['aria-label']).toBe('Submit')
    expect(result.fingerprint?.path).toEqual(['form', 'button'])
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates?.[0]?.fingerprint.tag).toBe('button')
  })

  it('reports a miss when the fingerprint selector matches nothing', async () => {
    vi.stubGlobal('document', { querySelector: () => null, querySelectorAll: () => [] })
    const run = stepRunner()
    expect(await run({ op: 'fingerprint', selectors: ['#missing'], candidates: 5 }))
      .toEqual({ ok: false, matched: false, error: '页面没有匹配元素' })
  })

  it('converts the main content to Markdown and skips chrome, scripts and navigation', async () => {
    const html = [
      '<html><body>',
      '<header><a href="/home">Home</a></header>',
      '<nav><a href="/docs">Docs</a></nav>',
      '<main>',
      '<h1>Release notes</h1>',
      '<p>First paragraph with <a href="/a">a link</a> and <strong>bold</strong>.</p>',
      '<ul><li>one</li><li>two</li></ul>',
      '<pre><code>const x = 1\nconst y = 2</code></pre>',
      '<table><tr><th>name</th><th>value</th></tr><tr><td>a</td><td>1</td></tr></table>',
      '<script>window.secret = 1</script>',
      '</main>',
      '<footer>Copyright</footer>',
      '</body></html>',
    ].join('')
    const { JSDOM } = await import('jsdom')
    const dom = new JSDOM(html)
    vi.stubGlobal('document', dom.window.document)
    const run = stepRunner()
    const result = await run({ op: 'read', selectors: ['body'], mode: 'markdown', main: true }) as { value: string; truncated: boolean }
    expect(result.value).toContain('# Release notes')
    expect(result.value).toContain('[a link](/a)')
    expect(result.value).toContain('**bold**')
    expect(result.value).toContain('- one\n- two')
    expect(result.value).toContain('const x = 1')
    expect(result.value).toContain('| name | value |')
    expect(result.value).not.toContain('Home')
    expect(result.value).not.toContain('Docs')
    expect(result.value).not.toContain('Copyright')
    expect(result.value).not.toContain('window.secret')
    expect(result.truncated).toBe(false)
  })

  it('honors the selector root when main is false and cuts Markdown at a boundary', async () => {
    const { JSDOM } = await import('jsdom')
    const dom = new JSDOM('<body><div id="only"><p>' + 'word '.repeat(400) + '</p></div><div id="other"><p>ignore me</p></div></body>')
    vi.stubGlobal('document', dom.window.document)
    const run = stepRunner()
    const scoped = await run({ op: 'read', selectors: ['#only'], mode: 'markdown', main: false }) as { value: string }
    expect(scoped.value).toContain('word')
    expect(scoped.value).not.toContain('ignore me')
    const bounded = await run({ op: 'read', selectors: ['#only'], mode: 'markdown', main: false, maxChars: 100 }) as { value: string; truncated: boolean }
    expect(bounded.truncated).toBe(true)
    expect(bounded.value.length).toBeLessThanOrEqual(100)
    expect(bounded.value.endsWith(' ')).toBe(false)
  })
})
