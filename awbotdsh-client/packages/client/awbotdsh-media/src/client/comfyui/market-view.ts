/**
 * 工作流市场视图：ComfyUI 工具栏的「创作」入口。
 *
 * - 打开时先要求 Comfy Cloud API Key（只需输入一次，存进本机凭据库）；
 *   未设置时只显示 Key 表单与获取指引，设置后才展开市场。
 * - 市场内容：本机 ComfyUI 已保存工作流（默认来源）与 Comfy Cloud 云端工作流（同一 Key）。
 * - 支持搜索、推荐/热门/最新排序、分类页签、详情与「下载到 ComfyUI」。
 *
 * 数据请求全部经 `comfyApi`（宿主控制面），页面不直连 ComfyUI 或云端。
 */
import React from 'react'
import { comfyApi } from './api.js'
// 默认封面（黑底白字 AIPDD）：与 OEM 网页版创意社区同一设计。
import defaultCover from '../assets/aipdd-cover.svg'

const h = React.createElement
const { useCallback, useEffect, useMemo, useState } = React

interface MarketCard {
  id: string
  title: string
  summary: string
  categoryLabel: string
  mediaType: string
  tags: string[]
  covers: string[]
  updatedAt: string
}

interface CloudKeyState { configured: boolean; masked: string }

type Source = 'local' | 'cloud'
type Sort = 'recommend' | 'hot' | 'new'

const SORTS: Array<{ key: Sort; label: string }> = [
  { key: 'recommend', label: '推荐' },
  { key: 'hot', label: '热门' },
  { key: 'new', label: '最新' },
]

/** 默认封面：黑底白字 AIPDD，没有封面时使用（与 OEM 创意社区同一张图）。 */
export function DefaultCover({ size = 96 }: { size?: number }) {
  return h('img', {
    src: defaultCover, alt: 'AIPDD', 'aria-hidden': true, loading: 'lazy',
    style: { width: '100%', minHeight: size, objectFit: 'contain', background: '#000', borderRadius: 8 },
  })
}

/** 卡片封面：有图用图，没有就用默认封面。 */
function Cover({ card }: { card: MarketCard }) {
  const src = card.covers.find(cover => typeof cover === 'string' && cover.trim() !== '')
  return src
    ? h('img', { src, alt: card.title, loading: 'lazy', style: { width: '100%', height: 120, objectFit: 'cover', borderRadius: 8 } })
    : h(DefaultCover, { size: 120 })
}

/** Key 表单：输入一次并保存；附获取指引。 */
function KeyGate({ status, onSaved }: { status: CloudKeyState | null; onSaved: (next: CloudKeyState) => void }) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = async () => {
    const key = value.trim()
    if (key.length < 8) { setError('请粘贴完整的 Comfy Cloud API Key（至少 8 位）'); return }
    setBusy(true); setError('')
    try {
      const data = await comfyApi<CloudKeyState & { verified?: boolean; error?: string }>({ op: 'cloudKeySave', apiKey: key })
      // 无论探活是否通过都保存了 Key；失败时把上游原因带回界面。
      setValue('')
      onSaved({ configured: data.configured, masked: data.masked })
      if (data.verified === false) setError(data.error || 'Key 已保存，但探活失败：请检查 Key 或订阅')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setValue('')
    } finally { setBusy(false) }
  }
  return h('div', { style: { display: 'grid', gap: 10, maxWidth: 640 } },
    h('p', { style: { margin: 0, lineHeight: 1.7 } },
      '打开工作流市场需要先填写 Comfy Cloud API Key（只需输入一次，保存在本机凭据库）。'),
    h('ol', { style: { margin: 0, paddingLeft: 20, lineHeight: 1.9, fontSize: 13 } },
      h('li', null, '注册 Comfy Cloud 账号：打开 ', h('a', { href: 'https://platform.comfy.org', target: '_blank', rel: 'noreferrer' }, 'platform.comfy.org'), '。'),
      h('li', null, '开通付费订阅：API 访问不含在免费套餐里，详见 ', h('a', { href: 'https://www.comfy.org/pricing', target: '_blank', rel: 'noreferrer' }, '官方定价'), '。'),
      h('li', null, '在 platform.comfy.org 的「API Keys」里点「+ New」创建；密钥只显示一次，请当场保存。'),
      h('li', null, '把 Key 粘贴到下面并保存，保存后会自动探活一次。')),
    h('div', { style: { display: 'flex', gap: 8 } },
      h('input', {
        type: 'password', value, maxLength: 400, disabled: busy, placeholder: '粘贴 Comfy Cloud API Key（形如 eyJ...）',
        onChange: event => setValue(event.target.value), onKeyDown: (event) => { if (event.key === 'Enter') void save() },
        style: { flex: 1, padding: '8px 10px', borderRadius: 6, border: '1px solid #80808040', background: 'transparent', color: 'inherit' },
      }),
      h('button', { type: 'button', onClick: () => { void save() }, disabled: busy }, busy ? '校验中…' : '保存并校验')),
    status?.masked ? h('div', { style: { fontSize: 12, opacity: .75 } }, `已保存 Key：${status.masked}`) : null,
    error ? h('div', { role: 'alert', style: { color: '#c0392b', fontSize: 13 } }, error) : null)
}

/** 市场主视图。 */
export function MarketView({ onBack }: { onBack: () => void }) {
  const [cloudKey, setCloudKey] = useState<CloudKeyState | null>(null)
  const [source, setSource] = useState<Source>('local')
  const [sort, setSort] = useState<Sort>('recommend')
  const [keyword, setKeyword] = useState('')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [tab, setTab] = useState<{ key: string; label: string; count: number }[]>([])
  const [rows, setRows] = useState<MarketCard[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [openId, setOpenId] = useState('')
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    comfyApi<CloudKeyState>({ op: 'cloudKeyStatus' }).then(setCloudKey).catch(() => setCloudKey({ configured: false, masked: '' }))
  }, [])

  const load = useCallback(async () => {
    if (!cloudKey?.configured) return
    setLoading(true); setError('')
    try {
      const data = await comfyApi<{ items: MarketCard[]; total: number; page: number }>({
        op: 'marketList', source, sort, keyword: query, category, page, pageSize: 20,
      })
      setRows(data.items || []); setTotal(data.total || 0)
      const tabs = await comfyApi<Array<{ key: string; label: string; count: number }>>({ op: 'marketCategories', source }).catch(() => [])
      setTab(tabs || [])
    } catch (e) {
      setRows([]); setTotal(0)
      setError(e instanceof Error ? e.message : String(e))
    } finally { setLoading(false) }
  }, [cloudKey, source, sort, query, category, page])

  useEffect(() => { void load() }, [load])

  const openDetail = useCallback(async (id: string) => {
    setOpenId(id); setDetail(null); setNotice('')
    try {
      setDetail(await comfyApi<Record<string, unknown>>({ op: 'marketDetail', source, id }))
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [source])

  const download = useCallback(async (id: string) => {
    try {
      const result = await comfyApi<{ path: string }>({ op: 'marketDownload', source, id })
      setNotice(`已下载到 ComfyUI：${result.path}（在 ComfyUI 的工作流浏览器里打开）`)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [source])

  const pages = Math.max(1, Math.ceil(total / 20))
  const tabs = useMemo(() => [{ key: '', label: '全部', count: total }, ...tab], [tab, total])

  if (cloudKey === null) return h('div', { style: { padding: 20, opacity: .7 } }, '正在读取 Comfy Cloud 设置…')
  if (!cloudKey.configured) return h('section', { style: { padding: 20, display: 'grid', gap: 12 } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
      h('strong', { style: { fontSize: 15 } }, '创作 · 工作流市场'),
      h('button', { type: 'button', onClick: onBack }, '返回 ComfyUI')),
    h(KeyGate, { status: cloudKey, onSaved: setCloudKey }))

  return h('section', { style: { padding: 20, display: 'grid', gap: 12, minHeight: 0 } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
      h('strong', { style: { fontSize: 15 } }, '创作 · 工作流市场'),
      h('button', { type: 'button', onClick: onBack }, '返回 ComfyUI'),
      h('span', { style: { marginLeft: 'auto', fontSize: 12, opacity: .75 } }, `Comfy Cloud Key：${cloudKey.masked}`),
      h('button', { type: 'button', onClick: () => { void comfyApi({ op: 'cloudKeyClear' }).then(() => setCloudKey({ configured: false, masked: '' })).catch(e => setError(e.message)) } }, '清除 Key')),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
      [['local', '本机 ComfyUI'], ['cloud', 'Comfy Cloud']].map(([key, label]) => h('button', {
        key, type: 'button', 'aria-pressed': source === key, onClick: () => { setSource(key as Source); setPage(1); setCategory('') },
        style: source === key ? { fontWeight: 600, borderColor: '#80808090' } : undefined,
      }, label)),
      h('input', {
        value: keyword, placeholder: '搜索标题、简介或标签，回车查询', maxLength: 120,
        onChange: event => setKeyword(event.target.value),
        onKeyDown: (event) => { if (event.key === 'Enter') { setQuery(keyword); setPage(1) } },
        style: { width: 240, padding: '6px 10px', borderRadius: 6, border: '1px solid #80808040', background: 'transparent', color: 'inherit' },
      }),
      h('button', { type: 'button', onClick: () => { setQuery(keyword); setPage(1) } }, '搜索'),
      SORTS.map(item => h('button', {
        key: item.key, type: 'button', 'aria-pressed': sort === item.key,
        onClick: () => { setSort(item.key); setPage(1) },
        style: sort === item.key ? { fontWeight: 600, borderColor: '#80808090' } : undefined,
      }, item.label))),
    h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
      tabs.map(item => h('button', {
        key: item.key || 'all', type: 'button', 'aria-pressed': category === item.key,
        onClick: () => { setCategory(item.key); setPage(1) },
        style: category === item.key ? { fontWeight: 600, borderColor: '#80808090' } : undefined,
      }, `${item.label}（${item.count}）`))),
    error ? h('div', { role: 'alert', style: { color: '#c0392b', fontSize: 13 } }, error) : null,
    notice ? h('div', { style: { fontSize: 13, color: '#2e8b57' } }, notice) : null,
    loading
      ? h('div', { style: { padding: '24px 0', textAlign: 'center', opacity: .7 } }, '正在读取工作流…')
      : rows.length
        ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12 } },
          rows.map(card => h('article', {
            key: card.id, style: { border: '1px solid #80808030', borderRadius: 10, padding: 10, display: 'grid', gap: 8 },
          },
          h(Cover, { card }),
          h('strong', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, card.title),
          h('div', { style: { fontSize: 12, opacity: .8, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', minHeight: 34 } }, card.summary),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 12 } },
            h('span', null, card.categoryLabel),
            ...card.tags.slice(0, 3).map(tag => h('span', { key: tag, style: { opacity: .7 } }, `#${tag}`))),
          h('div', { style: { display: 'flex', gap: 6 } },
            h('button', { type: 'button', onClick: () => { void openDetail(card.id) } }, '详情'),
            h('button', { type: 'button', onClick: () => { void download(card.id) } }, '下载到 ComfyUI')))))
        : h('div', { style: { padding: '24px 0', textAlign: 'center', opacity: .7 } }, '这个分类下暂时没有内容。'),
    pages > 1 ? h('div', { style: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8 } },
      h('button', { type: 'button', disabled: page <= 1, onClick: () => setPage(page - 1) }, '上一页'),
      h('span', { style: { fontSize: 12, opacity: .75 } }, `${page} / ${pages}`),
      h('button', { type: 'button', disabled: page >= pages, onClick: () => setPage(page + 1) }, '下一页')) : null,
    openId ? h('div', { role: 'dialog', 'aria-modal': true, style: {
      position: 'fixed', inset: 0, background: '#00000080', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 20,
    }, onClick: () => setOpenId('') },
    h('div', { onClick: event => event.stopPropagation(), style: {
      background: 'var(--dsw-alias-bg-layer-1,#fff)', color: 'inherit', borderRadius: 12, padding: 16, width: 'min(720px, 90vw)', maxHeight: '80vh', overflow: 'auto', display: 'grid', gap: 10,
    } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
      h('strong', { style: { flex: 1 } }, String(detail?.title ?? '读取中…')),
      h('button', { type: 'button', onClick: () => setOpenId('') }, '关闭')),
    detail ? h('pre', { style: { margin: 0, fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: '50vh', overflow: 'auto' } }, JSON.stringify(detail.workflow ?? detail, null, 2)) : null,
    h('div', { style: { display: 'flex', gap: 8 } },
      h('button', { type: 'button', onClick: () => { void download(openId) } }, '下载到 ComfyUI')))) : null)
}
