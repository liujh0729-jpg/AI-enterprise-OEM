import { describe, expect, it, vi } from 'vitest'
import { MarketingService } from '../../src/awb-marketing/service.ts'
import { marketingTools } from '../../src/awb-marketing/tools.ts'

function stubService (): MarketingService {
  const service = Object.create(MarketingService.prototype) as MarketingService
  service.state = vi.fn(async () => ({ meta: { platforms: ['DeepSeek'] }, projects: [{ id: 1 }] }))
  service.skillsState = vi.fn(() => ({ skills: [{ key: 'content-blog' }] }))
  service.growthState = vi.fn(() => ({ leads: [], stats: { total: 0 } }))
  service.navState = vi.fn(() => ({ categories: [{ id: 7, name: '基础设施' }], items: [{ id: 8, categoryId: 7, title: 'Cloudflare' }] }))
  return service
}

describe('marketing agent tools', () => {
  it('exposes the marketing tool set', () => {
    const names = marketingTools(stubService()).map(tool => tool.name)
    expect(names).toEqual([
      'marketing_geo',
      'marketing_skill',
      'marketing_article',
      'marketing_distribute',
      'marketing_leads',
      'marketing_wechat',
      'marketing_connections',
      'marketing_nav',
      'marketing_geo_admin',
      'marketing_seo_admin',
      'marketing_acq_admin',
      'marketing_scrm_admin',
      'marketing_objection_admin',
    ])
  })

  it('routes GEO meta and skill listing through the service', async () => {
    const tools = marketingTools(stubService())
    const geo = tools.find(tool => tool.name === 'marketing_geo')
    const skill = tools.find(tool => tool.name === 'marketing_skill')
    if (!geo || !skill) throw new Error('tools missing')
    const geoResult = await geo.execute({ action: 'meta' }, {} as never) as string
    expect(JSON.parse(geoResult)).toEqual({ meta: { platforms: ['DeepSeek'] }, projects: [{ id: 1 }] })
    const skillResult = await skill.execute({ action: 'list' }, {} as never) as string
    expect(JSON.parse(skillResult)).toEqual({ skills: [{ key: 'content-blog' }] })
  })

  it('routes distribution refresh and KOL media discovery through the service', async () => {
    const service = stubService()
    const refresh = vi.fn(async () => ({ updated: { views: 1 } }))
    const discover = vi.fn(async () => ({ accounts: [] }))
    const voice = vi.fn(async () => ({ results: [] }))
    service.refreshDistributionPerformance = refresh
    service.discoverKolByMedia = discover
    service.platformVoice = voice
    const tools = marketingTools(service)
    const distribute = tools.find(tool => tool.name === 'marketing_distribute')
    const leads = tools.find(tool => tool.name === 'marketing_leads')
    const geo = tools.find(tool => tool.name === 'marketing_geo')
    if (!distribute || !leads || !geo) throw new Error('tools missing')
    const refreshed = await distribute.execute({ action: 'refresh', id: 3, platformCode: 'xiaohongshu' }, {} as never) as string
    expect(JSON.parse(refreshed)).toEqual({ updated: { views: 1 } })
    expect(refresh).toHaveBeenCalledWith(3, 'xiaohongshu')
    const discovered = await leads.execute({ action: 'kol_prospect', query: '美妆', maxResults: 5 }, {} as never) as string
    expect(JSON.parse(discovered)).toEqual({ accounts: [] })
    expect(discover).toHaveBeenCalledWith('美妆', 5, { verify: false, verifyLimit: 3 })
    await geo.execute({ action: 'platform_voice', brand: '品牌', voicePlatforms: 'xhs,dy', voiceLimit: 2 }, {} as never)
    expect(voice).toHaveBeenCalledWith('品牌', ['xhs', 'dy'], 2)
  })

  it('routes nav listing and treats a missing parentId as a top-level category', async () => {
    const service = stubService()
    const saved: Array<Record<string, unknown>> = []
    service.saveNavCategory = vi.fn(async (body: Record<string, unknown>) => {
      saved.push(body)
      return body
    })
    const tools = marketingTools(service)
    const nav = tools.find(tool => tool.name === 'marketing_nav')
    if (!nav) throw new Error('nav tool missing')
    const listResult = await nav.execute({ action: 'list' }, {} as never) as string
    expect(JSON.parse(listResult)).toEqual({ categories: [{ id: 7, name: '基础设施' }], items: [{ id: 8, categoryId: 7, title: 'Cloudflare' }] })
    await nav.execute({ action: 'save_category', name: '支付' }, {} as never)
    expect(saved).toEqual([{ name: '支付', parentId: null }])
  })
})
