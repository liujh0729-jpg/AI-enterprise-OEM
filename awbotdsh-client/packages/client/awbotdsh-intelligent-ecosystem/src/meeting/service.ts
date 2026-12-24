/**
 * 会议域：邀请制小会议室（≤12 人）的会话状态、邀请码、加入验签与信令队列。
 *
 * 只保存内存状态：不落盘、不保存媒体、不保存聊天内容。主持人节点就是信令节点。
 * 入会必须先拿到主持人签发的邀请码，且用本机 P2P 身份对加入消息签名。
 *
 * 与 P2P 融合：会议与邀请可通过 `room` / `invite` 记录发布到 DHT，
 * 受邀者凭会议号 + 邀请码自动解析主持人地址，无需手填。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/meeting/service
 */
import { createHash, randomBytes } from 'node:crypto'
import { isPeerId, peerIdOf, recordKeyOf, signRecord, type NodeIdentity, type SignedRecord } from '../p2p/public.ts'
import { verifyEd25519 } from '../p2p/public.ts'

/** 会议类型：创建时必选，决定人数上限与可用媒体。 */
export type MeetingType = 'video' | 'screen' | 'voice'

/** 各类型人数上限（含主持人）：视频按 mesh 上行可控，投屏与语音可以更多。 */
export const MEETING_CAPS: Record<MeetingType, number> = { video: 6, screen: 8, voice: 12 }

/** 邀请码默认有效期。 */
const INVITE_TTL_MS = 24 * 60 * 60 * 1000
/** 会议默认有效期与上下限（对齐房间 TTL 规定：10 分钟 .. 24 小时）。 */
const MEETING_TTL_MS = 12 * 60 * 60 * 1000
const MEETING_TTL_MIN_MS = 10 * 60 * 1000
const MEETING_TTL_MAX_MS = 24 * 60 * 60 * 1000
/** DHT 上 rendezvous 记录的有效期：会议在线期间持续续期，结束后写墓碑。 */
const DHT_ROOM_TTL_MS = 2 * 60 * 60 * 1000
/** rendezvous 记录的最短续期间隔，避免每次轮询都写 DHT。 */
const DHT_REFRESH_MS = 5 * 60 * 1000
/** 会议在 DHT 记录中的应用标识。 */
const MEETING_APP_ID = 'awbotdsh-meeting'
/** 信令消息保留时长：SDP/ICE 只需分钟级。 */
const SIGNAL_TTL_MS = 60_000
/** 单条信令上限；SDP 远小于此值。 */
export const SIGNAL_MAX_BYTES = 48 * 1024
/** 允许的信令类型：路由把请求体直接断言成联合类型，这里按运行时取值复核。 */
const SIGNAL_KINDS: ReadonlySet<string> = new Set(['offer', 'answer', 'ice', 'leave'])
/** 信令队列上限，超出丢弃最旧。 */
const SIGNAL_QUEUE_MAX = 500
/** 无活动会议自动回收（12 小时）。 */
const MEETING_IDLE_MS = MEETING_TTL_MS
/** 成员超过该时长没有轮询就视为掉线，释放人数名额（后台标签页仍会节流到分钟级）。 */
const PARTICIPANT_STALE_MS = 3 * 60 * 1000
/** 掉线后座位与人数名额的保留时长：窗口内重连沿用原座位，超时才真正移出。 */
const RECONNECT_GRACE_MS = 30 * 1000
/** 加入验签消息的固定前缀，主机会拒绝为该前缀之外的内容签名。 */
export const JOIN_SIGN_PREFIX = 'awbotdsh-meeting-join:'
/** 邀请码字母表：去掉易混的 I/O/0/1。 */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 10

const INVITE_INVALID = '邀请码无效或已过期'

export type MeetingErrorCode =
  | 'meeting.not-started'
  | 'meeting.exists'
  | 'meeting.not-found'
  | 'meeting.type-invalid'
  | 'meeting.invite-invalid'
  | 'meeting.invite-expired'
  | 'meeting.full'
  | 'meeting.p2p-off'
  | 'meeting.unauthorized'
  | 'meeting.expired'
  | 'meeting.signal-invalid'
  | 'meeting.self-kick'
  | 'meeting.peer-kicked'
  | 'meeting.address-unresolved'
  | 'meeting.ttl-invalid'
  | 'meeting.share-busy'
  | 'meeting.feature-locked'
  | 'meeting.rate-limited'

/** 会议域的结构化失败：路由按 code 分支，界面不解析文案。 */
export class MeetingError extends Error {
  constructor (
    readonly code: MeetingErrorCode,
    message: string,
    readonly status = 400,
  ) {
    super(message)
    this.name = 'MeetingError'
  }
}

export interface MeetingDeps {
  /** 本机 P2P 身份；未开通 P2P 时为 null。 */
  identity(): NodeIdentity | null
  /** 本机对外可达地址，仅用于提示主持人如何发出邀请。 */
  baseUrl(): string
  /** DHT 寻址面：发布/查找会与邀请记录；未接入 P2P 时省略，会议仍可手动填地址入会。 */
  p2p?: MeetingP2P
  now?(): number
}

/** 会议用到的 P2P 能力：只取公共服务的最小面，便于测试注入。 */
export interface MeetingP2P {
  publish(record: SignedRecord): Promise<number>
  find(recordKey: string): Promise<SignedRecord[]>
}

interface Invite {
  id: string
  code: string
  hash: string
  createdAt: number
  expiresAt: number
  usedAt: number | null
}

interface Participant {
  peerId: string
  publicKey: string
  token: string
  name: string
  joinedAt: number
  seq: number
  inviteId: string | null
  lastSeen: number
  /** 掉线中：座位与名额保留到 reservedUntil，期间轮询即视为重连。 */
  offline: boolean
  reservedUntil: number | null
}

interface SignalMessage {
  seq: number
  from: string
  to: string
  kind: 'offer' | 'answer' | 'ice' | 'leave'
  payload: unknown
  at: number
}

interface ActiveMeeting {
  id: string
  type: MeetingType
  title: string
  createdAt: number
  /** 会议有效期上限：到期即回收，可被 create 的 ttlSec 在 MIN..MAX 内调整。 */
  expiresAt: number
  lastActivity: number
  sharer: string | null
  iceServers: unknown[]
  /** DHT 上 rendezvous 记录的上次发布时间；0 表示尚未发布。 */
  dhtPublishedAt: number
  invites: Map<string, Invite>
  participants: Map<string, Participant>
  /** 被主持人移出的 peerId：换邀请码也不能重新入会，直到会议结束。 */
  banned: Set<string>
  signals: SignalMessage[]
  participantSeq: number
  signalSeq: number
}

export interface JoinInput {
  meetingId: string
  code: string
  peerId: string
  publicKey: string
  nonce: string
  signature: string
  name?: string
  ip?: string
}

export interface JoinResult {
  token: string
  meeting: { id: string; type: MeetingType; title: string; capacity: number }
  self: { peerId: string; name: string; seq: number }
  participants: ParticipantView[]
  sharer: string | null
  iceServers: unknown[]
}

export interface ParticipantView {
  peerId: string
  name: string
  seq: number
  joinedAt: number
}

export interface SignalInput {
  toPeerId: string
  kind: SignalMessage['kind']
  payload: unknown
}

export interface PollResult {
  cursor: number
  messages: Array<{ seq: number; from: string; kind: SignalMessage['kind']; payload: unknown }>
  participants: ParticipantView[]
  meeting: { id: string; type: MeetingType; title: string; capacity: number }
  self: { peerId: string; name: string; seq: number }
  sharer: string | null
  iceServers: unknown[]
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** 邀请码统一成大写无分隔形式，输入允许空格与短横线。 */
export function normalizeCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function codeHash(code: string): string {
  return sha256Hex(normalizeCode(code))
}

function generateCode(): string {
  const bytes = randomBytes(CODE_LENGTH)
  let raw = ''
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    raw += CODE_ALPHABET.charAt((bytes[index] ?? 0) % CODE_ALPHABET.length)
  }
  return `${raw.slice(0, 5)}-${raw.slice(5)}`
}

function generateToken(): string {
  return randomBytes(32).toString('hex')
}

function generateMeetingId(): string {
  return randomBytes(9).toString('hex')
}

function textOf(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/** 会议有效期：默认 12 小时，可传秒数，但必须在 10 分钟 .. 24 小时内。 */
function ttlMsOf(value: unknown): number {
  if (value === undefined || value === null || value === '') return MEETING_TTL_MS
  const seconds = Number(value)
  if (!Number.isInteger(seconds)) throw new MeetingError('meeting.ttl-invalid', '会议有效期必须是整数秒', 400)
  const ms = seconds * 1000
  if (ms < MEETING_TTL_MIN_MS || ms > MEETING_TTL_MAX_MS) {
    throw new MeetingError('meeting.ttl-invalid', '会议有效期必须在 10 分钟到 24 小时之间', 400)
  }
  return ms
}

function displayNameOf(value: unknown, peerId: string): string {
  const name = textOf(value, 32)
  return name || `成员 ${peerId.slice(0, 6)}`
}

function participantView(item: Participant): ParticipantView {
  return { peerId: item.peerId, name: item.name, seq: item.seq, joinedAt: item.joinedAt }
}

function payloadSize(payload: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(payload), 'utf8')
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/**
 * 信令帧的最小结构校验：对端是不可信的，转发前只放行形状正确的帧。
 * offer/answer 接受 `{ <kind>: { type, sdp } }`（本面板发送的形式）或 `{ sdp: string }`（兼容旧客户端），
 * ice 为 `{ candidate }`，leave 无内容。
 */
function signalShapeError (kind: SignalMessage['kind'], payload: unknown): string | null {
  if (kind === 'leave') return null
  const row = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : null
  if (!row) return '信令内容必须是对象'
  if (kind === 'ice') {
    const candidate = row.candidate
    if (candidate === null || candidate === undefined) return null
    const c = candidate && typeof candidate === 'object' ? candidate as Record<string, unknown> : null
    if (!c || typeof c.candidate !== 'string') return 'ICE 候选格式无效'
    return null
  }
  if (typeof row.sdp === 'string') return null
  const sdp = row[kind]
  const s = sdp && typeof sdp === 'object' && !Array.isArray(sdp) ? sdp as Record<string, unknown> : null
  if (!s || typeof s.type !== 'string' || typeof s.sdp !== 'string') return `${kind} 会话描述格式无效`
  return null
}

/** STUN/TURN 只接受小体积 JSON 数组；主持人填什么，成员就拿到什么。 */function normalizeIceServers (value: unknown): unknown[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new MeetingError('meeting.type-invalid', 'STUN/TURN 配置必须是数组', 400)
  const items = value.filter(item => item !== null && typeof item === 'object' && !Array.isArray(item))
  if (items.length !== value.length) throw new MeetingError('meeting.type-invalid', 'STUN/TURN 配置项必须是对象', 400)
  if (items.length > 8 || payloadSize(items) > 2048) {
    throw new MeetingError('meeting.type-invalid', 'STUN/TURN 配置过多或过大', 400)
  }
  return items
}

/** 加入验签用的固定消息：会议 id、邀请码与一次性随机串。 */
export function joinSignMessage(meetingId: string, code: string, nonce: string): string {
  return `${JOIN_SIGN_PREFIX}${meetingId}:${normalizeCode(code)}:${nonce}`
}

/** 会议在 DHT 上的 rendezvous 记录键（与 P2P 的 `room` 记录种类共用）。 */
export function meetingRoomKey(meetingId: string): string {
  return recordKeyOf('room', meetingId)
}

/** 邀请在 DHT 上的票据键；键里含邀请码哈希，未持码者无法枚举。 */
export function meetingInviteKey(meetingId: string, inviteId: string): string {
  return recordKeyOf('invite', `${meetingId}:${inviteId}`)
}

/** 从 DHT 记录解析出的会议地址：受邀者据此免填主持人地址。 */
export interface MeetingAddress {
  meetingId: string
  endpoint: string
  hostPeerId: string
}

export class MeetingService {
  private meeting: ActiveMeeting | null = null
  /** 上一次 prune 是否因有效期上限回收了会议：用于区分「会议到期」与「会话失效」。 */
  private expired = false
  private readonly joinAttempts = new Map<string, number[]>()
  private readonly now: () => number
  /** DHT 发布串行链：版本号是「读最高版本 + 1」，并发发布必须排队，否则后写者会被同版本丢弃。 */
  private dhtChain: Promise<unknown> = Promise.resolve()

  constructor (private readonly deps: MeetingDeps) {
    // 每次调用回到 `deps` 上取：不把依赖上的方法当成游离函数保存。
    this.now = () => this.deps.now?.() ?? Date.now()
  }

  dispose (): void {
    this.meeting = null
    this.expired = false
    this.joinAttempts.clear()
  }

  /** 本机 P2P 身份是否可用；会议必须要求双方都已开通 P2P。 */
  localIdentity (): { available: boolean; peerId: string | null; publicKey: string | null } {
    const identity = this.deps.identity()
    return identity
      ? { available: true, peerId: identity.peerId, publicKey: identity.publicKeyBase64 }
      : { available: false, peerId: null, publicKey: null }
  }

  /** 主持人视图：会议、邀请与成员；不含会话令牌。 */
  state (): unknown {
    const meeting = this.prune()
    const identity = this.localIdentity()
    return {
      types: MEETING_CAPS,
      capacity: meeting ? MEETING_CAPS[meeting.type] : null,
      baseUrl: this.deps.baseUrl(),
      identity,
      meeting: meeting
        ? {
          id: meeting.id,
          type: meeting.type,
          title: meeting.title,
          createdAt: meeting.createdAt,
          capacity: MEETING_CAPS[meeting.type],
          sharer: meeting.sharer,
          iceServers: meeting.iceServers,
        }
        : null,
      invites: meeting
        ? [...meeting.invites.values()].map(invite => ({
          id: invite.id,
          code: invite.code,
          createdAt: invite.createdAt,
          expiresAt: invite.expiresAt,
          usedAt: invite.usedAt,
        }))
        : [],
      participants: meeting ? [...meeting.participants.values()].map(participantView) : [],
    }
  }

  create (type: unknown, title: unknown, iceServers?: unknown, ttlSec?: unknown): unknown {
    this.prune()
    if (this.meeting) throw new MeetingError('meeting.exists', '已有进行中的会议，请先结束当前会议', 409)
    if (type !== 'video' && type !== 'screen' && type !== 'voice') {
      throw new MeetingError('meeting.type-invalid', '请先选择会议类型：视频 / 投屏+语音 / 纯语音', 400)
    }
    const identity = this.deps.identity()
    if (!identity) throw new MeetingError('meeting.p2p-off', '请先在「设置 → 大数据」开通 P2P 网络后再创建会议', 409)
    const at = this.now()
    const ttl = ttlMsOf(ttlSec)
    this.meeting = {
      id: generateMeetingId(),
      type,
      title: textOf(title, 40) || '未命名会议',
      createdAt: at,
      expiresAt: at + ttl,
      lastActivity: at,
      invites: new Map(),
      participants: new Map(),
      banned: new Set(),
      signals: [],
      sharer: null,
      iceServers: normalizeIceServers(iceServers),
      dhtPublishedAt: 0,
      participantSeq: 0,
      signalSeq: 0,
    }
    this.publishRoom(this.meeting)
    return this.state()
  }

  invite (): { id: string; code: string; expiresAt: number } {
    const meeting = this.requireMeeting()
    const at = this.now()
    this.pruneInvites(meeting, at)
    const active = [...meeting.invites.values()].filter(item => item.usedAt === null).length
    if (active >= MEETING_CAPS[meeting.type] - 1) {
      throw new MeetingError('meeting.invite-invalid', '未使用的邀请码已达人数上限，请先撤销或等待已邀请成员入会', 409)
    }
    let code = generateCode()
    while (meeting.invites.has(codeHash(code))) code = generateCode()
    // 邀请在会议到期前 1 秒失效：会议先到期时错误仍是「邀请已过期」而不是「会议不存在」。
    const expiresAt = Math.min(at + INVITE_TTL_MS, meeting.expiresAt - 1000)
    const invite: Invite = {
      id: randomBytes(8).toString('hex'),
      code,
      hash: codeHash(code),
      createdAt: at,
      expiresAt,
      usedAt: null,
    }
    meeting.invites.set(invite.hash, invite)
    meeting.lastActivity = at
    this.publishInvite(meeting, invite)
    // 房间记录携带有效邀请码哈希，新码必须先反映到 rendezvous 记录，解析才能按码命中。
    this.publishRoom(meeting)
    return { id: invite.id, code: invite.code, expiresAt: invite.expiresAt }
  }

  revoke (inviteId: unknown): { ok: true } {
    const meeting = this.requireMeeting()
    const id = textOf(inviteId, 64)
    for (const [hash, invite] of meeting.invites) {
      if (invite.id === id && invite.usedAt === null) {
        meeting.invites.delete(hash)
        meeting.lastActivity = this.now()
        // 撤销要在 DHT 上留下墓碑，否则已拿到的受邀者仍能解析到地址。
        this.tombstoneInvite(invite)
        this.publishRoom(meeting)
        return { ok: true }
      }
    }
    throw new MeetingError('meeting.invite-invalid', '邀请码不存在或已使用', 404)
  }

  /**
   * 从 DHT 解析会议地址：受邀者只凭会议号 + 邀请码即可找到主持人，
   * 无需手填地址。邀请码不对、已撤销或已过期时一律解析失败。
   */
  async resolve (meetingId: unknown, code: unknown): Promise<MeetingAddress> {
    const id = textOf(meetingId, 64)
    const normalized = normalizeCode(textOf(code, 32))
    if (!id || !normalized) throw new MeetingError('meeting.address-unresolved', '地址解析失败：请填写主持人地址', 404)
    const p2p = this.deps.p2p
    if (!p2p) throw new MeetingError('meeting.address-unresolved', 'P2P 寻址不可用：请填写主持人地址', 404)
    const records = await p2p.find(meetingRoomKey(id))
    const now = this.now()
    const latest = records
      .filter(record => record.kind === 'room' && record.expiresAt > now && record.payload.roomId === id)
      .sort((a, b) => b.version - a.version)[0]
    if (!latest) throw new MeetingError('meeting.address-unresolved', '未在 P2P 网络找到该会议：请确认会议号或填写主持人地址', 404)
    // 邀请码校验：DHT 上的 rendezvous 记录只携带邀请码哈希，不携带明文。
    const hashes = Array.isArray(latest.payload.inviteHashes) ? latest.payload.inviteHashes : []
    if (!hashes.includes(codeHash(normalized))) {
      throw new MeetingError('meeting.address-unresolved', '地址解析失败：邀请码与该会议不匹配', 403)
    }
    const endpoint = textOf(latest.payload.endpoint, 200)
    if (!endpoint) throw new MeetingError('meeting.address-unresolved', '地址解析失败：请填写主持人地址', 404)
    return { meetingId: id, endpoint, hostPeerId: latest.publisher }
  }

  /** 主持人以自己的 P2P 身份进入会议（不消耗邀请码）。 */
  joinSelf (name: unknown): JoinResult {
    const identity = this.deps.identity()
    if (!identity) throw new MeetingError('meeting.p2p-off', '请先在「设置 → 大数据」开通 P2P 网络', 409)
    const meeting = this.requireMeeting()
    const at = this.now()
    const existing = meeting.participants.get(identity.peerId)
    if (meeting.banned.has(identity.peerId)) {
      throw new MeetingError('meeting.peer-kicked', '你已被主持人移出会议', 403)
    }
    if (existing) {
      existing.token = generateToken()
      existing.lastSeen = at
      existing.offline = false
      existing.reservedUntil = null
      if (textOf(name, 32)) existing.name = displayNameOf(name, identity.peerId)
      meeting.lastActivity = at
      return this.joinResult(meeting, existing)
    }
    if (meeting.participants.size >= MEETING_CAPS[meeting.type]) {
      throw new MeetingError('meeting.full', `会议室已满（当前类型上限 ${MEETING_CAPS[meeting.type]} 人）`, 409)
    }
    const participant: Participant = {
      peerId: identity.peerId,
      publicKey: identity.publicKeyBase64,
      token: generateToken(),
      name: displayNameOf(name, identity.peerId),
      joinedAt: at,
      seq: ++meeting.participantSeq,
      inviteId: null,
      lastSeen: at,
      offline: false,
      reservedUntil: null,
    }
    meeting.participants.set(participant.peerId, participant)
    meeting.lastActivity = at
    return this.joinResult(meeting, participant)
  }

  /** 受邀者凭邀请码入会：验签、限频、人数上限与邀请码单次使用都在这一个入口判定。 */
  join (input: JoinInput): JoinResult {
    const at = this.now()
    this.limitJoin(input.ip ?? 'unknown', at)
    const meeting = this.prune()
    if (!meeting) throw new MeetingError('meeting.not-found', '会议不存在或已结束', 404)
    if (textOf(input.meetingId, 64) !== meeting.id) throw new MeetingError('meeting.not-found', '会议不存在或已结束', 404)
    const code = normalizeCode(textOf(input.code, 32))
    const nonce = textOf(input.nonce, 64)
    if (!code || !nonce) throw new MeetingError('meeting.invite-invalid', INVITE_INVALID, 403)

    const publicKey = textOf(input.publicKey, 128)
    const peerId = textOf(input.peerId, 64)
    if (!isPeerId(peerId) || !input.signature) throw new MeetingError('meeting.invite-invalid', INVITE_INVALID, 403)
    const raw = Buffer.from(publicKey, 'base64')
    if (raw.length !== 32 || peerIdOf(raw) !== peerId) {
      throw new MeetingError('meeting.invite-invalid', INVITE_INVALID, 403)
    }
    if (!verifyEd25519(joinSignMessage(meeting.id, code, nonce), input.signature, raw)) {
      throw new MeetingError('meeting.invite-invalid', INVITE_INVALID, 403)
    }
    // 验签通过才判定拉黑：被移出的成员持有效票据也进不来。
    if (meeting.banned.has(peerId)) throw new MeetingError('meeting.peer-kicked', '你已被主持人移出会议', 403)

    const invite = meeting.invites.get(codeHash(code))
    if (!invite) throw new MeetingError('meeting.invite-invalid', INVITE_INVALID, 403)
    if (invite.expiresAt < at) throw new MeetingError('meeting.invite-expired', '邀请码已过期，请联系主持人重新邀请', 403)

    const existing = meeting.participants.get(peerId)
    if (invite.usedAt !== null) {
      // 已用邀请码只允许原受邀者重连；其他成员拿同一个码不能复用。
      if (!existing || existing.inviteId !== invite.id) {
        throw new MeetingError('meeting.invite-invalid', INVITE_INVALID, 403)
      }
      existing.token = generateToken()
      existing.lastSeen = at
      existing.offline = false
      existing.reservedUntil = null
      if (textOf(input.name, 32)) existing.name = displayNameOf(input.name, peerId)
      meeting.lastActivity = at
      return this.joinResult(meeting, existing)
    }

    if (!existing && meeting.participants.size >= MEETING_CAPS[meeting.type]) {
      throw new MeetingError('meeting.full', `会议室已满（当前类型上限 ${MEETING_CAPS[meeting.type]} 人）`, 409)
    }
    const participant: Participant = existing ?? {
      peerId,
      publicKey,
      token: generateToken(),
      name: displayNameOf(input.name, peerId),
      joinedAt: at,
      seq: ++meeting.participantSeq,
      inviteId: invite.id,
      lastSeen: at,
      offline: false,
      reservedUntil: null,
    }
    participant.token = existing ? generateToken() : participant.token
    participant.publicKey = publicKey
    participant.lastSeen = at
    invite.usedAt = at
    meeting.participants.set(peerId, participant)
    meeting.lastActivity = at
    return this.joinResult(meeting, participant)
  }

  /** 受邀者轮询：返回自己的信令与最新成员列表。 */
  poll (token: unknown, after: unknown): PollResult {
    const meeting = this.prune()
    const participant = meeting ? this.participantByToken(meeting, token) : null
    // 区分两种 401：会议到期被回收 vs 会话失效，界面才能给出不同原因。
    if (!meeting || !participant) {
      if (!meeting && this.expired) throw new MeetingError('meeting.expired', '会议已到有效期上限并结束，请联系主持人重新建会', 401)
      throw new MeetingError('meeting.unauthorized', '会话已失效，请重新入会', 401)
    }
    const at = this.now()
    participant.lastSeen = at
    participant.offline = false
    participant.reservedUntil = null
    meeting.lastActivity = at
    // 有人在线就续期 DHT 上的 rendezvous 记录，受邀者随时能解析到地址。
    if (at - meeting.dhtPublishedAt >= DHT_REFRESH_MS) this.publishRoom(meeting)
    this.pruneSignals(meeting, at)
    const cursor = Number.isFinite(Number(after)) ? Math.max(0, Math.floor(Number(after))) : 0
    const messages = meeting.signals
      .filter(message => message.to === participant.peerId && message.seq > cursor)
      .map(message => ({ seq: message.seq, from: message.from, kind: message.kind, payload: message.payload }))
    return {
      cursor: meeting.signalSeq,
      messages,
      participants: [...meeting.participants.values()].map(participantView),
      meeting: { id: meeting.id, type: meeting.type, title: meeting.title, capacity: MEETING_CAPS[meeting.type] },
      self: { peerId: participant.peerId, name: participant.name, seq: participant.seq },
      sharer: meeting.sharer,
      iceServers: meeting.iceServers,
    }
  }

  /** 转发一条信令给房间内成员。 */
  signal (token: unknown, input: SignalInput): { seq: number } {
    const meeting = this.prune()
    const participant = meeting ? this.participantByToken(meeting, token) : null
    if (!meeting || !participant) throw new MeetingError('meeting.unauthorized', '会话已失效，请重新入会', 401)
    const kind = input.kind
    if (!SIGNAL_KINDS.has(kind)) {
      throw new MeetingError('meeting.signal-invalid', '不支持的信令类型', 400)
    }
    const target = meeting.participants.get(textOf(input.toPeerId, 64))
    if (!target) throw new MeetingError('meeting.signal-invalid', '目标成员不在会议中', 404)
    if (payloadSize(input.payload) > SIGNAL_MAX_BYTES) {
      throw new MeetingError('meeting.signal-invalid', '信令内容过大', 413)
    }
    const shapeError = signalShapeError(kind, input.payload)
    if (shapeError) throw new MeetingError('meeting.signal-invalid', shapeError, 400)
    const seq = this.pushSignal(meeting, participant.peerId, target.peerId, kind, input.payload)
    meeting.lastActivity = this.now()
    return { seq }
  }

  leave (token: unknown): { ok: true } {
    const meeting = this.prune()
    const participant = meeting ? this.participantByToken(meeting, token) : null
    if (!meeting || !participant) return { ok: true }
    this.removeParticipant(meeting, participant)
    return { ok: true }
  }

  /** 投屏占位：同一时刻只允许一名成员共享，避免多人同时推高清。 */
  claimShare (token: unknown, on: unknown): { sharer: string | null } {
    const meeting = this.prune()
    const participant = meeting ? this.participantByToken(meeting, token) : null
    if (!meeting || !participant) throw new MeetingError('meeting.unauthorized', '会话已失效，请重新入会', 401)
    if (meeting.type !== 'screen') throw new MeetingError('meeting.feature-locked', '当前会议类型不支持投屏', 409)
    if (on === true) {
      if (meeting.sharer && meeting.sharer !== participant.peerId) {
        throw new MeetingError('meeting.share-busy', '已有成员正在投屏', 409)
      }
      meeting.sharer = participant.peerId
    } else if (meeting.sharer === participant.peerId) {
      meeting.sharer = null
    }
    meeting.lastActivity = this.now()
    return { sharer: meeting.sharer }
  }

  kick (peerId: unknown): { ok: true } {
    const meeting = this.requireMeeting()
    const target = textOf(peerId, 64)
    const participant = meeting.participants.get(target)
    if (!participant) throw new MeetingError('meeting.not-found', '成员不在会议中', 404)
    const identity = this.deps.identity()
    if (identity && identity.peerId === target) throw new MeetingError('meeting.self-kick', '不能移出主持人自己', 400)
    // 拉黑后再移除：同一 peerId 换邀请码也回不来，直到会议结束。
    meeting.banned.add(participant.peerId)
    this.removeParticipant(meeting, participant)
    return { ok: true }
  }

  end (): { ok: true } {
    const meeting = this.prune()
    if (!meeting) throw new MeetingError('meeting.not-started', '当前没有进行中的会议', 404)
    for (const participant of meeting.participants.values()) {
      this.pushSignal(meeting, participant.peerId, participant.peerId, 'leave', null)
    }
    // 结束要在 DHT 上留墓碑：旧邀请不能再解析到已结束的会议。
    this.tombstoneRoom(meeting)
    this.meeting = null
    return { ok: true }
  }

  /** 为本机 P2P 身份签发加入消息；受邀者用它证明自己运行着 P2P 节点。 */
  signJoin (meetingId: unknown, code: unknown, nonce: unknown): { peerId: string; publicKey: string; signature: string } {
    const identity = this.deps.identity()
    if (!identity) throw new MeetingError('meeting.p2p-off', '请先在「设置 → 大数据」开通 P2P 网络', 409)
    const id = textOf(meetingId, 64)
    const normalized = normalizeCode(textOf(code, 32))
    const value = textOf(nonce, 64)
    if (!id || !normalized || !value) throw new MeetingError('meeting.invite-invalid', '缺少会议信息或邀请码', 400)
    return {
      peerId: identity.peerId,
      publicKey: identity.publicKeyBase64,
      signature: identity.sign(joinSignMessage(id, normalized, value)),
    }
  }

  private requireMeeting (): ActiveMeeting {
    const meeting = this.prune()
    if (!meeting) throw new MeetingError('meeting.not-started', '当前没有进行中的会议', 404)
    return meeting
  }

  private joinResult (meeting: ActiveMeeting, participant: Participant): JoinResult {
    return {
      token: participant.token,
      meeting: { id: meeting.id, type: meeting.type, title: meeting.title, capacity: MEETING_CAPS[meeting.type] },
      self: { peerId: participant.peerId, name: participant.name, seq: participant.seq },
      participants: [...meeting.participants.values()].map(participantView),
      sharer: meeting.sharer,
      iceServers: meeting.iceServers,
    }
  }

  private participantByToken (meeting: ActiveMeeting, token: unknown): Participant | null {
    const value = textOf(token, 128)
    if (!value) return null
    for (const participant of meeting.participants.values()) {
      if (participant.token === value) return participant
    }
    return null
  }

  private removeParticipant (meeting: ActiveMeeting, participant: Participant): void {
    meeting.participants.delete(participant.peerId)
    if (meeting.sharer === participant.peerId) meeting.sharer = null
    for (const other of meeting.participants.values()) {
      this.pushSignal(meeting, participant.peerId, other.peerId, 'leave', null)
    }
    meeting.lastActivity = this.now()
  }

  private pushSignal (meeting: ActiveMeeting, from: string, to: string, kind: SignalMessage['kind'], payload: unknown): number {
    const seq = ++meeting.signalSeq
    meeting.signals.push({ seq, from, to, kind, payload, at: this.now() })
    if (meeting.signals.length > SIGNAL_QUEUE_MAX) meeting.signals.splice(0, meeting.signals.length - SIGNAL_QUEUE_MAX)
    return seq
  }

  private pruneSignals (meeting: ActiveMeeting, at: number): void {
    if (!meeting.signals.length) return
    meeting.signals = meeting.signals.filter(message => at - message.at <= SIGNAL_TTL_MS)
  }

  private pruneInvites (meeting: ActiveMeeting, at: number): void {
    for (const [hash, invite] of meeting.invites) {
      if (invite.usedAt === null && invite.expiresAt < at) meeting.invites.delete(hash)
    }
  }

  /** 下一次发布的版本号：同键记录只接受更高版本，所以必须先读当前最高版本再加一。 */
  private async nextVersion (recordKey: string): Promise<number> {
    const records = await this.deps.p2p!.find(recordKey)
    return records.reduce((max, record) => Math.max(max, record.version), 0) + 1
  }

  /** 把一次发布排进串行链：读版本、签名与写入按队列顺序执行，失败不影响后续；返回本次是否成功。 */
  private enqueuePublish (build: () => Promise<unknown>): Promise<boolean> {
    const job = this.dhtChain.then(build)
    this.dhtChain = job.catch(() => {})
    return job.then(() => true, () => false)
  }

  /** 发布（或续期）会议的 rendezvous 记录；只在接入 P2P 时执行，失败不影响会议本身。 */
  private publishRoom (meeting: ActiveMeeting): void {
    const p2p = this.deps.p2p
    const identity = this.deps.identity()
    if (!p2p || !identity) return
    const at = this.now()
    meeting.dhtPublishedAt = at
    const endpoint = this.deps.baseUrl()
    const inviteHashes = [...meeting.invites.values()].filter(item => item.usedAt === null).map(item => item.hash)
    // 寻址是增强能力：发布失败只降级为「需手填地址」，并重置标记以便下次轮询重试。
    void this.enqueuePublish(async () => {
      const version = await this.nextVersion(meetingRoomKey(meeting.id))
      return await p2p.publish(signRecord(identity, {
        recordKey: meetingRoomKey(meeting.id),
        kind: 'room',
        dataset: meeting.id,
        version,
        payload: {
          roomId: meeting.id,
          appId: MEETING_APP_ID,
          versionHash: sha256Hex(meeting.id).slice(0, 16),
          endpoint,
          expiresAt: at + DHT_ROOM_TTL_MS,
          type: meeting.type,
          title: meeting.title,
          inviteHashes,
        },
        expiresAt: at + DHT_ROOM_TTL_MS,
      }))
    }).then(ok => { if (!ok) meeting.dhtPublishedAt = 0 })
  }

  /** 发布邀请票据记录；只放 codeHash，不放邀请码明文。 */
  private publishInvite (meeting: ActiveMeeting, invite: Invite): void {
    const p2p = this.deps.p2p
    const identity = this.deps.identity()
    if (!p2p || !identity) return
    const recordKey = meetingInviteKey(meeting.id, invite.id)
    this.enqueuePublish(async () => {
      const version = await this.nextVersion(recordKey)
      return await p2p.publish(signRecord(identity, {
        recordKey,
        kind: 'invite',
        dataset: `${meeting.id}:${invite.id}`,
        version,
        payload: {
          inviteId: invite.id,
          roomId: meeting.id,
          nonce: invite.hash,
          codeHash: invite.hash,
          endpoint: this.deps.baseUrl(),
          expiresAt: invite.expiresAt,
        },
        expiresAt: invite.expiresAt,
      }))
    })
  }

  /** 撤销邀请时写墓碑：短过期时间覆盖旧版本，已拿码者不能继续解析。 */
  private tombstoneInvite (invite: Invite): void {
    const p2p = this.deps.p2p
    const identity = this.deps.identity()
    const meeting = this.meeting
    if (!p2p || !identity || !meeting) return
    const at = this.now()
    const recordKey = meetingInviteKey(meeting.id, invite.id)
    this.enqueuePublish(async () => {
      const version = await this.nextVersion(recordKey)
      return await p2p.publish(signRecord(identity, {
        recordKey,
        kind: 'invite',
        dataset: `${meeting.id}:${invite.id}`,
        version,
        payload: { inviteId: invite.id, roomId: meeting.id, nonce: invite.hash, revoked: true, endpoint: '', expiresAt: at + 60_000 },
        expiresAt: at + 60_000,
      }))
    })
  }

  /** 会议结束时写墓碑 rendezvous：地址清空、短过期，旧邀请码立即失效。 */
  private tombstoneRoom (meeting: ActiveMeeting): void {
    const p2p = this.deps.p2p
    const identity = this.deps.identity()
    if (!p2p || !identity) return
    const at = this.now()
    this.enqueuePublish(async () => {
      const version = await this.nextVersion(meetingRoomKey(meeting.id))
      return await p2p.publish(signRecord(identity, {
        recordKey: meetingRoomKey(meeting.id),
        kind: 'room',
        dataset: meeting.id,
        version,
        payload: {
          roomId: meeting.id,
          appId: MEETING_APP_ID,
          versionHash: sha256Hex(meeting.id).slice(0, 16),
          endpoint: '',
          ended: true,
          inviteHashes: [],
          expiresAt: at + 60_000,
        },
        expiresAt: at + 60_000,
      }))
    })
  }

  /**
   * 过期邀请与长时间无活动的会议在这里回收；返回当前会议。
   * 掉线成员先保留名额 RECONNECT_GRACE_MS，保留期内重新轮询即恢复；过期未回才移出。
   */
  private prune (): ActiveMeeting | null {
    const meeting = this.meeting
    if (!meeting) return null
    const at = this.now()
    if (at - meeting.lastActivity > MEETING_IDLE_MS || at >= meeting.expiresAt) {
      this.expired = at >= meeting.expiresAt
      this.meeting = null
      return null
    }
    this.expired = false
    for (const participant of meeting.participants.values()) {
      if (at - participant.lastSeen <= PARTICIPANT_STALE_MS) continue
      if (!participant.offline) {
        participant.offline = true
        participant.reservedUntil = at + RECONNECT_GRACE_MS
        continue
      }
      if (participant.reservedUntil !== null && participant.reservedUntil <= at) this.removeParticipant(meeting, participant)
    }
    this.pruneSignals(meeting, at)
    return meeting
  }

  /** 加入限频：同一来源每分钟最多 10 次，避免撞邀请码。 */
  private limitJoin (ip: string, at: number): void {
    const windowStart = at - 60_000
    const attempts = (this.joinAttempts.get(ip) ?? []).filter(time => time > windowStart)
    if (attempts.length >= 10) throw new MeetingError('meeting.rate-limited', '尝试过于频繁，请稍后再试', 429)
    attempts.push(at)
    this.joinAttempts.set(ip, attempts)
    if (this.joinAttempts.size > 500) {
      for (const [key, times] of this.joinAttempts) {
        if (!times.some(time => time > windowStart)) this.joinAttempts.delete(key)
      }
    }
  }
}
