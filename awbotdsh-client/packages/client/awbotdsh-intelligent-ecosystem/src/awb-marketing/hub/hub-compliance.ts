/**
 * 合规风控：广告极限词与行业风险词库扫描、判定与就地改写。
 *
 * 思路熔炼自营销技能包的合规检查清单：词库按类目分组，HARD（明显违规承诺）
 * 与 SOFT（高风险表述）两级；扫描给出上下文与修改建议，判定分
 * PASS / REVIEW / REJECT。纯本地规则，不依赖任何第三方接口。
 */
import type { HubModule } from './hub.ts'

export type ComplianceLevel = 'HARD' | 'SOFT'

export interface ComplianceRule {
  word: string
  category: string
  level: ComplianceLevel
  suggestion: string
}

export const COMPLIANCE_CATEGORIES = ['极限词', '医疗健康', '金融收益承诺', '教育培训', '招商加盟', '虚假对比'] as const

/** 词库：HARD 为明显违规承诺，SOFT 为高风险表述。 */
export const COMPLIANCE_RULES: ComplianceRule[] = [
  // ---- 极限词 ----
  { word: '国家级', category: '极限词', level: 'HARD', suggestion: '写明具体资质名称与颁发机构' },
  { word: '最高级', category: '极限词', level: 'HARD', suggestion: '改为具体可验证的描述' },
  { word: '最佳', category: '极限词', level: 'HARD', suggestion: '改为「在某某场景下表现好」' },
  { word: '第一品牌', category: '极限词', level: 'HARD', suggestion: '改为「较早从事某某业务」并给出来源' },
  { word: '全网第一', category: '极限词', level: 'HARD', suggestion: '删除排名说法，改为具体数据与出处' },
  { word: '唯一', category: '极限词', level: 'HARD', suggestion: '改为「少数提供某某的之一」' },
  { word: '100%', category: '极限词', level: 'HARD', suggestion: '改为实测数据，如「测试中 98% 通过」' },
  { word: '百分百', category: '极限词', level: 'HARD', suggestion: '改为实测数据' },
  { word: '绝对', category: '极限词', level: 'HARD', suggestion: '改为「在多数情况下」' },
  { word: '永久', category: '极限词', level: 'HARD', suggestion: '写明具体有效期' },
  { word: '万能', category: '极限词', level: 'HARD', suggestion: '改为具体适用场景' },
  { word: '顶级', category: '极限词', level: 'HARD', suggestion: '改为具体的等级或指标' },
  { word: '史无前例', category: '极限词', level: 'HARD', suggestion: '删除，改为可核实的对比' },
  { word: '独家', category: '极限词', level: 'SOFT', suggestion: '确认确有独家授权并注明来源' },
  { word: '领先', category: '极限词', level: 'SOFT', suggestion: '补上数据与统计口径' },
  { word: '首个', category: '极限词', level: 'SOFT', suggestion: '注明时间与范围，或改为「较早」' },
  { word: '王牌', category: '极限词', level: 'SOFT', suggestion: '改为具体能力描述' },
  { word: '极致', category: '极限词', level: 'SOFT', suggestion: '改为具体体验描述' },
  { word: '完美', category: '极限词', level: 'SOFT', suggestion: '改为「在某某方面表现良好」' },
  { word: '史上最低价', category: '极限词', level: 'HARD', suggestion: '改为「本期活动价」并写明活动期限' },
  // ---- 医疗健康 ----
  { word: '治愈', category: '医疗健康', level: 'HARD', suggestion: '改为「辅助改善」，并提示遵医嘱' },
  { word: '根治', category: '医疗健康', level: 'HARD', suggestion: '删除疗效承诺，改为症状描述' },
  { word: '包治', category: '医疗健康', level: 'HARD', suggestion: '删除疗效承诺' },
  { word: '药到病除', category: '医疗健康', level: 'HARD', suggestion: '删除疗效承诺' },
  { word: '无副作用', category: '医疗健康', level: 'HARD', suggestion: '改为「详见说明书」' },
  { word: '疗效显著', category: '医疗健康', level: 'SOFT', suggestion: '改为「部分用户反馈」并注明个体差异' },
  { word: '抗癌', category: '医疗健康', level: 'HARD', suggestion: '非医疗机构不得宣称，改为「营养支持」' },
  { word: '降血压', category: '医疗健康', level: 'SOFT', suggestion: '改为「有助于维持健康血压」并提示就医' },
  { word: '增强免疫力', category: '医疗健康', level: 'SOFT', suggestion: '改为「补充某某营养素」' },
  { word: '替代药物', category: '医疗健康', level: 'HARD', suggestion: '删除，改为「不能替代药物治疗」' },
  // ---- 金融收益承诺 ----
  { word: '稳赚', category: '金融收益承诺', level: 'HARD', suggestion: '改为「收益不确定，可能亏损」' },
  { word: '保本', category: '金融收益承诺', level: 'HARD', suggestion: '删除保本表述，注明风险' },
  { word: '保收益', category: '金融收益承诺', level: 'HARD', suggestion: '删除，注明「投资有风险」' },
  { word: '零风险', category: '金融收益承诺', level: 'HARD', suggestion: '改为「风险详见协议」' },
  { word: '躺赚', category: '金融收益承诺', level: 'HARD', suggestion: '删除收益暗示' },
  { word: '日入过万', category: '金融收益承诺', level: 'HARD', suggestion: '改为真实平均数据范围并注明个案差异' },
  { word: '月入百万', category: '金融收益承诺', level: 'HARD', suggestion: '删除收益承诺' },
  { word: '高回报', category: '金融收益承诺', level: 'SOFT', suggestion: '补上风险提示' },
  { word: '内部消息', category: '金融收益承诺', level: 'HARD', suggestion: '删除，可能构成违法荐股' },
  { word: '荐股', category: '金融收益承诺', level: 'HARD', suggestion: '删除，需持牌机构' },
  // ---- 教育培训 ----
  { word: '包过', category: '教育培训', level: 'HARD', suggestion: '改为「课程覆盖考试要点」' },
  { word: '保过', category: '教育培训', level: 'HARD', suggestion: '改为「提供不过重学」并写明条件' },
  { word: '包就业', category: '教育培训', level: 'HARD', suggestion: '改为「提供就业推荐服务」' },
  { word: '保offer', category: '教育培训', level: 'HARD', suggestion: '改为「提供面试辅导」' },
  { word: '押题必中', category: '教育培训', level: 'HARD', suggestion: '改为「高频考点练习」' },
  { word: '提分保证', category: '教育培训', level: 'SOFT', suggestion: '改为「平均提升数据」并注明样本' },
  // ---- 招商加盟 ----
  { word: '稳赚不赔', category: '招商加盟', level: 'HARD', suggestion: '删除收益承诺，提供真实经营数据' },
  { word: '回本快', category: '招商加盟', level: 'SOFT', suggestion: '给出区间与数据来源' },
  { word: '零门槛', category: '招商加盟', level: 'SOFT', suggestion: '写明实际投入与资质要求' },
  { word: '总部全包', category: '招商加盟', level: 'SOFT', suggestion: '列清总部与加盟商各自职责' },
  // ---- 虚假对比 ----
  { word: '吊打', category: '虚假对比', level: 'SOFT', suggestion: '改为中性对比或删除' },
  { word: '秒杀同行', category: '虚假对比', level: 'SOFT', suggestion: '改为具体指标对比并给出测试条件' },
  { word: '碾压', category: '虚假对比', level: 'SOFT', suggestion: '改为具体数据' },
  { word: '完爆', category: '虚假对比', level: 'SOFT', suggestion: '改为中性描述' },
]

/** 字母或数字开头的词按词边界匹配，避免 100% 被 X100%Y 误伤。 */
function indexOfWord (text: string, word: string): number {
  if (/^[A-Za-z0-9]/.test(word)) {
    const pattern = new RegExp('(^|[^A-Za-z0-9])' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^A-Za-z0-9])', 'i')
    const match = pattern.exec(text)
    const prefix = match?.[1]
    return match && prefix !== undefined ? match.index + prefix.length : -1
  }
  return text.indexOf(word)
}

export interface ComplianceMatch {
  word: string
  index: number
  category: string
  level: ComplianceLevel
  suggestion: string
  context: string
}

export interface ComplianceScan {
  matches: ComplianceMatch[]
  counts: { HARD: number; SOFT: number }
  verdict: 'PASS' | 'REVIEW' | 'REJECT'
  summary: string
}

/** 扫描文本：每个词只记第一次出现，附 ±12 字上下文。 */
export function scanCompliance (text: string): ComplianceScan {
  const matches: ComplianceMatch[] = []
  for (const rule of COMPLIANCE_RULES) {
    const index = indexOfWord(text, rule.word)
    if (index < 0) continue
    matches.push({
      word: rule.word, index, category: rule.category, level: rule.level, suggestion: rule.suggestion,
      context: text.slice(Math.max(0, index - 12), Math.min(text.length, index + rule.word.length + 12)),
    })
  }
  matches.sort((a, b) => a.index - b.index)
  const hard = matches.filter(match => match.level === 'HARD').length
  const soft = matches.length - hard
  const verdict = hard >= 2 ? 'REJECT' : hard === 1 || soft >= 3 ? 'REVIEW' : 'PASS'
  const summary = !matches.length
    ? '未发现风险词'
    : verdict === 'REJECT'
      ? `发现 ${hard} 个违规承诺与 ${soft} 个高风险表述：请先改写再发布`
      : verdict === 'REVIEW'
        ? `发现 ${hard} 个违规承诺、${soft} 个高风险表述：建议人工复核`
        : `发现 ${soft} 个高风险表述：可发布，但建议留意措辞`
  return { matches, counts: { HARD: hard, SOFT: soft }, verdict, summary }
}

/** 就地改写：把所有命中的词替换成建议措辞里的核心替代说法（没有则删词加提示）。 */
export function rewriteCompliance (text: string): { text: string; changed: number } {
  let out = text
  let changed = 0
  for (const rule of COMPLIANCE_RULES) {
    if (indexOfWord(out, rule.word) < 0) continue
    const quoted = rule.suggestion.match(/「([^」]+)」/)
    const replacement = quoted ? quoted[1] : ''
    out = out.split(rule.word).join(replacement)
    changed += 1
  }
  return { text: out.replace(/\s{2,}/g, ' ').trim(), changed }
}

/** 词库按类目分组，供面板展示。 */
export function groupRules (): Array<{ category: string; hard: number; soft: number; rules: ComplianceRule[] }> {
  return COMPLIANCE_CATEGORIES
    .map((category) => {
      const rules = COMPLIANCE_RULES.filter(rule => rule.category === category)
      return {
        category,
        hard: rules.filter(rule => rule.level === 'HARD').length,
        soft: rules.filter(rule => rule.level === 'SOFT').length,
        rules,
      }
    })
    .filter(group => group.rules.length > 0)
}

export function createComplianceModule (): HubModule {
  return {
    name: 'compliance',
    actions: ['compliance'],
    read: (_deps, action) => {
      if (action === 'compliance/library') {
        const groups = groupRules()
        return { groups, total: COMPLIANCE_RULES.length, hard: COMPLIANCE_RULES.filter(rule => rule.level === 'HARD').length }
      }
      throw new Error('接口不存在')
    },
    write: (_deps, action, body) => {
      const text = String(body.text ?? '')
      if (!text.trim()) throw new Error('请先粘贴要检查的文案')
      if (action === 'compliance/scan') return scanCompliance(text)
      if (action === 'compliance/rewrite') return rewriteCompliance(text)
      throw new Error('接口不存在')
    },
  }
}
