// @vitest-environment jsdom
/**
 * 「本地服务器」服务卡片区与详情抽屉的渲染测试：
 * 锁住 8 态标签映射、主操作派生、详情打开/关闭、移除确认与自动启动回调。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ServiceDetailDrawer,
  ServiceGrid,
  serviceCardsLocale,
  type ServiceCardModel,
  type ServiceState,
} from '../../src/client/local-compute/service-cards.tsx'

afterEach(() => { cleanup() })

/** 宿主翻译函数的替身：不认识这些键，组件应回退到本地中文文案。 */
const t = (key: string): string => key
const zh = serviceCardsLocale.zh

function service(overrides: Partial<ServiceCardModel> = {}): ServiceCardModel {
  return {
    id: 'ollama-default',
    name: 'Ollama',
    description: '本地大语言模型推理服务。',
    address: 'http://127.0.0.1:11434',
    version: '1.0.0',
    state: 'running',
    error: '',
    healthMessage: 'healthy',
    workDir: 'D:/AIPDDData/services/ollama',
    logPath: 'D:/AIPDDData/services/ollama/service.log',
    autoStart: false,
    ...overrides,
  }
}

const ALL_STATES: readonly ServiceState[] = [
  'missing', 'stopped', 'starting', 'running', 'stopping', 'error', 'external', 'unhealthy',
]

describe('服务卡片网格', () => {
  it('8 态各自渲染对应标签', () => {
    render(<ServiceGrid services={ALL_STATES.map((state, index) => service({ id: `s-${state}`, state, name: `服务 ${index}` }))} t={t} onOpenDetail={() => {}} onPrimaryAction={() => {}} />)
    const labels = ALL_STATES.map(state => screen.getAllByText(zh[{
      missing: 'stateMissing',
      stopped: 'stateStopped',
      starting: 'stateStarting',
      running: 'stateRunning',
      stopping: 'stateStopping',
      error: 'stateError',
      external: 'stateExternal',
      unhealthy: 'stateUnhealthy',
    }[state] as keyof typeof zh])[0])
    labels.forEach(label => expect(label).toBeTruthy())
  })

  it('主操作按状态派生：安装 / 打开 / 重启 / 启动，过渡态显示处理中…', () => {
    const { rerender } = render(<ServiceGrid services={[service({ state: 'missing' })]} t={t} onOpenDetail={() => {}} onPrimaryAction={() => {}} />)
    expect(screen.getByRole('button', { name: zh.install })).toBeTruthy()
    rerender(<ServiceGrid services={[service({ state: 'running' })]} t={t} onOpenDetail={() => {}} onPrimaryAction={() => {}} />)
    expect(screen.getByRole('button', { name: zh.open })).toBeTruthy()
    rerender(<ServiceGrid services={[service({ state: 'error' })]} t={t} onOpenDetail={() => {}} onPrimaryAction={() => {}} />)
    expect(screen.getByRole('button', { name: zh.restart })).toBeTruthy()
    rerender(<ServiceGrid services={[service({ state: 'stopped' })]} t={t} onOpenDetail={() => {}} onPrimaryAction={() => {}} />)
    expect(screen.getByRole('button', { name: zh.start })).toBeTruthy()
    rerender(<ServiceGrid services={[service({ state: 'starting' })]} t={t} onOpenDetail={() => {}} onPrimaryAction={() => {}} />)
    const busy = screen.getByRole('button', { name: zh.working }) as HTMLButtonElement
    expect(busy.disabled).toBe(true)
  })

  it('异常卡描述优先错误原因，空地址显示「尚无地址」', () => {
    render(<ServiceGrid services={[service({ state: 'error', address: '', error: '健康检查超时' })]} t={t} onOpenDetail={() => {}} onPrimaryAction={() => {}} />)
    expect(screen.getByText('健康检查超时')).toBeTruthy()
    expect(screen.getByText(zh.noAddress)).toBeTruthy()
  })

  it('点击卡片或「详情」都回调 onOpenDetail，主操作不冒泡', () => {
    const onOpenDetail = vi.fn()
    const onPrimaryAction = vi.fn()
    render(<ServiceGrid services={[service()]} t={t} onOpenDetail={onOpenDetail} onPrimaryAction={onPrimaryAction} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ollama' }))
    expect(onOpenDetail).toHaveBeenCalledWith('ollama-default')
    fireEvent.click(screen.getByRole('button', { name: zh.detail }))
    expect(onOpenDetail).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: zh.open }))
    expect(onPrimaryAction).toHaveBeenCalledWith('ollama-default')
    expect(onOpenDetail).toHaveBeenCalledTimes(2)
  })
})

describe('服务详情抽屉', () => {
  function drawerProps(overrides: Partial<Parameters<typeof ServiceDetailDrawer>[0]> = {}): Parameters<typeof ServiceDetailDrawer>[0] {
    return {
      service: service(),
      t,
      onClose: () => {},
      onAction: () => {},
      onToggleAutoStart: () => {},
      ...overrides,
    }
  }

  it('渲染 6 行明细，无服务时不渲染抽屉', () => {
    const { rerender } = render(<ServiceDetailDrawer {...drawerProps()} />)
    const table = screen.getByRole('dialog')
    for (const label of [zh.address, zh.runtime, zh.installState, zh.health, zh.workDir, zh.logs]) {
      expect(table.textContent).toContain(label)
    }
    expect(table.textContent).toContain('http://127.0.0.1:11434')
    rerender(<ServiceDetailDrawer {...drawerProps({ service: null })} />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('关闭按钮与遮罩点击都回调 onClose', () => {
    const onClose = vi.fn()
    render(<ServiceDetailDrawer {...drawerProps({ onClose })} />)
    fireEvent.click(screen.getByRole('button', { name: zh.close }))
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('dialog').parentElement as HTMLElement)
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('移除需二次确认，确认后才回调 onAction', () => {
    const onAction = vi.fn()
    render(<ServiceDetailDrawer {...drawerProps({ onAction })} />)
    fireEvent.click(screen.getByRole('button', { name: zh.remove }))
    expect(onAction).not.toHaveBeenCalled()
    expect(screen.getByText(zh.removeConfirm.replace('{name}', 'Ollama'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh.cancel }))
    expect(onAction).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: zh.remove }))
    fireEvent.click(screen.getByRole('button', { name: zh.confirmRemove }))
    expect(onAction).toHaveBeenCalledWith('ollama-default', 'remove')
  })

  it('自动启动 checkbox 回调目标值', () => {
    const onToggleAutoStart = vi.fn()
    render(<ServiceDetailDrawer {...drawerProps({ onToggleAutoStart })} />)
    const box = screen.getByRole('checkbox', { name: zh.autoStart }) as HTMLInputElement
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    expect(onToggleAutoStart).toHaveBeenCalledWith('ollama-default', true)
  })

  it('运行中显示打开/停止，未运行显示启动', () => {
    const onAction = vi.fn()
    const { rerender } = render(<ServiceDetailDrawer {...drawerProps({ onAction })} />)
    fireEvent.click(screen.getByRole('button', { name: zh.open }))
    fireEvent.click(screen.getByRole('button', { name: zh.stop }))
    expect(onAction).toHaveBeenNthCalledWith(1, 'ollama-default', 'open')
    expect(onAction).toHaveBeenNthCalledWith(2, 'ollama-default', 'stop')
    rerender(<ServiceDetailDrawer {...drawerProps({ onAction, service: service({ state: 'stopped' }) })} />)
    fireEvent.click(screen.getByRole('button', { name: zh.start }))
    expect(onAction).toHaveBeenLastCalledWith('ollama-default', 'start')
  })
})
