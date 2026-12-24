import { describe, expect, it } from 'vitest'
import {
  ACTION_MENU, checkCta, composeCta, countChars, ctaLength, estimateSeconds, findInducement, scriptBudget,
} from '../src/pipeline/script-rules.ts'

describe('稿件预算', () => {
  it('全字符计数含标点与拉丁', () => {
    expect(countChars('你好，AI 2.0！')).toBe(10)
    expect(estimateSeconds('a'.repeat(11))).toBe(2)
  })

  it('超预算只建议压缩，不抬高目标', () => {
    const result = scriptBudget('字'.repeat(70), 10)
    expect(result.limit).toBe(55)
    expect(result.status).toBe('over')
    expect(result.advice).toContain('不要调高目标时长')
  })

  it('偏短与中段分别报告', () => {
    expect(scriptBudget('字'.repeat(30), 10).status).toBe('short')
    expect(scriptBudget('字'.repeat(50), 10).status).toBe('ok')
  })

  it('165 字对应 30 秒，超过 115% 才拦截', () => {
    expect(scriptBudget('字'.repeat(165), 30).status).toBe('ok')
    expect(scriptBudget('字'.repeat(191), 30).status).toBe('over')
  })
})

describe('CTA 三段式', () => {
  it('缺省组合通过校验', () => {
    const result = checkCta(composeCta('tool'))
    expect(result.ok).toBe(true)
    expect(result.lengths.total).toBeLessThanOrEqual(35)
  })

  it('字数只计汉字与数字', () => {
    expect(ctaLength('关注我，下期实测')).toBe(7)
    const result = checkCta({ bridge: '我的判断说完了', question: '你会先拿它试什么？', action: '关注我，下期实测' })
    expect(result.lengths.question).toBe(8)
    expect(result.ok).toBe(true)
  })

  it('超长与缺问号分别报错', () => {
    const result = checkCta({ bridge: '这是一句明显超过十个字的桥句', question: '这个问句也明显超过了十五个字很多', action: '行动指令也超过十个字了' })
    const joined = result.issues.join('|')
    expect(joined).toContain('超过 10 字')
    expect(joined).toContain('超过 15 字')
    expect(joined).toContain('问号')
  })

  it('拦截利益诱导与个人 IP 名', () => {
    expect(checkCta({ bridge: '我说完了', question: '你怎么看？', action: '评论区扣 1 领资料' }).issues.join('')).toContain('利益诱导')
    expect(checkCta({ bridge: '我说完了', question: '你怎么看？', action: '关注老王' }).issues.join('')).toContain('关注我')
  })

  it('识别诱导家族而放过正常指令', () => {
    expect(findInducement('评论区扣1送模板')).toContain('扣 1')
    expect(findInducement('私信回复666领取')).not.toBeNull()
    expect(findInducement('关注我，下期实测')).toBeNull()
  })

  it('四诉求菜单都有回应钩子', () => {
    expect(Object.keys(ACTION_MENU)).toEqual(['interact', 'follow', 'save', 'convert'])
    for (const entry of Object.values(ACTION_MENU)) expect(entry.replyHook.length).toBeGreaterThan(0)
  })
})
