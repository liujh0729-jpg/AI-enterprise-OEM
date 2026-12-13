import { describe, expect, it } from 'vitest'
import { normalizeDemandDraft, normalizeSupplyDraft } from '../../src/supply/normalize.ts'

const contact = { contactName: '测试', contactPhone: '13800000000' }

describe('demand draft', () => {
  it('builds the platform draft with AWCOIN and AI search matching', () => {
    const { draft } = normalizeDemandDraft({
      title: '找本地探店达人',
      description: '需要 3 位本地美食达人完成探店内容。',
      subcategoryId: '11111111-1111-1111-1111-111111111111',
      moneyMode: 'RANGE',
      amountMin: 100,
      amountMax: 300,
      expectedOutcome: '完成 3 条探店内容',
      ...contact,
    })
    expect(draft.currency).toBe('AWCOIN')
    expect(draft.moneyMode).toBe('RANGE')
    expect(draft.a2aConfig).toMatchObject({
      discoveryMode: 'AI_SEARCH',
      communicationMode: 'MANUAL',
      targetSupplierCount: 5,
      geoMatchMode: 'NONE',
    })
    expect(draft.contactPhone).toBe('13800000000')
  })

  it('requires a contact method before matching', () => {
    expect(() => normalizeDemandDraft({
      title: '需求',
      description: '描述',
      subcategoryId: 'id',
    })).toThrow('联系方式')
  })

  it('rejects an inverted price range and incomplete region matching', () => {
    expect(() => normalizeDemandDraft({
      title: '需求', description: '描述', subcategoryId: 'id',
      moneyMode: 'RANGE', amountMin: 300, amountMax: 100, ...contact,
    })).toThrow('最低价')
    expect(() => normalizeDemandDraft({
      title: '需求', description: '描述', subcategoryId: 'id',
      geoMatchMode: 'REGION', province: '重庆市', ...contact,
    })).toThrow('省份和城市')
  })
})

describe('supply draft', () => {
  it('requires price description and service area', () => {
    expect(() => normalizeSupplyDraft({
      title: '服务', description: '描述', subcategoryId: 'id',
      serviceAreaMode: 'REMOTE', ...contact,
    })).toThrow('报价说明')
    const { draft } = normalizeSupplyDraft({
      title: '探店服务', description: '本地餐饮探店', subcategoryId: 'id',
      priceDescription: '5 元/篇', serviceAreaMode: 'REGION',
      province: '重庆市', city: '渝中区', ...contact,
    })
    expect(draft.serviceArea).toMatchObject({ mode: 'REGION', province: '重庆市', city: '渝中区' })
    expect(draft.currency).toBe('AWCOIN')
  })
})
