// @vitest-environment jsdom
/**
 * 合并后的 api-link 客户端入口：仍导出 apply/inject，并把「AI 处理」面作为子插件挂载，
 * 在右栏服务就绪后提供全局 aiSurface 服务（页面登记、按钮状态与标签快照）。
 */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { describe, expect, it, vi } from 'vitest'
import { apply, AI_SURFACE_ID, inject } from '../src/client/index.ts'

type TabSpec = { id: string; kind: string; title: () => string; multiple?: boolean }

/** 最小客户端上下文：locale、slots、uiWorkspace 与右栏服务替身。 */
async function mount(): Promise<{
  ctx: Context
  slots: Array<{ name: string; key?: string }>
  tabs: TabSpec[]
  opened: Array<{ kind: string; params: Record<string, unknown> }>
  closed: Array<{ sessionId: string; tabId: string }>
  selectedPanels: Array<string | null>
}> {
  const ctx = new Context()
  const slots: Array<{ name: string; key?: string }> = []
  const tabs: TabSpec[] = []
  const opened: Array<{ kind: string; params: Record<string, unknown> }> = []
  const closed: Array<{ sessionId: string; tabId: string }> = []
  const selectedPanels: Array<string | null> = []
  const sourceTabs = { getSnapshot: () => [], subscribe: () => () => {} }
  let activePanelId: string | null = 'daily-work'
  const sessionSource = { getSnapshot: () => ({ key: 's1' }), subscribe: () => () => {} }
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('uiWorkspace', { startSession: vi.fn() } as never)
  ctx.provide('uiSession', { adapter: { current: sessionSource } } as never)
  ctx.provide('layout', {
    panelInfo: { getSnapshot: () => ({ activePanelId }) },
    selectPanel: (panelId: string | null) => { activePanelId = panelId; selectedPanels.push(panelId) },
  } as never)
  ctx.provide('slots', {
    inject(_name: string, setup: () => unknown) { setup(); return () => {} },
    register(options: { name: string; key?: string }) {
      slots.push(options)
      return () => {}
    },
  } as never)
  ctx.provide('sidebarRight', {
    openTabs: sourceTabs,
    mounted: { getSnapshot: () => undefined },
    openTabIn: (sessionId: string, kind: string, options: { params: Record<string, unknown> }) => {
      opened.push({ kind, params: options.params })
      void sessionId
    },
    closeIn: (sessionId: string, tabId: string) => { closed.push({ sessionId, tabId }) },
  } as never)
  ctx.provide('sidebarRightTabs', {
    register: (spec: TabSpec) => { tabs.push(spec); return () => {} },
  } as never)
  await ctx.plugin({ inject: [...inject], apply }).await()
  return { ctx, slots, tabs, opened, closed, selectedPanels }
}

describe('api-link client entry', () => {
  it('keeps the apply/inject exports and provides the aiSurface service', async () => {
    expect(typeof apply).toBe('function')
    expect(inject).toEqual(expect.arrayContaining(['slots', 'locale', 'uiWorkspace']))
    const { ctx, slots, tabs, opened, selectedPanels } = await mount()
    const facade = ctx.get('aiSurface') as {
      registerPage: (page: { kind: string; title: () => string; render: () => null }) => () => void
      button: () => { active: (kind: string) => boolean; enabled: boolean; open: (target: { kind: string; title: string }) => void }
      framePage: (spec: { kind: string; src: string; title: () => string }) => { kind: string }
      tabs: { getSnapshot: () => readonly unknown[] }
    } | undefined
    expect(facade).toBeDefined()
    const dispose = facade!.registerPage({ kind: 'demo', title: () => '演示页', render: () => null })
    expect(tabs).toEqual([expect.objectContaining({ id: `${AI_SURFACE_ID}:demo`, kind: 'demo' })])
    expect(tabs[0]?.multiple).toBeUndefined()
    expect(slots).toContainEqual(expect.objectContaining({ name: 'sidebar.right.pane.tab', key: `${AI_SURFACE_ID}:demo` }))
    const button = facade!.button()
    expect(button.enabled).toBe(true)
    expect(button.active('demo')).toBe(false)
    // 全局面板占着主区时，点击先切回会话（三栏），再在当前会话右栏打开页面。
    button.open({ kind: 'demo', title: '演示页' })
    expect(selectedPanels).toEqual([null])
    expect(opened).toEqual([{ kind: 'demo', params: expect.objectContaining({ kind: 'demo', title: '演示页', ownerId: AI_SURFACE_ID }) }])
    expect(facade!.framePage({ kind: 'frame', src: '/x', title: () => 'X' }).kind).toBe('frame')
    expect(facade!.tabs.getSnapshot()).toEqual([])
    dispose()
  })
})
