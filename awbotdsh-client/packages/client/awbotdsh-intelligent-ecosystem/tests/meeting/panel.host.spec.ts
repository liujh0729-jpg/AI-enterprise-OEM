// @vitest-environment jsdom
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runScript = (source: string): void => {
  window.eval(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText)
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

const STATE = {
  types: { video: 6, screen: 8, voice: 12 },
  capacity: null,
  baseUrl: 'http://127.0.0.1:8123',
  identity: { available: true, peerId: 'a'.repeat(40), publicKey: 'x' },
  meeting: null,
  invites: [],
  participants: [],
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => data }
}

const SELF = { peerId: 'b'.repeat(40), name: '主持', seq: 1 }
const ROOM = {
  token: 't'.repeat(64),
  meeting: { id: 'm1', type: 'video', title: '周会', capacity: 6 },
  self: SELF,
  participants: [SELF],
  sharer: null,
  iceServers: [],
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const text = String(url)
    if (text.includes('meeting/state')) return json(STATE)
    if (text.includes('meeting/create')) return json({ ...STATE, capacity: 6, meeting: ROOM.meeting })
    if (text.includes('meeting/join-self')) return json(ROOM)
    if (text.includes('awbotdsh-meeting/poll')) return json({ cursor: 0, messages: [], participants: [SELF], meeting: ROOM.meeting, self: SELF, sharer: null, iceServers: [] })
    if (text.includes('daily/skills') || text.includes('daily/knowledge-projects')) return json([])
    return json({})
  }))
  vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('会议面板', () => {
  it('日常工作出现会议卡片，进入后必须先选类型', async () => {
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the meeting panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const meeting = await readFile(join(panelDir, 'meeting-views.ts'), 'utf8')
    const daily = await readFile(join(panelDir, 'daily-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    window.history.pushState({}, '', '/intelligent-work/daily')
    runScript(locales)
    runScript(meeting)
    runScript(daily)
    runScript(app)
    await flush()

    const card = [...document.querySelectorAll<HTMLElement>('.feature-card')]
      .find(node => node.querySelector('h3')?.textContent === '会议')
    if (!card) throw new Error('meeting card missing')
    card.querySelector('button')?.click()
    await flush()

    expect(document.body.textContent).toContain('创建会议')
    const types = [...document.querySelectorAll<HTMLElement>('.meeting-type')]
    expect(types.map(node => node.querySelector('strong')?.textContent)).toEqual(['视频会议', '投屏+语音', '纯语音'])
    expect(types[0]?.textContent).toContain('上限 6 人')
    expect(types[1]?.textContent).toContain('上限 8 人')
    expect(types[2]?.textContent).toContain('上限 12 人')

    types[0]?.click()
    await flush()
    expect(document.querySelector('.meeting-type.active')?.textContent).toContain('视频会议')

    const create = [...document.querySelectorAll<HTMLElement>('button')].find(node => node.textContent === '创建会议')
    create?.click()
    await flush()
    const calls = (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
    expect(calls.some(call => String(call[0]).includes('meeting/create'))).toBe(true)
    // 创建成功后自动进入会议室，房间里可以继续邀请。
    expect(document.body.textContent).toContain('周会')
    expect(document.body.textContent).toContain('离开会议')
    expect(document.body.textContent).toContain('邀请')
  })

  it('受邀者粘贴整段邀请信息后自动拆分字段', async () => {
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the meeting panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const meeting = await readFile(join(panelDir, 'meeting-views.ts'), 'utf8')
    const daily = await readFile(join(panelDir, 'daily-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    window.history.pushState({}, '', '/intelligent-work/daily')
    runScript(locales)
    runScript(meeting)
    runScript(daily)
    runScript(app)
    await flush()

    const card = [...document.querySelectorAll<HTMLElement>('.feature-card')]
      .find(node => node.querySelector('h3')?.textContent === '会议')
    card?.querySelector('button')?.click()
    await flush()

    const paste = [...document.querySelectorAll<HTMLTextAreaElement>('textarea')]
      .find(node => (node.placeholder || '').includes('邀请信息'))
    if (!paste) throw new Error('invitation paste box missing')
    paste.value = '【AWBotDSH 会议邀请】\n地址：http://[::1]:8123\n会议号：abc123def456\n邀请码：ABCDE-FGHJK'
    paste.dispatchEvent(new Event('blur'))
    await flush()

    const values = [...document.querySelectorAll<HTMLInputElement>('input')].map(input => input.value)
    expect(values).toContain('http://[::1]:8123')
    expect(values).toContain('abc123def456')
    expect(values).toContain('ABCDE-FGHJK')
  })
})
