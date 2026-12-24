import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TenderSubscriptionService, renderBriefing } from '../../src/daily/tender-subscription-service.ts'
import type { TenderRow, TenderSource } from '../../src/daily/types.ts'

let dir = ''
let service: TenderSubscriptionService
const source: TenderSource = { key: 'ccgp', name: '中国政府采购网', url: 'https://www.ccgp.gov.cn/', host: 'ccgp.gov.cn', note: '', builtin: true }

const rows: TenderRow[] = [
  { projectName: '智慧交通平台', purchaser: '交通局', agency: '', region: '江苏', category: '信息系统', budget: 300, announceAt: '2026-12-01', deadline: '2026-12-20', sourceName: '中国政府采购网', sourceUrl: 'https://example.com/1', summary: '', contact: '' },
  { projectName: '小型绿化养护', purchaser: '园林局', agency: '', region: '江苏', category: '园林', budget: 20, announceAt: '2026-12-02', deadline: '', sourceName: '中国政府采购网', sourceUrl: '', summary: '', contact: '' },
]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-sub-'))
  service = new TenderSubscriptionService({
    search: vi.fn(async () => ({ rows, warnings: ['某源失败'] })),
    resolveSources: vi.fn(async (keys: string[]) => {
      if (keys.some(key => key !== 'ccgp')) throw new Error('数据源不存在：' + keys.filter(key => key !== 'ccgp').join('、'))
      return [source]
    }),
  }, join(dir, 'tender-subscriptions.json'))
  await service.init()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('tender subscription service', () => {
  it('requires a keyword and validates sources before saving', async () => {
    await expect(service.save({ keyword: '  ' })).rejects.toThrow('关键词')
    await expect(service.save({ keyword: '智慧', sources: ['nope'] })).rejects.toThrow('数据源不存在')
    const saved = await service.save({ keyword: '智慧交通', region: '江苏', sources: ['ccgp'], days: 7 })
    expect(saved.id).toBe(1)
    expect(saved.name).toBe('智慧交通')
    expect(saved.sources).toEqual(['ccgp'])
  })

  it('updates an existing subscription by id', async () => {
    const saved = await service.save({ keyword: 'A', sources: ['ccgp'] })
    const updated = await service.save({ id: saved.id, keyword: 'B', cron: '0 9 * * *' })
    expect(updated.id).toBe(saved.id)
    expect(updated.keyword).toBe('B')
    expect(updated.cron).toBe('0 9 * * *')
    expect(service.list()).toHaveLength(1)
  })

  it('runs a subscription, filters by min budget and records the run', async () => {
    const saved = await service.save({ keyword: '项目', minBudget: 100, sources: ['ccgp'] })
    const result = await service.run(saved.id)
    expect(result.rows.map(row => row.projectName)).toEqual(['智慧交通平台'])
    expect(result.warnings).toEqual(['某源失败'])
    expect(result.briefing).toContain('合计约 300 万元')
    expect(service.get(saved.id).lastCount).toBe(1)
    expect(service.get(saved.id).lastRunAt).not.toBe('')
  })

  it('rejects running a disabled subscription and scheduling without cron', async () => {
    const saved = await service.save({ keyword: 'A', sources: ['ccgp'], enabled: false })
    await expect(service.run(saved.id)).rejects.toThrow('停用')
    const second = await service.save({ keyword: 'B', sources: ['ccgp'] })
    await expect(service.schedule(second.id)).rejects.toThrow('cron')
  })

  it('schedules through the platform job service when configured', async () => {
    const upsert = vi.fn(async () => ({ id: 'job-1' }))
    const scheduled = new TenderSubscriptionService({
      search: vi.fn(),
      resolveSources: async () => [source],
      schedule: { upsert, remove: vi.fn() },
    }, join(dir, 'jobs.json'))
    await scheduled.init()
    const saved = await scheduled.save({ keyword: 'A', sources: ['ccgp'], cron: '0 9 * * *' })
    const result = await scheduled.schedule(saved.id)
    expect(result.jobId).toBe('job-1')
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ cron: '0 9 * * *', payload: { kind: 'tender-subscription', subscriptionId: saved.id } }))
  })

  it('reuses the stored job id on re-schedule and removes it with the subscription', async () => {
    const upsert = vi.fn(async (input: { id?: string }) => ({ id: input.id ?? 'job-1' }))
    const remove = vi.fn(async () => ({}))
    const scheduled = new TenderSubscriptionService({
      search: vi.fn(),
      resolveSources: async () => [source],
      schedule: { upsert, remove },
    }, join(dir, 'jobs2.json'))
    await scheduled.init()
    const saved = await scheduled.save({ keyword: 'A', sources: ['ccgp'], cron: '0 9 * * *' })
    await scheduled.schedule(saved.id)
    await scheduled.schedule(saved.id)
    expect(upsert.mock.calls[1]?.[0]).toMatchObject({ id: 'job-1' })
    expect(scheduled.get(saved.id).jobId).toBe('job-1')
    const removed = await scheduled.remove(saved.id)
    expect(removed.jobRemoved).toBe(true)
    expect(remove).toHaveBeenCalledWith('job-1')
  })

  it('keeps the enabled flag on update unless explicitly changed', async () => {
    const saved = await service.save({ keyword: 'A', sources: ['ccgp'], enabled: false })
    const renamed = await service.save({ id: saved.id, keyword: 'A', name: '新名字' })
    expect(renamed.enabled).toBe(false)
    const enabled = await service.save({ id: saved.id, keyword: 'A', enabled: true })
    expect(enabled.enabled).toBe(true)
  })

  it('removes subscriptions', async () => {
    const saved = await service.save({ keyword: 'A', sources: ['ccgp'] })
    await service.remove(saved.id)
    expect(service.list()).toEqual([])
    await expect(service.run(saved.id)).rejects.toThrow('不存在')
  })
})

describe('briefing rendering', () => {
  it('renders an empty briefing without fabricating rows', () => {
    const briefing = renderBriefing({ id: 1, name: '空订阅', keyword: 'X', region: '', days: 0, sources: [], minBudget: 0, cron: '', enabled: true, jobId: '', lastRunAt: '', lastCount: 0, createdAt: '', updatedAt: '' }, [], '2026-12-21T08:00:00.000Z')
    expect(briefing).toContain('2026-12-21')
    expect(briefing).toContain('没有新商机')
  })
})
