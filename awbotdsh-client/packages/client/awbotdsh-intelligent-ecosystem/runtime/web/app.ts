// 小世界公开访客页前台脚本：以浏览器全局脚本加载（非模块），由 web 构建脚本从 TS 产出同名 app.js。
/** Globals that locales.js defines before this script runs. */
interface SwI18n { apply (lang: string, options?: { persist?: boolean }): void }
// 本文件是全局脚本（非模块），接口声明直接并入全局 Window。
interface Window { SW_I18N?: SwI18n }
interface SessionUser {
  id?: string
  username?: string
  displayName?: string
  role?: string
  createdAt?: string | number
  aiworkinUserId?: string
  aiworkinDisplayName?: string
}
interface SessionState { user: SessionUser | null; csrf: string | null; ownerConfigured: boolean; locked: boolean }
interface WorldFeatures { points?: boolean; rss?: boolean; footprints?: boolean; [key: string]: unknown }
interface WorldInfo {
  name?: string
  visibility?: string
  defaultLanguage?: string
  locked?: boolean
  accessHint?: string
  owner?: { displayName?: string }
  features?: WorldFeatures
  [key: string]: unknown
}
interface PetState { status: unknown; threadId: string | null; es: EventSource | null; bound: boolean }
interface FeedState { items: unknown[]; before: string | null; meta: unknown }
interface AppState {
  session: SessionState
  world: WorldInfo | null
  room: unknown
  mystery: unknown
  group: unknown
  poll: unknown
  direct: unknown
  directPoll: unknown
  liveTimer: ReturnType<typeof setInterval> | null
  livePc: RTCPeerConnection | null
  pet: PetState
  feed: FeedState
}
const state: AppState = {
  session: { user: null, csrf: null, ownerConfigured: false, locked: false },
  world: null, room: null, mystery: null, group: null, poll: null, direct: null, directPoll: null,
  liveTimer: null, livePc: null,
  pet: { status: null, threadId: null, es: null, bound: false },
  feed: { items: [], before: null, meta: null },
}
const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement
const THEMES: Record<string, string> = { forest: '松林', ocean: '海蓝', sunset: '暖橙', midnight: '暗夜' }
const PAGE_META: Record<string, [string, string]> = {
  home: ['我的详情', '本地优先的独立世界'],
  blog: ['博客', '主人发布的公开内容'],
  gallery: ['相册与直播', '相册、视频与只读直播'],
  files: ['文件资产', '当前可见内容下的文件'],
  mystery: ['秘境', '小组、活动与本地成员'],
  chat: ['聊天', '聊天室与 1v1 私聊'],
  ai: ['AI 助手', '本地上下文 + AIworkin 推理'],
  'world-events': ['世界动态', '平台公告与世界级事件'],
  'joint-events': ['联合活动', '跨世界公开活动与本地票据'],
  'private-channels': ['私有频道', '邀请制频道与本地订阅'],
  worlds: ['三千世界', '只读分布式索引'],
  points: ['灵晶', '本世界灵晶'],
  rss: ['RSS', '本世界 Feed'],
  profile: ['资料卡', '按本地关系展示'],
  footprints: ['足迹', '本地成员足迹'],
  account: ['本地账号', '登录、注册与退出'],
  pet: ['灵宠', '它替你做事，每一类动作都要你点头'],
  feed: ['动态', '本世界的内容、转发与故事'],
  reels: ['短视频', '竖屏观看，按发布时间排列'],
}
function applyTheme (name: string): void {
  const theme = THEMES[name] ? name : 'forest'
  document.documentElement.dataset.theme = theme
  localStorage.setItem('sw-theme', theme)
}
function showPage (page: string, push = true): void {
  const target = PAGE_META[page] ? page : 'home'
  for (const section of document.querySelectorAll<HTMLElement>('.sw-page')) section.classList.toggle('active', section.dataset.page === target)
  for (const item of document.querySelectorAll<HTMLElement>('.sw-nav-item[data-page]')) item.classList.toggle('active', item.dataset.page === target)
  const [title, subtitle] = PAGE_META[target] as [string, string]
  $('page-title').textContent = title
  $('page-subtitle').textContent = subtitle
  if (push && location.hash !== `#${target}`) history.pushState(null, '', `#${target}`)
  $('sw-rail').classList.remove('open')
  window.scrollTo({ top: 0, behavior: 'smooth' })
}
applyTheme(localStorage.getItem('sw-theme') || 'forest')
const initialLang = localStorage.getItem('sw-lang') || document.documentElement.lang || 'zh-CN'
if (window.SW_I18N) window.SW_I18N.apply(initialLang)
if ($('lang-select')) ($('lang-select') as HTMLSelectElement).value = initialLang

/** Props for h(): attributes, class, and on* event handlers. */
type HProps = Record<string, unknown>
type HChild = Node | string | number | null | undefined | HChild[]
function h (tag: string, props: HProps = {}, ...children: HChild[]): HTMLElement {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = String(value)
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value as EventListener)
    else if (value !== undefined && value !== null) node.setAttribute(key, String(value))
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}
let toastTimer: ReturnType<typeof setTimeout> | null = null
function show (message: string): void {
  const el = $('notice')
  el.textContent = message || ''
  el.classList.toggle('visible', !!message)
  if (toastTimer) clearTimeout(toastTimer)
  if (message) toastTimer = setTimeout(() => el.classList.remove('visible'), 4200)
}
function clear (node: Element): void { node.replaceChildren() }
function muted (text: string): HTMLElement { return h('p', { class: 'muted' }, text) }
// 每个世界的货币带自己的名字：A 世界 → A 灵晶；未命名时退回通用「灵晶」。
function crystalName (): string { const name = String(state.world?.name || '').trim(); return name ? name + '灵晶' : '灵晶' }
type ApiOptions = RequestInit
const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error)
async function api (path: string, options: ApiOptions = {}): Promise<any> {
  const headers: Record<string, string> = { ...(options.headers as Record<string, string> || {}) }
  if (options.body && !headers['content-type']) headers['content-type'] = 'application/json'
  if (state.session.csrf && options.method && options.method !== 'GET') headers['x-csrf-token'] = state.session.csrf
  const response = await fetch(path, { credentials: 'same-origin', ...options, headers })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || `${response.status}`)
  return data
}
function post (path: string, body?: unknown): Promise<any> { return api(path, { method: 'POST', body: JSON.stringify(body || {}) }) }
function del (path: string): Promise<any> { return api(path, { method: 'DELETE' }) }
function card (title: string, detail: string | null | undefined, onClick?: (event: MouseEvent) => void): HTMLElement {
  const node = h('article', { class: 'card' }, h('strong', {}, title), h('p', {}, detail || ''))
  if (onClick) node.addEventListener('click', onClick)
  return node
}
function renderAuth (): void {
  const stateText = $('account-state'); const actions = $('account-actions')
  clear(actions)
  $('login-form').hidden = !!state.session.user || !state.session.ownerConfigured
  $('register-form').hidden = !!state.session.user || !state.session.ownerConfigured
  $('register-notice').hidden = !!state.session.user || !state.session.ownerConfigured
  $('bind-form').hidden = !state.session.user
  const bindStatus = $('bind-status'); const bindRemove = $('bind-remove')
  if (state.session.user?.aiworkinUserId) {
    bindStatus.hidden = false
    bindStatus.textContent = `已绑定 AIworkin：${state.session.user.aiworkinDisplayName || state.session.user.aiworkinUserId}`
    bindRemove.hidden = false
  } else {
    bindStatus.hidden = true
    bindStatus.textContent = ''
    bindRemove.hidden = true
  }
  $('admin-link').hidden = state.session.user?.role !== 'OWNER'
  $('account-toggle').textContent = state.session.user ? (state.session.user.displayName || state.session.user.username || '') : '登录'
  if (!state.session.ownerConfigured) { stateText.textContent = '本世界尚未初始化，请在本机 AWBotDSH 后台创建主人。'; return }
  if (state.session.user) {
    const user = state.session.user
    stateText.textContent = `${user.displayName || user.username} · ${user.role} · 加入于 ${user.createdAt ? new Date(user.createdAt).toLocaleDateString() : '未知'}`
    actions.append(h('button', { class: 'secondary', type: 'button', onclick: async () => { await post('/api/auth/logout'); location.reload() } }, '退出登录'))
    if (user.role === 'OWNER') actions.append(h('a', { class: 'button secondary', href: '/admin' }, '进入管理后台'))
  } else {
    stateText.textContent = '登录后可评论、聊天、参加秘境、签到和兑换。'
  }
}
function requireLogin (): boolean { show('请先登录'); return false }


async function loadWorld (): Promise<boolean> {
  state.world = await api('/api/world') as WorldInfo
  $('world-name').textContent = state.world.name || '小世界'
  if (!localStorage.getItem('sw-lang') && state.world.defaultLanguage && window.SW_I18N) {
    window.SW_I18N.apply(String(state.world.defaultLanguage), { persist: false })
    if ($('lang-select')) ($('lang-select') as HTMLSelectElement).value = String(state.world.defaultLanguage)
  }
  renderRail()
  if (state.session.locked || state.world.locked) {
    $('unlock').hidden = false
    $('unlock-hint').textContent = state.world.accessHint ? `提示：${String(state.world.accessHint)}` : ''
    show('本世界已设置访问密码，请先解锁。')
    return false
  }
  $('unlock').hidden = true
  return true
}
function initials (value: unknown): string { return String(value || 'SW').trim().slice(0, 2).toUpperCase() }
function tag (text: string, tone = ''): HTMLElement { return h('span', { class: `sw-tag ${tone}`.trim() }, text) }
function statBlock (label: string, value: string | number): HTMLElement { return h('div', { class: 'sw-stat' }, h('strong', {}, value), h('span', {}, label)) }
function renderRail (): void {
  const world = $('rail-world')
  if (!world) return
  clear(world)
  const worldName = state.world?.name || '小世界'
  world.append(h('h2', {}, '本世界'), h('p', { class: 'muted' }, `${worldName} · ${String(state.world?.owner?.displayName || '主人未初始化')}`))
  const chips = h('div', { class: 'sw-chips' })
  if (state.world) {
    chips.append(tag(String(state.world.visibility || 'PUBLIC')))
    chips.append(tag(state.world.features?.points ? '灵晶' : '灵晶关闭', state.world.features?.points ? '' : 'muted'))
    chips.append(tag(state.world.features?.rss ? 'RSS' : 'RSS 关闭', state.world.features?.rss ? '' : 'muted'))
    if (state.world.features?.footprints === false) chips.append(tag('足迹关闭', 'muted'))
  }
  world.append(chips, h('div', { class: 'sw-link-list' }, h('a', { href: '/about' }, '数据与责任'), h('a', { href: '/rss.xml' }, '世界 RSS')))
}
function renderHomeGuest (): void {
  const avatar = $('home-avatar'); const name = $('home-name'); const meta = $('home-meta'); const tags = $('home-tags'); const actions = $('home-actions'); const guest = $('home-guest'); const stats = $('home-stats')
  avatar.textContent = 'SW'; name.textContent = '我的详情'; meta.textContent = ''; clear(tags); clear(actions); clear(guest); clear(stats)
  tags.append(tag('访客'))
}
async function renderHome (): Promise<void> {
  const user = state.session.user
  if (!user) { renderHomeGuest(); await renderHomeRecent(); return }
  const avatar = $('home-avatar'); const name = $('home-name'); const meta = $('home-meta'); const tags = $('home-tags'); const actions = $('home-actions'); const stats = $('home-stats'); const guest = $('home-guest')
  clear(tags); clear(actions); clear(stats); clear(guest)
  avatar.textContent = initials(user.displayName || user.username)
  name.textContent = user.displayName || user.username || ''
  meta.textContent = `@${user.username} · ${user.role} · 加入于 ${user.createdAt ? new Date(user.createdAt).toLocaleDateString() : '未知'}`
  tags.append(tag(user.role === 'OWNER' ? '主人' : '成员', 'primary'), tag(String(state.world?.visibility || 'PUBLIC')))
  if (state.world?.features?.points) tags.append(tag('灵晶'))
  if (state.world?.features?.rss) tags.append(tag('RSS'))
  actions.append(h('button', { class: 'secondary', type: 'button', onclick: () => showPage('profile') }, '编辑资料'), h('button', { class: 'secondary', type: 'button', onclick: () => showPage('account') }, '账号设置'))
  if (user.role === 'OWNER') actions.append(h('a', { class: 'button secondary', href: '/admin' }, '管理后台'))
  const results = await Promise.allSettled([
    api('/api/contents'),
    api('/api/relations/following'),
    api('/api/relations/friends'),
    state.world?.features?.points ? api('/api/points/account') : Promise.resolve(null),
    user.role === 'OWNER' ? api('/api/footprints') : Promise.resolve(null),
  ])
  const contents = results[0].status === 'fulfilled' ? results[0].value.list.length : null
  const following = results[1].status === 'fulfilled' ? results[1].value.list.length : null
  const friends = results[2].status === 'fulfilled' ? results[2].value.list.length : null
  const points = results[3].status === 'fulfilled' && results[3].value ? results[3].value.balance : null
  const footprints = results[4].status === 'fulfilled' && results[4].value ? results[4].value.list.length : null
  stats.append(statBlock('内容', contents ?? '—'), statBlock('关注', following ?? '—'), statBlock('好友', friends ?? '—'), statBlock('灵晶', points ?? '—'), statBlock('足迹', footprints ?? '—'))
  await renderHomeRecent()
  await renderHomeAccounts(user)
}
async function renderHomeRecent (): Promise<void> {
  const target = $('home-recent'); clear(target)
  try {
    const { list } = await api('/api/contents')
    if (!list.length) { target.append(h('div', { class: 'sw-empty-state' }, h('p', {}, '还没有内容'))); return }
    for (const item of list.slice(0, 6)) target.append(card(item.title, String(item.body || '').slice(0, 120), () => { showPage('blog'); openContent(item.id) }))
  } catch (error) { target.append(muted(errorMessage(error))) }
}
async function renderHomeAccounts (user: SessionUser): Promise<void> {
  const target = $('home-accounts'); clear(target)
  try {
    const { list } = await api(`/api/accounts?userId=${encodeURIComponent(user.id || '')}`)
    if (!list.length) { target.append(h('p', { class: 'muted' }, '还没有资料卡条目'), h('button', { class: 'secondary', type: 'button', onclick: () => showPage('profile') }, '去添加')); return }
    const chips = h('div', { class: 'sw-chips' })
    for (const row of list) chips.append(tag(`${row.label || row.kind}：${row.value}`))
    target.append(chips)
  } catch (error) { target.append(muted(errorMessage(error))) }
}


async function loadContents (): Promise<void> {
  const target = $('contents'); clear(target)
  const { list } = await api('/api/contents')
  if (!list.length) target.append(muted('暂无内容'))
  for (const item of list) target.append(card(item.title, String(item.body || '').slice(0, 160), () => openContent(item.id)))
}
async function openContent (id: string): Promise<void> {
  showPage('blog')
  const detail = $('content-detail'); clear(detail)
  try {
    const content = await api(`/api/contents/${encodeURIComponent(id)}`)
    if (content.locked) {
      const price = Number(content.readPrice) || 0
      const buy = h('button', { type: 'button', onclick: async () => {
        if (!state.session.user) { show('请先登录'); return }
        try { await post(`/api/contents/${encodeURIComponent(id)}/unlock`); show('已解锁，可阅读'); await openContent(id); await loadPoints() } catch (error) { show(errorMessage(error)) }
      } }, state.session.user ? `解锁阅读（${price} 灵晶）` : '登录后解锁阅读')
      detail.append(h('article', { class: 'card wide' }, h('h3', {}, content.title), h('p', { class: 'body muted' }, String(content.body || '') + '…'), h('p', {}, `全文需 ${price} 灵晶解锁，解锁费归内容作者。`), buy))
      return
    }
    detail.append(h('article', { class: 'card wide' }, h('h3', {}, content.title), h('p', { class: 'body' }, String(content.body || ''))))
    const { list } = await api(`/api/contents/${encodeURIComponent(id)}/comments`)
    const comments = h('div', { class: 'comments' })
    comments.append(h('h4', {}, `评论 (${list.length})`))
    for (const comment of list) comments.append(h('p', {}, `${comment.authorName}：${comment.body}${comment.masked ? '（已过滤）' : ''}`))
    if (state.session.user) {
      const form = h('form', {}, h('input', { name: 'body', placeholder: '写评论…', required: 'required', maxlength: '4000' }), h('button', { type: 'submit' }, '发表')) as HTMLFormElement
      form.onsubmit = async (event) => { event.preventDefault(); const data = Object.fromEntries(new FormData(form)); try { await post(`/api/contents/${encodeURIComponent(id)}/comments`, data); await openContent(id) } catch (error) { show(errorMessage(error)) } }
      comments.append(form)
    } else comments.append(muted('登录后可评论。'))
    detail.append(comments)
  } catch (error) { show(errorMessage(error)) }
}

async function loadGallery (): Promise<void> {
  const target = $('gallery-list'); clear(target)
  const { list } = await api('/api/gallery')
  if (!list.length) target.append(muted('暂无相册或视频'))
  for (const item of list) target.append(card(item.title, item.kind, () => openContent(item.id)))
}
interface LiveStatus {
  active?: boolean
  message?: string
  chatRoomName?: string
  whipActive?: boolean
  supported?: boolean
  iceServers?: RTCIceServer[]
  sessionId?: string | null
}
async function loadLive (): Promise<void> {
  const status = $('live-status'); const video = $('live-video') as HTMLVideoElement
  let live: LiveStatus
  try { live = await api('/api/live') as LiveStatus } catch (error) { status.textContent = errorMessage(error); return }
  if (!live.active) { status.textContent = live.message || '当前没有直播'; return }
  status.textContent = `直播进行中${live.chatRoomName ? ` · 聊天室：${live.chatRoomName}` : ''}`
  if (live.whipActive) return watchWhip(status, video, live)
  if (!live.supported || typeof RTCPeerConnection !== 'function') { status.textContent += ' · 当前宿主未接入可观看的媒体信令'; return }
  if (state.livePc) return
  const peerId = `viewer:${Math.random().toString(36).slice(2)}`
  const pc = new RTCPeerConnection({ iceServers: live.iceServers || [] })
  state.livePc = pc
  pc.addTransceiver('audio', { direction: 'recvonly' }); pc.addTransceiver('video', { direction: 'recvonly' })
  pc.ontrack = (event) => { video.srcObject = event.streams[0] ?? null; video.hidden = false }
  pc.onicecandidate = (event) => { if (event.candidate) post('/api/live/signals', { kind: 'ice', candidate: event.candidate, peerId, sessionId: live.sessionId || null }).catch(() => {}) }
  const seen = new Set<string>()
  const poll = async () => {
    try {
      const data = await api(`/api/live/signals?peerId=${encodeURIComponent(peerId)}`)
      const list = Array.isArray(data) ? data : data.list || []
      for (const message of list) {
        const id = message.id || JSON.stringify(message)
        if (seen.has(id)) continue
        seen.add(id)
        if (message.kind === 'offer' && message.offer) {
          await pc.setRemoteDescription(message.offer)
          const answer = await pc.createAnswer(); await pc.setLocalDescription(answer)
          await post('/api/live/signals', { kind: 'answer', answer: pc.localDescription, peerId, sessionId: live.sessionId || null })
        } else if (message.kind === 'ice' && message.candidate) await pc.addIceCandidate(message.candidate).catch(() => {})
      }
    } catch (error) { status.textContent = `直播信令失败：${errorMessage(error)}`; if (state.liveTimer) clearInterval(state.liveTimer); state.liveTimer = null }
  }
  state.liveTimer = setInterval(poll, 2000); poll()
}

// Viewer side of an OBS (WHIP) stream. The local host forwards the encoder's
// media, so this browser offers to receive and gets an SDP answer back.
async function watchWhip (status: HTMLElement, video: HTMLVideoElement, live: LiveStatus): Promise<void> {
  if (state.livePc || typeof RTCPeerConnection !== 'function') return
  const peerId = `viewer:${Math.random().toString(36).slice(2)}`
  const pc = new RTCPeerConnection({ iceServers: live.iceServers || [] })
  state.livePc = pc
  pc.addTransceiver('audio', { direction: 'recvonly' }); pc.addTransceiver('video', { direction: 'recvonly' })
  pc.ontrack = (event) => { video.srcObject = event.streams[0] || new MediaStream([event.track]); video.hidden = false }
  pc.onicecandidate = (event) => { if (event.candidate) post('/api/live/whip/candidate', { peerId, candidate: event.candidate }).catch(() => {}) }
  try {
    const offer = await pc.createOffer(); await pc.setLocalDescription(offer)
    const joined = await post('/api/live/whip/join', { peerId, offer: pc.localDescription })
    await pc.setRemoteDescription({ type: 'answer', sdp: joined.answer })
    status.textContent += ` · 已连接 OBS 推流（${joined.tracks || 0} 路媒体）`
  } catch (error) {
    status.textContent += ` · 直播连接失败：${errorMessage(error)}`
    pc.close(); state.livePc = null
  }
}
async function loadFiles (): Promise<void> {
  const target = $('file-list'); clear(target)
  const { list } = await api('/api/files')
  if (!list.length) target.append(muted('暂无文件'))
  for (const file of list) {
    const price = Number(file.downloadPrice) || 0
    const locked = price > 0 && file.unlocked === false
    const row = h('div', { class: 'row' }, h('span', {}, `${String(file.mime)} · ${String(file.size)} B${price > 0 ? ` · ${price} 灵晶` : ''}`))
    if (locked) {
      row.append(h('button', { type: 'button', onclick: async () => { try { await post(`/api/files/${encodeURIComponent(file.id)}/unlock`); show('已解锁，可下载'); await loadFiles(); await loadPoints() } catch (error) { show(errorMessage(error)) } } }, `解锁下载（${price} 灵晶）`))
    } else {
      row.append(h('a', { class: 'button secondary', href: `/api/files/${encodeURIComponent(file.id)}?download=1` }, '下载'))
    }
    target.append(h('div', { class: 'card' }, row))
  }
}

async function loadMystery (): Promise<void> {
  const target = $('mystery-view'); clear(target)
  const { mystery } = await api('/api/mysteries')
  state.mystery = mystery
  if (!mystery) { target.append(muted('主人尚未创建秘境。')); return }
  target.append(h('h3', {}, mystery.name), h('p', {}, mystery.summary || ''), muted(`状态：${mystery.status} · 可见性：${mystery.visibility}`))
  if (!state.session.user) { target.append(muted('登录后可加入秘境、发帖和报名活动。')); return }
  if (!mystery.joined) {
    target.append(h('button', { type: 'button', onclick: async () => { try { await post(`/api/mysteries/${encodeURIComponent(mystery.id)}/join`); await loadMystery() } catch (error) { show(errorMessage(error)) } } }, '加入秘境'))
    return
  }
  const { list: groups } = await api(`/api/mysteries/${encodeURIComponent(mystery.id)}/groups`)
  if (!groups.length) { target.append(muted('暂无小组。')); return }
  const selector = h('select', {}, groups.map((group: { id: string; name: string }) => h('option', { value: group.id }, group.name))) as HTMLSelectElement
  selector.value = String(state.group || groups[0].id)
  selector.onchange = () => { state.group = selector.value; void loadPosts() }
  target.append(h('h4', {}, '小组'), selector)
  const posts = h('div', { id: 'mystery-posts' }); target.append(posts)
  state.group = selector.value
  await loadPosts()
  const postForm = h('form', {}, h('input', { name: 'title', placeholder: '标题', maxlength: '200' }), h('textarea', { name: 'body', rows: '3', placeholder: '帖子正文', required: 'required' }), h('button', { type: 'submit' }, '发帖')) as HTMLFormElement
  postForm.onsubmit = async (event) => { event.preventDefault(); try { await post(`/api/mysteries/${encodeURIComponent(mystery.id)}/groups/${encodeURIComponent(String(state.group))}/posts`, Object.fromEntries(new FormData(postForm))); await loadPosts() } catch (error) { show(errorMessage(error)) } }
  target.append(postForm)
  const { list: activities } = await api(`/api/mysteries/${encodeURIComponent(mystery.id)}/activities`)
  const box = h('div', {}, h('h4', {}, '活动'))
  for (const activity of activities) {
    const row = h('div', { class: 'row' }, h('span', {}, `${String(activity.title)} · ${String(activity.status)}`), h('button', { type: 'button', onclick: async () => { try { await post(`/api/mysteries/${encodeURIComponent(mystery.id)}/activities/${encodeURIComponent(activity.id)}/signup`); show('已报名') } catch (error) { show(errorMessage(error)) } } }, '报名'))
    box.append(row)
  }
  target.append(box)
}
async function loadPosts (): Promise<void> {
  const box = $('mystery-posts'); if (!box || !state.mystery || !state.group) return
  clear(box)
  try {
    const mysteryId = (state.mystery as { id?: string } | null)?.id || ''
    const { list } = await api(`/api/mysteries/${encodeURIComponent(mysteryId)}/groups/${encodeURIComponent(String(state.group))}/posts`)
    if (!list.length) box.append(muted('暂无帖子'))
    for (const item of list) box.append(h('article', { class: 'card wide' }, h('strong', {}, item.title || '无标题'), h('p', {}, item.body), muted(`${String(item.authorName)}`)))
  } catch (error) { box.append(muted(errorMessage(error))) }
}

async function loadRooms (): Promise<void> {
  const target = $('room-list'); clear(target)
  const { list } = await api('/api/chat/rooms')
  if (!list.length) { target.append(muted('暂无聊天室')); return }
  for (const room of list) {
    target.append(h('button', { class: state.room === room.id ? 'room active' : 'room', type: 'button', onclick: () => selectRoom(room) }, `${String(room.name)}${room.visibility === 'PUBLIC_READ' ? ' · 只读' : ''}`))
  }
}
interface ChatRoom { id: string; name?: string; visibility?: string }
async function selectRoom (room: ChatRoom): Promise<void> {
  state.room = room.id
  $('message-form').hidden = !state.session.user
  $('chat-status').textContent = `${String(room.name)} · ${String(room.visibility)}`
  await loadRooms(); await loadMessages()
  if (state.poll) clearInterval(state.poll as ReturnType<typeof setInterval>); state.poll = setInterval(loadMessages, 5000)
}
async function loadMessages (): Promise<void> {
  if (!state.room) return
  const target = $('messages')
  try {
    const { list } = await api(`/api/chat/rooms/${encodeURIComponent(String(state.room))}/messages`)
    clear(target)
    if (!list.length) target.append(muted('暂无消息'))
    for (const message of list) target.append(h('p', {}, h('strong', {}, `${String(message.authorName)}：`), message.body))
    target.scrollTop = target.scrollHeight
  } catch (error) { $('chat-status').textContent = errorMessage(error) }
}

interface DirectThread { id: string; otherName?: string; lastMessage?: unknown }
async function loadDirect (): Promise<void> {
  const targets = $('direct-targets'); const list = $('direct-list'); clear(targets); clear(list)
  if (!state.session.user) { $('direct-message-form').hidden = true; targets.append(muted('登录后可 1v1 私聊。')); return }
  const people = new Map<string, SessionUser>()
  for (const route of ['/api/relations/friends', '/api/relations/following']) {
    try {
      const data = await api(route)
      for (const user of data.list as SessionUser[]) if (user.id !== state.session.user.id) people.set(user.id as string, user)
    } catch {}
  }
  if (!people.size) targets.append(muted('暂无可私聊的联系人，先关注或添加好友。'))
  for (const user of people.values()) targets.append(h('button', { class: 'secondary', type: 'button', onclick: () => openDirect(user.id as string) }, `私聊 ${user.displayName || user.username}`))
  const threads = await api('/api/chat/direct')
  if (!threads.list.length) list.append(muted('暂无 1v1 会话'))
  for (const thread of threads.list as DirectThread[]) list.append(h('button', { class: state.direct === thread.id ? 'room active' : 'room', type: 'button', onclick: () => selectDirect(thread.id) }, `${String(thread.otherName)}${thread.lastMessage ? ` · ${String(thread.lastMessage).slice(0, 20)}` : ''}`))
}
async function openDirect (userId: string): Promise<void> {
  try { const thread = await post('/api/chat/direct/open', { userId }); await loadDirect(); await selectDirect(thread.id) } catch (error) { show(errorMessage(error)) }
}
async function selectDirect (threadId: string): Promise<void> {
  state.direct = threadId
  $('direct-message-form').hidden = !state.session.user
  if (state.directPoll) clearInterval(state.directPoll as ReturnType<typeof setInterval>)
  state.directPoll = setInterval(loadDirectMessages, 5000)
  await loadDirectMessages()
}
async function loadDirectMessages (): Promise<void> {
  if (!state.direct) return
  try {
    const { list } = await api(`/api/chat/direct/${encodeURIComponent(String(state.direct))}/messages`)
    const target = $('direct-messages'); clear(target)
    if (!list.length) target.append(muted('暂无消息'))
    for (const message of list) target.append(h('p', {}, h('strong', {}, `${String(message.authorName)}：`), message.body))
    $('direct-status').textContent = '私聊消息只保存在本机 SQLite'
    target.scrollTop = target.scrollHeight
  } catch (error) { $('direct-status').textContent = errorMessage(error) }
}
async function loadPoints (): Promise<void> {
  if (!state.session.user) { $('points-balance').textContent = '登录后查看灵晶'; clear($('points-actions')); clear($('points-purchases')); return }
  if (!state.world?.features?.points) { $('points-balance').textContent = '主人尚未开启灵晶'; clear($('points-actions')); return }
  try {
    const account = await api('/api/points/account')
    $('points-balance').textContent = `${account.balance} ${crystalName()} · 累计获得 ${account.lifetimeEarned} · 累计消耗 ${account.lifetimeSpent}`
    const actions = $('points-actions'); clear(actions)
    actions.append(h('button', { type: 'button', onclick: async () => { try { await post('/api/points/checkin'); await loadPoints() } catch (error) { show(errorMessage(error)) } } }, '每日签到'))
    const visibility = h('button', { class: 'secondary', type: 'button', onclick: async () => { try { await api('/api/points/account', { method: 'PATCH', body: JSON.stringify({ leaderboardVisible: !account.leaderboardVisible }) }); await loadPoints() } catch (error) { show(errorMessage(error)) } } }, account.leaderboardVisible ? '隐藏排行榜' : '展示排行榜')
    actions.append(visibility)
    const { list: ledger } = await api('/api/points/ledger')
    const ledgerBox = $('points-ledger'); clear(ledgerBox); ledgerBox.append(h('h4', {}, '流水'))
    for (const row of ledger) ledgerBox.append(h('p', {}, `${new Date(row.createdAt).toLocaleString()} · ${String(row.reason)} · ${row.delta > 0 ? '+' : ''}${row.delta} → ${row.balanceAfter}`))
    const { list: rewards } = await api('/api/points/rewards')
    const rewardBox = $('points-rewards'); clear(rewardBox); rewardBox.append(h('h4', {}, '兑换'))
    for (const reward of rewards) {
      const button = h('button', { type: 'button', onclick: async () => { try { await post(`/api/points/rewards/${encodeURIComponent(reward.id)}/redeem`, { idempotencyKey: `web:${String(state.session.user?.id)}:${reward.id}:${Date.now()}` }); await loadPoints() } catch (error) { show(errorMessage(error)) } } }, '兑换')
      rewardBox.append(h('div', { class: 'row' }, h('span', {}, `${reward.name} · ${reward.cost} 灵晶${reward.stock >= 0 ? ` · 库存 ${reward.stock}` : ''}`), button))
    }
    const { list: packages } = await api('/api/points/packages')
    const packageBox = $('points-packages'); clear(packageBox)
    if (packages.length) packageBox.append(h('h4', {}, `购买${crystalName()}`), muted('购买的灵晶仅限本世界使用，不能带到其他世界。'))
    for (const pack of packages) {
      const button = h('button', { type: 'button', onclick: async () => { try { const order = await post('/api/points/purchase', { packageId: pack.id }); showOrder(order) } catch (error) { show(errorMessage(error)) } } }, `购买 ¥${pack.price}`)
      packageBox.append(h('div', { class: 'row' }, h('span', {}, `${pack.name} · ${pack.points + pack.bonusPoints} 灵晶`), button))
    }
    const leaderboard = await api('/api/points/leaderboard')
    const board = $('points-leaderboard'); clear(board)
    if (leaderboard.enabled && leaderboard.list.length) {
      board.append(h('h4', {}, '排行榜'))
      for (const row of leaderboard.list) board.append(h('p', {}, `#${String(row.rank)} ${String(row.displayName)} · ${String(row.balance)}`))
    }
    const purchases = await api('/api/points/purchases')
    const bought = $('points-purchases'); clear(bought)
    const rows = [...purchases.contents.map((row: { title?: string; price?: number }) => `文章：${String(row.title)} · ${String(row.price)} 灵晶`), ...purchases.files.map((row: { mime?: string; price?: number }) => `附件：${String(row.mime)} · ${String(row.price)} 灵晶`)]
    bought.append(h('h4', {}, '我的购买'))
    if (!rows.length) bought.append(muted('还没有购买记录'))
    for (const line of rows) bought.append(h('p', {}, line))
  } catch (error) { show(errorMessage(error)) }
}
function showOrder (order: { id: string; status?: string; amount?: number; qrCode?: string }): void {
  const box = $('points-packages')
  box.append(h('article', { class: 'card wide' }, h('strong', {}, `订单 ${order.status} · ¥${order.amount}`), h('p', { class: 'break' }, order.qrCode || ''), h('button', { type: 'button', onclick: async () => { try { const result = await post(`/api/points/purchase/${encodeURIComponent(order.id)}/query`); show(result.status === 'CREDITED' ? '支付成功，灵晶已到账' : `订单状态：${result.status}`); await loadPoints() } catch (error) { show(errorMessage(error)) } } }, '支付完成')))
}
const WORLD_LISTS: Record<string, [string, string]> = { world: ['世界', '/api/worlds/list'], blog: ['博客', '/api/blogs/list'], album: ['相册', '/api/albums/list'], live: ['直播', '/api/live/list'], chat: ['聊天室', '/api/chat-rooms/list'] }
async function loadWorlds (): Promise<void> {
  const tabs = $('world-tabs'); clear(tabs)
  for (const [kind, [label]] of Object.entries(WORLD_LISTS)) tabs.append(h('button', { class: 'secondary', type: 'button', onclick: () => loadWorldList(kind) }, label))
  await loadWorldList('world')
}
async function loadWorldList (kind: string): Promise<void> {
  const target = $('world-list'); clear(target)
  const [, route] = WORLD_LISTS[kind] as [string, string]
  try {
    const { list } = await api(route)
    if (!list.length) { target.append(muted('暂无索引，或主人尚未把其他世界加入展示 allowlist。')); return }
    for (const item of list) {
      const title = item.title || item.name || item.postId || item.albumId || item.liveId || item.roomId || item.worldId
      const detail = [item.status || item.openStatus, item.worldId ? `世界 ${String(item.worldId).slice(0, 8)}…` : '', Number.isFinite(item.onlineCount) ? `${item.onlineCount} 人在线` : '', item.region || ''].filter(Boolean).join(' · ')
      const node = h('article', { class: 'card wide' }, h('strong', {}, title), muted(detail))
      if (item.endpoint) node.append(h('a', { href: item.endpoint, target: '_blank', rel: 'noopener noreferrer' }, '进入主人本地'))
      target.append(node)
    }
  } catch (error) { target.append(muted(errorMessage(error))) }
}
async function searchWorlds (event: SubmitEvent): Promise<void> {
  event.preventDefault()
  showPage('worlds')
  const target = $('world-search-results'); clear(target)
  const data = Object.fromEntries(new FormData(event.target as HTMLFormElement))
  try {
    const result = await post('/api/bot/search', { q: data.q, limit: 20 })
    if (!result.list.length) { target.append(muted('没有命中公开索引。')); return }
    for (const item of result.list) {
      const node = h('article', { class: 'card wide' }, h('strong', {}, item.title || item.docId), h('p', {}, item.summary || ''), muted(`${item.kind} · ${item.worldName || item.worldId}`))
      if (item.entryUrl) node.append(h('a', { href: item.entryUrl, target: '_blank', rel: 'noopener noreferrer' }, '打开'))
      target.append(node)
    }
    if (result.truncated) target.append(muted('结果已截断，仅显示 topK。'))
  } catch (error) { target.append(muted(errorMessage(error))) }
}

interface RssFeed { id?: string; type: string; title?: string; url?: string }
async function loadRss (): Promise<void> {
  const feeds = $('rss-feeds'); clear(feeds)
  const data = await api('/api/rss/feeds')
  if (!data.enabled) { feeds.append(muted('主人尚未开启 RSS 发布。')); return }
  for (const feed of data.list as RssFeed[]) {
    feeds.append(h('button', { class: 'secondary', type: 'button', onclick: () => loadRssItems(feed) }, feed.title || ''))
    if (data.publicEnabled && feed.url) feeds.append(h('a', { href: feed.url, target: '_blank', rel: 'noopener noreferrer' }, '订阅'))
  }
  if (!state.session.user) { $('rss-items').replaceChildren(muted('登录后可阅读本世界 Feed。')); return }
  await loadRssItems({ type: 'WORLD' })
}
async function loadRssItems (feed: RssFeed): Promise<void> {
  const target = $('rss-items'); clear(target)
  try {
    const id = feed.id ? `&id=${encodeURIComponent(feed.id)}` : ''
    const { list } = await api(`/api/rss/items?feed=${encodeURIComponent(feed.type)}${id}`)
    if (!list.length) { target.append(muted('暂无条目')); return }
    for (const item of list) {
      const mark = h('button', { class: 'secondary', type: 'button', onclick: async () => { try { await post('/api/rss/read', { feed: feed.type, id: feed.id || null, itemId: item.id, read: !item.readAt }); await loadRssItems(feed) } catch (error) { show(errorMessage(error)) } } }, item.readAt ? '标为未读' : '标为已读')
      target.append(h('article', { class: 'card wide' }, h('strong', {}, item.title || '无标题'), h('p', {}, item.summary || ''), muted(`${item.kind} · ${new Date(item.updatedAt).toLocaleString()}${item.readAt ? ' · 已读' : ''}`), mark))
    }
  } catch (error) { target.append(muted(errorMessage(error))) }
}
async function loadProfile (): Promise<void> {
  if (!state.session.user) { $('profile-list').replaceChildren(muted('登录后可管理资料卡。')); $('profile-form').hidden = true; return }
  $('profile-form').hidden = false
  const { list } = await api(`/api/accounts?userId=${encodeURIComponent(state.session.user.id || '')}`)
  const target = $('profile-list'); clear(target)
  if (!list.length) target.append(muted('暂无资料卡条目'))
  for (const row of list) {
    target.append(h('div', { class: 'row' }, h('span', {}, `${row.label || row.kind}：${row.value} · ${row.visibility}`), h('button', { class: 'secondary', type: 'button', onclick: async () => { try { await del(`/api/accounts/${encodeURIComponent(row.id)}`); await loadProfile() } catch (error) { show(errorMessage(error)) } } }, '删除')))
  }
}
async function loadFootprints (): Promise<void> {
  const target = $('footprint-view'); clear(target)
  if (state.world?.features?.footprints === false) { $('footprint-form').hidden = true; target.append(muted('主人未开启足迹。')); return }
  if (!state.session.user) { $('footprint-form').hidden = true; target.append(muted('登录后可留下足迹。')); return }
  if (state.session.user.role === 'OWNER') {
    $('footprint-form').hidden = true
    const { list } = await api('/api/footprints')
    if (!list.length) target.append(muted('暂无足迹'))
    for (const row of list) target.append(h('p', {}, `${row.visitorName} · ${row.dayKey} · ${row.message || '（无留言）'} · ${row.status}`))
    return
  }
  $('footprint-form').hidden = false
  target.append(muted('每天可以留下一条足迹。'))
}

const PET_META: Record<string, string> = {
  IDLE: '空闲', BUSY: '忙', WAITING: '等你点头', HUNGRY: '饿了', CLAWED: '收爪', OFF: '未叫醒',
}
const PET_RISK_LABEL: Record<string, string> = { R0: '免确认', R1: '首问一次', R2: '逐次确认', R3: '必须逐次' }

interface PetMessage { role?: string; body?: string; card?: { kind?: string; code?: string } }
function petBubble (message: PetMessage): HTMLElement {
  const role = message.role === 'USER' ? 'user' : message.role === 'ASSISTANT' ? 'pet' : 'note'
  const body = message.body || (message.role === 'ASSISTANT' ? '…' : '')
  const node = h('div', { class: `pet-bubble pet-${role}` }, h('p', {}, body || '（无内容）'))
  if (message.card?.kind === 'quota') node.append(h('small', { class: 'muted' }, `口粮不足：${message.card.code || ''}`))
  return node
}
function petEventFeed (message: PetMessage & { id: string }): void {
  const target = $('pet-messages')
  if (!target) return
  let node = target.querySelector<HTMLElement>(`[data-message="${message.id}"]`)
  if (!node) {
    node = petBubble(message)
    node.dataset.message = message.id
    target.append(node)
  } else {
    node.replaceWith(petBubble(message))
    node = target.querySelector<HTMLElement>(`[data-message="${message.id}"]`)
  }
  target.scrollTop = target.scrollHeight
}

interface PetApproval { id: string; tool: string; risk: string; lane: string; summary: string; disclosure?: string; grantable?: boolean }
function renderPetApprovals (list: PetApproval[] = []): void {
  const target = $('pet-approvals'); clear(target)
  for (const approval of list) {
    const box = h('section', { class: 'sw-card pet-approval' },
      h('div', { class: 'sw-card-head' }, h('h2', {}, `${approval.tool} · ${PET_RISK_LABEL[approval.risk] || approval.risk}`), h('span', { class: 'muted' }, approval.lane)),
      h('p', {}, approval.summary),
      approval.disclosure ? h('pre', { class: 'pet-disclosure' }, approval.disclosure) : null,
      h('div', { class: 'sw-row' },
        h('button', { type: 'button', onclick: () => decidePet(approval.id, 'APPROVE') }, approval.risk === 'R3' ? '只批这一次' : '同意'),
        approval.grantable ? h('button', { type: 'button', onclick: () => decidePet(approval.id, 'ALLOW_ALWAYS') }, '以后这类都同意') : null,
        h('button', { type: 'button', class: 'secondary', onclick: () => decidePet(approval.id, 'DENY') }, '拒绝'),
      ),
    )
    target.append(box)
  }
}

async function decidePet (id: string, decision: string): Promise<void> {
  try { await post(`/api/pet/approvals/${id}`, { decision }); const { list } = await api('/api/pet/approvals'); renderPetApprovals(list) } catch (error) { show(errorMessage(error)) }
}

interface PetCounters { pending?: number; dispatch?: number; [key: string]: unknown }
interface PetQuota { budget?: number; used?: number; [key: string]: unknown }
interface PetCapabilities { chat?: boolean; computerUse?: boolean; [key: string]: unknown }
interface PetStatus {
  state: string
  defaultPersona?: { name?: string }
  quota: PetQuota
  counters: PetCounters
  capabilities: PetCapabilities
  killSwitch?: boolean
  [key: string]: unknown
}
function renderPetStatus (status: PetStatus): void {
  state.pet.status = status
  const target = $('pet-status'); clear(target)
  const home = $('home-pet'); if (home) clear(home)
  const card = h('div', { class: 'pet-head' },
    h('div', { class: 'pet-face', 'aria-hidden': 'true' }, '●'),
    h('div', {},
      h('h2', {}, status.defaultPersona ? status.defaultPersona.name : '灵宠'),
      h('p', { class: 'muted' }, `状态：${PET_META[status.state] || status.state} · 口粮 ${status.quota.budget ? `${status.quota.used}/${status.quota.budget}` : '不限'}`),
    ),
  )
  target.append(card)
  if (status.state === 'OFF') {
    const canWake = state.session.user?.role === 'OWNER'
    target.append(muted(canWake ? '灵宠还没被叫醒。叫醒后它天生就会做很多事，但每次动手都要你点头。' : '主人还没叫醒灵宠。'))
    if (canWake) target.append(h('button', { type: 'button', onclick: wakePet }, '叫醒它'))
    if (home) home.append(muted('灵宠还没被叫醒'))
    return
  }
  const chips = h('div', { class: 'sw-chips' })
  chips.append(h('span', { class: 'sw-chip' }, `待审 ${String(status.counters.pending)}`))
  chips.append(h('span', { class: 'sw-chip' }, `天影 ${String(status.counters.dispatch)}`))
  chips.append(h('span', { class: 'sw-chip' }, `能力：聊天 ${status.capabilities.chat ? '✓' : '✗'} · 看电脑 ${status.capabilities.computerUse ? '✓' : '✗'}`))
  if (status.killSwitch) chips.append(h('span', { class: 'sw-chip' }, '收爪中'))
  target.append(chips)
  $('pet-quota').textContent = status.quota.budget ? `口粮 ${status.quota.used}/${status.quota.budget}` : '口粮不限'
  const float = $('pet-float') as HTMLElement | null
  if (float) { float.hidden = status.state === 'OFF'; float.dataset.state = status.state; float.title = `灵宠 · ${PET_META[status.state] || status.state}` }
  if (home) {
    home.append(h('p', {}, `${status.defaultPersona?.name || '灵宠'} · ${PET_META[status.state] || status.state}`))
    home.append(muted(status.capabilities.chat ? '点「进入」和它说话。' : '模型网关未接入，先去客户端配置模型。'))
  }
}

async function wakePet (): Promise<void> {
  try {
    await post('/api/admin/pet/settings', { enabled: true })
    let personas = (await api('/api/pet/personas')).list
    if (!personas.length) await post('/api/admin/pet/personas', { name: '小灵', role: 'COMPANION' })
    await loadPet({ born: true })
    show('灵宠醒了')
  } catch (error) { show(errorMessage(error)) }
}

async function loadPet (options: { born?: boolean } = {}): Promise<void> {
  let status: PetStatus
  try { status = await api('/api/pet/status') as PetStatus } catch (error) {
    const reason = errorMessage(error)
    const home = $('home-pet'); if (home) { clear(home); home.append(muted(reason.includes('PET_DISABLED') ? '灵宠还没被叫醒' : reason)) }
    const target = $('pet-status'); if (target) { clear(target); target.append(muted(reason.includes('PET_DISABLED') ? '灵宠还没被叫醒' : reason)) }
    return
  }
  renderPetStatus(status)
  if (options.born) { const card = $('pet-status-card'); if (card) { card.classList.remove('pet-born'); void card.offsetWidth; card.classList.add('pet-born') } }
  if (status.state === 'OFF' || !state.session.user) { $('pet-chat').hidden = true; renderPetApprovals([]); return }
  try {
    let personas = (await api('/api/pet/personas')).list
    if (!personas.length && state.session.user.role === 'OWNER') { await post('/api/admin/pet/personas', { name: '小灵' }); personas = (await api('/api/pet/personas')).list }
    const thread = await post('/api/pet/threads', { personaId: personas[0]?.id })
    state.pet.threadId = thread.id
    $('pet-chat').hidden = false
    const { list } = await api(`/api/pet/threads/${thread.id}/messages`)
    clear($('pet-messages'))
    for (const message of list) petEventFeed(message)
    const approvals = await api('/api/pet/approvals')
    renderPetApprovals(approvals.list)
    connectPetStream(thread.id)
    if (!status.capabilities.chat) $('pet-hint').textContent = '宿主模型网关未接入：先在客户端配置模型，它才能回话。'
    else $('pet-hint').textContent = '它天生就能做很多事，但动电脑、对外发送、删除、花钱都要你点头。'
  } catch (error) {
    $('pet-chat').hidden = true
    $('pet-status').append(muted(errorMessage(error)))
  }
}

function connectPetStream (threadId: string): void {
  if (state.pet.es) { state.pet.es.close(); state.pet.es = null }
  const source = new EventSource(`/api/pet/threads/${threadId}/stream`)
  state.pet.es = source
  source.addEventListener('message', (event) => { try { petEventFeed(JSON.parse((event as MessageEvent).data)) } catch {} })
  source.addEventListener('approval', () => { api('/api/pet/approvals').then(({ list }) => renderPetApprovals(list)).catch(() => {}) })
  source.addEventListener('done', () => { api('/api/pet/approvals').then(({ list }) => renderPetApprovals(list)).catch(() => {}) })
  source.onerror = () => { source.close(); state.pet.es = null }
}
async function loadAi (): Promise<void> {
  const status = $('ai-status'); if (!status) return
  const models = $('ai-models'); const sessions = $('ai-sessions')
  clear(models); clear(sessions)
  const send = $('ai-send') as HTMLButtonElement; const weekly = $('ai-weekly') as HTMLButtonElement
  const user = state.session.user
  weekly.hidden = user?.role !== 'OWNER'
  const ownerCard = $('ai-owner-card')
  if (ownerCard) ownerCard.hidden = user?.role !== 'OWNER'
  if (!user) { status.textContent = '登录后可绑定 AIworkin 并使用 AI。'; send.disabled = true; return }
  if (!user.aiworkinUserId) { status.textContent = '请先在账号页绑定 AIworkin 身份。'; send.disabled = true; return }
  status.textContent = `已绑定 ${user.aiworkinDisplayName || user.aiworkinUserId}`
  send.disabled = false
  const catalog = await api('/api/ai/models').catch((error) => { status.textContent = errorMessage(error); return null })
  if (catalog?.models?.length) {
    for (const model of catalog.models.slice(0, 6)) models.append(h('span', { class: 'sw-tag' }, `${model.displayName || model.id}${model.tier ? ` · ${model.tier}` : ''}`))
  }
  const page = await api('/api/ai/sessions').catch(() => ({ list: [] }))
  if (!page.list?.length) { sessions.append(muted('还没有本地 AI 会话。')); return }
  for (const session of page.list.slice(0, 20)) {
    sessions.append(h('div', { class: 'row' },
      h('span', {}, `${session.title || '未命名会话'} · ${session.task}`),
      h('button', { class: 'secondary', type: 'button', onclick: async () => {
        try {
          const detail = await api(`/api/ai/sessions/${encodeURIComponent(String(session.id))}`)
          $('ai-result').textContent = (detail.messages as { role?: string; body?: string }[]).map(item => `${item.role === 'assistant' ? 'AI' : '我'}：${String(item.body)}`).join('\n\n')
          $('ai-usage').textContent = ''
        } catch (error) { show(errorMessage(error)) }
      } }, '查看'),
      h('button', { class: 'secondary', type: 'button', onclick: async () => {
        try { await del(`/api/ai/sessions/${encodeURIComponent(session.id)}`); await loadAi() } catch (error) { show(errorMessage(error)) }
      } }, '删除')))
  }
}

$('ai-send').onclick = async () => {
  const message = ($('ai-input') as HTMLInputElement).value.trim()
  if (!message) return
  const scopes = {
    worldPublic: ($('ai-scope-world') as HTMLInputElement).checked,
    myPosts: ($('ai-scope-posts') as HTMLInputElement).checked,
    chats: ($('ai-scope-chats') as HTMLInputElement).checked,
    rooms: ($('ai-scope-rooms') as HTMLInputElement).checked,
  }
  if ((scopes.chats || scopes.rooms) && !confirm('私聊和聊天室包含他人发言，将发送给模型服务。确认继续？')) return
  ;($('ai-send') as HTMLButtonElement).disabled = true
  $('ai-result').textContent = '生成中…'
  $('ai-usage').textContent = ''
  try {
    const result = await post('/api/ai/chat', { task: ($('ai-task') as HTMLInputElement).value, message, scopes })
    $('ai-result').textContent = result.text || '（没有返回内容）'
    $('ai-usage').textContent = `消耗 ${result.usage?.chargedAwcoin ?? 0} AWcoin · 上下文 ${result.context?.items || 0} 段 / ${result.context?.chars || 0} 字`
    ;($('ai-input') as HTMLInputElement).value = ''
    await loadAi()
  } catch (error) {
    $('ai-result').textContent = errorMessage(error)
  } finally {
    ;($('ai-send') as HTMLButtonElement).disabled = false
  }
}

$('ai-weekly').onclick = async () => {
  ;($('ai-weekly') as HTMLButtonElement).disabled = true
  $('ai-result').textContent = '正在汇总公开更新…'
  $('ai-usage').textContent = ''
  try {
    const result = await post('/api/admin/ai/weekly', { style: 'brief' })
    const issue = result.issue || {}
    $('ai-result').textContent = `${issue.title || '世界周刊'}\n\n${(issue.sections || []).map((section: { heading?: string; body?: string }) => `## ${String(section.heading)}\n${String(section.body)}`).join('\n\n')}\n\n亮点：${(issue.highlights || []).join('；')}`
    $('ai-usage').textContent = `消耗 ${result.usage?.chargedAwcoin ?? 0} AWcoin`
  } catch (error) {
    $('ai-result').textContent = errorMessage(error)
  } finally {
    ;($('ai-weekly') as HTMLButtonElement).disabled = false
  }
}
const REACTIONS: [string, string][] = [['like', '赞'], ['love', '爱'], ['haha', '笑'], ['wow', '哇'], ['sad', '难过'], ['care', '关心'], ['custom', '抱抱']]

interface WorldMeta {
  preset?: string
  template?: string
  density?: string
  width?: string
  themeSet?: string[]
  storiesEnabled?: boolean
  reactionCustom?: string
  [key: string]: unknown
}
async function loadWorldMeta (): Promise<void> {
  try {
    const data = await api('/api/world/meta')
    const meta = data.meta as WorldMeta
    state.feed.meta = meta
    const root = document.documentElement
    root.dataset.preset = meta.preset
    root.dataset.template = meta.template
    root.dataset.density = meta.density
    root.dataset.width = meta.width
    const current = localStorage.getItem('sw-theme') || 'forest'
    if (Array.isArray(meta.themeSet) && meta.themeSet.length && !meta.themeSet.includes(current)) applyTheme(meta.themeSet[0] as string)
    const bar = $('stories-bar')
    if (bar) bar.hidden = !meta.storiesEnabled
    document.title = data.name ? data.name + ' · 小世界' : document.title
    const nameEl = $('world-name'); if (nameEl && data.name) nameEl.textContent = data.name
  } catch {}
}

function feedTime (raw: number | string | undefined): string {
  const ts = Number(raw) || 0
  const diff = Date.now() - ts
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前'
  if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前'
  return new Date(ts).toLocaleDateString()
}

function reactionLabels (): [string, string][] {
  const meta = state.feed.meta as WorldMeta | null
  const custom = meta && meta.reactionCustom ? meta.reactionCustom : '抱抱'
  return REACTIONS.map(([kind, label]) => [kind, kind === 'custom' ? custom : label])
}

function renderFeedItem (item: FeedItem): HTMLElement {
  const head = h('div', { class: 'sw-feed-head' }, h('strong', {}, item.author || '主人'), h('span', { class: 'muted' }, feedTime(item.createdAt)))
  const body = h('div', { class: 'sw-feed-body' })
  if (item.type === 'share') {
    body.append(h('p', {}, item.body || '转发了一条内容'))
    body.append(h('span', { class: 'sw-feed-ref' }, '引用：' + (item.ref ? item.ref.title || '原内容' : '原内容')))
  } else {
    body.append(h('h3', {}, (item.content && item.content.title) || '（无标题）'))
    body.append(h('p', {}, (item.content && item.content.excerpt) || ''))
    if (item.content && (item.content.kind === 'gallery' || item.content.kind === 'video')) body.append(h('span', { class: 'sw-chip' }, item.content.kind === 'video' ? '视频' : '相册'))
  }
  const counts = item.counts || {}
  const actions = h('div', { class: 'sw-feed-actions' })
  if (item.type === 'post') {
    for (const [kind, label] of reactionLabels()) {
      actions.append(h('button', { type: 'button', class: item.mine && item.mine.reaction === kind ? 'active' : 'secondary', onclick: async (event) => { try { const r = await post('/api/contents/' + item.id + '/reaction', { kind: item.mine && item.mine.reaction === kind ? null : kind }); item.mine = { ...(item.mine || {}), reaction: r.mine }; item.counts = { ...(item.counts || {}), reactions: r.total }; item.reactions = r.counts; refreshFeedItem((event.target as Element).closest('.sw-feed-card'), item) } catch (error) { show(errorMessage(error)) } } }, label))
    }
  }
  actions.append(h('button', { type: 'button', class: 'secondary', onclick: async () => { const text = prompt('说点什么再转发？（可留空）') || ''; try { await post('/api/contents/' + item.id + '/share', { body: text }); show('已转发'); await loadFeed(true) } catch (error) { show(errorMessage(error)) } } }, '转发'))
  if (item.type === 'post') actions.append(h('button', { type: 'button', class: item.mine && item.mine.saved ? 'active' : 'secondary', onclick: async (event) => { try { const r = item.mine && item.mine.saved ? await del('/api/contents/' + item.id + '/save') : await post('/api/contents/' + item.id + '/save', {}); item.mine = { ...(item.mine || {}), saved: r.saved }; refreshFeedItem((event.target as Element).closest('.sw-feed-card'), item) } catch (error) { show(errorMessage(error)) } } }, item.mine && item.mine.saved ? '已收藏' : '收藏'))
  actions.append(h('button', { type: 'button', class: 'secondary', onclick: async () => { if (!confirm('隐藏这条 7 天？')) return; try { await post('/api/contents/' + item.id + '/hide', { days: 7 }); await loadFeed(true) } catch (error) { show(errorMessage(error)) } } }, '隐藏'))
  actions.append(h('button', { type: 'button', class: 'secondary', onclick: async () => { const reason = prompt('举报原因') || ''; try { await post('/api/contents/' + item.id + '/report', { reason }); show('已提交') } catch (error) { show(errorMessage(error)) } } }, '举报'))
  const card = h('article', { class: 'sw-card sw-feed-card', 'data-id': item.id, 'data-type': item.type })
  card.append(head, body, h('p', { class: 'muted sw-feed-counts' }, '回应 ' + (counts.reactions || 0) + ' · 评论 ' + (counts.comments || 0) + ' · 转发 ' + (counts.shares || 0)), actions)
  return card
}

interface FeedItemCounts { reactions?: number; comments?: number; shares?: number; [key: string]: unknown }
interface FeedContent { title?: string; excerpt?: string; kind?: string }
interface FeedItem {
  id: string
  type?: string
  author?: string
  body?: string
  createdAt?: string | number
  ref?: { title?: string } | null
  content?: FeedContent | null
  mine?: { reaction?: string | null; saved?: boolean }
  counts?: FeedItemCounts
  [key: string]: unknown
}
function refreshFeedItem (card: Element | null, item: FeedItem): void {
  if (!card) return
  const counts = card.querySelector('.sw-feed-counts')
  if (counts) counts.textContent = '回应 ' + (item.counts?.reactions || 0) + ' · 评论 ' + (item.counts?.comments || 0) + ' · 转发 ' + (item.counts?.shares || 0)
  const buttons = card.querySelectorAll('.sw-feed-actions button')
  let index = 0
  for (const [kind] of reactionLabels()) {
    const button = buttons[index++]
    if (!button) break
    button.className = item.mine && item.mine.reaction === kind ? 'active' : 'secondary'
  }
}

async function loadFeed (reset = false): Promise<void> {
  const target = $('feed-list')
  if (!target) return
  if (reset) { state.feed.items = []; state.feed.before = null; clear(target) }
  const query = state.feed.before ? '?before=' + encodeURIComponent(state.feed.before) : ''
  const data = await api('/api/feed' + query)
  for (const item of data.items) { state.feed.items.push(item); target.append(renderFeedItem(item)) }
  state.feed.before = data.nextBefore
  const more = $('feed-more'); if (more) more.hidden = !data.nextBefore
  if (!state.feed.items.length) target.append(muted('还没有动态，去发第一条吧。'))
}

async function loadStories (): Promise<void> {
  const bar = $('stories-bar')
  if (!bar || bar.hidden) return
  try {
    const { list } = await api('/api/stories')
    const target = $('story-list'); clear(target)
    for (const story of list) target.append(h('div', { class: 'sw-story' }, h('div', { class: 'sw-story-ring' }), h('span', { class: 'muted' }, story.caption || '故事')))
    await fillStoryMedia()
  } catch {}
}


async function loadReels (): Promise<void> {
  const target = $('reel-list')
  if (!target) return
  try {
    const { items } = await api('/api/reels')
    clear(target)
    if (!items.length) { target.append(muted('还没有短视频，发布视频内容后会出现在这里。')); return }
    for (const item of items) {
      const card = h('article', { class: 'sw-card sw-reel' })
      card.append(h('video', { src: '/api/files/' + encodeURIComponent(item.fileId), controls: 'controls', playsinline: 'playsinline', preload: 'metadata' }))
      card.append(h('h3', {}, item.title || '短视频'))
      card.append(h('p', { class: 'muted' }, (item.excerpt || '') + ' · ' + feedTime(item.createdAt)))
      target.append(card)
    }
  } catch (error) { show(errorMessage(error)) }
}

async function fillStoryMedia (): Promise<void> {
  const select = $('story-media') as HTMLSelectElement | null
  if (!select) return
  try {
    const { list } = await api('/api/files')
    const images = list.filter((file: { mime?: string; id: string }) => String(file.mime || '').startsWith('image/')).slice(0, 30)
    for (const file of images) select.append(new Option(String(file.id).slice(0, 8), file.id))
  } catch {}
}

$('ai-import').onclick = async () => {
  ;($('ai-import') as HTMLButtonElement).disabled = true
  $('ai-result').textContent = '正在从 AIworkin 导入文章…'
  try {
    const result = await post('/api/admin/ai/import-articles', {})
    $('ai-result').textContent = `已导入 ${result.imported || 0} 篇，跳过 ${result.skipped || 0} 篇。`
    $('ai-usage').textContent = ''
    await loadContents()
  } catch (error) {
    $('ai-result').textContent = errorMessage(error)
  } finally {
    ;($('ai-import') as HTMLButtonElement).disabled = false
  }
}
async function runAiContent (task: string): Promise<void> {
  const source = ($('ai-content-input') as HTMLTextAreaElement).value.trim()
  if (!source) { $('ai-result').textContent = '请先粘贴内容。'; return }
  const buttons = [$('ai-polish'), $('ai-summary'), $('ai-title')] as HTMLButtonElement[]
  for (const button of buttons) button.disabled = true
  $('ai-result').textContent = '处理中…'
  $('ai-usage').textContent = ''
  try {
    const result = await post('/api/admin/ai/content', { task, text: source })
    $('ai-result').textContent = result.text || '（没有返回内容）'
    $('ai-usage').textContent = `消耗 ${result.usage?.chargedAwcoin ?? 0} AWcoin`
  } catch (error) {
    $('ai-result').textContent = errorMessage(error)
  } finally {
    for (const button of buttons) button.disabled = false
  }
}
$('ai-polish').onclick = () => void runAiContent('POLISH')
$('ai-summary').onclick = () => void runAiContent('SUMMARY')
$('ai-title').onclick = () => void runAiContent('TITLE')

async function loadWorldEvents (): Promise<void> {
  const status = $('world-events-status'); const list = $('world-events-list')
  if (!status || !list) return
  clear(list)
  if (!state.session.user) { status.textContent = '登录后查看世界动态。'; return }
  try {
    const sync = await post('/api/world-events/sync', {})
    status.textContent = `新增 ${sync.added || 0} 条`
  } catch (error) {
    status.textContent = errorMessage(error)
  }
  const data = await api('/api/world-events').catch(() => ({ list: [], unread: 0 }))
  if (!data.list?.length) { list.append(muted('暂无世界动态。')); return }
  for (const event of data.list.slice(0, 50)) {
    list.append(h('div', { class: 'row' },
      h('span', {}, `${event.read ? '' : '● '}${event.title}${event.summary ? ` · ${event.summary}` : ''}`),
      h('button', { class: 'secondary', type: 'button', onclick: async () => {
        if (event.url) window.open(event.url, '_blank', 'noopener')
        await post(`/api/world-events/${encodeURIComponent(event.id)}/read`, {})
        await loadWorldEvents()
      } }, event.read ? '打开' : '查看')))
  }
}
$('world-events-sync').onclick = () => void loadWorldEvents()
interface JointEvent { id: string; title?: string; startAt?: string | number; joined?: boolean; [key: string]: unknown }
async function loadJointEvents (): Promise<void> {
  const status = $('joint-status'); const list = $('joint-list')
  if (!status || !list) return
  const user = state.session.user
  $('joint-owner-card').hidden = user?.role !== 'OWNER'
  $('joint-verify-card').hidden = user?.role !== 'OWNER'
  clear(list)
  if (!user) { status.textContent = '登录后查看联合活动。'; return }
  try {
    const sync = await post('/api/joint-events/sync', {})
    status.textContent = `已同步 ${sync.count || 0} 个活动`
  } catch (error) {
    status.textContent = errorMessage(error)
  }
  const data = await api('/api/joint-events')
  if (!data.list?.length) { list.append(muted('暂无联合活动。')); return }
  for (const event of data.list as JointEvent[]) {
    const start = new Date(event.startAt as string).toLocaleString()
    const row = h('div', { class: 'row' }, h('span', {}, `${String(event.title)} · ${start}${event.joined ? ' · 已报名' : ''}`))
    if (event.joined) {
      row.append(h('button', { class: 'secondary', type: 'button', onclick: async () => {
        try {
          const ticket = await api(`/api/joint-events/${encodeURIComponent(event.id)}/ticket`)
          $('joint-ticket').textContent = ticket ? JSON.stringify(ticket, null, 2) : '票据不存在'
        } catch (error) { show(errorMessage(error)) }
      } }, '查看票据'))
    } else {
      row.append(h('button', { type: 'button', onclick: async () => {
        try {
          const ticket = await post(`/api/joint-events/${encodeURIComponent(event.id)}/join`, {})
          $('joint-ticket').textContent = JSON.stringify(ticket, null, 2)
          await loadJointEvents()
        } catch (error) { show(errorMessage(error)) }
      } }, '报名'))
    }
    list.append(row)
  }
}
$('joint-sync').onclick = () => void loadJointEvents()
$('joint-create').onclick = async () => {
  const startAt = new Date(($('joint-start') as HTMLInputElement).value).getTime()
  const endValue = ($('joint-end') as HTMLInputElement).value
  try {
    await post('/api/joint-events', {
      title: ($('joint-title') as HTMLInputElement).value.trim(),
      summary: ($('joint-summary') as HTMLInputElement).value.trim(),
      startAt,
      endAt: endValue ? new Date(endValue).getTime() : null,
      capacity: Number(($('joint-capacity') as HTMLInputElement).value) || 0,
      entryUrl: ($('joint-entry') as HTMLInputElement).value.trim() || null,
    })
    await loadJointEvents()
  } catch (error) { show(errorMessage(error)) }
}
$('joint-verify').onclick = async () => {
  try {
    const ticket = JSON.parse(($('joint-ticket-input') as HTMLInputElement).value)
    const claims = await post('/api/joint-events/tickets/verify', { ticket })
    $('joint-verify-result').textContent = JSON.stringify(claims, null, 2)
  } catch (error) {
    $('joint-verify-result').textContent = errorMessage(error)
  }
}
interface ChannelCard { id: string; title?: string; summary?: string }
interface ChannelSubscription { channelId: string; card?: { title?: string } }
interface OwnerChannel { id: string; name?: string; listed?: boolean }
async function loadPrivateChannels (): Promise<void> {
  const status = $('channel-status'); const cards = $('channel-cards'); const subs = $('channel-subscriptions'); const messages = $('channel-messages')
  if (!status || !cards) return
  const user = state.session.user
  $('channel-owner-card').hidden = user?.role !== 'OWNER'
  clear(cards); clear(subs); clear(messages)
  if (!user) { status.textContent = '登录后可发现和加入私有频道。'; return }
  try {
    const sync = await post('/api/private-channels/sync-cards', {})
    status.textContent = `已同步 ${sync.count || 0} 张频道卡`
  } catch (error) {
    status.textContent = errorMessage(error)
  }
  const data = await api('/api/private-channels')
  for (const card of (data.cards || []) as ChannelCard[]) {
    const code = h('input', { placeholder: '邀请码' }) as HTMLInputElement
    cards.append(h('div', { class: 'row' },
      h('span', {}, `${String(card.title)}${card.summary ? ` · ${card.summary}` : ''}`),
      code,
      h('button', { type: 'button', onclick: async () => {
        try {
          await post('/api/private-channels/join', { cardId: card.id, code: code.value.trim() })
          await loadPrivateChannels()
        } catch (error) { show(errorMessage(error)) }
      } }, '加入')))
  }
  if (!(data.cards || []).length) cards.append(muted('暂无可发现的频道。'))
  for (const sub of (data.subscriptions || []) as ChannelSubscription[]) {
    subs.append(h('div', { class: 'row' },
      h('span', {}, sub.card?.title || sub.channelId),
      h('button', { class: 'secondary', type: 'button', onclick: async () => {
        try {
          await post(`/api/private-channels/${encodeURIComponent(sub.channelId)}/sync`, {})
          await loadPrivateChannels()
        } catch (error) { show(errorMessage(error)) }
      } }, '同步')))
    const list = await api(`/api/private-channels/${encodeURIComponent(sub.channelId)}/messages`).catch(() => ({ list: [] }))
    for (const message of (list.list || []).slice(-50)) messages.append(h('p', {}, `${String(message.author)}：${String(message.body)}`))
  }
  if (!(data.subscriptions || []).length) subs.append(muted('还没有订阅频道。'))
  if (user.role === 'OWNER') {
    const owner = await api('/api/admin/private-channels').catch(() => ({ list: [] }))
    const box = $('channel-owner-list'); clear(box)
    for (const channel of (owner.list || []) as OwnerChannel[]) {
      box.append(h('div', { class: 'row' },
        h('span', {}, `${String(channel.name)} · ${channel.listed ? '公开可见' : '隐藏'}`),
        h('button', { class: 'secondary', type: 'button', onclick: async () => {
          try {
            const invite = await post(`/api/admin/private-channels/${encodeURIComponent(channel.id)}/invite`, {})
            show(`邀请码：${String(invite.code)}`)
          } catch (error) { show(errorMessage(error)) }
        } }, '生成邀请码'),
        h('button', { type: 'button', onclick: async () => {
          try {
            await post(`/api/admin/private-channels/${encodeURIComponent(channel.id)}/publish`, {})
            show('频道卡已发布')
          } catch (error) { show(errorMessage(error)) }
        } }, '发布频道卡')))
    }
  }
}
$('channel-cards-sync').onclick = () => void loadPrivateChannels()
$('channel-create').onclick = async () => {
  try {
    await post('/api/admin/private-channels', {
      roomId: ($('channel-room') as HTMLInputElement).value.trim(),
      name: ($('channel-name') as HTMLInputElement).value.trim(),
      summary: ($('channel-summary') as HTMLInputElement).value.trim(),
      entryUrl: ($('channel-entry') as HTMLInputElement).value.trim() || null,
    })
    await loadPrivateChannels()
  } catch (error) { show(errorMessage(error)) }
}
async function start (): Promise<void> {
  try { state.session = await api('/api/auth/session') as SessionState } catch { state.session = { user: null, csrf: null, ownerConfigured: false, locked: false } }
  renderAuth()
  try { await loadWorldMeta() } catch {}
  const unlocked = await loadWorld().catch((error) => { show(errorMessage(error)); return false })
  if (!unlocked) { renderHomeGuest(); showPage('account', false); return }
  const loaders = [
    loadContents, loadGallery, loadLive, loadFiles, loadMystery, loadRooms, loadDirect, loadWorlds,
    loadPoints, loadRss, loadProfile, loadFootprints, loadPet, loadAi, loadWorldEvents, loadJointEvents,
    loadPrivateChannels,
  ] as (() => Promise<unknown>)[]
  for (const load of loaders) {
    try { await load() } catch (error) { show(errorMessage(error)) }
  }
  await renderHome()
  showPage((location.hash || '#home').slice(1), false)
}

for (const item of document.querySelectorAll<HTMLElement>('.sw-nav-item[data-page]')) item.addEventListener('click', () => showPage(item.dataset.page as string))
document.addEventListener('click', (event) => {
  const target = (event.target as Element).closest<HTMLElement>('[data-goto]')
  if (target) showPage(target.dataset.goto as string)
})
$('feed-more').onclick = () => loadFeed().catch(error => show(errorMessage(error)))
$('story-form').onsubmit = async (event) => {
  event.preventDefault()
  const form = event.target as HTMLFormElement
  const data = Object.fromEntries(new FormData(form))
  try { await post('/api/stories', { caption: data.caption, mediaFileId: data.mediaFileId || undefined }); form.reset(); await loadStories(); show('故事已发布') } catch (error) { show(errorMessage(error)) }
}
;($('lang-select') as HTMLSelectElement).onchange = (event) => { if (window.SW_I18N) window.SW_I18N.apply((event.target as HTMLSelectElement).value) }
$('pet-form').onsubmit = async (event) => {
  event.preventDefault()
  const form = event.target as HTMLFormElement
  const input = form.elements.namedItem('body') as HTMLTextAreaElement
  const body = String(input.value || '').trim()
  if (!body || !state.pet.threadId) return
  input.value = ''
  try { await post(`/api/pet/threads/${state.pet.threadId}/messages`, { body }) } catch (error) { show(errorMessage(error)); input.value = body }
}
$('rail-toggle').onclick = () => $('sw-rail').classList.toggle('open')
window.addEventListener('hashchange', () => showPage((location.hash || '#home').slice(1), false))
$('account-toggle').onclick = () => showPage('account')
$('login-form').onsubmit = async (event) => {
  event.preventDefault()
  try { await post('/api/auth/login', Object.fromEntries(new FormData(event.target as HTMLFormElement))); location.reload() } catch (error) { show(errorMessage(error)) }
}
$('register-form').onsubmit = async (event) => {
  event.preventDefault()
  const data = Object.fromEntries(new FormData(event.target as HTMLFormElement))
  try {
    await post('/api/auth/register', data)
    await post('/api/auth/login', { username: data.username, password: data.password })
    location.reload()
  } catch (error) { show(errorMessage(error)) }
}
$('bind-form').onsubmit = async (event) => {
  event.preventDefault()
  const form = event.target as HTMLFormElement
  try {
    await post('/api/account/bind-code', { code: (form.elements.namedItem('code') as HTMLInputElement).value.trim() })
    location.reload()
  } catch (error) { show(errorMessage(error)) }
}
$('bind-remove').onclick = async () => {
  try {
    await del('/api/account/bind-code')
    location.reload()
  } catch (error) { show(errorMessage(error)) }
}
$('unlock-form').onsubmit = async (event) => {
  event.preventDefault()
  try { await post('/api/auth/world-unlock', Object.fromEntries(new FormData(event.target as HTMLFormElement))); location.reload() } catch (error) { show(errorMessage(error)) }
}
$('world-search').onsubmit = (event) => { void searchWorlds(event as SubmitEvent) }
$('direct-message-form').onsubmit = async (event) => {
  event.preventDefault()
  const form = event.target as HTMLFormElement
  try { await post(`/api/chat/direct/${encodeURIComponent(String(state.direct))}/messages`, Object.fromEntries(new FormData(form))); form.reset(); await loadDirectMessages() } catch (error) { $('direct-status').textContent = errorMessage(error) }
}
$('message-form').onsubmit = async (event) => {
  event.preventDefault()
  const form = event.target as HTMLFormElement
  try { await post(`/api/chat/rooms/${encodeURIComponent(String(state.room))}/messages`, Object.fromEntries(new FormData(form))); form.reset(); await loadMessages() } catch (error) { $('chat-status').textContent = errorMessage(error) }
}
$('profile-form').onsubmit = async (event) => {
  event.preventDefault()
  const form = event.target as HTMLFormElement
  try { await post('/api/accounts', Object.fromEntries(new FormData(form))); form.reset(); await loadProfile() } catch (error) { show(errorMessage(error)) }
}
$('footprint-form').onsubmit = async (event) => {
  event.preventDefault()
  try { await post('/api/footprints', Object.fromEntries(new FormData(event.target as HTMLFormElement))); show('足迹已留下'); await loadFootprints() } catch (error) { show(errorMessage(error)) }
}
void start()
