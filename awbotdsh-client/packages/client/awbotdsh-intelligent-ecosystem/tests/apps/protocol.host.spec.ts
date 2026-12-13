import { describe, expect, it } from 'vitest'
import {
  INPUT_BUFFER_FRAMES,
  MAX_FRAME_BYTES,
  MOVE_STEP,
  SNAPSHOT_INTERVAL_TICKS,
  STATE_BOUND,
  SeqGuard,
  TICK_HZ,
  TICK_MS,
  applyInput,
  buildSnapshot,
  createInitialState,
  decodeFrame,
  encodeFrame,
  frameBytes,
  parseFrame,
  stepTick,
  type InputFrame,
} from '../../src/apps/protocol.ts'

function input(seq: number, dx = 1, dy = 0, peerId = 'peer_a'): InputFrame {
  return { type: 'input', seq, peerId, move: { dx, dy } }
}

function issuesOf(raw: unknown, options: Parameters<typeof parseFrame>[1] = {}): string[] {
  const verdict = parseFrame(raw, options)
  expect(verdict.ok).toBe(false)
  return verdict.ok ? [] : verdict.issues.map(item => `${item.path}:${item.code}`)
}

describe('protocol: 参数常量', () => {
  it('tick 20Hz、输入缓冲 2 帧、快照 1 次/秒、单帧 64KB', () => {
    expect(TICK_HZ).toBe(20)
    expect(TICK_MS).toBe(50)
    expect(INPUT_BUFFER_FRAMES).toBe(2)
    expect(SNAPSHOT_INTERVAL_TICKS).toBe(20)
    expect(MAX_FRAME_BYTES).toBe(64 * 1024)
  })
})

describe('protocol: 帧校验', () => {
  it('接受七类合法帧', () => {
    const frames = [
      { type: 'join', seq: 1, peerId: 'peer_a', ticket: 't', versionHash: 'v', assetManifestHash: 'a' },
      { type: 'leave', seq: 2, peerId: 'peer_a', reason: 'done' },
      { type: 'input', seq: 3, peerId: 'peer_a', move: { dx: 1, dy: -0.5 } },
      { type: 'snapshot', seq: 4, tick: 12, state: { tick: 12, seq: 3, counter: 3, x: 10, y: 0 } },
      { type: 'delta', seq: 5, tick: 13, patch: [{ key: 'x', value: 20 }] },
      { type: 'ping', seq: 6, at: 1_700_000_000_000 },
      { type: 'pong', seq: 7, at: 1_700_000_000_001 },
    ]
    for (const frame of frames) {
      const verdict = parseFrame(frame)
      expect(verdict.ok).toBe(true)
    }
  })

  it('拒绝未知类型与非对象', () => {
    expect(issuesOf({ type: 'chat', seq: 1 })).toEqual(['type:frame.type'])
    expect(issuesOf('[1,2,3]')).toEqual([':frame.not-object'])
    expect(issuesOf('not json')).toEqual([':frame.json'])
  })

  it('seq 必须是非负整数', () => {
    expect(issuesOf({ type: 'ping', seq: -1, at: 1 })).toEqual(['seq:seq.invalid'])
    expect(issuesOf({ type: 'ping', seq: 1.5, at: 1 })).toEqual(['seq:seq.invalid'])
    expect(issuesOf({ type: 'ping', at: 1 })).toEqual(['seq:seq.invalid'])
  })

  it('输入帧的 move 必须是 -1..1 的有限数字', () => {
    expect(issuesOf({ type: 'input', seq: 1, peerId: 'peer_a', move: { dx: 2, dy: 0 } })).toEqual(['move.dx:dx.max'])
    expect(issuesOf({ type: 'input', seq: 1, peerId: 'peer_a', move: { dx: 0, dy: 'up' } })).toEqual(['move.dy:dy.type'])
    expect(issuesOf({ type: 'input', seq: 1, peerId: 'peer_a', move: null })).toEqual(['move:move.type'])
    expect(issuesOf({ type: 'input', seq: 1, peerId: '', move: { dx: 0, dy: 0 } })).toEqual(['peerId:peerId.invalid'])
  })

  it('delta 只允许写已知标量，最多 16 个操作', () => {
    expect(issuesOf({ type: 'delta', seq: 1, tick: 1, patch: [] })).toEqual(['patch:patch.shape'])
    expect(issuesOf({ type: 'delta', seq: 1, tick: 1, patch: [{ key: 'secret', value: 1 }] })).toEqual(['patch[0].key:patch.key'])
    const many = Array.from({ length: 17 }, () => ({ key: 'x', value: 1 }))
    expect(issuesOf({ type: 'delta', seq: 1, tick: 1, patch: many })).toEqual(['patch:patch.shape'])
  })

  it('快照的状态字段必须齐全且为有限数字', () => {
    expect(issuesOf({ type: 'snapshot', seq: 1, tick: 1, state: { tick: 1, seq: 1, counter: 0, x: 0 } })).toContain('state.y:y.type')
    expect(issuesOf({ type: 'snapshot', seq: 1, tick: 1, state: null })).toEqual(['state:state.type'])
  })

  it('绑定 peerId 的连接拒绝帧内冒用身份', () => {
    const verdict = parseFrame(input(1), { peerId: 'peer_b' })
    expect(verdict.ok).toBe(false)
    if (verdict.ok) return
    expect(verdict.issues.map(item => item.code)).toEqual(['peerId.mismatch'])
    expect(parseFrame(input(1), { peerId: 'peer_a' }).ok).toBe(true)
  })

  it('单帧 64KB 上限：文本与对象两种入口都判', () => {
    const oversized = { type: 'leave', seq: 1, peerId: 'peer_a', reason: 'x'.repeat(MAX_FRAME_BYTES) }
    const text = JSON.stringify(oversized)
    expect(issuesOf(text)).toEqual([':frame.too-large'])
    expect(issuesOf(oversized)).toEqual([':frame.too-large'])
    // 收紧上限同样生效（信令面只允许小帧）
    expect(issuesOf(JSON.stringify(input(1)), { maxBytes: 16 })).toEqual([':frame.too-large'])
    expect(parseFrame(JSON.stringify(input(1))).ok).toBe(true)
  })

  it('encodeFrame 超限直接抛错，frameBytes 与编码结果一致', () => {
    const frame = input(1)
    const text = encodeFrame(frame)
    expect(frameBytes(frame)).toBe(Buffer.byteLength(text, 'utf8'))
    expect(decodeFrame(text).ok).toBe(true)
    expect(() => encodeFrame({ type: 'leave', seq: 1, peerId: 'peer_a', reason: 'x'.repeat(MAX_FRAME_BYTES) })).toThrow(RangeError)
  })
})

describe('protocol: 序号守卫', () => {
  it('严格递增才接受，重复与非整数丢弃', () => {
    const guard = new SeqGuard()
    expect(guard.lastAccepted).toBe(-1)
    expect(guard.accept(1)).toBe(true)
    expect(guard.accept(1)).toBe(false)
    expect(guard.accept(0)).toBe(false)
    expect(guard.accept(1.5)).toBe(false)
    expect(guard.accept(2)).toBe(true)
    expect(guard.lastAccepted).toBe(2)
    guard.reset()
    expect(guard.lastAccepted).toBe(-1)
    expect(guard.accept(1)).toBe(true)
  })
})

describe('protocol: 宿主权威状态', () => {
  it('applyInput 顺序推进，陈旧帧原样丢弃', () => {
    const state = createInitialState()
    const next = applyInput(state, input(1, 1, 0))
    expect(next).toEqual({ tick: 0, seq: 1, counter: 1, x: MOVE_STEP, y: 0 })
    expect(state).toEqual(createInitialState())
    // 重复序号与更小序号都不生效
    expect(applyInput(next, input(1, 1, 1))).toBe(next)
    expect(applyInput(next, input(0, 1, 1))).toBe(next)
  })

  it('位置裁剪到 ±STATE_BOUND', () => {
    const state = { tick: 0, seq: 0, counter: 0, x: STATE_BOUND - 5, y: -STATE_BOUND + 5 }
    const next = applyInput(state, input(1, 1, -1))
    expect(next.x).toBe(STATE_BOUND)
    expect(next.y).toBe(-STATE_BOUND)
  })

  it('stepTick 每 tick 只消费 INPUT_BUFFER_FRAMES 帧并按序号排序', () => {
    let state = createInitialState()
    const pending = [input(3, 0, 1), input(1, 1, 0), input(2, 0, 1)]
    state = stepTick(state, pending)
    // 乱序到达时按序号 1 → 2 应用，第 3 帧留到下一 tick
    expect(state).toMatchObject({ tick: 1, seq: 2, counter: 2, x: MOVE_STEP, y: MOVE_STEP })
    state = stepTick(state, pending.filter(frame => frame.seq > state.seq))
    expect(state).toMatchObject({ tick: 2, seq: 3, counter: 3, x: MOVE_STEP, y: 2 * MOVE_STEP })
    // 无输入也推进 tick（20Hz 时钟与输入无关）
    expect(stepTick(state).tick).toBe(3)
  })

  it('buildSnapshot 深拷贝状态，改快照不污染权威状态', () => {
    const state = applyInput(createInitialState(), input(1, 1, 0))
    const snapshot = buildSnapshot(state, 100)
    expect(snapshot).toMatchObject({ type: 'snapshot', seq: 100, tick: 0 })
    snapshot.state.x = STATE_BOUND
    expect(state.x).toBe(MOVE_STEP)
    expect(buildSnapshot(state).seq).toBe(state.seq)
  })
})
