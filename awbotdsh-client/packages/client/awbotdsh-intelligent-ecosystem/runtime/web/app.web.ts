(function () {
// 页面状态字段随接口返回自由增减（嵌套对象、null、列表都有），按 any 访问。
  const state: any = {
    session: { user: null, csrf: null, ownerConfigured: false, locked: false },
    world: null, room: null, mystery: null, group: null, poll: null, direct: null, directPoll: null,
    liveTimer: null, livePc: null,
    pet: { status: null, threadId: null, es: null, bound: false },
    feed: { items: [], before: null, meta: null },
  }
  const $ = (id: string) => document.getElementById(id) as any
  const THEMES = { forest: '松林', ocean: '海蓝', sunset: '暖橙', midnight: '暗夜' }
  const PAGE_META = {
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
  function applyTheme(name) {
    const theme = THEMES[name] ? name : 'forest'
    document.documentElement.dataset.theme = theme
    localStorage.setItem('sw-theme', theme)
  }
  function showPage(page, push = true) {
    const target = PAGE_META[page] ? page : 'home'
    for (const section of document.querySelectorAll<HTMLElement>('.sw-page')) section.classList.toggle('active', section.dataset.page === target)
    for (const item of document.querySelectorAll<HTMLElement>('.sw-nav-item[data-page]')) item.classList.toggle('active', item.dataset.page === target)
    const [title, subtitle] = PAGE_META[target]
    $('page-title').textContent = title
    $('page-subtitle').textContent = subtitle
    if (push && location.hash !== `#${target}`) history.pushState(null, '', `#${target}`)
    $('sw-rail').classList.remove('open')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  applyTheme(localStorage.getItem('sw-theme') || 'forest')
  const initialLang = localStorage.getItem('sw-lang') || document.documentElement.lang || 'zh-CN'
  if (window.SW_I18N) window.SW_I18N.apply(initialLang)
  if ($('lang-select')) $('lang-select').value = initialLang

  function h(tag, props = {}, ...children) {
    const node = document.createElement(tag)
    for (const [key, value] of Object.entries(props)) {
      if (key === 'class') node.className = value
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
      else if (value !== undefined && value !== null) node.setAttribute(key, value)
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined) continue
      node.append(child instanceof Node ? child : document.createTextNode(String(child)))
    }
    return node
  }
  let toastTimer: ReturnType<typeof setTimeout> | null = null
  function show(message) {
    const el = $('notice')
    el.textContent = message || ''
    el.classList.toggle('visible', !!message)
    if (toastTimer !== null) clearTimeout(toastTimer)
    if (message) toastTimer = setTimeout(() => el.classList.remove('visible'), 4200)
  }
  function clear(node: any) { node.replaceChildren() }
  function muted(text) { return h('p', { class: 'muted' }, text) }
  // 每个世界的货币带自己的名字：A 世界 → A 灵晶；未命名时退回通用「灵晶」。
  function crystalName() { const name = String(state.world?.name || '').trim(); return name ? name + '灵晶' : '灵晶' }
  interface ApiOptions { method?: string; headers?: Record<string, string>; body?: string }
  async function api(path: string, options: ApiOptions = {}): Promise<any> {
    const headers = { ...(options.headers || {}) }
    if (options.body && !headers['content-type']) headers['content-type'] = 'application/json'
    if (state.session.csrf && options.method && options.method !== 'GET') headers['x-csrf-token'] = state.session.csrf
    const response = await fetch(path, { credentials: 'same-origin', ...options, headers })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error || `${response.status}`)
    return data
  }
  function post(path: string, body?: unknown) { return api(path, { method: 'POST', body: JSON.stringify(body || {}) }) }
  function del(path) { return api(path, { method: 'DELETE' }) }
  function card(title, detail, onClick) {
    const node = h('article', { class: 'card' }, h('strong', {}, title), h('p', {}, detail || ''))
    if (onClick) node.addEventListener('click', onClick)
    return node
  }
  function renderAuth() {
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
    $('account-toggle').textContent = state.session.user ? (state.session.user.displayName || state.session.user.username) : '登录'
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
  function requireLogin() { show('请先登录'); return false }

  async function loadWorld() {
    state.world = await api('/api/world')
    $('world-name').textContent = state.world.name || '小世界'
    if (!localStorage.getItem('sw-lang') && state.world.defaultLanguage && window.SW_I18N) {
      window.SW_I18N.apply(state.world.defaultLanguage, { persist: false })
      if ($('lang-select')) $('lang-select').value = state.world.defaultLanguage
    }
    renderRail()
    if (state.session.locked || state.world.locked) {
      $('unlock').hidden = false
      $('unlock-hint').textContent = state.world.accessHint ? `提示：${state.world.accessHint}` : ''
      show('本世界已设置访问密码，请先解锁。')
      return false
    }
    $('unlock').hidden = true
    return true
  }
  function initials(value) { return String(value || 'SW').trim().slice(0, 2).toUpperCase() }
  function tag(text, tone = '') { return h('span', { class: `sw-tag ${tone}`.trim() }, text) }
  function statBlock(label, value) { return h('div', { class: 'sw-stat' }, h('strong', {}, value), h('span', {}, label)) }
  function renderRail() {
    const world = $('rail-world')
    if (!world) return
    clear(world)
    const worldName = state.world?.name || '小世界'
    world.append(h('h2', {}, '本世界'), h('p', { class: 'muted' }, `${worldName} · ${state.world?.owner?.displayName || '主人未初始化'}`))
    const chips = h('div', { class: 'sw-chips' })
    if (state.world) {
      chips.append(tag(state.world.visibility || 'PUBLIC'))
      chips.append(tag(state.world.features?.points ? '灵晶' : '灵晶关闭', state.world.features?.points ? '' : 'muted'))
      chips.append(tag(state.world.features?.rss ? 'RSS' : 'RSS 关闭', state.world.features?.rss ? '' : 'muted'))
      if (state.world.features?.footprints === false) chips.append(tag('足迹关闭', 'muted'))
    }
    world.append(chips, h('div', { class: 'sw-link-list' }, h('a', { href: '/about' }, '数据与责任'), h('a', { href: '/rss.xml' }, '世界 RSS')))
  }
  function renderHomeGuest() {
    const avatar = $('home-avatar'); const name = $('home-name'); const meta = $('home-meta'); const tags = $('home-tags'); const actions = $('home-actions'); const guest = $('home-guest'); const stats = $('home-stats')
    avatar.textContent = 'SW'; name.textContent = '我的详情'; meta.textContent = ''; clear(tags); clear(actions); clear(guest); clear(stats)
    tags.append(tag('访客'))
  }
  async function renderHome() {
    const user = state.session.user
    if (!user) { renderHomeGuest(); await renderHomeRecent(null); return }
    const avatar = $('home-avatar'); const name = $('home-name'); const meta = $('home-meta'); const tags = $('home-tags'); const actions = $('home-actions'); const stats = $('home-stats'); const guest = $('home-guest')
    clear(tags); clear(actions); clear(stats); clear(guest)
    avatar.textContent = initials(user.displayName || user.username)
    name.textContent = user.displayName || user.username
    meta.textContent = `@${user.username} · ${user.role} · 加入于 ${user.createdAt ? new Date(user.createdAt).toLocaleDateString() : '未知'}`
    tags.append(tag(user.role === 'OWNER' ? '主人' : '成员', 'primary'), tag(state.world?.visibility || 'PUBLIC'))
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
    await renderHomeRecent(contents)
    await renderHomeAccounts(user)
  }
  async function renderHomeRecent(_contents?: unknown) {
    const target = $('home-recent'); clear(target)
    try {
      const { list } = await api('/api/contents')
      if (!list.length) { target.append(h('div', { class: 'sw-empty-state' }, h('p', {}, '还没有内容'))); return }
      for (const item of list.slice(0, 6)) target.append(card(item.title, String(item.body || '').slice(0, 120), () => { showPage('blog'); openContent(item.id) }))
    } catch (error) { target.append(muted(error.message)) }
  }
  async function renderHomeAccounts(user) {
    const target = $('home-accounts'); clear(target)
    try {
      const { list } = await api(`/api/accounts?userId=${encodeURIComponent(user.id)}`)
      if (!list.length) { target.append(h('p', { class: 'muted' }, '还没有资料卡条目'), h('button', { class: 'secondary', type: 'button', onclick: () => showPage('profile') }, '去添加')); return }
      const chips = h('div', { class: 'sw-chips' })
      for (const row of list) chips.append(tag(`${row.label || row.kind}：${row.value}`))
      target.append(chips)
    } catch (error) { target.append(muted(error.message)) }
  }

  async function loadContents() {
    const target = $('contents'); clear(target)
    const { list } = await api('/api/contents')
    if (!list.length) target.append(muted('暂无内容'))
    for (const item of list) target.append(card(item.title, String(item.body || '').slice(0, 160), () => openContent(item.id)))
  }
  async function openContent(id) {
    showPage('blog')
    const detail = $('content-detail'); clear(detail)
    try {
      const content = await api(`/api/contents/${encodeURIComponent(id)}`)
      if (content.locked) {
        const price = Number(content.readPrice) || 0
        const buy = h('button', { type: 'button', onclick: async () => {
          if (!state.session.user) { show('请先登录'); return }
          try { await post(`/api/contents/${encodeURIComponent(id)}/unlock`); show('已解锁，可阅读'); await openContent(id); await loadPoints() } catch (error) { show(error.message) }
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
        const form = h('form', {}, h('input', { name: 'body', placeholder: '写评论…', required: 'required', maxlength: '4000' }), h('button', { type: 'submit' }, '发表'))
        form.onsubmit = async (event) => { event.preventDefault(); const data = Object.fromEntries(new FormData(form)); try { await post(`/api/contents/${encodeURIComponent(id)}/comments`, data); await openContent(id) } catch (error) { show(error.message) } }
        comments.append(form)
      } else comments.append(muted('登录后可评论。'))
      detail.append(comments)
    } catch (error) { show(error.message) }
  }

  async function loadGallery() {
    const target = $('gallery-list'); clear(target)
    const { list } = await api('/api/gallery')
    if (!list.length) target.append(muted('暂无相册或视频'))
    for (const item of list) target.append(card(item.title, item.kind, () => openContent(item.id)))
  }
  async function loadLive() {
    const status = $('live-status'); const video = $('live-video')
    let live
    try { live = await api('/api/live') } catch (error) { status.textContent = error.message; return }
    if (!live.active) { status.textContent = live.message || '当前没有直播'; return }
    status.textContent = `直播进行中${live.chatRoomName ? ` · 聊天室：${live.chatRoomName}` : ''}`
    if (live.whipActive) return watchWhip(status, video, live)
    if (!live.supported || typeof RTCPeerConnection !== 'function') { status.textContent += ' · 当前宿主未接入可观看的媒体信令'; return }
    if (state.livePc) return
    const peerId = `viewer:${Math.random().toString(36).slice(2)}`
    const pc = new RTCPeerConnection({ iceServers: live.iceServers || [] })
    state.livePc = pc
    pc.addTransceiver('audio', { direction: 'recvonly' }); pc.addTransceiver('video', { direction: 'recvonly' })
    pc.ontrack = (event) => { video.srcObject = event.streams[0]; video.hidden = false }
    pc.onicecandidate = (event) => { if (event.candidate) post('/api/live/signals', { kind: 'ice', candidate: event.candidate, peerId, sessionId: live.sessionId || null }).catch(() => {}) }
    const seen = new Set()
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
      } catch (error) { status.textContent = `直播信令失败：${error.message}`; clearInterval(state.liveTimer); state.liveTimer = null }
    }
    state.liveTimer = setInterval(poll, 2000); poll()
  }

  // Viewer side of an OBS (WHIP) stream. The local host forwards the encoder's
  // media, so this browser offers to receive and gets an SDP answer back.
  async function watchWhip(status, video, live) {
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
      status.textContent += ` · 直播连接失败：${error.message}`
      pc.close(); state.livePc = null
    }
  }
  async function loadFiles() {
    const target = $('file-list'); clear(target)
    const { list } = await api('/api/files')
    if (!list.length) target.append(muted('暂无文件'))
    for (const file of list) {
      const price = Number(file.downloadPrice) || 0
      const locked = price > 0 && file.unlocked === false
      const row = h('div', { class: 'row' }, h('span', {}, `${file.mime} · ${file.size} B${price > 0 ? ` · ${price} 灵晶` : ''}`))
      if (locked) {
        row.append(h('button', { type: 'button', onclick: async () => { try { await post(`/api/files/${encodeURIComponent(file.id)}/unlock`); show('已解锁，可下载'); await loadFiles(); await loadPoints() } catch (error) { show(error.message) } } }, `解锁下载（${price} 灵晶）`))
      } else {
        row.append(h('a', { class: 'button secondary', href: `/api/files/${encodeURIComponent(file.id)}?download=1` }, '下载'))
      }
      target.append(h('div', { class: 'card' }, row))
    }
  }

  async function loadMystery() {
    const target = $('mystery-view'); clear(target)
    const { mystery } = await api('/api/mysteries')
    state.mystery = mystery
    if (!mystery) { target.append(muted('主人尚未创建秘境。')); return }
    target.append(h('h3', {}, mystery.name), h('p', {}, mystery.summary || ''), muted(`状态：${mystery.status} · 可见性：${mystery.visibility}`))
    if (!state.session.user) { target.append(muted('登录后可加入秘境、发帖和报名活动。')); return }
    if (!mystery.joined) {
      target.append(h('button', { type: 'button', onclick: async () => { try { await post(`/api/mysteries/${encodeURIComponent(mystery.id)}/join`); await loadMystery() } catch (error) { show(error.message) } } }, '加入秘境'))
      return
    }
    const { list: groups } = await api(`/api/mysteries/${encodeURIComponent(mystery.id)}/groups`)
    if (!groups.length) { target.append(muted('暂无小组。')); return }
    const selector = h('select', {}, groups.map(group => h('option', { value: group.id }, group.name)))
    selector.value = state.group || groups[0].id
    selector.onchange = () => { state.group = selector.value; loadPosts() }
    target.append(h('h4', {}, '小组'), selector)
    const posts = h('div', { id: 'mystery-posts' }); target.append(posts)
    state.group = selector.value
    await loadPosts()
    const postForm = h('form', {}, h('input', { name: 'title', placeholder: '标题', maxlength: '200' }), h('textarea', { name: 'body', rows: '3', placeholder: '帖子正文', required: 'required' }), h('button', { type: 'submit' }, '发帖'))
    postForm.onsubmit = async (event) => { event.preventDefault(); try { await post(`/api/mysteries/${encodeURIComponent(mystery.id)}/groups/${encodeURIComponent(state.group)}/posts`, Object.fromEntries(new FormData(postForm))); await loadPosts() } catch (error) { show(error.message) } }
    target.append(postForm)
    const { list: activities } = await api(`/api/mysteries/${encodeURIComponent(mystery.id)}/activities`)
    const box = h('div', {}, h('h4', {}, '活动'))
    for (const activity of activities) {
      const row = h('div', { class: 'row' }, h('span', {}, `${activity.title} · ${activity.status}`), h('button', { type: 'button', onclick: async () => { try { await post(`/api/mysteries/${encodeURIComponent(mystery.id)}/activities/${encodeURIComponent(activity.id)}/signup`); show('已报名') } catch (error) { show(error.message) } } }, '报名'))
      box.append(row)
    }
    target.append(box)
  }
  async function loadPosts() {
    const box = $('mystery-posts'); if (!box || !state.mystery || !state.group) return
    clear(box)
    try {
      const { list } = await api(`/api/mysteries/${encodeURIComponent(state.mystery.id)}/groups/${encodeURIComponent(state.group)}/posts`)
      if (!list.length) box.append(muted('暂无帖子'))
      for (const item of list) box.append(h('article', { class: 'card wide' }, h('strong', {}, item.title || '无标题'), h('p', {}, item.body), muted(`${item.authorName}`)))
    } catch (error) { box.append(muted(error.message)) }
  }

  async function loadRooms() {
    const target = $('room-list'); clear(target)
    const { list } = await api('/api/chat/rooms')
    if (!list.length) { target.append(muted('暂无聊天室')); return }
    for (const room of list) {
      target.append(h('button', { class: state.room === room.id ? 'room active' : 'room', type: 'button', onclick: () => selectRoom(room) }, `${room.name}${room.visibility === 'PUBLIC_READ' ? ' · 只读' : ''}`))
    }
  }
  async function selectRoom(room) {
    state.room = room.id
    $('message-form').hidden = !state.session.user
    $('chat-status').textContent = `${room.name} · ${room.visibility}`
    await loadRooms(); await loadMessages()
    clearInterval(state.poll); state.poll = setInterval(loadMessages, 5000)
  }
  async function loadMessages() {
    if (!state.room) return
    const target = $('messages')
    try {
      const { list } = await api(`/api/chat/rooms/${encodeURIComponent(state.room)}/messages`)
      clear(target)
      if (!list.length) target.append(muted('暂无消息'))
      for (const message of list) target.append(h('p', {}, h('strong', {}, `${message.authorName}：`), message.body))
      target.scrollTop = target.scrollHeight
    } catch (error) { $('chat-status').textContent = error.message }
  }

  async function loadDirect() {
    const targets = $('direct-targets'); const list = $('direct-list'); clear(targets); clear(list)
    if (!state.session.user) { $('direct-message-form').hidden = true; targets.append(muted('登录后可 1v1 私聊。')); return }
    const people = new Map()
    for (const route of ['/api/relations/friends', '/api/relations/following']) {
      try {
        const data = await api(route)
        for (const user of data.list) if (user.id !== state.session.user.id) people.set(user.id, user)
      } catch {}
    }
    if (!people.size) targets.append(muted('暂无可私聊的联系人，先关注或添加好友。'))
    for (const user of people.values()) targets.append(h('button', { class: 'secondary', type: 'button', onclick: () => openDirect(user.id) }, `私聊 ${user.displayName || user.username}`))
    const threads = await api('/api/chat/direct')
    if (!threads.list.length) list.append(muted('暂无 1v1 会话'))
    for (const thread of threads.list) list.append(h('button', { class: state.direct === thread.id ? 'room active' : 'room', type: 'button', onclick: () => selectDirect(thread.id) }, `${thread.otherName}${thread.lastMessage ? ` · ${String(thread.lastMessage).slice(0, 20)}` : ''}`))
  }
  async function openDirect(userId) {
    try { const thread = await post('/api/chat/direct/open', { userId }); await loadDirect(); await selectDirect(thread.id) } catch (error) { show(error.message) }
  }
  async function selectDirect(threadId) {
    state.direct = threadId
    $('direct-message-form').hidden = !state.session.user
    clearInterval(state.directPoll); state.directPoll = setInterval(loadDirectMessages, 5000)
    await loadDirectMessages()
  }
  async function loadDirectMessages() {
    if (!state.direct) return
    try {
      const { list } = await api(`/api/chat/direct/${encodeURIComponent(state.direct)}/messages`)
      const target = $('direct-messages'); clear(target)
      if (!list.length) target.append(muted('暂无消息'))
      for (const message of list) target.append(h('p', {}, h('strong', {}, `${message.authorName}：`), message.body))
      $('direct-status').textContent = '私聊消息只保存在本机 SQLite'
      target.scrollTop = target.scrollHeight
    } catch (error) { $('direct-status').textContent = error.message }
  }

  async function loadPoints() {
    if (!state.session.user) { $('points-balance').textContent = '登录后查看灵晶'; clear($('points-actions')); clear($('points-purchases')); return }
    if (!state.world?.features?.points) { $('points-balance').textContent = '主人尚未开启灵晶'; clear($('points-actions')); return }
    try {
      const account = await api('/api/points/account')
      $('points-balance').textContent = `${account.balance} ${crystalName()} · 累计获得 ${account.lifetimeEarned} · 累计消耗 ${account.lifetimeSpent}`
      const actions = $('points-actions'); clear(actions)
      actions.append(h('button', { type: 'button', onclick: async () => { try { await post('/api/points/checkin'); await loadPoints() } catch (error) { show(error.message) } } }, '每日签到'))
      const visibility = h('button', { class: 'secondary', type: 'button', onclick: async () => { try { await api('/api/points/account', { method: 'PATCH', body: JSON.stringify({ leaderboardVisible: !account.leaderboardVisible }) }); await loadPoints() } catch (error) { show(error.message) } } }, account.leaderboardVisible ? '隐藏排行榜' : '展示排行榜')
      actions.append(visibility)
      const { list: ledger } = await api('/api/points/ledger')
      const ledgerBox = $('points-ledger'); clear(ledgerBox); ledgerBox.append(h('h4', {}, '流水'))
      for (const row of ledger) ledgerBox.append(h('p', {}, `${new Date(row.createdAt).toLocaleString()} · ${row.reason} · ${row.delta > 0 ? '+' : ''}${row.delta} → ${row.balanceAfter}`))
      const { list: rewards } = await api('/api/points/rewards')
      const rewardBox = $('points-rewards'); clear(rewardBox); rewardBox.append(h('h4', {}, '兑换'))
      for (const reward of rewards) {
        const button = h('button', { type: 'button', onclick: async () => { try { await post(`/api/points/rewards/${encodeURIComponent(reward.id)}/redeem`, { idempotencyKey: `web:${state.session.user.id}:${reward.id}:${Date.now()}` }); await loadPoints() } catch (error) { show(error.message) } } }, '兑换')
        rewardBox.append(h('div', { class: 'row' }, h('span', {}, `${reward.name} · ${reward.cost} 灵晶${reward.stock >= 0 ? ` · 库存 ${reward.stock}` : ''}`), button))
      }
      const { list: packages } = await api('/api/points/packages')
      const packageBox = $('points-packages'); clear(packageBox)
      if (packages.length) packageBox.append(h('h4', {}, `购买${crystalName()}`), muted('购买的灵晶仅限本世界使用，不能带到其他世界。'))
      for (const pack of packages) {
        const button = h('button', { type: 'button', onclick: async () => { try { const order = await post('/api/points/purchase', { packageId: pack.id }); showOrder(order) } catch (error) { show(error.message) } } }, `购买 ¥${pack.price}`)
        packageBox.append(h('div', { class: 'row' }, h('span', {}, `${pack.name} · ${pack.points + pack.bonusPoints} 灵晶`), button))
      }
      const leaderboard = await api('/api/points/leaderboard')
      const board = $('points-leaderboard'); clear(board)
      if (leaderboard.enabled && leaderboard.list.length) {
        board.append(h('h4', {}, '排行榜'))
        for (const row of leaderboard.list) board.append(h('p', {}, `#${row.rank} ${row.displayName} · ${row.balance}`))
      }
      const purchases = await api('/api/points/purchases')
      const bought = $('points-purchases'); clear(bought)
      const rows = [...purchases.contents.map(row => `文章：${row.title} · ${row.price} 灵晶`), ...purchases.files.map(row => `附件：${row.mime} · ${row.price} 灵晶`)]
      bought.append(h('h4', {}, '我的购买'))
      if (!rows.length) bought.append(muted('还没有购买记录'))
      for (const line of rows) bought.append(h('p', {}, line))
    } catch (error) { show(error.message) }
  }
  function showOrder(order) {
    const box = $('points-packages')
    box.append(h('article', { class: 'card wide' }, h('strong', {}, `订单 ${order.status} · ¥${order.amount}`), h('p', { class: 'break' }, order.qrCode || ''), h('button', { type: 'button', onclick: async () => { try { const result = await post(`/api/points/purchase/${encodeURIComponent(order.id)}/query`); show(result.status === 'CREDITED' ? '支付成功，灵晶已到账' : `订单状态：${result.status}`); await loadPoints() } catch (error) { show(error.message) } } }, '支付完成')))
  }

  const WORLD_LISTS = { world: ['世界', '/api/worlds/list'], blog: ['博客', '/api/blogs/list'], album: ['相册', '/api/albums/list'], live: ['直播', '/api/live/list'], chat: ['聊天室', '/api/chat-rooms/list'] }
  async function loadWorlds() {
    const tabs = $('world-tabs'); clear(tabs)
    for (const [kind, [label]] of Object.entries(WORLD_LISTS)) tabs.append(h('button', { class: 'secondary', type: 'button', onclick: () => loadWorldList(kind) }, label))
    await loadWorldList('world')
  }
  async function loadWorldList(kind) {
    const target = $('world-list'); clear(target)
    const [, route] = WORLD_LISTS[kind]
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
    } catch (error) { target.append(muted(error.message)) }
  }
  async function searchWorlds(event) {
    event.preventDefault()
    showPage('worlds')
    const target = $('world-search-results'); clear(target)
    const data = Object.fromEntries(new FormData(event.target))
    try {
      const result = await post('/api/bot/search', { q: data.q, limit: 20 })
      if (!result.list.length) { target.append(muted('没有命中公开索引。')); return }
      for (const item of result.list) {
        const node = h('article', { class: 'card wide' }, h('strong', {}, item.title || item.docId), h('p', {}, item.summary || ''), muted(`${item.kind} · ${item.worldName || item.worldId}`))
        if (item.entryUrl) node.append(h('a', { href: item.entryUrl, target: '_blank', rel: 'noopener noreferrer' }, '打开'))
        target.append(node)
      }
      if (result.truncated) target.append(muted('结果已截断，仅显示 topK。'))
    } catch (error) { target.append(muted(error.message)) }
  }

  async function loadRss() {
    const feeds = $('rss-feeds'); clear(feeds)
    const data = await api('/api/rss/feeds')
    if (!data.enabled) { feeds.append(muted('主人尚未开启 RSS 发布。')); return }
    for (const feed of data.list) {
      feeds.append(h('button', { class: 'secondary', type: 'button', onclick: () => loadRssItems(feed) }, feed.title))
      if (data.publicEnabled && feed.url) feeds.append(h('a', { href: feed.url, target: '_blank', rel: 'noopener noreferrer' }, '订阅'))
    }
    if (!state.session.user) { $('rss-items').replaceChildren(muted('登录后可阅读本世界 Feed。')); return }
    await loadRssItems({ type: 'WORLD' })
  }
  async function loadRssItems(feed) {
    const target = $('rss-items'); clear(target)
    try {
      const id = feed.id ? `&id=${encodeURIComponent(feed.id)}` : ''
      const { list } = await api(`/api/rss/items?feed=${encodeURIComponent(feed.type)}${id}`)
      if (!list.length) { target.append(muted('暂无条目')); return }
      for (const item of list) {
        const mark = h('button', { class: 'secondary', type: 'button', onclick: async () => { try { await post('/api/rss/read', { feed: feed.type, id: feed.id || null, itemId: item.id, read: !item.readAt }); await loadRssItems(feed) } catch (error) { show(error.message) } } }, item.readAt ? '标为未读' : '标为已读')
        target.append(h('article', { class: 'card wide' }, h('strong', {}, item.title || '无标题'), h('p', {}, item.summary || ''), muted(`${item.kind} · ${new Date(item.updatedAt).toLocaleString()}${item.readAt ? ' · 已读' : ''}`), mark))
      }
    } catch (error) { target.append(muted(error.message)) }
  }

  async function loadProfile() {
    if (!state.session.user) { $('profile-list').replaceChildren(muted('登录后可管理资料卡。')); $('profile-form').hidden = true; return }
    $('profile-form').hidden = false
    const { list } = await api(`/api/accounts?userId=${encodeURIComponent(state.session.user.id)}`)
    const target = $('profile-list'); clear(target)
    if (!list.length) target.append(muted('暂无资料卡条目'))
    for (const row of list) {
      target.append(h('div', { class: 'row' }, h('span', {}, `${row.label || row.kind}：${row.value} · ${row.visibility}`), h('button', { class: 'secondary', type: 'button', onclick: async () => { try { await del(`/api/accounts/${encodeURIComponent(row.id)}`); await loadProfile() } catch (error) { show(error.message) } } }, '删除')))
    }
  }
  async function loadFootprints() {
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

  const PET_META = {
    IDLE: '空闲', BUSY: '忙', WAITING: '等你点头', HUNGRY: '饿了', CLAWED: '收爪', OFF: '未叫醒',
  }
  const PET_RISK_LABEL = { R0: '免确认', R1: '首问一次', R2: '逐次确认', R3: '必须逐次' }

  function petBubble(message) {
    const role = message.role === 'USER' ? 'user' : message.role === 'ASSISTANT' ? 'pet' : 'note'
    const body = message.body || (message.role === 'ASSISTANT' ? '…' : '')
    const node = h('div', { class: `pet-bubble pet-${role}` }, h('p', {}, body || '（无内容）'))
    if (message.card?.kind === 'quota') node.append(h('small', { class: 'muted' }, `口粮不足：${message.card.code || ''}`))
    return node
  }

  function petEventFeed(message) {
    const target = $('pet-messages')
    if (!target) return
    let node = target.querySelector(`[data-message="${message.id}"]`)
    if (!node) {
      node = petBubble(message)
      node.dataset.message = message.id
      target.append(node)
    } else {
      node.replaceWith(petBubble(message))
      node = target.querySelector(`[data-message="${message.id}"]`)
    }
    target.scrollTop = target.scrollHeight
  }

  function renderPetApprovals(list: any[] = []) {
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

  async function decidePet(id, decision) {
    try { await post(`/api/pet/approvals/${id}`, { decision }); const { list } = await api('/api/pet/approvals'); renderPetApprovals(list) } catch (error) { show(error.message) }
  }

  function renderPetStatus(status) {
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
    chips.append(h('span', { class: 'sw-chip' }, `待审 ${status.counters.pending}`))
    chips.append(h('span', { class: 'sw-chip' }, `天影 ${status.counters.dispatch}`))
    chips.append(h('span', { class: 'sw-chip' }, `能力：聊天 ${status.capabilities.chat ? '✓' : '✗'} · 看电脑 ${status.capabilities.computerUse ? '✓' : '✗'}`))
    if (status.killSwitch) chips.append(h('span', { class: 'sw-chip' }, '收爪中'))
    target.append(chips)
    $('pet-quota').textContent = status.quota.budget ? `口粮 ${status.quota.used}/${status.quota.budget}` : '口粮不限'
    const float = $('pet-float')
    if (float) { float.hidden = status.state === 'OFF'; float.dataset.state = status.state; float.title = `灵宠 · ${PET_META[status.state] || status.state}` }
    if (home) {
      home.append(h('p', {}, `${status.defaultPersona?.name || '灵宠'} · ${PET_META[status.state] || status.state}`))
      home.append(muted(status.capabilities.chat ? '点「进入」和它说话。' : '模型网关未接入，先去客户端配置模型。'))
    }
  }

  async function wakePet() {
    try {
      await post('/api/admin/pet/settings', { enabled: true })
      let personas = (await api('/api/pet/personas')).list
      if (!personas.length) await post('/api/admin/pet/personas', { name: '小灵', role: 'COMPANION' })
      await loadPet({ born: true })
      show('灵宠醒了')
    } catch (error) { show(error.message) }
  }

  async function loadPet(options: { born?: boolean } = {}) {
    let status
    try { status = await api('/api/pet/status') } catch (error) {
      const home = $('home-pet'); if (home) { clear(home); home.append(muted(error.message.includes('PET_DISABLED') ? '灵宠还没被叫醒' : error.message)) }
      const target = $('pet-status'); if (target) { clear(target); target.append(muted(error.message.includes('PET_DISABLED') ? '灵宠还没被叫醒' : error.message)) }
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
      $('pet-status').append(muted(error.message))
    }
  }

  function connectPetStream(threadId) {
    if (state.pet.es) { state.pet.es.close(); state.pet.es = null }
    const source = new EventSource(`/api/pet/threads/${threadId}/stream`)
    state.pet.es = source
    source.addEventListener('message', (event) => { try { petEventFeed(JSON.parse(event.data)) } catch {} })
    source.addEventListener('approval', () => { api('/api/pet/approvals').then(({ list }) => renderPetApprovals(list)).catch(() => {}) })
    source.addEventListener('done', () => { api('/api/pet/approvals').then(({ list }) => renderPetApprovals(list)).catch(() => {}) })
    source.onerror = () => { source.close(); state.pet.es = null }
  }

  async function loadAi() {
    const status = $('ai-status'); if (!status) return
    const models = $('ai-models'); const sessions = $('ai-sessions')
    clear(models); clear(sessions)
    const send = $('ai-send'); const weekly = $('ai-weekly')
    const user = state.session.user
    weekly.hidden = user?.role !== 'OWNER'
    const ownerCard = $('ai-owner-card')
    if (ownerCard) ownerCard.hidden = user?.role !== 'OWNER'
    if (!user) { status.textContent = '登录后可绑定 AIworkin 并使用 AI。'; send.disabled = true; return }
    if (!user.aiworkinUserId) { status.textContent = '请先在账号页绑定 AIworkin 身份。'; send.disabled = true; return }
    status.textContent = `已绑定 ${user.aiworkinDisplayName || user.aiworkinUserId}`
    send.disabled = false
    const catalog = await api('/api/ai/models').catch((error) => { status.textContent = error.message; return null })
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
            const detail = await api(`/api/ai/sessions/${encodeURIComponent(session.id)}`)
            $('ai-result').textContent = detail.messages.map(item => `${item.role === 'assistant' ? 'AI' : '我'}：${item.body}`).join('\n\n')
            $('ai-usage').textContent = ''
          } catch (error) { show(error.message) }
        } }, '查看'),
        h('button', { class: 'secondary', type: 'button', onclick: async () => {
          try { await del(`/api/ai/sessions/${encodeURIComponent(session.id)}`); await loadAi() } catch (error) { show(error.message) }
        } }, '删除')))
    }
  }

  $('ai-send').onclick = async () => {
    const message = $('ai-input').value.trim()
    if (!message) return
    const scopes = {
      worldPublic: $('ai-scope-world').checked,
      myPosts: $('ai-scope-posts').checked,
      chats: $('ai-scope-chats').checked,
      rooms: $('ai-scope-rooms').checked,
    }
    if ((scopes.chats || scopes.rooms) && !confirm('私聊和聊天室包含他人发言，将发送给模型服务。确认继续？')) return
    $('ai-send').disabled = true
    $('ai-result').textContent = '生成中…'
    $('ai-usage').textContent = ''
    try {
      const result = await post('/api/ai/chat', { task: $('ai-task').value, message, scopes })
      $('ai-result').textContent = result.text || '（没有返回内容）'
      $('ai-usage').textContent = `消耗 ${result.usage?.chargedAwcoin ?? 0} AWcoin · 上下文 ${result.context?.items || 0} 段 / ${result.context?.chars || 0} 字`
      $('ai-input').value = ''
      await loadAi()
    } catch (error) {
      $('ai-result').textContent = error.message
    } finally {
      $('ai-send').disabled = false
    }
  }

  $('ai-weekly').onclick = async () => {
    $('ai-weekly').disabled = true
    $('ai-result').textContent = '正在汇总公开更新…'
    $('ai-usage').textContent = ''
    try {
      const result = await post('/api/admin/ai/weekly', { style: 'brief' })
      const issue = result.issue || {}
      $('ai-result').textContent = `${issue.title || '世界周刊'}\n\n${(issue.sections || []).map(section => `## ${section.heading}\n${section.body}`).join('\n\n')}\n\n亮点：${(issue.highlights || []).join('；')}`
      $('ai-usage').textContent = `消耗 ${result.usage?.chargedAwcoin ?? 0} AWcoin`
    } catch (error) {
      $('ai-result').textContent = error.message
    } finally {
      $('ai-weekly').disabled = false
    }
  }


  const REACTIONS = [['like', '赞'], ['love', '爱'], ['haha', '笑'], ['wow', '哇'], ['sad', '难过'], ['care', '关心'], ['custom', '抱抱']]

  async function loadWorldMeta() {
    try {
      const data = await api('/api/world/meta')
      const meta = data.meta
      state.feed.meta = meta
      const root = document.documentElement
      root.dataset.preset = meta.preset
      root.dataset.template = meta.template
      root.dataset.density = meta.density
      root.dataset.width = meta.width
      const current = localStorage.getItem('sw-theme') || 'forest'
      if (Array.isArray(meta.themeSet) && meta.themeSet.length && !meta.themeSet.includes(current)) applyTheme(meta.themeSet[0])
      const bar = $('stories-bar')
      if (bar) bar.hidden = !meta.storiesEnabled
      document.title = data.name ? data.name + ' · 小世界' : document.title
      const nameEl = $('world-name'); if (nameEl && data.name) nameEl.textContent = data.name
    } catch {}
  }

  function feedTime(ts) {
    const diff = Date.now() - ts
    if (diff < 60000) return '刚刚'
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前'
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前'
    return new Date(ts).toLocaleDateString()
  }

  function reactionLabels() {
    const custom = state.feed.meta && state.feed.meta.reactionCustom ? state.feed.meta.reactionCustom : '抱抱'
    return REACTIONS.map(([kind, label]) => [kind, kind === 'custom' ? custom : label])
  }

  function renderFeedItem(item) {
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
        actions.append(h('button', { type: 'button', class: item.mine && item.mine.reaction === kind ? 'active' : 'secondary', onclick: async (event) => { try { const r = await post('/api/contents/' + item.id + '/reaction', { kind: item.mine && item.mine.reaction === kind ? null : kind }); item.mine = { ...(item.mine || {}), reaction: r.mine }; item.counts = { ...(item.counts || {}), reactions: r.total }; item.reactions = r.counts; refreshFeedItem(event.target.closest('.sw-feed-card'), item) } catch (error) { show(error.message) } } }, label))
      }
    }
    actions.append(h('button', { type: 'button', class: 'secondary', onclick: async () => { const text = prompt('说点什么再转发？（可留空）') || ''; try { await post('/api/contents/' + item.id + '/share', { body: text }); show('已转发'); await loadFeed(true) } catch (error) { show(error.message) } } }, '转发'))
    if (item.type === 'post') actions.append(h('button', { type: 'button', class: item.mine && item.mine.saved ? 'active' : 'secondary', onclick: async (event) => { try { const r = item.mine && item.mine.saved ? await del('/api/contents/' + item.id + '/save') : await post('/api/contents/' + item.id + '/save', {}); item.mine = { ...(item.mine || {}), saved: r.saved }; refreshFeedItem(event.target.closest('.sw-feed-card'), item) } catch (error) { show(error.message) } } }, item.mine && item.mine.saved ? '已收藏' : '收藏'))
    actions.append(h('button', { type: 'button', class: 'secondary', onclick: async () => { if (!confirm('隐藏这条 7 天？')) return; try { await post('/api/contents/' + item.id + '/hide', { days: 7 }); await loadFeed(true) } catch (error) { show(error.message) } } }, '隐藏'))
    actions.append(h('button', { type: 'button', class: 'secondary', onclick: async () => { const reason = prompt('举报原因') || ''; try { await post('/api/contents/' + item.id + '/report', { reason }); show('已提交') } catch (error) { show(error.message) } } }, '举报'))
    const card = h('article', { class: 'sw-card sw-feed-card', 'data-id': item.id, 'data-type': item.type })
    card.append(head, body, h('p', { class: 'muted sw-feed-counts' }, '回应 ' + (counts.reactions || 0) + ' · 评论 ' + (counts.comments || 0) + ' · 转发 ' + (counts.shares || 0)), actions)
    return card
  }

  function refreshFeedItem(card, item) {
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

  async function loadFeed(reset = false) {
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

  async function loadStories() {
    const bar = $('stories-bar')
    if (!bar || bar.hidden) return
    try {
      const { list } = await api('/api/stories')
      const target = $('story-list'); clear(target)
      for (const story of list) target.append(h('div', { class: 'sw-story' }, h('div', { class: 'sw-story-ring' }), h('span', { class: 'muted' }, story.caption || '故事')))
      await fillStoryMedia()
    } catch {}
  }


  async function loadReels() {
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
    } catch (error) { show(error.message) }
  }

  async function fillStoryMedia() {
    const select = $('story-media')
    if (!select) return
    try {
      const { list } = await api('/api/files')
      const images = list.filter(file => String(file.mime || '').startsWith('image/')).slice(0, 30)
      for (const file of images) select.append(new Option(file.id.slice(0, 8), file.id))
    } catch {}
  }

  $('ai-import').onclick = async () => {
    $('ai-import').disabled = true
    $('ai-result').textContent = '正在从 AIworkin 导入文章…'
    try {
      const result = await post('/api/admin/ai/import-articles', {})
      $('ai-result').textContent = `已导入 ${result.imported || 0} 篇，跳过 ${result.skipped || 0} 篇。`
      $('ai-usage').textContent = ''
      await loadContents()
    } catch (error) {
      $('ai-result').textContent = error.message
    } finally {
      $('ai-import').disabled = false
    }
  }

  async function runAiContent(task) {
    const source = $('ai-content-input').value.trim()
    if (!source) { $('ai-result').textContent = '请先粘贴内容。'; return }
    const buttons = [$('ai-polish'), $('ai-summary'), $('ai-title')]
    for (const button of buttons) button.disabled = true
    $('ai-result').textContent = '处理中…'
    $('ai-usage').textContent = ''
    try {
      const result = await post('/api/admin/ai/content', { task, text: source })
      $('ai-result').textContent = result.text || '（没有返回内容）'
      $('ai-usage').textContent = `消耗 ${result.usage?.chargedAwcoin ?? 0} AWcoin`
    } catch (error) {
      $('ai-result').textContent = error.message
    } finally {
      for (const button of buttons) button.disabled = false
    }
  }
  $('ai-polish').onclick = () => void runAiContent('POLISH')
  $('ai-summary').onclick = () => void runAiContent('SUMMARY')
  $('ai-title').onclick = () => void runAiContent('TITLE')

  async function loadWorldEvents() {
    const status = $('world-events-status'); const list = $('world-events-list')
    if (!status || !list) return
    clear(list)
    if (!state.session.user) { status.textContent = '登录后查看世界动态。'; return }
    try {
      const sync = await post('/api/world-events/sync', {})
      status.textContent = `新增 ${sync.added || 0} 条`
    } catch (error) {
      status.textContent = error.message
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

  async function loadJointEvents() {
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
      status.textContent = error.message
    }
    const data = await api('/api/joint-events')
    if (!data.list?.length) { list.append(muted('暂无联合活动。')); return }
    for (const event of data.list) {
      const start = new Date(event.startAt).toLocaleString()
      const row = h('div', { class: 'row' }, h('span', {}, `${event.title} · ${start}${event.joined ? ' · 已报名' : ''}`))
      if (event.joined) {
        row.append(h('button', { class: 'secondary', type: 'button', onclick: async () => {
          try {
            const ticket = await api(`/api/joint-events/${encodeURIComponent(event.id)}/ticket`)
            $('joint-ticket').textContent = ticket ? JSON.stringify(ticket, null, 2) : '票据不存在'
          } catch (error) { show(error.message) }
        } }, '查看票据'))
      } else {
        row.append(h('button', { type: 'button', onclick: async () => {
          try {
            const ticket = await post(`/api/joint-events/${encodeURIComponent(event.id)}/join`, {})
            $('joint-ticket').textContent = JSON.stringify(ticket, null, 2)
            await loadJointEvents()
          } catch (error) { show(error.message) }
        } }, '报名'))
      }
      list.append(row)
    }
  }
  $('joint-sync').onclick = () => void loadJointEvents()
  $('joint-create').onclick = async () => {
    const startAt = new Date($('joint-start').value).getTime()
    const endValue = $('joint-end').value
    try {
      await post('/api/joint-events', {
        title: $('joint-title').value.trim(),
        summary: $('joint-summary').value.trim(),
        startAt,
        endAt: endValue ? new Date(endValue).getTime() : null,
        capacity: Number($('joint-capacity').value) || 0,
        entryUrl: $('joint-entry').value.trim() || null,
      })
      await loadJointEvents()
    } catch (error) { show(error.message) }
  }
  $('joint-verify').onclick = async () => {
    try {
      const ticket = JSON.parse($('joint-ticket-input').value)
      const claims = await post('/api/joint-events/tickets/verify', { ticket })
      $('joint-verify-result').textContent = JSON.stringify(claims, null, 2)
    } catch (error) {
      $('joint-verify-result').textContent = error.message
    }
  }

  async function loadPrivateChannels() {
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
      status.textContent = error.message
    }
    const data = await api('/api/private-channels')
    for (const card of data.cards || []) {
      const code = h('input', { placeholder: '邀请码' })
      cards.append(h('div', { class: 'row' },
        h('span', {}, `${card.title}${card.summary ? ` · ${card.summary}` : ''}`),
        code,
        h('button', { type: 'button', onclick: async () => {
          try {
            await post('/api/private-channels/join', { cardId: card.id, code: code.value.trim() })
            await loadPrivateChannels()
          } catch (error) { show(error.message) }
        } }, '加入')))
    }
    if (!(data.cards || []).length) cards.append(muted('暂无可发现的频道。'))
    for (const sub of data.subscriptions || []) {
      subs.append(h('div', { class: 'row' },
        h('span', {}, sub.card?.title || sub.channelId),
        h('button', { class: 'secondary', type: 'button', onclick: async () => {
          try {
            await post(`/api/private-channels/${encodeURIComponent(sub.channelId)}/sync`, {})
            await loadPrivateChannels()
          } catch (error) { show(error.message) }
        } }, '同步')))
      const list = await api(`/api/private-channels/${encodeURIComponent(sub.channelId)}/messages`).catch(() => ({ list: [] }))
      for (const message of (list.list || []).slice(-50)) messages.append(h('p', {}, `${message.author}：${message.body}`))
    }
    if (!(data.subscriptions || []).length) subs.append(muted('还没有订阅频道。'))
    if (user.role === 'OWNER') {
      const owner = await api('/api/admin/private-channels').catch(() => ({ list: [] }))
      const box = $('channel-owner-list'); clear(box)
      for (const channel of owner.list || []) {
        box.append(h('div', { class: 'row' },
          h('span', {}, `${channel.name} · ${channel.listed ? '公开可见' : '隐藏'}`),
          h('button', { class: 'secondary', type: 'button', onclick: async () => {
            try {
              const invite = await post(`/api/admin/private-channels/${encodeURIComponent(channel.id)}/invite`, {})
              show(`邀请码：${invite.code}`)
            } catch (error) { show(error.message) }
          } }, '生成邀请码'),
          h('button', { type: 'button', onclick: async () => {
            try {
              await post(`/api/admin/private-channels/${encodeURIComponent(channel.id)}/publish`, {})
              show('频道卡已发布')
            } catch (error) { show(error.message) }
          } }, '发布频道卡')))
      }
    }
  }
  $('channel-cards-sync').onclick = () => void loadPrivateChannels()
  $('channel-create').onclick = async () => {
    try {
      await post('/api/admin/private-channels', {
        roomId: $('channel-room').value.trim(),
        name: $('channel-name').value.trim(),
        summary: $('channel-summary').value.trim(),
        entryUrl: $('channel-entry').value.trim() || null,
      })
      await loadPrivateChannels()
    } catch (error) { show(error.message) }
  }

  async function start() {
    try { state.session = await api('/api/auth/session') } catch { state.session = { user: null, csrf: null, ownerConfigured: false, locked: false } }
    renderAuth()
    try { await loadWorldMeta() } catch {}
    const unlocked = await loadWorld().catch((error) => { show(error.message); return false })
    if (!unlocked) { renderHomeGuest(); showPage('account', false); return }
    const loaders = [
      loadContents, loadGallery, loadLive, loadFiles, loadMystery, loadRooms, loadDirect, loadWorlds,
      loadPoints, loadRss, loadProfile, loadFootprints, loadPet, loadAi, loadWorldEvents, loadJointEvents,
      loadPrivateChannels,
    ]
    for (const load of loaders) {
      try { await load() } catch (error) { show(error.message) }
    }
    await renderHome()
    showPage((location.hash || '#home').slice(1), false)
  }

  for (const item of document.querySelectorAll<HTMLElement>('.sw-nav-item[data-page]')) item.addEventListener('click', () => showPage(item.dataset.page))
  document.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-goto]')
    if (target) showPage(target.dataset.goto)
  })
  $('feed-more').onclick = () => loadFeed().catch(error => show(error.message))
  $('story-form').onsubmit = async (event) => {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(event.target))
    try { await post('/api/stories', { caption: data.caption, mediaFileId: data.mediaFileId || undefined }); event.target.reset(); await loadStories(); show('故事已发布') } catch (error) { show(error.message) }
  }
  $('lang-select').onchange = (event) => { if (window.SW_I18N) window.SW_I18N.apply((event.target as any)?.value) }
  $('pet-form').onsubmit = async (event) => {
    event.preventDefault()
    const input = (event.target as any).elements.body
    const body = String(input.value || '').trim()
    if (!body || !state.pet.threadId) return
    input.value = ''
    try { await post(`/api/pet/threads/${state.pet.threadId}/messages`, { body }) } catch (error) { show(error.message); input.value = body }
  }
  $('rail-toggle').onclick = () => $('sw-rail').classList.toggle('open')
  window.addEventListener('hashchange', () => showPage((location.hash || '#home').slice(1), false))
  $('account-toggle').onclick = () => showPage('account')
  $('login-form').onsubmit = async (event) => {
    event.preventDefault()
    try { await post('/api/auth/login', Object.fromEntries(new FormData(event.target))); location.reload() } catch (error) { show(error.message) }
  }
  $('register-form').onsubmit = async (event) => {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(event.target))
    try {
      await post('/api/auth/register', data)
      await post('/api/auth/login', { username: data.username, password: data.password })
      location.reload()
    } catch (error) { show(error.message) }
  }
  $('bind-form').onsubmit = async (event) => {
    event.preventDefault()
    try {
      await post('/api/account/bind-code', { code: (event.target as any).elements.code.value.trim() })
      location.reload()
    } catch (error) { show(error.message) }
  }
  $('bind-remove').onclick = async () => {
    try {
      await del('/api/account/bind-code')
      location.reload()
    } catch (error) { show(error.message) }
  }
  $('unlock-form').onsubmit = async (event) => {
    event.preventDefault()
    try { await post('/api/auth/world-unlock', Object.fromEntries(new FormData(event.target))); location.reload() } catch (error) { show(error.message) }
  }
  $('world-search').onsubmit = searchWorlds
  $('direct-message-form').onsubmit = async (event) => {
    event.preventDefault()
    try { await post(`/api/chat/direct/${encodeURIComponent(state.direct)}/messages`, Object.fromEntries(new FormData(event.target))); event.target.reset(); await loadDirectMessages() } catch (error) { $('direct-status').textContent = error.message }
  }
  $('message-form').onsubmit = async (event) => {
    event.preventDefault()
    const form = event.target
    try { await post(`/api/chat/rooms/${encodeURIComponent(state.room)}/messages`, Object.fromEntries(new FormData(form))); form.reset(); await loadMessages() } catch (error) { $('chat-status').textContent = error.message }
  }
  $('profile-form').onsubmit = async (event) => {
    event.preventDefault()
    try { await post('/api/accounts', Object.fromEntries(new FormData(event.target))); event.target.reset(); await loadProfile() } catch (error) { show(error.message) }
  }
  $('footprint-form').onsubmit = async (event) => {
    event.preventDefault()
    try { await post('/api/footprints', Object.fromEntries(new FormData(event.target))); show('足迹已留下'); await loadFootprints() } catch (error) { show(error.message) }
  }
  start()
})()
