import { allocateTopology } from './topology.js'

export function detectHostCapabilities(ctx) {
  const services = []
  for (const key of ['dshGo', 'awbotMedia', 'media', 'camera', 'electron', 'shell', 'networkRepair']) {
    try { if (ctx.get?.(key)) services.push(key) } catch {}
  }
  const media = (() => { try { return ctx.get?.('awbotMedia') || ctx.get?.('media') } catch { return null } })()
  const panel = (() => { try { return ctx.get?.('dshGo')?.panel } catch { return null } })()
  return {
    services, panel: typeof panel === 'function',
    menu: typeof panel === 'function',
    camera: !!media && (typeof media.startCapture === 'function' || typeof media.getUserMedia === 'function'),
    electron: (() => { try { return !!ctx.get?.('electron') || (typeof process !== 'undefined' && !!process.versions?.electron) } catch { return false } })(),
    mediaAdapter: !!media && typeof media.startSession === 'function',
    structuredRepair: (() => { try { return typeof ctx.get?.('networkRepair')?.executeStructuredAction === 'function' } catch { return false } })(),
  }
}

export class MediaRoom {
  constructor(store, platform, adapter) { this.store = store; this.platform = platform; this.adapter = adapter; this.active = null; this.renewTimer = null }
  get status() {
    return { mode: this.active?.mode ?? null, active: !!this.active, supported: !!this.adapter && typeof this.adapter.startSession === 'function', message: this.active ? 'real session active' : (!this.adapter ? '宿主媒体适配器未检测到，实时操作已禁用。' : '空闲') }
  }
  async start(mode, options = {}) {
    if (this.active) throw new Error('当前已有实时媒体会话，请先结束')
    if (typeof this.adapter?.startSession !== 'function') throw new Error('宿主媒体适配器未接入，无法发起真实媒体')
    if (!['CALL', 'MEETING', 'LIVE'].includes(mode)) throw new Error('unsupported mode')
    const clientSessionId = `device:${this.store.get('device_id')}:${Date.now()}`
    const lease = mode === 'LIVE' ? await this.platform.startLive({
      title: String(options.title || '小世界直播').slice(0, 120),
      bitrateKbps: options.bitrateKbps || 4000,
      upstreamKbps: options.upstreamKbps || this.store.setting('upstream_kbps', '0'),
    }) : await this.platform.acquireLease(clientSessionId, mode, options.participants || [], clientSessionId)
    const sessionId = mode === 'LIVE' ? lease.id : lease.sessionId
    try {
      const session = await this.adapter.startSession({ ...options, mode, sessionId, leaseId: mode === 'LIVE' ? `live:${sessionId}` : sessionId, devicePeerId: this.store.get('device_peer_id'), platform: this.platform })
      if (!session || typeof session.stop !== 'function') throw new Error('host media adapter did not return a real session')
      this.active = { mode, sessionId, leaseId: mode === 'LIVE' ? `live:${sessionId}` : sessionId, session }
      this.renewTimer = setInterval(() => this.renew().catch(() => {}), 45000)
      this.renewTimer.unref?.()
      return { ok: true, mode, sessionId, hostExecuted: true, expiresAt: lease.expiresAt }
    } catch (error) { await this.release(mode, sessionId).catch(() => {}); throw error }
  }
  async joinMeeting(meetingId, options = {}) {
    if (this.active) throw new Error('当前已有实时媒体会话，请先结束')
    if (typeof this.adapter?.startSession !== 'function') throw new Error('宿主媒体适配器未接入，无法加入真实会议')
    const clientSessionId = `device:${this.store.get('device_id')}:${Date.now()}`
    const lease = await this.platform.joinMeeting(meetingId, clientSessionId)
    try {
      const session = await this.adapter.startSession({ ...options, mode: 'MEETING', meetingId, sessionId: lease.sessionId, leaseId: lease.sessionId, devicePeerId: this.store.get('device_peer_id'), platform: this.platform })
      if (!session || typeof session.stop !== 'function') throw new Error('host media adapter did not return a real session')
      this.active = { mode: 'MEETING', meetingId, sessionId: lease.sessionId, leaseId: lease.sessionId, session }
      this.renewTimer = setInterval(() => this.renew().catch(() => {}), 45000)
      this.renewTimer.unref?.()
      return { ok: true, mode: 'MEETING', meetingId, sessionId: lease.sessionId, hostExecuted: true, expiresAt: lease.expiresAt }
    } catch (error) { await this.platform.releaseLease(lease.sessionId).catch(() => {}); throw error }
  }
  async renew() {
    if (!this.active) return { renewed: false }
    const result = await this.platform.renewLease(this.active.leaseId)
    this.active.expiresAt = result.expiresAt
    return { renewed: true, expiresAt: result.expiresAt }
  }
  async release(mode, sessionId) {
    clearInterval(this.renewTimer); this.renewTimer = null
    if (mode === 'LIVE') return this.platform.stopLive(sessionId)
    return this.platform.releaseLease(sessionId)
  }
  async stop() {
    if (!this.active) return { ok: true, active: false }
    const { mode, sessionId, session } = this.active
    clearInterval(this.renewTimer); this.renewTimer = null; this.active = null
    try { await session.stop() } finally { await this.release(mode, sessionId) }
    return { ok: true, mode, hostExecuted: true }
  }
  relayPlan(measuredBps, bitrateBps) {
    if (!this.active) throw new Error('no active real media session')
    return allocateTopology({ rootCapacity: Math.min(8, Math.max(1, Math.floor(measuredBps * 0.36 / bitrateBps))), childCapacity: Math.min(4, Math.max(0, Math.floor(measuredBps * 0.36 / bitrateBps))) })
  }
}
