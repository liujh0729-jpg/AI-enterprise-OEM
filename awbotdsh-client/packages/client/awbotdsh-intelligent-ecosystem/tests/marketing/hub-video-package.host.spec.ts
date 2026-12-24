import { describe, expect, it } from 'vitest'
import {
  BASE_LAYER_BANS, buildFactSheet, buildMaterialLedger, buildStoryboard, checkVideoPrompt,
  composeVideoPackage, consistencyLock, createVideoPackageModule, spokenLimit, VIDEO_FORBIDDEN,
} from '../../src/awb-marketing/hub/hub-video-package.ts'

const fullInput = {
  subject: '某某数字人直播服务商', city: '杭州', business: '数字人直播',
  audience: '需要补充直播时段的品牌', goal: '获取品牌咨询',
  materials: ['人物正面参考 授权：是', '真实直播间 授权：待确认', '产品细节 授权：否'],
  verified: ['提供合规演示'], action: '评论【直播】领取准备表',
}

describe('video package facts and materials', () => {
  it('splits facts into four columns and lists missing gates', () => {
    const sheet = buildFactSheet({ subject: '甲公司', goal: '获客' })
    expect(sheet.confirmed).toContain('经营主体：甲公司')
    expect(sheet.confirmed).toContain('本次目标：获客')
    expect(sheet.missingGates.join('')).toContain('目标客户')
    expect(sheet.missingGates.join('')).toContain('素材')
    expect(sheet.missingGates.join('')).toContain('可核验事实')
  })

  it('keeps provided assumptions and forbidden items verbatim', () => {
    const sheet = buildFactSheet({ assumed: ['假设有 3 名主播'], pending: ['价格'], forbidden: ['保证成交'] })
    expect(sheet.assumed).toEqual(['假设有 3 名主播'])
    expect(sheet.pending).toEqual(['价格'])
    expect(sheet.forbidden).toEqual(['保证成交'])
  })

  it('builds a ledger that records authorization and risk per material', () => {
    const ledger = buildMaterialLedger(fullInput.materials)
    expect(ledger.map(item => item.code)).toEqual(['@图片1', '@图片2', '@图片3'])
    expect(ledger.map(item => item.kind)).toEqual(['person', 'scene', 'product'])
    expect(ledger[0]?.authorization).toBe('是')
    expect(ledger[1]?.risk).toContain('授权未确认')
    expect(ledger[2]?.risk).toContain('无授权')
    expect(ledger[0]?.content).toBe('人物正面参考')
  })

  it('defaults unknown authorization to pending', () => {
    expect(buildMaterialLedger(['门头照片'])[0]?.authorization).toBe('待用户确认')
  })

  it('leaves the consistency lock blank instead of inventing identity', () => {
    const lock = consistencyLock('直播脚本策划')
    expect(lock['身份表达']).toBe('直播脚本策划')
    expect(lock['脸型五官肤色']).toBe('')
    expect(lock['授权状态']).toBe('待确认')
  })
})

describe('video package compose', () => {
  it('builds a continuous storyboard that covers the duration', () => {
    const shots = buildStoryboard(15)
    expect(shots[0]?.from).toBe(0)
    expect(shots[shots.length - 1]?.to).toBe(15)
    for (let index = 1; index < shots.length; index += 1) expect(shots[index]?.from).toBe(shots[index - 1]?.to)
    expect(buildStoryboard(30).length).toBeGreaterThan(shots.length)
  })

  it('caps spoken length by duration', () => {
    expect([spokenLimit(15), spokenLimit(30), spokenLimit(60)]).toEqual([50, 70, 140])
  })

  it('composes a prompt that passes its own checker', () => {
    const pack = composeVideoPackage(fullInput)
    expect(pack.duration).toBe(15)
    expect(String(pack.definitions)).toContain('9:16')
    for (const ban of BASE_LAYER_BANS) expect(String(pack.timeline)).toContain(ban)
    const check = checkVideoPrompt(String(pack.definitions) + '\n' + String(pack.timeline), 15)
    expect(check.passed).toBe(true)
    expect(check.issues.filter(issue => issue.level === 'error')).toEqual([])
  })

  it('falls back to 15 seconds for an unsupported duration', () => {
    expect(composeVideoPackage({ duration: 45 }).duration).toBe(15)
  })
})

describe('video prompt checker', () => {
  const shot = (from: number, to: number): string => [
    `【${from}-${to}秒｜段落】`,
    '景别：中近景。运镜：三脚架固定机位。光影：正面柔光，光比 2:1。',
    '构图：居中。氛围：直播间。情绪：信任。',
    '口播：无口播。声音：BGM 100BPM。剪辑：切。',
  ].join('\n')

  it('flags a timeline that does not start at zero or has a gap', () => {
    const result = checkVideoPrompt([shot(1, 3), shot(5, 8), '评论关键词'].join('\n'), 8)
    const messages = result.issues.filter(issue => issue.rule === 'timeline').map(issue => issue.message).join('|')
    expect(messages).toContain('从 0 秒开始')
    expect(messages).toContain('不连续')
    expect(result.passed).toBe(false)
  })

  it('flags missing shot fields and light ratio', () => {
    const result = checkVideoPrompt('【0-3秒｜段落】\n景别：中景。\n私信联系', 3)
    const rules = result.issues.map(issue => issue.rule)
    expect(rules).toContain('shot-fields')
    expect(rules).toContain('lighting')
  })

  it('warns about non-quantified camera and missing BPM or materials', () => {
    const result = checkVideoPrompt(shot(0, 3).replace('三脚架固定机位', '缓缓推进').replace('BGM 100BPM', ''), 3)
    expect(result.issues.map(issue => issue.rule)).toEqual(expect.arrayContaining(['camera', 'bgm', 'materials']))
  })

  it('counts spoken characters against the duration limit', () => {
    const long = '口播：' + '这是一段非常长的口播内容用来超过十五秒的上限五十个汉字所以需要继续加长再加长一些吧'.repeat(2)
    const result = checkVideoPrompt([shot(0, 15), long, '评论'].join('\n'), 15)
    expect(result.spokenCount).toBeGreaterThan(50)
    expect(result.issues.some(issue => issue.rule === 'spoken')).toBe(true)
  })

  it('rejects industry forbidden promises and requires a CTA', () => {
    const result = checkVideoPrompt([shot(0, 3), '保证成交 稳赚'].join('\n'), 3)
    const rules = result.issues.map(issue => issue.rule)
    expect(rules).toContain('forbidden')
    expect(rules).toContain('cta')
    expect(VIDEO_FORBIDDEN).toContain('保证成交')
  })
})

describe('video package module', () => {
  it('serves meta and runs compose/check', async () => {
    const module = createVideoPackageModule()
    const meta = module.read?.({} as never, 'video-package/meta', new URLSearchParams()) as { durations: number[], spokenLimits: unknown[] }
    expect(meta.durations).toEqual([15, 30, 60])
    expect(meta.spokenLimits).toHaveLength(3)
    await expect(module.write?.({} as never, 'video-package/facts', { subject: '甲' })).resolves.toMatchObject({ confirmed: ['经营主体：甲'] })
    const composed = await module.write?.({} as never, 'video-package/compose', fullInput) as Record<string, unknown>
    const checked = await module.write?.({} as never, 'video-package/check', { text: String(composed.definitions) + '\n' + String(composed.timeline), duration: 15 }) as { passed: boolean }
    expect(checked.passed).toBe(true)
    await expect(module.write?.({} as never, 'video-package/check', { text: ' ' })).rejects.toThrow('请先粘贴')
    await expect(module.write?.({} as never, 'video-package/unknown', {})).rejects.toThrow('接口不存在')
  })
})
