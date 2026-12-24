import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

const noop = () => {}
const element = () => ({
  innerHTML: '', textContent: '', value: '', style: {}, dataset: {},
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
  addEventListener: noop, removeEventListener: noop, appendChild: noop, remove: noop, setAttribute: noop, getAttribute: () => null,
  querySelector: () => null, querySelectorAll: () => [], closest: () => null, scrollIntoView: noop, focus: noop, matches: () => false,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }),
})

/** 执行一个面板脚本，返回它注册的视图表；脚本抛错时由调用方的 expect 捕获。 */
async function runPanelScript(file: string) {
  const document = {
    addEventListener: noop, removeEventListener: noop, createElement: element, getElementById: () => null,
    querySelector: () => null, querySelectorAll: () => [], body: element(), documentElement: element(), elementFromPoint: () => null,
  }
  const window: Record<string, unknown> = {
    location: { search: '', pathname: '/' }, addEventListener: noop, removeEventListener: noop,
    innerWidth: 1280, innerHeight: 800, setTimeout, clearTimeout, confirm: () => true, prompt: () => '',
    matchMedia: () => ({ matches: false, addEventListener: noop }), localStorage: { getItem: () => null, setItem: noop },
  }
  const code = await readFile(new URL(`../panel/${file}`, import.meta.url), 'utf8')
  // eslint-disable-next-line no-new-func -- 面板脚本是浏览器 IIFE，这里只给它最小全局环境
  new Function('window', 'document', 'location', code)(window, document, (window as { location: unknown }).location)
  return window
}

describe('视频剪辑面板脚本', () => {
  it('editor-core 在浏览器环境暴露核心 API', async () => {
    const window = await runPanelScript('editor-core.js')
    const core = window.EditorCore as Record<string, unknown>
    expect(typeof core.addClip).toBe('function')
    expect(typeof core.trimClip).toBe('function')
  })

  it('editor 脚本无语法/加载错误', async () => {
    // core.js 未加载时 editor.js 提前返回；只要不抛错即说明脚本本身可解析执行。
    await expect(runPanelScript('editor.js')).resolves.toBeDefined()
  })
})
