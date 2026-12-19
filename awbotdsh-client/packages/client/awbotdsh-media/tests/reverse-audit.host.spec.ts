/** 盲审：提示词隔离、回答解析、上下文披露与排除集；拆解：完整板面与缺字段的可读错误。 */
import { describe, expect, it } from 'vitest'
import { createClaimLedger } from '../src/reverse/claims.ts'
import type { ClaimLedger } from '../src/reverse/claims.ts'
import {
  auditClaim, auditLedger, buildReviewPrompt, exclusionSet, parseReviewAnswer, tallyAudit,
} from '../src/reverse/audit.ts'
import { auditBoard, renderTeardown } from '../src/reverse/teardown.ts'
import type { TeardownBoard } from '../src/reverse/teardown.ts'

const claimA = { id: 'C1', proposition: '第 3 镜在拍手时切', kind: 'measured' as const, spans: [{ start: 4, end: 5 }], citations: ['measures/shots.json'] }
const claimB = { id: 'C2', proposition: '配色只有奶油色与墨绿', kind: 'seen' as const, citations: ['sheets/palette-01.jpg'] }
const claimC = { id: 'C3', proposition: '转场暗示了时间跳跃', kind: 'inferred' as const, citations: ['sheets/04-06.jpg'] }

function ledgerWithAll (): ClaimLedger {
  return createClaimLedger([claimA, claimB, claimC])
}

describe('buildReviewPrompt', () => {
  it('contains only this claim: no neighbour id or text', () => {
    const ledger = ledgerWithAll()
    const prompt = buildReviewPrompt(ledger.get('C2')!)
    expect(prompt).toContain('C2')
    expect(prompt).toContain('配色只有奶油色与墨绿')
    expect(prompt).toContain('sheets/palette-01.jpg')
    expect(prompt).not.toContain('C1')
    expect(prompt).not.toContain('第 3 镜在拍手时切')
    expect(prompt).not.toContain('时间跳跃')
  })

  it('strips a previous verdict and states the rubric and answer shape', () => {
    const ledger = ledgerWithAll()
    ledger.verdict('C1', 'contradicted')
    const prompt = buildReviewPrompt(ledger.get('C1')!)
    expect(prompt).not.toContain('contradicted"')
    expect(prompt).toMatch(/supported：/)
    expect(prompt).toContain('"verdict":"supported|contradicted|not shown"')
  })

  it('is stable: same row, same prompt (isolated review is repeatable)', () => {
    const ledger = ledgerWithAll()
    expect(buildReviewPrompt(ledger.get('C3')!)).toBe(buildReviewPrompt(ledger.get('C3')!))
  })
})

describe('parseReviewAnswer', () => {
  it('reads the JSON even from a fenced or chatty answer', () => {
    const parsed = parseReviewAnswer('结论如下：\n```json\n{"id":"C1","verdict":"supported","detail":"切点与拍手同帧"}\n```', 'C1')
    expect(parsed).toEqual({ id: 'C1', verdict: 'supported', detail: '切点与拍手同帧' })
  })

  it('refuses an answer about another claim', () => {
    expect(() => parseReviewAnswer('{"id":"C2","verdict":"supported"}', 'C1')).toThrow(/不得借用其他命题的结论/)
  })

  it('refuses an invented verdict and a non-JSON answer', () => {
    expect(() => parseReviewAnswer('{"id":"C1","verdict":"probably"}', 'C1')).toThrow(/verdict 必须是/)
    expect(() => parseReviewAnswer('看起来没问题', 'C1')).toThrow(/没有 JSON 对象/)
  })
})

describe('auditClaim / auditLedger', () => {
  it('passes the isolated prompt to the injected reviewer and records the verdict', async () => {
    const ledger = ledgerWithAll()
    const prompts: string[] = []
    const result = await auditClaim(ledger.get('C1')!, {
      review: async prompt => {
        prompts.push(prompt)
        return '{"id":"C1","verdict":"supported","detail":"切点吻合"}'
      },
    })
    expect(result).toEqual({ id: 'C1', verdict: 'supported', detail: '切点吻合', context: 'fresh' })
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).not.toContain('C2')
  })

  it('keeps rejected rows in the ledger but puts them in the exclusion set', async () => {
    const ledger = ledgerWithAll()
    const answers: Record<string, string> = {
      C1: '{"id":"C1","verdict":"supported","detail":"ok"}',
      C2: '{"id":"C2","verdict":"contradicted","detail":"色板并不只有两色"}',
      C3: '{"id":"C3","verdict":"not shown","detail":"单张静帧无法证明"}',
    }
    const outcome = await auditLedger(ledger, {
      review: async prompt => answers[prompt.match(/"id": "(C\d)"/)?.[1] ?? 'C1'] ?? '',
    })
    expect(outcome.excluded).toEqual(['C2', 'C3'])
    expect(ledger.get('C2')?.verdict).toBe('contradicted')
    expect(ledger.tallies().total).toBe(3)
    expect(exclusionSet(ledger)).toEqual(['C2', 'C3'])
  })

  it('discloses same-context reviews and never counts them as independent', () => {
    const results = [
      { id: 'C1', verdict: 'supported' as const, detail: '', context: 'fresh' as const },
      { id: 'C2', verdict: 'supported' as const, detail: '', context: 'same' as const },
      { id: 'C3', verdict: 'supported' as const, detail: '', context: 'same' as const },
      { id: 'C4', verdict: 'contradicted' as const, detail: '', context: 'unknown' as const },
    ]
    const tally = tallyAudit(results)
    expect(tally.supported).toBe(3)
    expect(tally.sameContext).toBe(2)
    expect(tally.unknownContext).toBe(1)
    expect(tally.independent).toBe(1)
    expect(tally.byContext.same.supported).toBe(2)
  })

  it('marks the context option on every result of the run', async () => {
    const ledger = createClaimLedger([claimA])
    const outcome = await auditLedger(ledger, {
      context: 'same',
      review: async () => '{"id":"C1","verdict":"supported","detail":"ok"}',
    })
    expect(outcome.results[0]?.context).toBe('same')
    expect(outcome.tally.independent).toBe(0)
  })
})

const board: TeardownBoard = {
  form: '动画预告片',
  summary: '它用同样的手绘轮廓反复重排构图，让观众跟着视线走。',
  coverage: '接触印样 120 张，步长 1 秒；下钻 3 段。未逐帧回放。',
  sections: [
    { start: 0, end: 6, name: '开场：白场上的字形', kind: 'title' },
    { start: 6, end: 28, name: '角色段落' },
  ],
  choices: ['C1', 'C2', 'C3'],
  findings: { 'edit-rhythm': [], 'sound-music': [] },
  recipe: {
    premise: '一个角色在固定的手绘轮廓里反复换位。',
    duration: 20,
    carry: [
      { choice: 'C1', rule: '每次切点落在动作峰值之后一拍', make: '按动作峰值排切点', check: '切点与峰值间隔 < 0.2 秒', free: '峰值检测器' },
      { choice: 'C2', rule: '调色板每个段落最多两种主色', make: '每段锁两色', check: '数主色', free: '色名' },
      { choice: 'C3', rule: '转场只出现在段落之间', make: '段内只硬切', check: '段内无溶解', free: '转场样式' },
    ],
    look: [
      { class: '线稿', reference: '粗细不一的墨线', ours: '统一 2px', finish: '加轻微渗墨', role: 'stills', gap: '渗墨太重', beats: ['起'] },
    ],
    sound: [
      { layer: 'voice', reference: '无旁白', ours: '无旁白', role: 'voice', gap: 'none' },
      { layer: 'music', reference: '单音钢琴', ours: '单音钢琴', role: 'music', gap: 'none' },
      { layer: 'effects', reference: '纸张摩擦', ours: '纸张摩擦', role: 'edit', gap: '音色偏薄' },
    ],
    toolbox: [
      { role: 'stills', use: '画关键帧', route: '手绘 + 扫描', check: '线条清晰' },
      { role: 'edit', use: '剪节奏', route: '剪辑软件', check: '切点对齐' },
      { role: 'music', use: '配乐', route: '钢琴', check: '与节拍对齐' },
      { role: 'voice', use: '留白', route: '不录', check: '无旁白' },
    ],
    build: [
      { step: '排切点', role: 'plan', makes: '切点表', check: '与峰值对齐' },
      { step: '画画面', role: 'stills', makes: '关键帧', check: '两色以内' },
      { step: '复核', role: 'check', makes: '复核记录', check: '规则全部通过' },
    ],
  },
  beat_sheet: [
    { start: 0, end: 6, beat: '起', action: '白场出字' },
    { start: 6, end: 20, beat: '合', action: '角色落位' },
  ],
  materials: [{ beat: '起', what: '字形轮廓', count: 2, role: 'stills', how: '手绘' }],
  unknowns: ['配乐是否原创无法确认'],
}

function supportedLedger (): ClaimLedger {
  const ledger = ledgerWithAll()
  ledger.verdict('C1', 'supported')
  ledger.verdict('C2', 'supported')
  ledger.verdict('C3', 'supported')
  return ledger
}

describe('renderTeardown', () => {
  it('renders every section of a complete board, all six lens groups', () => {
    const md = renderTeardown(board, supportedLedger())
    for (const heading of ['## 1 · 我在看什么？', '## 2 · 风格 DNA', '## 3 · 结构', '## 4 · 更多发现', '## 5 · 做一个类似的', '## 6 · 我说不清的']) {
      expect(md).toContain(heading)
    }
    for (const label of ['剪辑节奏', '机位与场面调度', '色彩与光线', '声音与音乐', '字体与图形', '文案与结构']) {
      expect(md).toContain(`### ${label}`)
    }
    expect(md).toContain('- —')
    expect(md).toContain('0:06')
    expect(md).toContain('带走的规则（carry）')
    expect(md).toContain('节拍表（beat sheet）')
    expect(md).toContain('素材（materials）')
    expect(md).toMatch(/已支持的命题按类型：measured 1，seen 1，inferred 1，unknown 0/)
    expect(md).toMatch(/全部已审命题按结论：supported 3，contradicted 0，not shown 0/)
  })

  it('throws a readable error naming the missing required field', () => {
    const broken = structuredClone(board) as unknown as Record<string, unknown>
    delete (broken['recipe'] as Record<string, unknown>)['duration']
    expect(() => renderTeardown(broken, supportedLedger())).toThrow(/board\.recipe\.duration/)
  })

  it('refuses a rule that names a clock time of this video', () => {
    const broken = structuredClone(board) as unknown as { recipe: { carry: Array<{ rule: string }> } }
    broken.recipe.carry[0]!.rule = '在 0:32 处切'
    expect(() => renderTeardown(broken, supportedLedger())).toThrow(/不写本片的具体时钟时间/)
  })

  it('refuses a carry row for a claim that is not ranked', () => {
    const broken = structuredClone(board) as unknown as { recipe: { carry: Array<{ choice: string }> } }
    broken.recipe.carry[0]!.choice = 'C9'
    expect(() => renderTeardown(broken, supportedLedger())).toThrow(/必须是排位命题之一/)
  })

  it('refuses to cite a claim the ledger does not hold', () => {
    expect(() => renderTeardown(board, createClaimLedger([claimA]))).toThrow(/台账里没有的命题：C2/)
  })
})

describe('auditBoard', () => {
  it('passes when every ranked id is supported and each supported claim appears once', () => {
    expect(auditBoard(board, supportedLedger())).toMatchObject({ ok: true, problems: [] })
  })

  it('flags a ranked choice that is not supported', () => {
    const ledger = supportedLedger()
    ledger.verdict('C2', 'not shown')
    const audit = auditBoard(board, ledger)
    expect(audit.ok).toBe(false)
    expect(audit.problems.join(' ')).toMatch(/choices\[1\]：C2 的结论是 not shown/)
  })

  it('flags a supported claim missing from the board', () => {
    const ledger = supportedLedger()
    ledger.add({ ...claimA, id: 'C4' })
    ledger.verdict('C4', 'supported')
    const audit = auditBoard(board, ledger)
    expect(audit.problems.join(' ')).toMatch(/C4 已支持，但没有出现在排位或更多发现里/)
  })

  it('flags a finding id the ledger does not hold', () => {
    const broken = structuredClone(board) as unknown as { findings: Record<string, string[]> }
    broken.findings['edit-rhythm'] = ['C9']
    expect(auditBoard(broken, supportedLedger()).problems.join(' ')).toMatch(/findings\.edit-rhythm\[0\]：台账里没有 C9/)
  })

  it('counts a duplicate reference', () => {
    const doubled = structuredClone(board) as unknown as { findings: Record<string, string[]> }
    doubled.findings['edit-rhythm'] = ['C1']
    expect(auditBoard(doubled, supportedLedger()).problems.join(' ')).toMatch(/C1 重复出现 2 次/)
  })
})
