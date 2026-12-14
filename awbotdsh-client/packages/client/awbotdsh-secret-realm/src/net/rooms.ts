/**
 * 组队秘境邀请码：只带房主坐标、房间 id 与一次性 room 票据。
 * @module @aipdd/dsh-awbotdsh-secret-realm/net/rooms
 */
import type { ExpeditionState } from '../realm/engine.ts'
import { isPublicEndpoint } from './invite.ts'

export interface RoomInvite {
  v: 1
  roomId: string
  name: string
  endpoint: string
  ticket: string
  expiresAt: number
}

export interface RoomJoinResult {
  roomId: string
  token: string
  seat: number
  state: ExpeditionState
}

const MAX_ROOM_CODE_CHARS = 4096
const BASE64URL = /^[A-Za-z0-9_-]+$/

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/** 编码组队邀请码。 */
export function encodeRoomInvite(invite: RoomInvite): string {
  return Buffer.from(JSON.stringify(invite), 'utf8').toString('base64url')
}

/** 解码组队邀请码；结构不合法返回 null。 */
export function decodeRoomInvite(code: string): RoomInvite | null {
  const raw = code.trim()
  if (!raw || raw.length > MAX_ROOM_CODE_CHARS || !BASE64URL.test(raw)) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const row = parsed as Record<string, unknown>
  if (row.v !== 1) return null
  const roomId = text(row.roomId, 80)
  const name = text(row.name, 80)
  const endpoint = text(row.endpoint, 500).replace(/\/+$/, '')
  const ticket = text(row.ticket, 4096)
  const expiresAt = Number(row.expiresAt)
  if (!roomId || !name || !ticket || !Number.isFinite(expiresAt) || !isPublicEndpoint(endpoint)) return null
  return { v: 1, roomId, name, endpoint, ticket, expiresAt }
}

/** 校验远端入房回执的最小结构；状态正文的可信解释留给引擎。 */
export function roomJoinOf(value: unknown): RoomJoinResult | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const roomId = text(row.roomId, 80)
  const token = text(row.token, 200)
  const seat = Number(row.seat)
  const state = row.state
  if (!roomId || !token || !Number.isInteger(seat) || seat < 0) return null
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return null
  return { roomId, token, seat, state: state as ExpeditionState }
}
