import { describe, expect, it } from 'vitest'
import {
  buildShotPrompt, checkShotPrompt, CTA_WORDS, FAILURE_ROLLBACK, LENS_PRESETS,
  SHOT_FIELDS, SHOT_ROLES, spokenLimit, TOOL_ADAPTATION, VIDEO_TYPE_ROUTES,
} from '../src/pipeline/shot-prompt.ts'

const shot = (from: number, to: number, extra: Partial<Parameters<typeof buildShotPrompt>[0]> = {}): string => buildShotPrompt({
  from, to, title: '段落',
  camera: '三脚架固定机位', light: '正面柔光，光比 2:1',
  sound: 'BGM 100BPM', ...extra,
})

describe('口播预算', () => {
  it('按时长收紧上限', () => {
    expect([spokenLimit(15), spokenLimit(30), spokenLimit(60)]).toEqual([50, 70, 140])
    expect(spokenLimit(Number.NaN)).toBe(50)
    expect(spokenLimit(-3)).toBe(50)
  })
})

describe('镜头提示词', () => {
  it('六项参数按固定顺序在前，缺项保留占位', () => {
    const text = buildShotPrompt({ from: 0, to: 3, title: '钩子' })
    for (const field of SHOT_FIELDS) expect(text).toContain(`${field}：`)
    expect(text).toContain('（待填写）')
    expect(text.indexOf('景别：')).toBeLessThan(text.indexOf('情绪：'))
    expect(text).toContain('无口播')
    expect(text).toContain('无字幕、无价格贴、无二维码、无新增 Logo')
  })

  it('合法分镜通过校验', () => {
    const text = [shot(0, 3), shot(3, 6), '评论关键词领取资料'].join('\n')
    const result = checkShotPrompt(text, 6)
    expect(result.passed).toBe(true)
    expect(result.segments).toBe(2)
    expect(result.issues.filter(issue => issue.level === 'error')).toEqual([])
  })

  it('时间轴必须从 0 开始、连续且等于指定时长', () => {
    const result = checkShotPrompt([shot(1, 3), shot(4, 6), '私信'].join('\n'), 8)
    const messages = result.issues.filter(issue => issue.rule === 'timeline').map(issue => issue.message).join('|')
    expect(messages).toContain('从 0 秒开始')
    expect(messages).toContain('不连续')
    expect(messages).toContain('不等于指定 8 秒')
  })

  it('缺六项参数或光比报错，运镜无量化只提醒', () => {
    const result = checkShotPrompt('【0-3秒｜段落】\n景别：中景。\n私信联系', 3)
    const rules = result.issues.map(issue => issue.rule)
    expect(rules).toContain('shot-fields')
    expect(rules).toContain('lighting')
    expect(rules).toContain('camera')
  })

  it('口播超限与禁用承诺报错，缺承接也报错', () => {
    const long = '口播：' + '这是一段非常长的口播内容用来超过十五秒的上限五十个汉字所以需要继续加长再加长一些吧'.repeat(2)
    const result = checkShotPrompt([shot(0, 15), long, '保证成交', '关注'].join('\n'), 15)
    const rules = result.issues.map(issue => issue.rule)
    expect(rules).toContain('spoken')
    expect(rules).toContain('forbidden')
    expect(rules).toContain('cta')
    expect(result.spokenCount).toBeGreaterThan(50)
    expect(result.spokenLimit).toBe(50)
  })

  it('提醒缺 BPM 与素材映射', () => {
    const result = checkShotPrompt(shot(0, 3).replace('BGM 100BPM', ''), 3)
    expect(result.issues.map(issue => issue.rule)).toEqual(expect.arrayContaining(['bgm', 'materials']))
  })

  it('非有限时长报可读错误，不把 NaN 透传成上限', () => {
    const result = checkShotPrompt(shot(0, 3), Number.NaN)
    expect(result.issues.some(issue => issue.rule === 'timeline' && issue.message.includes('不是有效数字'))).toBe(true)
    expect(result.spokenLimit).toBe(50)
  })
})

describe('预设与回滚', () => {
  it('三类镜头预设都含量化运镜与光比', () => {
    expect(LENS_PRESETS).toHaveLength(3)
    for (const preset of LENS_PRESETS) {
      expect(preset.camera).toMatch(/米\/秒/u)
      expect(preset.light).toContain('光比')
      expect(preset.bgm).toContain('BPM')
    }
  })

  it('每类镜头任务都有推荐景别', () => {
    expect(SHOT_ROLES.map(item => item.role)).toEqual(['三秒钩子', '环境建立', '服务过程', '产品细节', '证据镜头', '行动收束'])
    for (const item of SHOT_ROLES) expect(item.maxActions).toBe(1)
  })

  it('四类视频路由与六类回滚都完整', () => {
    expect(VIDEO_TYPE_ROUTES).toHaveLength(4)
    expect(FAILURE_ROLLBACK).toHaveLength(6)
    expect(TOOL_ADAPTATION.invariant).toContain('时间轴')
    expect(TOOL_ADAPTATION.convertible).toContain('参考图调用语法')
    expect(CTA_WORDS).toContain('私信')
  })
})
