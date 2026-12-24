// @vitest-environment jsdom
/**
 * 消息小铃铛的展示与交互：未读角标、来源标签、空态与已绑定提示、
 * 点击消息回写已读（经本插件 Host 路由），以及左下角账户行的注册与渲染。
 */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { MessageCenterBell } from '../src/client/inbox/message-center.tsx'
import { LinkAccountRow } from '../src/client/account/account-row.tsx'
import { en, zh } from '../src/client/locales.ts'
import type { LinkBrandSnapshot } from '../src/client/account/brand.tsx'
import type { MessageCenterSnapshot } from '../src/inbox/types.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const SNAPSHOT: MessageCenterSnapshot = {
  fetchedAt: '2026-12-08T12:00:00Z',
  unread: 3,
  items: [
    { id: 'platform:7', source: 'platform', category: 'platform', categoryLabel: '平台公告', level: 'info', title: '平台维护', body: '今晚维护', link: '', read: false, createdAt: '2026-12-08T10:00:00Z' },
    { id: 'aiworkin:3:88', source: 'aiworkin', category: 'sns', categoryLabel: 'AIworkin 社交', level: 'info', title: '新私信', body: '你好', link: 'https://aiworkin.test/cn/chat', read: false, createdAt: '2026-12-08T11:00:00Z' },
    { id: 'aipdd:90', source: 'aipdd', category: '', categoryLabel: 'AIPDD', level: 'info', title: '算力到账', body: '', link: '', read: true, createdAt: '2026-12-08T09:00:00Z' },
  ],
  sources: {
    platform: { configured: true, available: true, unread: 2, error: '' },
    aipdd: { configured: true, available: true, unread: 1, error: '' },
  },
}

// 测试只覆盖中文文案；字典键完整，断言到组件要求的命名空间翻译签名。
// 按 `{name}` 占位替换参数，与运行时的插值口径一致。
const t = ((key: keyof typeof zh, params?: Record<string, unknown>): string =>
  zh[key].replace(/\{(\w+)\}/g, (_match, name: string) => name in (params ?? {}) ? String(params?.[name]) : `{${name}}`)
) as TranslateNS<'awbotdshApiLink'>

function mountBell(snapshot: MessageCenterSnapshot, refresh = vi.fn()): void {
  const source = { getSnapshot: () => snapshot, subscribe: () => () => {} }
  render(<MessageCenterBell useMessages={selector => selector(source.getSnapshot())} refresh={refresh} t={t} />)
}

describe('消息小铃铛', () => {
  it('未读时显示角标，展开后按来源列出消息', () => {
    mountBell(SNAPSHOT)
    expect(screen.getByRole('button', { name: zh['bell.open'] }).textContent).toContain('3')
    fireEvent.click(screen.getByRole('button', { name: zh['bell.open'] }))
    expect(screen.getByRole('dialog', { name: zh['bell.title'] })).toBeTruthy()
    expect(screen.getByText('平台维护')).toBeTruthy()
    expect(screen.getByText('新私信')).toBeTruthy()
    expect(screen.getByText('算力到账')).toBeTruthy()
    expect(screen.getByText('AIworkin')).toBeTruthy()
    expect(screen.getByText('AIPDD')).toBeTruthy()
  })

  it('未绑定任何来源时给出引导，而不是空列表', () => {
    mountBell({
      fetchedAt: '', unread: 0, items: [],
      sources: {
        platform: { configured: false, available: false, unread: 0, error: '' },
        aipdd: { configured: false, available: false, unread: 0, error: '' },
      },
    })
    fireEvent.click(screen.getByRole('button', { name: zh['bell.open'] }))
    expect(screen.getByText(zh['bell.notBound'])).toBeTruthy()
  })

  it('已绑定但无消息时显示空态', () => {
    mountBell({ fetchedAt: 'x', unread: 0, items: [], sources: SNAPSHOT.sources })
    fireEvent.click(screen.getByRole('button', { name: zh['bell.open'] }))
    expect(screen.getByText(zh['bell.empty'])).toBeTruthy()
  })

  it('点击未读消息先回写已读，并在弹层内展示详情而不直接打开链接', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ read: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const open = vi.fn()
    vi.stubGlobal('open', open)
    const refresh = vi.fn()
    mountBell(SNAPSHOT, refresh)
    fireEvent.click(screen.getByRole('button', { name: zh['bell.open'] }))
    fireEvent.click(screen.getByText('新私信'))
    await waitFor(() => { expect(refresh).toHaveBeenCalled() })
    expect(fetchMock).toHaveBeenCalledWith('/api/platform/link/messages/read', expect.objectContaining({ method: 'POST' }))
    expect(open).not.toHaveBeenCalled()
    const detail = screen.getByRole('article', { name: zh['bell.detail.title'] })
    expect(detail.textContent).toContain('新私信')
    expect(detail.textContent).toContain('你好')
    fireEvent.click(screen.getByRole('button', { name: zh['bell.detail.open'] }))
    expect(open).toHaveBeenCalledWith('https://aiworkin.test/cn/chat', '_blank', 'noopener,noreferrer')
  })

  it('已读消息点开不再回写；无链接时不显示打开按钮；返回后回到列表', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ read: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    mountBell(SNAPSHOT)
    fireEvent.click(screen.getByRole('button', { name: zh['bell.open'] }))
    fireEvent.click(screen.getByText('算力到账'))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByRole('article', { name: zh['bell.detail.title'] }).textContent).toContain(zh['bell.detail.noBody'])
    expect(screen.queryByRole('button', { name: zh['bell.detail.open'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: zh['bell.detail.back'] }))
    expect(screen.queryByRole('article', { name: zh['bell.detail.title'] })).toBeNull()
    expect(screen.getByText('新私信')).toBeTruthy()
  })

  it('来源不可用时在底部说明原因', () => {
    mountBell({
      ...SNAPSHOT,
      sources: {
        platform: { configured: true, available: true, unread: 0, error: '' },
        aipdd: { configured: true, available: false, unread: 0, error: 'AIPDD API Key 无效或已过期' },
      },
    })
    fireEvent.click(screen.getByRole('button', { name: zh['bell.open'] }))
    expect(screen.getByText(/AIPDD API Key 无效或已过期/)).toBeTruthy()
  })
})

describe('左下角账户行', () => {
  const emptyMessages = { ...SNAPSHOT, unread: 0, items: [] }
  const BOUND: LinkBrandSnapshot = { identified: true, loggedIn: true, username: '张三', avatarUrl: 'https://p.test/a.png' }
  const UNBOUND: LinkBrandSnapshot = { identified: false, loggedIn: false, username: '', avatarUrl: '' }

  const mount = (brand: LinkBrandSnapshot, openSettings = vi.fn(), wide = true): void => {
    const brandSource = { getSnapshot: () => brand, subscribe: () => () => {} }
    const msgSource = { getSnapshot: () => emptyMessages, subscribe: () => () => {} }
    render(createElement(LinkAccountRow, {
      wide,
      settingsOpen: false,
      openSettings,
      useLinkBrand: (selector: (value: LinkBrandSnapshot) => unknown) => selector(brandSource.getSnapshot()),
      useMessages: (selector: (value: MessageCenterSnapshot) => unknown) => selector(msgSource.getSnapshot()),
      usePanelInfo: (selector: (info: { activePanelId: string | null }) => unknown) => selector({ activePanelId: 'awbotdsh-media' }),
      refresh: () => {},
      t,
    } as never))
  }

  it('把账户行注册进 settings.launcher 并压过内核账号菜单，旧的独立挂载点已移除', async () => {
    const ctx = new Context()
    const entries: Array<{ options: { name: string; id?: string; order?: number; priority?: number; inject?: () => unknown }; component: unknown }> = []
    ctx.provide('locale', new LocaleRuntime(ctx))
    ctx.provide('uiWorkspace', { startSession: vi.fn() } as never)
    ctx.provide('slots', {
      inject(_name: string, setup: () => unknown) { setup(); return () => {} },
      register(options: { name: string }, component: unknown, injectFn?: () => unknown) {
        entries.push({ options: injectFn === undefined ? options : { ...options, inject: injectFn }, component })
        return () => {}
      },
    } as never)
    await ctx.plugin({ inject: [...inject], apply }).await()
    const entry = entries.find(candidate => candidate.options.name === 'settings.launcher')
    expect(entry?.options.priority).toBe(-1)
    const injected = entry?.options.inject?.() as { hooks?: { linkBrand?: unknown; messages?: unknown }; refresh?: unknown } | undefined
    expect(injected?.hooks?.linkBrand).toBeTruthy()
    expect(injected?.hooks?.messages).toBeTruthy()
    expect(typeof injected?.refresh).toBe('function')
    // The feedback trigger rides the settings header action list after the
    // open-configuration action (order 0), not the account row.
    const feedback = entries.find(candidate => candidate.options.name === 'settings.action' && candidate.options.id === 'awbotdsh-feedback')
    expect(feedback?.options.order).toBeGreaterThan(0)
    for (const gone of ['sidebar.footer.action', 'conversation.session.header.utilities']) {
      expect(entries.some(candidate => candidate.options.name === gone)).toBe(false)
    }
  })

  it('已登录显示用户名，铃铛排在其右侧且账号行不再含提建议按钮', () => {
    mount(BOUND)
    expect(screen.getByText('张三')).toBeTruthy()
    const bell = screen.getByRole('button', { name: zh['bell.open'] })
    const account = screen.getByRole('button', { name: zh['account.menu'] })
    const row = account.closest('div')
    expect(row?.contains(bell)).toBe(true)
    expect(screen.queryByRole('button', { name: zh['feedback.open'] })).toBeNull()
    const all: HTMLElement[] = Array.from(row?.querySelectorAll('button') ?? [])
    expect(all.indexOf(account)).toBeLessThan(all.indexOf(bell))
  })

  it('未绑定显示提示；菜单里可直达设备绑定页', () => {
    const openSettings = vi.fn()
    mount(UNBOUND, openSettings)
    expect(screen.getByText(zh['account.unbound'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['account.menu'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: zh['account.bind'] }))
    expect(openSettings).toHaveBeenCalledWith('account')
    expect(screen.queryByRole('menuitem', { name: zh['account.unbind'] })).toBeNull()
  })

  it('已登录时菜单提供解除绑定：调用 Host 路由并广播刷新事件', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const dispatched = vi.fn((_event: Event) => true)
    window.dispatchEvent = dispatched
    mount(BOUND)
    fireEvent.click(screen.getByRole('button', { name: zh['account.menu'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: zh['account.unbind'] }))
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/platform/link/unbind', expect.objectContaining({ method: 'POST' }))
    })
    expect(dispatched.mock.calls.some(([event]) => (event).type === 'awbotdsh-link-changed')).toBe(true)
  })

  it('折叠轨道隐藏用户名文本', () => {
    mount(BOUND, vi.fn(), false)
    expect(screen.queryByText('张三')).toBeNull()
    expect(screen.getByRole('button', { name: zh['bell.open'] })).toBeTruthy()
  })

  it('中英文字典键位一致', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })
})
