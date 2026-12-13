import { randomUUID } from 'node:crypto'

export class ControlPlane {
  constructor(baseUrl, getToken) { this.baseUrl = baseUrl.replace(/\/$/, ''); this.getToken = getToken }
  async request(path, options = {}) {
    const token = await this.getToken()
    if (!token) throw new Error('尚未配对 / not paired')
    const headers = new Headers(options.headers); headers.set('x-awbot-token', token); headers.set('content-type', 'application/json')
    const response = await fetch(`${this.baseUrl}${path}`, { ...options, headers, signal: AbortSignal.timeout(8000) })
    const body = await response.json().catch(() => null)
    if (!response.ok) throw new Error(body?.message || `platform ${response.status}`)
    return body?.data ?? body
  }
  async pair(code, name) {
    const response = await fetch(`${this.baseUrl}/awbot/small-world/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name }), signal: AbortSignal.timeout(8000) })
    const body = await response.json().catch(() => null)
    if (!response.ok || !body?.data?.token) throw new Error(body?.message || 'pairing failed')
    return body.data
  }
  config() { return this.request('/awbot/small-world/config') }
  heartbeat(body) { return this.request('/awbot/small-world/heartbeat', { method: 'PUT', body: JSON.stringify(body) }) }
  close() { return this.request('/awbot/small-world/close', { method: 'POST' }) }
  setVisibility(visibility) { return this.request('/awbot/small-world/visibility', { method: 'POST', body: JSON.stringify({ visibility }) }) }
  acquireLease(sessionId, mode, participants = [], clientLeaseId) { return this.request('/awbot/small-world/media/lease', { method: 'POST', body: JSON.stringify({ sessionId: clientLeaseId || sessionId, mode, otherUserIds: participants }) }) }
  renewLease(sessionId) { return this.request(`/awbot/small-world/media/lease/${encodeURIComponent(sessionId)}/renew`, { method: 'POST' }) }
  releaseLease(sessionId) { return this.request(`/awbot/small-world/media/lease/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }) }
  joinMeeting(meetingId, sessionId) { return this.request(`/awbot/small-world/media/meetings/${encodeURIComponent(meetingId)}/join`, { method: 'POST', body: JSON.stringify({ sessionId }) }) }
  startLive(body) { return this.request('/awbot/small-world/live', { method: 'POST', body: JSON.stringify(body) }) }
  mailbox(action, input = {}) { return this.request('/awbot/small-world/mailbox', { method: 'POST', body: JSON.stringify({ action, ...input }) }) }
  stopLive(sessionId) { return this.request(`/awbot/small-world/live/${encodeURIComponent(sessionId)}/close`, { method: 'POST' }) }
  reportRelay(sessionId, body) { return this.request(`/awbot/small-world/live/${encodeURIComponent(sessionId)}/relay`, { method: 'POST', body: JSON.stringify(body) }) }
  sendSignal(recipient, kind, ciphertext, expiresAt) { return this.sendEnvelope(recipient, kind, { ciphertext, expiresAt }) }
  sendEnvelope(recipient, kind, envelope) { return this.request('/awbot/small-world/signals', { method: 'POST', body: JSON.stringify({ toPeerId: recipient, kind, envelope, nonce: randomUUID() }) }) }
  async *pollSignals(signal) {
    while (!signal.aborted) {
      try { const peer = this.deviceId?.startsWith('device:') ? this.deviceId : `device:${this.deviceId}`; const data = await this.request(`/awbot/small-world/signals?peerId=${encodeURIComponent(peer)}`, { signal }); yield* (Array.isArray(data) ? data : data.messages || []) } catch (e) { if (!signal.aborted) yield { error: e.message } }
      await new Promise((resolve) => { const t = setTimeout(resolve, 3000); signal.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true }) })
    }
  }
}
