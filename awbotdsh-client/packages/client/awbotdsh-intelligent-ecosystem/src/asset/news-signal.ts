/**
 * 财经资讯信号（纯函数）：情感打分、重要性评级与板块关联。
 * 口径借鉴 topnews 技能包（长词优先遮蔽计数 + tanh 压缩 + 事件级别加权），
 * 实现为本仓库自写 TS；资讯由我们的采集通道或共享层提供，不依赖任何外部源。
 */

const POSITIVE_STRONG = ['涨停', '大涨', '暴涨', '猛涨', '飙升', '创新高', '历史新高', '超预期', '远超预期', '大利好', '重大利好', '强劲', '爆发式', '翻倍', '巨额', '大幅增长', '高增长']
const POSITIVE = ['利好', '上涨', '增长', '提升', '突破', '回购', '增持', '中标', '签订', '签约', '合作', '获批', '批准', '扩产', '提价', '盈利', '反弹', '回暖', '降准', '降息', '降费', '补贴', '支持', '振兴', '刺激', '回升', '收窄', '止跌', '好于预期', '超募', '加码', '落地', '上线', '量产', '订单', '分红', '创新', '提振', '宽松', '优化', '升级', '加速', '扩大', '复苏', '改善', '新高', '首破', '夺冠']
const NEGATIVE_STRONG = ['跌停', '大跌', '暴跌', '狂跌', '崩盘', '熔断', '历史新低', '创新低', '重大利空', '爆雷', '退市', '立案调查', '财务造假', '巨额亏损', '大幅下滑', '终止上市']
const NEGATIVE = ['利空', '下跌', '下滑', '下降', '亏损', '减持', '处罚', '立案', '调查', '违规', '风险', '违约', '下调', '裁员', '制裁', '关税', '冲突', '战争', '衰退', '新低', '暂停', '终止', '失败', '诉讼', '问询', '警示', '质押', '平仓', '下修', '商誉', '减值', '不及预期', '低于预期', '疲软', '承压', '放缓', '收紧', '加息', '缩表', '抛售', '流出', '套现', '撤回', '取消', '驳回', '罚款', '整改', '债务', '逾期', '停产', '召回']

/** 板块关键词表：命中即关联该板块，供简报归档。 */
export const SECTOR_KEYWORDS: Record<string, string[]> = {
  半导体: ['芯片', '半导体', '光刻', '晶圆', '封测', '存储'],
  人工智能: ['人工智能', 'AI', '大模型', '算力', '数据中心', '光模块'],
  新能源: ['新能源', '锂电', '光伏', '储能', '固态电池', '充电桩'],
  金融: ['央行', '证监会', '银行', '券商', '保险', '降准', '降息', '利率'],
  医药: ['医药', '创新药', '集采', '疫苗', '医疗器械'],
  地产: ['房地产', '地产', '收储', '保交楼'],
  消费: ['消费', '零售', '白酒', '家电', '食品'],
  军工: ['军工', '国防', '航空', '航天'],
  有色: ['有色', '稀土', '黄金', '铜', '铝', '锂矿'],
}

/**
 * 长词优先遮蔽计数：命中长词后遮蔽该段，避免子词重复计分（如「立案调查」不再拆成「立案」「调查」）。
 * 返回 strong×2 + normal。
 */
function countWeighted (source: string, strong: readonly string[], normal: readonly string[]): number {
  let masked = source
  let strongHits = 0
  let normalHits = 0
  for (const keyword of [...strong].sort((a, b) => b.length - a.length)) {
    if (masked.includes(keyword)) {
      strongHits += 1
      masked = masked.split(keyword).join('\u0000'.repeat(keyword.length))
    }
  }
  for (const keyword of [...normal].sort((a, b) => b.length - a.length)) {
    if (masked.includes(keyword)) {
      normalHits += 1
      masked = masked.split(keyword).join('\u0000'.repeat(keyword.length))
    }
  }
  return strongHits * 2 + normalHits
}

/** 情感分：标题权重 2、正文 1、其余 0.6；tanh 压缩到 (−1,1)。 */
export function scoreSentiment (...texts: string[]): number {
  const weights = [2, 1, ...texts.slice(2).map(() => 0.6)]
  let positive = 0
  let negative = 0
  texts.forEach((value, index) => {
    if (!value) return
    const weight = weights[index] ?? 0.6
    positive += weight * countWeighted(value, POSITIVE_STRONG, POSITIVE)
    negative += weight * countWeighted(value, NEGATIVE_STRONG, NEGATIVE)
  })
  if (positive === 0 && negative === 0) return 0
  return Math.round(Math.tanh((positive - negative) / 4) * 1000) / 1000
}

export function sentimentLabel (score: number): '强烈利好' | '利好' | '中性' | '利空' | '强烈利空' {
  if (score >= 0.6) return '强烈利好'
  if (score >= 0.2) return '利好'
  if (score <= -0.6) return '强烈利空'
  if (score <= -0.2) return '利空'
  return '中性'
}

const TOPIC_TOP = ['央行', '国务院', '证监会', '美联储', '降准', '降息', '财政部', '发改委', '政治局', '两会', '关税', '制裁', '出口管制', '印花税', '退市新规', '平准基金']
const TOPIC_HIGH = ['中美', '贸易', '芯片', '半导体', '人工智能', '算力', '光模块', '数据中心', '新能源', '锂电池', '机器人', '军工', '券商', '房地产', '收储', '有色', '稀土', '黄金', '原油', '创新药', '集采', '并购重组']
const TOPIC_MID = ['业绩', '财报', '净利润', '营收', '中标', '签约', '订单', '增持', '回购', '减持', '分红', '涨停', '跌停']
const UNCONFIRMED = ['建议询问', '尚未回应', '不予置评', '暂无回应', '未予回应', '有待确认', '尚不清楚', '没有回应', '不作评论']
const ROUNDUP = ['涨停分析', '跌停分析', '午评', '收评', '复盘', '早报', '日报', '午间公告']

/**
 * 重要性 1-10：主题级别 + 权威来源 + 突发词 + 阅读量；未经证实的消息降级到 5，综述类最多 6。
 */
export function rateImportance (input: { title: string; content?: string; level?: string; readingCount?: number }): number {
  const text = `${input.title} ${input.content ?? ''}`
  let score = 3
  if (TOPIC_TOP.some(keyword => text.includes(keyword))) score += 3
  if (TOPIC_HIGH.some(keyword => text.includes(keyword))) score += 2
  if (TOPIC_MID.some(keyword => text.includes(keyword))) score += 1
  const unconfirmed = UNCONFIRMED.some(keyword => input.title.includes(keyword))
  if (!unconfirmed) score += input.level === 'A' ? 3 : input.level === 'B' ? 2 : 0
  if (input.title.startsWith('【')) score += 0.5
  const reading = input.readingCount ?? 0
  if (reading > 0) score += Math.min(1.5, (Math.log10(reading + 1) / Math.log10(100000)) * 1.5)
  if (['暴涨', '大跌', '突发', '重磅', '紧急', '刚刚', '历史首次'].some(keyword => input.title.includes(keyword))) score += 1
  let rounded = Math.max(1, Math.min(10, Math.round(score)))
  if (unconfirmed) rounded = Math.min(rounded, 5)
  if (ROUNDUP.some(keyword => input.title.includes(keyword))) rounded = Math.min(rounded, 6)
  return rounded
}

/** 关联板块：返回命中的板块名（去重、按关键词表顺序）。 */
export function sectorsOf (text: string): string[] {
  return Object.entries(SECTOR_KEYWORDS)
    .filter(([, keywords]) => keywords.some(keyword => text.includes(keyword)))
    .map(([sector]) => sector)
}
