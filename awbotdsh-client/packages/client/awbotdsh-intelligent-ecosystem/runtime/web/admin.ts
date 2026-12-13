(function () {
  const state = { mysteryId: null }
  const ADMIN_PANELS = {
    overview: ['管理总览', '成员、内容、社区与分布式索引'],
    world: ['世界设置', '可见性、注册模式、默认语言和功能开关'],
    sns: ['世界形态', '个人空间 / 社区 / 店铺 / 直播，以及版式与可发现性'],
    content: ['内容管理', '发布、删除博客/页面/相册/视频'],
    members: ['成员与邀请', '成员、注册模式和一次性邀请码'],
    chat: ['聊天室', '创建、归档、关闭、移出成员和绑定直播'],
    mystery: ['秘境 / 小组 / 活动', '每个主人最多一个秘境'],
    points: ['灵晶与支付', '规则、兑换、订单与支付宝当面付'],
    rss: ['RSS 发布', '世界/博客/相册/秘境 Feed 与 Token'],
    reader: ['外部订阅', '客户端阅读器的外部 Feed，加密存储'],
    search: ['Bot 搜索', '公开、未启用密码且主人开启的内容才进入索引'],
    sensitive: ['敏感词', '秘境全量过滤；评论/聊天按开关'],
    dht: ['三千世界 / DHT', '签名索引、bootstrap、五类列表策展与副本修复'],
    aiworkin: ['AIworkin 连接', '仅 loopback 控制接口；公网后台只显示连接状态'],
    live: ['直播网络', 'STUN/TURN 配置写入 keys 目录 0600 文件'],
    ddns: ['域名（DDNS）', '绑定域名并把本机公网 IPv6 自动同步到阿里云 DNS'],
    pet: ['灵宠', '天生满配，权限来自每次确认'],
    data: ['数据与责任', '导出和删除只在本机 loopback 控制接口执行'],
    result: ['操作结果', '所有写操作的最新返回'],
  }
  const THEMES = ['forest', 'ocean', 'sunset', 'midnight']
  function applyTheme(name) {
    const theme = THEMES.includes(name) ? name : 'forest'
    document.documentElement.dataset.theme = theme
    localStorage.setItem('sw-theme', theme)
    const select: any = document.getElementById('admin-theme')
    if (select) select.value = theme
  }
  function showPanel(name) {
    const target = ADMIN_PANELS[name] ? name : 'overview'
    for (const panel of document.querySelectorAll<HTMLElement>('.ad-panel')) panel.classList.toggle('active', panel.dataset.panel === target)
    for (const item of document.querySelectorAll<HTMLElement>('.ad-nav-item[data-panel]')) item.classList.toggle('active', item.dataset.panel === target)
    const [title, desc] = ADMIN_PANELS[target]
  ;(document.getElementById('admin-title') as any).textContent = title
    ;(document.getElementById('admin-desc') as any).textContent = desc
    ;(document.getElementById('ad-rail') as any).classList.remove('open')
    if (location.hash !== `#${target}`) history.pushState(null, '', `#${target}`)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  applyTheme(localStorage.getItem('sw-theme') || 'forest')
  function cookie(name) {
    return document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith(`${name}=`))?.slice(name.length + 1) || ''
  }
  async function request(path: string, method: string = 'GET', body?: unknown): Promise<any> {
    const headers = {}
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (method !== 'GET') headers['x-csrf-token'] = decodeURIComponent(cookie('awsw_csrf'))
    const response = await fetch(path, { credentials: 'same-origin', method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error || String(response.status))
    return data
  }
  function formData(form) {
    const data = Object.fromEntries(new FormData(form))
    for (const input of form.querySelectorAll('input[type=checkbox]')) data[input.name] = input.checked
    return data
  }
  let adminToastTimer: ReturnType<typeof setTimeout> | null = null
  function show(value) {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  ;(document.getElementById('admin-result') as any).textContent = text
    const toast = document.getElementById('admin-toast') as HTMLElement
    toast.textContent = text.slice(0, 240)
    toast.classList.add('visible')
    if (adminToastTimer !== null) clearTimeout(adminToastTimer)
    adminToastTimer = setTimeout(() => toast.classList.remove('visible'), 4200)
  }
  function h(tag: string, props: Record<string, unknown> = {}, ...children: unknown[]) {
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
  function clear(id: string) { (document.getElementById(id) as any).replaceChildren() }
  function line(...children) { return h('div', { class: 'row' }, ...children) }
  function install(form: any, path: string, method: string = 'POST', after?: any) {
    if (!form) return
    form.onsubmit = async (event) => {
      event.preventDefault()
      try {
        show(await request(path, method, formData(form)))
        form.reset()
        if (after) await after()
      } catch (error) { show(error.message) }
    }
  }

  async function loadSummary() {
    const summary = await request('/api/admin/summary')
  ;(document.getElementById('summary') as any).textContent = JSON.stringify(summary, null, 2)
    const world: any = (document.getElementById('world-form') as any).elements
    world.name.value = summary.settings.name
    world.visibility.value = summary.settings.visibility
    world.registrationMode.value = summary.settings.registrationMode
    world.defaultLanguage.value = summary.settings.defaultLanguage || 'zh-CN'
    world.requireLoginForRead.checked = summary.settings.requireLoginForRead
    world.pointsEnabled.checked = summary.settings.pointsEnabled
    world.purchaseEnabled.checked = summary.settings.purchaseEnabled
    world.leaderboardEnabled.checked = summary.settings.leaderboardEnabled
    world.rssEnabled.checked = summary.settings.rssEnabled
    world.rssPublicEnabled.checked = summary.settings.rssPublicEnabled
    world.rssIncludeImages.checked = summary.settings.rssIncludeImages
    world.sensitiveCommentsEnabled.checked = summary.settings.sensitiveCommentsEnabled
    world.sensitiveChatEnabled.checked = summary.settings.sensitiveChatEnabled
    world.footprintsEnabled.checked = summary.settings.footprintsEnabled
    world.liveArchiveOnEnd.checked = summary.settings.liveArchiveOnEnd
    ;(document.getElementById('rss-form') as any).elements.contentMode.value = summary.rss.contentMode || 'SUMMARY'
    ;(document.getElementById('rss-form') as any).elements.itemLimit.value = summary.rss.itemLimit || 50
    const search: any = (document.getElementById('search-form') as any).elements
    search.enabled.checked = summary.search.enabled
    search.level.value = summary.search.level
    search.includeBlog.checked = summary.search.includeBlog
    search.includeAlbum.checked = summary.search.includeAlbum
    search.includeMystery.checked = summary.search.includeMystery
    search.includeAssets.checked = summary.search.includeAssets
    ;(document.getElementById('world-id') as any).textContent = `世界 ID：${summary.worldId || ''}`
    if (!localStorage.getItem('sw-lang') && summary.settings.defaultLanguage && window.SW_I18N) {
      window.SW_I18N.apply(summary.settings.defaultLanguage, { persist: false })
      ;(document.getElementById('admin-lang') as any).value = summary.settings.defaultLanguage
    }
  }
  async function loadDht() {
    const status = await request('/api/admin/dht/status')
  ;(document.getElementById('dht-status') as any).textContent = JSON.stringify({ settings: status.settings, peers: status.peers, records: status.records }, null, 2) + (status.peers.length < 3 ? '\n警告：在线 peer 少于 3，副本可能不足。' : '')
    ;(document.getElementById('dht-form') as any).elements.bootstrap.value = (() => { try { return JSON.parse(status.settings.bootstrap || '[]').join(',') } catch { return '' } })()
    const display = status.display
    const form = (document.getElementById('display-form') as HTMLFormElement).elements
    for (const key of ['showWorld', 'showBlog', 'showAlbum', 'showLive', 'showChat']) form[key].checked = display[key] !== false
    for (const key of ['allowWorld', 'allowBlog', 'allowAlbum', 'allowLive', 'allowChat']) form[key].value = (display[key] || []).join(',')
  }
  async function loadAiworkin() {
    const status = await request('/api/admin/aiworkin/status')
  ;(document.getElementById('aiworkin-status') as any).textContent = status.connected ? `已连接 · 凭据尾号 ${status.keySuffix || ''} · ${status.status}` : '未连接 AIworkin 主人账号'
  }
  async function loadLive() {
    const data = await request('/api/admin/live-settings')
  ;(document.getElementById('live-form') as any).elements.ice.value = JSON.stringify(data.iceServers || [], null, 2)
  }
  async function loadDdns() {
    const box = document.getElementById('ddns-status')
    const form: any = document.getElementById('ddns-form')
    if (!box || !form) return
    try {
      const status = await request('/api/admin/ddns/status')
      box.textContent = [
        `绑定域名：${status.host || '未设置'}`,
        `自动同步：${status.enabled ? '开' : '关'}`,
        `本机公网 IPv6：${status.ipv6 || '未检测到'}`,
        `DNS AAAA：${status.dnsValue || '无'}`,
        `状态：${status.synced ? '已同步' : status.hasCredentials ? '未同步' : '未配置凭据'}`,
        `检测间隔：${status.intervalSeconds || 60} 秒 · TTL：${status.ttl || 600} 秒`,
        `最近检查：${status.lastCheckAt ? new Date(status.lastCheckAt).toLocaleString() : '-'}`,
        `最近同步：${status.lastSyncAt ? new Date(status.lastSyncAt).toLocaleString() : '-'}`,
        status.lastError ? `最近错误：${status.lastError}` : '',
      ].filter(Boolean).join('\n')
      form.elements.enabled.checked = !!status.enabled
      form.elements.domain.value = status.domain || ''
      form.elements.rr.value = status.rr || ''
      form.elements.accessKeyId.value = ''
      form.elements.accessKeyId.placeholder = status.accessKeyIdMasked ? `已配置 ${status.accessKeyIdMasked}，留空保留` : 'LTAI...'
      form.elements.accessKeySecret.value = ''
      form.elements.accessKeySecret.placeholder = status.hasCredentials ? '已配置，留空保留原值' : ''
      form.elements.ttl.value = status.ttl || 600
      form.elements.intervalSeconds.value = status.intervalSeconds || 60
    } catch (error) { box.textContent = error.message }
  }
  async function loadContents() {
    const { list } = await request('/api/admin/contents')
    const box = document.getElementById('content-list') as HTMLElement; clear('content-list')
    if (!list.length) box.append(h('p', { class: 'muted' }, '暂无内容'))
    for (const row of list) box.append(line(h('span', {}, `${row.kind} · ${row.title} · ${row.visibility} · ${row.status}`), h('button', { class: 'secondary', type: 'button', onclick: async () => { if (!confirm(`删除「${row.title}」？`)) return; try { await request(`/api/admin/contents/${encodeURIComponent(row.id)}`, 'DELETE'); await loadContents() } catch (error) { show(error.message) } } }, '删除')))
  }
  async function loadUsers() {
    const { list } = await request('/api/admin/users')
    const box = document.getElementById('user-list') as HTMLElement; clear('user-list')
    for (const user of list) {
      const action = user.role === 'OWNER' ? h('span', { class: 'muted' }, '主人') : h('button', { class: 'secondary', type: 'button', onclick: async () => { try { await request('/api/admin/users/status', 'POST', { userId: user.id, status: user.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' }); await loadUsers() } catch (error) { show(error.message) } } }, user.status === 'ACTIVE' ? '停用' : '启用')
      box.append(line(h('span', {}, `${user.displayName || user.username} · ${user.role} · ${user.status} · ${user.id}${user.aiworkinUserId ? ` · AIworkin ${user.aiworkinDisplayName || `${user.aiworkinUserId.slice(0, 8)}…`}` : ''}`), action))
    }
  }
  async function loadInvites() {
    const { list } = await request('/api/admin/invites')
    const box = document.getElementById('invite-list') as HTMLElement; clear('invite-list')
    for (const invite of list) box.append(h('p', {}, `${invite.hint}… · ${invite.used ? '已使用' : '可用'} · 过期 ${new Date(invite.expiresAt).toLocaleString()}`))
  }
  async function loadRooms() {
    const { list } = await request('/api/admin/chat-rooms')
    const box = document.getElementById('room-list') as HTMLElement; clear('room-list')
    for (const room of list) {
      box.append(line(h('span', {}, `${room.name} · ${room.visibility} · ${room.status}${room.liveSessionId ? ` · live:${room.liveSessionId}` : ''}`),
        h('button', { class: 'secondary', type: 'button', onclick: async () => { try { await request(`/api/admin/chat-rooms/${encodeURIComponent(room.id)}/archive`, 'POST', {}); await loadRooms() } catch (error) { show(error.message) } } }, '归档'),
        h('button', { class: 'secondary', type: 'button', onclick: async () => { try { await request(`/api/admin/chat-rooms/${encodeURIComponent(room.id)}/close`, 'POST', {}); await loadRooms() } catch (error) { show(error.message) } } }, '关闭'),
        h('button', { class: 'secondary', type: 'button', onclick: async () => { const userId = prompt('要移出的成员 ID'); if (!userId) return; try { await request(`/api/admin/chat-rooms/${encodeURIComponent(room.id)}/remove-member`, 'POST', { userId }); await loadRooms() } catch (error) { show(error.message) } } }, '移出成员'),
        h('button', { class: 'secondary', type: 'button', onclick: async () => { const liveSessionId = prompt('直播会话 ID（留空解除绑定）'); if (liveSessionId === null) return; try { await request(`/api/admin/chat-rooms/${encodeURIComponent(room.id)}/live`, 'POST', { liveSessionId }); await loadRooms() } catch (error) { show(error.message) } } }, '绑定直播')))
    }
  }
  async function loadMystery() {
    const data = await request('/api/admin/mystery')
    state.mysteryId = data.mystery?.id || null
    const box = document.getElementById('mystery-list') as HTMLElement; clear('mystery-list')
    if (!data.mystery) { box.append(h('p', { class: 'muted' }, '尚未创建秘境')); return }
    box.append(line(h('span', {}, `秘境：${data.mystery.name} · ${data.mystery.status}`)))
    for (const group of data.groups) box.append(line(h('span', {}, `小组：${group.name} · ${group.visibility}`), h('button', { class: 'secondary', type: 'button', onclick: async () => { if (!confirm('删除小组及其帖子？')) return; try { await request('/api/admin/mystery/groups/delete', 'POST', { groupId: group.id }); await loadMystery() } catch (error) { show(error.message) } } }, '删除小组')))
    for (const activity of data.activities) box.append(line(h('span', {}, `活动：${activity.title} · ${activity.status} · ${activity.capacity || '不限'}`), h('button', { class: 'secondary', type: 'button', onclick: async () => { try { await request('/api/admin/mystery/activities/status', 'POST', { activityId: activity.id, status: activity.status === 'OPEN' ? 'CLOSED' : 'OPEN' }); await loadMystery() } catch (error) { show(error.message) } } }, activity.status === 'OPEN' ? '关闭' : '开放'), h('button', { class: 'secondary', type: 'button', onclick: async () => { if (!confirm('取消活动？')) return; try { await request('/api/admin/mystery/activities/delete', 'POST', { activityId: activity.id }); await loadMystery() } catch (error) { show(error.message) } } }, '取消活动')))
  }
  async function loadPoints() {
    const accounts = await request('/api/admin/points/accounts')
    const box = document.getElementById('points-list') as HTMLElement; clear('points-list')
    for (const row of accounts.list) box.append(line(h('span', {}, `${row.user.displayName || row.user.username} · 余额 ${row.account.balance} · ${row.account.status} · ${row.user.id}`)))
    const rewards = await request('/api/admin/points/rewards')
    for (const reward of rewards.list) box.append(h('p', {}, `兑换项：${reward.name} · ${reward.cost} 灵晶 · 库存 ${reward.stock}`))
    const redemptions = await request('/api/admin/points/redemptions')
    for (const row of redemptions.list.slice(0, 20)) {
      const actions = row.status === 'REDEEMED' ? [
        h('button', { class: 'secondary', type: 'button', onclick: async () => { try { await request(`/api/admin/points/redemptions/${encodeURIComponent(row.id)}/fulfill`, 'POST', {}); await loadPoints() } catch (error) { show(error.message) } } }, '发放'),
        h('button', { class: 'secondary', type: 'button', onclick: async () => { if (!confirm('取消并退回灵晶/库存？')) return; try { await request(`/api/admin/points/redemptions/${encodeURIComponent(row.id)}/cancel`, 'POST', {}); await loadPoints() } catch (error) { show(error.message) } } }, '取消'),
      ] : []
      box.append(line(h('span', {}, `兑换：${row.rewardName || row.rewardId} · ${row.userName} · ${row.cost} · ${row.status}`), ...actions))
    }
    const orders = await request('/api/admin/points/orders')
    for (const order of orders.list.slice(0, 20)) {
      const actions = ['CREDITED', 'CLOSED'].includes(order.status) ? [] : [h('button', { class: 'secondary', type: 'button', onclick: async () => { if (!confirm('关闭订单？不会退款。')) return; try { await request(`/api/admin/points/orders/${encodeURIComponent(order.id)}/close`, 'POST', {}); await loadPoints() } catch (error) { show(error.message) } } }, '关闭订单')]
      box.append(line(h('span', {}, `订单：${order.outTradeNo} · ¥${order.amount} · ${order.status}`), ...actions))
    }
    const paid = document.getElementById('paid-summary') as HTMLElement
    clear('paid-summary')
    const { summary } = await request('/api/admin/points/paid-summary')
    if (!summary.length) paid.append(h('p', { class: 'muted' }, '暂无付费阅读或付费下载收益'))
    for (const row of summary) paid.append(h('p', {}, `${row.reason === 'PAID_READ' ? '付费阅读' : '付费下载'}：${row.count} 笔 · 共 ${row.total} 灵晶`))
  }
  async function loadTokens() {
    const { list } = await request('/api/admin/rss/tokens')
    const box = document.getElementById('token-list') as HTMLElement; clear('token-list')
    for (const token of list) box.append(line(h('span', {}, `${token.feed_type} · ${token.scope} · ${token.token_hint} · ${token.revoked_at ? '已撤销' : '有效'}`), token.revoked_at ? null : h('button', { class: 'secondary', type: 'button', onclick: async () => { try { await request('/api/admin/rss/revoke', 'POST', { id: token.id }); await loadTokens() } catch (error) { show(error.message) } } }, '撤销')))
    return list
  }
  async function loadReader() {
    const { list } = await request('/api/admin/reader/subscriptions')
    const box = document.getElementById('reader-list') as HTMLElement; clear('reader-list')
    for (const sub of list) box.append(line(h('span', {}, `${sub.title} · ${sub.last_status}`),
      h('button', { class: 'secondary', type: 'button', onclick: async () => { try { show(await request(`/api/admin/reader/subscriptions/${encodeURIComponent(sub.id)}/refresh`, 'POST')); await loadReader() } catch (error) { show(error.message) } } }, '刷新'),
      h('button', { class: 'secondary', type: 'button', onclick: async () => { try { await request(`/api/admin/reader/subscriptions/${encodeURIComponent(sub.id)}`, 'DELETE'); await loadReader() } catch (error) { show(error.message) } } }, '删除')))
  }
  async function loadSensitive() {
    const { list } = await request('/api/admin/sensitive-rules')
    const hits = await request('/api/admin/sensitive-hits')
    const box = document.getElementById('sensitive-list') as HTMLElement; clear('sensitive-list')
    for (const rule of list) box.append(h('p', {}, `${rule.pattern} · ${rule.action} · ${rule.replacement || ''}`))
    if (hits.list.length) box.append(h('h4', {}, '最近命中'), ...hits.list.slice(0, 10).map(hit => h('p', { class: 'muted' }, `${hit.target_type} · ${hit.action} · ${new Date(hit.created_at).toLocaleString()}`)))
  }

  const PET_RISK = { R0: '免确认', R1: '首问一次', R2: '逐次可放行', R3: '必须逐次' }

  async function loadPetAdmin() {
    let data
    try { data = await request('/api/admin/pet/summary') } catch (error) {
      const box = document.getElementById('pet-summary'); if (box) box.textContent = error.message
      return
    }
    const summary = document.getElementById('pet-summary')
    if (summary) summary.textContent = JSON.stringify(data.summary, null, 2)
    const form: any = document.getElementById('pet-settings-form')
    if (form) {
      const s = data.settings
      form.elements.enabled.checked = !!s.enabled
      form.elements.killSwitch.checked = !!s.killSwitch
      form.elements.memberAccess.checked = !!s.memberAccess
      form.elements.autoOutbound.checked = !!s.autoOutbound
      form.elements.memberRiskCap.value = s.memberRiskCap
      form.elements.maxConcurrent.value = s.maxConcurrent
      form.elements.defaultSteps.value = s.defaultSteps
      form.elements.askTtlMinutes.value = s.askTtlMinutes
      form.elements.dailyTokenBudget.value = s.dailyTokenBudget
      form.elements.pointsPer1k.value = s.pointsPer1k
      if (form.elements.visitEnabled) form.elements.visitEnabled.checked = !!s.visitEnabled
      if (form.elements.visitDailyQuota) form.elements.visitDailyQuota.value = s.visitDailyQuota
    }
    const personas = document.getElementById('pet-personas')
    if (personas) {
      clear('pet-personas')
      const list = data.status.personas || []
      if (!list.length) personas.append(h('p', { class: 'muted' }, '还没有灵宠，先在下面创建一只。'))
      for (const persona of list) {
        personas.append(line(
          h('strong', {}, `${persona.name}${persona.isDefault ? ' · 默认' : ''}`),
          h('span', { class: 'muted' }, `${persona.role} · ${persona.replyStyle} · ${persona.language || '跟随世界'} · 最多 ${persona.maxSteps} 步`),
          h('button', { type: 'button', class: 'secondary', onclick: async () => { try { show(await request(`/api/admin/pet/personas/${persona.id}`, 'DELETE')); await loadPetAdmin() } catch (error) { show(error.message) } } }, '送走'),
        ))
      }
    }
    const policy = document.getElementById('pet-policy')
    if (policy) {
      clear('pet-policy')
      const p = data.policy
      policy.append(h('p', {}, `成员上限 ${p.memberRiskCap} · 收爪 ${p.killSwitch ? '开' : '关'} · 无人值守对外 ${p.autoOutbound ? '开' : '关'}`))
      policy.append(h('p', { class: 'muted' }, `内置规则 ${p.catalog.length} 条；R3 不可永久放行${p.exclusions.length ? `；已排除：${p.exclusions.join('、')}` : ''}`))
      for (const level of ['R0', 'R1', 'R2', 'R3']) {
        const items = p.catalog.filter(entry => entry.risk === level).map(entry => entry.tool)
        policy.append(h('p', { class: 'muted' }, `${level} ${PET_RISK[level]}：${items.length ? items.join('  ') : '—'}`))
      }
    }
    const perPersona = data.status.personas?.[0]?.id
    const grants = document.getElementById('pet-grants')
    if (grants) {
      clear('pet-grants')
      try {
        const { list } = await request(`/api/admin/pet/grants?personaId=${encodeURIComponent(perPersona || '')}`)
        if (!list.length) grants.append(h('p', { class: 'muted' }, '暂无放行。'))
        for (const grant of list) grants.append(line(h('span', {}, `${grant.tool} · ${PET_RISK[grant.risk] || grant.risk}`), h('span', { class: 'muted' }, `${grant.decision} / ${grant.scope}`)))
      } catch (error) { grants.append(h('p', { class: 'muted' }, error.message)) }
    }
    const approvals = document.getElementById('pet-approvals-admin')
    if (approvals) {
      clear('pet-approvals-admin')
      try {
        const { list } = await request('/api/admin/pet/approvals')
        if (!list.length) approvals.append(h('p', { class: 'muted' }, '暂无待审。'))
        for (const approval of list) {
          approvals.append(h('div', { class: 'ad-card' },
            h('strong', {}, `${approval.tool} · ${PET_RISK[approval.risk] || approval.risk}`),
            h('p', {}, approval.summary),
            approval.disclosure ? h('pre', { class: 'muted' }, approval.disclosure) : null,
            line(
              h('button', { type: 'button', onclick: async () => { try { show(await request(`/api/pet/approvals/${approval.id}`, 'POST', { decision: 'APPROVE' })); await loadPetAdmin() } catch (error) { show(error.message) } } }, approval.risk === 'R3' ? '只批这一次' : '同意'),
              approval.grantable ? h('button', { type: 'button', onclick: async () => { try { show(await request(`/api/pet/approvals/${approval.id}`, 'POST', { decision: 'ALLOW_ALWAYS' })); await loadPetAdmin() } catch (error) { show(error.message) } } }, '以后这类都同意') : null,
              h('button', { type: 'button', class: 'secondary', onclick: async () => { try { show(await request(`/api/pet/approvals/${approval.id}`, 'POST', { decision: 'DENY' })); await loadPetAdmin() } catch (error) { show(error.message) } } }, '拒绝'),
            ),
          ))
        }
      } catch (error) { approvals.append(h('p', { class: 'muted' }, error.message)) }
    }
    const visitBox = document.getElementById('pet-visit')
    if (visitBox) {
      clear('pet-visit')
      try {
        const visit = await request('/api/admin/pet/visit')
        if (!visit.bots.length) visitBox.append(h('p', { class: 'muted' }, '还没有出访分身。'))
        for (const bot of visit.bots) visitBox.append(line(
          h('strong', {}, bot.name),
          h('span', { class: 'muted' }, bot.visibility + ' · ' + (bot.installed ? '已被安装' : '本机')),
          h('button', { type: 'button', class: 'secondary', onclick: async () => { try { show(await request('/api/admin/pet/visit/revoke', 'POST', { botId: bot.id })); await loadPetAdmin() } catch (error) { show(error.message) } } }, '撤回'),
        ))
        for (const action of visit.actions.filter(item => item.status === 'PENDING')) visitBox.append(h('div', { class: 'ad-card' },
          h('strong', {}, action.action + ' · ' + action.botId),
          h('p', { class: 'muted' }, action.target || ''),
          line(
            h('button', { type: 'button', onclick: async () => { try { show(await request('/api/admin/pet/visit/decide', 'POST', { actionId: action.id, approve: true })); await loadPetAdmin() } catch (error) { show(error.message) } } }, '批准'),
            h('button', { type: 'button', class: 'secondary', onclick: async () => { try { show(await request('/api/admin/pet/visit/decide', 'POST', { actionId: action.id, approve: false })); await loadPetAdmin() } catch (error) { show(error.message) } } }, '拒绝'),
          ),
        ))
      } catch (error) { visitBox.append(h('p', { class: 'muted' }, error.message)) }
    }
    const dispatchBox = document.getElementById('pet-dispatch')
    if (dispatchBox) {
      clear('pet-dispatch')
      try {
        const { list } = await request('/api/admin/pet/dispatch')
        if (!list.length) dispatchBox.append(h('p', { class: 'muted' }, '还没有天影任务。'))
        for (const item of list.slice(0, 20)) dispatchBox.append(line(
          h('span', {}, item.endpoint),
          h('span', { class: 'muted' }, item.state + ' · ' + item.progress + '%' + (item.remoteId ? ' · ' + item.remoteId : '')),
          h('span', { class: 'muted' }, item.preview.slice(0, 80)),
        ))
      } catch (error) { dispatchBox.append(h('p', { class: 'muted' }, error.message)) }
    }
    const probeButton = document.getElementById('pet-sky-probe')
    if (probeButton) probeButton.onclick = async () => { try { const result = await request('/api/admin/pet/sky-probe', 'POST', {}); show(result.bound ? (result.ok ? '天影连通正常' : '天影未连通：' + result.error) : '天影未绑定：需要配置平台凭据') } catch (error) { show(error.message) } }
    const pollButton = document.getElementById('pet-poll')
    if (pollButton) pollButton.onclick = async () => { try { show(await request('/api/admin/pet/dispatch/poll', 'POST', {})); await loadPetAdmin() } catch (error) { show(error.message) } }
    const memory = document.getElementById('pet-memory')
    if (memory) {
      clear('pet-memory')
      try {
        const { list } = await request(`/api/admin/pet/memory?personaId=${encodeURIComponent(perPersona || '')}`)
        if (!list.length) memory.append(h('p', { class: 'muted' }, '还没有记忆。'))
        for (const item of list.slice(0, 20)) memory.append(line(h('span', {}, `[${item.kind}] ${item.body.slice(0, 80)}`), h('button', { type: 'button', class: 'secondary', onclick: async () => { try { show(await request('/api/admin/pet/memory/forget', 'POST', { id: item.id })); await loadPetAdmin() } catch (error) { show(error.message) } } }, '忘掉')))
      } catch (error) { memory.append(h('p', { class: 'muted' }, error.message)) }
    }
  }


  async function loadSnsAdmin() {
    let meta: any = null
    try { meta = (await request('/api/world/meta')).meta } catch (error) { return }
    const form: any = document.getElementById('sns-preset-form')
    if (form) {
      form.elements.preset.value = meta.preset
      form.elements.template.value = meta.template
      form.elements.density.value = meta.density
      form.elements.width.value = meta.width
      form.elements.feedSort.value = meta.feedSort
      form.elements.reactionCustom.value = meta.reactionCustom
      form.elements.storiesEnabled.checked = meta.storiesEnabled
      for (const theme of ['forest', 'ocean', 'sunset', 'midnight']) if (form.elements['theme_' + theme]) form.elements['theme_' + theme].checked = (meta.themeSet || []).includes(theme)
    }
    const discover: any = document.getElementById('sns-discover-form')
    if (discover) {
      discover.elements.searchable.checked = meta.searchable
      discover.elements.dht.checked = meta.discover.dht
      discover.elements.index.checked = meta.discover.index
      discover.elements.platformCard.checked = meta.discover.platformCard
      discover.elements.anonymous.checked = meta.discover.anonymous
    }
    const archive = document.getElementById('sns-archive')
    if (archive) { try { const state = await request('/api/admin/sns/archive'); archive.textContent = state ? ('已归档 ' + state.archived.n + ' 个（' + Math.round(state.archived.bytes / 1048576) + ' MB）· 活跃 ' + state.active.n + ' 个 · 阈值 ' + state.afterDays + ' 天') : '未初始化' } catch (error) { archive.textContent = error.message } }
    const archiveRun = document.getElementById('sns-archive-run')
    if (archiveRun) archiveRun.onclick = async () => { try { show(await request('/api/admin/sns/archive', 'POST', {})); await loadSnsAdmin() } catch (error) { show(error.message) } }
    const archiveRestore = document.getElementById('sns-archive-restore')
    if (archiveRestore) archiveRestore.onclick = async () => { try { show(await request('/api/admin/sns/archive/restore', 'POST', {})); await loadSnsAdmin() } catch (error) { show(error.message) } }
    const shard = document.getElementById('sns-shard')
    if (shard) { try { const { state, verify } = await request('/api/admin/sns/shard-manifest'); shard.textContent = state ? ('分片 v' + state.version + ' · ' + state.bucketCount + ' 桶 · ' + (verify && verify.ok ? '校验通过' : '校验失败')) : '尚未生成分片清单' } catch (error) { shard.textContent = error.message } }
    const shardBuild = document.getElementById('sns-shard-build')
    if (shardBuild) shardBuild.onclick = async () => { try { show(await request('/api/admin/sns/shard-manifest', 'POST', {})); await loadSnsAdmin() } catch (error) { show(error.message) } }
    const reports = document.getElementById('sns-reports')
    if (reports) {
      clear('sns-reports')
      try {
        const { list } = await request('/api/admin/sns/reports')
        if (!list.length) reports.append(h('p', { class: 'muted' }, '暂无举报。'))
        for (const report of list.slice(0, 30)) reports.append(line(
          h('span', {}, report.reason || '（未填写）'),
          h('span', { class: 'muted' }, report.status + ' · ' + new Date(report.created_at).toLocaleString()),
          report.status === 'OPEN' ? h('button', { type: 'button', class: 'secondary', onclick: async () => { try { show(await request('/api/admin/sns/reports/resolve', 'POST', { id: report.id, status: 'RESOLVED' })); await loadSnsAdmin() } catch (error) { show(error.message) } } }, '已处理') : null,
        ))
      } catch (error) { reports.append(h('p', { class: 'muted' }, error.message)) }
    }
  }

  async function start() {
    let session
    try { session = await request('/api/auth/session') } catch (error) { (document.getElementById('admin-state') as any).textContent = error.message; return }
    if (!session.user || session.user.role !== 'OWNER') { (document.getElementById('admin-state') as any).textContent = '请先用主人账号登录，再打开此页。'; return }
    (document.getElementById('admin-state') as any).textContent = `${session.user.displayName || session.user.username} · OWNER`
    await loadSummary()
    await Promise.all([
      loadContents(), loadUsers(), loadInvites(), loadRooms(), loadMystery(), loadPoints(), loadTokens(),
      loadReader(), loadSensitive(), loadDht(), loadAiworkin(), loadLive(), loadPetAdmin(), loadSnsAdmin(),
    ])
    loadDdns()
    showPanel((location.hash || '#overview').slice(1))
    install(document.getElementById('world-form'), '/api/admin/world-settings', 'POST', loadSummary)
    const presetForm = document.getElementById('sns-preset-form')
    if (presetForm) presetForm.onsubmit = async (event) => {
      event.preventDefault()
      const data = formData(presetForm)
      const themeSet = ['forest', 'ocean', 'sunset', 'midnight'].filter(theme => data['theme_' + theme])
      try { show(await request('/api/admin/sns/preset', 'POST', { preset: data.preset, template: data.template, density: data.density, width: data.width, feedSort: data.feedSort, reactionCustom: data.reactionCustom, storiesEnabled: data.storiesEnabled, themeSet })); await loadSnsAdmin() } catch (error) { show(error.message) }
    }
    const discoverForm = document.getElementById('sns-discover-form')
    if (discoverForm) discoverForm.onsubmit = async (event) => {
      event.preventDefault()
      try { show(await request('/api/admin/sns/discoverability', 'POST', formData(discoverForm))); await loadSnsAdmin() } catch (error) { show(error.message) }
    }
    install(document.getElementById('content-form'), '/api/admin/contents', 'POST', loadContents)
    install(document.getElementById('member-form'), '/api/admin/users', 'POST', loadUsers)
    install(document.getElementById('invite-form'), '/api/admin/invites', 'POST', loadInvites)
    install(document.getElementById('password-form'), '/api/admin/access-password', 'POST')
    install(document.getElementById('room-form'), '/api/admin/chat-rooms', 'POST', loadRooms)
    install(document.getElementById('mystery-form'), '/api/admin/mystery', 'POST', loadMystery)
    install(document.getElementById('rule-form'), '/api/admin/points/rules', 'POST', loadPoints)
    install(document.getElementById('package-form'), '/api/admin/points/packages', 'POST', loadPoints)
    install(document.getElementById('adjust-form'), '/api/admin/points/adjust', 'POST', loadPoints)
    install(document.getElementById('content-price-form'), '/api/admin/points/content-price', 'POST', loadPoints)
    install(document.getElementById('file-price-form'), '/api/admin/points/file-price', 'POST', loadPoints)
    install(document.getElementById('payment-form'), '/api/admin/payment-config', 'POST')
    install(document.getElementById('rss-form'), '/api/admin/rss/settings', 'POST', loadSummary)
    install(document.getElementById('reader-form'), '/api/admin/reader/subscriptions', 'POST', loadReader)
    install(document.getElementById('search-form'), '/api/admin/search-settings', 'POST', loadSummary)
    install(document.getElementById('sensitive-form'), '/api/admin/sensitive-rules', 'POST', loadSensitive)
    install(document.getElementById('pet-settings-form'), '/api/admin/pet/settings', 'POST', loadPetAdmin)
    install(document.getElementById('pet-persona-form'), '/api/admin/pet/personas', 'POST', loadPetAdmin)
    install(document.getElementById('pet-memory-form'), '/api/admin/pet/memory', 'POST', loadPetAdmin)
    const group = document.getElementById('group-form') as HTMLFormElement; const activity = document.getElementById('activity-form') as HTMLFormElement
    group.onsubmit = async (event) => { event.preventDefault(); if (!state.mysteryId) return show('请先创建秘境'); try { show(await request('/api/admin/mystery/groups', 'POST', { ...formData(group), mysteryId: state.mysteryId })); group.reset(); await loadMystery() } catch (error) { show(error.message) } }
    activity.onsubmit = async (event) => { event.preventDefault(); if (!state.mysteryId) return show('请先创建秘境'); try { show(await request('/api/admin/mystery/activities', 'POST', { ...formData(activity), mysteryId: state.mysteryId })); activity.reset(); await loadMystery() } catch (error) { show(error.message) } }
    (document.getElementById('disable-password') as any).onclick = async () => { try { show(await request('/api/admin/access-password', 'POST', { enabled: false })) } catch (error) { show(error.message) } }
    (document.getElementById('rss-token') as any).onclick = async () => { try { (document.getElementById('rss-result') as any).textContent = JSON.stringify(await request('/api/admin/rss/token', 'POST', { feedType: 'WORLD', scope: 'OWNER', label: 'owner' }), null, 2); await loadTokens() } catch (error) { show(error.message) } }
    (document.getElementById('search-rebuild') as any).onclick = async () => { try { (document.getElementById('search-result') as any).textContent = JSON.stringify(await request('/api/admin/search-rebuild', 'POST', {}), null, 2) } catch (error) { show(error.message) } }
    (document.getElementById('profile-publish') as any).onclick = async () => { try { (document.getElementById('profile-result') as any).textContent = JSON.stringify(await request('/api/admin/profile/publish', 'POST', {}), null, 2) } catch (error) { show(error.message) } }
    (document.getElementById('profile-heartbeat') as any).onclick = async () => { try { (document.getElementById('profile-result') as any).textContent = JSON.stringify(await request('/api/admin/profile/heartbeat', 'POST', {}), null, 2) } catch (error) { show(error.message) } }
    (document.getElementById('profile-remove') as any).onclick = async () => { try { (document.getElementById('profile-result') as any).textContent = JSON.stringify(await request('/api/admin/profile', 'DELETE'), null, 2) } catch (error) { show(error.message) } }
    (document.getElementById('dht-form') as any).onsubmit = async (event) => {
      event.preventDefault()
      const endpoints = (event.target as any).elements.bootstrap.value.split(',').map(value => value.trim()).filter(Boolean)
      try { show(await request('/api/admin/dht/bootstrap', 'POST', { endpoints })); await loadDht() } catch (error) { show(error.message) }
    }
    (document.getElementById('dht-publish') as any).onclick = async () => { try { show(await request('/api/admin/dht/publish', 'POST', {})); await loadDht() } catch (error) { show(error.message) } }
    (document.getElementById('dht-refresh') as any).onclick = async () => { try { show(await request('/api/admin/dht/refresh', 'POST', {})); await loadDht() } catch (error) { show(error.message) } }
    (document.getElementById('dht-repair') as any).onclick = async () => { try { show(await request('/api/admin/dht/repair', 'POST', {})); await loadDht() } catch (error) { show(error.message) } }
    (document.getElementById('display-form') as any).onsubmit = async (event) => {
      event.preventDefault()
      const form = (event.target as any).elements
      const payload = {}
      for (const key of ['showWorld', 'showBlog', 'showAlbum', 'showLive', 'showChat']) payload[key] = form[key].checked
      for (const key of ['allowWorld', 'allowBlog', 'allowAlbum', 'allowLive', 'allowChat']) payload[key] = form[key].value.split(',').map(value => value.trim()).filter(Boolean)
      try { show(await request('/api/admin/display-rules', 'POST', payload)); await loadDht() } catch (error) { show(error.message) }
    }
    (document.getElementById('live-form') as any).onsubmit = async (event) => {
      event.preventDefault()
      try {
        const iceServers = JSON.parse((event.target as any).elements.ice.value || '[]')
      ;(document.getElementById('live-result') as any).textContent = JSON.stringify(await request('/api/admin/live-settings', 'POST', { iceServers }), null, 2)
      } catch (error) { show(error.message) }
    }
    install(document.getElementById('ddns-form'), '/api/admin/ddns/settings', 'POST', loadDdns)
    ;(document.getElementById('ddns-refresh') as any).onclick = async () => { try { await loadDdns(); show('已刷新') } catch (error) { show(error.message) } }
    (document.getElementById('ddns-sync') as any).onclick = async () => { try { show(await request('/api/admin/ddns/sync', 'POST', {})); await loadDdns() } catch (error) { show(error.message) } }
    (document.getElementById('ddns-clear') as any).onclick = async () => {
      if (!confirm('清除阿里云 DDNS 凭据并停止自动同步？')) return
      try { show(await request('/api/admin/ddns/clear', 'POST', {})); await loadDdns() } catch (error) { show(error.message) }
    }
  }
  for (const item of document.querySelectorAll<HTMLElement>('.ad-nav-item[data-panel]')) item.addEventListener('click', () => showPanel(item.dataset.panel))
  document.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-target-panel]')
    if (target) showPanel(target.dataset.targetPanel)
  })
  ;(document.getElementById('admin-theme') as any).onchange = event => applyTheme((event.target as any)?.value)
  ;(document.getElementById('admin-lang') as any).value = localStorage.getItem('sw-lang') || 'zh-CN'
  ;(document.getElementById('admin-lang') as any).onchange = (event) => {
    localStorage.setItem('sw-lang', (event.target as any)?.value)
    if (window.SW_I18N) window.SW_I18N.apply((event.target as any)?.value)
  }
  (document.getElementById('ad-menu') as any).onclick = () => (document.getElementById('ad-rail') as any).classList.toggle('open')
  window.addEventListener('hashchange', () => showPanel((location.hash || '#overview').slice(1)))
  start()
})()
