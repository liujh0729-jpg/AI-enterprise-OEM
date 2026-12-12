import { createElement as h, useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode, type SyntheticEvent } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { IconLoadingOutlineMedium, Input, SegmentedControl, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from './button.js'
import { NS } from './locales.js'
import styles from './social.module.css'

type Translator = PropsLocale<typeof NS>['t']
export type SupplyRequest = (action?: string, input?: Record<string, unknown>) => Promise<{ result?: unknown }>
type Row = Record<string, unknown>

type SupplyStatus = { configured: boolean; maskedKey: string; source: string; baseUrl: string; appearance: 'follow' | 'light' | 'dark' }
type SupplyView = 'home' | 'market' | 'demands' | 'services' | 'conversations' | 'settings'

function pick(row: Row, keys: string[], fallback = ''): string {
  for (const key of keys) {
    const value = row[key]
    if (typeof value === 'string' && value.trim()) return value
    if (typeof value === 'number') return String(value)
  }
  return fallback
}
function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter((row): row is Row => !!row && typeof row === 'object' && !Array.isArray(row)) : []
}
function itemsOf(value: unknown): Row[] {
  return rows(value && typeof value === 'object' && !Array.isArray(value) ? (value as Row).items : value)
}

export function SupplyPanel({ request, t }: { request: SupplyRequest; t: Translator }) {
  const [view, setView] = useState<SupplyView>('home')
  const [status, setStatus] = useState<SupplyStatus | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const supply = useCallback(async (action: string, query?: Record<string, string>, body?: Record<string, unknown>) => {
    const response = await request('supply:api', {
      supplyAction: action,
      ...(query ? { query } : {}),
      ...(body ?? {}),
    })
    return response.result
  }, [request])

  const reload = useCallback(async () => {
    setBusy(true); setError('')
    try {
      setStatus(await supply('status') as SupplyStatus)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }, [supply])

  useEffect(() => { void reload() }, [reload])

  const fail = useCallback((cause: unknown) => {
    setError(cause instanceof Error ? cause.message : String(cause))
  }, [])

  const authorityDown = !!error && /MCP_AUTHORITY_UNAVAILABLE|权限服务暂时不可用/.test(error)

  if (!status && !error) return h('div', { className: styles.loading }, h(IconLoadingOutlineMedium, { size: 18 }), t('loading'))

  if (status && !status.configured) {
    return h('section', { className: styles.card },
      h('div', { className: styles.cardHead }, h('h2', null, t('supplyGateTitle')), h(Tag, null, t('supply'))),
      h('p', { className: styles.hint }, t('supplyGateDesc')),
      error && h('div', { className: styles.error, role: 'alert' }, error),
      h('div', { className: styles.actions },
        h(Button, { size: 'sm', variant: 'outline', onClick: () => void reload() }, t('refresh')),
        h('a', { className: styles.linkButton, href: '/supply/settings', target: '_blank', rel: 'noreferrer' }, t('supplyOpenSettings'))))
  }

  const back = view === 'home'
    ? h('span', { className: styles.muted }, status?.maskedKey ? `${t('supplyKeyMasked')} ${status.maskedKey}` : '')
    : h(Button, { size: 'sm', variant: 'ghost', onClick: () => { setView('home'); setError('') } }, t('supplyBack'))

  return h('div', { className: styles.supplyShell },
    h('div', { className: styles.workspaceToolbar },
      back,
      h(Button, { size: 'sm', variant: view === 'settings' ? 'primary' : 'outline', onClick: () => { setView('settings'); setError('') } }, t('supplySettings'))),
    authorityDown
      ? h('div', { className: styles.notice, role: 'status' }, t('supplyAuthorityNotice'))
      : error && h('div', { className: styles.error, role: 'alert' }, error),
    busy && h('div', { className: styles.progress, role: 'status' }, h(IconLoadingOutlineMedium, { size: 14 }), t('loading')),
    view === 'home' ? h(SupplyHome, { t, onOpen: setView })
      : view === 'market' ? h(SupplyMarket, { supply, t, fail })
        : view === 'demands' ? h(SupplyDemands, { supply, t, fail, onOpenChats: () => setView('conversations') })
          : view === 'services' ? h(SupplyServices, { supply, t, fail })
            : view === 'conversations' ? h(SupplyConversations, { supply, t, fail })
              : h(SupplySettings, { status, t, supply, fail, onChanged: () => void reload() }))
}

function SupplyHome({ t, onOpen }: { t: Translator; onOpen: (view: SupplyView) => void }) {
  const tiles: { view: SupplyView; title: string; desc: string }[] = [
    { view: 'market', title: t('supplyMarket'), desc: t('supplyMarketHint') },
    { view: 'demands', title: t('supplyDemand'), desc: t('supplyDemandHint') },
    { view: 'services', title: t('supplyService'), desc: t('supplyServiceHint') },
    { view: 'conversations', title: t('supplyChats'), desc: t('supplyChatsHint') },
  ]
  return h('div', { className: styles.tileGrid }, tiles.map(tile => h('button', {
    key: tile.view,
    type: 'button',
    className: styles.tile,
    onClick: () => { onOpen(tile.view) },
  },
  h('strong', null, tile.title),
  h('span', null, tile.desc))))
}

function useCategories(supply: SupplyPanelSupply, direction: 'DEMAND' | 'SUPPLY'): { options: { id: string; label: string }[]; loading: boolean } {
  const [options, setOptions] = useState<{ id: string; label: string }[]>([])
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    let live = true
    setLoading(true)
    void (async () => {
      try {
        const data = await supply('categories', { direction })
        if (!live) return
        setOptions(flattenCategories(data))
      } catch {
        // 类目拉取失败时保留空列表，表单会提示先选类目。
      } finally {
        if (live) setLoading(false)
      }
    })()
    return () => { live = false }
  }, [supply, direction])
  return { options, loading }
}

type SupplyPanelSupply = (action: string, query?: Record<string, string>, body?: Record<string, unknown>) => Promise<unknown>

function flattenCategories(value: unknown): { id: string; label: string }[] {
  const out: { id: string; label: string }[] = []
  const walk = (nodes: Row[], depth: number): void => {
    for (const node of nodes) {
      const id = pick(node, ['id', 'key', 'value'])
      const label = pick(node, ['name', 'label', 'title'], id)
      if (id) out.push({ id, label: `${'　'.repeat(depth)}${label}` })
      const children = node.children ?? node.items ?? node.subcategories
      if (Array.isArray(children)) walk(rows(children), depth + 1)
    }
  }
  const root = value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
  const list = rowList(root.categories ?? root.items ?? value)
  walk(list, 0)
  return out
}
function rowList(value: unknown): Row[] {
  if (Array.isArray(value)) return rows(value)
  if (value && typeof value === 'object') {
    const record = value as Row
    return rows(record.items ?? record.list ?? record.categories)
  }
  return []
}

function CategorySelect({ options, loading, value, label, onChange }: {
  options: { id: string; label: string }[]
  loading: boolean
  value: string
  label: string
  onChange: (value: string) => void
}) {
  return h('select', { className: styles.select, 'aria-label': label, value, onChange: (event: ChangeEvent<HTMLSelectElement>) => { onChange(event.target.value) } },
    h('option', { value: '' }, loading ? '…' : label),
    options.map(option => h('option', { key: option.id, value: option.id }, option.label)))
}

function Field({ label, children }: { label: string; children?: ReactNode }) {
  return h('label', { className: styles.field }, h('span', null, label), children)
}

function SupplyMarket({ supply, t, fail }: { supply: SupplyPanelSupply; t: Translator; fail: (cause: unknown) => void }) {
  type Filters = { direction: 'SUPPLY' | 'DEMAND'; keyword: string; province: string; city: string; category: string }
  const [draft, setDraft] = useState<Filters>({ direction: 'SUPPLY', keyword: '', province: '', city: '', category: '' })
  const [applied, setApplied] = useState<Filters>(draft)
  const [page, setPage] = useState(1)
  const [list, setList] = useState<Row[]>([])
  const [total, setTotal] = useState(0)
  const [detail, setDetail] = useState<Row | null>(null)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const categories = useCategories(supply, draft.direction)
  const PAGE_SIZE = 12
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  const load = useCallback(async () => {
    setBusy(true)
    try {
      const data = await supply('market', {
        direction: applied.direction,
        keyword: applied.keyword,
        province: applied.province,
        city: applied.city,
        category: applied.category,
        page: String(page),
        pageSize: String(PAGE_SIZE),
      })
      const payload = data && typeof data === 'object' ? data as Row : {}
      setList(rows(payload.list))
      setTotal(Number(payload.total) || 0)
      setNotice('')
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      const unfiltered = !applied.keyword && !applied.province && !applied.city && !applied.category
      // 平台不接受服务池的空筛选查询：自动落到需求池，并把原因说明清楚。
      if (unfiltered && applied.direction === 'SUPPLY' && message.includes('HTTP 400')) {
        setNotice(t('supplyPoolNeedsFilter'))
        const next = { ...applied, direction: 'DEMAND' as const }
        setDraft(next)
        setApplied(next)
        return
      }
      fail(cause)
    } finally { setBusy(false) }
  }, [supply, applied, page, fail, t])

  useEffect(() => { void load() }, [load])

  const apply = (next: Partial<Filters>) => {
    const merged = { ...draft, ...next }
    setDraft(merged)
    setApplied(merged)
    setPage(1)
  }

  const openDetail = useCallback(async (id: string) => {
    if (!id) return
    try {
      const data = await supply('market/detail', { id })
      const record = data && typeof data === 'object' ? data as Row : {}
      const listing = record.listing && typeof record.listing === 'object' ? record.listing as Row : record
      setDetail((listing.raw && typeof listing.raw === 'object' ? listing.raw : listing) as Row)
    } catch (cause) { fail(cause) }
  }, [supply, fail])

  const submit = (event: SyntheticEvent<HTMLFormElement>) => { event.preventDefault(); setApplied(draft); setPage(1) }

  useEffect(() => {
    if (!detail) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setDetail(null) }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [detail])

  return h('div', { className: styles.supplyColumn },
    h('form', { className: styles.filterBar, onSubmit: submit },
      h(SegmentedControl, {
        id: 'supply-market-direction',
        value: draft.direction,
        label: t('supplyDirection'),
        options: [
          { value: 'SUPPLY' as const, label: t('supplyPoolSupply') },
          { value: 'DEMAND' as const, label: t('supplyPoolDemand') },
        ],
        onChange: (value: string) => { apply({ direction: value === 'DEMAND' ? 'DEMAND' : 'SUPPLY', category: '' }) },
      }),
      h('input', { className: styles.filterControl, value: draft.keyword, onChange: (event: ChangeEvent<HTMLInputElement>) => { setDraft(current => ({ ...current, keyword: event.target.value })) }, placeholder: t('supplyKeyword'), 'aria-label': t('supplyKeyword') }),
      h('input', { className: styles.filterControl, value: draft.province, onChange: (event: ChangeEvent<HTMLInputElement>) => { setDraft(current => ({ ...current, province: event.target.value })) }, placeholder: t('supplyProvince'), 'aria-label': t('supplyProvince') }),
      h('input', { className: styles.filterControl, value: draft.city, onChange: (event: ChangeEvent<HTMLInputElement>) => { setDraft(current => ({ ...current, city: event.target.value })) }, placeholder: t('supplyCity'), 'aria-label': t('supplyCity') }),
      h('select', { className: styles.filterControl, 'aria-label': t('supplyCategoryField'), value: draft.category, onChange: (event: ChangeEvent<HTMLSelectElement>) => { apply({ category: event.target.value }) } },
        h('option', { value: '' }, categories.loading ? '…' : t('supplyAllCategories')),
        categories.options.map(option => h('option', { key: option.id, value: option.id }, option.label))),
      h(Button, { type: 'submit', size: 'sm', variant: 'primary', className: styles.filterAction, disabled: busy }, busy ? t('loading') : t('supplySearch'))),
    h('div', { className: styles.listMetaRow },
      h('span', { className: styles.listCaption }, `${t('supplyTotal')} ${total}`),
      pages > 1 && h('div', { className: styles.actions },
        h(Button, { size: 'sm', variant: 'ghost', disabled: busy || page <= 1, onClick: () => { setPage(current => Math.max(1, current - 1)) } }, t('supplyPrevPage')),
        h('span', { className: styles.listCaption }, `${page} / ${pages}`),
        h(Button, { size: 'sm', variant: 'ghost', disabled: busy || page >= pages, onClick: () => { setPage(current => Math.min(pages, current + 1)) } }, t('supplyNextPage')))),
    notice && h('div', { className: styles.notice, role: 'status' }, notice),
    busy && !list.length
      ? h('div', { className: styles.loading }, h(IconLoadingOutlineMedium, { size: 16 }), t('loading'))
      : list.length
        ? h('div', { className: styles.list }, list.map(row => {
          const id = pick(row, ['id', 'listingId'])
          const meta = [regionText(row, t), priceText(row, t)].filter(Boolean).join(' · ')
          return h('div', { key: id, className: styles.listRow },
            h('div', { className: styles.listMain },
              h('strong', null, pick(row, ['title'], t('empty'))),
              h('span', { className: styles.muted }, pick(row, ['description', 'summary'])),
              h('span', { className: styles.muted }, meta)),
            h(Button, { size: 'sm', variant: 'outline', className: styles.listAction, onClick: () => void openDetail(id) }, t('supplyOpen')))
        }))
        : h('div', { className: styles.empty }, t('supplyNoListings')),
    detail && h('div', {
      className: styles.modalBackdrop,
      role: 'presentation',
      onClick: (event: MouseEvent) => { if (event.target === event.currentTarget) setDetail(null) },
    },
    h('section', { className: styles.modalPanel, role: 'dialog', 'aria-modal': true, 'aria-label': pick(detail, ['title'], t('empty')) },
      h(MarketDetail, { row: detail, t, onClose: () => { setDetail(null) } }))))
}

const STATUS_KEYS: Record<string, 'supplyStateOnline' | 'supplyStateDraft' | 'supplyStatePaused' | 'supplyStateClosed' | 'supplyStateOffline'> = {
  ONLINE: 'supplyStateOnline',
  DRAFT: 'supplyStateDraft',
  PAUSED: 'supplyStatePaused',
  CLOSED: 'supplyStateClosed',
  OFFLINE: 'supplyStateOffline',
}

function statusText(t: Translator, status: string): string {
  return STATUS_KEYS[status] ? t(STATUS_KEYS[status] as never) : status
}

function amount(value: unknown): string {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? String(parsed) : ''
}

function priceText(row: Row, t: Translator): string {
  const mode = pick(row, ['moneyMode'])
  const min = amount(row.amountMin)
  const max = amount(row.amountMax)
  const unit = pick(row, ['unitLabel'])
  const currency = pick(row, ['currency'])
  const suffix = [currency, unit].filter(Boolean).join(' / ')
  if (mode === 'FIXED' && min) return `${min}${suffix ? ` ${suffix}` : ''}`
  if (mode === 'STARTING' && min) return `${t('supplyMoneyStarting')} ${min}${suffix ? ` ${suffix}` : ''}`
  if (mode === 'RANGE' && min && max) return `${min} – ${max}${suffix ? ` ${suffix}` : ''}`
  if (min || max) return [min, max].filter(Boolean).join(' – ')
  return t('supplyMoneyNegotiable')
}

function regionText(row: Row, t: Translator): string {
  const parts = [pick(row, ['province']), pick(row, ['city'])].filter(part => part && part !== 'undefined' && part !== 'null')
  if (parts.length) return parts.join(' · ')
  return pick(row, ['locationMode']) === 'REMOTE' ? t('supplyAreaRemote') : '—'
}

/** 市场详情：只展示商业信息，隐藏内部标识与版本字段。 */
function MarketDetail({ row, t, onClose }: { row: Row; t: Translator; onClose: () => void }) {
  const direction = pick(row, ['direction'])
  const status = pick(row, ['status'])
  const created = pick(row, ['createdAt']).replace('T', ' ').slice(0, 16)
  const updated = pick(row, ['updatedAt']).replace('T', ' ').slice(0, 16)
  const rows: [string, string][] = [
    [t('supplyPriceLabel'), priceText(row, t)],
    [t('supplyRegion'), regionText(row, t)],
    [t('supplyStatusLabel'), statusText(t, status)],
    [t('supplyContactInfo'), row.hasContact === true ? t('supplyContactVisible') : '—'],
    [t('supplyCreated'), created || '—'],
    [t('supplyUpdated'), updated || '—'],
  ]
  return h('div', { className: styles.supplyColumn },
    h('div', { className: styles.cardHead },
      h('div', { className: styles.detailTitle },
        h('h2', null, pick(row, ['title'], t('empty'))),
        h('div', { className: styles.detailTags },
          h(Tag, null, direction === 'DEMAND' ? t('supplyPoolDemand') : t('supplyPoolSupply')),
          status && h(Tag, { tone: status === 'ONLINE' ? 'success' : 'neutral' }, statusText(t, status)))),
      h(Button, { size: 'sm', variant: 'ghost', onClick: onClose }, t('cancel'))),
    pick(row, ['description'])
      ? h('p', { className: styles.detailDesc }, pick(row, ['description']))
      : null,
    h('dl', { className: styles.detailList },
      rows.map(([label, value]) => h('div', { key: label }, h('dt', null, label), h('dd', null, value)))))
}


/** 沟通预览只展示可读正文，不铺版本、id 等内部字段。 */
function previewLines(row: Row): string[] {
  const keys = ['title', 'subject', 'openingMessage', 'content', 'message', 'summary', 'text']
  const lines: string[] = []
  for (const key of keys) {
    const value = row[key]
    if (typeof value === 'string' && value.trim() && !lines.includes(value.trim())) lines.push(value.trim())
  }
  return lines
}
function SimpleRows({ row }: { row: Row }) {
  const entries = Object.entries(row).filter(([, value]) =>
    (typeof value === 'string' && value.trim()) || typeof value === 'number' || typeof value === 'boolean')
  return h('dl', { className: styles.detailList },
    entries.map(([key, value]) => h('div', { key }, h('dt', null, key), h('dd', null, String(value)))))
}

const MONEY_MODES = ['NEGOTIABLE', 'FIXED', 'STARTING', 'RANGE'] as const
const moneyLabel: Record<(typeof MONEY_MODES)[number], 'supplyMoneyNegotiable' | 'supplyMoneyFixed' | 'supplyMoneyStarting' | 'supplyMoneyRange'> = {
  NEGOTIABLE: 'supplyMoneyNegotiable',
  FIXED: 'supplyMoneyFixed',
  STARTING: 'supplyMoneyStarting',
  RANGE: 'supplyMoneyRange',
}

function SupplyDemands({ supply, t, fail, onOpenChats }: { supply: SupplyPanelSupply; t: Translator; fail: (cause: unknown) => void; onOpenChats: () => void }) {
  const categories = useCategories(supply, 'DEMAND')
  const [form, setForm] = useState({ title: '', description: '', subcategoryId: '', moneyMode: 'NEGOTIABLE', amountMin: '', amountMax: '', unitLabel: '', expectedOutcome: '', deadline: '', contactName: '', contactPhone: '', contactWechat: '', contactEmail: '' })
  const [listingId, setListingId] = useState('')
  const [candidates, setCandidates] = useState<Row[]>([])
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [records, setRecords] = useState<Row[]>([])
  const [matchRunId, setMatchRunId] = useState('')
  const [matchView, setMatchView] = useState<{ run: string; data: Row } | null>(null)
  const [busy, setBusy] = useState(false)
  const update = (key: keyof typeof form) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setForm(current => ({ ...current, [key]: event.target.value }))
  }

  const loadRecords = useCallback(async () => {
    try { setRecords(itemsOf(await supply('demand/records'))) } catch (cause) { fail(cause) }
  }, [supply, fail])
  useEffect(() => { void loadRecords() }, [loadRecords])

  useEffect(() => {
    if (!matchView) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setMatchView(null) }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [matchView])

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try { await fn() } catch (cause) { fail(cause) } finally { setBusy(false) }
  }

  const createDraft = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run(async () => {
      const created = await supply('demand/draft', undefined, form) as Row
      setListingId(pick(created, ['listingId']))
      await loadRecords()
    })
  }
  const discover = () => void run(async () => {
    const data = await supply('demand/discover', undefined, { listingId }) as Row
    setCandidates(rows(data?.candidates))
    setSelected({})
  })
  const openMatch = (matchRun: string) => void run(async () => {
    const data = await supply('match/status', { matchRunId: matchRun }) as Row
    setMatchView({ run: matchRun, data })
  })
  const discoverFor = (target: string) => void run(async () => {
    setListingId(target)
    const data = await supply('demand/discover', undefined, { listingId: target }) as Row
    setCandidates(rows(data?.candidates))
    setSelected({})
  })
  const startMatch = () => void run(async () => {
    const ids = Object.keys(selected).filter(id => selected[id])
    if (!ids.length) return
    const result = await supply('demand/start-match', undefined, { listingId, selectedServiceListingIds: ids }) as Row
    setMatchRunId(pick(result, ['matchRunId']))
    await loadRecords()
  })

  return h('div', { className: styles.supplyColumn },
    h('section', { className: styles.card },
      h('div', { className: styles.cardHead }, h('h2', null, t('supplyDemand'))),
      h('form', { className: styles.form, onSubmit: createDraft },
        h(Field, { label: t('supplyTitleField') }, h(Input, { value: form.title, onChange: update('title'), required: true })),
        h(Field, { label: t('supplyDescField') }, h('textarea', { className: styles.textarea, rows: 4, value: form.description, onChange: update('description'), required: true })),
        h('div', { className: styles.formRow },
          h(Field, { label: t('supplyCategoryField') }, h(CategorySelect, { options: categories.options, loading: categories.loading, value: form.subcategoryId, label: t('supplyCategoryField'), onChange: (value) => { setForm(current => ({ ...current, subcategoryId: value })) } })),
          h(Field, { label: t('supplyMoneyMode') }, h('select', { className: styles.select, value: form.moneyMode, onChange: update('moneyMode') },
            MONEY_MODES.map(mode => h('option', { key: mode, value: mode }, t(moneyLabel[mode])))))),
        h('div', { className: styles.formRow },
          h(Field, { label: t('supplyAmountMin') }, h(Input, { type: 'number', value: form.amountMin, onChange: update('amountMin') })),
          h(Field, { label: t('supplyAmountMax') }, h(Input, { type: 'number', value: form.amountMax, onChange: update('amountMax') })),
          h(Field, { label: t('supplyUnit') }, h(Input, { value: form.unitLabel, onChange: update('unitLabel') }))),
        h(Field, { label: t('supplyOutcome') }, h('textarea', { className: styles.textarea, rows: 2, value: form.expectedOutcome, onChange: update('expectedOutcome') })),
        h(Field, { label: t('supplyDeadline') }, h(Input, { value: form.deadline, onChange: update('deadline') })),
        h('div', { className: styles.formRow },
          h(Field, { label: t('supplyContactName') }, h(Input, { value: form.contactName, onChange: update('contactName') })),
          h(Field, { label: t('supplyContactPhone') }, h(Input, { value: form.contactPhone, onChange: update('contactPhone') })),
          h(Field, { label: t('supplyContactWechat') }, h(Input, { value: form.contactWechat, onChange: update('contactWechat') })),
          h(Field, { label: t('supplyContactEmail') }, h(Input, { value: form.contactEmail, onChange: update('contactEmail') }))),
        h(Button, { type: 'submit', disabled: busy || !form.subcategoryId }, t('supplySaveDemand')))),
    listingId && h('section', { className: styles.card },
      h('div', { className: styles.cardHead },
        h('h2', null, t('supplyCandidates')),
        h(Button, { size: 'sm', disabled: busy, onClick: discover }, t('supplyFindSuppliers'))),
      candidates.length
        ? h('div', { className: styles.list }, candidates.map((candidate, index) => {
          const id = pick(candidate, ['serviceListingId', 'id'], `candidate-${index}`)
          return h('label', { key: id, className: styles.listRow },
            h('div', { className: styles.listMain },
              h('strong', null, pick(candidate, ['title'], id)),
              h('span', { className: styles.muted }, pick(candidate, ['summary']))),
            h('input', { type: 'checkbox', checked: !!selected[id], onChange: (event: ChangeEvent<HTMLInputElement>) => { setSelected(current => ({ ...current, [id]: event.target.checked })) } }))
        }))
        : h('div', { className: styles.empty }, t('supplyNoCandidates')),
      h('div', { className: styles.actions },
        h(Button, { size: 'sm', disabled: busy || !Object.values(selected).some(Boolean), onClick: startMatch }, t('supplyStartMatch')),
        matchRunId && h(Tag, { tone: 'success' }, `${t('supplyMatchRun')} ${matchRunId}`),
        matchRunId && h(Button, { size: 'sm', variant: 'ghost', onClick: onOpenChats }, t('supplyOpenChats')))),
    h('section', { className: styles.card },
      h('div', { className: styles.cardHead },
        h('h2', null, t('supplyRecords')),
        h(Button, { size: 'sm', variant: 'ghost', onClick: () => void loadRecords() }, t('refresh'))),
      records.length
        ? h('div', { className: styles.list }, records.map(record => {
          const id = pick(record, ['listingId'], pick(record, ['matchRunId']))
          const run = pick(record, ['matchRunId'])
          return h('div', { key: id, className: styles.listRow },
            h('div', { className: styles.listMain },
              h('strong', null, pick(record, ['title'], id)),
              h('span', { className: styles.muted }, [run, pick(record, ['status'])].filter(Boolean).join(' · '))),
            h('div', { className: styles.actions },
              run && h(Button, { size: 'sm', variant: 'ghost', onClick: () => { openMatch(run) } }, t('supplyOpenMatch')),
              h(Button, { size: 'sm', variant: 'outline', className: styles.listAction, onClick: () => { discoverFor(id) } }, t('supplyFindSuppliers'))))
        }))
        : h('div', { className: styles.empty }, t('supplyNoRecords'))),
    matchView && h('div', {
      className: styles.modalBackdrop,
      role: 'presentation',
      onClick: (event: MouseEvent) => { if (event.target === event.currentTarget) setMatchView(null) },
    },
    h('section', { className: styles.modalPanel, role: 'dialog', 'aria-modal': true, 'aria-label': t('supplyOpenMatch') },
      h('div', { className: styles.cardHead },
        h('h2', null, t('supplyOpenMatch')),
        h(Button, { size: 'sm', variant: 'ghost', onClick: () => { setMatchView(null) } }, t('cancel'))),
      h('dl', { className: styles.detailList },
        h('div', null, h('dt', null, t('supplyMatchRun')), h('dd', null, matchView.run)),
        pick(matchView.data, ['status'])
          ? h('div', null, h('dt', null, t('supplyStatusLabel')), h('dd', null, statusText(t, pick(matchView.data, ['status']))))
          : null),
      rows(matchView.data.candidates).length
        ? h('div', { className: styles.list }, rows(matchView.data.candidates).map((candidate, index) => h('div', {
          key: pick(candidate, ['serviceListingId'], `c-${index}`),
          className: styles.listRow,
        },
        h('div', { className: styles.listMain },
          h('strong', null, pick(candidate, ['title'], `#${index + 1}`)),
          h('span', { className: styles.muted }, pick(candidate, ['summary']))),
        pick(candidate, ['score']) ? h(Tag, null, pick(candidate, ['score'])) : null)))
        : h('div', { className: styles.empty }, t('supplyNoCandidates')))))

}

const AREA_MODES = ['REMOTE', 'NATIONWIDE', 'REGION', 'RADIUS'] as const
const areaLabel: Record<(typeof AREA_MODES)[number], 'supplyAreaRemote' | 'supplyAreaNationwide' | 'supplyAreaRegion' | 'supplyAreaRadius'> = {
  REMOTE: 'supplyAreaRemote', NATIONWIDE: 'supplyAreaNationwide', REGION: 'supplyAreaRegion', RADIUS: 'supplyAreaRadius',
}
const DELIVERY_MODES = ['REMOTE', 'ONSITE', 'HYBRID'] as const
const deliveryLabel: Record<(typeof DELIVERY_MODES)[number], 'supplyDeliveryRemote' | 'supplyDeliveryOnsite' | 'supplyDeliveryHybrid'> = {
  REMOTE: 'supplyDeliveryRemote', ONSITE: 'supplyDeliveryOnsite', HYBRID: 'supplyDeliveryHybrid',
}

function SupplyServices({ supply, t, fail }: { supply: SupplyPanelSupply; t: Translator; fail: (cause: unknown) => void }) {
  const categories = useCategories(supply, 'SUPPLY')
  const [form, setForm] = useState({ title: '', description: '', subcategoryId: '', priceDescription: '', moneyMode: 'NEGOTIABLE', amountMin: '', amountMax: '', unitLabel: '', serviceAreaMode: 'REMOTE', deliveryMode: 'REMOTE', province: '', city: '', contactName: '', contactPhone: '', contactWechat: '', contactEmail: '' })
  const [mine, setMine] = useState<Row[] | null>(null)
  const [pendingPublish, setPendingPublish] = useState<{ listingId: string; title: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const update = (key: keyof typeof form) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setForm(current => ({ ...current, [key]: event.target.value }))
  }
  const loadMine = useCallback(async () => {
    try { setMine(itemsOf(await supply('supply/mine'))) } catch (cause) { fail(cause) }
  }, [supply, fail])
  useEffect(() => { void loadMine() }, [loadMine])

  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    void (async () => {
      try {
        const created = await supply('supply/draft', undefined, form) as Row
        setPendingPublish({ listingId: pick(created, ['listingId']), title: pick(created, ['title'], form.title) })
        await loadMine()
      } catch (cause) { fail(cause) } finally { setBusy(false) }
    })()
  }

  return h('div', { className: styles.supplyColumn },
    h('section', { className: styles.card },
      h('div', { className: styles.cardHead }, h('h2', null, t('supplyService'))),
      h('form', { className: styles.form, onSubmit: submit },
        h(Field, { label: t('supplyTitleField') }, h(Input, { value: form.title, onChange: update('title'), required: true })),
        h(Field, { label: t('supplyDescField') }, h('textarea', { className: styles.textarea, rows: 3, value: form.description, onChange: update('description'), required: true })),
        h('div', { className: styles.formRow },
          h(Field, { label: t('supplyCategoryField') }, h(CategorySelect, { options: categories.options, loading: categories.loading, value: form.subcategoryId, label: t('supplyCategoryField'), onChange: (value) => { setForm(current => ({ ...current, subcategoryId: value })) } })),
          h(Field, { label: t('supplyServicePrice') }, h(Input, { value: form.priceDescription, onChange: update('priceDescription'), required: true }))),
        h('div', { className: styles.formRow },
          h(Field, { label: t('supplyMoneyMode') }, h('select', { className: styles.select, value: form.moneyMode, onChange: update('moneyMode') },
            MONEY_MODES.map(mode => h('option', { key: mode, value: mode }, t(moneyLabel[mode]))))),
          h(Field, { label: t('supplyAmountMin') }, h(Input, { type: 'number', value: form.amountMin, onChange: update('amountMin') })),
          h(Field, { label: t('supplyAmountMax') }, h(Input, { type: 'number', value: form.amountMax, onChange: update('amountMax') })),
          h(Field, { label: t('supplyUnit') }, h(Input, { value: form.unitLabel, onChange: update('unitLabel') }))),
        h('div', { className: styles.formRow },
          h(Field, { label: t('supplyServiceArea') }, h('select', { className: styles.select, value: form.serviceAreaMode, onChange: update('serviceAreaMode') },
            AREA_MODES.map(mode => h('option', { key: mode, value: mode }, t(areaLabel[mode]))))),
          h(Field, { label: t('supplyDelivery') }, h('select', { className: styles.select, value: form.deliveryMode, onChange: update('deliveryMode') },
            DELIVERY_MODES.map(mode => h('option', { key: mode, value: mode }, t(deliveryLabel[mode]))))),
          h(Field, { label: t('supplyProvince') }, h(Input, { value: form.province, onChange: update('province') })),
          h(Field, { label: t('supplyCity') }, h(Input, { value: form.city, onChange: update('city') }))),
        h('div', { className: styles.formRow },
          h(Field, { label: t('supplyContactName') }, h(Input, { value: form.contactName, onChange: update('contactName') })),
          h(Field, { label: t('supplyContactPhone') }, h(Input, { value: form.contactPhone, onChange: update('contactPhone') })),
          h(Field, { label: t('supplyContactWechat') }, h(Input, { value: form.contactWechat, onChange: update('contactWechat') })),
          h(Field, { label: t('supplyContactEmail') }, h(Input, { value: form.contactEmail, onChange: update('contactEmail') }))),
        h(Button, { type: 'submit', disabled: busy || !form.subcategoryId }, t('supplySavePublish')))),
    pendingPublish && h('section', { className: styles.notice, role: 'status' },
      h('div', { className: styles.actions },
        h('span', null, `${t('supplyPublishConfirm')} ${pendingPublish.title}`),
        h(Button, {
          size: 'sm',
          variant: 'primary',
          disabled: busy,
          onClick: () => {
            setBusy(true)
            void (async () => {
              try {
                await supply('supply/publish', undefined, { listingId: pendingPublish.listingId })
                setPendingPublish(null)
                await loadMine()
              } catch (cause) { fail(cause) } finally { setBusy(false) }
            })()
          },
        }, t('supplyPublishNow')),
        h(Button, { size: 'sm', variant: 'ghost', disabled: busy, onClick: () => { setPendingPublish(null) } }, t('cancel')))),
    h('section', { className: styles.card },
      h('div', { className: styles.cardHead },
        h('h2', null, t('supplyMine')),
        h(Button, { size: 'sm', variant: 'ghost', onClick: () => void loadMine() }, t('refresh'))),
      mine === null ? h('div', { className: styles.loading }, t('loading'))
        : mine.length
          ? h('div', { className: styles.list }, mine.map((row, index) => {
            const id = pick(row, ['listingId', 'id'], `mine-${index}`)
            return h('div', { key: id, className: styles.listRow },
              h('div', { className: styles.listMain },
                h('strong', null, pick(row, ['title'], id)),
                h('span', { className: styles.muted }, [pick(row, ['status']), pick(row, ['province']), pick(row, ['city'])].filter(Boolean).join(' · '))),
              h(Tag, null, pick(row, ['status'], id)))
          }))
          : h('div', { className: styles.empty }, t('supplyNoMine'))))
}

function SupplyConversations({ supply, t, fail }: { supply: SupplyPanelSupply; t: Translator; fail: (cause: unknown) => void }) {
  const [matchRunId, setMatchRunId] = useState('')
  const [list, setList] = useState<Row[] | null>(null)
  const [activeId, setActiveId] = useState('')
  const [activeMatchRunId, setActiveMatchRunId] = useState('')
  const [detail, setDetail] = useState<Row | null>(null)
  const [preview, setPreview] = useState<Row | null>(null)
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const endRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    setBusy(true)
    try { setList(itemsOf(await supply('conversations', matchRunId ? { matchRunId } : undefined))) } catch (cause) { fail(cause) } finally { setBusy(false) }
  }, [supply, matchRunId, fail])
  useEffect(() => { void load() }, [load])

  const open = useCallback(async (id: string) => {
    setActiveId(id)
    setPreview(null)
    try {
      const data = await supply('conversation', { id })
      setDetail(data && typeof data === 'object' && !Array.isArray(data) ? data as Row : { value: data })
    } catch (cause) { fail(cause) }
  }, [supply, fail])

  const messages = detail ? rows(detail.messages ?? detail.items) : []
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }) }, [messages.length])

  const run = (fn: () => Promise<void>) => {
    setBusy(true)
    void (async () => { try { await fn() } catch (cause) { fail(cause) } finally { setBusy(false) } })()
  }
  const sendReply = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!activeId || !reply.trim()) return
    run(async () => {
      await supply('conversation/reply', undefined, { conversationId: activeId, content: reply })
      setReply('')
      await open(activeId)
    })
  }
  const previewOf = pick(detail ?? {}, ['matchRunId']) || activeMatchRunId
  const makePreview = () => run(async () => {
    setPreview(await supply('communication/create', undefined, { matchRunId: pick(detail ?? {}, ['matchRunId']) }) as Row)
  })
  const loadPreview = () => run(async () => {
    setPreview(await supply('communication/preview', { matchRunId: pick(detail ?? {}, ['matchRunId']) }) as Row)
  })
  const confirmPreview = (version: string) => run(async () => {
    await supply('communication/confirm', undefined, { matchRunId: pick(detail ?? {}, ['matchRunId']), previewVersion: Number(version) })
    await open(activeId)
  })

  return h('div', { className: styles.chatLayout },
    h('aside', { className: `${styles.card} ${styles.conversationList}` },
      h('div', { className: styles.conversationHead },
        h('div', null, h('h2', null, t('supplyChats'))),
        h(Button, { size: 'sm', variant: 'ghost', disabled: busy, onClick: () => void load() }, t('refresh'))),
      h(Input, { value: matchRunId, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => { setMatchRunId(event.target.value) }, placeholder: t('supplyConvFilter'), 'aria-label': t('supplyConvFilter') }),
      h('div', { className: styles.conversationScroll }, list === null
        ? h('div', { className: styles.loading }, t('loading'))
        : list.length
          ? list.map((row, index) => {
            const id = pick(row, ['id', 'conversationId'], `conv-${index}`)
            return h('button', {
              key: id,
              type: 'button',
              className: activeId === id ? styles.conversationActive : styles.conversation,
              onClick: () => { setActiveMatchRunId(pick(row, ['matchRunId'])); void open(id) },
            },
            h('span', { className: styles.conversationMeta },
              h('strong', null, pick(row, ['title', 'supplierName', 'peerName'], id)),
              h('span', null, pick(row, ['lastMessage', 'summary', 'status']))))
          })
          : h('div', { className: styles.empty }, t('supplyConvEmpty')))),
    h('section', { className: `${styles.card} ${styles.chatMain}` },
      detail
        ? h('div', null,
          h('div', { className: styles.chatHeader },
            h('div', null, h('h2', null, pick(detail, ['title', 'supplierName'], t('supplyChats')))),
            h('div', { className: styles.actions },
              h(Button, { size: 'sm', variant: 'outline', disabled: busy || !previewOf, onClick: makePreview }, t('supplyPreviewCreate')),
              h(Button, { size: 'sm', variant: 'outline', disabled: busy || !previewOf, onClick: loadPreview }, t('supplyPreview')))),
          previewOf && h('p', { className: styles.hint }, `${t('supplyMatchRun')} ${previewOf}`),
          messages.length
            ? h('div', { className: styles.messages }, messages.map((message, index) => h('article', { key: pick(message, ['id'], `m-${index}`), className: styles.message },
              h('p', null, pick(message, ['content', 'text', 'body'])),
              h('div', { className: styles.messageFoot }, h('span', null, pick(message, ['senderName', 'sender', 'role'])), h('span', null, pick(message, ['createdAt', 'time']))))))
            : h('div', { className: styles.empty }, t('supplyConvNoMessages')),
          h('div', { ref: endRef }),
          h('form', { className: styles.messageForm, onSubmit: sendReply },
            h('textarea', { className: styles.textarea, rows: 2, value: reply, onChange: (event: ChangeEvent<HTMLTextAreaElement>) => { setReply(event.target.value) }, placeholder: t('supplyReply'), 'aria-label': t('supplyReply') }),
            h(Button, { type: 'submit', disabled: busy || !reply.trim() }, t('send'))),
          preview && h('div', { className: styles.supplyColumn },
            h('div', { className: styles.cardHead },
              h('h3', null, t('supplyPreview')),
              pick(preview, ['previewVersion', 'version'])
                ? h(Tag, null, `v${pick(preview, ['previewVersion', 'version'])}`)
                : null),
            previewLines(preview).length
              ? previewLines(preview).map((line, index) => h('p', { key: index, className: styles.detailDesc }, line))
              : h('div', { className: styles.empty }, t('empty')),
            h('div', { className: styles.actions },
              h(Button, {
                size: 'sm',
                disabled: busy || !pick(preview, ['previewVersion', 'version']),
                onClick: () => confirmPreview(pick(preview, ['previewVersion', 'version'])),
              }, t('supplyConfirmSend')))))
        : h('div', { className: styles.empty }, t('supplyConvPick')))
  )
}

function SupplySettings({ status, t, supply, fail, onChanged }: {
  status: SupplyStatus | null
  t: Translator
  supply: SupplyPanelSupply
  fail: (cause: unknown) => void
  onChanged: () => void
}) {
  const [appearance, setAppearance] = useState<'follow' | 'light' | 'dark'>(status?.appearance ?? 'follow')
  useEffect(() => { if (status) setAppearance(status.appearance) }, [status])
  const change = (value: 'follow' | 'light' | 'dark') => {
    setAppearance(value)
    void supply('appearance', undefined, { value }).then(onChanged).catch(fail)
  }
  return h('div', { className: styles.supplyColumn },
    h('section', { className: styles.card },
      h('div', { className: styles.cardHead }, h('h2', null, t('supplySettings')), h(Tag, null, status?.configured ? 'OK' : '—')),
      status && h(SimpleRows, { row: { [t('supplyKeyMasked')]: status.maskedKey, [t('supplyStatus')]: status.source, baseUrl: status.baseUrl } }),
      h('div', { className: styles.actions },
        h('a', { className: styles.linkButton, href: '/supply/settings', target: '_blank', rel: 'noreferrer' }, t('supplyOpenSettings')))),
    h('section', { className: styles.card },
      h('div', { className: styles.cardHead }, h('h2', null, t('supplyAppearance'))),
      h('div', { className: styles.actions },
        (['follow', 'light', 'dark'] as const).map(value => h(Button, {
          key: value,
          size: 'sm',
          variant: appearance === value ? 'primary' : 'outline',
          onClick: () => { change(value) },
        }, t(value === 'follow' ? 'supplyFollowClient' : value === 'light' ? 'supplyLight' : 'supplyDark')))))
  )
}