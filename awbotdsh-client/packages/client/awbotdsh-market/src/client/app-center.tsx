/**
 * 应用中心页签：融合 OEM「应用中心」的应用搜索与应用市场两个 TAB。
 *
 * - 市场：分类筛选 + 分页浏览目录；
 * - 搜索：一个关键词同时搜目录，结果标出来源；
 * - 详情：点卡片就地展开条目详情，不改跳外部站点。
 * 数据经 {@link AppCenterFace} 由 Host 代取外部公开目录，组件不接触 ctx。
 */
import { createElement as h, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AppCenterDetail, AppCenterFace, AppCenterItem, AppCenterPage } from './app-center-face.ts'

/** 注入的能力面。 */
export interface AppCenterProps {
  readonly face: AppCenterFace
}

const PAGE_SIZE = 12
/** 开发者站与开发说明，与 OEM 应用市场页的「立刻接入应用」「开发说明」同一地址。 */
const DEVELOPER_URL = 'https://app.chandler.work/'
const DEVELOPER_GUIDE_URL = 'https://aiworkin.feishu.cn/wiki/TyoqwzeKminJlokLFcYclwdgncg'
const EMPTY_PAGE: AppCenterPage = { items: [], total: 0, page: 1, pageSize: PAGE_SIZE, categories: [] }

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function AppCard({ item, onOpen }: { item: AppCenterItem; onOpen: () => void }): ReturnType<typeof h> {
  return h('div', { className: 'adm-card', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
    h('div', { className: 'adm-row' },
      h('span', { className: 'adm-name' }, item.name || '未命名应用'),
      item.category ? h('span', { className: 'adm-badge' }, item.category) : null),
    h('div', { className: 'adm-desc' }, item.description || '该应用还没有填写简介'),
    item.homepageUrl ? h('div', { className: 'adm-note' }, item.homepageUrl) : null,
    h('div', { className: 'adm-row' },
      h('button', { type: 'button', className: 'adm-btn', onClick: onOpen }, '查看详情'),
      item.homepageUrl
        ? h('a', { className: 'adm-btn', href: item.homepageUrl, target: '_blank', rel: 'noopener noreferrer', style: { textDecoration: 'none' } }, '打开首页')
        : null))
}

function AppDetail({ detail, busy, onClose }: { detail: AppCenterDetail; busy: boolean; onClose: () => void }): ReturnType<typeof h> {
  return h('div', { className: 'adm-card', style: { display: 'flex', flexDirection: 'column', gap: 8 } },
    h('div', { className: 'adm-row' },
      h('span', { className: 'adm-name' }, detail.name || '未命名应用'),
      detail.category ? h('span', { className: 'adm-badge' }, detail.category) : null,
      h('button', { type: 'button', className: 'adm-btn', style: { marginLeft: 'auto' }, disabled: busy, onClick: onClose }, '关闭')),
    h('div', { className: 'adm-desc', style: { whiteSpace: 'pre-wrap' } }, detail.description || '该应用还没有填写简介'),
    h('div', { className: 'adm-note' }, `应用标识：${detail.clientId || '—'}`),
    h('div', { className: 'adm-note' }, `授权范围：${detail.scopes.length ? detail.scopes.join('、') : '未声明'}`),
    h('div', { className: 'adm-note' }, `发布时间：${detail.publishedAt ?? '未公开'}`),
    detail.homepageUrl
      ? h('a', { className: 'adm-btn', href: detail.homepageUrl, target: '_blank', rel: 'noopener noreferrer', style: { textDecoration: 'none', alignSelf: 'flex-start' } }, `打开首页 ${detail.homepageUrl}`)
      : h('div', { className: 'adm-note' }, '该应用没有可打开的首页地址。'))
}

/**
 * 应用中心页签内容。
 * @param props - 注入的能力面。
 * @returns 搜索 + 分类筛选 + 列表 + 详情。
 */
export function AppCenter({ face }: AppCenterProps): ReactNode {
  const [mode, setMode] = useState<'market' | 'search'>('market')
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<AppCenterPage>(EMPTY_PAGE)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [detail, setDetail] = useState<AppCenterDetail | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    setLoading(true)
    setError('')
    face.list({ page, pageSize: PAGE_SIZE, ...(category ? { category } : {}), ...(query ? { q: query } : {}) })
      .then((next) => { setData(next) })
      .catch((caught: unknown) => { setData(EMPTY_PAGE); setError(errorText(caught)) })
      .finally(() => { setLoading(false) })
  }, [face, page, category, query])

  useEffect(() => { load() }, [load])

  const openDetail = useCallback((clientId: string) => {
    setBusy(true)
    face.detail(clientId)
      .then((next) => { setDetail(next) })
      .catch((caught: unknown) => { setError(errorText(caught)) })
      .finally(() => { setBusy(false) })
  }, [face])

  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE))
  const counts = useMemo(() => `${data.items.length} / ${data.total} 个应用`, [data])

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
    h('div', { className: 'adm-row' },
      h('div', { style: { flex: 1, minWidth: 0 } },
        h('div', { style: { fontSize: 14, fontWeight: 600 } }, '应用中心'),
        h('div', { className: 'adm-desc' }, '应用搜索与应用市场合并：浏览或搜索外部应用目录，与 OEM 平台应用中心同源。')),
      h('button', { type: 'button', className: 'adm-btn', disabled: loading, onClick: () => { load() } }, loading ? '刷新中…' : '刷新')),
    h('div', { className: 'adm-row' },
      h('div', { className: 'adm-tabs', role: 'tablist' },
        h('button', { type: 'button', role: 'tab', 'aria-selected': mode === 'market', className: mode === 'market' ? 'adm-btn primary' : 'adm-btn', onClick: () => { setMode('market'); setQuery(''); setPage(1) } }, '应用市场'),
        h('button', { type: 'button', role: 'tab', 'aria-selected': mode === 'search', className: mode === 'search' ? 'adm-btn primary' : 'adm-btn', onClick: () => { setMode('search') } }, '应用搜索')),
      h('select', {
        className: 'adm-input', 'aria-label': '分类', value: category,
        onChange: (event: { target: { value: string } }) => { setCategory(event.target.value); setPage(1) },
      }, h('option', { value: '' }, '全部分类'),
      ...data.categories.map(name => h('option', { key: name, value: name }, name))),
      h('input', {
        className: 'adm-input', value: input, placeholder: '搜索应用名称或简介',
        onChange: (event: { target: { value: string } }) => { setInput(event.target.value) },
        onKeyDown: (event: { key: string }) => {
          if (event.key !== 'Enter') return
          setMode('search'); setQuery(input.trim()); setPage(1)
        },
      }),
      h('button', {
        type: 'button', className: 'adm-btn primary',
        onClick: () => { setMode('search'); setQuery(input.trim()); setPage(1) },
      }, '搜索'),
      h('a', {
        className: 'adm-btn', href: DEVELOPER_URL, target: '_blank', rel: 'noopener noreferrer',
        style: { textDecoration: 'none' },
      }, '立即接入应用'),
      h('a', {
        className: 'adm-btn', href: DEVELOPER_GUIDE_URL, target: '_blank', rel: 'noopener noreferrer',
        style: { textDecoration: 'none' },
      }, '开发说明'),
      query || category
        ? h('button', {
          type: 'button', className: 'adm-btn',
          onClick: () => { setInput(''); setQuery(''); setCategory(''); setPage(1); setMode('market') },
        }, '清除')
        : null),
    error ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary,#b91c1c)', whiteSpace: 'pre-wrap' } }, error) : null,
    detail ? h(AppDetail, { detail, busy, onClose: () => { setDetail(null) } }) : null,
    data.items.length === 0
      ? h('div', { className: 'adm-empty' }, loading ? '加载中…' : query ? `没有匹配「${query}」的应用。` : '目录里还没有应用。')
      : h('div', { className: 'adm-grid' },
        ...data.items.map(item => h(AppCard, { key: item.clientId, item, onOpen: () => { openDetail(item.clientId) } }))),
    h('div', { className: 'adm-row', style: { justifyContent: 'space-between' } },
      h('span', { className: 'adm-note' }, counts),
      h('div', { className: 'adm-row' },
        h('button', { type: 'button', className: 'adm-btn', disabled: page <= 1 || loading, onClick: () => { setPage(value => Math.max(1, value - 1)) } }, '上一页'),
        h('span', { className: 'adm-note' }, `${page} / ${pages}`),
        h('button', { type: 'button', className: 'adm-btn', disabled: page >= pages || loading, onClick: () => { setPage(value => value + 1) } }, '下一页'))))
}
