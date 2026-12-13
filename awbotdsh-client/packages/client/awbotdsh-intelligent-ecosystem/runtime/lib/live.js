const HOST = 'host'
const peer = value => typeof value === 'string' && /^[a-zA-Z0-9_:-]{8,80}$/.test(value)

export class LiveSignaling {
  constructor(store) {
    this.store = store
    this.db = store.db
  }

  status() {
    const active = this.db.prepare("SELECT id,title,mode,created_at FROM live_sessions WHERE status='LIVE' ORDER BY created_at DESC LIMIT 1").get()
    const viewers = active ? this.db.prepare('SELECT COUNT(*) AS count FROM live_viewers WHERE session_id=? AND last_seen_at>?').get(active.id, Date.now() - 60_000)?.count || 0 : 0
    return { active: !!active, sessionId: active?.id || null, title: active?.title || '', mode: active?.mode || null, viewers, supported: true, topology: 'direct-p2p', message: active ? '直播进行中' : '点击发起直播，与访客建立点对点连接' }
  }

  start(session, mode = 'LIVE') {
    this.store.transaction(() => {
      this.db.prepare("UPDATE live_sessions SET status='ENDED',ended_at=? WHERE status='LIVE'").run(Date.now())
      this.db.prepare("INSERT INTO live_sessions(id,title,status,mode,topology_json,created_at) VALUES(?,?,'LIVE',?,?,?)").run(session.id, String(session.title || '').slice(0, 120), mode === 'CALL' ? 'CALL' : 'LIVE', JSON.stringify({ type: 'direct-p2p' }), Date.now())
    })
    return this.status()
  }

  stop(sessionId) {
    const id = sessionId || this.status().sessionId
    if (!id) return { stopped: true }
    this.store.transaction(() => {
      this.db.prepare("UPDATE live_sessions SET status='ENDED',ended_at=? WHERE id=? AND status='LIVE'").run(Date.now(), id)
      this.db.prepare('DELETE FROM live_signals WHERE session_id=?').run(id)
      this.db.prepare('DELETE FROM live_viewers WHERE session_id=?').run(id)
    })
    return { stopped: true, ...this.status() }
  }

  join(sessionId, peerId, sender = false) {
    const active = this.db.prepare("SELECT id,mode FROM live_sessions WHERE id=? AND status='LIVE'").get(sessionId)
    if (!active) throw new Error('直播已结束')
    if (active.mode === 'CALL') {
      const cap = Math.max(2, Math.min(6, Number(this.store.setting('call_max_participants', '6')) || 6))
      const count = this.db.prepare('SELECT COUNT(*) AS n FROM live_viewers WHERE session_id=? AND last_seen_at>?').get(sessionId, Date.now() - 60_000).n
      const exists = this.db.prepare('SELECT 1 FROM live_viewers WHERE peer_id=? AND session_id=?').get(peerId, sessionId)
      if (!exists && count >= cap) throw new Error('连麦人数已满（上限 ' + cap + ' 人）')
    }
    if (!peer(peerId)) throw new Error('invalid peer id')
    this.db.prepare('INSERT INTO live_viewers(peer_id,session_id,created_at,last_seen_at) VALUES(?,?,?,?) ON CONFLICT(peer_id) DO UPDATE SET last_seen_at=excluded.last_seen_at').run(peerId, sessionId, Date.now(), Date.now())
    return { sessionId, peerId, sender }
  }

  leave(sessionId, peerId) {
    this.send(sessionId, peerId, HOST, 'leave', {})
    this.db.prepare('DELETE FROM live_viewers WHERE peer_id=? AND session_id=?').run(peerId, sessionId)
    return { left: true }
  }

  send(sessionId, senderPeerId, recipientPeerId, kind, payload) {
    const active = this.db.prepare("SELECT id FROM live_sessions WHERE id=? AND status='LIVE'").get(sessionId)
    if (!active) throw new Error('直播已结束')
    if ((senderPeerId !== HOST && !peer(senderPeerId)) || (recipientPeerId !== HOST && !peer(recipientPeerId)) || !['offer', 'answer', 'ice', 'leave'].includes(kind)) throw new Error('invalid signal')
    const mode = this.db.prepare('SELECT mode FROM live_sessions WHERE id=?').get(sessionId)?.mode
    if (senderPeerId !== HOST && recipientPeerId !== HOST && mode !== 'CALL') throw new Error('viewer-to-viewer signaling is not allowed')
    const known = senderPeerId === HOST || this.db.prepare('SELECT 1 FROM live_viewers WHERE peer_id=? AND session_id=?').get(senderPeerId, sessionId)
    if (!known) throw new Error('viewer has not joined')
    const serialized = JSON.stringify(payload || {})
    if (Buffer.byteLength(serialized) > 65_536) throw new Error('signal too large')
    this.db.prepare('INSERT INTO live_signals(session_id,sender_peer_id,recipient_peer_id,kind,payload_json,created_at) VALUES(?,?,?,?,?,?)').run(sessionId, senderPeerId, recipientPeerId, kind, serialized, Date.now())
    return { sent: true }
  }

  poll(sessionId, recipientPeerId, after = 0) {
    if (!sessionId || (recipientPeerId !== HOST && !peer(recipientPeerId))) throw new Error('invalid signal request')
    if (!this.db.prepare("SELECT id FROM live_sessions WHERE id=? AND status='LIVE'").get(sessionId)) throw new Error('直播已结束')
    if (recipientPeerId !== HOST && !this.db.prepare('SELECT 1 FROM live_viewers WHERE peer_id=? AND session_id=?').get(recipientPeerId, sessionId)) throw new Error('viewer has not joined')
    const cursor = Number.isSafeInteger(after) && after > 0 ? after : 0
    const rows = this.db.prepare('SELECT seq,sender_peer_id,recipient_peer_id,kind,payload_json FROM live_signals WHERE session_id=? AND recipient_peer_id=? AND seq>? ORDER BY seq LIMIT 100').all(sessionId, recipientPeerId, cursor)
    this.db.prepare('DELETE FROM live_signals WHERE session_id=? AND recipient_peer_id=? AND seq<=?').run(sessionId, recipientPeerId, rows.at(-1)?.seq || cursor)
    return { cursor: rows.at(-1)?.seq || cursor, messages: rows.map(row => ({ seq: row.seq, sender: row.sender_peer_id, kind: row.kind, ...JSON.parse(row.payload_json) })) }
  }
}


// OBS WHIP ingest with server-side forwarding. The encoder's media terminates
// here and each browser viewer gets its own downstream WebRTC connection, so a
// remote OBS computer needs only one reachable path (to this host) instead of
// one per viewer. RTP is forwarded without decoding or transcoding, which keeps
// this pure JavaScript and avoids a system media server.
export class WhipIngest {
  constructor(store, digest, options = {}) {
    this.store = store
    this.db = store.db
    this.digest = digest
    this.iceServers = options.iceServers || (() => [])
    this.PeerConnection = options.PeerConnection || null
    this.publisher = null
    this.viewers = new Map()
    this.tracks = []
    this.sessionId = null
  }

  active() {
    return this.db.prepare("SELECT id,status,created_at FROM whip_sessions WHERE status='LIVE' ORDER BY created_at DESC LIMIT 1").get() || null
  }

  requirePeerConnection() {
    if (!this.PeerConnection) throw new Error('媒体转发组件未接入')
  }

  async create(token, offerSdp) {
    this.requirePeerConnection()
    if (typeof offerSdp !== 'string' || !offerSdp.trim()) throw new Error('缺少 SDP offer')
    if (Buffer.byteLength(offerSdp) > 65_536) throw new Error('SDP offer 过大')
    if (this.active() || this.publisher) throw new Error('已有 OBS 推流进行中，请先在 OBS 停止推流')
    const id = 'whip_' + Math.random().toString(36).slice(2, 12)
    const pc = new this.PeerConnection({ iceServers: [] })
    pc.ontrack = (event) => {
      const track = event.track
      this.tracks.push(track)
      for (const viewer of this.viewers.values()) this.attach(viewer, track)
    }
    pc.onconnectionstatechange = () => {
      if (['failed', 'closed'].includes(pc.connectionState)) this.stop()
    }
    await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp })
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    this.publisher = pc
    this.sessionId = id
    this.store.transaction(() => {
      this.db.prepare('INSERT INTO whip_sessions(id,token_hash,offer_sdp,answer_sdp,status,created_at) VALUES(?,?,?,?,?,?)').run(id, this.digest(token), offerSdp, pc.localDescription.sdp, 'LIVE', Date.now())
      this.db.prepare('INSERT INTO live_sessions(id,title,status,mode,topology_json,created_at) VALUES(?,?,?,?,?,?)').run(id, 'OBS 直播', 'LIVE', 'LIVE', JSON.stringify({ type: 'whip-forward' }), Date.now())
    })
    return { id, status: 'LIVE', answer: pc.localDescription.sdp }
  }

  attach(viewer, track) {
    const existing = viewer.senders.find((sender) => sender.track?.kind === track.kind)
    if (existing) { existing.replaceTrack(track).catch(() => {}); return }
    const sender = viewer.pc.addTrack(track)
    viewer.senders.push(sender)
    track.onReceiveRtp.subscribe((rtp) => { sender.sendRtp(rtp).catch(() => {}) })
  }

  async join(peerId, offerSdp) {
    this.requirePeerConnection()
    if (!peer(peerId)) throw new Error('invalid peer id')
    if (!this.publisher || !this.active()) throw new Error('直播已结束')
    if (this.viewers.has(peerId)) this.leave(peerId)
    const pc = new this.PeerConnection({ iceServers: this.iceServers() })
    const viewer = { pc, senders: [] }
    this.viewers.set(peerId, viewer)
    for (const track of this.tracks) this.attach(viewer, track)
    await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp })
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    this.db.prepare('INSERT INTO live_viewers(peer_id,session_id,created_at,last_seen_at) VALUES(?,?,?,?) ON CONFLICT(peer_id) DO UPDATE SET last_seen_at=excluded.last_seen_at').run(peerId, this.sessionId, Date.now(), Date.now())
    return { sessionId: this.sessionId, answer: pc.localDescription.sdp, tracks: this.tracks.length }
  }

  async candidate(peerId, candidate) {
    const target = peerId === 'host' ? this.publisher : this.viewers.get(peerId)?.pc
    if (!target || !candidate) return { ok: false }
    await target.addIceCandidate(candidate)
    return { ok: true }
  }

  leave(peerId) {
    const viewer = this.viewers.get(peerId)
    if (!viewer) return { left: false }
    try { viewer.pc.close() } catch {}
    this.viewers.delete(peerId)
    this.db.prepare('DELETE FROM live_viewers WHERE peer_id=?').run(peerId)
    return { left: true }
  }

  stop() {
    const id = this.sessionId
    try { this.publisher?.close() } catch {}
    for (const viewer of this.viewers.values()) { try { viewer.pc.close() } catch {} }
    this.viewers.clear()
    this.tracks = []
    this.publisher = null
    this.sessionId = null
    if (id) this.store.transaction(() => {
      this.db.prepare("UPDATE whip_sessions SET status='ENDED',ended_at=? WHERE id=?").run(Date.now(), id)
      this.db.prepare("UPDATE live_sessions SET status='ENDED',ended_at=? WHERE id=?").run(Date.now(), id)
      this.db.prepare('DELETE FROM live_viewers WHERE session_id=?').run(id)
    })
    return { stopped: true }
  }

  info() {
    return this.publisher
      ? { active: true, sessionId: this.sessionId, viewers: this.viewers.size, tracks: this.tracks.length }
      : { active: false, sessionId: null, viewers: 0, tracks: 0 }
  }
}
