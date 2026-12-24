import { describe, expect, it } from 'vitest'
import { MARKETING_FEATURES, MARKETING_GROUPS, SELF_MEDIA_FEATURE_IDS, SELF_MEDIA_GROUP_AFTER, SELF_MEDIA_SKILL_KEYS } from '../../src/awb-marketing/constants.ts'

const byId = (id: string) => MARKETING_FEATURES.find(feature => feature.id === id)

describe('marketing feature catalog', () => {
  it('keeps the business groups with acquisition first', () => {
    expect(MARKETING_GROUPS.map(group => group.key)).toEqual(['acquisition', 'content', 'data', 'touch'])
    expect(MARKETING_FEATURES.every(feature => MARKETING_GROUPS.some(group => group.key === feature.group))).toBe(true)
  })

  it('removes the standalone creator card from the home list and puts the matrix hub first in acquisition', () => {
    // 达人建联已并入「新媒体矩阵运营」子功能：目录项保留但标记 hidden。
    expect(byId('kol')).toMatchObject({ hidden: true })
    expect(byId('creator-hub')).toMatchObject({ group: 'acquisition' })
    // 新媒体矩阵运营是「获客与转化」分组的第一项。
    const acquisition = MARKETING_FEATURES.filter(feature => feature.group === 'acquisition')
    expect(acquisition[0]?.id).toBe('creator-hub')
  })

  it('lists the skill library once, inside content growth', () => {
    const skillEntries = MARKETING_FEATURES.filter(feature => feature.id === 'skills')
    expect(skillEntries).toHaveLength(1)
    expect(skillEntries[0]).toMatchObject({ group: 'content' })
  })

  it('names the skill entry 营销技能 without a duplicate 营销技能库 card', () => {
    expect(byId('skills')?.name).toBe('营销技能')
    expect(MARKETING_FEATURES.filter(feature => feature.name === '营销技能库')).toHaveLength(0)
    expect(MARKETING_FEATURES.filter(feature => feature.name === '营销技能')).toHaveLength(1)
  })

  it('keeps ready status, tags and a description on every card', () => {
    for (const feature of MARKETING_FEATURES) {
      expect(feature.status).toBe('ready')
      expect(feature.description.length).toBeGreaterThan(0)
      expect(feature.tags.length).toBeGreaterThan(0)
    }
  })

  it('registers the self-media group metadata without moving stored ownership', () => {
    expect(SELF_MEDIA_GROUP_AFTER).toBe('content')
    // 分组只改显示归属：功能目录里这两项仍在原分组，存储与后端不受影响。
    for (const id of SELF_MEDIA_FEATURE_IDS) expect(byId(id)?.group).toBe('content')
    expect(SELF_MEDIA_SKILL_KEYS).toEqual(['content-blog', 'social-post'])
  })
})
