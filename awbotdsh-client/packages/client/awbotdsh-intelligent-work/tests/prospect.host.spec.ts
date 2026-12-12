import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BigDataService } from '../src/bigdata/service.ts'
import type { LlmRunner } from '../src/llm.ts'
import { ProspectService } from '../src/prospect/service.ts'
import { InsightStore } from '../src/store.ts'

const directories: string[] = []

async function store (): Promise<InsightStore> {
  const root = await mkdtemp(join(tmpdir(), 'insight-prospect-'))
  directories.push(root)
  const instance = new InsightStore(join(root, 'store.json'))
  await instance.init()
  return instance
}

function llm (): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    complete: async () => '你好，看到您在做医疗器械采购。',
    json: async () => ({ score: 81, reason: '负责采购', opening: '你好', risk: '' }),
  }
}

function bigdata (): BigDataService {
  return {
    datasets: () => ({
      datasets: [{
        dataset: 'enterprise',
        label: '企业数据',
        filter_fields: [{ key: 'city', label: '城市', value_type: 'text' }],
        columns: [],
        p2p_status: 'active',
        freshness_strict: false,
        local_shards: 1,
        local_bytes: 100,
        manifest_verified: true,
        manifest_shards: 1,
      }],
    }),
    status: () => ({
      enabled: true,
      contribution: { allowed: true, network_allowed: true, facts: [], guidance_zh: '', guidance_en: '' },
    }),
    query: vi.fn(async () => ({
      status: 'ok' as const,
      data: [{
        id: 'row-1',
        enterprise_name: '杭州某某医疗器械有限公司',
        contact_person: '张三',
        position: '采购经理',
        mobile: '13800000000',
        email: 'buyer@example.com',
        city: '杭州',
        industry_category: '医疗器械',
        website: 'https://example.com',
        description: '负责采购',
      }],
      total: 1,
      total_capped: false,
      served_by: 'local' as const,
      data_version: { delta_seq: 1 },
      dataset: 'enterprise',
    })),
  } as never
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('prospect service', () => {
  it('mines shared rows, saves them, scores, drafts outreach, updates status and removes', async () => {
    const service = new ProspectService(await store(), () => bigdata(), llm())
    const state = service.state() as { datasets: unknown[]; bigdata: { allowed: boolean }; prospects: unknown[] }
    expect(state.datasets).toHaveLength(1)
    expect(state.bigdata.allowed).toBe(true)

    const mined = await service.mine({ dataset: 'enterprise', filters: { city: '杭州' }, limit: 10, scene: '找采购负责人' }) as {
      rows: Array<Record<string, unknown>>
      total: number
    }
    expect(mined.total).toBe(1)
    expect(mined.rows[0]).toMatchObject({ name: '杭州某某医疗器械有限公司', email: 'buyer@example.com', phone: '13800000000' })

    const saved = await service.save({ rows: mined.rows }) as { created: number; skipped: number }
    expect(saved).toMatchObject({ created: 1, skipped: 0 })
    const again = await service.save({ rows: mined.rows }) as { created: number; skipped: number }
    expect(again).toMatchObject({ created: 0, skipped: 1 })

    const pool = (service.state() as { prospects: Array<{ id: number; name: string }> }).prospects
    expect(pool[0]?.name).toBe('杭州某某医疗器械有限公司')

    const scored = await service.score({ id: pool[0]!.id, scene: '找采购负责人' })
    expect(scored).toMatchObject({ score: 81, level: 'HOT', opening: '你好' })

    const outreach = await service.outreach({ id: pool[0]!.id, channel: 'EMAIL', goal: '约电话' })
    expect(outreach.outreachText).toContain('医疗器械')

    const updated = await service.update({ id: pool[0]!.id, status: 'CONTACTED', notes: '已发邮件' })
    expect(updated).toMatchObject({ status: 'CONTACTED', notes: '已发邮件' })

    await service.remove({ id: pool[0]!.id })
    expect((service.state() as { prospects: unknown[] }).prospects).toHaveLength(0)
    await expect(service.remove({ id: 999 })).rejects.toThrow('潜客不存在')
  })

  it('reports actionable errors when shared big data is unavailable or the dataset is missing', async () => {
    const offline = new ProspectService(await store(), () => null, llm())
    expect((offline.state() as { datasets: unknown[] }).datasets).toHaveLength(0)
    await expect(offline.mine({ dataset: 'enterprise' })).rejects.toThrow('共享大数据模块未启用')

    const online = new ProspectService(await store(), () => bigdata(), llm())
    await expect(online.mine({ dataset: '' })).rejects.toThrow('请选择数据集')
    await expect(online.score({ id: 404 })).rejects.toThrow('潜客不存在')
    await expect(online.save({ rows: [] })).rejects.toThrow('没有可保存的潜客')
  })
})
