import { describe, expect, it } from 'vitest'
import { decodeRoomInvite, encodeRoomInvite, roomJoinOf, type RoomInvite } from '../src/net/rooms.ts'

const invite: RoomInvite = {
  v: 1,
  roomId: 'room_abc',
  name: '同行',
  endpoint: 'http://[2001:db8::1]:17630',
  ticket: 'room-ticket',
  expiresAt: 2000000000000,
}

describe('组队邀请', () => {
  it('编码后可以解码', () => {
    expect(decodeRoomInvite(encodeRoomInvite(invite))).toEqual(invite)
  })

  it('拒绝私网 endpoint 与畸形码', () => {
    expect(decodeRoomInvite(encodeRoomInvite({ ...invite, endpoint: 'http://127.0.0.1:17630' }))).toBeNull()
    expect(decodeRoomInvite('bad code!')).toBeNull()
  })

  it('校验入房回执', () => {
    const state = { id: 'exp', nodes: [], log: [], status: 'active', index: 0, hp: 10, spirit: 3, seed: 1, day: 1 }
    expect(roomJoinOf({ roomId: 'room_abc', token: 't', seat: 1, state })).toMatchObject({ roomId: 'room_abc', seat: 1 })
    expect(roomJoinOf({ roomId: 'room_abc', token: 't', seat: 1 })).toBeNull()
  })
})
