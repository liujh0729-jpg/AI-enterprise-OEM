/**
 * 房间票据签发的唯一入口：宿主 HTTP 路由与应用运行域服务面共用同一套校验与 TTL 夹取。
 *
 * 票据由插件级 TicketService 签发，作用域固定 `room`，应用无法自行签发；
 * 校验失败一律抛 {@link RoomTicketError}，调用方按 `code` 分支而不解析文案。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/apps/ticket-issue
 */
import type { TicketService } from '../core/tickets.ts'

/** 房间标识：与小世界既有的房间命名一致（首字符字母或数字，总长不超过 64）。 */
export const ROOM_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** 房间票据 TTL 下限（秒）。 */
export const ROOM_TICKET_MIN_TTL_SEC = 60
/** 房间票据 TTL 上限（秒）。 */
export const ROOM_TICKET_MAX_TTL_SEC = 3600
/** 未指定 TTL 时的默认值（秒）。 */
export const ROOM_TICKET_DEFAULT_TTL_SEC = 300

/** 签发拒绝原因；调用方按码分支。 */
export type RoomTicketErrorCode = 'rooms.room-invalid'

/** 房间票据签发错误：房间标识不合法时抛出，路由映射为 400。 */
export class RoomTicketError extends Error {
  readonly code: RoomTicketErrorCode

  constructor(code: RoomTicketErrorCode, message: string) {
    super(message)
    this.name = 'RoomTicketError'
    this.code = code
  }
}

/** 签发结果：`expiresAt` 为毫秒时间戳，`ttlSec` 是夹取后的实际 TTL。 */
export interface IssuedRoomTicket {
  ticket: string
  roomId: string
  ttlSec: number
  expiresAt: number
}

/** 把入参 TTL 夹取到 [60, 3600] 秒的整数；非有限数字回落默认 300 秒。 */
export function roomTicketTtl(value: unknown): number {
  const raw = Number(value)
  return Number.isFinite(raw)
    ? Math.min(ROOM_TICKET_MAX_TTL_SEC, Math.max(ROOM_TICKET_MIN_TTL_SEC, Math.floor(raw)))
    : ROOM_TICKET_DEFAULT_TTL_SEC
}

/** 校验房间标识并签发一次性入房票据；标识不合法抛 {@link RoomTicketError}。 */
export function issueRoomTicket(tickets: TicketService, roomId: unknown, ttlSec?: unknown): IssuedRoomTicket {
  const id = typeof roomId === 'string' ? roomId.trim() : ''
  if (!ROOM_ID_PATTERN.test(id)) throw new RoomTicketError('rooms.room-invalid', '房间标识不合法')
  const ttl = roomTicketTtl(ttlSec)
  return {
    ticket: tickets.issue('room', id, ttl),
    roomId: id,
    ttlSec: ttl,
    expiresAt: Date.now() + ttl * 1000,
  }
}
