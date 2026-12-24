// @vitest-environment jsdom
// 右栏「AI 处理」页面：宿主把指定 id 的文档投递过来后，编辑器要直接打开那份文档。
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runScript = (source: string): void => {
  window.eval(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    .outputText
    .replace(/^export \{\};?[ \t]*\r?\n?/gm, ''))
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => data }
}

const panelDir = (): string => {
  const dir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'app.ts')))
  if (!dir) throw new Error('panel directory not found')
  return dir
}

const deckFixture = {
  id: 7,
  title: '被投递的演示',
  styleId: 'swiss-minimal',
  slides: [{ id: 's1', kind: 'cover', background: '', speakerNotes: '', elements: [] }],
  width: 960,
  height: 540,
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
  vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.documentElement.classList.remove('in-ai-side')
  window.history.pushState({}, '', '/intelligent-work')
})

describe('AI side document handoff', () => {
  it('opens the delivered PPT deck inside the side pane editor', async () => {
    const dir = panelDir()
    const locales = await readFile(join(dir, 'locales.ts'), 'utf8')
    const pptEditor = await readFile(join(dir, 'ppt-editor.ts'), 'utf8')
    const daily = await readFile(join(dir, 'daily-views.ts'), 'utf8')
    const app = await readFile(join(dir, 'app.ts'), 'utf8')
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      requests.push(url)
      if (url.includes('/daily/ppt/project?')) return json(deckFixture)
      if (url.includes('/daily/ppt/styles')) return json([{ id: 'swiss-minimal', name: '瑞士极简', colors: { background: '#FFFFFF', text: '#111111', accent: '#E0322B', primary: '#111111', secondary: '#555555' } }])
      return json({})
    }))
    window.history.pushState({}, '', '/intelligent-work/daily?view=ppt&aiSurface=side')
    runScript(locales)
    runScript(pptEditor)
    runScript(daily)
    runScript(app)
    await flush()
    expect(document.body.textContent).toContain('演示文稿')

    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'awbotdsh-intelligent-work:open-document-in-side', what: 'ppt', id: 7 },
      origin: window.location.origin,
      source: window.parent,
    }))
    await flush()

    expect(requests.some(url => url.includes('/daily/ppt/project?') && url.includes('id=7'))).toBe(true)
    const title = document.querySelector<HTMLInputElement>('.pp2-title-input')
    expect(title).not.toBeNull()
    expect(title?.value).toBe('被投递的演示')
  })
})
