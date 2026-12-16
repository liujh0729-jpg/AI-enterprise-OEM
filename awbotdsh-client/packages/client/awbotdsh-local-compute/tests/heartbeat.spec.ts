import { describe, expect, it } from 'vitest'
import { Heartbeat } from '../src/session/heartbeat.js'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('周期性心跳', () => {
  it('连续失败到阈值后回调 onLost', async () => {
    const reasons: string[] = []
    let beats = 0
    const heartbeat = new Heartbeat({
      intervalMs: 5,
      failureThreshold: 2,
      beat: async () => { beats += 1; throw new Error('down') },
      onLost: (reason) => { reasons.push(reason) },
    })
    heartbeat.start()
    await wait(60)
    await heartbeat.stop()
    expect(reasons).toEqual(['down'])
    expect(beats).toBe(2)
  })

  it('成功后停止计数，不会误报中断', async () => {
    const reasons: string[] = []
    let calls = 0
    const heartbeat = new Heartbeat({
      intervalMs: 5,
      failureThreshold: 2,
      beat: async () => { calls += 1; if (calls === 1) throw new Error('blip') },
      onLost: (reason) => { reasons.push(reason) },
    })
    heartbeat.start()
    await wait(50)
    await heartbeat.stop()
    expect(reasons).toEqual([])
  })
})
