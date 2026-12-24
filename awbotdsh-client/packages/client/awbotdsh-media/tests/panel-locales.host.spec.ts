// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { beforeAll, describe, expect, it } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const localesSource = readFileSync(resolve(panelDir, 'locales.js'), 'utf8')
const coreSource = readFileSync(resolve(panelDir, 'core.js'), 'utf8')

type Dictionary = Record<string, string>
interface PanelApi {
  app: HTMLElement
  locale: string
  render(): void
  runtimeText(value: unknown, status?: number): string
  errorCodeOf(message: unknown, status?: number): string
  setLocale(locale: string): void
  t(key: string, params?: Record<string, string>): string
}
interface PanelWindow {
  /** 内部主名；`DramaLocales` 是 `CreationLocales` 的兼容别名。 */
  CreationLocales?: { zh: Dictionary; en: Dictionary }
  /** 旧名，仅为兼容既有面板脚本保留。 */
  DramaLocales: { zh: Dictionary; en: Dictionary }
  DramaPanel: PanelApi
  addEventListener(type: string, listener: (event: MessageEvent) => void): void
  parent: { postMessage(data: unknown, origin: string): void }
}

let runtimeWindow: PanelWindow

function panelWindow(): PanelWindow {
  return runtimeWindow
}

/** 优先读内部主名 `CreationLocales`，回退旧名 `DramaLocales`。 */
function panelLocales(): { zh: Dictionary; en: Dictionary } {
  return panelWindow().CreationLocales ?? panelWindow().DramaLocales
}

describe('drama panel locale runtime', () => {
  it('keeps CreationLocales as the alias of the legacy DramaLocales', () => {
    expect(panelWindow().CreationLocales).toBe(panelWindow().DramaLocales)
  })

  it('keeps Chinese and English keys and placeholders aligned', () => {
    const { zh, en } = panelLocales()
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
    const placeholders = (text: string): string[] => [...text.matchAll(/\{([^{}]+)\}/gu)].map(match => match[1]!).sort()
    for (const key of Object.keys(zh)) {
      expect(zh[key]!.trim(), key).not.toBe('')
      expect(en[key]!.trim(), key).not.toBe('')
      expect(placeholders(en[key]!), key).toEqual(placeholders(zh[key]!))
    }
  })

  beforeAll(() => {
    document.body.innerHTML = '<div id="app"></div>'
    runtimeWindow = {
      addEventListener() {},
      parent: { postMessage() {} },
    } as unknown as PanelWindow
    runInNewContext(localesSource + '\n;\n' + coreSource, {
      window: runtimeWindow,
      document,
      location: window.location,
      setTimeout,
      clearTimeout,
    })
  })

  it('uses project-neutral creation copy in Chinese and English', () => {
    const { zh, en } = panelLocales()
    expect(zh['create.heading']).toBe('新建项目')
    expect(zh['projects.new']).toBe('新建项目')
    expect(zh['projects.empty']).toContain('还没有项目')
    expect(zh['projects.empty']).not.toContain('短剧项目')
    expect(en['create.heading']).toBe('New project')
    expect(en['projects.new']).toBe('New project')
    expect(en['projects.empty']).toContain('No projects yet')
    expect(en['projects.empty']).not.toContain('drama projects')
  })

  it('3D 模型分类文案中英文成对存在', () => {
    const { zh, en } = panelLocales()
    expect(zh['models.category.threeD']).toBe('3D 模型')
    expect(en['models.category.threeD']).toBe('3D model')
    expect(zh['models.category.threeD']).not.toBe('')
    expect(en['models.category.threeD']).not.toBe('')
  })

  it('translates known backend diagnostics and preserves unknown diagnostics verbatim', () => {
    const panel = panelWindow().DramaPanel
    panel.setLocale('en')
    expect(panel.t('app.name')).toBe(panelLocales().en['app.name'])
    expect(panel.runtimeText('小说解析')).toBe('Parse novel')
    expect(panel.runtimeText('进行中')).toBe('In progress')
    expect(panel.runtimeText('provider returned diagnostic 42')).toBe('provider returned diagnostic 42')
    panel.setLocale('zh')
    expect(panel.runtimeText('Novel parsed')).toBe('小说解析完成')
  })

  it('把已知服务端诊断映射成稳定错误码，未知状态不归类', () => {
    const panel = panelWindow().DramaPanel
    expect(panel.errorCodeOf('仅宿主所有者可访问「创作」')).toBe('forbidden')
    expect(panel.errorCodeOf('', 401)).toBe('unauthorized')
    expect(panel.errorCodeOf('', 403)).toBe('forbidden')
    expect(panel.errorCodeOf('', 404)).toBe('notFound')
    expect(panel.errorCodeOf('', 409)).toBe('conflict')
    expect(panel.errorCodeOf('尚未配置文本模型：请在设置里选择')).toBe('modelMissing')
    expect(panel.errorCodeOf('媒体网关尚未接入')).toBe('gatewayNotConnected')
    expect(panel.errorCodeOf('任务 job_1 已取消')).toBe('cancelled')
    expect(panel.errorCodeOf('上游 504 Gateway Timeout', 504)).toBe('timeout')
    expect(panel.errorCodeOf('provider returned diagnostic 42')).toBe('')
    expect(panel.errorCodeOf('', 400)).toBe('')
    expect(panel.errorCodeOf(null, undefined)).toBe('')
  })

  it('已知错误码按 code 取 i18n，精确文案保持原翻译，未知文案原样透传', () => {
    const panel = panelWindow().DramaPanel
    panel.setLocale('en')
    expect(panel.runtimeText('媒体网关尚未接入')).toBe(panelLocales().en['runtime.error.code.gatewayNotConnected'])
    expect(panel.runtimeText('服务端拒绝访问', 403)).toBe(panelLocales().en['runtime.error.code.forbidden'])
    expect(panel.runtimeText('上游请求超时，请重试')).toBe(panelLocales().en['runtime.error.code.timeout'])
    // 既有精确文案仍走原 key，错误码不覆盖它的细节。
    expect(panel.runtimeText('任务已取消')).toBe(panelLocales().en['runtime.error.jobCancelled'])
    expect(panel.runtimeText('provider returned diagnostic 42')).toBe('provider returned diagnostic 42')
    expect(panel.runtimeText('unmapped failure', 400)).toBe('unmapped failure')
    panel.setLocale('zh')
    expect(panel.runtimeText('尚未配置文本模型：请重新选择')).toBe(panelLocales().zh['runtime.error.code.modelMissing'])
  })

  it('preserves drafts, focus, and text selection when the locale changes', () => {
    const panel = panelWindow().DramaPanel
    panel.app.innerHTML = '<textarea id="draft">server copy</textarea><input id="title" value="server title">'
    const draft = document.getElementById('draft') as HTMLTextAreaElement
    draft.value = '用户未保存的故事草稿'
    draft.focus()
    draft.setSelectionRange(2, 7, 'backward')
    const title = document.getElementById('title') as HTMLInputElement
    title.value = '用户未保存的标题'
    panel.render = () => {
      panel.app.innerHTML = '<textarea id="draft">server copy</textarea><input id="title" value="server title">'
    }

    panel.setLocale('en')

    expect(panel.locale).toBe('en')
    expect(document.documentElement.lang).toBe('en')
    expect(document.title).toBe(panelLocales().en['document.title'])
    expect((document.getElementById('draft') as HTMLTextAreaElement).value).toBe('用户未保存的故事草稿')
    expect((document.getElementById('title') as HTMLInputElement).value).toBe('用户未保存的标题')
    expect(document.activeElement?.id).toBe('draft')
    expect(draft.selectionStart).toBe(2)
    expect(draft.selectionEnd).toBe(7)
    expect(draft.selectionDirection).toBe('backward')
  })
})
