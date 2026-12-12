// Receive-only WebRTC seam for the browser. No getUserMedia, no sender tracks,
// and no SFU/relay implementation. A real host encrypted mailbox adapter must
// deliver ICE/offer metadata before this module can create a connection.
export function createViewer({ RTCPeerConnection = globalThis.RTCPeerConnection, mailbox, onTrack }: {
  RTCPeerConnection?: new (config?: { iceServers: RTCIceServer[] }) => RTCPeerConnection
  mailbox?: { receive(callback: (message: any) => Promise<void> | void): unknown; send(message: unknown): unknown }
  onTrack?: (event: unknown) => void
}) {
  if (!mailbox || typeof mailbox.receive !== 'function') return { supported: false, reason: '真实加密 mailbox 适配器未接入 / real encrypted mailbox adapter unavailable' }
  if (typeof RTCPeerConnection !== 'function') return { supported: false, reason: '当前浏览器不支持 WebRTC / WebRTC unavailable' }
  const pc = new RTCPeerConnection({ iceServers: [] })
  for (const kind of ['audio', 'video']) pc.addTransceiver(kind, { direction: 'recvonly' })
  pc.ontrack = event => onTrack?.(event)
  pc.onicecandidate = ({ candidate }) => { if (candidate) mailbox.send({ kind: 'ice', candidate }) }
  mailbox.receive(async (message) => {
    if (message.kind === 'offer') { await pc.setRemoteDescription(message.offer); await pc.setLocalDescription(await pc.createAnswer()); mailbox.send({ kind: 'answer', answer: pc.localDescription }) }
    if (message.kind === 'ice' && message.candidate) await pc.addIceCandidate(message.candidate).catch(() => {})
  })
  return { supported: true, pc, stop: () => pc.close() }
}
