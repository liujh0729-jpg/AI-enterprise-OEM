/**
 * 房主权威房间管理（设计 §6.2 房间协议、§13.2 邀请与房间载荷、§14.6 应用级互惠）。
 *
 * 房主即房间服务端：创建房间时固定 `appId` / `versionHash` / `assetManifestHash` / 座位数与过期时间，
 * 入房先比对版本与资产清单哈希（不一致直接拒绝，不烧票据），再按 `scope='room'`、`target=roomId`
 * 校验票据，最后分配座位并返回全量快照占位。
 * 座位按 peerId 保留 {@link DEFAULT_RECONNECT_GRACE_MS} 毫秒以支持断线重连；`revokeEpoch` 提升票据代数，
 * 让旧的入房票据全部失效（§13.3 第 13 条：房主提升 epoch 即作废全部旧票）。
 * 所有时间判定走注入的 `now`（毫秒），测试不需要真的等待。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/apps/rooms
 */
import { randomBytes } from 'node:crypto'
import type { TicketErrorCode, TicketService } from '../core/tickets.ts'
import { buildSnapshot, createInitialState, type SnapshotFrame } from './protocol.ts'

/** 断线重连默认保留座位时长（毫秒）。 */
export const DEFAULT_RECONNECT_GRACE_MS = 30_000
/** 房间默认 TTL（秒）：1 小时。 */
export const DEFAULT_ROOM_TTL_SEC = 3600
/** TTL 下限（秒）：10 分钟（§13.3 第 7 条对房间记录的 TTL 下限）。 */
export const MIN_ROOM_TTL_SEC = 600
/** TTL 上限（秒）：24 小时。 */
export const MAX_ROOM_TTL_SEC = 86_400
/** 座位上限：与应用清单 `p2p.rooms.maxSeats` 的上位约束保持一致。 */
export const MAX_ROOM_SEATS = 64
const MAX_HASH_CHARS = 128
const MAX_PEER_ID_CHARS = 64

/** 票据服务由宿主注入：房间只消费 `verify` / `revokeEpoch`，不自己签发。 */
export interface RoomDeps {
  tickets: TicketService
}

export interface CreateRoomInput {
  appId: string
  /** 应用版本哈希（会话/清单派生），入房必须一致。 */
  versionHash: string
  /** 资产清单哈希，入房前比对（缺失资产由房主做主源，§6.2 资产一致性）。 */
  assetManifestHash: string
  seats: number
  /** 房间 TTL（秒），默认 {@link DEFAULT_ROOM_TTL_SEC}。 */
  ttlSec?: number | undefined
}

export interface JoinRoomInput {
  peerId: string
  ticket: string
  /** 客人本地应用的版本哈希；与房间不一致即拒绝。 */
  versionHash: string
  /** 客人本地资产清单哈希；与房间不一致即拒绝。 */
  assetManifestHash: string
}

export interface RoomMemberView {
  peerId: string
  seat: number
  joinedAt: number
  /** 断线中，座位处于保留窗口内。 */
  offline: boolean
  /** 保留截止时间（毫秒）；在线成员为 null。 */
  reservedUntil: number | null
}

export interface RoomView {
  roomId: string
  appId: string
  versionHash: string
  assetManifestHash: string
  seats: number
  createdAt: number
  expiresAt: number
  ended: boolean
  members: readonly RoomMemberView[]
  occupied: number
  free: number
}

export interface JoinRoomResult {
  roomId: string
  seat: number
  /** true 表示命中断线保留座位，快照用于补齐掉线期间的状态。 */
  reconnected: boolean
  snapshot: SnapshotFrame
}

/** 拒绝原因：`TICKET_*` 直接映射票据服务的失败码，调用方按码分支。 */
export type RoomErrorCode =
  | 'ROOM_SEATS'
  | 'ROOM_TTL'
  | 'ROOM_INPUT'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_ENDED'
  | 'ROOM_EXPIRED'
  | 'ROOM_FULL'
  | 'PEER_INVALID'
  | 'PEER_KICKED'
  | 'VERSION_MISMATCH'
  | 'ASSET_MISMATCH'
  | `TICKET_${TicketErrorCode}`

export class RoomError extends Error {
  readonly code: RoomErrorCode

  constructor(code: RoomErrorCode, message: string) {
    super(message)
    this.name = 'RoomError'
    this.code = code
  }
}

export interface RoomManagerOptions {
  /** 注入时钟（毫秒）；默认 `Date.now`。 */
  now?: (() => number) | undefined
  /** 断线保留座位时长，默认 {@link DEFAULT_RECONNECT_GRACE_MS}。 */
  graceMs?: number | undefined
  /** 房间默认 TTL（秒），默认 {@link DEFAULT_ROOM_TTL_SEC}。 */
  defaultTtlSec?: number | undefined
}

interface RoomMember {
  peerId: string
  seat: number
  joinedAt: number
  offline: boolean
  reservedUntil: number | null
}

interface Room {
  roomId: string
  appId: string
  versionHash: string
  assetManifestHash: string
  seats: number
  createdAt: number
  expiresAt: number
  ended: boolean
  members: Map<string, RoomMember>
  /** 被踢出的 peerId：换票也不能重新入房，直到房间结束。 */
  banned: Set<string>
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function requireHash(value: unknown, field: string): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > MAX_HASH_CHARS) throw new RoomError('ROOM_INPUT', `${field} 必须是非空字符串且不超过 ${MAX_HASH_CHARS} 字符`)
  return text
}

function requirePeerId(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > MAX_PEER_ID_CHARS) throw new RoomError('PEER_INVALID', 'peerId 必须是非空字符串且不超过 64 字符')
  return text
}

function ticketError(code: TicketErrorCode): RoomError {
  return new RoomError(`TICKET_${code}`, `入房票据校验失败：${code}`)
}

/**
 * 房主侧房间管理器：进程内状态，一个实例对应一个房主世界服务。
 * 所有拒绝都抛 {@link RoomError}，调用方把 `code` 直接映射为错误响应。
 */
export class RoomManager {
  private readonly clock: () => number
  private readonly graceMs: number
  private readonly defaultTtlSec: number
  private readonly rooms = new Map<string, Room>()

  constructor(options: RoomManagerOptions = {}) {
    this.clock = options.now ?? Date.now
    this.graceMs = isPositiveInteger(options.graceMs) ? options.graceMs : DEFAULT_RECONNECT_GRACE_MS
    this.defaultTtlSec = isPositiveInteger(options.defaultTtlSec) ? options.defaultTtlSec : DEFAULT_ROOM_TTL_SEC
  }

  /** 创建房间：返回 `roomId`，同时发布（由宿主）对应的 `room` 记录。 */
  createRoom(input: CreateRoomInput): string {
    // 参数可能来自宿主 HTTP 入口的 JSON，按不可信输入逐字段判定
    const row = input as unknown as Record<string, unknown>
    const appId = typeof row.appId === 'string' ? row.appId.trim() : ''
    if (!appId || appId.length > MAX_PEER_ID_CHARS) throw new RoomError('ROOM_INPUT', 'appId 必须是非空字符串且不超过 64 字符')
    const versionHash = requireHash(row.versionHash, 'versionHash')
    const assetManifestHash = requireHash(row.assetManifestHash, 'assetManifestHash')
    if (!isPositiveInteger(row.seats) || row.seats > MAX_ROOM_SEATS) {
      throw new RoomError('ROOM_SEATS', `seats 必须是 1..${MAX_ROOM_SEATS} 的整数`)
    }
    const ttlSec = row.ttlSec === undefined ? this.defaultTtlSec : row.ttlSec
    if (!isPositiveInteger(ttlSec) || ttlSec < MIN_ROOM_TTL_SEC || ttlSec > MAX_ROOM_TTL_SEC) {
      throw new RoomError('ROOM_TTL', `ttlSec 必须是 ${MIN_ROOM_TTL_SEC}..${MAX_ROOM_TTL_SEC} 秒的整数`)
    }
    const now = this.clock()
    const roomId = `room_${randomBytes(8).toString('hex')}`
    this.rooms.set(roomId, {
      roomId,
      appId,
      versionHash,
      assetManifestHash,
      seats: row.seats,
      createdAt: now,
      expiresAt: now + ttlSec * 1000,
      ended: false,
      members: new Map<string, RoomMember>(),
      banned: new Set<string>(),
    })
    return roomId
  }

  /**
   * 入房：房间存在 → 未结束 → 未过期 → 版本/资产哈希一致 → 未满 → 票据通过 → 分配座位。
   * 哈希与容量在票据校验之前判定，避免用错目标的尝试烧掉合法票据（nonce 一次性）。
   * 同一 peerId 在保留窗口内回来视为重连：座位不变，`reconnected=true`。
   */
  async joinRoom(roomId: string, input: JoinRoomInput, deps: RoomDeps): Promise<JoinRoomResult> {
    const room = this.rooms.get(roomId)
    if (!room) throw new RoomError('ROOM_NOT_FOUND', `房间不存在：${roomId}`)
    if (room.ended) throw new RoomError('ROOM_ENDED', `房间已结束：${roomId}`)
    const now = this.clock()
    if (now >= room.expiresAt) throw new RoomError('ROOM_EXPIRED', `房间已过期：${roomId}`)
    const peerId = requirePeerId(input.peerId)
    if (input.versionHash !== room.versionHash) {
      throw new RoomError('VERSION_MISMATCH', '应用版本与房间不一致；请更新到房主使用的版本')
    }
    if (input.assetManifestHash !== room.assetManifestHash) {
      throw new RoomError('ASSET_MISMATCH', '资产清单与房间不一致；请先补齐缺失资产')
    }
    if (room.banned.has(peerId)) throw new RoomError('PEER_KICKED', `该 peer 已被房主移出房间：${peerId}`)
    this.pruneReservations(room, now)
    const existing = room.members.get(peerId)
    if (!existing && room.members.size >= room.seats) throw new RoomError('ROOM_FULL', `房间已满：${roomId}`)

    const verdict = await deps.tickets.verify(input.ticket, 'room', roomId)
    if (!verdict.ok) throw ticketError(verdict.code)

    const seat = existing ? existing.seat : this.nextSeat(room)
    if (existing) {
      existing.offline = false
      existing.reservedUntil = null
    } else {
      room.members.set(peerId, { peerId, seat, joinedAt: now, offline: false, reservedUntil: null })
    }
    return { roomId, seat, reconnected: existing !== undefined, snapshot: buildSnapshot(createInitialState()) }
  }

  /**
   * 断线：保留座位 {@link RoomManagerOptions.graceMs} 毫秒；窗口内重连座位不变，超时后座位被回收。
   */
  disconnect(roomId: string, peerId: string): boolean {
    const room = this.rooms.get(roomId)
    const member = room?.members.get(peerId)
    if (!room || !member || member.offline) return false
    member.offline = true
    member.reservedUntil = this.clock() + this.graceMs
    return true
  }

  /** 正常离开：立刻释放座位，不保留。 */
  leaveRoom(roomId: string, peerId: string): boolean {
    const room = this.rooms.get(roomId)
    if (!room) return false
    return room.members.delete(peerId)
  }

  /** 踢人：释放座位并拉黑该 peerId，房间结束前不能凭新票重新入房。 */
  kick(roomId: string, peerId: string): boolean {
    const room = this.rooms.get(roomId)
    if (!room) return false
    room.banned.add(peerId)
    return room.members.delete(peerId)
  }

  /** 结束房间：成员全部清空，后续入房按 `ROOM_ENDED` 拒绝（§6.2 第 5 条：结束即重开房）。 */
  endRoom(roomId: string): boolean {
    const room = this.rooms.get(roomId)
    if (!room || room.ended) return false
    room.ended = true
    room.members.clear()
    return true
  }

  /**
   * 提升票据代数：旧票全部失效（verify 返回 `EPOCH`），用于撤销某个应用/房间的全部邀请。
   * 已建立的连接不受影响，但重新入房必须换新票。
   */
  revokeEpoch(deps: RoomDeps): number {
    return deps.tickets.revokeEpoch()
  }

  getRoom(roomId: string): RoomView | null {
    const room = this.rooms.get(roomId)
    return room ? this.view(room) : null
  }

  listRooms(): readonly RoomView[] {
    return [...this.rooms.values()].map(room => this.view(room))
  }

  /** 清理已结束/已过期的房间记录；由宿主定时器调用，返回被删除的 roomId。 */
  sweep(): readonly string[] {
    const now = this.clock()
    const removed: string[] = []
    for (const [roomId, room] of this.rooms) {
      if (room.ended || now >= room.expiresAt) {
        this.rooms.delete(roomId)
        removed.push(roomId)
      }
    }
    return removed
  }

  private pruneReservations(room: Room, now: number): void {
    for (const [peerId, member] of room.members) {
      if (member.offline && member.reservedUntil !== null && member.reservedUntil <= now) room.members.delete(peerId)
    }
  }

  private nextSeat(room: Room): number {
    const taken = new Set([...room.members.values()].map(member => member.seat))
    for (let seat = 1; seat <= room.seats; seat += 1) {
      if (!taken.has(seat)) return seat
    }
    // 调用方已判定未满；这里只防御并发删除导致的空档
    throw new RoomError('ROOM_FULL', `房间已满：${room.roomId}`)
  }

  private view(room: Room): RoomView {
    const members = [...room.members.values()]
      .sort((a, b) => a.seat - b.seat)
      .map(member => ({
        peerId: member.peerId,
        seat: member.seat,
        joinedAt: member.joinedAt,
        offline: member.offline,
        reservedUntil: member.reservedUntil,
      }))
    return {
      roomId: room.roomId,
      appId: room.appId,
      versionHash: room.versionHash,
      assetManifestHash: room.assetManifestHash,
      seats: room.seats,
      createdAt: room.createdAt,
      expiresAt: room.expiresAt,
      ended: room.ended,
      members,
      occupied: members.length,
      free: room.seats - members.length,
    }
  }
}

/** 便捷构造：等价于 `new RoomManager(options)`。 */
export function createRoomManager(options: RoomManagerOptions = {}): RoomManager {
  return new RoomManager(options)
}
