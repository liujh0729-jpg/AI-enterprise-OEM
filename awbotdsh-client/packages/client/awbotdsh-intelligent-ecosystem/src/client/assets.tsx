/**
 * 数字资产面板（React）：本地资产 / 云端资产 / P2P 资产搜索 三个页签，设置是独立入口。
 *
 * - 本地资产：读出用户设定的本地根文件夹下的全部文件；后端与配置存于 api-link 的共享设置
 *   （`/api/platform/link/assets/*`），单根目录。
 * - 云端资产：连接已绑定的云平台，按来源查看对应账号的资产（平台数字资产、阿里云 OSS、
 *   腾讯云 COS、火山引擎 TOS），支持连接测试、上传、搜索与删除。
 * - P2P 资产搜索：搜 DHT 上他人发布的资产名称索引，命中后可下载到本地根目录。
 * - 设置（右上角入口）：本地根文件夹、生效云端来源与 OSS 连接、P2P 开通与精简环境配置。
 */
import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Button, fileSizeText, Input, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS as InsightNS } from './locales.ts'

const LINK_API = '/api/platform/link/assets'

type CloudSource = 'platform' | 'aliyun' | 'tencent' | 'volcengine'
const CLOUD_SOURCES: CloudSource[] = ['platform', 'aliyun', 'tencent', 'volcengine']
const OSS_SOURCES = ['aliyun', 'tencent', 'volcengine'] as const

interface OssFields { region: string; endpoint: string; bucket: string; prefix: string; accessKeyId: string; secretConfigured: boolean }
interface LinkStatus {
  localRoot: string
  rootCheck: { path: string; ok: boolean; reason: string } | null
  cloudSource: CloudSource
  oss: Partial<Record<'aliyun' | 'tencent' | 'volcengine', OssFields>>
  platformReady: boolean
  providers: Record<'aliyun' | 'tencent' | 'volcengine', { endpoint: string; regionHint: string }>
  p2p: { enabled: boolean; online: boolean; peers: number }
}
interface LocalRow { path: string; name: string; root: string; rel: string; kind: 'file' | 'directory'; size: number; modifiedAt: string; type: string }
interface CloudRow {
  id?: number | string
  key?: string
  name: string
  url?: string
  previewUrl?: string
  type?: string
  labels?: string[]
  caption?: string
  size?: number
  modifiedAt?: string
  updatedAt?: string
}
interface P2PRow { fileSha256: string; name: string; version: number; size: number; endpoint: string; publisher: string }

/** 外部链接只允许 http(s)：`javascript:` 之类的地址既不能打开也不能复制。 */
function safeUrl(value: string | undefined): string | undefined {
  if (!value) return undefined
  try {
    const url = new URL(value, window.location.href)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

async function link<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(`${LINK_API}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
  const data = await response.json().catch(() => null) as { error?: string } & T | null
  if (!data || data.error) throw new Error(data?.error || `请求失败（HTTP ${response.status}）`)
  return data
}


type T = PropsLocale<typeof InsightNS>['t']
type Tab = 'local' | 'cloud' | 'p2p' | 'settings'
interface TabProps {
  t: T
  status: LinkStatus | null
  /** 面板级提示：最近一次操作的结果，页签就近显示。 */
  message: string
  refresh: () => Promise<void>
  setMessage: (text: string) => void
  pickDirectory?: () => Promise<string | null>
  /** 打开「设置 → 设备绑定」；宿主未接线时按钮不出现。 */
  openBinding?: () => void
}

const ASSET_TYPE_TABS = ['all', 'image', 'video', 'audio', 'document', 'file'] as const
type AssetTypeTab = typeof ASSET_TYPE_TABS[number]

/** 类型展示名：与平台资产页同一口径（图片/视频/音频/文件）。 */
function typeLabel(t: T, type: string | undefined): string {
  if (!type || type === 'all') return t('assets.kind.all')
  if (type === 'image') return t('assets.kind.image')
  if (type === 'video') return t('assets.kind.video')
  if (type === 'audio') return t('assets.kind.audio')
  if (type === 'document') return t('assets.kind.document')
  return t('assets.kind.other')
}

const assetGrid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 16 }
const assetTile = { border: '1px solid var(--dsw-alias-border-l3,#e5e7eb)', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column' as const, gap: 8, background: 'var(--dsw-alias-bg-layer-2,#fff)' }
const assetPreview = { height: 140, borderRadius: 8, background: 'var(--dsw-alias-bg-layer-3,#fafafa)', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' as const }
const muted = { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }
const ellipsis = { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const, fontSize: 13 }

/** 卡片预览区：图片/视频/音频尽量就地预览，其它类型显示类型名（与平台资产页一致）。 */
function previewOf(t: T, src: string, type: string | undefined): ReactNode {
  if (!src) return <span style={muted}>{typeLabel(t, type)}</span>
  if (type === 'image') return <img src={src} alt="" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' as const }} />
  if (type === 'video') return <video src={src} controls preload="metadata" style={{ maxWidth: '100%', maxHeight: '100%' }} />
  if (type === 'audio') return <audio src={src} controls style={{ width: '90%' }} />
  return <span style={muted}>{typeLabel(t, type)}</span>
}

function sourceLabel(t: T, source: CloudSource): string {
  return source === 'platform' ? t('assets.platform') : t(`assets.provider.${source}`)
}

/** 类型筛选按钮：点选即切换当前页签的类型过滤。 */
function TypeTabButton(props: {
  value: AssetTypeTab
  active: boolean
  disabled: boolean
  label: string
  onPick: (value: AssetTypeTab) => void
}): ReactNode {
  const { value, active, disabled, label, onPick } = props
  const pick = useCallback((): void => { onPick(value) }, [onPick, value])
  return <Button size="sm" variant={active ? 'primary' : 'outline'} disabled={disabled} onClick={pick}>{label}</Button>
}

/** 本地资产卡：就地预览，单个文件可同步到云端。 */
function LocalAssetCard(props: { item: LocalRow; busy: string; t: T; onSync: (item: LocalRow) => void }): ReactNode {
  const { item, busy, t, onSync } = props
  const sync = useCallback((): void => { onSync(item) }, [item, onSync])
  return <div style={assetTile}>
    <div style={assetPreview}>{previewOf(t, `${LINK_API}/serve?rel=${encodeURIComponent(item.rel)}`, item.type)}</div>
    <div style={{ ...row, gap: 6 }}>
      <strong style={ellipsis} title={item.rel}>{item.name}</strong>
      <Tag tone="neutral">{typeLabel(t, item.type)}</Tag>
    </div>
    <div style={muted}>{`${fileSizeText(item.size)} · ${item.modifiedAt ? item.modifiedAt.slice(0, 10) : '—'}`}</div>
    <div style={{ ...row, gap: 6 }}>
      <Button size="sm" variant="outline" disabled={busy !== ''} onClick={sync}>{busy === item.path ? t('assets.syncing') : t('assets.syncToCloud')}</Button>
    </div>
  </div>
}

/** P2P 命中行：展示名称、版本与大小，可下载到本地根目录。 */
function P2PHitRow(props: { hit: P2PRow; busy: string; t: T; onDownload: (hit: P2PRow) => void }): ReactNode {
  const { hit, busy, t, onDownload } = props
  const download = useCallback((): void => { onDownload(hit) }, [hit, onDownload])
  return <div style={row}>
    <span style={{ ...hint, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const, fontSize: 13 }} title={hit.name}>{hit.name}{' · v'}{hit.version}</span>
    {hit.size ? <span style={hint}>{fileSizeText(hit.size)}</span> : null}
    <Button size="sm" variant="outline" disabled={busy !== ''} onClick={download}>{busy === hit.fileSha256 ? t('assets.downloading') : t('assets.download')}</Button>
  </div>
}

/** 云端资产卡：预览、来源标签与打开/复制/删除入口。 */
function CloudAssetCard(props: {
  item: CloudRow
  busy: string
  t: T
  onCopy: (url: string | undefined) => void
  onShare: (item: CloudRow) => void
  onRemove: (item: CloudRow) => void
}): ReactNode {
  const { item, busy, t, onCopy, onShare, onRemove } = props
  // 列表里的地址来自云端账号或 OSS，可能被填入 javascript: 之类的协议：统一过滤后再预览/打开/复制。
  const url = safeUrl(item.url)
  const preview = safeUrl(item.previewUrl) || url || ''
  const openOriginal = useCallback((): void => {
    if (url) window.open(url, '_blank', 'noopener,noreferrer')
  }, [url])
  const copy = useCallback((): void => { onCopy(url) }, [url, onCopy])
  const share = useCallback((): void => { onShare(item) }, [item, onShare])
  const remove = useCallback((): void => { onRemove(item) }, [item, onRemove])
  return <div style={assetTile}>
    <div style={assetPreview}>{previewOf(t, preview, item.type)}</div>
    <div style={{ ...row, gap: 6 }}>
      <strong style={ellipsis} title={item.name}>{item.name}</strong>
      <Tag tone="neutral">{typeLabel(t, item.type)}</Tag>
    </div>
    {item.caption ? <div style={{ ...muted, ...ellipsis }} title={item.caption}>{item.caption}</div> : null}
    <div style={{ ...row, gap: 4, flexWrap: 'wrap' as const }}>
      {(item.labels ?? []).slice(0, 4).map(label => <Tag key={label} tone="neutral">{label}</Tag>)}
    </div>
    <div style={muted}>{(item.size ? fileSizeText(item.size) : '—') + ' · ' + ((item.modifiedAt || item.updatedAt || '').slice(0, 10) || '—')}</div>
    <div style={{ ...row, gap: 6 }}>
      {url ? <Button size="sm" variant="outline" onClick={openOriginal}>{t('assets.openOriginal')}</Button> : null}
      {url ? <Button size="sm" variant="outline" onClick={copy}>{t('assets.copyLink')}</Button> : null}
      <Button size="sm" variant="outline" disabled={busy !== ''} onClick={share}>{t('assets.shareLink')}</Button>
      <Button size="sm" variant="outline" disabled={busy !== ''} onClick={remove}>{t('delete')}</Button>
    </div>
  </div>
}

const card = { padding: 12, borderRadius: 'var(--dsw-radius-md,10px)', border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-2,#fff)', display: 'flex', flexDirection: 'column' as const, gap: 8 }
const row = { display: 'flex', gap: 8, alignItems: 'center' as const, flexWrap: 'wrap' as const }
const hint = { margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }
const fieldLabel = { display: 'flex', flexDirection: 'column' as const, gap: 4, flex: 1, minWidth: 170 }

/** 数字资产主面板：三个页签；状态在面板级加载，各页签共用。 */
export function AssetsPanel(props: PropsLocale<typeof InsightNS> & {
  pickDirectory?: () => Promise<string | null>
  openBinding?: () => void
}): ReactNode {
  const { t } = props
  const [tab, setTab] = useState<Tab>('local')
  const [status, setStatus] = useState<LinkStatus | null>(null)
  const [message, setMessage] = useState('')
  const refresh = useCallback(async () => { setStatus(await link<LinkStatus>('status')) }, [])
  useEffect(() => {
    void refresh().catch((error: unknown) => { setMessage(error instanceof Error ? error.message : String(error)) })
  }, [refresh])
  const tabButton = (value: Tab, text: string) =>
    <button type="button" aria-pressed={value === tab} onClick={() => { setTab(value) }}
      style={{ padding: '6px 12px', borderRadius: 8, font: 'inherit', fontSize: 13, cursor: 'pointer', border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: value === tab ? 'var(--dsw-alias-button-primary-fill,#111827)' : 'var(--dsw-alias-bg-layer-3,#fff)', color: value === tab ? 'var(--dsw-alias-label-primary-inverted,#fff)' : 'inherit' }}>
      {text}
    </button>
  const shared: TabProps = {
    t, status, message, refresh, setMessage,
    ...(props.pickDirectory ? { pickDirectory: props.pickDirectory } : {}),
    ...(props.openBinding ? { openBinding: props.openBinding } : {}),
  }
  return <div style={{ flex: 1, height: '100%', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12, padding: 16, maxWidth: 1080 }}>
    <div style={row}>
      <h2 style={{ margin: 0, fontSize: 17, flex: 1 }}>{t('assets.title')}</h2>
      {tab === 'settings'
        ? tabButton('local', t('assets.back'))
        : <button type="button" aria-pressed={false} onClick={() => { setTab('settings') }}
          style={{ padding: '6px 12px', borderRadius: 8, font: 'inherit', fontSize: 13, cursor: 'pointer', border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)', color: 'inherit' }}>
          {t('assets.settingsTab')}
        </button>}
    </div>
    {tab === 'settings'
      ? null
      : <div style={row}>
        {tabButton('local', t('assets.localTab'))}
        {tabButton('cloud', t('assets.cloudTab'))}
        {tabButton('p2p', t('assets.p2pTab'))}
      </div>}
    {tab === 'local' ? <LocalTab {...shared} />
      : tab === 'cloud' ? <CloudTab {...shared} />
        : tab === 'p2p' ? <P2PSearchTab {...shared} />
          : <SettingsTab {...shared} />}
    {tab !== 'cloud' && message ? <p style={hint}>{message}</p> : null}
  </div>
}

/** 本地根文件夹卡：显示当前根、选择与保存；本地页签与设置页签共用。 */
function RootFolderCard({ t, status, refresh, setMessage, pickDirectory }: TabProps): ReactNode {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setDraft(status?.localRoot ?? '') }, [status?.localRoot])
  const save = useCallback(async (): Promise<void> => {
    setBusy(true)
    try { await link('root', { root: draft.trim() }); setMessage(t('assets.saved')); await refresh() }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }, [draft, refresh, setMessage, t])
  const saveRoot = useCallback((): void => { void save() }, [save])
  const pick = useCallback((): void => {
    if (!pickDirectory) return
    void pickDirectory().then((value) => { if (value) setDraft(value) })
      .catch((error: unknown) => { setMessage(error instanceof Error ? error.message : String(error)) })
  }, [pickDirectory, setMessage])
  const onDraftInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setDraft(event.target.value) }, [])
  return <section style={card}>
    <div style={row}>
      <strong style={{ fontSize: 14 }}>{t('assets.rootFolder')}</strong>
      <span style={{ ...hint, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }} title={status?.localRoot || ''}>
        {status?.localRoot ? status.localRoot : t('assets.rootUnset')}
      </span>
    </div>
    {status?.rootCheck && !status.rootCheck.ok ? <p style={{ ...hint, color: 'var(--dsw-alias-state-error-primary,#b91c1c)' }}>{`${t('assets.unauthorized')}${status.rootCheck.reason}`}</p> : null}
    <div style={row}>
      <Input value={draft} placeholder={t('assets.folderPlaceholder')} aria-label={t('assets.rootFolder')}
        onChange={onDraftInput} />
      {pickDirectory ? <Button size="sm" variant="outline" disabled={busy} onClick={pick}>{t('assets.pickFolder')}</Button> : null}
      <Button size="sm" variant="primary" disabled={busy} onClick={saveRoot}>{t('assets.saveRoot')}</Button>
    </div>
    <p style={hint}>{t('assets.rootHint')}</p>
  </section>
}

/** 本地资产：读出根文件夹下的全部文件，单个文件可同步到云端。 */
function LocalTab(props: TabProps): ReactNode {
  const { t, status, setMessage } = props
  const [items, setItems] = useState<LocalRow[]>([])
  const [type, setType] = useState<AssetTypeTab>('all')
  const [keyword, setKeyword] = useState('')
  const [busy, setBusy] = useState('')
  const load = useCallback(async (): Promise<void> => {
    setBusy('list')
    try { setItems((await link<{ items: LocalRow[] }>('local')).items) }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy('') }
  }, [setMessage])
  useEffect(() => { void load() }, [load, status?.localRoot])
  const sync = useCallback(async (item: LocalRow): Promise<void> => {
    setBusy(item.path)
    try {
      const result = await link<{ target: CloudSource }>('upload', { rel: item.rel })
      setMessage(`${t('assets.uploaded')}：${item.rel} → ${sourceLabel(t, result.target)}`)
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy('') }
  }, [setMessage, t])
  const syncItem = useCallback((item: LocalRow): void => { void sync(item) }, [sync])
  const reload = useCallback((): void => { void load() }, [load])
  const onKeywordInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setKeyword(event.target.value) }, [])
  const pickType = useCallback((value: AssetTypeTab): void => { setType(value) }, [])
  const files = useMemo(() => items.filter(item => item.kind === 'file'), [items])
  const shown = useMemo(() => {
    const byType = type === 'all' ? files : files.filter(item => item.type === type)
    const key = keyword.trim().toLowerCase()
    return key ? byType.filter(item => item.name.toLowerCase().includes(key)) : byType
  }, [files, type, keyword])
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <RootFolderCard {...props} />
    <section style={card}>
      <div style={row}>
        <strong style={{ fontSize: 14 }}>{t('assets.listTitle')}</strong>
        <span style={muted}>{`${t('assets.total')} ${String(shown.length)}`}</span>
        <span style={{ flex: 1 }} />
        <Button size="sm" variant="outline" disabled={busy !== ''} onClick={reload}>{t('assets.refresh')}</Button>
      </div>
      <div style={{ ...row, marginTop: 4 }}>
        <Input value={keyword} placeholder={t('assets.searchByName')} aria-label={t('assets.searchByName')}
          onChange={onKeywordInput} />
        <div style={{ ...row, gap: 4, marginLeft: 'auto' }}>
          {ASSET_TYPE_TABS.map(value => <TypeTabButton key={value} value={value} active={type === value}
            disabled={busy !== ''} label={typeLabel(t, value)} onPick={pickType} />)}
        </div>
      </div>
      {busy === 'list' ? <p style={hint}>{t('assets.scanning')}</p> : null}
      {shown.length
        ? <div style={assetGrid}>
          {shown.map(item => <LocalAssetCard key={item.path} item={item} busy={busy} t={t} onSync={syncItem} />)}
        </div>
        : <p style={hint}>{status?.localRoot ? (type === 'all' ? t('assets.emptyFolder') : t('assets.noAssetsOfType')) : t('assets.rootUnset')}</p>}
    </section>
  </div>
}

/** P2P 资产搜索页签：搜 DHT 上他人共享的资产名称索引；命中后可下载到根目录。 */
function P2PSearchTab(props: TabProps): ReactNode {
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <P2PSearchSection {...props} />
  </div>
}

/** P2P 网络搜索：搜 DHT 上他人共享的资产名称索引；命中后可下载到根目录。 */
function P2PSearchSection({ t, status, refresh, setMessage }: TabProps): ReactNode {
  const [keyword, setKeyword] = useState('')
  const [hits, setHits] = useState<P2PRow[] | null>(null)
  const [busy, setBusy] = useState('')
  const search = useCallback(async (): Promise<void> => {
    setBusy('search'); setMessage('')
    try { setHits((await link<{ items: P2PRow[] }>('p2p-search', { keyword: keyword.trim() })).items) }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy('') }
  }, [keyword, setMessage])
  const download = useCallback(async (hit: P2PRow): Promise<void> => {
    setBusy(hit.fileSha256); setMessage(t('assets.downloading'))
    try {
      const result = await link<{ path: string; bytes: number }>('p2p-download', { fileSha256: hit.fileSha256, version: hit.version })
      setMessage(`${t('assets.downloaded')} · ${result.path}`)
      await refresh()
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy('') }
  }, [refresh, setMessage, t])
  const searchNow = useCallback((): void => { void search() }, [search])
  const downloadHit = useCallback((hit: P2PRow): void => { void download(hit) }, [download])
  const onKeywordInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setKeyword(event.target.value) }, [])
  const onKeywordKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') void search()
  }, [search])
  if (!status?.p2p.enabled) return <p style={hint}>{t('assets.p2pNeedEnable')}</p>
  return <section style={{ ...card, borderTopWidth: 1 }}>
    <div style={row}>
      <strong style={{ fontSize: 14 }}>{t('assets.p2pSection')}</strong>
      <span style={{ ...hint, flex: 1 }}>{status.p2p.online ? `${t('assets.p2pOnline')} · ${t('assets.p2pPeers')} ${String(status.p2p.peers)}` : t('assets.p2pOffline')}</span>
    </div>
    <div style={row}>
      <Input value={keyword} placeholder={t('assets.p2pPlaceholder')} aria-label={t('assets.p2pSection')}
        onChange={onKeywordInput} onKeyDown={onKeywordKeyDown} />
      <Button size="sm" variant="primary" disabled={busy !== '' || !keyword.trim()} onClick={searchNow}>{busy === 'search' ? t('assets.p2pSearching') : t('assets.p2pSearch')}</Button>
    </div>
    <p style={hint}>{t('assets.p2pHint')}</p>
    {hits?.length
      ? <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 360, overflow: 'auto' }}>
        {hits.map(hit => <P2PHitRow key={`${hit.fileSha256}:${String(hit.version)}`} hit={hit} busy={busy} t={t}
          onDownload={downloadHit} />)}
      </div>
      : hits ? <p style={hint}>{t('assets.p2pEmpty')}</p> : null}
  </section>
}

/** 云端资产：按来源查看列表；平台来源附 P2P 网络搜索。 */
function CloudTab({ t, status, message, refresh, setMessage, openBinding }: TabProps): ReactNode {
  const [view, setView] = useState<CloudSource>(status?.cloudSource ?? 'platform')
  const [items, setItems] = useState<CloudRow[]>([])
  const [total, setTotal] = useState(0)
  const [keyword, setKeyword] = useState('')
  const [type, setType] = useState<AssetTypeTab>('all')
  const [busy, setBusy] = useState('')
  const [uploadOpen, setUploadOpen] = useState(false)
  const [uploadRel, setUploadRel] = useState('')
  const [localFiles, setLocalFiles] = useState<LocalRow[]>([])
  useEffect(() => { setView(status?.cloudSource ?? 'platform') }, [status?.cloudSource])

  const load = useCallback(async (): Promise<void> => {
    setBusy('list')
    try {
      const data = await link<{ items: CloudRow[]; total?: number }>('cloud', {
        source: view,
        ...(keyword ? { keyword } : {}),
        ...(type !== 'all' ? { type } : {}),
      })
      const rows = Array.isArray(data.items) ? data.items : []
      setItems(rows)
      setTotal(Number(data.total) || rows.length)
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); setItems([]); setTotal(0) }
    finally { setBusy('') }
  }, [view, keyword, type, setMessage])
  useEffect(() => { void load() }, [load])

  useEffect(() => {
    void link<{ items: LocalRow[] }>('local')
      .then((data) => { setLocalFiles(data.items.filter(item => item.kind === 'file')) })
      .catch((): void => { setLocalFiles([]) })
  }, [status?.localRoot])

  const testConnection = useCallback(async (): Promise<void> => {
    setBusy('test')
    try {
      const data = await link<{ message?: string }>('test', { source: view })
      setMessage(data.message || t('assets.saved'))
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy('') }
  }, [setMessage, t, view])
  const setActive = useCallback(async (): Promise<void> => {
    setBusy('active')
    try { await link('source', { source: view }); setMessage(t('assets.saved')); await refresh() }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy('') }
  }, [refresh, setMessage, t, view])
  const uploadOne = useCallback(async (): Promise<void> => {
    if (!uploadRel) { setMessage(t('assets.uploadPick')); return }
    setBusy('upload')
    try {
      const name = uploadRel
      const result = await link<{ target: CloudSource; url: string }>('upload', { rel: uploadRel, target: view })
      setUploadRel('')
      setUploadOpen(false)
      await load()
      setMessage(t('assets.uploaded') + '：' + name + ' → ' + sourceLabel(t, result.target))
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy('') }
  }, [load, setMessage, t, uploadRel, view])
  const remove = useCallback(async (item: CloudRow): Promise<void> => {
    if (!window.confirm(t('assets.deleteConfirm'))) return
    setBusy(item.key || String(item.id))
    try {
      await link('delete', view === 'platform' ? { id: item.id, source: view } : { key: item.key, source: view })
      setMessage(t('assets.deleted'))
      await load()
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy('') }
  }, [load, setMessage, t, view])
  const copyLink = useCallback((url: string | undefined): void => {
    const safe = safeUrl(url)
    if (!safe) return
    void navigator.clipboard.writeText(safe).then(() =>{  setMessage(t('assets.copied')) }).catch(() =>{  setMessage(safe) })
  }, [setMessage, t])
  /** 生成分享链接：OSS 来源是带过期时间的预签名地址，平台来源是公开地址。 */
  const shareItem = useCallback((item: CloudRow): void => {
    const identity = view === 'platform' ? { id: item.id, source: view } : { key: item.key, source: view }
    setBusy('share')
    void link<{ url: string; expiresAt?: string }>('share', identity)
      .then((result) => {
        const expiry = result.expiresAt ? `（有效期至 ${result.expiresAt.slice(0, 16).replace('T', ' ')}）` : ''
        void navigator.clipboard.writeText(result.url).then(
          () => { setMessage(t('assets.shareCopied') + expiry) },
          () => { setMessage(result.url + expiry) },
        )
      })
      .catch((error: unknown) => { setMessage(error instanceof Error ? error.message : String(error)) })
      .finally(() => { setBusy('') })
  }, [setMessage, t, view])

  const testNow = useCallback((): void => { void testConnection() }, [testConnection])
  const activate = useCallback((): void => { void setActive() }, [setActive])
  const reload = useCallback((): void => { void load() }, [load])
  const toggleUpload = useCallback((): void => { setUploadOpen(open => !open) }, [])
  const uploadNow = useCallback((): void => { void uploadOne() }, [uploadOne])
  const removeItem = useCallback((item: CloudRow): void => { void remove(item) }, [remove])
  const onKeywordInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setKeyword(event.target.value) }, [])
  const onKeywordKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') void load()
  }, [load])
  const pickType = useCallback((value: AssetTypeTab): void => { setType(value) }, [])
  const oss = view !== 'platform' ? status?.oss[view] : undefined

  return <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <div style={{ ...row, gap: 6 }}>
      {CLOUD_SOURCES.map(source => <button key={source} type="button" disabled={!!busy} onClick={() => { setView(source) }}
        style={{ padding: '6px 12px', borderRadius: 8, font: 'inherit', fontSize: 13, cursor: 'pointer', border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: source === view ? 'var(--dsw-alias-button-primary-fill,#111827)' : 'var(--dsw-alias-bg-layer-3,#fff)', color: source === view ? 'var(--dsw-alias-label-primary-inverted,#fff)' : 'inherit' }}>
        {sourceLabel(t, source) + (source === status?.cloudSource ? ' · ' + t('assets.active') : '')}
      </button>)}
    </div>
    <section style={card}>
      <div style={row}>
        <strong style={{ fontSize: 14 }}>{t('assets.listTitle')}</strong>
        <span style={muted}>{t('assets.total') + ' ' + String(total) + (view === 'platform' ? ' · ' + t('assets.accountOnly') : oss?.bucket ? ' · ' + oss.bucket + ' · ' + oss.region : '')}</span>
        <span style={{ flex: 1 }} />
        {view !== status?.cloudSource
          ? <Button size="sm" variant="outline" disabled={busy !== ''} onClick={activate}>{t('assets.setActive')}</Button>
          : null}
        <Button size="sm" variant="outline" disabled={busy !== ''} onClick={testNow}>{t('assets.test')}</Button>
        <Button size="sm" variant="outline" disabled={busy !== ''} onClick={reload}>{t('assets.refresh')}</Button>
        <Button size="sm" variant="primary" disabled={busy !== ''} onClick={toggleUpload}>{t('assets.uploadAsset')}</Button>
      </div>
      {uploadOpen
        ? <div style={{ ...row, padding: 10, borderRadius: 8, border: '1px solid var(--dsw-alias-border-l3,#e5e7eb)' }}>
          <select value={uploadRel} aria-label={t('assets.uploadAsset')}
            onChange={(event: ChangeEvent<HTMLSelectElement>) => { setUploadRel(event.target.value) }}
            style={{ flex: 1, minWidth: 0, padding: '7px 10px', borderRadius: 8, font: 'inherit', fontSize: 13, border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)', color: 'inherit' }}>
            <option value="">{localFiles.length ? t('assets.uploadPick') : t('assets.uploadNoLocal')}</option>
            {localFiles.map(file => <option key={file.path} value={file.rel}>{file.rel}</option>)}
          </select>
          <Button size="sm" variant="primary" disabled={busy !== '' || !uploadRel} onClick={uploadNow}>{busy === 'upload' ? t('assets.syncing') : t('assets.upload')}</Button>
        </div>
        : null}
      <div style={{ ...row, marginTop: 4 }}>
        <Input value={keyword} placeholder={t('assets.searchByName')} aria-label={t('assets.searchByName')}
          onChange={onKeywordInput} onKeyDown={onKeywordKeyDown} />
        <div style={{ ...row, gap: 4, marginLeft: 'auto' }}>
          {ASSET_TYPE_TABS.filter(value => value !== 'document').map(value => <TypeTabButton key={value} value={value}
            active={type === value} disabled={busy !== ''} label={typeLabel(t, value)} onPick={pickType} />)}
        </div>
      </div>
      {busy === 'list' ? <p style={hint}>{t('assets.scanning')}</p> : null}
      {items.length
        ? <div style={assetGrid}>
          {items.map(item => <CloudAssetCard key={item.key || String(item.id)} item={item} busy={busy} t={t}
            onCopy={copyLink} onShare={shareItem} onRemove={removeItem} />)}
        </div>
        : busy === 'list'
          ? <p style={hint}>{t('assets.scanning')}</p>
          : view === 'platform' && !status?.platformReady
            ? <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 10, padding: '24px 0' }}>
              <p style={{ ...hint, margin: 0 }}>{t('assets.unboundHint')}</p>
              <Button size="sm" variant="primary" onClick={openBinding}>{t('assets.bindCloud')}</Button>
            </div>
            : <p style={hint}>
              {sourceLabel(t, view) + '：' + (type === 'all' ? t('assets.noAssets') : t('assets.noAssetsOfType'))}
            </p>}
      {message ? <p style={{ ...hint, color: /失败|无法|错误|不能|请先|缺少|不是/.test(message) ? 'var(--dsw-alias-state-error-primary,#b91c1c)' : 'var(--dsw-alias-state-success-primary,#047857)' }} role="status">{message}</p> : null}
    </section>
  </div>
}

/**
 * 云端来源设置卡：默认勾选「使用 AWBotDSH 数字资产管理」，需要自有存储时
 * 取消勾选并配置 OSS；三家 OSS 的连接表单收在默认折叠的高级区里。
 */
function CloudSourceCard({ t, status, refresh, setMessage, openBinding }: TabProps): ReactNode {
  const [editing, setEditing] = useState<'aliyun' | 'tencent' | 'volcengine'>('aliyun')
  const [managed, setManaged] = useState(true)
  const [ipv6Direct, setIpv6Direct] = useState(true)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [drafts, setDrafts] = useState<Record<'aliyun' | 'tencent' | 'volcengine', OssFields & { secretAccessKey: string }>>({
    aliyun: { region: '', endpoint: '', bucket: '', prefix: '', accessKeyId: '', secretConfigured: false, secretAccessKey: '' },
    tencent: { region: '', endpoint: '', bucket: '', prefix: '', accessKeyId: '', secretConfigured: false, secretAccessKey: '' },
    volcengine: { region: '', endpoint: '', bucket: '', prefix: '', accessKeyId: '', secretConfigured: false, secretAccessKey: '' },
  })
  const [busy, setBusy] = useState('')
  useEffect(() => {
    if (!status) return
    setDrafts((current) => {
      const merged = { ...current }
      for (const source of OSS_SOURCES) {
        const saved = status.oss[source]
        if (saved) merged[source] = { ...saved, secretAccessKey: current[source].secretAccessKey }
      }
      return merged
    })
    if (status.cloudSource !== 'platform') { setEditing(status.cloudSource); setManaged(false) }
  }, [status])
  const setActive = useCallback(async (source: CloudSource): Promise<void> => {
    setBusy('source')
    try { await link('source', { source }); if (source !== 'platform') setEditing(source); setMessage(t('assets.saved')); await refresh() }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy('') }
  }, [refresh, setMessage, t])
  const edit = useCallback((key: keyof (OssFields & { secretAccessKey: string }), value: string): void => {
    setDrafts(current => ({ ...current, [editing]: { ...current[editing], [key]: value } }))
  }, [editing])
  const save = useCallback(async (): Promise<void> => {
    setBusy('save')
    try {
      const draft = drafts[editing]
      await link('oss', { provider: editing, region: draft.region, endpoint: draft.endpoint, bucket: draft.bucket, prefix: draft.prefix, accessKeyId: draft.accessKeyId, secretAccessKey: draft.secretAccessKey })
      setMessage(t('assets.saved')); await refresh()
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy('') }
  }, [drafts, editing, refresh, setMessage, t])
  const saveNow = useCallback((): void => { void save() }, [save])
  const chooseSource = useCallback((source: CloudSource): void => {
    if (source === 'platform' && status !== null && !status.platformReady) {
      setMessage(t('assets.platformNotReady'))
      return
    }
    void setActive(source)
  }, [setActive, setMessage, status, t])
  /** 勾选数字资产管理即把生效来源保存为 platform；平台未绑定时只提示，不强行保存。 */
  const onManagedChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    if (!event.target.checked) { setManaged(false); return }
    if (status !== null && !status.platformReady) { setMessage(t('assets.platformNotReady')); return }
    setManaged(true)
    chooseSource('platform')
  }, [chooseSource, setMessage, status, t])
  const onIpv6DirectChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setIpv6Direct(event.target.checked) }, [])
  const toggleAdvanced = useCallback((): void => { setAdvancedOpen(open => !open) }, [])
  const onRegionInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => { edit('region', event.target.value) }, [edit])
  const onEndpointInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => { edit('endpoint', event.target.value) }, [edit])
  const onBucketInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => { edit('bucket', event.target.value) }, [edit])
  const onPrefixInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => { edit('prefix', event.target.value) }, [edit])
  const onAccessKeyInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => { edit('accessKeyId', event.target.value) }, [edit])
  const onSecretKeyInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    edit('secretAccessKey', event.target.value)
  }, [edit])
  const draft = drafts[editing]
  const preset = status?.providers[editing]
  const effective = status?.cloudSource ?? 'platform'
  const ossReady = effective !== 'platform' && Boolean(status?.oss[effective]?.bucket)
  const ready = effective === 'platform' ? status?.platformReady === true : ossReady
  return <section style={card}>
    <div style={row}>
      <strong style={{ fontSize: 14 }}>{t('assets.cloudSourceConfig')}</strong>
      <span style={{ ...hint, flex: 1 }}>{t('assets.cloudSourceHint')}</span>
    </div>
    <label style={{ ...row, cursor: 'pointer' }}>
      <input type="checkbox" checked={managed} disabled={!!busy} onChange={onManagedChange} />
      <span style={{ fontSize: 13 }}>{t('assets.useDigitalAssets')}</span>
    </label>
    <label style={{ ...row, cursor: 'pointer' }}>
      <input type="checkbox" checked={ipv6Direct} onChange={onIpv6DirectChange} />
      <span style={{ fontSize: 13 }}>{t('assets.ipv6Direct')}</span>
    </label>
    <p style={hint}>{ipv6Direct ? t('assets.ipv6DirectHint') : t('assets.ipv6DirectOffHint')}</p>
    <div style={{ ...row, gap: 6 }}>
      <Tag tone={ready ? 'success' : 'warning'}>{ready ? t('assets.sourceReady') : t('assets.sourceNotReady')}</Tag>
      <span style={hint}>{effective === 'platform' ? t('assets.digitalAssetsManaged') : sourceLabel(t, effective)}</span>
    </div>
    {ready ? null : <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8, padding: 10, borderRadius: 8, border: '1px solid var(--dsw-alias-border-l3,#e5e7eb)' }}>
      <p style={{ ...hint, margin: 0 }}>{effective === 'platform' ? t('assets.platformNotReady') : t('assets.ossNotConfigured')}</p>
      <p style={{ ...hint, margin: 0 }}>{t('assets.sourceNotReadyHint')}</p>
      {effective === 'platform' && openBinding ? <Button size="sm" variant="primary" onClick={openBinding}>{t('assets.bindCloud')}</Button> : null}
    </div>}
    {managed && status?.cloudSource === 'platform'
      ? <p style={hint}>{t('assets.digitalAssetsHint')}</p>
      : <div style={{ ...row, gap: 6 }}>
        {OSS_SOURCES.map(source => <button key={source} type="button" disabled={!!busy}
          onClick={() => { setEditing(source); chooseSource(source) }}
          style={{ padding: '5px 10px', borderRadius: 8, font: 'inherit', fontSize: 13, cursor: 'pointer', border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: source === status?.cloudSource ? 'var(--dsw-alias-button-primary-fill,#111827)' : 'var(--dsw-alias-bg-layer-3,#fff)', color: source === status?.cloudSource ? 'var(--dsw-alias-label-primary-inverted,#fff)' : 'inherit' }}>
          {`${sourceLabel(t, source)}${source === status?.cloudSource ? ` · ${t('assets.active')}` : ''}`}
        </button>)}
      </div>}
    <div>
      <Button size="sm" variant="outline" aria-expanded={advancedOpen} onClick={toggleAdvanced}>
        {advancedOpen ? t('assets.advancedOssHide') : t('assets.advancedOss')}
      </Button>
    </div>
    {advancedOpen
      ? <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: 8, border: '1px solid var(--dsw-alias-border-l3,#e5e7eb)' }}>
        <div style={row}>
          {OSS_SOURCES.map(source => <button key={source} type="button" disabled={!!busy}
            onClick={() => { setEditing(source) }}
            style={{ padding: '5px 10px', borderRadius: 8, font: 'inherit', fontSize: 13, cursor: 'pointer', border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: source === editing ? 'var(--dsw-alias-bg-layer-3,#f3f4f6)' : 'transparent', color: 'inherit' }}>
            {sourceLabel(t, source)}
          </button>)}
        </div>
        <div style={row}>
          <label style={fieldLabel}><span style={hint}>{t('assets.region')}</span>
            <Input value={draft.region} placeholder={status?.providers[editing]?.regionHint ?? ''} aria-label={t('assets.region')}
              onChange={onRegionInput} /></label>
          <label style={fieldLabel}><span style={hint}>{t('assets.endpoint')}</span>
            <Input value={draft.endpoint} aria-label={t('assets.endpoint')}
              placeholder={preset ? preset.endpoint.replace('{region}', draft.region || '{region}') : ''}
              onChange={onEndpointInput} /></label>
        </div>
        <div style={row}>
          <label style={fieldLabel}><span style={hint}>{t('assets.bucket')}</span>
            <Input value={draft.bucket} aria-label={t('assets.bucket')} onChange={onBucketInput} /></label>
          <label style={fieldLabel}><span style={hint}>{t('assets.prefix')}</span>
            <Input value={draft.prefix} aria-label={t('assets.prefix')} onChange={onPrefixInput} /></label>
        </div>
        <div style={row}>
          <label style={fieldLabel}><span style={hint}>{t('assets.accessKeyId')}</span>
            <Input value={draft.accessKeyId} autoComplete="off" aria-label={t('assets.accessKeyId')}
              onChange={onAccessKeyInput} /></label>
          <label style={fieldLabel}><span style={hint}>{t('assets.secretKey')}</span>
            <Input type="password" autoComplete="new-password" value={draft.secretAccessKey}
              placeholder={draft.secretConfigured ? t('assets.secretSaved') : ''} aria-label={t('assets.secretKey')}
              onChange={onSecretKeyInput} /></label>
        </div>
        <p style={hint}>{t('assets.endpointHint')}</p>
        <div style={row}>
          <Button size="sm" variant="primary" disabled={busy !== ''} onClick={saveNow}>{t('assets.saveOss')}</Button>
        </div>
      </div>
      : null}
  </section>
}

/** P2P 开关已统一到「应用基础设置 → P2P 设置」；这里只读展示状态并指路。 */
function P2PCard({ t, status }: TabProps): ReactNode {
  const enabled = status?.p2p.enabled ?? false
  return <section style={card}>
    <div style={row}>
      <strong style={{ fontSize: 14 }}>{t('assets.p2pSection')}</strong>
      <span style={{ ...hint, flex: 1 }}>
        {enabled ? (status?.p2p.online ? `${t('assets.p2pOnline')} · ${t('assets.p2pPeers')} ${String(status.p2p.peers)}` : t('assets.p2pOffline')) : t('assets.p2pDisabledHint')}
      </span>
    </div>
    <p style={hint}>{t('assets.p2pMoved')}</p>
  </section>
}

/** 设置页签：本地根文件夹、云端来源与 OSS；P2P 开关统一放在「应用基础设置 → P2P 设置」。 */
function SettingsTab(props: TabProps): ReactNode {
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <RootFolderCard {...props} />
    <CloudSourceCard {...props} />
    <P2PCard {...props} />
  </div>
}

/**
 * 应用基础设置里的数字资产卡：复用数字资产面板的同一套设置页签，
 * 读写走 api-link 的共享数字资产服务。
 */
export function AssetsSettingsCard(props: PropsLocale<typeof InsightNS> & {
  pickDirectory?: () => Promise<string | null>
  openBinding?: () => void
}): ReactNode {
  const { t } = props
  const [status, setStatus] = useState<LinkStatus | null>(null)
  const [message, setMessage] = useState('')
  const refresh = useCallback(async () => { setStatus(await link<LinkStatus>('status')) }, [])
  useEffect(() => {
    void refresh().catch((error: unknown) => { setMessage(error instanceof Error ? error.message : String(error)) })
  }, [refresh])
  const shared: TabProps = {
    t, status, message, refresh, setMessage,
    ...(props.pickDirectory ? { pickDirectory: props.pickDirectory } : {}),
    ...(props.openBinding ? { openBinding: props.openBinding } : {}),
  }
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <SettingsTab {...shared} />
    {message ? <p style={hint}>{message}</p> : null}
  </div>
}
