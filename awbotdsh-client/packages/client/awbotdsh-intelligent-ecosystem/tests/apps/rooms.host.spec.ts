import { describe, expect, it } from 'vitest'
import { createTicketService } from '../../src/core/tickets.ts'
import { RoomError, createRoomManager, type RoomDeps } from '../../src/apps/rooms.ts'

const KEY = 'room-ticket-key-for-tests-0123456789'
const VERSION_HASH = `sha256:${'b'.repeat(64)}`
const ASSET_HASH = `sha256:${'c'.repeat(64)}`
const START_MS = 1_700_000_000_000

function setup() {
  const clock = { ms: START_MS }
  const tickets = createTicketService({ key: KEY, now: () => clock.ms })
  const rooms = createRoomManager({ now: () => clock.ms, graceMs: 10_000 })
  const deps: RoomDeps = { tickets }
  const createRoom = (seats = 2, ttlSec = 600): string => rooms.createRoom({
    appId: 'app_demo',
    versionHash: VERSION_HASH,
    assetManifestHash: ASSET_HASH,
    seats,
    ttlSec,
  })
  return { clock, tickets, rooms, deps, createRoom }
}

type Harness = ReturnType<typeof setup>

type JoinPatch = Partial<{ versionHash: string; assetManifestHash: string }>

function join(harness: Harness, roomId: string, peerId: string, ticket: string, patch: JoinPatch = {}) {
  return harness.rooms.joinRoom(roomId, {
    peerId,
    ticket,
    versionHash: VERSION_HASH,
    assetManifestHash: ASSET_HASH,
    ...patch,
  }, harness.deps)
}

/** 取异步拒绝的错误码；没抛错返回 'NONE'。 */
async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
    return 'NONE'
  } catch (error) {
    return error instanceof RoomError ? error.code : 'OTHER'
  }
}

function ticketFor(harness: Harness, roomId: string): string {
  return harness.tickets.issue('room', roomId, 300)
}

describe('rooms: 创建与入房', () => {
  it('创建房间返回 roomId，入房分配座位并给出全量快照占位', async () => {
    const harness = setup()
    const roomId = harness.createRoom(4)
    expect(roomId).toMatch(/^room_[0-9a-f]{16}$/)

    const result = await join(harness, roomId, 'peer_a', ticketFor(harness, roomId))
    expect(result).toMatchObject({ roomId, seat: 1, reconnected: false })
    expect(result.snapshot.type).toBe('snapshot')
    expect(result.snapshot.state).toEqual({ tick: 0, seq: 0, counter: 0, x: 0, y: 0 })

    const second = await join(harness, roomId, 'peer_b', ticketFor(harness, roomId))
    expect(second.seat).toBe(2)
    const view = harness.rooms.getRoom(roomId)
    expect(view).toMatchObject({ seats: 4, occupied: 2, free: 2, ended: false })
    expect(view?.members.map(member => member.seat)).toEqual([1, 2])
    expect(harness.rooms.listRooms()).toHaveLength(1)
  })

  it('拒绝非法创建参数', () => {
    const harness = setup()
    expect(() => harness.createRoom(0)).toThrow(RoomError)
    expect(() => harness.createRoom(65)).toThrow(RoomError)
    expect(() => harness.rooms.createRoom({ appId: '', versionHash: VERSION_HASH, assetManifestHash: ASSET_HASH, seats: 2 })).toThrow(RoomError)
    expect(() => harness.rooms.createRoom({ appId: 'app_demo', versionHash: '', assetManifestHash: ASSET_HASH, seats: 2 })).toThrow(RoomError)
    expect(() => harness.createRoom(2, 60)).toThrow(RoomError)
  })

  it('房间不存在 / 已结束 / 已过期 都拒绝', async () => {
    const harness = setup()
    expect(await codeOf(join(harness, 'room_missing', 'peer_a', 'token'))).toBe('ROOM_NOT_FOUND')

    const ended = harness.createRoom(2)
    harness.rooms.endRoom(ended)
    expect(await codeOf(join(harness, ended, 'peer_a', ticketFor(harness, ended)))).toBe('ROOM_ENDED')

    const expiring = harness.createRoom(2, 600)
    harness.clock.ms += 600 * 1000
    expect(await codeOf(join(harness, expiring, 'peer_a', ticketFor(harness, expiring)))).toBe('ROOM_EXPIRED')
  })

  it('满员拒绝，且不会因此烧掉票据', async () => {
    const harness = setup()
    const roomId = harness.createRoom(1)
    await join(harness, roomId, 'peer_a', ticketFor(harness, roomId))
    const waiting = ticketFor(harness, roomId)
    expect(await codeOf(join(harness, roomId, 'peer_b', waiting))).toBe('ROOM_FULL')
    // 座位释放后同一张票仍然可用（满员判定发生在 nonce 消费之前）
    harness.rooms.leaveRoom(roomId, 'peer_a')
    const result = await join(harness, roomId, 'peer_b', waiting)
    expect(result.seat).toBe(1)
  })
})

describe('rooms: 票据与哈希校验', () => {
  it('票据作用域必须是 room', async () => {
    const harness = setup()
    const roomId = harness.createRoom(2)
    const visitorTicket = harness.tickets.issue('visitor', roomId, 300)
    expect(await codeOf(join(harness, roomId, 'peer_a', visitorTicket))).toBe('TICKET_SCOPE')
  })

  it('票据目标必须绑定本房间', async () => {
    const harness = setup()
    const roomA = harness.createRoom(2)
    const roomB = harness.createRoom(2)
    expect(await codeOf(join(harness, roomA, 'peer_a', ticketFor(harness, roomB)))).toBe('TICKET_TARGET')
  })

  it('票据重放：同一张票第二次入房按 REPLAY 拒绝', async () => {
    const harness = setup()
    const roomId = harness.createRoom(4)
    const ticket = ticketFor(harness, roomId)
    await join(harness, roomId, 'peer_a', ticket)
    expect(await codeOf(join(harness, roomId, 'peer_b', ticket))).toBe('TICKET_REPLAY')
  })

  it('版本哈希或资产清单哈希不一致即拒绝，且不消费票据', async () => {
    const harness = setup()
    const roomId = harness.createRoom(2)
    const ticket = ticketFor(harness, roomId)
    expect(await codeOf(join(harness, roomId, 'peer_a', ticket, { versionHash: `sha256:${'d'.repeat(64)}` }))).toBe('VERSION_MISMATCH')
    expect(await codeOf(join(harness, roomId, 'peer_a', ticket, { assetManifestHash: `sha256:${'e'.repeat(64)}` }))).toBe('ASSET_MISMATCH')
    // 之后用同一张票按正确哈希入房仍然成功
    expect((await join(harness, roomId, 'peer_a', ticket)).seat).toBe(1)
  })

  it('epoch 吊销让旧票失效，新票可继续入房', async () => {
    const harness = setup()
    const roomId = harness.createRoom(4)
    const stale = ticketFor(harness, roomId)
    expect(harness.rooms.revokeEpoch(harness.deps)).toBe(1)
    expect(await codeOf(join(harness, roomId, 'peer_a', stale))).toBe('TICKET_EPOCH')
    expect((await join(harness, roomId, 'peer_a', ticketFor(harness, roomId))).seat).toBe(1)
  })
})

describe('rooms: 断线重连、踢人与结束', () => {
  it('断线保留座位，窗口内重连座位不变', async () => {
    const harness = setup()
    const roomId = harness.createRoom(1)
    const first = await join(harness, roomId, 'peer_a', ticketFor(harness, roomId))
    expect(first.seat).toBe(1)
    expect(harness.rooms.disconnect(roomId, 'peer_a')).toBe(true)
    expect(harness.rooms.getRoom(roomId)?.members[0]).toMatchObject({ offline: true, reservedUntil: START_MS + 10_000 })

    // 窗口内他人入房视为满员
    expect(await codeOf(join(harness, roomId, 'peer_b', ticketFor(harness, roomId)))).toBe('ROOM_FULL')
    harness.clock.ms += 5_000
    const back = await join(harness, roomId, 'peer_a', ticketFor(harness, roomId))
    expect(back).toMatchObject({ seat: 1, reconnected: true })
    expect(harness.rooms.getRoom(roomId)?.members[0]).toMatchObject({ offline: false, reservedUntil: null })
  })

  it('保留窗口过期后座位被回收', async () => {
    const harness = setup()
    const roomId = harness.createRoom(1)
    await join(harness, roomId, 'peer_a', ticketFor(harness, roomId))
    harness.rooms.disconnect(roomId, 'peer_a')
    harness.clock.ms += 10_000
    const taken = await join(harness, roomId, 'peer_b', ticketFor(harness, roomId))
    expect(taken).toMatchObject({ seat: 1, reconnected: false })
    expect(harness.rooms.getRoom(roomId)?.members.map(member => member.peerId)).toEqual(['peer_b'])
  })

  it('踢人释放座位并拉黑，换新票也不能回来', async () => {
    const harness = setup()
    const roomId = harness.createRoom(2)
    await join(harness, roomId, 'peer_a', ticketFor(harness, roomId))
    expect(harness.rooms.kick(roomId, 'peer_a')).toBe(true)
    expect(harness.rooms.getRoom(roomId)?.occupied).toBe(0)
    expect(await codeOf(join(harness, roomId, 'peer_a', ticketFor(harness, roomId)))).toBe('PEER_KICKED')
    expect(harness.rooms.kick(roomId, 'peer_x')).toBe(false)
  })

  it('离开立即释放座位；结束清空成员；sweep 回收结束/过期房间', async () => {
    const harness = setup()
    const roomId = harness.createRoom(2)
    await join(harness, roomId, 'peer_a', ticketFor(harness, roomId))
    expect(harness.rooms.leaveRoom(roomId, 'peer_a')).toBe(true)
    expect(harness.rooms.getRoom(roomId)?.occupied).toBe(0)
    expect(harness.rooms.leaveRoom('room_missing', 'peer_a')).toBe(false)

    expect(harness.rooms.endRoom(roomId)).toBe(true)
    expect(harness.rooms.endRoom(roomId)).toBe(false)
    const expiring = harness.createRoom(2, 600)
    harness.clock.ms += 600 * 1000
    expect(harness.rooms.sweep()).toEqual([roomId, expiring])
    expect(harness.rooms.listRooms()).toEqual([])
  })

  it('注入了 clock 的过期判定与真实时间无关', () => {
    const harness: Harness = setup()
    const roomId = harness.createRoom(2)
    const view = harness.rooms.getRoom(roomId)
    expect(view?.createdAt).toBe(START_MS)
    expect(view?.expiresAt).toBe(START_MS + 600_000)
  })
})
