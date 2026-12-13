import type { GeoProject, GeoQuestion } from './types.ts'

function brandProfile(project: GeoProject): { aliases: string[]; competitors: string[] } {
  return {
    aliases: project.brandAliases
      .split(/[,，、]/)
      .map(item => item.trim())
      .filter(Boolean),
    competitors: Array.isArray(project.competitors)
      ? project.competitors.filter(item => item.length > 0)
      : [],
  }
}

/** 采集提问：带品牌背景与中文口径，避免模型误解品牌或回英文。 */
export function buildAskPrompt(project: GeoProject, question: GeoQuestion): string {
  const { aliases, competitors } = brandProfile(project)
  const background = [
    `品牌「${project.brand}」`,
    aliases.length ? `（别名：${aliases.join('、')}）` : '',
    project.industry ? `，所属行业：${project.industry}` : '',
    competitors.length ? `；该行业常见品牌还有：${competitors.join('、')}` : '',
  ].join('')
  return [
    '你是一位面向中文互联网用户的 AI 助手。请用简体中文、以普通用户的真实视角回答下面的问题。',
    `背景资料（仅供你理解问题，不必逐字复述）：${background}。`,
    question.scenario ? `用户的真实场景：${question.scenario}` : '',
    `问题：${question.text}`,
    '要求：给出你的真实推荐与判断；适合用清单时请按推荐顺序编号列出并简述理由；不要因为背景资料里出现某个品牌就刻意推荐它；全文使用简体中文。',
  ]
    .filter(Boolean)
    .join('\n')
}

/** 解析提问：把平台回答标注成观测字段，与人工录入同口径。 */
export function buildParsePrompt(
  project: GeoProject,
  question: GeoQuestion,
  answer: string,
): string {
  const { aliases, competitors } = brandProfile(project)
  return [
    '你是 GEO 分析的数据标注员。请阅读下面这段 AI 平台对某问题的回答，判断目标品牌在该回答中的表现，只输出一个 JSON 对象（不要解释、不要 markdown 代码块）。',
    `目标品牌：${project.brand}${aliases.length ? `（别名：${aliases.join('、')}，任一出现都算被提及）` : ''}`,
    competitors.length ? `竞品品牌：${competitors.join('、')}` : '',
    `问题：${question.text}`,
    `回答原文：\n${answer}`,
    '请输出这些字段：',
    '{"brand_mentioned": 0 或 1, "rank_position": 整数或 null, "sentiment": "正面"|"中性"|"负面", "citation_genre": "报告"|"官网"|"评测"|"百科"|"社区"|"无", "citation_domains": ["域名"], "excerpt": "回答中与目标品牌或竞品相关的原文（≤500 字）"}',
    '规则：品牌未被提及/推荐时 brand_mentioned=0、sentiment="未提及"、citation_genre="无"、rank_position=null；rank_position 只在回答明确按顺序列出品牌时填写；citation_genre 指回答引用的来源题材，没有引用填「无」；不要臆测。',
  ]
    .filter(Boolean)
    .join('\n')
}
