import { describe, expect, it } from 'vitest'
import { BREAKTHROUGH, classifyTopic, diagnoseTraffic, minimalPositioning, recommendChannel, TRACK_PLAYBOOKS, TRAFFIC_LEVELS } from '../src/pipeline/account-strategy.js'

describe('账号策略', () => {
  it('选题四象限', () => {
    expect(classifyTopic({ collection: 0.8, revisit: 0.6, completion: 0.5, likes: 0.5 })).toBe('gold')
    expect(classifyTopic({ collection: 0.3, revisit: 0.2, completion: 0.9, likes: 0.3 })).toBe('completion')
    expect(classifyTopic({ collection: 0.3, revisit: 0.2, completion: 0.3, likes: 0.9 })).toBe('likes')
    expect(classifyTopic({ collection: 0.1, revisit: 0.1, completion: 0.1, likes: 0.1 })).toBe('low')
  })

  it('流量池诊断停在第一个未达标的层级并列出短板', () => {
    const stuck = diagnoseTraffic({ retention2s: 0.5, retention3s: 0.6, completion5s: 0.5 })
    expect(stuck.level.id).toBe('L1')
    expect(stuck.shortfalls.some(item => item.includes('retention2s'))).toBe(true)
    const all = diagnoseTraffic({
      retention2s: 0.8, retention3s: 0.6, completion5s: 0.5,
      effectiveCompletion: 0.4, interaction: 0.2, collection: 0.1, revisit: 0.06, follow: 0.03,
    })
    expect(all.passedAll).toBe(true)
    expect(TRAFFIC_LEVELS).toHaveLength(3)
    expect(BREAKTHROUGH.L3).toContain('收藏')
  })

  it('赛道剧本齐全，出片方式只用自己的底层', () => {
    expect(Object.keys(TRACK_PLAYBOOKS)).toEqual(['sales', 'knowledge', 'drama', 'opinion'])
    for (const playbook of Object.values(TRACK_PLAYBOOKS)) {
      expect(['render', 'ffmpeg', 'aipddcut', 'aipdd-video']).toContain(playbook.channel)
    }
  })

  it('通道推荐按需求排序：出镜 > 动效 > 静态配音 > 批量', () => {
    expect(recommendChannel({ talkingHead: true, motionGraphics: true, staticWithVoice: false, batch: false }).channel).toBe('aipdd-video')
    expect(recommendChannel({ talkingHead: false, motionGraphics: true, staticWithVoice: false, batch: false }).channel).toBe('render')
    expect(recommendChannel({ talkingHead: false, motionGraphics: false, staticWithVoice: true, batch: false }).channel).toBe('ffmpeg')
    expect(recommendChannel({ talkingHead: false, motionGraphics: false, staticWithVoice: false, batch: true }).channel).toBe('aipddcut')
  })

  it('最小化定位用安全默认值', () => {
    const positioning = minimalPositioning({ category: '', offering: '', monetization: '' })
    expect(positioning.category).toBe('知识')
    expect(positioning.creditTarget).toBe('B')
    expect(minimalPositioning({ category: '美妆', offering: '面霜', monetization: '橱窗' })).toMatchObject({ category: '美妆', offering: '面霜', monetization: '橱窗' })
  })
})
