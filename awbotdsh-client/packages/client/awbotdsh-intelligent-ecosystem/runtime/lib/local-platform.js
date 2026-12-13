export class LocalPlatform {
  constructor(baseUrl, getToken, fetchImpl = fetch, getOwnerToken = null) {
    this.baseUrl = String(baseUrl || '').replace(/\/$/, '')
    this.getToken = getToken
    this.getOwnerToken = getOwnerToken
    this.fetchImpl = fetchImpl
  }
  async request(path, method = 'GET', body) {
    const token = await this.getToken()
    if (!token) throw new Error('尚未配对平台设备')
    const headers = { 'x-awbot-token': token, 'content-type': 'application/json' }
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) })
    const payload = await response.json().catch(() => null)
    if (!response.ok) { const error = new Error(payload?.message || `平台返回 ${response.status}`); error.status = response.status; error.code = payload?.code || null; throw error }
    return payload?.data ?? payload
  }
  async profileRequest(path, method = 'GET', body) {
    const ownerToken = await this.getOwnerToken?.();
    if (ownerToken) {
      const headers = { authorization: `Bearer ${ownerToken}`, accept: 'application/json' }
      if (body !== undefined) headers['content-type'] = 'application/json'
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) })
      if (response.ok) { const payload = await response.json().catch(() => null); return payload?.data ?? payload }
      if (![401, 403].includes(response.status)) {
        const payload = await response.json().catch(() => null)
        throw new Error(payload?.message || `平台返回 ${response.status}`)
      }
    }
    return this.request(path, method, body)
  }
  async mailRequest(path, method = 'GET', body) {
    const token = await this.getOwnerToken?.()
    if (!token) throw new Error('尚未连接 AIworkin 主人账号')
    const headers = { authorization: `Bearer ${token}`, accept: 'application/json' }
    if (body !== undefined) headers['content-type'] = 'application/json'
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) })
    const payload = await response.json().catch(() => null)
    if (!response.ok) { const error = new Error(payload?.message || `平台返回 ${response.status}`); error.status = response.status; error.code = payload?.code || null; throw error }
    return payload?.data ?? payload
  }
  async redeemBindCode(body) { return this.request('/sns/small-world/member-bindings/redeem', 'POST', body) }
  async aiChat(body) { return this.request('/sns/small-world/ai/chat', 'POST', body) }
  async aiModels(body) { return this.request('/sns/small-world/ai/models', 'POST', body) }
  async aiWeekly(body) { return this.request('/sns/small-world/ai/weekly', 'POST', body) }
  async aiContent(body) { return this.request('/sns/small-world/ai/content', 'POST', body) }
  async createChannelCard(body) { return this.profileRequest('/sns/small-world/channels', 'POST', body) }
  async listChannelCards() { return this.request('/sns/small-world/channels') }
  async cancelChannelCard(id) { return this.profileRequest(`/sns/small-world/channels/${encodeURIComponent(id)}`, 'DELETE') }
  async createEvent(body) { return this.profileRequest('/sns/small-world/events', 'POST', body) }
  async listEvents() { return this.request('/sns/small-world/events') }
  async cancelEvent(eventId) { return this.profileRequest(`/sns/small-world/events/${encodeURIComponent(eventId)}`, 'DELETE') }
  async worldEvents(worldId, after = 0) {
    return this.request(`/sns/small-world/world-events?worldId=${encodeURIComponent(worldId)}&after=${Number(after) || 0}`)
  }
  async ownerArticles(page = 1, pageSize = 20) {
    return this.mailRequest(`/sns/articles?mine=1&page=${Number(page) || 1}&pageSize=${Number(pageSize) || 20}`)
  }
  async notifySocial(body) { return this.profileRequest('/sns/small-world/social-notify', 'POST', body) }
  async profile() { return this.profileRequest('/sns/small-world/public-profile') }
  async publish(body) { return this.profileRequest('/sns/small-world/public-profile', 'PUT', body) }
  async heartbeat(body) { return this.profileRequest('/sns/small-world/public-profile/heartbeat', 'POST', body) }
  async remove() { return this.profileRequest('/sns/small-world/public-profile', 'DELETE') }
  async ownerMine() { return this.mailRequest('/sns/small-world/mine') }
  async publishArticle(input, remoteId = null) {
    return remoteId ? this.mailRequest(`/sns/articles/${encodeURIComponent(remoteId)}`, 'PUT', input) : this.mailRequest('/sns/articles', 'POST', input)
  }
  async mailThreads() { return this.mailRequest('/sns/mail/threads') }
  async mailThread(id) { return this.mailRequest(`/sns/mail/threads/${encodeURIComponent(id)}`) }
  async mailRead(id) { return this.mailRequest(`/sns/mail/threads/${encodeURIComponent(id)}/read`, 'POST', {}) }
  async mailReply(input = {}) { return this.mailRequest('/sns/mail/messages', 'POST', input) }
}