import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { RTCPeerConnection, RtpPacket, RtpHeader, MediaStreamTrack } from 'werift'
import { Store } from '../lib/storage.js'
import { WhipIngest } from '../lib/live.js'

const digest = (value) => createHash('sha256').update(String(value)).digest('hex')
const token = 'a'.repeat(48)

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-whip-'))
  const store = new Store(path.join(dir, 'data'))
  const whip = new WhipIngest(store, digest, { PeerConnection: RTCPeerConnection })
  t.after(() => { whip.stop(); store.close() })
  t.after(() => rm(dir, { recursive: true, force: true }))
  return { store, whip }
}

const wire = (from, to) => {
  from.onicecandidate = (event) => { if (event.candidate) to.addIceCandidate(event.candidate).catch(() => {}) }
}

test('OBS ingest forwards RTP to a viewer through this host', async (t) => {
  const { whip } = await fixture(t)
  const obs = new RTCPeerConnection({ iceServers: [] })
  t.after(() => obs.close())
  const obsSource = new MediaStreamTrack({ kind: 'video' })
  obs.addTrack(obsSource)
  const obsOffer = await obs.createOffer()
  await obs.setLocalDescription(obsOffer)

  const created = await whip.create(token, obs.localDescription.sdp)
  assert.equal(created.status, 'LIVE')
  assert.equal(whip.info().active, true)
  await obs.setRemoteDescription({ type: 'answer', sdp: created.answer })
  const publisher = whip.publisher
  wire(obs, publisher)
  wire(publisher, obs)

  const viewer = new RTCPeerConnection({ iceServers: [] })
  t.after(() => viewer.close())
  viewer.addTransceiver('video', { direction: 'recvonly' })
  let received = 0
  viewer.ontrack = (event) => { event.track.onReceiveRtp.subscribe(() => { received += 1 }) }
  const viewerOffer = await viewer.createOffer()
  await viewer.setLocalDescription(viewerOffer)
  const joined = await whip.join('viewer:test123', viewer.localDescription.sdp)
  await viewer.setRemoteDescription({ type: 'answer', sdp: joined.answer })
  const downstream = whip.viewers.get('viewer:test123').pc
  wire(viewer, downstream)
  wire(downstream, viewer)

  await new Promise((resolve) => setTimeout(resolve, 2500))
  const sender = obs.getSenders()[0]
  for (let index = 1; index <= 5; index++) {
    await sender.sendRtp(new RtpPacket(new RtpHeader({ payloadType: sender.codec?.payloadType ?? 96, sequenceNumber: index, timestamp: index * 3000, ssrc: sender.ssrc ?? index, marker: true }), Buffer.from(`frame${index}`)))
  }
  await new Promise((resolve) => setTimeout(resolve, 2000))
  assert.ok(received >= 1, `expected forwarded RTP, received ${received}`)
})

test('a bad token or a second concurrent ingest is rejected', async (t) => {
  const { whip } = await fixture(t)
  await assert.rejects(() => whip.create(token, '   '), /缺少 SDP offer/)
  const first = new RTCPeerConnection({ iceServers: [] })
  t.after(() => first.close())
  first.addTrack(new MediaStreamTrack({ kind: 'video' }))
  await first.setLocalDescription(await first.createOffer())
  await whip.create(token, first.localDescription.sdp)
  await assert.rejects(() => whip.create(token, first.localDescription.sdp), /已有 OBS 推流进行中/)
  assert.equal(whip.stop().stopped, true)
  assert.equal(whip.info().active, false)
})
