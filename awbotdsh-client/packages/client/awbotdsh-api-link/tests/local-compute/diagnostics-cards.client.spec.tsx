// @vitest-environment jsdom
/**
 * 「本机诊断 / Docker 运行时 / ComfyUI 自定义节点」三张卡片的渲染测试：
 * 锁住端口、存储、日志的展示，清缓存回调，Docker 不可用与可用两种状态，
 * 以及节点安装表单的提交与移除回调。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CustomNodesCard,
  DiagnosticsCard,
  DockerCard,
  diagnosticsCardsLocale,
} from '../../src/client/local-compute/diagnostics-cards.tsx'

afterEach(() => { cleanup() })

/** 宿主翻译函数的替身：不认识这些键，组件应回退到本地中文文案。 */
const t = (key: string): string => key
const zh = diagnosticsCardsLocale.zh

describe('本机诊断卡', () => {
  const baseProps = {
    ports: [{ port: 11434, pid: 4242, address: '127.0.0.1:11434' }],
    storage: { path: 'D:/DSH_HOME/awbotdsh-local-compute', bytes: 1024 * 1024 * 3, files: 12 },
    logs: ['line-1', 'line-2', 'line-3'],
    busy: false,
    onRefresh: () => {},
    onClearCache: () => {},
    t,
  }

  it('渲染端口行（地址 · PID）、存储三项事实与日志尾部', () => {
    render(<DiagnosticsCard {...baseProps} />)
    expect(screen.getByText('127.0.0.1:11434')).toBeTruthy()
    expect(screen.getByText('· PID 4242')).toBeTruthy()
    expect(screen.getByText('D:/DSH_HOME/awbotdsh-local-compute')).toBeTruthy()
    expect(screen.getByText('3.0 MB')).toBeTruthy()
    expect(screen.getByText('12 个文件')).toBeTruthy()
    const pre = document.querySelector('pre') as HTMLElement
    expect(pre.textContent).toBe('line-1\nline-2\nline-3')
  })

  it('端口为空与没有日志时显示空态文案，日志只取尾部 10 行', () => {
    const logs = Array.from({ length: 15 }, (_, index) => `row-${index}`)
    render(<DiagnosticsCard {...baseProps} ports={[]} storage={null} logs={logs} />)
    expect(screen.getByText(zh.diagNoPorts)).toBeTruthy()
    const pre = document.querySelector('pre') as HTMLElement
    expect(pre.textContent?.split('\n').length).toBe(10)
    expect(pre.textContent).toContain('row-14')
    expect(pre.textContent).not.toContain('row-4\n')
    render(<DiagnosticsCard {...baseProps} ports={[]} logs={[]} />)
    expect(screen.getAllByText(zh.diagNoLogs).length).toBeGreaterThan(0)
  })

  it('缓存清理与刷新按钮各自回调，busy 时禁用', () => {
    const onClearCache = vi.fn()
    const onRefresh = vi.fn()
    const { rerender } = render(<DiagnosticsCard {...baseProps} onClearCache={onClearCache} onRefresh={onRefresh} />)
    fireEvent.click(screen.getByRole('button', { name: zh.diagClear }))
    expect(onClearCache).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: zh.refresh }))
    expect(onRefresh).toHaveBeenCalledTimes(1)
    rerender(<DiagnosticsCard {...baseProps} busy onClearCache={onClearCache} onRefresh={onRefresh} />)
    expect((screen.getByRole('button', { name: zh.diagClear }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: zh.refresh }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('Docker 运行时卡', () => {
  const baseProps = {
    info: { available: true, version: '27.1.0' },
    containers: [
      { id: 'c1', name: 'comfyui', status: 'Up 3 hours' },
      { id: 'c2', name: 'ollama', status: 'Exited (0) 2 days ago' },
    ],
    images: [{ id: 'i1', name: 'comfyui:latest', status: '12.3GB' }],
    busy: false,
    onControl: () => {},
    t,
  }

  it('Docker 不可用时只显示提示与原因，不渲染容器', () => {
    render(<DockerCard {...baseProps} info={{ available: false, reason: 'docker: command not found' }} />)
    expect(screen.getByText(zh.dockerUnavailable)).toBeTruthy()
    expect(screen.getByText('docker: command not found')).toBeTruthy()
    expect(screen.getByText(zh.offline)).toBeTruthy()
    expect(screen.queryByText('comfyui')).toBeNull()
    expect(screen.queryByText(zh.dockerContainers)).toBeNull()
  })

  it('可用时渲染版本徽标、容器状态徽标与镜像行', () => {
    render(<DockerCard {...baseProps} />)
    expect(screen.getByText('27.1.0')).toBeTruthy()
    expect(screen.getByText('comfyui')).toBeTruthy()
    expect(screen.getByText('Up 3 hours')).toBeTruthy()
    expect(screen.getByText('Up')).toBeTruthy()
    expect(screen.getByText('comfyui:latest')).toBeTruthy()
    expect(screen.getByText('12.3GB')).toBeTruthy()
    expect(screen.getByText(zh.dockerContainers)).toBeTruthy()
    expect(screen.getByText(zh.dockerImages)).toBeTruthy()
  })

  it('运行中的容器给停止、已退出的给启动，回调带容器名与操作', () => {
    const onControl = vi.fn()
    render(<DockerCard {...baseProps} onControl={onControl} />)
    fireEvent.click(screen.getByRole('button', { name: zh.stop }))
    expect(onControl).toHaveBeenCalledWith('comfyui', 'stop')
    fireEvent.click(screen.getByRole('button', { name: zh.start }))
    expect(onControl).toHaveBeenCalledWith('ollama', 'start')
  })

  it('无容器与镜像时显示「无」，busy 时启停禁用', () => {
    const { rerender } = render(<DockerCard {...baseProps} containers={[]} images={[]} />)
    expect(screen.getAllByText(zh.dockerEmpty).length).toBe(2)
    rerender(<DockerCard {...baseProps} busy />)
    expect((screen.getByRole('button', { name: zh.stop }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('自定义节点卡', () => {
  const baseProps = {
    comfyuiDir: 'D:/ComfyUI',
    form: { repoUrl: '', name: '' },
    busy: false,
    onInstall: () => {},
    onRemove: () => {},
    t,
  }

  it('未配置目录时提示且安装禁用', () => {
    render(<CustomNodesCard {...baseProps} comfyuiDir="" form={{ repoUrl: 'https://example.com/n.git', name: 'n' }} />)
    expect(screen.getByText(zh.nodeDirMissing)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh.nodeAdd }))
    expect((screen.getByRole('button', { name: zh.nodeInstall }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('填写仓库地址与名称后提交 trim 后的取值', () => {
    const onInstall = vi.fn()
    render(<CustomNodesCard {...baseProps} onInstall={onInstall} />)
    fireEvent.click(screen.getByRole('button', { name: zh.nodeAdd }))
    fireEvent.change(screen.getByRole('textbox', { name: zh.nodeRepo }), { target: { value: '  https://github.com/x/y.git ' } })
    fireEvent.change(screen.getByRole('textbox', { name: zh.nodeName }), { target: { value: ' y-node ' } })
    fireEvent.click(screen.getByRole('button', { name: zh.nodeInstall }))
    expect(onInstall).toHaveBeenCalledWith({ repoUrl: 'https://github.com/x/y.git', name: 'y-node' })
  })

  it('移除按节点名回调，busy 时两个按钮都禁用', () => {
    const onRemove = vi.fn()
    const { rerender } = render(<CustomNodesCard {...baseProps} form={{ repoUrl: '', name: 'y-node' }} onRemove={onRemove} />)
    fireEvent.click(screen.getByRole('button', { name: zh.nodeAdd }))
    fireEvent.click(screen.getByRole('button', { name: zh.nodeRemove }))
    expect(onRemove).toHaveBeenCalledWith('y-node')
    rerender(<CustomNodesCard {...baseProps} busy form={{ repoUrl: '', name: 'y-node' }} onRemove={onRemove} />)
    expect((screen.getByRole('button', { name: zh.nodeRemoving }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: zh.nodeInstalling }) as HTMLButtonElement).disabled).toBe(true)
  })
})
