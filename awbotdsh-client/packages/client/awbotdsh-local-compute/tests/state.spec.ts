import { describe, expect, it } from 'vitest'
import { closed, heartbeatAccepted, requestOpen, sessionEstablished, stateOf } from '../src/session/state.js'

describe('接单状态机', () => {
  it('没有 Key 时不能进入可接单', () => {
    expect(requestOpen(false, true).phase).toBe('failed')
    expect(requestOpen(false, true).accepting).toBe(false)
  })

  it('意图关闭时保持 closed', () => {
    expect(requestOpen(true, false).phase).toBe('closed')
  })

  it('会话未建立时心跳成功也不报可接单', () => {
    const registered = stateOf('registered')
    expect(heartbeatAccepted(registered, true).accepting).toBe(false)
  })

  it('会话建立且能力健康才进入 accepting', () => {
    const up = sessionEstablished(stateOf('registered'))
    expect(up.phase).toBe('session-up')
    expect(heartbeatAccepted(up, true)).toMatchObject({ phase: 'accepting', accepting: true })
  })

  it('能力不健康时回落到 registered 并给出原因', () => {
    const up = sessionEstablished(stateOf('registered'))
    expect(heartbeatAccepted(up, false)).toMatchObject({ phase: 'registered', accepting: false })
  })

  it('关闭后 accepting 恒为 false', () => {
    expect(closed()).toMatchObject({ phase: 'closed', accepting: false })
  })
})
