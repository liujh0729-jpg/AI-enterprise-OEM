import test from 'node:test'
import assert from 'node:assert/strict'
import { ControlPlane } from '../lib/control-plane.js'

test('control plane uses platform routes and lease/signal contracts', async () => {
  const calls = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null })
    return new Response(JSON.stringify({ code: 0, data: { sessionId: 'session', id: 'live', messages: [] } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const platform = new ControlPlane('http://platform/', async () => 'device-token')
    await platform.heartbeat({ online: true })
    await platform.acquireLease('local', 'CALL', ['owner'])
    await platform.renewLease('session')
    await platform.joinMeeting('meeting', 'session')
    await platform.releaseLease('session')
    await platform.sendEnvelope('device:7', 'WEBRTC', { ciphertext: 'encrypted' })
    await platform.startLive({ title: 'Live', bitrateKbps: 4000 })
    await platform.stopLive('live')
    await platform.reportRelay('live', { upstreamKbps: 10000 })
    await platform.setVisibility('FRIENDS')
    platform.deviceId = 'device:7'
    const controller = new AbortController()
    const poll = platform.pollSignals(controller.signal)[Symbol.asyncIterator]()
    const pending = poll.next()
    controller.abort()
    await pending
    await poll.return?.()
    assert.equal(calls[0].url, 'http://platform/awbot/small-world/heartbeat')
    assert.equal(calls[0].method, 'PUT')
    assert.deepEqual(calls[1].body, { sessionId: 'local', mode: 'CALL', otherUserIds: ['owner'] })
    assert.equal(calls[1].url, 'http://platform/awbot/small-world/media/lease')
    assert.equal(calls[2].url, 'http://platform/awbot/small-world/media/lease/session/renew')
    assert.equal(calls[3].url, 'http://platform/awbot/small-world/media/meetings/meeting/join')
    assert.equal(calls[4].method, 'DELETE')
    assert.equal(calls[5].url, 'http://platform/awbot/small-world/signals')
    assert.deepEqual(calls[5].body.envelope, { ciphertext: 'encrypted' })
    assert.equal(calls[5].body.toPeerId, 'device:7')
    assert.equal(calls[6].url, 'http://platform/awbot/small-world/live')
    assert.equal(calls[7].url, 'http://platform/awbot/small-world/live/live/close')
    assert.equal(calls[8].url, 'http://platform/awbot/small-world/live/live/relay')
    assert.equal(calls[9].url, 'http://platform/awbot/small-world/visibility')
    assert.deepEqual(calls[9].body, { visibility: 'FRIENDS' })
    assert.equal(calls[10].url, 'http://platform/awbot/small-world/signals?peerId=device%3A7')
  } finally {
    globalThis.fetch = previousFetch
  }
})
