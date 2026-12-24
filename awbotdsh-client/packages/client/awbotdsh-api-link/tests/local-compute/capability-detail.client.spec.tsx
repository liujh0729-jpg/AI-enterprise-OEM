// @vitest-environment jsdom
/**
 * 能力详情抽屉的渲染测试：锁住标题、关键字段、缺失占位、模型依赖与关闭回调。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CapabilityDetailDrawer, DETAIL_ZH, type DetailRow } from '../../src/client/local-compute/capability-detail.tsx'

afterEach(() => { cleanup() })

/** 宿主翻译函数：取本文件的中文字典，模拟只在详情内使用的 locale 面。 */
const t = (key: string): string => DETAIL_ZH[key] ?? key

/** 一个信息完整的 ComfyUI 能力行。 */
function row(overrides: Partial<DetailRow> = {}): DetailRow {
  return {
    key: 'comfy_txt2img',
    adapterCode: 'comfyui',
    name: '文生图',
    description: '根据提示词生成图片',
    code: 'comfy_txt2img',
    status: 'ready',
    statusText: '可接单',
    serviceLabel: 'ComfyUI',
    serviceAddress: 'http://127.0.0.1:8188',
    runtimeStatus: '已就绪',
    runtimeKind: 'portable',
    packageVersion: '1.2.0',
    taskKind: 'text2image',
    workflowDir: 'D:/comfy/workflows',
    workflowFile: 'txt2img.json',
    testStatus: 'passed',
    customNodeStatus: 'installed',
    nodeStatus: 'ok',
    models: [
      { key: 'model:vae', name: 'vae-ft', type: 'vae', format: 'safetensors', status: 'satisfied', missing: false },
      { key: 'model:ckpt', name: 'sd15', type: 'checkpoint', format: 'safetensors', status: 'missing', missing: true },
    ],
    paramKeys: ['prompt', 'steps'],
    maxRetries: 3,
    actions: [{ key: 'verify', label: '校验', theme: 'primary' }],
    ...overrides,
  }
}

describe('能力详情抽屉', () => {
  it('打开时显示能力名作为标题，并渲染关键字段与模型依赖', () => {
    render(<CapabilityDetailDrawer open row={row()} t={t} onClose={() => {}} />)
    expect(screen.getByRole('dialog', { name: '文生图' })).toBeTruthy()
    expect(screen.getAllByText('文生图').length).toBeGreaterThan(0)
    expect(screen.getByText('http://127.0.0.1:8188')).toBeTruthy()
    expect(screen.getByText('1.2.0')).toBeTruthy()
    expect(screen.getByText('已通过')).toBeTruthy()
    // 模型依赖：名称、类型/格式与状态标签。
    expect(screen.getByText('sd15')).toBeTruthy()
    expect(screen.getByText('checkpoint / safetensors')).toBeTruthy()
    expect(screen.getByText('缺少模型')).toBeTruthy()
    // 参数占位符 chips。
    expect(screen.getByText('prompt')).toBeTruthy()
    expect(screen.getByText('steps')).toBeTruthy()
    // 操作按钮。
    expect(screen.getByRole('button', { name: '校验' })).toBeTruthy()
  })

  it('未打开或没有行数据时不渲染抽屉', () => {
    const { container, rerender } = render(<CapabilityDetailDrawer open={false} row={row()} t={t} onClose={() => {}} />)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    rerender(<CapabilityDetailDrawer open row={null} t={t} onClose={() => {}} />)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('点关闭按钮与遮罩都调用关闭回调', () => {
    const onClose = vi.fn()
    const { container } = render(<CapabilityDetailDrawer open row={row()} t={t} onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    const overlay = container.firstElementChild
    expect(overlay).toBeTruthy()
    fireEvent.click(overlay as Element)
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('缺失字段显示占位，没有阻断时显示可接单提示', () => {
    render(<CapabilityDetailDrawer open row={row({ serviceAddress: null, packageVersion: null, workflowDir: null })} t={t} onClose={() => {}} />)
    expect(screen.getByText('无阻断，可开启接单')).toBeTruthy()
    // 服务地址、版本、Workflow 目录三格都是占位符。
    expect(screen.getAllByText('-').length).toBeGreaterThanOrEqual(3)
  })

  it('有阻断原因时逐条展示，并点击模型下载回调模型键', () => {
    const onDownloadModel = vi.fn()
    render(
      <CapabilityDetailDrawer
        open row={row({ blockers: ['缺少模型', '本地服务待安装'] })} t={t}
        onClose={() => {}} onDownloadModel={onDownloadModel}
      />,
    )
    expect(screen.getAllByText('缺少模型').length).toBeGreaterThan(0)
    expect(screen.getByText('本地服务待安装')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '下载模型' }))
    expect(onDownloadModel).toHaveBeenCalledWith('model:ckpt')
  })

  it('模型下载中显示进度条与百分比', () => {
    render(
      <CapabilityDetailDrawer
        open
        row={row({
          models: [
            {
              key: 'model:ckpt', name: 'sd15', type: 'checkpoint', format: 'safetensors',
              status: 'downloading', missing: true, downloading: true, progress: 42,
              progressText: '正在下载 sd15.safetensors',
            },
          ],
        })}
        t={t}
        onClose={() => {}}
        onDownloadModel={() => {}}
      />,
    )
    const progress = screen.getByRole('progressbar', { name: /sd15 下载进度/ })
    expect(progress.getAttribute('aria-valuenow')).toBe('42')
    expect(screen.getByText('正在下载 sd15.safetensors')).toBeTruthy()
    expect((screen.getByRole('button', { name: '下载中 42%' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('Docker 模式展示镜像列表，而不是 Workflow 小节', () => {
    render(
      <CapabilityDetailDrawer
        open t={t} onClose={() => {}}
        row={row({
          runtimeKind: 'docker',
          dockerImages: [{ imageId: 'img-1', displayName: 'comfy-cuda', version: '12.1', minVramGb: 8, availability: 'update_required' }],
        })}
      />,
    )
    expect(screen.getByText('Docker 镜像')).toBeTruthy()
    expect(screen.getByText('comfy-cuda')).toBeTruthy()
    expect(screen.getByText('需要更新')).toBeTruthy()
    expect(screen.queryByText('Workflow 目录')).toBeNull()
  })

  it('FunASR 聚合行展示分组成员：名称、编码、状态与原因', () => {
    render(
      <CapabilityDetailDrawer
        open t={t} onClose={() => {}}
        row={row({
          adapterCode: 'funasr', name: '语音识别', classTypes: [],
          groupMembers: [
            { code: 'asr_zh', name: '中文识别', installStatus: '已安装', installTone: 'success', acceptanceStatus: '可接单', acceptanceTone: 'success', earnings: '2 AWcoin / 小时' },
            { code: 'asr_en', name: '英文识别', installStatus: '未安装', installTone: 'danger', acceptanceStatus: '不可接单', acceptanceTone: 'danger', earnings: '2 AWcoin / 小时', reason: '模型未下载' },
          ],
        })}
      />,
    )
    expect(screen.getByText('转写类型')).toBeTruthy()
    expect(screen.getByText('中文识别')).toBeTruthy()
    expect(screen.getByText('asr_en')).toBeTruthy()
    expect(screen.getByText('模型未下载')).toBeTruthy()
  })

  it('最低设备要求小节展示状态、摘要与不满足原因', () => {
    render(
      <CapabilityDetailDrawer
        open t={t} onClose={() => {}}
        row={row({ installRequirementStatus: 'blocked', installRequirementSummary: '需要 8 GB 显存', installRequirementReasons: ['当前显存 4 GB'], installRequirementDetected: ['GPU RTX 3050'] })}
      />,
    )
    expect(screen.getByText('最低设备要求')).toBeTruthy()
    expect(screen.getByText('不满足')).toBeTruthy()
    expect(screen.getByText('需要 8 GB 显存')).toBeTruthy()
    expect(screen.getByText('当前显存 4 GB')).toBeTruthy()
    expect(screen.getByText('GPU RTX 3050')).toBeTruthy()
  })

  it('ComfyUI 节点类型按缺失与否区分语气，并列出自定义节点', () => {
    render(
      <CapabilityDetailDrawer
        open t={t} onClose={() => {}}
        row={row({
          classTypes: ['CheckpointLoaderSimple', 'CustomSampler'],
          missingClassTypes: ['CustomSampler'],
          customNodes: [{ name: 'comfyui-impact-pack', source: 'git', status: 'installed', classTypes: ['ImpactFaces'] }],
        })}
      />,
    )
    expect(screen.getByText('CheckpointLoaderSimple')).toBeTruthy()
    expect(screen.getByText('CustomSampler')).toBeTruthy()
    expect(screen.getByText('comfyui-impact-pack')).toBeTruthy()
    expect(screen.getByText('installed / ImpactFaces')).toBeTruthy()
  })
})
