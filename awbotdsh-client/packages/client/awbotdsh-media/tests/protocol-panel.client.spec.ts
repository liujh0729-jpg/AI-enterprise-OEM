// @vitest-environment jsdom
/**
 * 面板 postMessage 协议只有一个事实来源：面板运行时读 `panel/core.js` 的
 * `DP.PROTOCOL`，宿主侧读 `src/client/protocol.ts` 的 `PANEL_MESSAGES`。
 * 本文件断言两份常量完全一致，并断言面板脚本里不再出现第二份手写字面量；
 * 改名必须同一次改动两边同步，否则这里失败。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { PANEL_MESSAGES } from '../src/client/protocol.ts'

const panelDir = resolve(import.meta.dirname, '../panel')

interface PanelWindow {
  DramaPanel?: { PROTOCOL: Record<string, string> }
  addEventListener(): void
  parent: { postMessage(): void }
}

/** 只加载 core.js：协议表在脚本装载时即挂到 `window.DramaPanel`。 */
function bootPanel(): PanelWindow {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer"></div>'
  const runtimeWindow: PanelWindow = { addEventListener() {}, parent: { postMessage() {} } }
  runInNewContext(readFileSync(resolve(panelDir, 'core.js'), 'utf8'), {
    window: runtimeWindow,
    document,
    location: window.location,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    console,
  })
  return runtimeWindow
}

/** 面板下所有脚本源码（含 nodes/），字面量排查不放过任何一份。 */
function panelSources(): string[] {
  const files = readdirSync(panelDir, { recursive: true, encoding: 'utf8' })
  return files
    .filter(file => file.endsWith('.js'))
    .map(file => readFileSync(resolve(panelDir, file), 'utf8'))
}

describe('面板协议常量单一来源', () => {
  it('panel/core.js 的 DP.PROTOCOL 与 client 的 PANEL_MESSAGES 完全一致', () => {
    const panel = bootPanel().DramaPanel
    if (panel === undefined) throw new Error('panel core did not install window.DramaPanel')
    expect(panel.PROTOCOL).toEqual(PANEL_MESSAGES)
  })

  it('每个消息名在面板脚本里只出现一次（唯一常量表）', () => {
    const sources = panelSources()
    for (const name of Object.values(PANEL_MESSAGES)) {
      const uses = sources.reduce((total, source) => total + source.split(name).length - 1, 0)
      expect(uses, name).toBe(1)
    }
  })

  it('保留旧面板兼容的消息名与字段', () => {
    // 旧面板只认识这两个名字，改名会静默断掉宿主握手。
    expect(PANEL_MESSAGES.ready).toBe('awbotdsh-media:ready')
    expect(PANEL_MESSAGES.theme).toBe('awbotdsh:theme')
    const panel = bootPanel().DramaPanel
    expect(panel?.PROTOCOL.ready).toBe(PANEL_MESSAGES.ready)
    expect(panel?.PROTOCOL.theme).toBe(PANEL_MESSAGES.theme)
  })
})
