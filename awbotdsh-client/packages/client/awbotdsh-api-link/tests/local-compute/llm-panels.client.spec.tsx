// @vitest-environment jsdom
/**
 * LLM 三件套（模型行、详情抽屉、安装对话框）的渲染测试：
 * 锁住行开关回调、抽屉字段与关闭回调、下载中确认按钮禁用。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LlmDetailDrawer,
  LlmInstallDialog,
  LlmModelRow,
  llmPanelsLocale,
  type LlmModel,
} from '../../src/client/local-compute/llm-panels.tsx'

afterEach(() => { cleanup() })

/** 宿主翻译函数的替身：不认识这些键，组件应回退到本地中文文案。 */
const t = (key: string): string => key
const zh = llmPanelsLocale.zh

function model(overrides: Partial<LlmModel> = {}): LlmModel {
  return {
    fullName: 'qwen2.5:0.5b',
    localState: 'ready',
    promptPricePerMillion: 2,
    completionPricePerMillion: 4,
    totalSize: 2 * 1024 ** 2,
    ...overrides,
  }
}

describe('LLM 模型行', () => {
  it('渲染名称、状态标签、价格与安装操作', () => {
    render(
      <LlmModelRow
        model={model()}
        served
        status="accepting"
        blockers={[]}
        t={t}
        onToggle={() => {}}
        onDetail={() => {}}
        onInstall={() => {}}
      />,
    )
    expect(screen.getByText('qwen2.5:0.5b')).toBeTruthy()
    expect(screen.getByText(zh.localStateReady)).toBeTruthy()
    expect(screen.getByText(zh.statusAccepting)).toBeTruthy()
    expect(screen.getByText('入 2 AWcoin')).toBeTruthy()
    expect(screen.getByText('出 4 AWcoin')).toBeTruthy()
    expect(screen.getByText('1M token')).toBeTruthy()
    // 已就绪的模型不显示安装按钮，只显示详情。
    expect(screen.queryByRole('button', { name: zh.install })).toBeNull()
    expect(screen.getByRole('button', { name: zh.detail })).toBeTruthy()
  })

  it('拨动行开关回调目标值，详情与安装按钮各自回调', () => {
    const onToggle = vi.fn()
    const onDetail = vi.fn()
    const onInstall = vi.fn()
    render(
      <LlmModelRow
        model={model({ localState: 'paused' })}
        served={false}
        status="ready"
        blockers={[]}
        t={t}
        onToggle={onToggle}
        onDetail={onDetail}
        onInstall={onInstall}
      />,
    )
    const toggle = screen.getByRole('switch')
    fireEvent.click(toggle)
    expect(onToggle).toHaveBeenCalledWith(true)
    fireEvent.click(screen.getByRole('button', { name: zh.detail }))
    expect(onDetail).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: zh.resumeInstall }))
    expect(onInstall).toHaveBeenCalledTimes(1)
    // 下载中的模型显示标签而不是按钮。
    cleanup()
    render(
      <LlmModelRow
        model={model({ localState: 'downloading' })}
        served={false}
        status="preparing"
        blockers={[]}
        t={t}
        onToggle={() => {}}
        onDetail={() => {}}
        onInstall={() => {}}
      />,
    )
    // 本地状态标签与操作区标签都会出现「下载中」。
    expect(screen.getAllByText(zh.localStateDownloading).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: zh.install })).toBeNull()
  })

  it('存在阻断时开关禁用，已加入接单时永远可关闭', () => {
    const { rerender } = render(
      <LlmModelRow
        model={model({ localState: 'ready' })}
        served={false}
        status="blocked"
        blockers={['ollamaNotRunning']}
        t={t}
        onToggle={() => {}}
        onDetail={() => {}}
        onInstall={() => {}}
      />,
    )
    expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(true)
    expect(screen.getByText(zh.blockerSummaryOllamaNotRunning)).toBeTruthy()
    rerender(
      <LlmModelRow
        model={model({ localState: 'ready' })}
        served
        status="blocked"
        blockers={['ollamaNotRunning']}
        t={t}
        onToggle={() => {}}
        onDetail={() => {}}
        onInstall={() => {}}
      />,
    )
    expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(false)
  })
})

describe('LLM 详情抽屉', () => {
  it('渲染推理通道、并发槽位、价格与模型大小', () => {
    render(
      <LlmDetailDrawer
        open
        onClose={() => {}}
        model={model()}
        t={t}
        status="accepting"
        served
        agentStatus={{ running: true, connected: true, activeRequests: 2, maxSlots: 4 }}
        ollamaService={{ name: 'Ollama', healthy: true }}
      />,
    )
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getAllByText('qwen2.5:0.5b').length).toBeGreaterThan(0)
    expect(screen.getByText(zh.servedEnabled)).toBeTruthy()
    expect(screen.getByText('2/4')).toBeTruthy()
    expect(screen.getByText(zh.agentSlots)).toBeTruthy()
    expect(screen.getByText('入 2 / 出 4 · 1M token')).toBeTruthy()
    expect(screen.getByText('2.0 MB')).toBeTruthy()
    expect(screen.getByText(zh.noBlockers)).toBeTruthy()
    // 通道已连接：健康标签出现两次（字段 + 标签）。
    expect(screen.getAllByText(zh.agentConnected).length).toBeGreaterThan(0)
  })

  it('字段缺失时显示占位，未连接显示警告，关闭按钮回调', () => {
    const onClose = vi.fn()
    render(
      <LlmDetailDrawer
        open
        onClose={onClose}
        model={model({ totalSize: null, promptPricePerMillion: null, completionPricePerMillion: null })}
        t={t}
        status="blocked"
        blockers={['agentDisconnected']}
        agentStatus={{ running: true, connected: false, activeRequests: 0, maxSlots: null }}
      />,
    )
    expect(screen.getByText('-')).toBeTruthy()
    expect(screen.getByText(zh.noPricing)).toBeTruthy()
    expect(screen.getByText('0/-')).toBeTruthy()
    expect(screen.getByText(zh.agentDisconnected)).toBeTruthy()
    expect(screen.getAllByText(zh.blockerAgentDisconnected).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: zh.close }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('未打开时不渲染', () => {
    const { container } = render(
      <LlmDetailDrawer open={false} onClose={() => {}} model={model()} t={t} />,
    )
    expect(container.firstChild).toBeNull()
  })
})

describe('LLM 安装对话框', () => {
  it('渲染摘要、模型大小与开始下载按钮', () => {
    render(
      <LlmInstallDialog
        open
        model={model({ localState: 'not_downloaded' })}
        downloading={false}
        onConfirm={() => {}}
        onCancel={() => {}}
        t={t}
      />,
    )
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getAllByText('qwen2.5:0.5b').length).toBeGreaterThan(0)
    expect(screen.getByText(zh.rowKind)).toBeTruthy()
    expect(screen.getByText(zh.localStateNotDownloaded)).toBeTruthy()
    expect(screen.getByText('2.0 MB')).toBeTruthy()
    expect(screen.getByRole('button', { name: zh.startInstall })).toBeTruthy()
  })

  it('下载中确认按钮禁用并显示下载中，取消按钮仍可用', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    render(
      <LlmInstallDialog
        open
        model={model({ localState: 'downloading' })}
        downloading
        onConfirm={onConfirm}
        onCancel={onCancel}
        t={t}
      />,
    )
    const confirm = screen.getByRole('button', { name: zh.downloading })
    expect(confirm.hasAttribute('disabled')).toBe(true)
    fireEvent.click(confirm)
    expect(onConfirm).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: zh.cancelInstall }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('提供下载进度时显示进度条与阶段文案', () => {
    render(
      <LlmInstallDialog
        open
        model={model({ localState: 'not_downloaded' })}
        downloading
        progress={{ percent: 37, status: 'pulling manifest' }}
        onConfirm={() => {}}
        onCancel={() => {}}
        t={t}
      />,
    )
    const progress = screen.getByRole('progressbar', { name: /qwen2\.5:0\.5b 下载进度/ })
    expect(progress.getAttribute('aria-valuenow')).toBe('37')
    expect(screen.getByText('pulling manifest')).toBeTruthy()
  })

  it('暂停状态显示继续下载', () => {
    render(
      <LlmInstallDialog
        open
        model={model({ localState: 'paused' })}
        downloading={false}
        onConfirm={() => {}}
        onCancel={() => {}}
        t={t}
      />,
    )
    expect(screen.getByRole('button', { name: zh.resumeInstall })).toBeTruthy()
  })
})
