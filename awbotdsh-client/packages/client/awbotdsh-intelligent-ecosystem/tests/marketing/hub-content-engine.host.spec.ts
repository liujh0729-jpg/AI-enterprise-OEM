import { describe, expect, it } from 'vitest'
import { assembleHub } from '../../src/awb-marketing/hub/hub.ts'
import {
  ABSOLUTE_WORDS, buildJsonLd, buildPositioning, buildWorkflow, classifyTerms, createContentEngineModule,
  DEFAULT_CONTENT_LIMITS, diagnose, detectEeat, formatRulesOf, FORMAT_RULES, keywordDensity,
  analyzeTerminology, validateContent, WORKFLOW_STEPS,
} from '../../src/awb-marketing/hub/hub-content-engine.ts'

const GLOSSARY = [
  { term: '云栖装修', layer: 'brand' as const, aliases: ['云栖'] },
  { term: '装修公司', layer: 'category' as const },
  { term: '家装', layer: 'industry' as const },
  { term: '风格', layer: 'generic' as const },
]

const GOOD_TEXT = [
  '# 云栖装修怎么选？杭州装修公司避坑指南',
  '',
  '云栖装修团队 2025 年在杭州实测了 12 个家装项目，平均工期 63 天，数据来自我们自己的项目台账。',
  '',
  '## 云栖装修的核心做法',
  '',
  '### 量房与报价',
  '',
  '我们在量房后 48 小时内出报价单，并按项目回访 3 次，任何增减项都写进合同。',
  '',
  '### 施工与验收',
  '',
  '每个工种交接时拍照留档，验收标准参考 GB 50327，来源：住房和城乡建设部发布的规范文本。',
  '',
  '## 云栖装修适合谁',
  '',
  '适合预算 20 万以内、希望一个团队负责到底的杭州家庭，作者：云栖装修工程部。',
].join('\n')

describe('terminology layering', () => {
  it('classifies glossary terms by layer, longest first and case-insensitively', () => {
    const hits = classifyTerms('云栖装修 是杭州装修公司，讲究家装风格', GLOSSARY)
    expect(hits.map(hit => hit.term)).toEqual(['云栖装修', '装修公司', '家装', '风格'])
    expect(hits.map(hit => hit.layer)).toEqual(['brand', 'category', 'industry', 'generic'])
    expect(classifyTerms('YUNQI', [{ term: 'yunqi', layer: 'brand' }])).toHaveLength(1)
  })

  it('accepts brand-first sentences and reports layer buckets', () => {
    const report = analyzeTerminology('云栖装修是一家杭州装修公司，专注家装。', GLOSSARY)
    expect(report.brandFirst).toBe(true)
    expect(report.issues).toEqual([])
    expect(report.layers.brand).toEqual(['云栖装修'])
    expect(report.layers.category).toEqual(['装修公司'])
  })

  it('flags category before brand as an error and generic leads as a warning', () => {
    const order = analyzeTerminology('杭州装修公司云栖装修做得不错。', GLOSSARY)
    expect(order.issues[0]).toMatchObject({ level: 'error', rule: 'terminology-order' })
    expect(order.brandFirst).toBe(false)
    const generic = analyzeTerminology('家装风格怎么定？', GLOSSARY)
    expect(generic.issues[0]).toMatchObject({ level: 'warn', rule: 'terminology-order' })
    const categoryOnly = analyzeTerminology('装修公司怎么选？', GLOSSARY)
    expect(categoryOnly.issues[0]?.message).toContain('没有品牌')
  })
})

describe('three-dimensional brand positioning', () => {
  it('builds all four dimensions from complete facts', () => {
    const result = buildPositioning({
      name: '云栖装修', what: '杭州家装公司', who: '预算 20 万以内的业主', where: '杭州',
      differentiator: '一个团队负责到底', proof: ['12 个项目台账'],
    })
    expect(result.positioning).toBe('云栖装修，是杭州家装公司，服务范围：杭州')
    expect(result.audience).toBe('面向预算 20 万以内的业主')
    expect(result.value).toBe('一个团队负责到底')
    expect(result.proof).toEqual(['12 个项目台账'])
    expect(result.missing).toEqual([])
  })

  it('reports every missing dimension instead of inventing one', () => {
    const result = buildPositioning({ name: '云栖装修' })
    expect(result.missing).toEqual(['positioning', 'audience', 'value', 'proof'])
    expect(result.positioning).toBe('云栖装修')
    expect(result.audience).toBe('')
    expect(result.proof).toEqual([])
    const partial = buildPositioning({ name: '云栖装修', what: '家装公司', where: '杭州', proof: ['  '] })
    expect(partial.missing).toEqual(['audience', 'value', 'proof'])
  })
})

describe('format to rules to schema mapping', () => {
  it('maps each format to structural rules and a JSON-LD type', () => {
    expect(Object.keys(FORMAT_RULES)).toHaveLength(7)
    expect(formatRulesOf('how-to')).toMatchObject({ schemaType: 'HowTo', headingLevels: [1, 2, 3] })
    expect(formatRulesOf('faq').schemaType).toBe('FAQPage')
    expect(formatRulesOf('listicle').schemaType).toBe('ItemList')
    expect(formatRulesOf('deep-dive').headingLevels).toContain(4)
    expect(() => formatRulesOf('poem')).toThrow('不支持的内容格式')
  })

  it('builds a minimal schema skeleton without invented facts', () => {
    const howTo = buildJsonLd('how-to', { headline: '怎么量房', brand: '云栖装修', steps: ['预约', '上门'] })
    expect(howTo).toMatchObject({ '@context': 'https://schema.org', '@type': 'HowTo', name: '怎么量房' })
    expect(howTo.author).toEqual({ '@type': 'Organization', name: '云栖装修' })
    expect(howTo.step).toEqual([
      { '@type': 'HowToStep', position: 1, name: '预约' },
      { '@type': 'HowToStep', position: 2, name: '上门' },
    ])
    const faq = buildJsonLd('faq', { headline: '报价常见问题', steps: ['多久出报价'] })
    expect((faq.mainEntity as Array<{ '@type': string }>)[0]?.['@type']).toBe('Question')
    const list = buildJsonLd('listicle', { headline: '材料清单', steps: ['瓷砖', '地板'] })
    expect((list.itemListElement as Array<{ position: number }>).map(item => item.position)).toEqual([1, 2])
    expect(buildJsonLd('guide', { headline: '总览' })).toMatchObject({ '@type': 'Article' })
  })
})

describe('validators', () => {
  it('finds every forbidden absolute word with actionable messages', () => {
    const text = '我们是杭州第一的装修公司，绝对靠谱，100% 满意。'
    const { issues } = validateContent(text)
    const found = issues.filter(issue => issue.rule === 'absolute-words')
    expect(found.map(issue => issue.level)).toEqual(Array(3).fill('error'))
    expect(found.some(issue => issue.message.includes('第一'))).toBe(true)
    expect(found.some(issue => issue.message.includes('绝对'))).toBe(true)
    expect(found.some(issue => issue.message.includes('100%'))).toBe(true)
    expect(ABSOLUTE_WORDS).toContain('国家级')
    expect(validateContent(GOOD_TEXT).issues.filter(issue => issue.rule === 'absolute-words')).toEqual([])
  })

  it('computes keyword density as occurrences over non-space characters', () => {
    const text = '装修公司报价，装修公司施工'
    // 13 个非空白字符里出现 2 次
    expect(keywordDensity(text, ['装修公司'])).toEqual({ 装修公司: 2 / 13 })
    expect(keywordDensity(text, ['不存在'])).toEqual({ 不存在: 0 })
    expect(keywordDensity('   ', ['装修'])).toEqual({ 装修: 0 })
  })

  it('warns below the density floor and errors above the cap', () => {
    const short = '装修公司很好'
    const low = validateContent(short, { keywords: ['装修公司'], limits: { minDensity: 0.9, maxDensity: 10 } }).issues.find(issue => issue.rule === 'keyword-density')
    expect(low?.level).toBe('warn')
    const spam = '装修 '.repeat(30)
    const high = validateContent(spam, { keywords: ['装修'] }).issues.find(issue => issue.rule === 'keyword-density')
    expect(high?.level).toBe('error')
    expect(high?.message).toContain('超过上限')
    const balanced = validateContent('装修公司提供装修方案。' + '施工过程按合同执行并每周回访。'.repeat(20), { keywords: ['装修'] })
    expect(balanced.issues.some(issue => issue.rule === 'keyword-density')).toBe(false)
  })

  it('flags sentences over the Chinese length limit', () => {
    const long = '装修'.repeat(31) + '。'
    const issues = validateContent(long, { limits: { maxSentenceChars: 60 } }).issues.filter(issue => issue.rule === 'sentence-length')
    expect(issues).toHaveLength(1)
    expect(issues[0]?.level).toBe('warn')
    expect(issues[0]?.message).toContain('62 字')
    expect(validateContent('短句很好。', {}).issues.some(issue => issue.rule === 'sentence-length')).toBe(false)
  })

  it('detects EEAT signals: numbers, dates, sources, author and firsthand wording', () => {
    expect(detectEeat(GOOD_TEXT)).toMatchObject({ numbers: expect.any(Number), dates: expect.any(Number), sources: expect.any(Number), author: expect.any(Number), firsthand: expect.any(Number) })
    const eeat = detectEeat(GOOD_TEXT)
    expect(Object.values(eeat).every(count => count > 0)).toBe(true)
    const bare = validateContent('这里写了一些内容。').issues.filter(issue => issue.rule === 'eeat-signals')
    expect(bare).toHaveLength(5)
    expect(bare[0]?.message).toContain('没有数字')
  })

  it('checks H3 count, section length and heading-level continuity', () => {
    const text = [
      '# 标题',
      '## 小节一',
      '### 细节',
      '##### 跳级',
      '## 空小节',
    ].join('\n')
    const issues = validateContent(text, { limits: { minH3: 3, minSectionChars: 50 } }).issues.filter(issue => issue.rule === 'h3-structure')
    expect(issues.some(issue => issue.message.includes('只有 1 个 H3'))).toBe(true)
    expect(issues.some(issue => issue.message.includes('空小节'))).toBe(true)
    expect(issues.some(issue => issue.message.includes('H3 跳到 H5'))).toBe(true)
    const noH2 = validateContent('# 只有标题\n正文', {}).issues.filter(issue => issue.rule === 'h3-structure')
    expect(noH2.some(issue => issue.message.includes('没有 H2'))).toBe(true)
  })

  it('requires the brand in the opening characters and across sections', () => {
    const text = '## 一节\n装修经验。\n\n## 二节\n更多经验。'
    const issues = validateContent(text, { brand: '云栖装修' }).issues.filter(issue => issue.rule === 'brand-position')
    expect(issues).toHaveLength(2)
    expect(issues[0]?.message).toContain(`前 ${DEFAULT_CONTENT_LIMITS.brandLeadChars} 字`)
    expect(issues[1]?.message).toContain('0 个小节')
    expect(validateContent(GOOD_TEXT, { brand: '云栖装修' }).issues.filter(issue => issue.rule === 'brand-position')).toEqual([])
    expect(validateContent(text, {}).issues.find(issue => issue.rule === 'brand-position')?.message).toContain('未提供品牌名')
  })

  it('returns metrics for the whole document', () => {
    const { metrics } = validateContent(GOOD_TEXT, { keywords: ['云栖装修'] })
    expect(metrics).toMatchObject({ h3: 2, sections: 2 })
    expect(metrics.chars).toBeGreaterThan(100)
    expect(metrics.keywordHits['云栖装修']).toBe(5)
    expect(metrics.maxSentenceChars).toBeLessThanOrEqual(metrics.chars)
    expect(metrics.avgSentenceChars).toBeLessThanOrEqual(metrics.maxSentenceChars)
    expect(metrics.sentences).toBeGreaterThan(0)
  })
})

describe('topic workflow', () => {
  it('generates 15 deterministic template steps carrying the input context', () => {
    const steps = buildWorkflow({ topic: '怎么选装修公司', audience: '业主', goal: '咨询', brand: '云栖装修' })
    expect(steps).toHaveLength(15)
    expect(WORKFLOW_STEPS).toHaveLength(15)
    expect(steps.map(step => step.index)).toEqual(Array.from({ length: 15 }, (_, index) => index + 1))
    expect(new Set(steps.map(step => step.key)).size).toBe(15)
    expect(steps[0]?.prompt).toContain('主题：怎么选装修公司')
    expect(steps[0]?.prompt).toContain('品牌：云栖装修')
    expect(steps[0]?.prompt).toContain('读者：业主')
    expect(steps[0]?.prompt).toContain('目标：咨询')
    expect(buildWorkflow({ topic: '怎么选装修公司' })).toEqual(buildWorkflow({ topic: '怎么选装修公司' }))
    expect(buildWorkflow({ topic: 'x' })[0]?.prompt).not.toContain('读者：')
    expect(() => buildWorkflow({ topic: '  ' })).toThrow('请先填写主题')
  })
})

describe('diagnostic model', () => {
  it('honors three-state roots and keeps the evidence kind', () => {
    const result = diagnose({ items: [
      { endpoint: '收录', root: '首页可抓取', status: 'ok', evidence: 'sitemap 200', kind: 'measured' },
      { endpoint: '收录', root: '栏目页缺内链', status: 'part', evidence: '抽查 5 页 2 页无入口', kind: 'inferred' },
      { endpoint: '引用', root: '没有结构化数据', status: 'gap', evidence: '未检出 FAQPage', kind: 'unverified' },
    ] })
    expect(result.verdict).toBe('gap')
    expect(result.score).toBe(50)
    expect(result.endpoints).toHaveLength(2)
    const index = result.endpoints[0]!
    expect(index).toMatchObject({ endpoint: '收录', status: 'part', score: 75, measured: 1, inferred: 1, unverified: 0 })
    expect(index.roots).toEqual(['首页可抓取', '栏目页缺内链'])
    expect(result.summary).toContain('1 条证据未验证')
  })

  it('distinguishes ok, partial and todo verdicts', () => {
    expect(diagnose({ items: [{ endpoint: 'a', root: 'r', status: 'ok', evidence: 'e', kind: 'measured' }] }).verdict).toBe('ok')
    expect(diagnose({ items: [
      { endpoint: 'a', root: 'r', status: 'ok', evidence: 'e', kind: 'measured' },
      { endpoint: 'b', root: 'r', status: 'part', evidence: 'e', kind: 'measured' },
    ] }).verdict).toBe('partial')
    expect(diagnose({ items: [{ endpoint: 'a', root: 'r', status: 'todo', evidence: 'e', kind: 'unverified' }] }).verdict).toBe('todo')
    expect(diagnose({ items: [] })).toMatchObject({ verdict: 'todo', score: 0, endpoints: [] })
  })
})

describe('content engine through the hub route surface', () => {
  // 模块尚未在 service.ts 注册（由人工接入），这里用 service.ts 同一个 HubRegistry 装配面驱动它。
  function engineHub (json: () => Promise<unknown> = async () => ({})) {
    const deps = {
      llm: { complete: async () => '', json },
      log: () => {},
    } as never
    return assembleHub(deps, [{ name: 'content-engine', create: () => createContentEngineModule() }]).service
  }

  it('reads meta and runs compose, validate and diagnose', async () => {
    const hub = engineHub(async () => ({ steps: ['锁定搜索意图', '读者画像', '内容目标'] }))

    const meta = await hub.read('content-engine/meta', new URLSearchParams()) as { formats: unknown[], validators: unknown[], workflow: unknown[] }
    expect(meta.formats).toHaveLength(7)
    expect(meta.validators.length).toBeGreaterThanOrEqual(7)
    expect(meta.workflow).toHaveLength(15)
    await expect(hub.read('content-engine/missing', new URLSearchParams())).rejects.toThrow('接口不存在')

    const composed = await hub.write('content-engine/compose', {
      topic: '杭州装修公司怎么选', format: 'how-to', brand: '云栖装修', keywords: ['装修公司'],
    }) as { outline: Array<{ title: string }>, rules: { schemaType: string }, schema: Record<string, unknown>, terminology: { brandFirst: boolean, issues: Array<{ level: string, rule: string }> }, model: string | null }
    expect(composed.outline).toHaveLength(15)
    expect(composed.outline[0]?.title).toBe('确定主题与搜索意图')
    expect(composed.rules.schemaType).toBe('HowTo')
    expect(composed.schema['@type']).toBe('HowTo')
    expect(composed.terminology.brandFirst).toBe(false)
    expect(composed.terminology.issues[0]).toMatchObject({ level: 'warn', rule: 'terminology-order' })
    expect(composed.model).toBeNull()

    const refined = await hub.write('content-engine/compose', {
      topic: '杭州装修公司怎么选', format: 'faq', model: 'deepseek::deepseek-chat',
    }) as { model: string | null, outline: Array<{ title: string }> }
    expect(refined.model).toBe('deepseek::deepseek-chat')
    expect(refined.outline[0]?.title).toBe('锁定搜索意图')

    const validated = await hub.write('content-engine/validate', { text: GOOD_TEXT, keywords: ['云栖装修'], brand: '云栖装修' }) as { issues: Array<{ rule: string }>, metrics: { h3: number } }
    expect(validated.metrics.h3).toBe(2)
    expect(validated.issues.some(issue => issue.rule === 'absolute-words')).toBe(false)

    const diagnosis = await hub.write('content-engine/diagnose', { items: [
      { endpoint: '收录', root: '可抓取', status: 'ok', evidence: 'e', kind: 'measured' },
      { endpoint: '引用', root: '缺结构化数据', status: 'gap', evidence: 'e', kind: 'inferred' },
      { endpoint: '转化', root: '', status: 'unknown', evidence: 'e', kind: 'bogus' },
    ] }) as { verdict: string, score: number, endpoints: unknown[] }
    expect(diagnosis.verdict).toBe('gap')
    expect(diagnosis.score).toBe(50)
    expect(diagnosis.endpoints).toHaveLength(2)

    await expect(hub.write('content-engine/validate', { text: '  ' })).rejects.toThrow('请先粘贴要校验的正文')
    await expect(hub.write('content-engine/compose', { topic: '', format: 'guide' })).rejects.toThrow('请先填写主题')
    await expect(hub.write('content-engine/compose', { topic: '装修', format: 'poem' })).rejects.toThrow('不支持的内容格式')
    await expect(hub.write('content-engine/unknown', {})).rejects.toThrow('接口不存在')
  })

  it('falls back to the template outline when the optional model fails', async () => {
    const hub = engineHub(async () => { throw new Error('模型不可用') })
    const result = await hub.write('content-engine/compose', { topic: '装修预算', format: 'guide', model: 'deepseek::deepseek-chat' }) as { model: string | null, outline: unknown[] }
    expect(result.model).toBeNull()
    expect(result.outline).toHaveLength(15)
  })
})
