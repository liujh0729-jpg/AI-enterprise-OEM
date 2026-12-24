// @vitest-environment jsdom
/**
 * 能力中心「筛选栏 + 能力表」的渲染测试：
 * 锁住 7 列表头、页签与达标过滤、行内接单开关与详情/检测回调、空态、加载遮罩与 LLM 行渲染。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CapabilityFilterBar,
  CapabilityTable,
  capabilityTableLocale,
  type CapabilityTableItem,
} from '../../src/client/local-compute/capability-table.tsx'

afterEach(() => { cleanup() })

/** 宿主翻译函数的替身：不认识这些键，组件应回退到本地中文文案。 */
const t = (key: string): string => key
const zh = capabilityTableLocale.zh

function item(overrides: Partial<CapabilityTableItem> = {}): CapabilityTableItem {
  return {
    key: 'comfy.image',
    label: '图像生成',
    code: 'comfy.image',
    available: true,
    reason: '',
    kinds: ['image'],
    adapter: 'comfyui',
    ...overrides,
  }
}

const TABS = [
  { value: 'comfyui', label: 'ComfyUI' },
  { value: 'llm', label: 'LLM' },
]

describe('筛选栏', () => {
  it('渲染页签并回调切换，达标过滤回调目标值', () => {
    const onTab = vi.fn()
    const onOnlySatisfied = vi.fn()
    render(
      <CapabilityFilterBar
        tabs={TABS}
        activeTab="comfyui"
        onTab={onTab}
        onlySatisfied={false}
        onOnlySatisfied={onOnlySatisfied}
        t={t}
      />,
    )
    expect(screen.getByRole('button', { name: 'ComfyUI' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'LLM' }))
    expect(onTab).toHaveBeenCalledWith('llm')
    fireEvent.click(screen.getByRole('checkbox'))
    expect(onOnlySatisfied).toHaveBeenCalledWith(true)
  })
})

describe('能力表', () => {
  it('表头渲染 7 列', () => {
    render(<CapabilityTable items={[]} t={t} onDetail={() => {}} onCheck={() => {}} rowAccept={{}} onToggleAccept={() => {}} />)
    const headers = screen.getAllByRole('columnheader').map(cell => cell.textContent)
    expect(headers).toEqual([
      zh.colAbility, zh.colInstall, zh.colRequirement,
      zh.colState, zh.colAccept, zh.colPrice, zh.colActions,
    ])
  })

  it('按 adapter 过滤，只渲染该页签的行', () => {
    render(
      <CapabilityTable
        adapter="funasr"
        items={[item(), item({ key: 'funasr.asr', label: '语音识别', adapter: 'funasr' })]}
        t={t}
        onDetail={() => {}}
        onCheck={() => {}}
        rowAccept={{}}
        onToggleAccept={() => {}}
      />,
    )
    expect(screen.getByText('语音识别')).toBeTruthy()
    expect(screen.queryByText('图像生成')).toBeNull()
  })

  it('达标过滤只保留可用能力', () => {
    render(
      <CapabilityTable
        onlySatisfied
        items={[item(), item({ key: 'comfy.blocked', label: '视频生成', available: false, reason: '未安装' })]}
        t={t}
        onDetail={() => {}}
        onCheck={() => {}}
        rowAccept={{}}
        onToggleAccept={() => {}}
      />,
    )
    expect(screen.getByText('图像生成')).toBeTruthy()
    expect(screen.queryByText('视频生成')).toBeNull()
  })

  it('行内接单开关回调目标值，不可用的行显示占位', () => {
    const onToggleAccept = vi.fn()
    render(
      <CapabilityTable
        items={[
          item({ key: 'comfy.image' }),
          item({ key: 'comfy.blocked', label: '视频生成', available: false, reason: '未安装' }),
        ]}
        t={t}
        onDetail={() => {}}
        onCheck={() => {}}
        rowAccept={{ 'comfy.image': true }}
        onToggleAccept={onToggleAccept}
      />,
    )
    const switches = screen.getAllByRole('switch')
    expect(switches).toHaveLength(1)
    expect((switches[0] as HTMLInputElement).checked).toBe(true)
    fireEvent.click(switches[0] as HTMLInputElement)
    expect(onToggleAccept).toHaveBeenCalledWith('comfy.image', false)
  })

  it('详情与检测按钮各自回调能力键', () => {
    const onDetail = vi.fn()
    const onCheck = vi.fn()
    render(<CapabilityTable items={[item()]} t={t} onDetail={onDetail} onCheck={onCheck} rowAccept={{}} onToggleAccept={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: zh.detail }))
    expect(onDetail).toHaveBeenCalledWith('comfy.image')
    fireEvent.click(screen.getByRole('button', { name: zh.check }))
    expect(onCheck).toHaveBeenCalledWith('comfy.image')
  })

  it('价格列显示行收益，缺省显示收益单位', () => {
    render(
      <CapabilityTable
        items={[item({ price: '12 AWcoin' }), item({ key: 'comfy.video', label: '视频生成' })]}
        t={t}
        onDetail={() => {}}
        onCheck={() => {}}
        rowAccept={{}}
        onToggleAccept={() => {}}
      />,
    )
    expect(screen.getByText('12 AWcoin')).toBeTruthy()
    expect(screen.getAllByText(zh.priceFallback)).toHaveLength(1)
  })

  it('有操作进行中时检测按钮禁用', () => {
    render(<CapabilityTable busy items={[item()]} t={t} onDetail={() => {}} onCheck={() => {}} rowAccept={{}} onToggleAccept={() => {}} />)
    expect((screen.getByRole('button', { name: zh.check }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('switch') as HTMLInputElement).disabled).toBe(true)
  })

  it('正在检测的行显示「检测中…」并禁用按钮', () => {
    render(
      <CapabilityTable
        checkingKey="comfy.image"
        items={[item(), item({ key: 'comfy.other', label: '其他能力' })]}
        t={t}
        onDetail={() => {}}
        onCheck={() => {}}
        rowAccept={{}}
        onToggleAccept={() => {}}
      />,
    )
    const checking = screen.getByRole('button', { name: zh.checking }) as HTMLButtonElement
    expect(checking.disabled).toBe(true)
    expect(screen.getByRole('button', { name: zh.check })).toBeTruthy()
  })

  it('没有匹配行时显示空态', () => {
    render(<CapabilityTable items={[]} t={t} onDetail={() => {}} onCheck={() => {}} rowAccept={{}} onToggleAccept={() => {}} />)
    expect(screen.getByText(zh.empty)).toBeTruthy()
  })

  it('加载中显示遮罩与文案，不显示空态', () => {
    render(<CapabilityTable loading items={[]} t={t} onDetail={() => {}} onCheck={() => {}} rowAccept={{}} onToggleAccept={() => {}} />)
    expect(screen.getByText(zh.loading)).toBeTruthy()
    expect(screen.queryByText(zh.empty)).toBeNull()
  })

  it('LLM 页签通过 renderLlmRows 渲染模型行，不渲染通用表格行', () => {
    render(
      <CapabilityTable
        adapter="llm"
        items={[item({ key: 'llm.qwen', label: 'qwen2.5:0.5b', adapter: 'llm' })]}
        t={t}
        renderLlmRows={() => <div data-testid="llm-row">LLM 行</div>}
        onDetail={() => {}}
        onCheck={() => {}}
        rowAccept={{}}
        onToggleAccept={() => {}}
      />,
    )
    expect(screen.getByTestId('llm-row')).toBeTruthy()
    expect(screen.queryByText('qwen2.5:0.5b')).toBeNull()
    expect(screen.queryByRole('button', { name: zh.detail })).toBeNull()
  })

  it('LLM 页签为空且标记 llmEmpty 时显示 LLM 空态', () => {
    render(
      <CapabilityTable
        adapter="llm"
        items={[]}
        llmEmpty
        t={t}
        renderLlmRows={() => null}
        onDetail={() => {}}
        onCheck={() => {}}
        rowAccept={{}}
        onToggleAccept={() => {}}
      />,
    )
    expect(screen.getByText(zh.llmEmpty)).toBeTruthy()
  })
})
