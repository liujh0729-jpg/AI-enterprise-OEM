import test from 'node:test'
import assert from 'node:assert/strict'
import { MediaRoom } from '../lib/media.js'

function fixture(adapter) {
  const events = []
  const store = {
    get: (key) => key === 'device_id' ? 'device' : 'device:7',
    setting: () => '10000',
  }
  const platform = {
    acquireLease: async (sessionId, mode, participants) => {
      events.push(['lease', sessionId, mode, participants])
      return { sessionId, mode, expiresAt: 'later' }
    },
    joinMeeting: async (meetingId, sessionId) => {
      events.push(['join', meetingId, sessionId])
      return { sessionId, mode: 'MEETING', expiresAt: 'later' }
    },
    startLive: async (options) => {
      events.push(['live', options])
      return { id: 'live-id', expiresAt: 'later' }
    },
    renewLease: async (leaseId) => {
      events.push(['renew', leaseId])
      return { expiresAt: 'renewed' }
    },
    releaseLease: async (sessionId) => events.push(['release', sessionId]),
    stopLive: async (sessionId) => events.push(['stop-live', sessionId]),
  }
  return { room: new MediaRoom(store, platform, adapter), events, platform }
}

test('host media options cannot override authoritative session fields', async () => {
  let received
  const events = []
  const { room, platform } = fixture({
    startSession: async (input) => {
      received = input
      return { stop: async () => events.push('host-stop') }
    },
  })
  platform.releaseLease = async (id) => events.push(`release:${id}`)
  const result = await room.start('CALL', {
    mode: 'LIVE', sessionId: 'forged', leaseId: 'forged', platform: {}, participants: ['peer'],
  })
  assert.equal(result.mode, 'CALL')
  assert.match(result.sessionId, /^device:device:/)
  assert.equal(received.mode, 'CALL')
  assert.equal(received.sessionId, result.sessionId)
  assert.equal(received.leaseId, result.sessionId)
  assert.equal(received.platform, platform)
  await room.stop()
  assert.deepEqual(events, ['host-stop', `release:${result.sessionId}`])
})

test('meeting join keeps the requested meeting and platform lease binding', async () => {
  let received
  const { room, platform } = fixture({
    startSession: async (input) => {
      received = input
      return { stop: async () => {} }
    },
  })
  const result = await room.joinMeeting('meeting', { meetingId: 'forged', sessionId: 'forged', leaseId: 'forged' })
  assert.equal(result.meetingId, 'meeting')
  assert.equal(received.meetingId, 'meeting')
  assert.equal(received.sessionId, result.sessionId)
  assert.equal(received.leaseId, result.sessionId)
  assert.equal(received.platform, platform)
  await room.stop()
})

test('failed host execution releases the platform lease', async () => {
  const { room, events } = fixture({ startSession: async () => { throw new Error('host failed') } })
  await assert.rejects(room.start('MEETING', { participants: ['peer'] }), /host failed/)
  assert.equal(events[0][0], 'lease')
  assert.equal(events[1][0], 'release')
  assert.equal(events[1][1], events[0][1])
  assert.equal(room.active, null)
})

test('media fails honestly without a host adapter and enforces one active session', async () => {
  const missing = fixture({}).room
  await assert.rejects(missing.start('LIVE'), /宿主媒体适配器未接入/)
  const { room } = fixture({ startSession: async () => ({ stop: async () => {} }) })
  await room.start('LIVE', { title: 'Live' })
  await assert.rejects(room.start('CALL', { participants: ['peer'] }), /已有实时媒体会话/)
  await room.stop()
})
