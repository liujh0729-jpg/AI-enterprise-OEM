/* 知识中心页面：平台知识库、内部共享、行业知识库（P2P）与部分分享。 */

/** 本地知识条目（「本地知识库」列表项）。 */
interface LocalEntry { id: string; title: string; type: string; tags?: string[]; project: string; updatedAt: string; chars: number }
/** 平台可见知识空间（「我的知识库」列表项）。 */
interface MineSpace { id: number; name: string; description?: string; visibility?: string; pageCount?: number }
/** 平台知识库：主题 / 分类 / 条目三层。 */
interface PlatformItem { id?: number | string; title?: string; fileName?: string; fileSize?: number; description?: string }
interface PlatformSystem { name?: string; items?: PlatformItem[] }
interface PlatformTopic { name?: string; systems?: PlatformSystem[] }
interface PlatformCatalog { topics?: PlatformTopic[] }
/** P2P 行业知识包：目录项同时存在 snake_case 与 camelCase 两种来源。 */
interface IndustryPack {
  pack_id?: string
  packId?: string
  title?: string
  industry?: string
  description?: string
  entry_count?: number
  entryCount?: number
  bytes?: number
}
interface IndustryCatalog { packs?: IndustryPack[]; list?: IndustryPack[] }
interface PlatformStatus { connected?: boolean; username?: string }
interface P2PStatus { connected?: boolean; error?: string; peerId?: string; consented?: boolean }
interface KbStatus { platform?: PlatformStatus; p2p?: P2PStatus; local?: { entries?: number; projects?: string[] }; error?: string }
interface KbCenterState {
  tab: string
  platform: PlatformCatalog | null
  internal: MineSpace[] | null
  industry: IndustryCatalog | null
  local: LocalEntry[] | null
  status: KbStatus | null
  result: string
  busy: boolean
  query: string
  selected: Set<string>
  spaceId: number
}

const token = document.body.dataset.kbToken || ''
const app = document.getElementById('app') as HTMLElement
const S: KbCenterState = { tab: 'local', platform: null, internal: null, industry: null, local: null, status: null, result: '', busy: false, query: '', selected: new Set<string>(), spaceId: 0 }

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const esc = (value: string | number | null | undefined): string => String(value ?? '').replace(/[&<>"']/g, ch => ENTITIES[ch] ?? ch)
const size = (bytes: number | string | null | undefined): string => { const n = Number(bytes) || 0; if (n < 1024) return String(n) + ' B'; if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'; if (n < 1073741824) return (n / 1048576).toFixed(2) + ' MB'; return (n / 1073741824).toFixed(2) + ' GB' }

/** 从响应体里读取 `{ error }` 文案；非对象或没有字符串错误时返回空串。 */
function errorOf(data: unknown): string {
  if (typeof data === 'object' && data !== null) {
    const value = (data as { error?: unknown }).error
    if (typeof value === 'string') return value
  }
  return ''
}

async function api<T>(action: string, body?: unknown): Promise<T> {
  const res = await fetch('/api/kb/center/' + action, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-kb-token': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = (await res.json().catch(() => null)) as unknown
  if (!res.ok) throw new Error(errorOf(data) || ('请求失败 HTTP ' + String(res.status)))
  return data as T
}

/** 错误文案：优先取对象上的非空 `message`，其余情况按字符串化处理。 */
function messageOf(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message) return message
  }
  return String(error)
}

function result(value: unknown) { S.result = typeof value === 'string' ? value : JSON.stringify(value, null, 2); S.busy = false; render() }
function fail(error: unknown) { S.result = '失败：' + messageOf(error); S.busy = false; render() }

async function run(work: () => Promise<unknown>) { S.busy = true; S.result = '处理中…'; render(); try { await work() } catch (error) { fail(error) } }

async function loadStatus() { try { S.status = await api<KbStatus>('state') } catch (error) { S.status = { error: String(error instanceof Error ? error.message : error) } } }

function cards() {
  const status = S.status || {}
  const platform = status.platform || {}
  const p2p = status.p2p || {}
  const local = status.local || {}
  return `<div class="cards">
    <div class="card"><strong>平台账号</strong><div class="value ${platform.connected ? 'status-ok' : ''}">${platform.connected ? '已连接' : '未连接'}</div><div class="muted">${esc(platform.connected ? (platform.username || '设备已绑定') : '设置 → 账号与余额 中完成设备绑定')}</div></div>
    <div class="card"><strong>本地知识</strong><div class="value">${esc(local.entries || 0)}</div><div class="muted">${esc((local.projects || []).length)} 个分组</div></div>
    <div class="card"><strong>P2P 服务</strong><div class="value ${p2p.connected ? 'status-ok' : 'status-warn'}">${p2p.connected ? '在线' : '未接入'}</div><div class="muted">${esc(p2p.error || p2p.peerId || 'bigdata 控制面')}</div></div>
  </div>`
}

function localTab() {
  const entries = S.local || []
  const status = S.status || {}
  const local = status.local || {}
  return `<div class="panel"><div class="row between"><h2>本地知识库</h2><span class="muted">${esc(local.entries || 0)} 条 · ${esc((local.projects || []).length)} 个分组</span></div><p class="muted">本机知识库：可检索、可召回，按需同步到云平台或分享到 P2P。分享与同步入口在「分享与管理」。</p>${entries.length ? `<div class="list scroll">${entries.map(entry => `<div class="item"><div class="grow"><div class="name">${esc(entry.title)}</div><div class="muted">${esc(entry.project || '')} · ${esc(entry.chars || 0)} 字</div><div class="tags">${(entry.tags || []).map(tag => `<span class="tag">${esc(tag)}</span>`).join('')}</div></div></div>`).join('')}</div>` : '<div class="empty">本地知识库为空：可在知识库面板导入或生成知识。</div>'}</div>`
}

function platformTab() {
  if (!S.platform) return '<div class="empty">加载平台知识库…</div>'
  const topics = S.platform.topics || []
  if (!topics.length) return '<div class="empty">平台还没有发布知识库内容</div>'
  const rows: string[] = []
  for (const topic of topics) for (const system of topic.systems || []) for (const item of system.items || []) {
    rows.push(`<label class="item"><input class="check" type="checkbox" data-pick="${esc(item.id)}" /><div class="grow"><div class="name">${esc(item.title)}</div><div class="muted">${esc(topic.name)} / ${esc(system.name)} · ${esc(item.fileName)} · ${esc(size(item.fileSize))}</div>${item.description ? `<div class="muted">${esc(item.description)}</div>` : ''}</div></label>`)
  }
  return `<div class="panel"><div class="row between"><h2>平台知识库</h2><div class="row"><button class="btn" data-action="platform-sync-all">同步全部</button><button class="btn primary" data-action="platform-sync-selected">同步选中</button></div></div><p class="muted">平台管理员发布的行业知识内容。同步后写入本地知识库。</p><div class="list scroll">${rows.join('')}</div></div>`
}

type VisibilityKey = 'personal' | 'org' | 'shared'

const VISIBILITY: Record<VisibilityKey, { label: string; hint: string }> = {
  personal: { label: '个人知识库', hint: '仅自己可见（PRIVATE）' },
  org: { label: '组织知识库', hint: '企业/服务商成员可见（ORG）' },
  shared: { label: '已共享知识库', hint: '设置范围内或全站可读（SHARED / PUBLIC）' },
}

function visibilityGroup(space: MineSpace): VisibilityKey {
  if (space.visibility === 'ORG') return 'org'
  if (space.visibility === 'SHARED' || space.visibility === 'PUBLIC') return 'shared'
  return 'personal'
}

function mineSection() {
  const platform = (S.status && S.status.platform) || {}
  if (!platform.connected) return '<div class="panel"><h2>我的知识库</h2><div class="notice warn">需要平台登录：请先在「设置 → 账号与余额」完成设备绑定。 <a href="/kb">返回知识库</a></div></div>'
  if (!S.internal) return '<div class="empty">加载我的知识库…</div>'
  const groups: Record<VisibilityKey, MineSpace[]> = { personal: [], org: [], shared: [] }
  for (const space of S.internal) groups[visibilityGroup(space)].push(space)
  const section = (key: VisibilityKey) => {
    const rows = groups[key]
    if (!rows.length) return ''
    return `<div class="panel"><h3>${VISIBILITY[key].label} <span class="muted">· ${VISIBILITY[key].hint}</span></h3><div class="list">${rows.map(space => `<div class="item"><div class="grow"><div class="name">${esc(space.name)}</div><div class="muted">${esc(space.description || '')} · ${esc(space.pageCount || 0)} 页 · ${esc(space.visibility)}</div></div><button class="btn" data-action="mine-sync" data-id="${esc(space.id)}">同步到本地</button></div>`).join('')}</div></div>`
  }
  const body = section('personal') + section('org') + section('shared')
  return body || '<div class="panel"><h2>我的知识库</h2><div class="empty">云平台上还没有可见的知识库。<button class="btn" data-action="ensure-internal">创建组织知识库</button></div></div>'
}

function cloudTab() {
  return platformTab() + mineSection()
}

function industryTab() {
  const data = S.industry
  const p2p = (S.status && S.status.p2p) || {}
  const packs = (data && (data.packs || data.list)) || []
  const consent = `<label class="item"><input class="check" type="checkbox" id="p2p-consent" ${p2p.consented ? 'checked' : ''}/><div class="grow"><div class="name">参与知识共享（我为人人，人人为我）</div><div class="muted">同意后本机将作为 P2P 节点对下载的知识包做种；未同意时可浏览目录，但不能下载或发布。</div></div></label>`
  const download = p2p.consented
    ? 'data-action="industry-download"'
    : 'disabled title="请先同意参与知识共享"'
  return `<div class="panel"><div class="row between" style="margin-bottom:12px"><h2 style="margin:0">行业知识库（P2P）</h2><button class="btn" data-action="industry-refresh">刷新目录</button></div>${consent}${p2p.connected ? '' : `<div class="notice warn">P2P 未接入：${esc(p2p.error || '请稍后重试')}</div>`}${packs.length ? `<div class="list" style="margin-top:12px">${packs.map(pack => `<div class="item"><div class="grow"><div class="name">${esc(pack.title || pack.pack_id || pack.packId)}</div><div class="muted">${esc(pack.industry || '')} · ${esc(pack.entry_count ?? pack.entryCount ?? 0)} 条 · ${esc(size(pack.bytes))}</div>${pack.description ? `<div class="muted">${esc(pack.description)}</div>` : ''}</div><button class="btn primary" ${download} data-id="${esc(pack.pack_id || pack.packId)}">加入我的知识库</button></div>`).join('')}</div>` : '<div class="empty" style="margin-top:12px">目录为空或 P2P 服务未就绪</div>'}</div>`
}

function shareTab() {
  const entries = S.local || []
  const spaces = S.internal || []
  return `<div class="panel"><h2>分享本地知识</h2><p class="muted">只分享选中的知识，不必分享整个知识库。</p>
    <div class="row" style="margin-bottom:10px"><input id="local-query" placeholder="搜索本地知识" value="${esc(S.query)}" /><button class="btn" data-action="local-search">搜索</button></div>
    <div class="list scroll" style="max-height:300px">${entries.length ? entries.map(entry => `<label class="item"><input class="check" type="checkbox" data-entry="${esc(entry.id)}" ${S.selected.has(entry.id) ? 'checked' : ''}/><div class="grow"><div class="name">${esc(entry.title)}</div><div class="muted">${esc(entry.project || '')} · ${esc(entry.chars || 0)} 字</div><div class="tags">${(entry.tags || []).map(tag => `<span class="tag">${esc(tag)}</span>`).join('')}</div></div></label>`).join('') : '<div class="empty">没有本地知识</div>'}</div>
    <div class="grid2" style="margin-top:14px">
      <div class="panel" style="margin:0"><h3>同步到云平台知识库</h3><label>目标知识库<select id="share-space"><option value="0">请选择</option>${spaces.map(space => `<option value="${esc(space.id)}">${esc(space.name)} · ${esc(space.visibility)}</option>`).join('')}</select></label><div class="row" style="margin-top:8px"><button class="btn primary" data-action="share-cloud">同步选中知识</button></div></div>
      <div class="panel" style="margin:0"><h3>分享到行业知识库（P2P）</h3><label>知识包标题<input id="pack-title" placeholder="例如：AI 政策速查"/></label><div class="grid2" style="margin-top:8px"><label>行业<input id="pack-industry" placeholder="例如：人工智能"/></label><label>可见范围<select id="pack-visibility"><option value="PUBLIC">公开行业知识库</option><option value="ORG">仅企业/服务商内部</option></select></label></div><label style="margin-top:8px">说明<textarea id="pack-description" placeholder="内容范围、来源与许可证"></textarea></label><label style="flex-direction:row;align-items:center;gap:6px;margin-top:8px"><input id="pack-legal" type="checkbox" style="width:auto" />我确认内容来源合法、拥有分享权且不含敏感信息</label><div class="row" style="margin-top:8px"><button class="btn primary" data-action="publish-industry">发布选中知识</button></div></div>
    </div>
  </div>`
}

function render() {
  const tabs = [['local', '本地知识库'], ['cloud', '云平台知识库'], ['industry', 'P2P 知识库'], ['share', '分享与管理']]
  app.innerHTML = `<header><div><h1>知识中心</h1><p class="muted">本地沉淀、云端同步与 P2P 共享，三路知识按需取用。 <a href="/kb">返回知识库</a></p></div></header>
    ${cards()}
    <div class="tabs">${tabs.map(([key, label]) => `<button data-tab="${key}" class="${S.tab === key ? 'active' : ''}">${label}</button>`).join('')}</div>
    ${S.tab === 'local' ? localTab() : S.tab === 'cloud' ? cloudTab() : S.tab === 'industry' ? industryTab() : shareTab()}
    ${S.result ? `<div class="panel"><h2>结果</h2><div class="result">${esc(S.result)}</div></div>` : ''}`
}

async function selectTab(tab: string) {
  S.tab = tab; render()
  try {
    if (tab === 'local' && !S.local) { S.local = (await api<{ list?: LocalEntry[] }>('local')).list || [] }
    if (tab === 'cloud' && !S.platform) { S.platform = await api<PlatformCatalog>('platform-catalog'); S.internal = (await api<{ list?: MineSpace[] }>('my-spaces')).list || [] }
    if (tab === 'industry' && !S.industry) { S.industry = await api<IndustryCatalog>('industry-catalog') }
    if (tab === 'share' && !S.local) { S.local = (await api<{ list?: LocalEntry[] }>('local')).list || []; if (!S.internal) S.internal = (await api<{ list?: MineSpace[] }>('my-spaces')).list || [] }
  } catch (error) { S.result = '加载失败：' + (error instanceof Error ? error.message : String(error)) }
  render()
}

document.addEventListener('change', (event) => {
  const target = event.target as HTMLInputElement
  if (target.matches('[data-pick]')) {
    const key = 'item:' + String(Number(target.dataset.pick))
    if (target.checked) S.selected.add(key)
    else S.selected.delete(key)
  }
  if (target.matches('[data-entry]')) {
    const entry = target.dataset.entry
    if (entry) {
      if (target.checked) S.selected.add(entry)
      else S.selected.delete(entry)
    }
  }
  if (target.id === 'p2p-consent') {
    const checked = target.checked
    void run(async () => {
      await api('p2p-participation', { consent: checked })
      await loadStatus()
      render()
      result(checked ? '已同意参与知识共享，本机将承担做种义务' : '已退出知识共享')
    })
  }
})
async function handleClick(event: Event) {
  const target = event.target as HTMLElement
  const tab = target.closest<HTMLElement>('[data-tab]')
  if (tab) return void selectTab(tab.dataset.tab ?? '')
  const button = target.closest<HTMLElement>('[data-action]')
  if (!button || S.busy) return
  const action = button.dataset.action
  if (action === 'platform-sync-all') return run(async () =>{  result(await api('platform-sync', {})) })
  if (action === 'platform-sync-selected') { const ids = [...S.selected].filter(id => id.startsWith('item:')).map(id => Number(id.slice(5))); return run(async () =>{  result(await api('platform-sync', { itemIds: ids })) }) }
  if (action === 'mine-sync') return run(async () =>{  result(await api('mine-sync', { spaceIds: [Number(button.dataset.id)] })) })
  if (action === 'ensure-internal') return run(async () => { result(await api('ensure-internal-space', {})); S.internal = (await api<{ list?: MineSpace[] }>('my-spaces')).list || [] })
  if (action === 'industry-refresh') return run(async () => { S.industry = await api<IndustryCatalog>('industry-catalog'); result('已刷新行业知识目录') })
  if (action === 'industry-download') return run(async () =>{  result(await api('industry-download', { packId: button.dataset.id })) })
  if (action === 'local-search') { S.query = (document.getElementById('local-query') as HTMLInputElement).value || ''; return run(async () => { S.local = (await api<{ list?: LocalEntry[] }>('local?q=' + encodeURIComponent(S.query))).list || []; result('已搜索') }) }
  if (action === 'share-cloud') { const spaceId = Number((document.getElementById('share-space') as HTMLSelectElement).value); const entryIds = [...S.selected].filter(id => !id.startsWith('item:')); return run(async () =>{  result(await api('cloud-share', { spaceId, entryIds })) }) }
  if (action === 'publish-industry') {
    const entryIds = [...S.selected].filter(id => !id.startsWith('item:'))
    return run(async () =>{  result(await api('industry-publish', { entryIds, title: (document.getElementById('pack-title') as HTMLInputElement).value, industry: (document.getElementById('pack-industry') as HTMLInputElement).value, visibility: (document.getElementById('pack-visibility') as HTMLInputElement).value, description: (document.getElementById('pack-description') as HTMLInputElement).value, legalConfirm: (document.getElementById('pack-legal') as HTMLInputElement).checked })) })
  }
}
document.addEventListener('click', (event) => { void handleClick(event) })

void (async () => { await loadStatus(); render(); await selectTab('local') })()
