(function () {
// 页面状态随接口返回自由增减，按 any 访问。
  const state: any = { thread: null }
  const $ = (id: string) => document.getElementById(id) as any
  const headers = { 'x-awbot-session-token': window.__CONTROL_TOKEN__ || '', 'content-type': 'application/json' }
  async function request(path: string, method: string = 'GET', body?: unknown): Promise<any> {
    const response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error || String(response.status))
    return data
  }
  function h(tag, props = {}, ...children) {
    const node = document.createElement(tag)
    for (const [key, value] of Object.entries(props)) { if (key.startsWith('on')) node.addEventListener(key.slice(2), value); else if (value !== undefined && value !== null) node.setAttribute(key, value) }
    for (const child of children.flat()) {
      if (child === null || child === undefined) continue
      node.append(child instanceof Node ? child : document.createTextNode(String(child)))
    }
    return node
  }
  function show(value) { $('notice').textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2) }
  async function loadStatus() {
    const status = await request('/api/control/aiworkin/status')
    $('status').textContent = status.connected ? `已连接 · 凭据尾号 ${status.keySuffix || ''} · ${status.status}` : '未连接 AIworkin 主人账号'
    if (!status.connected) { $('threads').replaceChildren(h('p', { class: 'muted' }, '连接后可读取会话')); $('mark-read').hidden = true; $('reply-form').hidden = true }
    return status
  }
  async function loadThreads() {
    const target = $('threads'); target.replaceChildren()
    try {
      const data = await request('/api/control/aiworkin/mail/threads')
      const list = Array.isArray(data) ? data : data.list || []
      if (!list.length) target.append(h('p', { class: 'muted' }, '暂无会话'))
      for (const thread of list) target.append(h('button', { class: 'room', type: 'button', onclick: () => openThread(thread) }, `${thread.subject || thread.title || thread.id}${thread.unreadCount ? ` · 未读 ${thread.unreadCount}` : ''}`))
    } catch (error) { target.append(h('p', { class: 'muted' }, error.message)) }
  }
  async function openThread(thread) {
    state.thread = thread
    try {
      const detail = await request(`/api/control/aiworkin/mail/threads/${encodeURIComponent(thread.id)}`)
      $('detail').textContent = JSON.stringify(detail, null, 2)
      $('mark-read').hidden = false
      $('reply-form').hidden = false
      const first = Array.isArray(detail.participants)
        ? detail.participants.find(row => row.userId && row.userId !== detail.ownerUserId)
        : null
      if (first?.userId) $('reply-form').elements.toUserId.value = first.userId
      if (thread.subject) $('reply-form').elements.subject.value = `Re: ${thread.subject}`
    } catch (error) { show(error.message) }
  }
  $('connect-form').onsubmit = async (event) => {
    event.preventDefault()
    try { show(await request('/api/control/aiworkin/connect', 'POST', { token: (event.target as any).elements.token.value })); event.target.reset(); await loadStatus(); await loadThreads() } catch (error) { show(error.message) }
  }
  $('disconnect').onclick = async () => { try { show(await request('/api/control/aiworkin/disconnect', 'POST', {})); await loadStatus(); $('threads').replaceChildren() } catch (error) { show(error.message) } }
  $('mark-read').onclick = async () => { if (!state.thread) return; try { show(await request(`/api/control/aiworkin/mail/threads/${encodeURIComponent(state.thread.id)}/read`, 'POST', {})); await loadThreads() } catch (error) { show(error.message) } }
  $('reply-form').onsubmit = async (event) => {
    event.preventDefault()
    try { show(await request('/api/control/aiworkin/mail/reply', 'POST', Object.fromEntries(new FormData(event.target)))); event.target.reset(); $('reply-form').hidden = true } catch (error) { show(error.message) }
  }
  loadStatus()
})()
