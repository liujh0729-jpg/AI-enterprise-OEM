import { describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.ts'

// 与宿主 api.ts 的 ECOSYSTEM_PANEL_IDS 对齐；client 测试不跨平面 import host 源。
const WORLD_PANEL_ID = 'awbotdsh-intelligent-ecosystem-world'
const APP_CENTER_PANEL_ID = 'awbotdsh-intelligent-ecosystem-appcenter'

interface Registered {
  name: string
  id?: string
  key?: string
}

function fakeCtx (registrations: Registered[]): unknown {
  return {
    effect: (fn: () => unknown) => { fn() },
    on: () => () => {},
    locale: {
      register: vi.fn(),
      bind: () => (key: string) => key,
      subscribe: () => () => {},
      getLocale: () => ({ active: 'zh' }),
    },
    slots: {
      inject: (_name: string, fn: () => void) => { fn() },
      register: (spec: Registered) => {
        registrations.push(spec)
        return () => {}
      },
    },
  }
}

describe('insight client entry', () => {
  it('registers the workbench, sidebar and settings slots with locale bindings', () => {
    const registrations: Registered[] = []
    apply(fakeCtx(registrations) as never)
    const names = registrations.map(item => item.name)
    expect(names).toContain('main')
    expect(names).toContain('sidebar.panellist')
    // 知识库与 P2P 设置收进基础设置卡片；数字分身已下线，不再占用设置卡片或输入行。
    expect(registrations.find(item => item.id === 'awbotdsh-knowledge')).toMatchObject({ name: 'settings.app.general', order: 4 })
    expect(registrations.find(item => item.id === 'awbotdsh-intelligent-work-p2p')).toMatchObject({ name: 'settings.app.general', order: 5 })
    expect(registrations.some(item => item.id === 'awbotdsh-persona')).toBe(false)
    expect(registrations.find(item => item.name === 'main')?.key).toBe('awbotdsh-intelligent-work')
  })

  it('keeps the merged marketing workbench reachable from the sidebar', () => {
    const registrations: Registered[] = []
    apply(fakeCtx(registrations) as never)
    const panels = registrations.filter(item => item.id === 'awbotdsh-intelligent-work-marketing' || item.key === 'awbotdsh-intelligent-work-marketing')
    // 应用设置只留基础设置卡片；营销工具没有独立设置入口，出口在智慧工作里。
    expect(panels.map(item => item.name).sort()).toEqual(['main', 'sidebar.panellist'])
  })

  it('registers the world settings card as the only application settings entry', () => {
    const registrations: Registered[] = []
    apply(fakeCtx(registrations) as never)
    const settings = registrations.filter(item => item.name === 'settings.app.application')
    expect(settings.map(item => item.id)).toEqual(['awbotdsh-intelligent-ecosystem-world-settings'])
  })

  it('gives the daily workbench its own sidebar panel', () => {
    const registrations: Registered[] = []
    apply(fakeCtx(registrations) as never)
    const panels = registrations.filter(item => item.id === 'awbotdsh-intelligent-work-daily' || item.key === 'awbotdsh-intelligent-work-daily')
    expect(panels.map(item => item.name).sort()).toEqual(['main', 'sidebar.panellist'])
    // 日常工作只挂左侧菜单，不再挤进智慧工作的设置页。
    expect(panels.some(item => item.name === 'settings.app.application')).toBe(false)
  })

  it('keeps the app center out of the host sidebar: it is a section of the world shell', () => {
    const registrations: Registered[] = []
    apply(fakeCtx(registrations) as never)
    const appCenter = APP_CENTER_PANEL_ID
    // 应用中心并入小世界左侧导航，不再占用宿主的侧栏入口或独立主面板。
    expect(registrations.some(item => item.name === 'sidebar.panellist' && item.id === appCenter)).toBe(false)
    expect(registrations.some(item => item.name === 'main' && item.key === appCenter)).toBe(false)
    // 宿主面板表里保留 world：世界仍是一个真正的 main / sidebar.panellist 入口。
    expect(registrations.some(item => item.name === 'main' && item.key === WORLD_PANEL_ID)).toBe(true)
  })
})
