// @vitest-environment jsdom
/**
 * 画布模型下拉展示回归：选项显示「渠道 / 模型」，而不是裸模型 id；
 * 原生下拉弹层使用深底浅字，避免暗色画布上不可读。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const source = ['locales.js', 'core.js', 'canvas.js']
  .map(file => readFileSync(resolve(panelDir, file), 'utf8'))
  .join('\n;\n')
const css = readFileSync(resolve(panelDir, 'panel.css'), 'utf8')

interface PanelRuntime {
  state: { mediaModels: unknown }
  mediaModelOptions(kind: string): Array<{ id: string; label: string; channel: string }>
  modelOptionsHtml(kind: string, current: string): string
}

function boot(): PanelRuntime {
  const runtimeWindow = {
    addEventListener() {},
    parent: { postMessage() {} },
    location: window.location,
    localStorage: window.localStorage,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
  }
  runInNewContext(source, {
    window: runtimeWindow,
    document,
    location: window.location,
    setTimeout,
    clearTimeout,
  })
  return (runtimeWindow as unknown as { DramaPanel: PanelRuntime }).DramaPanel
}

describe('画布模型下拉', () => {
  it('选项带渠道名，历史值仍保留', () => {
    const dp = boot()
    dp.state.mediaModels = {
      media: {
        groups: {
          video: [
            { id: 'seedance-1-0', name: '火山引擎 / Seedance 1.0', channel: '火山引擎' },
            { id: 'veo-3', name: '', channel: 'Google' },
          ],
        },
      },
    }
    expect(dp.mediaModelOptions('video')).toEqual([
      { id: 'seedance-1-0', label: '火山引擎 / Seedance 1.0', channel: '火山引擎' },
      { id: 'veo-3', label: 'Google / veo-3', channel: 'Google' },
    ])
    const html = dp.modelOptionsHtml('video', 'legacy-model')
    expect(html).toContain('火山引擎 / Seedance 1.0')
    expect(html).toContain('Google / veo-3')
    expect(html).toContain('legacy-model')
    expect(html).not.toMatch(/>seedance-1-0</u)
  })

  it('原生下拉使用深底浅字', () => {
    expect(css).toContain('select { color-scheme: dark; }')
    expect(css).toMatch(/select option \{[^}]*background-color: #171a24;[^}]*color: #eef2fa;/su)
  })
})
