import { describe, expect, it } from 'vitest'
import {
  buildProductionCard, CARD_FIELDS, checkWholeJob, classifyTaskState, createProductionCardModule,
  mintRequestId, planOneFile, pollDelay, pollPlan, recoveryFor, shiftClipSrt,
} from '../../src/awb-marketing/hub/hub-production-card.ts'

describe('整单报价判定', () => {
  it('超过 3 次付费调用或链式调用时需要整单报价', () => {
    expect(checkWholeJob([{ kind: 'image', count: 4 }])).toMatchObject({ wholeJob: true })
    expect(checkWholeJob([{ kind: 'speech' }, { kind: 'video' }]).wholeJob).toBe(true)
    expect(checkWholeJob([{ kind: 'image' }, { kind: 'music' }])).toMatchObject({ wholeJob: false, paidCalls: 2 })
  })
})

describe('请求标识', () => {
  it('同一载荷稳定，参数一变就不同', () => {
    const a = mintRequestId({ kind: 'video', duration: 5, refs: ['x', 'y'] })
    expect(mintRequestId({ refs: ['x', 'y'], duration: 5, kind: 'video' })).toBe(a)
    expect(mintRequestId({ kind: 'video', duration: 6, refs: ['x', 'y'] })).not.toBe(a)
    expect(a).toMatch(/^req_[0-9a-f]{32}$/u)
  })
})

describe('生产卡', () => {
  it('六项字段齐全，每行一个请求标识，总价是算术和', () => {
    const card = buildProductionCard({
      work: '一条 15 秒获客视频',
      calls: [{ kind: 'video', count: 2, unitCost: 3 }, { kind: 'compose', unitCost: 0.5 }, { kind: 'speech' }],
    })
    expect(card.fields).toEqual([...CARD_FIELDS])
    expect(card.lines).toHaveLength(3)
    expect(new Set(card.lines.map(line => line.requestId)).size).toBe(3)
    expect(card.estimatedTotal).toBe(6.5)
    expect(card.unpriced).toBe(1)
    expect(card.callCount).toBe(4)
    expect(card.ifStop).toContain('保留')
  })

  it('全部未定价时总价为 null，而不是 0', () => {
    expect(buildProductionCard({ work: 'x', calls: [{ kind: 'image' }] }).estimatedTotal).toBeNull()
  })

  it('缺作品说明、未知类型或非法次数都拒绝', () => {
    expect(() => buildProductionCard({ work: ' ', calls: [{ kind: 'image' }] })).toThrow('要做什么')
    expect(() => buildProductionCard({ work: 'x', calls: [] })).toThrow('至少列出')
    expect(() => buildProductionCard({ work: 'x', calls: [{ kind: 'hologram' as never }] })).toThrow('未知的调用类型')
    expect(() => buildProductionCard({ work: 'x', calls: [{ kind: 'image', count: 0 }] })).toThrow('至少为 1')
    expect(() => buildProductionCard({ work: 'x', calls: [{ kind: 'image', unitCost: -1 }] })).toThrow('不能为负')
  })
})

describe('轮询与恢复', () => {
  it('间隔 2、5、10 后封顶 15', () => {
    expect([0, 1, 2, 3, 4, 20].map(pollDelay)).toEqual([2, 5, 10, 15, 15, 15])
    expect(pollPlan().maxDelaySec).toBe(15)
    expect(pollPlan('2026-12-21T12:00:00Z').rule).toContain('2026-12-21T12:00:00Z')
    expect(pollPlan().rule).toContain('30 分钟')
  })

  it('排队与运行不是失败，只有终态停止', () => {
    expect(['queued', 'running'].map(classifyTaskState)).toEqual(['continue', 'continue'])
    expect(classifyTaskState('succeeded')).toBe('done')
    expect(classifyTaskState('failed')).toBe('stop')
    expect(classifyTaskState('canceled')).toBe('stop')
    expect(classifyTaskState('weird')).toBe('check')
  })

  it('恢复策略区分沿用原请求标识与必须换新', () => {
    expect(recoveryFor('幂等冲突').retry).toBe('never')
    expect(recoveryFor('限流 / 并发已满').retry).toBe('same-id')
    expect(recoveryFor('参数或模型不兼容').retry).toBe('new-id')
    expect(recoveryFor('余额不足').retry).toBe('after-topup')
    expect(recoveryFor('响应丢失 / 不确定是否成功').steps[0]).toContain('先列出最近任务')
    expect(recoveryFor('未知', false).note).toContain('没有保存原载荷')
  })
})

describe('一文件交付', () => {
  it('先声明段数与秒数，拼接作为独立一行', () => {
    const plan = planOneFile({ clips: [{ durationSec: 4, lipSynced: true }, { durationSec: 6 }], narrationSec: 5 })
    expect(plan.announcement).toBe('2 段共约 10 秒，会按故事顺序拼成一条视频交付。')
    expect(plan.joinLine).toContain('拼接合成')
    expect(plan.mutedClips).toEqual([1])
    expect(plan.issues).toEqual([])
  })

  it('超长、超段数、旁白过长与字幕问题都要报告', () => {
    const clips = Array.from({ length: 15 }, () => ({ durationSec: 10 }))
    const plan = planOneFile({
      clips, maxClips: 12, maxTotalSec: 120, narrationSec: 200,
      subtitles: [{ start: 1, end: 1, text: '字'.repeat(81) }],
    })
    const joined = plan.issues.join('|')
    expect(joined).toContain('超过当前上限')
    expect(joined).toContain('按顺序交付 2 条拼接视频')
    expect(joined).toContain('旁白')
    expect(joined).toContain('超过 80 字')
    expect(joined).toContain('结束时间')
    expect(plan.batches).toHaveLength(2)
  })

  it('空片段列表给出问题', () => {
    expect(planOneFile({ clips: [] }).issues).toContain('至少需要一段片段')
  })

  it('SRT 按累计拼接时长平移', () => {
    const shifted = shiftClipSrt(
      [{ start: 5.5, end: 7, text: 'a' }, { start: 8, end: 9, text: 'b' }],
      5, 10, 3,
    )
    expect(shifted).toEqual([{ start: 3.5, end: 5, text: 'a' }, { start: 6, end: 7, text: 'b' }])
    expect(planOneFile({ clips: [{ durationSec: 1 }] }).srtShift.example).toContain('[3.5, 5]')
  })
})

describe('模块', () => {
  it('读元信息并执行各写动作', () => {
    const module = createProductionCardModule()
    const meta = module.read?.({} as never, 'production-card/meta', new URLSearchParams()) as { fields: string[] }
    expect(meta.fields).toEqual([...CARD_FIELDS])
    expect(module.write?.({} as never, 'production-card/build', { work: 'x', calls: [{ kind: 'image', unitCost: 2 }] })).toMatchObject({ estimatedTotal: 2 })
    expect(module.write?.({} as never, 'production-card/request-id', { payload: { a: 1 } })).toMatchObject({ requestId: expect.stringMatching(/^req_/u) })
    expect(module.write?.({} as never, 'production-card/poll', { attempt: 1 })).toMatchObject({ delaySec: 5 })
    expect(module.write?.({} as never, 'production-card/poll', { states: ['running', 'failed'] })).toMatchObject({ verdicts: [{ verdict: 'continue' }, { verdict: 'stop' }] })
    expect(module.write?.({} as never, 'production-card/one-file', { clips: [3, 4] })).toMatchObject({ batches: [{ clipCount: 2 }] })
    expect(module.write?.({} as never, 'production-card/recover', { case: '限流 / 并发已满' })).toMatchObject({ retry: 'same-id' })
    expect(() => module.write?.({} as never, 'production-card/unknown', {})).toThrow('接口不存在')
  })
})
