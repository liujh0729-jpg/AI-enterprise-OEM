/**
 * AWBotDSH 默认插件市场 / 技能广场（Client 半）。
 *
 * 侧栏底部入口 + 全屏浮层：技能页搜索/安装/卸载 SkillHub 技能；
 * 插件页展示默认清单与 SkillHub 插件目录，清单内插件可一键安装。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { Button, IconChevronDownOutlineRegular, IconPlusOutlineRegular, IconSkillOutlineRegular, SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { McpHub, type McpHubFace } from './mcp-hub.tsx'
import { createMcpHubFace } from './mcp-hub-face.ts'
import { AppCenter } from './app-center.tsx'
import { createAppCenterFace, type AppCenterFace } from './app-center-face.ts'
import { mergeMarketRows, nextRetryDelay, SKELETON_CARDS, sortMarketRows } from './market-order.ts'

export const inject = ['slots']

const CSS = `
.adm-nav{display:flex;align-items:center;gap:8px;width:100%;border:0;background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;padding:8px 10px;border-radius:8px;cursor:pointer;text-align:left}
.adm-nav:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06))}
.adm-nav-ico{font-size:15px;line-height:1}
.adm-tabs{width:fit-content;min-width:240px;gap:0}.adm-menu{position:absolute;top:40px;right:0;width:320px;max-width:calc(100vw - 48px);padding:4px;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:12px;background:var(--dsw-alias-bg-layer-2,#fff);box-shadow:0 12px 32px rgba(15,23,42,.18);z-index:60}.adm-menu-item{display:flex;flex-direction:column;gap:2px;width:100%;height:72px;padding:6px 12px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}.adm-menu-item:hover{background:var(--dsw-alias-interactive-bg-hover,#f2f3f5)}.adm-menu-title{font-size:13px;font-weight:500}.adm-menu-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#6b7280)}
.adm-tab{border:0;background:transparent;font:inherit;font-size:13px;padding:6px 12px;border-radius:999px;cursor:pointer;color:var(--dsw-alias-label-tertiary,#6b7280)}
.adm-tab.on{background:var(--dsw-alias-interactive-bg-hover,#eef2ff);color:var(--dsw-alias-label-primary,inherit);font-weight:500}
.adm-search{display:flex;gap:8px;padding:12px 18px;border-bottom:1px solid var(--dsw-alias-border-l3,#e5e7eb)}
.adm-input{flex:1;min-width:0;border:1px solid var(--dsw-alias-border-l2,#d1d5db);border-radius:8px;padding:8px 10px;font:inherit;background:var(--dsw-alias-bg-layer-3,#fff);color:inherit}
.adm-btn{border:1px solid var(--dsw-alias-border-l2,#d1d5db);background:var(--dsw-alias-bg-layer-3,#fff);border-radius:8px;padding:7px 12px;font:inherit;font-size:13px;cursor:pointer;color:inherit;white-space:nowrap}
.adm-btn.primary{background:var(--dsw-alias-button-primary-fill,#111827);color:var(--dsw-alias-label-primary-inverted,#fff);border-color:transparent}
.adm-btn:disabled{opacity:.55;cursor:default}
.adm-body{flex:1;min-height:0;overflow:auto;padding:14px 18px 22px}
.adm-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
@media (max-width:960px){.adm-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:600px){.adm-grid{grid-template-columns:1fr}}
.adm-card{border:1px solid var(--dsw-alias-border-l3,#e5e7eb);border-radius:var(--dsw-radius-md,10px);padding:12px 14px;display:flex;flex-direction:column;gap:6px;background:var(--dsw-alias-bg-layer-2,#fff);min-width:0;height:168px;box-sizing:border-box;overflow:hidden}
.adm-name-btn{border:0;background:transparent;padding:0;margin:0;font:inherit;font-size:14px;font-weight:500;color:inherit;text-align:left;cursor:pointer;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.adm-name-btn:hover{color:var(--dsw-alias-state-info-primary,#2563eb);text-decoration:underline}
.adm-card .adm-desc{-webkit-line-clamp:3;flex:1}
.adm-modal-mask{position:fixed;inset:0;background:rgba(15,23,42,.42);display:flex;align-items:center;justify-content:center;z-index:120;padding:24px}
.adm-modal{width:min(620px,100%);max-height:min(82vh,760px);overflow:auto;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary,inherit);border-radius:16px;box-shadow:0 24px 64px rgba(15,23,42,.32);padding:24px 26px;display:flex;flex-direction:column;gap:14px}
.adm-modal-head{display:flex;align-items:flex-start;gap:12px}
.adm-modal-ico{width:48px;height:48px;border-radius:12px;background:var(--dsw-alias-bg-module-platform,#f3f4f6);display:flex;align-items:center;justify-content:center;flex:none;color:var(--dsw-alias-state-info-primary,#2563eb)}
.adm-modal-title{font-size:20px;font-weight:500;line-height:28px;min-width:0;overflow-wrap:anywhere}
.adm-modal-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.adm-modal-actions .adm-btn.primary{background:var(--dsw-alias-button-primary-fill,#111827);color:var(--dsw-alias-label-primary-inverted,#fff);border-color:transparent}
.adm-modal-close{margin-left:auto;border:0;background:transparent;font-size:18px;line-height:1;cursor:pointer;color:var(--dsw-alias-label-tertiary,#6b7280);padding:4px}
.adm-modal-desc{font-size:13px;line-height:22px;color:var(--dsw-alias-label-secondary,#4b5563);white-space:pre-wrap;overflow-wrap:anywhere;max-height:280px;overflow:auto}
.adm-modal-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border-top:1px solid var(--dsw-alias-border-l3,#e5e7eb);border-bottom:1px solid var(--dsw-alias-border-l3,#e5e7eb);padding:14px 0}
.adm-stat{display:flex;flex-direction:column;align-items:center;gap:2px;min-width:0;padding:0 6px}
.adm-stat-value{font-size:15px;font-weight:500;display:flex;align-items:center;gap:4px;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.adm-stat-label{font-size:12px;color:var(--dsw-alias-label-tertiary,#9ca3af)}
.adm-modal-more{font-size:12px;color:var(--dsw-alias-label-tertiary,#9ca3af);display:flex;flex-direction:column;gap:6px}
.adm-modal-more code{display:block;background:var(--dsw-alias-bg-module-platform,#f3f4f6);border-radius:8px;padding:8px 12px;font-size:12px;color:var(--dsw-alias-label-secondary,#4b5563);overflow-wrap:anywhere}
.adm-modal-error{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary,#b91c1c);background:var(--dsw-alias-state-error-tertiary,#fef2f2);border-radius:8px;padding:8px 12px;white-space:pre-wrap;overflow-wrap:anywhere}
.adm-modal-notice{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#4b5563);background:var(--dsw-alias-bg-module-platform,#f3f4f6);border-radius:8px;padding:8px 12px;white-space:pre-wrap;overflow-wrap:anywhere}
.adm-row{display:flex;align-items:center;gap:8px;min-width:0}
.adm-name{font-size:14px;font-weight:500;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.adm-badge{font-size:11px;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-state-success-tertiary,#ecfdf5);color:var(--dsw-alias-state-success-primary,#047857);flex:none}
.adm-badge.plain{background:var(--dsw-alias-bg-module-platform,#f3f4f6);color:var(--dsw-alias-label-tertiary,#6b7280)}
.adm-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#6b7280);display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden;min-height:0}
.adm-foot{display:flex;align-items:center;gap:8px;justify-content:flex-end;margin-top:2px}
.adm-note{font-size:12px;color:var(--dsw-alias-label-caption,#9ca3af);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.adm-status{padding:8px 18px;border-top:1px solid var(--dsw-alias-border-l3,#e5e7eb);font-size:12px;color:var(--dsw-alias-label-tertiary,#6b7280);min-height:34px;display:flex;align-items:center;gap:8px}
.adm-empty{padding:40px 0;text-align:center;color:var(--dsw-alias-label-caption,#9ca3af);font-size:13px}
.adm-skeleton{position:relative;overflow:hidden;border-radius:6px;background:var(--dsw-alias-bg-module-platform,#f3f4f6)}
.adm-skeleton::after{content:'';position:absolute;inset:0;transform:translateX(-100%);background:linear-gradient(90deg,transparent,rgba(255,255,255,.55),transparent);animation:adm-shimmer 1.4s ease-in-out infinite}
@keyframes adm-shimmer{100%{transform:translateX(100%)}}
.adm-skeleton-title{height:14px;width:62%}
.adm-skeleton-line{height:10px;width:100%}
.adm-skeleton-line.short{width:74%}
.adm-skeleton-note{height:10px;width:40%}
.adm-skeleton-btn{height:24px;width:56px;border-radius:999px}
@media (prefers-reduced-motion:reduce){.adm-skeleton::after{animation:none}}
.adm-btn.danger{color:var(--dsw-alias-state-error-primary,#b91c1c);border-color:var(--dsw-alias-state-error-primary,#b91c1c)}
.bs-tabs{display:flex;gap:6px;flex-wrap:wrap}
.bs-tab{border:0;background:transparent;font:inherit;font-size:13px;padding:6px 12px;border-radius:999px;cursor:pointer;color:var(--dsw-alias-label-tertiary,#6b7280)}
.bs-tab.on{background:var(--dsw-alias-interactive-bg-hover,#eef2ff);color:var(--dsw-alias-label-primary,inherit);font-weight:500}
`

/** 与 Web 端技能中心一致：默认推荐关键词。 */
const DEFAULT_SKILL_KEYWORD = 'AIPDD'
/** 技能广场默认展示条数。 */
const SKILL_MARKET_LIMIT = 60
let clientCtx: Context | undefined

/** One market row: the endpoint returns heterogeneous JSON, so every field is optional and loosely typed at this boundary. */
interface Card {
  slug?: string
  name?: string
  owner?: string
  spec?: string
  version?: string
  description?: string
  category?: string
  source?: string
  updatedAt?: string
  downloads?: number
  stars?: number
  pageUrl?: string
  installed?: boolean
  builtin?: boolean
  managed?: boolean
  removable?: boolean
  [field: string]: unknown
}

/** Response body of the market HTTP endpoint: `ok` gates the payload, `error` is user-facing text. */
interface MarketResponse {
  ok?: boolean
  error?: string
  // oxlint-disable-next-line typescript/no-explicit-any -- the endpoint returns heterogeneous JSON rendered directly as cards
  [key: string]: any
}

async function api(method: string, payload: Record<string, unknown> = {}): Promise<MarketResponse> {
  const res = await fetch('/awbotdsh-market?method=' + encodeURIComponent(method), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method, ...payload }),
  })
  const data = (await res.json().catch(() => ({ ok: false, error: '返回不是 JSON' }))) as MarketResponse
  if (data.ok !== true) { const message: string = data.error ?? '请求失败'; throw new Error(message) }
  return data
}

function SkillCard(props: { item: Card; busy: boolean; onOpen: () => void }): ReturnType<typeof h> {
  const { item } = props
  return h(
    'div',
    { className: 'adm-card' },
    h(
      'div',
      { className: 'adm-row' },
      h('button', { type: 'button', className: 'adm-name-btn', title: String(item.name ?? item.slug), onClick: props.onOpen }, String(item.name ?? item.slug)),
      item.installed ? h('span', { className: 'adm-badge' }, '已安装') : null,
      item.category ? h('span', { className: 'adm-badge plain' }, item.category) : null,
    ),
    h('div', { className: 'adm-desc' }, item.description ?? ''),
    h(
      'div',
      { className: 'adm-foot' },
      h('span', { className: 'adm-note' }, `↓ ${item.downloads || 0} · ${item.slug}`),
      h('button', { className: 'adm-btn', onClick: props.onOpen }, '详情'),
    ),
  )
}

/** 打开外部链接：优先用侧栏浏览器（Chromium），不可用时退回新标签页。 */
function openExternal(url: string): void {
  const sidebar = clientCtx?.get('sidebarRight', false) as { openTab?(id: string, options: { params: { url: string } }): void } | undefined
  if (sidebar?.openTab) sidebar.openTab('browser', { params: { url } })
  else window.open(url, '_blank', 'noopener,noreferrer')
}

/** 在 Agent 中打开新会话并加载该技能：把技能名写进草稿，由 Agent 读取技能完成用户需求。 */
function tryInAgent(item: Card): void {
  const skill = item.slug ?? item.name ?? ''
  const prompt = `使用技能「${skill}」完成任务：`
  const workspace = clientCtx?.get('uiWorkspace', false) as { startSession?(id: undefined, options: { prompt: string; whenDraftExists: 'append' }): void } | undefined
  if (workspace?.startSession) workspace.startSession(undefined, { prompt, whenDraftExists: 'append' })
  else void navigator.clipboard.writeText(prompt)
}

/** 打开时按 Esc 关闭弹层。 */
function useEscape(onClose: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [onClose])
}

/** 技能详情弹层：标题、操作（安装 / 去试试 / 详细）、描述、统计与来源信息。 */
function SkillDetail(props: {
  item: Card
  busy: boolean
  error: string
  notice: string
  onInstall: () => void
  onClose: () => void
}): ReturnType<typeof h> {
  const { item, busy } = props
  useEscape(props.onClose)
  const stats: Array<[string, string]> = [
    ['版本', item.version ? `v${item.version}` : '—'],
    ['下载量', String(item.downloads || 0)],
    ['分类', item.category || '未分类'],
    ['来源', 'SkillHub'],
  ]
  return h(
    'div',
    { className: 'adm-modal-mask', onClick: (event: React.MouseEvent) => { if (event.target === event.currentTarget) props.onClose() } },
    h(
      'div',
      { className: 'adm-modal', role: 'dialog', 'aria-modal': true, 'aria-label': String(item.name ?? item.slug) },
      h(
        'div',
        { className: 'adm-modal-head' },
        h('div', { className: 'adm-modal-ico' }, h(IconSkillOutlineRegular, { size: 26 })),
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { className: 'adm-modal-title' }, String(item.name ?? item.slug)),
          h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#9ca3af)', marginTop: 2 } }, item.slug ?? ''),
        ),
        h('button', { type: 'button', className: 'adm-modal-close', 'aria-label': '关闭', onClick: props.onClose }, '×'),
      ),
      h(
        'div',
        { className: 'adm-modal-actions' },
        item.installed
          ? h('button', { className: 'adm-btn primary', onClick: () => { props.onClose(); tryInAgent(item) } }, '去试试')
          : h('button', { className: 'adm-btn primary', disabled: busy, onClick: props.onInstall }, busy ? '安装中…' : '安装'),
        item.pageUrl ? h('button', { className: 'adm-btn', onClick: () => { openExternal(String(item.pageUrl)) } }, '详细') : null,
      ),
      props.error
        ? h('div', { className: 'adm-modal-error', role: 'alert' }, props.error)
        : props.notice
          ? h('div', { className: 'adm-modal-notice', role: 'status' }, props.notice)
          : null,
      h('div', { className: 'adm-modal-desc' }, item.description || '暂无描述'),
      h('div', { className: 'adm-modal-stats' },
        ...stats.map(([label, value]) => h('div', { className: 'adm-stat', key: label },
          h('span', { className: 'adm-stat-value', title: value }, value),
          h('span', { className: 'adm-stat-label' }, label),
        )),
      ),
      h('div', { className: 'adm-modal-more' }, '更多', h('code', null, `ID: ${item.slug ?? ''}`)),
    ),
  )
}

function PluginCard(props: { item: Card; busy: boolean; onInstall: () => void; onOpen: () => void }): ReturnType<typeof h> {
  const { item, busy } = props
  const canInstall = Boolean(item.spec) && !item.installed
  return h(
    'div',
    { className: 'adm-card' },
    h(
      'div',
      { className: 'adm-row' },
      h('span', { className: 'adm-name', title: String(item.name) }, String(item.name)),
      item.builtin ? h('span', { className: 'adm-badge' }, '内置') : null,
      item.installed && !item.builtin ? h('span', { className: 'adm-badge' }, '已安装') : null,
      item.source === 'remote' ? h('span', { className: 'adm-badge plain' }, '远程目录') : null,
      item.source === 'skillhub' ? h('span', { className: 'adm-badge plain' }, 'SkillHub') : null,
    ),
    h('div', { className: 'adm-desc' }, item.description ?? ''),
    h(
      'div',
      { className: 'adm-foot' },
      h('span', { className: 'adm-note' }, item.version ? `v${item.version}` : ''),
      item.source === 'skillhub'
        ? h('span', { className: 'adm-note' }, `↑ ${String(item.stars || 0)}`)
        : null,
      item.installed
        ? h('button', { className: 'adm-btn', onClick: props.onOpen }, '打开')
        : canInstall
          ? h('button', { className: 'adm-btn primary', disabled: busy, onClick: props.onInstall }, busy ? '安装中…' : '安装')
          : null,
    ),
  )
}

function SkillsPanel(): ReturnType<typeof h> {
  const [query, setQuery] = useState(DEFAULT_SKILL_KEYWORD)
  const [items, setItems] = useState<Card[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState('')
  const [status, setStatus] = useState('')
  const [detail, setDetail] = useState<Card | null>(null)
  /** 弹层里的安装结果：错误与提示必须显示在弹层内，否则会被遮罩挡住。 */
  const [detailError, setDetailError] = useState('')
  const [detailNotice, setDetailNotice] = useState('')

  const load = async (next: string = query): Promise<void> => {
    setLoading(true)
    setStatus('')
    try {
      const keyword = next.trim() || DEFAULT_SKILL_KEYWORD
      const data = await api('skills.search', { query: keyword, limit: SKILL_MARKET_LIMIT })
      const list = Array.isArray(data.items) ? data.items : []
      setItems(list)
      setStatus(list.length ? '' : '没有匹配结果')
    } catch (err) {
      setItems([])
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(DEFAULT_SKILL_KEYWORD)
  }, [])

  const install = async (item: Card): Promise<void> => {
    setBusy(String(item.slug))
    setDetailError('')
    setDetailNotice(`正在安装 ${String(item.slug)}…`)
    setStatus(`正在安装 ${String(item.slug)}…`)
    try {
      const data = await api('skills.install', { slug: item.slug, version: item.version || undefined })
      const warnings = Array.isArray(data.warnings) ? data.warnings.map(String) : []
      const message = `已安装：${String(data.name ?? item.slug)}`
      const notice = warnings.length === 0
        ? message
        : `${message}\n安全检查提示：命中「${warnings.join('」「')}」，已照常安装；请确认该技能会执行这些命令。`
      setStatus(notice)
      setDetailNotice(notice)
      setDetail(current => current && current.slug === item.slug ? { ...current, installed: true } : current)
      await load(query)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setStatus(message)
      setDetailNotice('')
      setDetailError(message)
    } finally {
      setBusy('')
    }
  }

  const openDetail = (item: Card): void => {
    setDetailError('')
    setDetailNotice('')
    setDetail(item)
  }

  return h(
    'div',
    { style: { padding: '4px 2px', display: 'flex', flexDirection: 'column', gap: 10 } },
    h('style', null, CSS),
    h(
      'div',
      { className: 'adm-search', style: { padding: 0, border: 0 } },
      h('input', {
        className: 'adm-input',
        value: query,
        placeholder: '搜索技能，如 AIPDD、PDF、周报',
        onChange: (event: React.ChangeEvent<HTMLInputElement>) =>{  setQuery(event.target.value) },
        onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => { if (event.key === 'Enter') void load(query) },
      }),
      h('button', { className: 'adm-btn', onClick: () => void load(query) }, '搜索'),
      h('button', { className: 'adm-btn', onClick: () => { setQuery(DEFAULT_SKILL_KEYWORD); void load(DEFAULT_SKILL_KEYWORD) } }, '重置'),
    ),
    loading
      ? h(CardSkeletonGrid, { label: '加载技能中' })
      : items.length === 0
        ? h('div', { className: 'adm-empty' }, status || '没有内容')
        : h(
          'div',
          { className: 'adm-grid' },
          ...items.map(item => h(SkillCard, { key: item.slug, item, busy: busy === item.slug, onOpen: () => { openDetail(item) } })),
        ),
    detail
      ? h(SkillDetail, {
        item: detail,
        busy: busy === detail.slug,
        error: detailError,
        notice: busy === detail.slug ? detailNotice : (detailError ? '' : detailNotice),
        onInstall: () => void install(detail),
        onClose: () => { setDetail(null); setDetailError(''); setDetailNotice('') },
      })
      : null,
    h('div', { className: 'adm-status', style: { borderTop: 0, padding: '0 2px' } }, status || '技能安装到 $DSH_HOME/skills'),
  )
}

function InstalledSkills(): ReturnType<typeof h> {
  const [items, setItems] = useState<Card[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [status, setStatus] = useState('')
  const [detail, setDetail] = useState<Card | null>(null)

  const load = async (): Promise<void> => {
    setLoading(true)
    try {
      const data = await api('skills.list')
      setItems(Array.isArray(data.items) ? data.items : [])
      setStatus('')
    } catch (err) {
      setItems([])
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const remove = async (item: Card): Promise<void> => {
    const label = item.name ?? item.slug ?? ''
    if (!window.confirm(`确定卸载「${label}」？技能文件会从本机删除。`)) return
    setBusy(item.slug ?? '')
    setStatus('')
    try {
      await api('skills.uninstall', { slug: item.slug, source: item.source })
      setStatus(`已卸载：${label}`)
      setDetail(null)
      await load()
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
  }

  if (loading) return h(CardSkeletonGrid, { label: '加载已安装技能中' })
  if (items.length === 0) {
    return h('div', { className: 'adm-empty' }, status || '还没有安装技能，去「技能广场」挑一个')
  }
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
    h('style', null, CSS),
    h(
      'div',
      { className: 'adm-grid' },
      ...items.map(item => h(
        'div',
        { className: 'adm-card', key: item.slug },
        h('div', { className: 'adm-row' },
          h('button', { type: 'button', className: 'adm-name-btn', title: item.name || item.slug, onClick: () => { setDetail(item) } }, item.name || item.slug),
          h('span', { className: 'adm-badge plain' }, item.managed === false ? (item.source || '系统') : item.slug),
        ),
        h('div', { className: 'adm-desc' }, item.description || ''),
        h('div', { className: 'adm-foot' },
          h('span', { className: 'adm-note' }, item.updatedAt ? `更新于 ${item.updatedAt.slice(0, 10)}` : ''),
          item.removable === false ? null : h('button', {
            className: 'adm-btn danger',
            disabled: busy === item.slug,
            onClick: () => void remove(item),
          }, busy === item.slug ? '卸载中…' : '卸载'),
        ),
      )),
    ),
    detail
      ? h(SkillDetail, {
        item: { ...detail, installed: true },
        busy: busy === detail.slug,
        error: '',
        notice: '',
        onInstall: () => undefined,
        onClose: () => { setDetail(null) },
      })
      : null,
    status ? h('div', { className: 'adm-status', style: { borderTop: 0, padding: '0 2px' } }, status) : null,
  )
}

function SkillsPage({ mcpHub, appCenter }: { mcpHub: McpHubFace; appCenter: AppCenterFace }): ReturnType<typeof h> {
  const [tab, setTab] = useState<'market' | 'installed' | 'mcp' | 'apps'>('market')
  const [uploading, setUploading] = useState(false)
  const [message, setMessage] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const close = (event: MouseEvent) => {
      if (!(event.target instanceof Node) || !menuRef.current?.contains(event.target)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () =>{  document.removeEventListener('mousedown', close) }
  }, [menuOpen])

  const createSkill = (): void => {
    setMenuOpen(false)
    const prompt = '进入技能创造模式：请先问我 3 个关键问题，了解我希望这个技能解决什么问题、在什么场景触发、需要哪些工具或输出格式；然后在本机 $DSH_HOME/skills 下新建技能目录并写入 SKILL.md。name 必须是 [a-z0-9-] 形式，description 要写清触发场景；不要覆盖已有技能。'
    const workspace = clientCtx?.get('uiWorkspace') as { startSession?(id: undefined, options: { prompt: string; whenDraftExists: 'append' }): void } | undefined
    if (workspace?.startSession) workspace.startSession(undefined, { prompt, whenDraftExists: 'append' })
    else { void navigator.clipboard.writeText(prompt); setMessage('已复制创作提示词，可粘贴到会话中') }
  }

  const importSkill = async (file: File): Promise<void> => {
    setUploading(true)
    setMessage('')
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => {
          resolve(typeof reader.result === 'string' ? reader.result.split(',')[1] ?? '' : '')
        }
        reader.onerror = () =>{  reject(new Error('读取技能文件失败')) }
        reader.readAsDataURL(file)
      })
      const slug = file.name.replace(/\.(zip|md|markdown)$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || (`skill-${Date.now()}`)
      const result = await api('skills.import', { slug, data, filename: file.name })
      setMessage(`已添加：${String(result.name ?? slug)}`)
      setTab('installed')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setUploading(false)
    }
  }

  const header = h(
    'div',
    { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 } },
    h('div', null,
      h('h1', { style: { margin: 0, fontSize: 20, fontWeight: 500, lineHeight: '28px' } }, '技能-MCP-应用中心'),
      h('p', { style: { margin: '4px 0 0', fontSize: 13, lineHeight: '20px', color: 'var(--dsw-alias-label-secondary,#6b7280)' } },
        '搜索并安装 SkillHub 技能，或在 MCP Hub 里添加、启用和测试 MCP 服务器。'),
    ),
    h('div', { ref: menuRef, style: { display: 'flex', alignItems: 'center', paddingTop: 4, position: 'relative' } },
      h('input', {
        ref: fileRef,
        type: 'file',
        accept: '.zip,.md,.markdown,application/zip,text/markdown',
        style: { display: 'none' },
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void importSkill(file)
        },
      }),
      h('div', { style: { display: 'inline-flex' } },
        h(Button, {
          variant: 'primary',
          size: 'sm',
          icon: h(IconPlusOutlineRegular, { size: 13 }),
          style: { height: 32, padding: '0 12px', borderRadius: '8px 0 0 8px', fontSize: 13, lineHeight: '20px', borderRight: 0 },
          disabled: uploading,
          onClick: () => fileRef.current?.click(),
        }, uploading ? '导入中…' : '添加技能'),
        h(Button, {
          variant: 'primary',
          size: 'sm',
          'aria-label': '选择添加技能方式',
          style: { width: 32, padding: 0, height: 32, borderRadius: '0 8px 8px 0', borderLeft: '0.5px solid rgba(255,255,255,.3)' },
          onClick: () =>{  setMenuOpen(value => !value) },
        }, h(IconChevronDownOutlineRegular, { size: 14 })),
      ),
      menuOpen ? h('div', { className: 'adm-menu' },
        h('button', { type: 'button', className: 'adm-menu-item', onClick: createSkill },
          h('span', { className: 'adm-menu-title' }, '让 Agent 创造技能'),
          h('span', { className: 'adm-menu-desc' }, '进入创造模式，制作属于你的技能'),
        ),
      ) : null,
    ),
  )

  return h(
    'div',
    { style: { height: '100%', overflow: 'auto', padding: '0 clamp(24px,4vw,48px)', color: 'var(--dsw-alias-label-primary,inherit)' } },
    h('style', null, CSS),
    h(
      'div',
      { style: { maxWidth: 960, width: '100%', margin: '0 auto', paddingTop: 28, paddingBottom: 40, display: 'flex', flexDirection: 'column', gap: 16 } },
      header,
      message ? h('div', { style: { fontSize: 12, color: message.startsWith('已添加') ? 'var(--dsw-alias-state-success-primary,#047857)' : 'var(--dsw-alias-state-error-primary,#b91c1c)' } }, message) : null,
      h(SegmentedTabs, {
        size: 'sm',
        className: 'adm-tabs',
        label: '技能页签',
        value: tab,
        onChange: (next: string) =>{  setTab(next === 'installed' ? 'installed' : next === 'mcp' ? 'mcp' : next === 'apps' ? 'apps' : 'market') },
        items: [
          { value: 'market', label: '技能广场', id: 'skills-market-tab', panelId: 'skills-market-panel' },
          { value: 'installed', label: '已安装', id: 'skills-installed-tab', panelId: 'skills-installed-panel' },
          { value: 'mcp', label: 'MCP Hub', id: 'skills-mcp-tab', panelId: 'skills-mcp-panel' },
          { value: 'apps', label: '应用中心', id: 'skills-apps-tab', panelId: 'skills-apps-panel' },
        ],
      }),
      h('div', { style: { marginTop: 16 } }, tab === 'market' ? h(SkillsPanel) : tab === 'installed' ? h(InstalledSkills) : tab === 'apps' ? h(AppCenter, { face: appCenter }) : h(McpHub, { face: mcpHub })),
    ),
  )
}
function SkillsIcon({ size = 18 }: { size?: number }): ReturnType<typeof h> {
  return h(IconSkillOutlineRegular, { size })
}

/** 插件卡片骨架：3 列网格里与 PluginCard 同尺寸的占位。 */
function PluginCardSkeleton({ index }: { index: number }): ReturnType<typeof h> {
  return h(
    'div',
    { className: 'adm-card', 'aria-hidden': true, 'data-skeleton': String(index) },
    h('div', { className: 'adm-row' },
      h('div', { className: 'adm-skeleton adm-skeleton-title' }),
      h('div', { className: 'adm-skeleton', style: { width: 34, height: 16, borderRadius: 999, flex: 'none' } }),
    ),
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, flex: 1 } },
      h('div', { className: 'adm-skeleton adm-skeleton-line' }),
      h('div', { className: 'adm-skeleton adm-skeleton-line short' }),
    ),
    h('div', { className: 'adm-row', style: { justifyContent: 'flex-end' } },
      h('div', { className: 'adm-skeleton adm-skeleton-note' }),
      h('div', { className: 'adm-skeleton adm-skeleton-btn' }),
    ),
  )
}

/** 骨架网格：整行 3 列，行数与真实卡片一致。 */
function CardSkeletonGrid({ label = '加载中' }: { label?: string }): ReturnType<typeof h> {
  return h(
    'div',
    { className: 'adm-grid', role: 'status', 'aria-label': label, 'aria-busy': true },
    ...Array.from({ length: SKELETON_CARDS }, (_, index) => h(PluginCardSkeleton, { key: index, index })),
  )
}

function MarketPanel({ openPackage }: { openPackage?: (name: string) => void }): ReturnType<typeof h> {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<Card[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [status, setStatus] = useState('')
  const [githubNote, setGithubNote] = useState('')
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const retryAttempt = useRef(0)
  const mounted = useRef(true)

  // 首屏：先拿本地目录（缓存优先），有内容立即渲染；GitHub 数据后到再合并到最前。
  const load = async (nextQuery: string = query): Promise<void> => {
    setLoading(true)
    setStatus('')
    let local: Card[] = []
    try {
      const quick = await api('plugins.searchLocal', { query: nextQuery })
      local = Array.isArray(quick.items) ? quick.items as Card[] : []
      if (mounted.current && local.length) {
        setItems(sortMarketRows(local))
        setLoading(false)
      }
      const data = await api('plugins.search', { query: nextQuery })
      const list = Array.isArray(data.items) ? data.items as Card[] : []
      const catalog = (data.catalog ?? {}) as { github?: { error?: string | null } }
      if (!mounted.current) return
      setItems(mergeMarketRows(local, list))
      setStatus(list.length || local.length ? '' : '没有匹配结果')
      if (catalog.github?.error) scheduleGithubRetry(nextQuery)
      else {
        setGithubNote('')
        retryAttempt.current = 0
      }
    } catch (err) {
      if (!mounted.current) return
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      if (mounted.current) setLoading(false)
    }
  }

  // GitHub 不通时后台退避重试；成功后重新合并，失败保持一行不显眼提示。
  const scheduleGithubRetry = (nextQuery: string): void => {
    setGithubNote('GitHub 插件目录暂时不可用，正在后台重试')
    if (retryTimer.current !== undefined) return
    const wait = nextRetryDelay(retryAttempt.current, 5)
    retryAttempt.current += 1
    retryTimer.current = setTimeout(() => {
      retryTimer.current = undefined
      if (!mounted.current) return
      void (async () => {
        try {
          const data = await api('plugins.search', { query: nextQuery })
          const list = Array.isArray(data.items) ? data.items as Card[] : []
          const catalog = (data.catalog ?? {}) as { github?: { error?: string | null } }
          if (!mounted.current) return
          setItems(previous => mergeMarketRows(previous, list))
          if (catalog.github?.error) scheduleGithubRetry(nextQuery)
          else { setGithubNote(''); retryAttempt.current = 0 }
        } catch {
          scheduleGithubRetry(nextQuery)
        }
      })()
    }, wait)
  }

  useEffect(() => {
    mounted.current = true
    void load('')
    return () => {
      mounted.current = false
      if (retryTimer.current !== undefined) clearTimeout(retryTimer.current)
    }
  }, [])

  const installPlugin = async (item: Card): Promise<void> => {
    setBusy(String(item.name))
    setStatus(`正在安装 ${String(item.name)}…`)
    try {
      const data = await api('plugins.install', { name: item.name })
      setStatus(data.restartRequired ? '已安装，重启 AWBotDSH 后生效' : '本来就已安装')
      await load(query)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
  }

  return h(
    'div',
    { style: { padding: '4px 2px', display: 'flex', flexDirection: 'column', gap: 10 } },
    h('style', null, CSS),
    h(
      'div',
      { className: 'adm-search', style: { padding: 0, border: 0 } },
      h('input', {
        className: 'adm-input',
        value: query,
        placeholder: '搜索插件，如 MCP、浏览器',
        onChange: (event: React.ChangeEvent<HTMLInputElement>) =>{  setQuery(event.target.value) },
        onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => { if (event.key === 'Enter') void load(query) },
      }),
      h('button', { className: 'adm-btn', onClick: () => void load(query) }, '搜索'),
      h('button', { className: 'adm-btn', onClick: () => {
        void (async () => {
          let note = ''
          try {
            const data = await api('plugins.refreshCatalog')
            const catalog = (data.catalog ?? {}) as { error?: string; remote?: number; github?: { error?: string } }
            note = catalog.error
              ? `目录刷新失败：${catalog.error}`
              : `目录已刷新（远程 ${catalog.remote ?? 0} 项）`
            if (catalog.github?.error) scheduleGithubRetry(query)
          } catch (error) {
            note = error instanceof Error ? error.message : String(error)
          }
          await load(query)
          setStatus(note)
        })()
      } }, '刷新目录'),
      h('button', { className: 'adm-btn', onClick: () => { setQuery(''); void load('') } }, '重置'),
    ),
    loading && items.length === 0
      ? h(CardSkeletonGrid)
      : items.length === 0
        ? h('div', { className: 'adm-empty' }, status || '没有内容')
        : h(
          'div',
          { className: 'adm-grid' },
          ...items.map(item => h(PluginCard, {
            key: String(item.name) + String(item.owner),
            item,
            busy: busy === item.name,
            onInstall: () => void installPlugin(item),
            onOpen: () => openPackage?.(item.name ?? ''),
          })),
        ),
    h('div', { className: 'adm-status', style: { borderTop: 0, padding: '0 2px' } }, status || githubNote || '插件安装到当前 profile'),
  )
}

export function apply(ctx: Context): void {
  clientCtx = ctx
  // SkillHub 自带的侧栏底部「插件广场」与我们的插件页页签重复，隐藏其入口。
  const style = document.createElement('style')
  style.dataset.awbotdsh = 'hide-skillhub-plaza'
  style.textContent = '.sh-plaza-wrap,.sh-plaza-trigger,.dwmc-scrim{display:none!important}'
  document.head.appendChild(style)
  ctx.effect(() => () =>{  style.remove() })
  const mcpHub = createMcpHubFace(ctx)
  const appCenter = createAppCenterFace()
  ctx.slots.inject('main', () =>
    ctx.slots.register({ name: 'main', key: 'awbotdsh-skills', inject: () => ({ mcpHub, appCenter }) }, SkillsPage),
  )
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({ name: 'sidebar.panellist', id: 'awbotdsh-skills', order: 5, label: '技能-MCP-应用中心' }, SkillsIcon),
  )
  // The plugin-manager owns the `plugins.tab` slot declaration; this package does not reference it.
  ;(ctx.slots as { inject(key: string, callback: () => unknown): void }).inject('plugins.tab', () =>
    ctx.slots.register({ name: 'plugins.tab', id: 'awbotdsh-market', order: 0, label: '插件广场' } as never, MarketPanel),
  )
}
