// @vitest-environment jsdom
/**
 * 画布工具栏的回归：
 *  ① 顶部主按钮「添加节点」是一个按钮 + 一段文案，文案不能被拆成两行；
 *  ② 工具栏带有清晰的白色边框，在深色画布上仍能分辨边界；
 *  ③ 窄屏时工具栏不撑破画布（限制宽度并允许横向滚动）。
 * 布局在 jsdom 里没有真实排版，因此这里锁定标记结构与 panel.css 的声明值。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const stylesheet = readFileSync(resolve(panelDir, 'panel.css'), 'utf8')

interface PanelRuntime {
  state: Record<string, unknown> & { addPanel?: boolean }
  renderCanvas: (project: unknown) => string
  setLocale: (locale: string) => void
}

function dp(): PanelRuntime {
  return (window as unknown as { DramaPanel: PanelRuntime }).DramaPanel
}

function load(file: string): void {
  window.eval(readFileSync(resolve(panelDir, file), 'utf8'))
}

/** 取第一条（非 `:hover` / `[disabled]` 变体）声明的规则体。 */
function ruleBody(selector: string): string {
  const pattern = new RegExp('(?:^|\\n)' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}')
  const match = pattern.exec(stylesheet)
  if (match?.[1] === undefined) throw new Error('panel.css 缺少规则：' + selector)
  return match[1]
}

const PROJECT = { id: 'p1', episodes: [], chapters: [], characters: [], scenes: [], props: [] }

beforeAll(() => {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer"></div><div id="cv-world"></div>'
  load('locales.js')
  load('core.js')
  load('canvas.js')
})

describe('画布工具栏「添加节点」按钮', () => {
  it('渲染成单个按钮，文案只有「添加节点」一段', () => {
    dp().state.addPanel = false
    const host = document.createElement('div')
    host.innerHTML = dp().renderCanvas(PROJECT)
    const button = host.querySelector<HTMLButtonElement>('.cv-toolbar .tool.primary')
    expect(button).not.toBeNull()
    expect(button?.dataset.act).toBe('toggle-add')
    expect(button?.textContent?.trim()).toBe('添加节点')
    // 文案是一个文本节点，没有被 <br> / 分行标记拆开。
    expect(button?.querySelector('br')).toBeNull()
    const labels = Array.from(button!.childNodes).filter(node => node.nodeType === 3)
    expect(labels.map(node => node.textContent?.trim())).toEqual(['添加节点'])
  })

  it('CSS 锁定单行与不压缩：nowrap + 不收缩 + 最小宽度', () => {
    const body = ruleBody('.cv-toolbar .tool.primary')
    expect(body).toContain('white-space: nowrap')
    expect(body).toContain('flex: 0 0 auto')
    expect(body).toContain('min-width:')
    expect(body).toContain('padding:')
  })

  it('英文文案同样是一段文本（翻译切换不拆行）', () => {
    dp().setLocale('en')
    try {
      const host = document.createElement('div')
      host.innerHTML = dp().renderCanvas(PROJECT)
      const button = host.querySelector('.cv-toolbar .tool.primary')
      expect(button?.textContent?.trim()).toBe('Add node')
    } finally {
      dp().setLocale('zh')
    }
  })
})

describe('画布工具栏外观', () => {
  it('白色边框（半透明白）替换掉与画布同色的暗边', () => {
    const body = ruleBody('.cv-toolbar')
    expect(body).toContain('border: 1px solid rgba(255, 255, 255, .65)')
    expect(body).not.toContain('border: 1px solid #22232c')
  })

  it('窄屏可横向滚动，宽度不超过画布容器', () => {
    const body = ruleBody('.cv-toolbar')
    expect(body).toContain('max-width: calc(100% - 32px)')
    expect(body).toContain('overflow-x: auto')
    expect(body).toContain('overflow-y: hidden')
  })
})
