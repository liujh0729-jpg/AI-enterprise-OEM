// @vitest-environment jsdom
/**
 * 面板 postMessage 协议只有一个事实来源：面板运行时读 `panel/core.js` 的
 * `DP.PROTOCOL`，宿主侧读 `src/client/protocol.ts` 的 `PANEL_MESSAGES`。
 *
 * `DP.PROTOCOL` 由 `scripts/generate-panel-protocol.mjs` 从源生成，本文件校验：
 * - 生成块与源一致（防止产物腐烂，改了源忘了重新生成会失败）；
 * - 面板脚本运行时的协议表等于源；
 * - 面板发送方只用常量，消息名字面量在 panel 里只出现在生成块一次。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { PANEL_MESSAGES } from '../src/client/protocol.ts'
// 生成脚本是面板工具链的一部分，测试直接复用它渲染的块，不另写一份生成逻辑。
import { applyProtocolBlock, renderProtocolBlock } from '../scripts/generate-panel-protocol.mjs'

const panelDir = resolve(import.meta.dirname, '../panel')
const coreSource = readFileSync(resolve(panelDir, 'core.js'), 'utf8')

interface PanelWindow {
  DramaPanel?: { PROTOCOL: Record<string, string> }
  addEventListener(): void
  parent: { postMessage(): void }
}

/** 只加载 core.js：协议表在脚本装载时即挂到 `window.DramaPanel`。 */
function bootPanel(): PanelWindow {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer"></div>'
  const runtimeWindow: PanelWindow = { addEventListener() {}, parent: { postMessage() {} } }
  runInNewContext(coreSource, {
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
function panelSources(): Array<{ file: string; source: string }> {
  const files = readdirSync(panelDir, { recursive: true, encoding: 'utf8' })
  return files
    .filter(file => file.endsWith('.js'))
    .map(file => ({ file, source: readFileSync(resolve(panelDir, file), 'utf8') }))
}

describe('面板协议常量单一来源', () => {
  it('core.js 的生成块与 protocol.ts 一致（过期产物即失败）', async () => {
    const block = await renderProtocolBlock()
    expect(coreSource).toContain(block)
    // 整份文件按源重新生成后逐字节相同：块之外没有手写消息名。
    await expect(applyProtocolBlock(coreSource)).resolves.toBe(coreSource)
  })

  it('生成块带「请勿手改」标记', () => {
    expect(coreSource).toContain('@generated protocol:start')
    expect(coreSource).toContain('请勿手改')
  })

  it('面板运行时的 DP.PROTOCOL 与 client 的 PANEL_MESSAGES 完全一致', () => {
    const panel = bootPanel().DramaPanel
    if (panel === undefined) throw new Error('panel core did not install window.DramaPanel')
    expect(panel.PROTOCOL).toEqual(PANEL_MESSAGES)
  })

  it('面板发送方只读 DP.PROTOCOL：events.js 不出现消息名字面量', () => {
    const events = panelSources().find(entry => entry.file === 'events.js')
    if (events === undefined) throw new Error('panel/events.js missing')
    for (const name of Object.values(PANEL_MESSAGES)) {
      expect(events.source.includes(name), `${name} in events.js`).toBe(false)
    }
    expect(events.source).toContain('DP.PROTOCOL.openTools')
    expect(events.source).toContain('DP.PROTOCOL.openComfyUI')
    expect(events.source).toContain('DP.PROTOCOL.openComputeSettings')
    expect(events.source).toContain('DP.PROTOCOL.openStage')
    expect(events.source).toContain('DP.PROTOCOL.openImageEditor')
  })

  it('每个消息名在面板脚本里只出现一次（唯一生成块）', () => {
    const sources = panelSources()
    for (const name of Object.values(PANEL_MESSAGES)) {
      const uses = sources.reduce((total, entry) => total + entry.source.split(name).length - 1, 0)
      expect(uses, name).toBe(1)
    }
  })
})
