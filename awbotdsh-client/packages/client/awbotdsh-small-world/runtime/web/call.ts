(function () {
// 连麦（≤6 人）mesh：本页只做浏览器侧编排，信令走本地 /api/call，媒体不经平台。
  ;(function () {
  // 会话字段在加入连麦后才赋值，媒体流与定时器也随状态变化。
    const state: any = {
      sessionId: null, peerId: null, timer: null, after: 0, pcs: new Map(), stream: null, joined: false, seen: new Set(),
    }
    const $ = (id: string) => document.getElementById(id) as any

    function status(text) { const el = $('call-status'); if (el) el.textContent = text }
    function csrf() { return decodeURIComponent((document.cookie.split(';').map(v => v.trim()).find(v => v.startsWith('awsw_csrf=')) || '').slice('awsw_csrf='.length)) }
    async function api(path: string, method: string = 'GET', body?: unknown): Promise<any> {
      const headers = { 'content-type': 'application/json' }
      if (method !== 'GET') headers['x-csrf-token'] = csrf()
      const response = await fetch(path, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || String(response.status))
      return data
    }

    function tile(peerId, stream) {
      let video: any = document.querySelector('[data-call-peer="' + peerId + '"]')
      if (!video) {
        video = document.createElement('video')
        video.dataset.callPeer = peerId
        video.autoplay = true
        video.playsInline = true
        $('call-videos').append(video)
      }
      if (stream && video.srcObject !== stream) video.srcObject = stream
      return video
    }
    function drop(peerId) {
      const video = document.querySelector('[data-call-peer="' + peerId + '"]')
      if (video) video.remove()
      const pc = state.pcs.get(peerId)
      if (pc) { try { pc.close() } catch {} state.pcs.delete(peerId) }
    }

    function newPeer(peerId) {
      const pc = new RTCPeerConnection({ iceServers: [] })
      state.pcs.set(peerId, pc)
      for (const track of state.stream.getTracks()) pc.addTrack(track, state.stream)
      pc.onicecandidate = ({ candidate }) => { if (candidate) api('/api/call/signal', 'POST', { sessionId: state.sessionId, sender: state.peerId, recipient: peerId, kind: 'ice', payload: { candidate } }).catch(() => {}) }
      pc.ontrack = event => tile(peerId, event.streams[0])
      return pc
    }

    async function callPeer(peerId) {
      if (peerId === state.peerId || state.pcs.has(peerId)) return
      try {
        const pc = newPeer(peerId)
        const offer = await pc.createOffer()
        await pc.setLocalDescription(offer)
        await api('/api/call/signal', 'POST', { sessionId: state.sessionId, sender: state.peerId, recipient: peerId, kind: 'offer', payload: { offer: pc.localDescription } })
      } catch (error) { status(error.message) }
    }

    async function handle(message) {
      if (message.sender === state.peerId) return
      try {
        if (message.kind === 'offer') {
          const pc = state.pcs.get(message.sender) || newPeer(message.sender)
          await pc.setRemoteDescription(message.offer)
          await pc.setLocalDescription(await pc.createAnswer())
          await api('/api/call/signal', 'POST', { sessionId: state.sessionId, sender: state.peerId, recipient: message.sender, kind: 'answer', payload: { answer: pc.localDescription } })
        } else if (message.kind === 'answer') {
          const pc = state.pcs.get(message.sender); if (pc) await pc.setRemoteDescription(message.answer)
        } else if (message.kind === 'ice') {
          const pc = state.pcs.get(message.sender); if (pc) await pc.addIceCandidate(message.candidate).catch(() => {})
        } else if (message.kind === 'leave') {
          drop(message.sender)
        }
      } catch (error) { status(error.message) }
    }

    async function tick() {
      try {
        const inbox = await api('/api/call/poll?sessionId=' + encodeURIComponent(state.sessionId) + '&peer=' + encodeURIComponent(state.peerId) + '&after=' + state.after)
        state.after = inbox.cursor
        for (const message of inbox.messages) await handle(message)
        const info = await api('/api/call')
        for (const peerId of info.participants) {
          if (peerId === state.peerId || state.seen.has(peerId)) continue
          state.seen.add(peerId)
          await callPeer(peerId)
        }
        const present = new Set(info.participants)
        for (const peerId of [...state.pcs.keys()]) if (!present.has(peerId)) { drop(peerId); state.seen.delete(peerId) }
        status('连麦中 · ' + info.participants.length + '/' + info.cap + ' 人')
      } catch (error) { status(error.message) }
    }

    async function join() {
      if (!navigator.mediaDevices || !window.RTCPeerConnection) { status('当前浏览器不支持连麦'); return }
      try {
        state.peerId = 'p' + Math.random().toString(36).slice(2, 10)
        const { sessionId } = await api('/api/call', 'POST', { title: '连麦' })
        state.sessionId = sessionId
        state.stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
        await api('/api/call/join', 'POST', { sessionId, peerId: state.peerId })
        state.joined = true
        $('call-leave').hidden = false
        $('call-start').hidden = true
        $('call-audio').hidden = false
        state.timer = setInterval(tick, 900)
        await tick()
      } catch (error) { status(error.message); await leave() }
    }

    async function leave() {
      clearInterval(state.timer); state.timer = null
      for (const peerId of [...state.pcs.keys()]) drop(peerId)
      if (state.sessionId && state.peerId && state.joined) await api('/api/call/leave', 'POST', { sessionId: state.sessionId, peerId: state.peerId }).catch(() => {})
      if (state.stream) { for (const track of state.stream.getTracks()) track.stop(); state.stream = null }
      state.joined = false; state.seen.clear(); state.pcs.clear()
      $('call-leave').hidden = true
      $('call-start').hidden = false
      $('call-audio').hidden = true
      if ($('call-videos')) $('call-videos').replaceChildren()
      status('已离开连麦')
    }

    function bind() {
      if (!$('call-start')) return
      $('call-start').onclick = join
      $('call-leave').onclick = leave
      $('call-audio').onclick = () => {
        if (!state.stream) return
        const track = state.stream.getAudioTracks()[0]
        if (!track) return
        track.enabled = !track.enabled
        $('call-audio').textContent = track.enabled ? '静音' : '取消静音'
      }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind)
    else bind()
    window.SW_CALL = { join, leave }
  })()
})()
