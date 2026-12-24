// @vitest-environment jsdom
/**
 * 「设置 → 账号与余额 → 设备绑定」卡片的退出登录：已登录/已配对时提供入口，
 * 二次确认后走 Host 路由 /api/platform/link/logout 并广播刷新事件；取消确认不发请求。
 */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createElement as h } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'

const BOUND = {
  baseUrl: 'https://platform.test', username: '张三', siteName: '测试站点',
  loggedIn: true, paired: true,
  servers: [{ baseUrl: 'https://platform.test', username: '张三', siteName: '测试站点', paired: true, active: true }],
}
const UNBOUND = { baseUrl: '', username: '', siteName: '', loggedIn: false, paired: false, servers: [] }
const REBOUND = {
  baseUrl: 'https://platform.test', username: '李四', siteName: '新站',
  loggedIn: true, paired: true,
  servers: [{ baseUrl: 'https://platform.test', username: '李四', siteName: '新站', paired: true, active: true }],
}

type Component = () => ReturnType<typeof h>
interface SlotEntry { name: string; id: string; component: Component }

/** 按 URL 尾段区分 action，应答宿主链路的 status/logout。 */
function jsonOf(payload: Record<string, unknown>): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
}

/** 以最小 slots/locale 运行时启动本插件，返回全部槽位注册。 */
async function entries(): Promise<SlotEntry[]> {
  const ctx = new Context()
  const collected: SlotEntry[] = []
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  ctx.provide('uiWorkspace', { startSession: vi.fn() } as never)
  ctx.provide('slots', {
    inject(_name: string, setup: () => unknown) { setup(); return () => {} },
    register(options: { name: string; id?: string }, component: Component) {
      collected.push({ name: options.name, id: options.id ?? '', component })
      return () => {}
    },
  } as never)
  await ctx.plugin({ inject: [...inject], apply }).await()
  // 断言写的是中文文案：字典已由插件注册，这里把活动语言固定到 zh。
  locale.setLocale('zh')
  return collected
}

/** 取出注入 settings.account.top 的设备绑定卡片组件。 */
async function panel(): Promise<Component> {
  const entry = (await entries()).find(candidate => candidate.name === 'settings.account.top')
  if (!entry) throw new Error('设备绑定卡片未注册到 settings.account.top')
  return entry.component
}

/** 已绑定开局，退出成功后所有应答改为未绑定；记录调用过的 action 顺序。 */
function stubBoundFetch(): { calls: string[]; fetchMock: ReturnType<typeof vi.fn> } {
  const calls: string[] = []
  let bound = true
  const fetchMock = vi.fn(async (input: unknown) => {
    const action = String(input).split('/').pop() ?? ''
    calls.push(action)
    if (action === 'logout') bound = false
    return jsonOf(bound ? BOUND : UNBOUND)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}

/** 未绑定开局：卡片是空白表单，提交成功后转为已绑定。 */
function stubUnboundFetch(): { calls: string[]; fetchMock: ReturnType<typeof vi.fn> } {
  const calls: string[] = []
  const fetchMock = vi.fn(async (input: unknown) => {
    const action = String(input).split('/').pop() ?? ''
    calls.push(action)
    return jsonOf(action === 'claim' ? BOUND : UNBOUND)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('设备绑定卡片的退出登录', () => {
  it('已登录时显示退出入口，确认后调用宿主路由并广播刷新', async () => {
    const { calls, fetchMock } = stubBoundFetch()
    const dispatched: string[] = []
    const original = window.dispatchEvent.bind(window)
    window.dispatchEvent = (event: Event) => { dispatched.push(event.type); return original(event) }
    render(h(await panel()))
    fireEvent.click(await screen.findByRole('button', { name: '退出登录' }))
    const dialog = await screen.findByRole('dialog', { name: '退出登录？' })
    expect(within(dialog).getByText(/清除已同步的模型渠道/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '退出登录' }))
    await waitFor(() => { expect(calls).toContain('logout') })
    expect(fetchMock).toHaveBeenCalledWith('/api/platform/link/logout', expect.objectContaining({ method: 'POST' }))
    expect(dispatched).toContain('awbotdsh-link-changed')
    await waitFor(() => { expect(screen.queryByRole('button', { name: '退出登录' })).toBeNull() })
    expect(screen.getByText('尚未绑定')).toBeTruthy()
  })

  it('取消二次确认时不发起退出请求', async () => {
    const { calls } = stubBoundFetch()
    render(h(await panel()))
    fireEvent.click(await screen.findByRole('button', { name: '退出登录' }))
    const dialog = await screen.findByRole('dialog', { name: '退出登录？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(calls).not.toContain('logout')
    expect(screen.getByRole('button', { name: '退出登录' })).toBeTruthy()
  })

  it('未绑定时不提供退出入口', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonOf(UNBOUND)))
    render(h(await panel()))
    await waitFor(() => { expect(screen.getByText('尚未绑定')).toBeTruthy() })
    expect(screen.queryByRole('button', { name: '退出登录' })).toBeNull()
  })

  it('退出后用绑定码换账号：界面身份换成新账号，旧账号不再出现', async () => {
    let phase: 'bound' | 'unbound' | 'rebound' = 'bound'
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const action = String(input).split('/').pop() ?? ''
      if (action === 'logout') phase = 'unbound'
      if (action === 'claim') phase = 'rebound'
      return jsonOf(phase === 'bound' ? BOUND : phase === 'unbound' ? UNBOUND : REBOUND)
    }))
    render(h(await panel()))
    fireEvent.click(await screen.findByRole('button', { name: '退出登录' }))
    const dialog = await screen.findByRole('dialog', { name: '退出登录？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '退出登录' }))
    await waitFor(() => { expect(screen.getByText('尚未绑定')).toBeTruthy() })
    fireEvent.change(screen.getByPlaceholderText('https://your-platform.example.com'), { target: { value: 'https://platform.test' } })
    fireEvent.change(screen.getByPlaceholderText(/XXXX-XXXX/), { target: { value: 'AB12-CD34' } })
    fireEvent.click(screen.getByRole('button', { name: '绑定' }))
    await waitFor(() => { expect(screen.getByText('当前：李四 @ https://platform.test · 手机任务已就绪')).toBeTruthy() })
    expect(document.body.textContent).not.toContain('张三')
  })
})

describe('手机与主机卡片（独立于设备绑定）', () => {
  it('账户页里设备绑定与手机与主机是两张独立卡片，配对只有一个入口', async () => {
    stubBoundFetch()
    render(h(await panel()))
    await waitFor(() => { expect(screen.getByText(/当前：张三/)).toBeTruthy() })
    expect(screen.getByText('设备绑定')).toBeTruthy()
    expect(screen.getByText('手机与主机')).toBeTruthy()
    expect(screen.getByRole('button', { name: '生成配对码' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '生成手机配对二维码' })).toBeNull()
    expect(screen.queryByText(/让手机也挂到/)).toBeNull()
  })

  it('未绑定平台时卡片仍可直接配对，平台行不出现', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const action = String(input).split('/').pop() ?? ''
      if (action === 'direct-code') {
        return jsonOf({ code: 'DIRECT-1', expiresAt: '2030-01-01T00:00:00.000Z', image: 'data:image/png;base64,AAAA', payload: { host: { endpoint: ['http://192.168.1.5:47655'] } } })
      }
      if (action === 'status') return jsonOf(UNBOUND)
      return jsonOf({ list: [] })
    }))
    render(h(await panel()))
    expect(await screen.findByText('手机与主机')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '生成手机配对二维码' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '生成配对码' }))
    expect(await screen.findByAltText('手机直连配对二维码')).toBeTruthy()
    expect(screen.getByText('DIRECT-1')).toBeTruthy()
  })

  it('已绑定平台时只显示平台手机台账，没有第二个配对入口', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const action = String(input).split('/').pop() ?? ''
      if (action === 'phones') return jsonOf({ list: [{ id: 7, name: '我的手机', platform: 'android', online: true }] })
      if (action === 'status') return jsonOf(BOUND)
      return jsonOf({ list: [] })
    }))
    render(h(await panel()))
    expect(await screen.findByText(/我的手机 · android/)).toBeTruthy()
    expect(screen.getByText(/手机 1 台（直连 0 · 平台 1）/)).toBeTruthy()
    expect(screen.queryByText(/让手机也挂到/)).toBeNull()
    expect(screen.queryByRole('button', { name: '生成手机配对二维码' })).toBeNull()
  })

  it('已绑定手机可删除：二次确认后调用宿主路由，列表刷新为空', async () => {
    let phonesList: Array<Record<string, unknown>> = [{ id: 7, name: '我的手机', platform: 'android', online: true }]
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const action = String(input).split('/').pop() ?? ''
      calls.push(action)
      if (action === 'phones') return jsonOf({ list: phonesList })
      if (action === 'phone-delete') { phonesList = []; return jsonOf({ ok: true }) }
      if (action === 'status') return jsonOf(BOUND)
      return jsonOf({ list: [] })
    }))
    render(h(await panel()))
    fireEvent.click(await screen.findByRole('button', { name: '删除' }))
    const dialog = await screen.findByRole('dialog', { name: '删除平台手机？' })
    expect(within(dialog).getByText(/我的手机/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '删除' }))
    await waitFor(() => { expect(calls).toContain('phone-delete') })
    await waitFor(() => { expect(screen.getByText(/平台账号下还没有手机/)).toBeTruthy() })
  })

  it('直连配对但未绑平台：手机出现在下发目标里，走 direct-send', async () => {
    const calls: Array<{ action: string; body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: { body?: string }) => {
      const action = String(input).split('/').pop() ?? ''
      calls.push({ action, body: init?.body ? JSON.parse(init.body) as Record<string, unknown> : {} })
      if (action === 'direct-peers') return jsonOf({ list: [{ id: 'peer-1', name: '小米手机', platform: 'android', online: true }] })
      if (action === 'direct-send') return jsonOf({ id: 'm-1', at: '2030-01-01T00:00:00.000Z', text: '你好' })
      if (action === 'status') return jsonOf(UNBOUND)
      return jsonOf({ list: [] })
    }))
    render(h(await panel()))
    expect(await screen.findByText('已配对的手机 1 台')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.change(screen.getByPlaceholderText('要下发给手机执行的指令'), { target: { value: '你好' } })
    fireEvent.click(screen.getByRole('button', { name: '下发到 1 台' }))
    await waitFor(() => { expect(calls.some(call => call.action === 'direct-send')).toBe(true) })
    const sent = calls.find(call => call.action === 'direct-send')
    expect(sent?.body).toMatchObject({ id: 'peer-1', text: '你好' })
    expect(await screen.findByText(/已发往 1 台手机/)).toBeTruthy()
  })

  it('多台直连手机可勾选后逐个下发', async () => {
    const calls: Array<{ action: string; body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: { body?: string }) => {
      const action = String(input).split('/').pop() ?? ''
      calls.push({ action, body: init?.body ? JSON.parse(init.body) as Record<string, unknown> : {} })
      if (action === 'direct-peers') {
        return jsonOf({ list: [
          { id: 'peer-1', name: '小米手机', platform: 'android', online: true },
          { id: 'peer-2', name: '备用手机', platform: 'android', online: false },
        ] })
      }
      if (action === 'direct-send') return jsonOf({ id: `m-${String(calls.length)}`, at: '2030-01-01T00:00:00.000Z', text: '你好' })
      if (action === 'status') return jsonOf(UNBOUND)
      return jsonOf({ list: [] })
    }))
    render(h(await panel()))
    const boxes = await screen.findAllByRole('checkbox')
    expect(boxes).toHaveLength(2)
    fireEvent.click(boxes[0]!)
    fireEvent.click(boxes[1]!)
    fireEvent.change(screen.getByPlaceholderText('要下发给手机执行的指令'), { target: { value: '一起执行' } })
    fireEvent.click(screen.getByRole('button', { name: '下发到 2 台' }))
    await waitFor(() => {
      expect(calls.filter(call => call.action === 'direct-send')).toHaveLength(2)
    })
    expect(calls.filter(call => call.action === 'direct-send').map(call => call.body.id).sort()).toEqual(['peer-1', 'peer-2'])
    expect(await screen.findByText(/已发往 2 台手机/)).toBeTruthy()
  })

  it('刷新平台手机同时刷新直连：平台为空时说明只有直连手机', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const action = String(input).split('/').pop() ?? ''
      calls.push(action)
      if (action === 'status') return jsonOf(BOUND)
      if (action === 'direct-peers') return jsonOf({ list: [{ id: 'peer-1', name: '小米手机', platform: 'android', online: true }] })
      if (action === 'phones') return jsonOf({ list: [] })
      return jsonOf({ list: [] })
    }))
    render(h(await panel()))
    fireEvent.click(await screen.findByRole('button', { name: '刷新平台手机' }))
    expect(await screen.findByText(/平台手机 0 台；直连手机 1 台/, {}, { timeout: 6000 })).toBeTruthy()
    expect(calls.filter(action => action === 'phones').length).toBeGreaterThan(0)
    expect(calls.filter(action => action === 'direct-peers').length).toBeGreaterThan(0)
  })

  it('手机请求绑定本机：确认后调用 direct-claim-accept 并广播刷新', async () => {
    const calls: string[] = []
    const dispatched: string[] = []
    const originalDispatch = window.dispatchEvent.bind(window)
    window.dispatchEvent = (event: Event) => { dispatched.push(event.type); return originalDispatch(event) }
    let accepted = false
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const action = String(input).split('/').pop() ?? ''
      calls.push(action)
      if (action === 'direct-claims') return jsonOf({ list: accepted ? [] : [{ id: 'peer1234567890', site: 'https://platform.test', at: '2030-01-01T00:00:00.000Z' }] })
      if (action === 'direct-claim-accept') { accepted = true; return jsonOf({ paired: true, username: '张三', siteName: '测试站点', baseUrl: 'https://platform.test' }) }
      if (action === 'status') return jsonOf(accepted ? BOUND : UNBOUND)
      return jsonOf({ list: [] })
    }))
    render(h(await panel()))
    const request = await screen.findByText('手机 peer1234… 请求把本机绑定到 https://platform.test')
    const claimRow = request.closest('div')?.parentElement ?? document.body
    fireEvent.click(within(claimRow).getByRole('button', { name: '绑定' }))
    await waitFor(() => { expect(calls).toContain('direct-claim-accept') })
    expect(dispatched).toContain('awbotdsh-link-changed')
    await waitFor(() => { expect(screen.queryByText(/请求把本机绑定到/)).toBeNull() })
    window.dispatchEvent = originalDispatch
  })

  it('忽略待确认票据：调用 direct-claim-reject 后行消失', async () => {
    const calls: string[] = []
    let pending = true
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const action = String(input).split('/').pop() ?? ''
      calls.push(action)
      if (action === 'direct-claims') return jsonOf({ list: pending ? [{ id: 'peer9876543210', site: 'https://platform.test', at: '2030-01-01T00:00:00.000Z' }] : [] })
      if (action === 'direct-claim-reject') { pending = false; return jsonOf({ dropped: true }) }
      if (action === 'status') return jsonOf(UNBOUND)
      return jsonOf({ list: [] })
    }))
    render(h(await panel()))
    fireEvent.click(await screen.findByRole('button', { name: '忽略' }))
    await waitFor(() => { expect(calls).toContain('direct-claim-reject') })
    await waitFor(() => { expect(screen.queryByText(/请求把本机绑定到/)).toBeNull() })
  })
})

describe('设备绑定只支持绑定码', () => {
  it('只渲染平台地址与绑定码两项必填，没有账号密码入口', async () => {
    stubUnboundFetch()
    render(h(await panel()))
    await waitFor(() => { expect(screen.getByText('尚未绑定')).toBeTruthy() })
    expect(screen.getAllByText('*')).toHaveLength(2)
    expect(screen.queryByPlaceholderText('平台账号或邮箱')).toBeNull()
    expect(screen.queryByPlaceholderText('平台密码')).toBeNull()
    expect(screen.queryByRole('button', { name: '账号密码登录' })).toBeNull()
  })

  it('空表单点绑定逐项报错，不发请求', async () => {
    const { calls } = stubUnboundFetch()
    render(h(await panel()))
    fireEvent.click(await screen.findByRole('button', { name: '绑定' }))
    expect(screen.getByText('请填写平台地址')).toBeTruthy()
    expect(screen.getByText('请填写平台生成的绑定码（形如 XXXX-XXXX）')).toBeTruthy()
    expect(screen.getByText(/还有必填项没填完/)).toBeTruthy()
    expect(calls).not.toContain('claim')
  })

  it('补全地址和绑定码后才调用绑定接口', async () => {
    const { calls, fetchMock } = stubUnboundFetch()
    render(h(await panel()))
    fireEvent.click(await screen.findByRole('button', { name: '绑定' }))
    fireEvent.change(screen.getByPlaceholderText('https://your-platform.example.com'), { target: { value: 'https://platform.test' } })
    expect(screen.queryByText('请填写平台地址')).toBeNull()
    fireEvent.change(screen.getByPlaceholderText(/XXXX-XXXX/), { target: { value: 'AB12-CD34' } })
    fireEvent.click(screen.getByRole('button', { name: '绑定' }))
    await waitFor(() => { expect(calls).toContain('claim') })
    expect(fetchMock).toHaveBeenCalledWith('/api/platform/link/claim', expect.objectContaining({ method: 'POST' }))
  })

  it('平台地址缺协议时报地址而不是绑定码', async () => {
    const { calls } = stubUnboundFetch()
    render(h(await panel()))
    fireEvent.change(screen.getByPlaceholderText('https://your-platform.example.com'), { target: { value: 'platform.test' } })
    fireEvent.click(await screen.findByRole('button', { name: '绑定' }))
    expect(screen.getByText('平台地址要以 http:// 或 https:// 开头')).toBeTruthy()
    expect(calls).not.toContain('claim')
  })

  it('绑定码按格式校验并报在绑定码项', async () => {
    const { calls } = stubUnboundFetch()
    render(h(await panel()))
    fireEvent.change(screen.getByPlaceholderText('https://your-platform.example.com'), { target: { value: 'https://platform.test' } })
    fireEvent.change(screen.getByPlaceholderText(/XXXX-XXXX/), { target: { value: 'AB' } })
    fireEvent.click(screen.getByRole('button', { name: '绑定' }))
    expect(screen.getByText('请填写平台生成的绑定码（形如 XXXX-XXXX）')).toBeTruthy()
    expect(calls).not.toContain('claim')
    fireEvent.change(screen.getByPlaceholderText(/XXXX-XXXX/), { target: { value: 'ab12-cd34' } })
    fireEvent.click(screen.getByRole('button', { name: '绑定' }))
    await waitFor(() => { expect(calls).toContain('claim') })
  })
})

describe('已绑定隐藏表单与平台充值入口', () => {
  it('已绑定时不显示绑定表单，只显示当前绑定、充值和解绑', async () => {
    stubBoundFetch()
    render(h(await panel()))
    await waitFor(() => { expect(screen.getByText(/当前：张三/)).toBeTruthy() })
    expect(screen.queryByRole('button', { name: '绑定' })).toBeNull()
    expect(screen.queryByPlaceholderText('https://your-platform.example.com')).toBeNull()
    const recharge = screen.getByRole('link', { name: '充值' })
    expect(recharge.getAttribute('href')).toBe('https://platform.test')
    expect(recharge.getAttribute('target')).toBe('_blank')
    expect(screen.getByRole('button', { name: '解绑' })).toBeTruthy()
  })

  it('解绑后重新显示绑定表单', async () => {
    let bound = true
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const action = String(input).split('/').pop() ?? ''
      if (action === 'unbind') bound = false
      return jsonOf(bound ? BOUND : UNBOUND)
    }))
    render(h(await panel()))
    fireEvent.click(await screen.findByRole('button', { name: '解绑' }))
    await waitFor(() => { expect(screen.getByPlaceholderText('https://your-platform.example.com')).toBeTruthy() })
    expect(screen.getByPlaceholderText(/XXXX-XXXX/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: '充值' })).toBeNull()
  })
})
