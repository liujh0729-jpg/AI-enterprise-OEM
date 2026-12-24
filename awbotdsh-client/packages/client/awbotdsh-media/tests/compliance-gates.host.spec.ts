import { describe, expect, it } from 'vitest'
import { checkLabel, checkMatrix, checkNoLeak, checkPersona, checkQuality, checkRedline, PERSONA_PENDING_MARK, runComplianceGates, type AiLabelConfig } from '../src/pipeline/compliance-gates.js'
import { shortVideoPlanExecutor } from '../src/toolbox/impl/short-video-plan.js'
import type { ToolRun } from '../src/toolbox/run.js'

const goodLabel: AiLabelConfig = { enabled: true, mode: 'overlay', durationSec: 3, text: 'AI 辅助生成' }

describe('合规六闸', () => {
  it('标注闸门要求开启、有文案、≥3 秒', () => {
    expect(checkLabel(goodLabel).passed).toBe(true)
    const bad = checkLabel({ ...goodLabel, enabled: false, durationSec: 1 })
    expect(bad.passed).toBe(false)
    expect(bad.hits.length).toBeGreaterThanOrEqual(2)
  })

  it('人设闸门要求至少一条有效修改记录', () => {
    expect(checkPersona([]).passed).toBe(false)
    expect(checkPersona([' ']).passed).toBe(false)
    expect(checkPersona(['口播改写']).passed).toBe(true)
  })

  it('AI 初稿的待复核记录只标待确认，不自动通过人设闸门', () => {
    const pending = checkPersona([`AI 初稿，${PERSONA_PENDING_MARK}`])
    expect(pending.passed).toBe(false)
    expect(pending.detail).toContain('待确认')
    const report = runComplianceGates({
      aiLabel: goodLabel,
      modificationLog: [`AI 初稿，${PERSONA_PENDING_MARK}`],
      script: '正常文案',
      overlayText: '',
      hookText: '90% 的人第一步就错了',
      matrixScripts: [],
    })
    expect(report.allPassed).toBe(false)
    expect(report.gates.persona.passed).toBe(false)
  })

  it('短视频策划 AI 写稿时人设闸门停在待确认，本人初稿仍正常通过', async () => {
    const fakeRun = (text: string): ToolRun => ({
      progress: () => {},
      text: async () => text,
      save: async (name: string) => ({ relative: name, url: name, path: name }),
    }) as unknown as ToolRun
    const aiOutput = await shortVideoPlanExecutor.run({ topic: '效率', script: '' }, fakeRun('九成的人第一步就走错了，我实测了三个方法。')) as { compliance?: unknown }
    const aiGates = (aiOutput.compliance as { all_passed: boolean; gates: Record<string, { passed: boolean; detail: string }> })
    expect(aiGates.all_passed).toBe(false)
    expect(aiGates.gates.persona?.passed).toBe(false)
    expect(aiGates.gates.persona?.detail).toContain('待确认')

    const humanOutput = await shortVideoPlanExecutor.run(
      { topic: '效率', script: '九成的人第一步就走错了，我实测了三个方法。', aiWrite: false },
      fakeRun('不应调用模型'),
    ) as { compliance?: unknown }
    const humanGates = (humanOutput.compliance as { all_passed: boolean; gates: Record<string, { passed: boolean; detail: string }> })
    expect(humanGates.gates.persona?.passed).toBe(true)
  })

  it('红线闸门命中四类词，单字极限词只在明确修饰语里算', () => {
    expect(checkRedline('全新配方，效果显著').passed).toBe(true)
    expect(checkRedline('最近我发现').passed).toBe(true)
    expect(checkRedline('全网最低价，最后一件').passed).toBe(false)
    const hits = checkRedline('这是史上最低价').hits
    expect(hits.some(hit => hit.includes('虚假价格'))).toBe(true)
  })

  it('导流闸门识别手机号、微信与谐音变体', () => {
    expect(checkNoLeak('正常口播文案', '').passed).toBe(true)
    expect(checkNoLeak('联系我 13800138000', '').passed).toBe(false)
    expect(checkNoLeak('薇♥了解详情', '').passed).toBe(false)
    expect(checkNoLeak('', '加 V 领取').passed).toBe(false)
  })

  it('质量闸门奖励数字/反差/利益，惩罚铺垫式开场', () => {
    expect(checkQuality('90% 的人第一步就错了').passed).toBe(true)
    expect(checkQuality('大家好我是小明').passed).toBe(false)
    expect(checkQuality('啊').passed).toBe(false)
  })

  it('矩阵闸门按二元组相似度判定雷同', () => {
    const same = '今天教大家三个提升效率的方法？'
    expect(checkMatrix([same], same, 0.7).passed).toBe(false)
    expect(checkMatrix(['完全不同的一段话内容'], same, 0.7).passed).toBe(true)
    expect(checkMatrix([], same).passed).toBe(true)
  })

  it('串联执行：首个不通过即停，后续闸门标为未执行', () => {
    const report = runComplianceGates({
      aiLabel: { enabled: false, mode: '', durationSec: 0, text: '' },
      modificationLog: [],
      script: '正常文案',
      overlayText: '',
      hookText: '90% 的人第一步就错了',
      matrixScripts: [],
    })
    expect(report.allPassed).toBe(false)
    expect(report.gates.label.passed).toBe(false)
    expect(report.gates.persona.detail).toContain('未执行')
  })

  it('全部满足时六闸全过', () => {
    const report = runComplianceGates({
      aiLabel: goodLabel,
      modificationLog: ['口播改写'],
      script: '90% 的人第一步就错了，今天教你三招。',
      overlayText: '',
      hookText: '90% 的人第一步就错了',
      matrixScripts: [],
    })
    expect(report.allPassed).toBe(true)
    expect(report.gates.matrix.passed).toBe(true)
  })
})
