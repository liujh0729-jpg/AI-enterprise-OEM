// @vitest-environment jsdom
/**
 * 「接单面板」复刻的渲染测试：锁住事实格文案、心跳状态、分数卡与接单总闸的交互。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcceptancePanel, acceptanceLocale, type AcceptancePanelProps } from '../../src/client/local-compute/acceptance-panel.tsx'

afterEach(() => { cleanup() })

const zh = acceptanceLocale.zh
const t = (key: string, params?: Record<string, unknown>): string => {
  const template = (zh as Record<string, string>)[key] ?? key
  return params
    ? Object.entries(params).reduce((acc, [name, value]) => acc.split(`{${name}}`).join(String(value)), template)
    : template
}

function props(overrides: Partial<AcceptancePanelProps> = {}): AcceptancePanelProps {
  return {
    t,
    deviceName: 'AWBotDSH 工作站',
    lastHeartbeat: '2026-12-01 10:20:30',
    heartbeatState: 'ok',
    sessionPhase: 'accepting',
    sessionReason: '',
    accepting: true,
    acceptingBusy: false,
    deviceScore: 87,
    reputationScore: null,
    onToggleAccepting: () => {},
    onRefresh: () => {},
    refreshBusy: false,
    ...overrides,
  }
}

describe('接单面板', () => {
  it('渲染设备名、心跳文案与两张分数卡', () => {
    render(<AcceptancePanel {...props()} />)
    expect(screen.getByText('AWBotDSH 工作站')).toBeTruthy()
    expect(screen.getByText('2026-12-01 10:20:30')).toBeTruthy()
    expect(screen.getByText(zh.sessionRunning)).toBeTruthy()
    const device = screen.getByText(zh.deviceScore)
    expect(device).toBeTruthy()
    expect(screen.getByText('87')).toBeTruthy()
    expect(screen.getByText('/100')).toBeTruthy()
    // 信誉分无数据：显示 '-'，且不显示单位。
    const reputation = document.querySelector('[data-score-card="reputation"]')
    expect(reputation?.textContent).toContain('-')
    expect(reputation?.textContent).not.toContain('/100')
  })

  it('心跳确认中显示 ⟳ 与确认文案，失败时显示红色文案与重试', () => {
    const onRefresh = vi.fn()
    const { rerender } = render(<AcceptancePanel {...props({ heartbeatState: 'confirming' })} />)
    expect(screen.getByText(zh.confirmingLatestState)).toBeTruthy()
    expect(screen.getByText('⟳')).toBeTruthy()

    rerender(<AcceptancePanel {...props({ heartbeatState: 'failed', onRefresh })} />)
    expect(screen.getByText(zh.confirmationFailedAt.replace('{time}', '2026-12-01 10:20:30'))).toBeTruthy()
    fireEvent.click(screen.getByText(zh.retry))
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('接单总闸是 switch，反映 aria-checked 并在点击时回调目标值', () => {
    const onToggleAccepting = vi.fn()
    const { rerender } = render(<AcceptancePanel {...props({ onToggleAccepting })} />)
    const gate = screen.getByRole('switch', { name: zh.acceptanceSwitch })
    expect(gate.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(gate)
    expect(onToggleAccepting).toHaveBeenCalledWith(false)

    rerender(<AcceptancePanel {...props({ accepting: false, onToggleAccepting })} />)
    const off = screen.getByRole('switch', { name: zh.acceptanceSwitch })
    expect(off.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(off)
    expect(onToggleAccepting).toHaveBeenLastCalledWith(true)
  })

  it('切换进行中标记忙碌并给出原因，点击仍回调以便上层弹出提示', () => {
    const onToggleAccepting = vi.fn()
    render(<AcceptancePanel {...props({ acceptingBusy: true, onToggleAccepting })} />)
    const gate = screen.getByRole('switch', { name: zh.acceptanceSwitch }) as HTMLInputElement
    expect(gate.getAttribute('aria-disabled')).toBe('true')
    expect(gate.closest('[title]')?.getAttribute('title')).toBe(zh.switchBusyReason)
    fireEvent.click(gate)
    expect(onToggleAccepting).toHaveBeenCalledWith(false)
  })

  it('会话异常原因显示在状态行下方', () => {
    render(<AcceptancePanel {...props({ sessionPhase: 'failed', sessionReason: '连接被拒绝' })} />)
    expect(screen.getByText(zh.sessionFailed)).toBeTruthy()
    expect(screen.getByText(`${zh.sessionError}：连接被拒绝`)).toBeTruthy()
  })

  it('hover 「?」显示分数公式提示框', () => {
    render(<AcceptancePanel {...props()} />)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.mouseEnter(screen.getByRole('img', { name: zh.scoreHelp.replace('{label}', zh.deviceScore) }))
    expect(screen.getByRole('tooltip').textContent).toContain(zh.deviceScoreExplainTitle)
    expect(screen.getByRole('tooltip').textContent).toContain(zh.deviceScoreFormulaItem1)
  })

  it('事实格网格为 5 列模板，卡片高 64px、内边距 7px 10px', () => {
    const { container } = render(<AcceptancePanel {...props()} />)
    const grid = container.querySelector('section > div')
    expect(grid?.getAttribute('style')).toContain(
      'grid-template-columns: repeat(3, minmax(156px, 1fr)) minmax(104px, 0.72fr) minmax(110px, 0.76fr)',
    )
    const deviceCell = screen.getByText(zh.deviceName).parentElement
    const cellStyle = deviceCell?.getAttribute('style') ?? ''
    expect(cellStyle).toContain('height: 64px')
    expect(cellStyle).toContain('padding: 7px 10px')
    expect(cellStyle).toContain('border-radius: 8px')
    expect(cellStyle).toContain('#f8fafc')
    expect(cellStyle).toContain('#eef1f5')
  })

  it('标题为 h1，帮助圆标 18px，接单开关轨道 40×20', () => {
    render(<AcceptancePanel {...props()} />)
    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading.textContent).toBe(zh.title)
    expect(heading.getAttribute('style')).toContain('font-size: 18px')
    expect(heading.getAttribute('style')).toContain('font-weight: 780')

    const help = screen.getByRole('img', { name: zh.scoreHelp.replace('{label}', zh.deviceScore) })
    expect(help.getAttribute('style')).toContain('width: 18px')
    expect(help.getAttribute('style')).toContain('height: 18px')

    const gate = screen.getByRole('switch', { name: zh.acceptanceSwitch })
    const track = gate.nextElementSibling
    expect(track?.parentElement?.getAttribute('style')).toContain('width: 40px')
    expect(track?.parentElement?.getAttribute('style')).toContain('height: 20px')
  })

  it('分数卡 meta 行按可选 props 渲染，11px 且省略号', () => {
    const { rerender } = render(<AcceptancePanel {...props()} />)
    expect(document.querySelector('[data-score-card="device"] p')).toBeNull()

    rerender(<AcceptancePanel {...props({ deviceScoreMeta: '近 7 天 12 单', reputationScoreMeta: '守信记录 3 条' })} />)
    const deviceMeta = document.querySelector('[data-score-card="device"] p')
    expect(deviceMeta?.textContent).toBe('近 7 天 12 单')
    expect(deviceMeta?.getAttribute('style')).toContain('font-size: 11px')
    expect(document.querySelector('[data-score-card="reputation"] p')?.textContent).toBe('守信记录 3 条')
  })

  it('禁用总闸时 cursor 为 help，可用时提示 title 为开关名', () => {
    const { rerender } = render(<AcceptancePanel {...props({ acceptingBusy: true })} />)
    const disabledControl = screen.getByRole('switch', { name: zh.acceptanceSwitch }).closest('[title]')
    expect(disabledControl?.getAttribute('title')).toBe(zh.switchBusyReason)
    expect(disabledControl?.getAttribute('style')).toContain('cursor: help')

    rerender(<AcceptancePanel {...props({ acceptingBusy: false })} />)
    const enabledControl = screen.getByRole('switch', { name: zh.acceptanceSwitch }).closest('[title]')
    expect(enabledControl?.getAttribute('title')).toBe(zh.acceptanceSwitch)
    expect(enabledControl?.getAttribute('style')).toContain('cursor: default')
  })
})
