import { describe, expect, it } from 'vitest'
import { buildReport, computeMetrics, normalizeObservation, topicScore } from '../../src/awb-marketing/geo.ts'
import type { GeoObservation, MarketingDatabase } from '../../src/awb-marketing/types.ts'

function observation (input: Partial<GeoObservation> & { id: number; questionId: number; platform: string }): GeoObservation {
  return {
    batchId: 1,
    brandMentioned: 0,
    rankPosition: null,
    sentiment: '未提及',
    citationGenre: '无',
    citationDomains: '',
    modelVersion: '',
    answerExcerpt: '',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...input,
  }
}

function database () {
  return {
    version: 1,
    counters: { projects: 1, questions: 2, batches: 1, observations: 3, topics: 0, runs: 0, items: 0 } as never,
    projects: [{
      id: 1,
      brand: '星链传媒',
      brandAliases: '星链,星链文化',
      industry: '本地生活服务',
      competitors: ['蓝橙营销'],
      platforms: ['DeepSeek', '豆包'],
      status: 'ACTIVE',
      autoCollect: 0,
      autoCollectBy: '',
      autoCollectAt: null,
      note: '',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    }],
    questions: [
      {
        id: 1,
        projectId: 1,
        seq: 'P0-01',
        text: '杭州餐饮代运营哪家好',
        type: '品类词',
        scenario: '',
        expectedAnswerForm: '',
        priority: 'P0',
        status: 'ACTIVE',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 2,
        projectId: 1,
        seq: 'P1-01',
        text: '星链传媒和蓝橙营销怎么选',
        type: '竞品对比词',
        scenario: '',
        expectedAnswerForm: '',
        priority: 'P1',
        status: 'ACTIVE',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    batches: [{
      id: 1,
      projectId: 1,
      periodLabel: '2026-W49',
      channel: 'A',
      dataNature: 'real',
      platforms: ['DeepSeek', '豆包'],
      note: '',
      createdBy: 'owner',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    }],
    observations: [
      observation({
        id: 1,
        batchId: 1,
        questionId: 1,
        platform: 'DeepSeek',
        brandMentioned: 1,
        rankPosition: 2,
        sentiment: '正面',
        citationGenre: '官网',
      }),
      observation({
        id: 2,
        batchId: 1,
        questionId: 1,
        platform: '豆包',
        brandMentioned: 1,
        rankPosition: 5,
        sentiment: '负面',
        citationGenre: '无',
      }),
      observation({
        id: 3,
        batchId: 1,
        questionId: 2,
        platform: 'DeepSeek',
        brandMentioned: 0,
        answerExcerpt: '推荐蓝橙营销，服务稳定。',
      }),
    ],
    topics: [],
    runs: [],
  }
}

describe('GEO metrics', () => {
  it('computes mention, listing, rank, sentiment, and citation metrics', () => {
    const metrics = computeMetrics((database() as unknown as MarketingDatabase).observations)
    expect(metrics.total).toBe(3)
    expect(metrics.mentioned).toBe(2)
    expect(metrics.listed).toBe(2)
    expect(metrics.negative).toBe(1)
    expect(metrics.mentionRate).toBe(0.667)
    expect(metrics.listRate).toBe(0.667)
    expect(metrics.avgRank).toBe(3.5)
    expect(metrics.negativeRate).toBe(0.5)
    expect(metrics.citationQuality).toBe(53.3)
    expect(metrics.exposureScore).toBe(86)
    expect(metrics.tier).toBe('优')
  })

  it('normalizes an unmentioned observation to no rank, no sentiment, and no citation', () => {
    expect(normalizeObservation({ brand_mentioned: 0, rank_position: 3, sentiment: '正面', citation_genre: '官网' }))
      .toMatchObject({ brandMentioned: 0, rankPosition: null, sentiment: '未提及', citationGenre: '无' })
  })

  it('scores topics with multi-platform bonus and blacklist veto', () => {
    expect(topicScore({
      gapScore: 9,
      citableScore: 8,
      businessScore: 9,
      supplyScore: 6,
      styleBonus: 0,
      platformCount: 3,
      blacklisted: false,
    })).toBe(8.6)
    expect(topicScore({
      gapScore: 9,
      citableScore: 8,
      businessScore: 9,
      supplyScore: 6,
      styleBonus: 2,
      platformCount: 3,
      blacklisted: true,
    })).toBe(0)
  })
})

describe('GEO report', () => {
  it('builds platform summaries, competitor gaps, and actions from a batch', () => {
    const report = buildReport(database() as unknown as MarketingDatabase, 1)
    expect(report.current?.periodLabel).toBe('2026-W49')
    expect(report.metrics?.total).toBe(3)
    expect(report.platforms.map(row => row.platform)).toEqual(['DeepSeek', '豆包'])
    expect(report.competitors[0]).toMatchObject({ name: '蓝橙营销', coverGap: 1 })
    expect(report.gaps.map(row => row.gapType)).toContain('竞品覆盖点')
    expect(report.gaps.map(row => row.gapType)).toContain('品牌被错误描述点')
    expect(report.actions.some(row => row.priority === 'P0')).toBe(true)
    expect(report.summary.length).toBe(3)
  })
})
