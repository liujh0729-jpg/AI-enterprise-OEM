import { describe, expect, it } from 'vitest'
import {
  ACTION_MENU, BGM_SLOTS, checkCentroid, checkCover, checkCta, checkLineWidth, checkSafeArea,
  composeCta, contentWidthOf, countChars, createVideoScriptModule, estimateLineWidth, estimateSeconds,
  findInducement, fontSetCheck, orphanTail, PALETTES, safeAreaOf, scriptBudget, suggestStyle,
} from '../../src/awb-marketing/hub/hub-video-script.ts'

describe('script budget', () => {
  it('counts every character including punctuation and latin', () => {
    expect(countChars('你好，AI 2.0！')).toBe(10)
    expect(estimateSeconds('a'.repeat(11))).toBe(2)
  })

  it('flags over-budget copy without raising the target', () => {
    const result = scriptBudget('字'.repeat(70), 10)
    expect(result.limit).toBe(55)
    expect(result.status).toBe('over')
    expect(result.advice).toContain('不要调高目标时长')
  })

  it('flags short copy and accepts the middle band', () => {
    expect(scriptBudget('字'.repeat(30), 10).status).toBe('short')
    expect(scriptBudget('字'.repeat(50), 10).status).toBe('ok')
  })

  it('matches the documented 30 second boundary', () => {
    // 165 字正好是 30 秒预算；166 字为 100.6%，仍在中段，超过 115%（190 字）才拦截。
    expect(scriptBudget('字'.repeat(165), 30).status).toBe('ok')
    expect(scriptBudget('字'.repeat(191), 30).status).toBe('over')
  })
})

describe('CTA three-part rule', () => {
  it('accepts a default composed CTA', () => {
    const result = checkCta(composeCta('tool'))
    expect(result.ok).toBe(true)
    expect(result.lengths.total).toBeLessThanOrEqual(35)
  })

  it('counts CJK and digits but not punctuation', () => {
    const result = checkCta({ bridge: '我的判断说完了', question: '你会先拿它试什么？', action: '关注我，下期实测' })
    expect(result.ok).toBe(true)
    expect(result.lengths.question).toBe(8)
  })

  it('rejects over-long parts and a missing question mark', () => {
    const result = checkCta({ bridge: '这是一句明显超过十个字的桥句', question: '这个问句也明显超过了十五个字很多', action: '行动指令也超过十个字了' })
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.stringContaining('超过 10 字'), expect.stringContaining('超过 15 字'), expect.stringContaining('问号'),
    ]))
  })

  it('blocks inducement and personal IP names in the action', () => {
    expect(checkCta({ bridge: '我说完了', question: '你怎么看？', action: '评论区扣 1 领资料' }).issues.join('')).toContain('利益诱导')
    expect(checkCta({ bridge: '我说完了', question: '你怎么看？', action: '关注老王' }).issues.join('')).toContain('关注我')
  })

  it('detects the inducement family', () => {
    expect(findInducement('评论区扣1送模板')).toContain('扣 1')
    expect(findInducement('私信回复666领取')).not.toBeNull()
    expect(findInducement('关注我，下期实测')).toBeNull()
  })

  it('has a four-demand action menu with reply hooks', () => {
    expect(Object.keys(ACTION_MENU)).toEqual(['interact', 'follow', 'save', 'convert'])
    for (const entry of Object.values(ACTION_MENU)) expect(entry.replyHook.length).toBeGreaterThan(0)
  })
})

describe('layout rules', () => {
  it('defines the hard safe areas', () => {
    expect(safeAreaOf('vertical')).toMatchObject({ left: 160, right: 920, top: 180, bottom: 1560 })
    expect(safeAreaOf('landscape')).toMatchObject({ left: 160, right: 1760, top: 120, bottom: 960 })
  })

  it('reports each out-of-bounds edge', () => {
    const issues = checkSafeArea({ x0: 120, x1: 940, y0: 160, y1: 1580 }, safeAreaOf('vertical'))
    expect(issues).toHaveLength(4)
    expect(checkSafeArea({ x0: 160, x1: 920, y0: 180, y1: 1560 }, safeAreaOf('vertical'))).toEqual([])
  })

  it('scores the information centroid', () => {
    const good = checkCentroid({ contentTop: 480, contentBottom: 1420 })
    expect(good.verdict).toBe('ok')
    expect(good.advice).toContain('重心达标')
    expect(checkCentroid({ contentTop: 700, contentBottom: 1300 }).verdict).toBe('heavy')
    expect(checkCentroid({ contentTop: 460, contentBottom: 1380 }).verdict).toBe('pass')
    expect(checkCentroid({ contentTop: 700, contentBottom: 1700 }).verdict).toBe('off')
    expect(checkCentroid({ contentTop: 300, contentBottom: 1000, exempt: true }).verdict).toBe('exempt')
    expect(checkCentroid({ contentTop: 180, contentBottom: 880, orientation: 'landscape' }).verdict).toBe('ok')
  })

  it('enforces the cover information budget', () => {
    expect(checkCover({ hook: '装修报价单', numbers: [30] }).ok).toBe(true)
    expect(checkCover({ hook: '装修报价单', numbers: [30, 30] }).issues.join('')).toContain('出现了两次')
    expect(checkCover({ hook: '装修报价单', numbers: [30, 50] }).issues.join('')).toContain('只留一个')
    expect(checkCover({ hook: '装修报价单', groups: 3 }).issues.join('')).toContain('信息组过多')
    expect(checkCover({ hook: '' }).ok).toBe(false)
  })

  it('estimates line width by script mix', () => {
    const cjk = estimateLineWidth('装修报价', 100)
    const latin = estimateLineWidth('ABCDEF', 100)
    expect(cjk).toBe(400)
    expect(latin).toBeLessThan(cjk)
    expect(contentWidthOf('landscape')).toBe(1600)
    expect(checkLineWidth('装修报价', 100).ok).toBe(true)
    expect(checkLineWidth('装'.repeat(9), 100).ok).toBe(false)
    expect(checkLineWidth('装修报价', 100, 'vertical').limit).toBe(760)
  })

  it('detects orphan tails and font-set overflow', () => {
    expect(orphanTail(['完整的第一行', '两'])).toContain('次行只剩 1 字')
    expect(orphanTail(['完整的第一行', '第二行完整'])).toBeNull()
    expect(orphanTail(['单行'])).toBeNull()
    expect(fontSetCheck([72, 48, 72, 24]).unique).toEqual([72, 48, 24])
    expect(fontSetCheck([72, 64, 56, 48, 40, 32, 24]).ok).toBe(false)
  })
})

describe('topic library', () => {
  it('ships nine BGM slots and eight palettes', () => {
    expect(BGM_SLOTS).toHaveLength(9)
    expect(PALETTES).toHaveLength(8)
  })

  it('maps each topic to BGM and palette picks', () => {
    const tutorial = suggestStyle('tutorial')
    expect(tutorial.bgm[0]?.id).toBe('bgm-01')
    expect(tutorial.bgm.map(slot => slot.id)).toEqual(['bgm-01', 'bgm-06'])
    expect(tutorial.palette.map(item => item.name)).toEqual(['矢车菊蓝', '碧青'])
    expect(suggestStyle('ranking').bgm).toHaveLength(1)
  })
})

describe('video script module', () => {
  it('serves meta and every write action', () => {
    const module = createVideoScriptModule()
    const meta = module.read?.({} as never, 'video-script/meta', new URLSearchParams()) as { bgmSlots: unknown[], palettes: unknown[] }
    expect(meta.bgmSlots).toHaveLength(9)
    expect(meta.palettes).toHaveLength(8)
    expect(module.write?.({} as never, 'video-script/budget', { text: '字'.repeat(70), targetSeconds: 10 })).toMatchObject({ status: 'over' })
    expect(module.write?.({} as never, 'video-script/cta', { contentType: 'tool' })).toMatchObject({ ok: true })
    expect(module.write?.({} as never, 'video-script/layout', { box: { x0: 120, x1: 920, y0: 460, y1: 1500 } })).toMatchObject({ safeAreaIssues: ['左越界：x0=120 < 160'] })
    expect(module.write?.({} as never, 'video-script/cover', { hook: '报价单', numbers: [30] })).toMatchObject({ ok: true })
    expect(module.write?.({} as never, 'video-script/text', { text: '装'.repeat(9), fontSize: 100 })).toMatchObject({ lineWidth: { ok: false } })
    expect(module.write?.({} as never, 'video-script/fonts', { sizes: [24, 32] })).toMatchObject({ ok: true })
    expect(module.write?.({} as never, 'video-script/style', { topic: 'story' })).toMatchObject({ topic: '故事/叙事' })
    expect(() => module.write?.({} as never, 'video-script/style', { topic: 'unknown' })).toThrow('未知题材')
    expect(() => module.write?.({} as never, 'video-script/text', { text: ' ' })).toThrow('请先填写')
  })
})
