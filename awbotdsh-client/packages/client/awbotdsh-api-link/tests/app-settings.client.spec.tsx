// @vitest-environment jsdom
/**
 * 设置 → 应用设置：两组卡片都要出现。
 * 应用卡片由各插件注册在 settings.app.application 上；这一组曾经被整组下线，
 * 创作卡（模型分类设置）随之无法进入，所以这里锁住分组与内嵌渲染。
 */
import { createElement as h, type ReactElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppSettings, type AppCardRow, type AppSettingsProps } from '../src/client/settings/app-settings.tsx'

afterEach(cleanup)

const card = (id: string, label: string): AppCardRow => ({ id, label })

/** AppSettings 的派生 props 只在本组件渲染时需要：手动给出等价的最小实现。 */
function renderAppSettings(general: AppCardRow[], application: AppCardRow[]) {
  const renderSlot = vi.fn((..._args: unknown[]) => h('div', { 'data-testid': 'slot-body' }))
  const t = (key: string) => key
  const element = h(AppSettings, {
    t,
    close: vi.fn(),
    useAppCards: () => ({ general, application }),
    renderSlot,
  } as unknown as AppSettingsProps) as ReactElement
  render(element)
  return { renderSlot }
}

describe('settings app cards', () => {
  it('renders the application group next to the general group', () => {
    renderAppSettings([card('awbotdsh-api-link', '接口')], [card('awbotdsh-media', '创作')])
    expect(screen.getByText('app.general')).toBeTruthy()
    expect(screen.getByText('app.application')).toBeTruthy()
    expect(screen.getByText('接口')).toBeTruthy()
    expect(screen.getByText('创作')).toBeTruthy()
  })

  it('mounts an application card through settings.app.application', () => {
    const { renderSlot } = renderAppSettings([], [card('awbotdsh-media', '创作')])
    fireEvent.click(screen.getByText('创作'))
    expect(renderSlot).toHaveBeenCalledWith('settings.app.application', expect.anything(), { only: 'awbotdsh-media' })
  })

  it('mounts a general card through settings.app.general', () => {
    const { renderSlot } = renderAppSettings([card('awbotdsh-api-link', '接口')], [card('awbotdsh-media', '创作')])
    fireEvent.click(screen.getByText('接口'))
    expect(renderSlot).toHaveBeenCalledWith('settings.app.general', expect.anything(), { only: 'awbotdsh-api-link' })
  })

  it('shows the empty state only when both groups are empty', () => {
    renderAppSettings([], [])
    expect(screen.queryByText('app.application')).toBeNull()
    expect(screen.getByText('app.empty')).toBeTruthy()
  })
})
