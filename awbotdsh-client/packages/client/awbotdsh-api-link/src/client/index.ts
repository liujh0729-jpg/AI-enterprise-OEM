/**
 * AWBotDSH 平台绑定（Client 半）：设备绑定卡片挂在「账号与余额」顶部，环境监测仍是独立设置页。
 * 平台在「Agent-Bot → AWBotDSH 主机」生成配对码，这里填「平台地址 + 配对码」，
 * 同时完成平台账号、Remote Host/Client 与手机任务通道。
 * 环境监测检查本机运行时与随包依赖，缺失项可由所有者在本页一键安装。
 */
import { createElement as h, useEffect, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { IconAppsAddOutlineRegular, IconSettingsOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the settings slot map (settings.section, settings.onboarding).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
// Type-only: declares the account page's top slot this plugin contributes to.
import type {} from '@deepseek-ai/dsh-client-ui-settings-account/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { strOf } from '../narrow.js'
import { EnvPanel } from './env-panel.js'
import { PhoneBindingCard } from './phone-binding.js'
import { TaskBoardCard, TaskBoardPanel } from './task-board.js'
import { ApiLinkCard } from './card.js'
import { AppSettings, createAppCardsSource } from './app-settings.js'
import { BrandMark, BrandName, createLinkBrandSource } from './brand.js'
import { createMessageCenterSource } from './message-center-source.js'
import { LinkAccountRow } from './account-row.js'
import { en, NS, zh } from './locales.js'
import { Welcome } from './welcome.js'
import { openSendToPhoneDialog } from './send-to-phone-dialog.js'

export const inject = ['slots', 'locale', 'uiWorkspace']

/** 客户端命令面只用到 register；结构类型避免把基础设施包变成运行时依赖。 */
type CommandUiLike = {
  register: (contribution: {
    name: string
    label: () => string
    description: () => string
    available: () => boolean
    ui: { kind: 'action'; run: () => void }
  }) => () => void
}

/** 链路接口（/api/platform/link/*）返回的 JSON 对象；面板只读它用到的字段，其余原样透传。 */
type LinkRecord = Record<string, unknown>

/**
 * 把无类型的 JSON 收成对象。
 * @param value - 接口返回值。
 * @returns 对象本身；null、数组与非对象按空对象处理。
 */
function recordOf(value: unknown): LinkRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as LinkRecord : {}
}

/**
 * 判断值是否为列表；自定义守卫以免 `Array.isArray` 把元素类型压成 `any[]`。
 * @param value - 待判定的字段值。
 * @returns 是否为数组。
 */
function isList(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

/**
 * 服务器或账号的展示名：站点名优先，其次账号，最后平台地址。
 * @param fields - 接口返回的一行。
 * @returns 展示用文本。
 */
function labelOf(fields: LinkRecord): string {
  return strOf(fields.siteName) || strOf(fields.username) || strOf(fields.baseUrl)
}

/**
 * 调用一条链路接口。
 * @param action - 接口动作名。
 * @param payload - 随请求体发送的参数。
 * @returns 成功时的 JSON 对象；失败时抛出带中文原因的 Error。
 */
async function api(action: string, payload: Record<string, unknown> = {}): Promise<LinkRecord> {
  const res = await fetch('/api/platform/link/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: action, ...payload }),
  })
  const data: unknown = await res.json().catch((): null => null)
  const fields = recordOf(data)
  if (!data || fields.error) throw new Error(strOf(fields.error) || '请求失败')
  return fields
}

/** 接口失败的可读原因：Error 取 message，其余值按文本读取。 */
function failureOf(error: unknown): string {
  return error instanceof Error ? error.message : strOf(error)
}

function Panel(): ReturnType<typeof h> {
  const [status, setStatus] = useState<LinkRecord | null>(null)
  const [method, setMethod] = useState<'account' | 'code'>('account')
  const [baseUrl, setBaseUrl] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [missing, setMissing] = useState<Record<string, string>>({})

  const load = async (): Promise<void> => {
    try {
      const data = await api('status')
      setStatus(data)
      // 回填只在用户还没输入时生效：这里读到的是挂载时的旧 state，直接判断会把刚敲的地址清空。
      setBaseUrl(previous => previous || strOf(data.baseUrl))
    } catch (error: unknown) {
      setMessage(failureOf(error))
    }
  }
  useEffect(() => {
    void load()
  }, [])

  const run = async (
    action: string,
    payload: Record<string, unknown>,
    ok: (data: LinkRecord) => string,
  ): Promise<void> => {
    setBusy(action)
    setMessage('')
    try {
      const data = await api(action, payload)
      setMessage(ok(data))
      setMissing({})
      if (action === 'login') setPassword('')
      if (action === 'logout') { setUsername(''); setPassword(''); setCode('') }
    } catch (error: unknown) {
      setMessage(failureOf(error))
    } finally {
      setBusy('')
      // 失败也可能改了状态（401 清档案、登录半成功），一律重读并广播，界面身份不滞留。
      await load()
      window.dispatchEvent(new Event('awbotdsh-link-changed'))
    }
  }

  const row = { display: 'flex', gap: 8, alignItems: 'center' as const, flexWrap: 'wrap' as const }
  const input = {
    flex: 1, minWidth: 0, borderRadius: 8, padding: '7px 10px', font: 'inherit', fontSize: 13,
    border: '1px solid var(--dsw-alias-border-l2,#d1d5db)',
    background: 'var(--dsw-alias-bg-layer-3,#fff)', color: 'inherit',
  }
  const label = { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)', minWidth: 64 }
  const button = {
    border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)',
    color: 'inherit', borderRadius: 8, padding: '6px 12px', font: 'inherit', fontSize: 13, cursor: 'pointer',
  }
  const primary = {
    ...button, background: 'var(--dsw-alias-button-primary-fill,#111827)',
    color: 'var(--dsw-alias-label-primary-inverted,#fff)', borderColor: 'transparent',
  }
  const muted = { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }
  const danger = { ...button, color: 'var(--dsw-alias-state-error-primary,#b91c1c)' }
  const errorText = { fontSize: 12, color: 'var(--dsw-alias-state-error-primary,#b91c1c)', paddingLeft: 64 }
  const codeValid = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code.trim())
  /** 必填项的缺项原因：按字段给出，点提交时才落屏。 */
  const validate = (): Record<string, string> => {
    const reasons: Record<string, string> = {}
    const address = baseUrl.trim()
    if (!address) reasons.baseUrl = '请填写平台地址'
    else if (!/^https?:\/\//i.test(address)) reasons.baseUrl = '平台地址要以 http:// 或 https:// 开头'
    if (method === 'account') {
      if (!username.trim()) reasons.username = '请填写平台账号'
      if (!password) reasons.password = '请填写平台密码'
    } else if (!codeValid) {
      reasons.code = '请填写平台生成的绑定码（形如 XXXX-XXXX）'
    }
    return reasons
  }
  const submit = (): void => {
    if (busy) return
    const reasons = validate()
    setMissing(reasons)
    if (Object.keys(reasons).length) {
      setMessage('还有必填项没填完：' + Object.values(reasons).join('；'))
      return
    }
    void (method === 'account'
      ? run('login', { baseUrl, username, password }, data => '已登录：' + labelOf(data))
      : run('claim', { baseUrl, code }, data => '已绑定：' + labelOf(data)))
  }
  /** 清掉一个字段的缺项提示，其余字段的提示保持可见。 */
  const clearMissing = (key: string): void => {
    setMissing(prev => Object.fromEntries(Object.entries(prev).filter(([name]) => name !== key)))
  }
  const edit = (key: string, apply: (value: string) => void) => (event: ChangeEvent<HTMLInputElement>): void => {
    apply(event.target.value)
    if (missing[key] !== undefined) clearMissing(key)
  }
  const required = (text: string) => h('span', { style: label }, text,
    h('span', { style: { color: 'var(--dsw-alias-state-error-primary,#b91c1c)', marginLeft: 2 } }, '*'))
  const column = { display: 'flex', flexDirection: 'column' as const, gap: 8 }
  /** 一行必填字段：标签带星号，缺项时紧跟一条红色说明。 */
  const field = (text: string, key: string, control: ReturnType<typeof h>) => h('div', null,
    h('div', { style: row }, required(text), control),
    missing[key] ? h('div', { style: errorText }, missing[key]) : null)
  const servers = status !== null && isList(status.servers) ? status.servers : []
  const currentBase = strOf(status?.baseUrl)
  const currentName = strOf(status?.username)
  const currentPaired = Boolean(status?.paired)
  const signedIn = Boolean(status?.loggedIn) || currentPaired
  const signOut = (): void => {
    if (!window.confirm('退出后会取消进行中的任务、清除已同步的模型渠道，并解除本机与平台账号的绑定。确认退出？')) return
    void run('logout', {}, () => '已退出，可重新登录')
  }
  const tab = (value: 'account' | 'code', text: string) => h('button', {
    type: 'button',
    style: value === method
      ? { ...button, background: 'var(--dsw-alias-button-primary-fill,#111827)', color: 'var(--dsw-alias-label-primary-inverted,#fff)', borderColor: 'transparent' }
      : button,
    onClick: () => { setMethod(value); setMessage(''); setMissing({}) },
  }, text)

  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 680 } },
    h(
      'div',
      {
        style: {
          display: 'flex', flexDirection: 'column', gap: 10, padding: 16, borderRadius: 12,
          border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-2,#fff)',
        },
      },
    h('div', { style: row },
      h('strong', { style: { fontSize: 16 } }, '设备绑定'),
      h('span', { style: muted }, '先填平台地址，再用账号密码登录或使用平台配对码绑定；带 * 的是必填项')),
    h('div', { style: row }, tab('account', '账号密码登录'), tab('code', '绑定码登录')),
    field('平台地址', 'baseUrl', h('input', {
      style: input,
      value: baseUrl,
      placeholder: 'https://your-platform.example.com',
      'aria-invalid': missing.baseUrl !== undefined,
      onChange: edit('baseUrl', setBaseUrl),
    })),
    method === 'account'
      ? h('div', { style: column },
        field('账号', 'username', h('input', {
          style: input,
          value: username,
          autoComplete: 'username',
          placeholder: '平台账号或邮箱',
          'aria-invalid': missing.username !== undefined,
          onChange: edit('username', setUsername),
        })),
        field('密码', 'password', h('input', {
          style: input, type: 'password', value: password, autoComplete: 'current-password', placeholder: '平台密码',
          'aria-invalid': missing.password !== undefined,
          onChange: edit('password', setPassword),
          onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === 'Enter') submit()
          },
        })),
        h('div', { style: muted }, '账号密码只用于换平台会话一次，不在本机保存。'),
      )
      : h('div', { style: column },
        field('绑定码', 'code', h('input', {
          style: input, value: code, maxLength: 9, autoComplete: 'one-time-code',
          placeholder: 'XXXX-XXXX（平台「Agent-Bot → AWBotDSH 主机」生成）',
          'aria-invalid': missing.code !== undefined,
          onChange: edit('code', (value) => { setCode(value.toUpperCase().replace(/[^A-Z0-9-]/g, '')) }),
          onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === 'Enter') submit()
          },
        })),
        h('div', { style: muted },
          '绑定码由平台生成：Agent-Bot → AWBotDSH 主机 → 生成配对码。主机名由客户端自报，不需要在平台填写。'),
      ),
    h('div', { style: row },
      h('button', {
        style: primary,
        disabled: !!busy,
        onClick: submit,
      }, busy === 'login' ? '登录中…' : busy === 'claim' ? '绑定中…' : method === 'account' ? '登录' : '绑定')),
    h('div', { style: { fontSize: 12, color: message.includes('成功') || message.startsWith('已') ? 'var(--dsw-alias-state-success-primary,#047857)' : 'var(--dsw-alias-state-error-primary,#b91c1c)' } }, message || ''),
    servers.length
      ? h('div', { style: { ...row, alignItems: 'stretch', flexDirection: 'column' as const, borderTop: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', paddingTop: 10 } },
        h('div', { style: muted }, '已绑定服务器'),
        ...servers.map((entry) => {
          const fields = recordOf(entry)
          const serverBase = strOf(fields.baseUrl)
          const serverLabel = labelOf(fields)
          const active = Boolean(fields.active)
          return h('div', { key: serverBase, style: row },
            h('span', { style: { flex: 1, minWidth: 0 } }, `${serverLabel} · ${serverBase}`),
            active
              ? h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-state-success-primary,#047857)' } }, '当前')
              : h('button', { style: button, disabled: !!busy, onClick: () => void run('switch', { baseUrl: serverBase }, () => '已切换服务器') }, '切换'),
            active
              ? h('button', { style: button, disabled: !!busy, onClick: () => void run('unbind', {}, () => '已解绑当前服务器') }, '解绑')
              : null)
        }))
      : null,
    h('div', { style: row },
      h('span', { style: { ...muted, flex: 1, minWidth: 0 } },
        currentBase
          ? `当前：${currentName} @ ${currentBase}${currentPaired ? ' · 手机任务已就绪' : ''}`
          : '尚未绑定'),
      signedIn
        ? h('button', { style: danger, disabled: !!busy, onClick: signOut }, busy === 'logout' ? '退出中…' : '退出登录')
        : null)),
    // 账户页下方：手机与主机（B↔C），与上面的平台↔主机（R_AB）各自独立成卡。
    h(PhoneBindingCard))
}

export function apply(ctx: Context): void {
  // “+” → 指令：客户端命令可以精确显示中文标签；host 命令名只允许小写 ASCII。
  ctx.inject(['commandUi'], (scope: Context) => {
    const command = scope.get('commandUi') as CommandUiLike
    scope.effect(() => command.register({
      name: 'send-to-phone',
      label: () => '向手机发指令',
      description: () => '把内容发给已配对的手机执行',
      available: () => true,
      ui: { kind: 'action', run: () => { openSendToPhoneDialog() } },
    }))
  })
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'awbotdsh-api-link: dictionaries')
  const t = ctx.locale.bind(NS)
  const brand = createLinkBrandSource()
  ctx.effect(() => () => { brand.dispose() }, 'awbotdsh-api-link: sidebar brand source')
  const brandInject = () => ({ hooks: { linkBrand: brand } })
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.register({ name: 'sidebar.brand.mark', priority: 1, inject: brandInject }, BrandMark))
  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.register({ name: 'sidebar.brand.name', priority: 1, inject: brandInject }, BrandName))
  // 应用设置：所有应用与基础设置的小卡片都从这里进入；卡片内容由各插件注册。
  const appCards = createAppCardsSource(ctx)
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register({
      name: 'settings.section', id: 'app-settings', order: 1, label: () => t('app.title'), locale: NS,
      children: {
        'settings.app.general': { kind: 'list', scope: 'root' },
        'settings.app.application': { kind: 'list', scope: 'root' },
      },
      inject: () => ({ hooks: { appCards } }),
    }, AppSettings),
  )
  ctx.slots.inject('settings.section.icon', () =>
    ctx.slots.register({ name: 'settings.section.icon', id: 'app-settings' },
      ({ size }: PropsRuntime<'settings.section.icon'>) => h(IconAppsAddOutlineRegular, { size })),
  )
  // 一张卡：配对与 API Key 在上，接口能力在下；设置区只留一个入口。
  ctx.slots.inject('settings.app.general', () =>
    ctx.slots.register({
      name: 'settings.app.general', id: 'awbotdsh-api-link', order: 1, label: () => t('nav.api'), locale: NS,
    }, ApiLinkCard),
  )
  // 手机与主机：B↔C 的独立卡片（配对、平台手机台账、手机绑定票据确认），由账户页设备绑定下方渲染。
  // 新建任务交给 Agent：跳转新会话并预填指令，任务经 awbotdsh_mytask 工具落进同一张表。
  const startTaskDraft = (): void => {
    ctx.uiWorkspace.startSession(undefined, {
      prompt: '我想在「我的任务」里新增一条任务。请根据我的说明整理任务标题与要点，用 awbotdsh_mytask 工具（action=create）创建；信息不够就先问我。',
      whenDraftExists: 'append',
    })
  }
  ctx.slots.inject('settings.app.application', () =>
    ctx.slots.register({
      name: 'settings.app.application', id: 'awbotdsh-tasks', order: 5, label: '我的任务', locale: NS,
      inject: () => ({ onNewTask: startTaskDraft }),
    }, TaskBoardCard),
  )
  // 侧栏面板：「我的任务」排在「自动化任务」（order 10）之上——它是这个人的任务，位置要在系统调度入口前面。
  const TasksPanelIcon = ({ size = 18 }: { size?: number }) => h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true },
    h('path', { d: 'M4 6h10M4 12h10M4 18h7M17 15.5l2 2 3.2-3.6' }),
  )
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: 'awbotdsh-tasks', locale: NS,
    inject: () => ({ onNewTask: startTaskDraft }),
  }, TaskBoardPanel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: 'awbotdsh-tasks', order: 9, label: '我的任务',
  }, TasksPanelIcon))
  ctx.slots.inject('settings.onboarding', () =>
    ctx.slots.register({ name: 'settings.onboarding', id: 'awbotdsh-api-link-welcome', order: -200 },
      (props: PropsRuntime<'settings.onboarding'>) => h(Welcome, { ...props, t })),
  )
  // The binding card is part of the account page now, above its identity and balances.
  ctx.slots.inject('settings.account.top', () =>
    ctx.slots.register({ name: 'settings.account.top' }, Panel),
  )
  // 环境监测：检测与安装都在本页；P2P 配置统一在「应用设置 → P2P 设置」，这里不再重复。
  // AI 修复把提示词交给 Agent：Agent 先调 awbotdsh_env_check，与用户确认后逐项调 awbotdsh_env_install。
  const startEnvRepair = (): void => {
    ctx.uiWorkspace.startSession(undefined, {
      prompt: [
        '请帮我检测并修复这台电脑的运行环境。',
        '1. 先调用 awbotdsh_env_check（action=scan）读取最新环境报告。',
        '2. 用中文逐项说明缺失或需要注意的项、会安装什么以及装到哪里。安装会改动本机，必须先征得我的同意；FFmpeg 的安装会一并提供 FFprobe。',
        '3. 每一项经我确认后，调用 awbotdsh_env_install（confirm=true）；一项完成后再处理下一项。',
        '4. 全部完成后重新调用 awbotdsh_env_check（action=scan）复核，并告诉我还有哪些项没有恢复。',
        '不要跳过我的确认，也不要安装我没有同意的组件。',
      ].join('\n'),
      clearPreviousDraft: true,
    })
  }
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register({
      name: 'settings.section', id: 'awbotdsh-api-link-env', order: 20, label: '环境监测',
      inject: () => ({ onAiRepair: startEnvRepair }),
    }, EnvPanel),
  )
  ctx.slots.inject('settings.section.icon', () =>
    ctx.slots.register({ name: 'settings.section.icon', id: 'awbotdsh-api-link-env' },
      ({ size }: PropsRuntime<'settings.section.icon'>) => h(IconSettingsOutlineRegular, { size })),
  )
  // 数字资产面板已迁至智慧工作（awbotdsh-intelligent-work）；设置（本地根目录、云端来源、P2P 开通）统一在面板的「设置」页签，
  // api-link 只保留后端接口与共享配置，不再在基础设置里另开入口。
  // 左下角账户行：显示设备绑定的平台账户（登录后为用户名），右侧固定小铃铛与提建议灯泡。
  // 以 priority -1 覆盖内核账号菜单（single 槽位最低 priority 渲染）。
  const messages = createMessageCenterSource()
  ctx.effect(() => () => { messages.dispose() }, 'awbotdsh-api-link: message center source')
  ctx.slots.inject('settings.launcher', () =>
    ctx.slots.register({
      name: 'settings.launcher', priority: -1, locale: NS,
      inject: () => ({ hooks: { linkBrand: brand, messages }, refresh: () => { messages.refresh() } }),
    }, LinkAccountRow),
  )
}
