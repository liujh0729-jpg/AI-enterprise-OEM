import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { MarketingService } from '../../src/awb-marketing/service.ts'
import {
  buildKeywordPlan, buildSevenDayPlan, checkArticle, cityOf, competitorLandscape,
  createLocalGeoModule, INDUSTRY_MEDIA, recommendMedia, validateProfile, verificationChecklist,
  type MerchantProfile,
} from '../../src/awb-marketing/hub/hub-local-geo.ts'

const directories: string[] = []
const previousHome = process.env.DSH_HOME

const PROFILE: MerchantProfile = {
  name: '杭州某某装修有限公司',
  address: '浙江省杭州市西湖区文三路 100 号',
  phone: '0571-88880000',
  business: '装修',
  audience: '新房业主',
  keywords: ['杭州装修', '旧房翻新', '全包半包', '装修报价', '室内设计'],
}

function fakeContext (): Context {
  const ctx = new Context()
  ctx.provide('llm', {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
    listModels: async () => [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    prepareCall: async () => ({
      config: { provider: 'deepseek', model: 'deepseek-chat' },
      stream: async function * () {
        yield { type: 'text-delta', index: 0, text: `# 装修怎么选\n\n${PROFILE.name}在${PROFILE.address}，电话 ${PROFILE.phone}。` + '装修要看报价单是否透明。'.repeat(60) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  } as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) } as never)
  ctx.provide('credentials', {
    describe: async () => ({ configured: false, writable: true, masked: '' }),
    resolve: async () => undefined,
    set: async () => undefined,
    unset: async () => undefined,
  } as never)
  return ctx
}

async function service (): Promise<MarketingService> {
  const home = await mkdtemp(join(tmpdir(), 'marketing-local-geo-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return MarketingService.create(fakeContext())
}

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('商家档案校验', () => {
  it('完整档案通过', () => {
    expect(validateProfile(PROFILE)).toEqual([])
  })

  it('缺字段、地址不完整、电话格式与关键词不足都报出', () => {
    const issues = validateProfile({ name: '', address: '随便', phone: 'abc', keywords: ['a', 'a'] })
    const joined = issues.join('|')
    expect(joined).toContain('缺少商家店名')
    expect(joined).toContain('地址看起来不完整')
    expect(joined).toContain('联系电话格式不对')
    expect(joined).toContain('缺少主营业务')
    expect(joined).toContain('至少 5 个')
    expect(joined).toContain('关键词有重复')
  })
})

describe('关键词与验证', () => {
  it('从地址取出城市', () => {
    expect(cityOf(PROFILE.address)).toBe('杭州市西湖区')
    expect(cityOf('上海市浦东新区')).toBe('上海市浦东新区')
  })

  it('生成本地、意向与客户式提问三组', () => {
    const plan = buildKeywordPlan(PROFILE)
    expect(plan.groups).toHaveLength(3)
    expect(plan.groups[0]?.queries[0]).toBe('杭州市西湖区 杭州装修')
    expect(plan.groups[1]?.queries).toContain('杭州市西湖区 杭州装修 推荐')
    expect(plan.groups[2]?.queries[0]).toContain('有没有靠谱的')
    expect(plan.mapQueries[0]).toContain(PROFILE.name)
    expect(plan.aiTestQuestions[0]).toBe('杭州市西湖区装修哪家好？')
  })

  it('验证清单覆盖地图与 AI 复测', () => {
    const steps = verificationChecklist(PROFILE)
    expect(steps.map(step => step.platform)).toEqual(['高德地图', '百度地图', '腾讯地图 / 微信位置', 'AI 搜索复测', '每周排名监控'])
    expect(steps[0]?.how).toContain(PROFILE.phone)
    expect(steps[3]?.how).toContain('24-48 小时')
  })
})

describe('竞争格局与媒体', () => {
  it('按出现次数排序并算占比', () => {
    const rows = competitorLandscape(
      ['推荐 A 家', 'A 家和 B 家都不错', 'A 家更近'],
      ['A 家', 'B 家', 'C 家'],
    )
    expect(rows.map(row => row.name)).toEqual(['A 家', 'B 家', 'C 家'])
    // 占比按提及总数算：A 家 3 次、B 家 1 次，共 4 次提及。
    expect(rows[0]).toMatchObject({ mentions: 3, share: 0.75 })
    expect(rows[1]).toMatchObject({ mentions: 1, share: 0.25 })
    expect(rows[2]?.share).toBe(0)
  })

  it('无文本时占比全为 0', () => {
    expect(competitorLandscape([], ['A'])[0]?.share).toBe(0)
  })

  it('按行业与地域推荐三层媒体', () => {
    const result = recommendMedia('装修公司', '杭州')
    expect(result.channels.map(channel => channel.tier)).toEqual(['省级', '市级', '本地自媒体', '本地自媒体'])
    expect(result.channels[0]?.costTier).toBe('high')
    expect(result.note).toContain('杭州')
    expect(result.warning).toBe('')
  })

  it('行业不匹配时给出警告而不是乱发', () => {
    expect(recommendMedia('养殖', '杭州').warning).toContain('避免跨行业')
    expect(Object.keys(INDUSTRY_MEDIA)).toContain('教育')
  })
})

describe('7 天计划与文章校验', () => {
  it('每天一个角度、结构完整、字数下限 500', () => {
    const days = buildSevenDayPlan(PROFILE)
    expect(days).toHaveLength(7)
    expect(new Set(days.map(day => day.angle)).size).toBe(7)
    expect(days.every(day => day.wordFloor === 500 && day.outline.some(line => line.includes(PROFILE.address)))).toBe(true)
    expect(days[3]?.title).toContain('多少钱')
  })

  it('合规文章通过，缺地址电话或含承诺则报出', () => {
    const good = `# 标题\n${PROFILE.name}位于${PROFILE.address}，电话 ${PROFILE.phone}。杭州装修要看报价单是否透明。${'细节。'.repeat(150)}`
    expect(checkArticle(good, PROFILE).issues).toEqual([])
    const bad = checkArticle('保证全网第一。' + PROFILE.name, PROFILE)
    expect(bad.ok).toBe(false)
    const joined = bad.issues.join('|')
    expect(joined).toContain('500 字以上')
    expect(joined).toContain('完整地址')
    expect(joined).toContain('联系电话')
    expect(joined).toContain('「保证」')
    expect(joined).toContain('行业关键词')
  })
})

describe('local-geo 模块', () => {
  it('读元信息并执行各动作', async () => {
    const module = createLocalGeoModule()
    const meta = module.read?.({} as never, 'local-geo/meta', new URLSearchParams()) as { industryMedia: unknown, actions: string[] }
    expect(meta.actions).toContain('local-geo/seven-day')
    expect(meta.industryMedia).toBe(INDUSTRY_MEDIA)
    await expect(Promise.resolve(module.write?.({} as never, 'local-geo/validate', { profile: PROFILE }))).resolves.toEqual({ issues: [] })
    await expect(Promise.resolve(module.write?.({} as never, 'local-geo/plan', { profile: { name: 'x' } }))).rejects.toThrow('缺少')
    await expect(Promise.resolve(module.write?.({} as never, 'local-geo/competitors', { texts: ['A'], names: ['A'] }))).resolves.toMatchObject({ rows: [{ name: 'A', mentions: 1 }] })
    await expect(Promise.resolve(module.write?.({} as never, 'local-geo/competitors', { names: ['A'] }))).rejects.toThrow('文本')
    await expect(Promise.resolve(module.write?.({} as never, 'local-geo/media', { industry: '教育', city: '成都' }))).resolves.toMatchObject({ warning: '' })
    await expect(Promise.resolve(module.write?.({} as never, 'local-geo/article-check', { profile: PROFILE, text: `${PROFILE.name}${PROFILE.address}${PROFILE.phone}` }))).resolves.toMatchObject({ ok: false })
    await expect(Promise.resolve(module.write?.({} as never, 'local-geo/article-check', { profile: PROFILE, text: ' ' }))).rejects.toThrow('正文')
    await expect(module.write?.({} as never, 'local-geo/draft', { profile: PROFILE })).rejects.toThrow('请先选择模型')
  })

  it('可选模型起草后带校验', async () => {
    const app = await service()
    try {
      const hub = app.hubApi()
      const result = await hub.write('local-geo/draft', { profile: PROFILE, day: 1, model: 'deepseek::deepseek-chat' }) as { text: string, model: string, check: { ok: boolean, issues: string[] } }
      expect(result.model).toBe('deepseek::deepseek-chat')
      expect(result.text).toContain(PROFILE.address)
      expect(result.check.issues.filter(issue => !issue.includes('关键词'))).toEqual([])
    } finally {
      await app.dispose?.()
    }
  })
})
