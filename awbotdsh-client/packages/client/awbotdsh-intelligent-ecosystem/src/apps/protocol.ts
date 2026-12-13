/**
 * 房间消息协议与校验（设计 §6.2 房间协议、§13.3 第 11 条联机协议参数）。
 *
 * 传输无关：本模块只认识 JSON 值，不认识 socket。校验是手写的 zod 风格判定，返回结构化
 * 问题列表而不抛异常——帧来自不可信的对端（§14.3），调用方按 `ok` 决定丢弃或计数。
 * 参数：tick 20Hz、每 tick 至多消费 2 帧输入（输入缓冲 2 帧）、快照 1 次/秒、单帧 ≤ 64KB。
 * 宿主权威：`applyInput` / `stepTick` 是宿主侧示例实现（计数器 + 位置），对端不直接改状态。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/apps/protocol
 */
import { Buffer } from 'node:buffer'

/** tick 频率：20Hz（§13.3 第 11 条）。 */
export const TICK_HZ = 20
/** 单 tick 毫秒数，`1000 / TICK_HZ`。 */
export const TICK_MS = 1000 / TICK_HZ
/** 每 tick 最多消费的输入帧数（输入缓冲 2 帧），多余的在下一 tick 处理，不丢。 */
export const INPUT_BUFFER_FRAMES = 2
/** 快照间隔：1 次/秒，其余 tick 走增量。 */
export const SNAPSHOT_INTERVAL_TICKS = TICK_HZ
/** 单帧字节上限 64KB；超过即视为异常输入，不解析。 */
export const MAX_FRAME_BYTES = 64 * 1024

/** 全部合法帧类型；新增类型必须同时出现在这里，否则 `parseFrame` 拒绝。 */
export const FRAME_TYPES = ['join', 'leave', 'input', 'snapshot', 'delta', 'ping', 'pong'] as const
export type FrameType = (typeof FRAME_TYPES)[number]

/** 校验问题：`path` 指向帧内位置，`code` 供分支，`message` 供诊断。 */
export interface FrameIssue {
  path: string
  code: string
  message: string
}

/** 入房帧：票据 + 版本/资产哈希，房主据此决定分配座位还是拒绝。 */
export interface JoinFrame {
  type: 'join'
  seq: number
  peerId: string
  ticket: string
  versionHash: string
  assetManifestHash: string
}

/** 离房帧：正常离开，不保留座位。 */
export interface LeaveFrame {
  type: 'leave'
  seq: number
  peerId: string
  reason?: string | undefined
}

/** 输入帧：只带意图（位移向量），状态解释权在房主。 */
export interface MoveVector {
  /** -1..1，单帧位移上限由宿主换算。 */
  dx: number
  dy: number
}

export interface InputFrame {
  type: 'input'
  seq: number
  peerId: string
  move: MoveVector
}

/** 宿主权威状态（示例实现：计数器 + 平面位置）。 */
export interface GameState {
  tick: number
  /** 已应用的最后一个输入序号。 */
  seq: number
  counter: number
  x: number
  y: number
}

/** 单个状态写入操作；增量只允许写这几个标量，避免任意键注入。 */
export interface StateOp {
  key: 'tick' | 'seq' | 'counter' | 'x' | 'y'
  value: number
}

/** 全量快照：入房与重连的唯一补帧手段。 */
export interface SnapshotFrame {
  type: 'snapshot'
  seq: number
  tick: number
  state: GameState
}

/** 增量帧：`patch` 非空，最多 16 个操作。 */
export interface DeltaFrame {
  type: 'delta'
  seq: number
  tick: number
  patch: readonly StateOp[]
}

export interface PingFrame {
  type: 'ping'
  seq: number
  at: number
}

export interface PongFrame {
  type: 'pong'
  seq: number
  at: number
}

/** 协议帧的封闭联合：没有透传的 `unknown` 分支。 */
export type Frame = JoinFrame | LeaveFrame | InputFrame | SnapshotFrame | DeltaFrame | PingFrame | PongFrame

/** 校验选项：可收紧字节上限，可绑定连接身份。 */
export interface ParseFrameOptions {
  /** 覆盖 {@link MAX_FRAME_BYTES}，用于分阶段收紧（如信令面只允许小帧）。 */
  maxBytes?: number | undefined
  /** 连接已认证的 peerId：非空则帧内 peerId 必须与之一致，防冒用（§14.3）。 */
  peerId?: string | undefined
}

export type FrameVerdict = { ok: true; frame: Frame } | { ok: false; issues: readonly FrameIssue[] }

const MAX_PEER_ID_CHARS = 64
const MAX_TICKET_CHARS = 4096
const MAX_HASH_CHARS = 128
const MAX_REASON_CHARS = 256
const MAX_DELTA_OPS = 16
const MAX_MOVE_ABS = 1
/** 时间戳上界（毫秒）：`Date` 能表示的最大值，超过即视为伪造时间。 */
const MAX_TIME_MS = 8_640_000_000_000_000
const STATE_KEYS: readonly StateOp['key'][] = ['tick', 'seq', 'counter', 'x', 'y']

function issue(path: string, code: string, message: string): FrameIssue {
  return { path, code, message }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

/** 严格递增序号守卫：乱序、重复、非整数一律丢弃（每连接一份）。 */
export class SeqGuard {
  private last = -1

  /** 接受则前进并返回 true；否则保持原状返回 false。 */
  accept(seq: number): boolean {
    if (!Number.isInteger(seq) || seq <= this.last) return false
    this.last = seq
    return true
  }

  /** 已接受的最后一个序号；从未接受过为 -1。 */
  get lastAccepted(): number {
    return this.last
  }

  reset(): void {
    this.last = -1
  }
}

function readSeq(row: Record<string, unknown>, issues: FrameIssue[]): number | null {
  const value = row.seq
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
    issues.push(issue('seq', 'seq.invalid', 'seq 必须是非负整数且单调递增'))
    return null
  }
  return value
}

function readString(
  row: Record<string, unknown>,
  key: string,
  issues: FrameIssue[],
  maxChars: number,
  code: string,
): string | null {
  const value = row[key]
  if (typeof value !== 'string' || !value.trim() || value.length > maxChars) {
    issues.push(issue(key, code, `${key} 必须是非空字符串且不超过 ${maxChars} 字符`))
    return null
  }
  return value
}

function readNumber(
  row: Record<string, unknown>,
  key: string,
  issues: FrameIssue[],
  options: { min?: number; max?: number; integer?: boolean; path?: string } = {},
): number | null {
  const value = row[key]
  const path = options.path ?? key
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    issues.push(issue(path, `${key}.type`, `${key} 必须是有限数字`))
    return null
  }
  if (options.integer === true && !Number.isInteger(value)) {
    issues.push(issue(path, `${key}.integer`, `${key} 必须是整数`))
    return null
  }
  if (options.min !== undefined && value < options.min) {
    issues.push(issue(path, `${key}.min`, `${key} 不能小于 ${options.min}`))
    return null
  }
  if (options.max !== undefined && value > options.max) {
    issues.push(issue(path, `${key}.max`, `${key} 不能大于 ${options.max}`))
    return null
  }
  return value
}

function readState(raw: unknown, issues: FrameIssue[]): GameState | null {
  if (!isPlainObject(raw)) {
    issues.push(issue('state', 'state.type', 'state 必须是对象'))
    return null
  }
  const before = issues.length
  const tick = readNumber(raw, 'tick', issues, { min: 0, integer: true, path: 'state.tick' })
  const seq = readNumber(raw, 'seq', issues, { min: 0, integer: true, path: 'state.seq' })
  const counter = readNumber(raw, 'counter', issues, { min: 0, integer: true, path: 'state.counter' })
  const x = readNumber(raw, 'x', issues, { path: 'state.x' })
  const y = readNumber(raw, 'y', issues, { path: 'state.y' })
  if (issues.length > before || tick === null || seq === null || counter === null || x === null || y === null) return null
  return { tick, seq, counter, x, y }
}

function readPatch(raw: unknown, issues: FrameIssue[]): readonly StateOp[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_DELTA_OPS) {
    issues.push(issue('patch', 'patch.shape', `patch 必须是 1..${MAX_DELTA_OPS} 项的数组`))
    return null
  }
  const patch: StateOp[] = []
  for (const [index, entry] of raw.entries()) {
    if (!isPlainObject(entry)) {
      issues.push(issue(`patch[${index}]`, 'patch.op', '增量操作必须是对象'))
      return null
    }
    const key = entry.key
    if (typeof key !== 'string' || !(STATE_KEYS as readonly string[]).includes(key)) {
      issues.push(issue(`patch[${index}].key`, 'patch.key', `patch.key 必须是 ${STATE_KEYS.join('/')} 之一`))
      return null
    }
    const value = readNumber(entry, 'value', issues, { path: `patch[${index}].value` })
    if (value === null) return null
    patch.push({ key: key as StateOp['key'], value })
  }
  return patch
}

function parseTyped(type: FrameType, row: Record<string, unknown>, issues: FrameIssue[]): Frame | null {
  switch (type) {
    case 'join': {
      const seq = readSeq(row, issues)
      const peerId = readString(row, 'peerId', issues, MAX_PEER_ID_CHARS, 'peerId.invalid')
      const ticket = readString(row, 'ticket', issues, MAX_TICKET_CHARS, 'ticket.invalid')
      const versionHash = readString(row, 'versionHash', issues, MAX_HASH_CHARS, 'versionHash.invalid')
      const assetManifestHash = readString(row, 'assetManifestHash', issues, MAX_HASH_CHARS, 'assetManifestHash.invalid')
      if (seq === null || peerId === null || ticket === null || versionHash === null || assetManifestHash === null) return null
      return { type, seq, peerId, ticket, versionHash, assetManifestHash }
    }
    case 'leave': {
      const seq = readSeq(row, issues)
      const peerId = readString(row, 'peerId', issues, MAX_PEER_ID_CHARS, 'peerId.invalid')
      let reason: string | undefined
      if (row.reason !== undefined) {
        if (typeof row.reason !== 'string' || row.reason.length > MAX_REASON_CHARS) {
          issues.push(issue('reason', 'reason.invalid', `reason 必须是不超过 ${MAX_REASON_CHARS} 字符的字符串`))
        } else {
          reason = row.reason
        }
      }
      if (seq === null || peerId === null) return null
      return reason === undefined ? { type, seq, peerId } : { type, seq, peerId, reason }
    }
    case 'input': {
      const seq = readSeq(row, issues)
      const peerId = readString(row, 'peerId', issues, MAX_PEER_ID_CHARS, 'peerId.invalid')
      if (!isPlainObject(row.move)) {
        issues.push(issue('move', 'move.type', 'move 必须是 { dx, dy } 对象'))
        return null
      }
      const before = issues.length
      const dx = readNumber(row.move, 'dx', issues, { min: -MAX_MOVE_ABS, max: MAX_MOVE_ABS, path: 'move.dx' })
      const dy = readNumber(row.move, 'dy', issues, { min: -MAX_MOVE_ABS, max: MAX_MOVE_ABS, path: 'move.dy' })
      if (issues.length > before || dx === null || dy === null) return null
      if (seq === null || peerId === null) return null
      return { type, seq, peerId, move: { dx, dy } }
    }
    case 'snapshot': {
      const seq = readSeq(row, issues)
      const tick = readNumber(row, 'tick', issues, { min: 0, integer: true })
      const state = readState(row.state, issues)
      if (seq === null || tick === null || state === null) return null
      return { type, seq, tick, state }
    }
    case 'delta': {
      const seq = readSeq(row, issues)
      const tick = readNumber(row, 'tick', issues, { min: 0, integer: true })
      const patch = readPatch(row.patch, issues)
      if (seq === null || tick === null || patch === null) return null
      return { type, seq, tick, patch }
    }
    case 'ping':
    case 'pong': {
      const seq = readSeq(row, issues)
      const at = readNumber(row, 'at', issues, { min: 0, max: MAX_TIME_MS })
      if (seq === null || at === null) return null
      return { type, seq, at }
    }
  }
}

/**
 * 校验一帧：接受已解析的 JSON 值或线上文本（文本先按字节数判上限再解析）。
 * 任何不合规都返回 `ok: false` 与全部问题，绝不抛异常。
 */
export function parseFrame(raw: unknown, options: ParseFrameOptions = {}): FrameVerdict {
  const maxBytes = options.maxBytes ?? MAX_FRAME_BYTES
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    return { ok: false, issues: [issue('', 'limits.invalid', 'maxBytes 必须是正整数')] }
  }
  let value: unknown = raw
  if (typeof raw === 'string') {
    const bytes = utf8Bytes(raw)
    if (bytes > maxBytes) {
      return { ok: false, issues: [issue('', 'frame.too-large', `帧 ${bytes} 字节超过上限 ${maxBytes}`)] }
    }
    try {
      value = JSON.parse(raw) as unknown
    } catch (error) {
      void error
      return { ok: false, issues: [issue('', 'frame.json', '帧不是合法 JSON')] }
    }
  } else if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    let bytes: number
    try {
      bytes = utf8Bytes(JSON.stringify(raw))
    } catch (error) {
      void error
      return { ok: false, issues: [issue('', 'frame.serialize', '帧无法序列化为 JSON')] }
    }
    if (bytes > maxBytes) {
      return { ok: false, issues: [issue('', 'frame.too-large', `帧 ${bytes} 字节超过上限 ${maxBytes}`)] }
    }
  } else {
    return { ok: false, issues: [issue('', 'frame.not-object', '帧必须是对象')] }
  }
  if (!isPlainObject(value)) {
    return { ok: false, issues: [issue('', 'frame.not-object', '帧必须是对象')] }
  }
  const type = typeof value.type === 'string' && (FRAME_TYPES as readonly string[]).includes(value.type)
    ? value.type as FrameType
    : null
  if (type === null) {
    return { ok: false, issues: [issue('type', 'frame.type', `type 必须是 ${FRAME_TYPES.join('/')} 之一`)] }
  }
  const issues: FrameIssue[] = []
  const frame = parseTyped(type, value, issues)
  if (frame !== null && options.peerId !== undefined && 'peerId' in frame && frame.peerId !== options.peerId) {
    issues.push(issue('peerId', 'peerId.mismatch', '帧内 peerId 与连接身份不一致'))
  }
  if (frame === null || issues.length > 0) return { ok: false, issues }
  return { ok: true, frame }
}

/** 文本便捷入口：与 `parseFrame(text, options)` 相同。 */
export function decodeFrame(text: string, options: ParseFrameOptions = {}): FrameVerdict {
  return parseFrame(text, options)
}

/** 计算一帧的线上字节数（UTF-8 JSON）。 */
export function frameBytes(frame: Frame): number {
  return utf8Bytes(JSON.stringify(frame))
}

/** 编码为线上文本；超过 {@link MAX_FRAME_BYTES} 直接抛错，不发出超限帧。 */
export function encodeFrame(frame: Frame): string {
  const text = JSON.stringify(frame)
  const bytes = utf8Bytes(text)
  if (bytes > MAX_FRAME_BYTES) throw new RangeError(`帧 ${bytes} 字节超过上限 ${MAX_FRAME_BYTES}`)
  return text
}

/** 状态边界：位置裁到 ±1000，避免对端把坐标推到不可表示的值。 */
export const STATE_BOUND = 1000
/** 单帧位移换算步长：`move.dx * MOVE_STEP`。 */
export const MOVE_STEP = 10

export function createInitialState(): GameState {
  return { tick: 0, seq: 0, counter: 0, x: 0, y: 0 }
}

function clampPosition(value: number): number {
  return Math.min(STATE_BOUND, Math.max(-STATE_BOUND, value))
}

/**
 * 宿主权威的单帧输入应用（示例实现）：序号不前进的帧直接丢弃（返回原状态），
 * 否则计数器 +1 并按 `move` 位移。纯函数，不修改入参。
 */
export function applyInput(state: GameState, frame: InputFrame): GameState {
  if (!Number.isInteger(frame.seq) || frame.seq <= state.seq) return state
  return {
    tick: state.tick,
    seq: frame.seq,
    counter: state.counter + 1,
    x: clampPosition(state.x + frame.move.dx * MOVE_STEP),
    y: clampPosition(state.y + frame.move.dy * MOVE_STEP),
  }
}

/**
 * 一个 tick（20Hz）：tick +1，按序号升序消费至多 {@link INPUT_BUFFER_FRAMES} 帧待处理输入；
 * 其余帧留在调用方缓冲里等下一 tick，不丢弃。
 */
export function stepTick(state: GameState, inputs: readonly InputFrame[] = []): GameState {
  const pending = inputs
    .filter(frame => frame.seq > state.seq)
    .sort((a, b) => a.seq - b.seq)
    .slice(0, INPUT_BUFFER_FRAMES)
  let next: GameState = { ...state, tick: state.tick + 1 }
  for (const frame of pending) next = applyInput(next, frame)
  return next
}

/** 全量快照：深拷贝状态，调用方改快照不会污染权威状态。 */
export function buildSnapshot(state: GameState, seq: number = state.seq): SnapshotFrame {
  return { type: 'snapshot', seq, tick: state.tick, state: { ...state } }
}
