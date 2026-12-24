/**
 * 增长方法：漏斗六环、钩子库、选题公式、短视频脚本类型、指标基准、
 * A/B 放量决策与几个纯函数计算器（ROI / BANT / 一周冲刺）。
 *
 * 思路熔炼自增长获客类技能包，不依赖任何第三方接口与 API Key：
 * 全部是本地可复现的规则与模板，模型只在面板端做可选润色。
 */
import type { HubModule } from './hub.ts'

export interface FunnelStage {
  key: string
  label: string
  benchmark: [number, number]
}

/** 漏斗六环与常见转化率基准区间（比例，不是百分比字符串）。 */
export const FUNNEL_STAGES: FunnelStage[] = [
  { key: 'impression', label: '曝光', benchmark: [1, 1] },
  { key: 'click', label: '点击', benchmark: [0.02, 0.08] },
  { key: 'engage', label: '互动', benchmark: [0.1, 0.35] },
  { key: 'follow', label: '关注', benchmark: [0.05, 0.2] },
  { key: 'inquiry', label: '私信/咨询', benchmark: [0.02, 0.1] },
  { key: 'deal', label: '成交', benchmark: [0.05, 0.3] },
]

export interface FunnelRow {
  key: string
  label: string
  count: number
  rate: number
  benchmark: [number, number]
  verdict: 'below' | 'in' | 'above' | 'n/a'
}

export interface FunnelResult {
  rows: FunnelRow[]
  weakest: FunnelRow | null
  overallRate: number
  advice: string
}

/** 计算漏斗：每环转化率 = 本环 / 上一环；第一环不计算比率。 */
export function computeFunnel (counts: Record<string, number>): FunnelResult {
  const rows: FunnelRow[] = FUNNEL_STAGES.map((stage, index) => {
    const count = Math.max(0, Number(counts[stage.key] ?? 0) || 0)
    const previous = index === 0 ? undefined : Math.max(0, Number(counts[FUNNEL_STAGES[index - 1]!.key] ?? 0) || 0)
    const rate = previous === undefined ? 1 : previous > 0 ? count / previous : 0
    const [min, max] = stage.benchmark
    const verdict: FunnelRow['verdict'] = index === 0 || previous === 0
      ? 'n/a'
      : rate < min ? 'below' : rate > max ? 'above' : 'in'
    return { key: stage.key, label: stage.label, count, rate, benchmark: stage.benchmark, verdict }
  })
  const comparable = rows.filter(row => row.verdict !== 'n/a')
  // 最弱环节：低于基准且比率相对基准下限差距最大的一环。
  const weakest = comparable
    .filter(row => row.verdict === 'below')
    .sort((a, b) => a.rate / a.benchmark[0] - b.rate / b.benchmark[0])[0] ?? null
  const first = rows[0]?.count ?? 0
  const last = rows[rows.length - 1]?.count ?? 0
  const advice = weakest
    ? `最弱环节是「${weakest.label}」（${(weakest.rate * 100).toFixed(1)}%，基准 ${(weakest.benchmark[0] * 100).toFixed(0)}%-${(weakest.benchmark[1] * 100).toFixed(0)}%）：优先优化这一环的内容与承接。`
    : '各环节都在基准区间内：保持节奏，扩大曝光来源即可。'
  return { rows, weakest, overallRate: first > 0 ? last / first : 0, advice }
}

// ---------------------------------------------------------------------------
// 钩子库：7 种钩子风格 × 若干条，供选题与脚本生成组合。
// ---------------------------------------------------------------------------

export const HOOK_STYLES = ['悬念', '痛点', '数字', '身份', '对比', '反常识', '结果前置'] as const
export type HookStyle = typeof HOOK_STYLES[number]

export interface Hook {
  style: HookStyle
  text: string
  bestFor: string
}

export const HOOKS: Hook[] = [
  { style: '悬念', text: '为什么同样做{行业}，他一个月就回本？', bestFor: '案例复盘' },
  { style: '悬念', text: '90% 的人做{主题}都踩过这个坑，你却还不知道', bestFor: '避坑' },
  { style: '悬念', text: '我花了 3 年才明白的{主题}真相', bestFor: '经验分享' },
  { style: '悬念', text: '这个{行业}潜规则，没人会主动告诉你', bestFor: '揭秘' },
  { style: '悬念', text: '客户只问了一句话，我就知道他会不会下单', bestFor: '销售技巧' },
  { style: '悬念', text: '{主题}做不好，问题可能根本不在你想的地方', bestFor: '诊断' },
  { style: '悬念', text: '同行都在偷偷用的{主题}方法，今天公开', bestFor: '方法论' },
  { style: '悬念', text: '为什么你的{主题}没人看？答案只有 4 个字', bestFor: '答疑' },
  { style: '悬念', text: '一条私信，让我多签了 3 个单', bestFor: '获客故事' },
  { style: '悬念', text: '{行业}里最赚钱的那批人，都在做什么？', bestFor: '行业观察' },
  { style: '悬念', text: '我把{主题}流程拆开给你看，第 3 步最关键', bestFor: '教程' },
  { style: '悬念', text: '不花一分钱，{主题}能不能做起来？我试了 30 天', bestFor: '实验挑战' },
  { style: '悬念', text: '被问爆的{主题}问题，一次讲清楚', bestFor: '合集' },
  { style: '悬念', text: '客户退单前，其实给过你 2 次信号', bestFor: '复盘' },
  { style: '悬念', text: '{主题}的新手和老手，差别就这一点', bestFor: '对比教学' },

  { style: '痛点', text: '{主题}又贵又慢？那是你没找对方法', bestFor: '工具推荐' },
  { style: '痛点', text: '每次{主题}都熬夜？这 3 个习惯救了我', bestFor: '效率' },
  { style: '痛点', text: '预算有限，还想做好{主题}？这样做', bestFor: '低成本方案' },
  { style: '痛点', text: '员工一走，客户就丢？你需要这套{主题}机制', bestFor: '企业服务' },
  { style: '痛点', text: '发了 100 条内容，0 咨询？问题在这', bestFor: '内容运营' },
  { style: '痛点', text: '线索不少，成交很少：中间缺了什么？', bestFor: '转化诊断' },
  { style: '痛点', text: '客户总说「再考虑考虑」，怎么破？', bestFor: '销售话术' },
  { style: '痛点', text: '同行报价比你低，客户为什么还选贵的那家？', bestFor: '价值主张' },
  { style: '痛点', text: '接单接到手软，利润却越来越薄？', bestFor: '经营诊断' },
  { style: '痛点', text: '老板最怕的不是没客户，而是客户质量差', bestFor: '线索质量' },
  { style: '痛点', text: '管理 5 个平台账号，快被消息淹没了？', bestFor: '矩阵运营' },
  { style: '痛点', text: '一到月底就写不出内容？先建素材库', bestFor: '内容生产' },
  { style: '痛点', text: '投了钱没效果，广告到底该怎么投？', bestFor: '投放' },
  { style: '痛点', text: '被差评支配的恐惧，每个商家都懂', bestFor: '口碑管理' },
  { style: '痛点', text: '{主题}最怕半途而废，这样坚持才不累', bestFor: '陪伴式内容' },

  { style: '数字', text: '3 个动作，让{主题}效率翻倍', bestFor: '干货清单' },
  { style: '数字', text: '7 天从 0 到 1：我的{主题}启动清单', bestFor: '入门' },
  { style: '数字', text: '5 个免费工具，替代 5 个付费软件', bestFor: '工具' },
  { style: '数字', text: '月签 20 单的销售，每天只做这 4 件事', bestFor: '销售习惯' },
  { style: '数字', text: '80% 的利润，来自 20% 的客户：怎么找？', bestFor: '客户分层' },
  { style: '数字', text: '一条爆款背后，至少改了 10 版', bestFor: '幕后' },
  { style: '数字', text: '把{主题}成本压缩 30%，我们做了这 6 件事', bestFor: '降本' },
  { style: '数字', text: '客户跟进 3 次定律：第 3 次回复率最高', bestFor: '跟进' },
  { style: '数字', text: '30 天实测：{主题}到底值不值得做', bestFor: '实验' },
  { style: '数字', text: '2 分钟看懂{主题}全流程', bestFor: '速讲' },
  { style: '数字', text: '从 0 粉到 1 万粉，我只总结了 9 句话', bestFor: '总结' },
  { style: '数字', text: '100 个客户访谈后，我发现 3 个共同点', bestFor: '调研' },
  { style: '数字', text: '每天 15 分钟，把{主题}做好', bestFor: '轻量方法' },
  { style: '数字', text: '报价单改 1 处，成交率提高 40%', bestFor: '报价' },
  { style: '数字', text: '4 个信号，说明客户真的想买', bestFor: '判断意向' },

  { style: '身份', text: '做{行业} 10 年，我最想对新手说这一句', bestFor: '经验' },
  { style: '身份', text: '作为老板，我为什么不再招「听话的人」', bestFor: '管理' },
  { style: '身份', text: '我是{职业}，这个问题我每天被问 10 次', bestFor: '答疑' },
  { style: '身份', text: '如果回到创业第一年，我一定先做这一件事', bestFor: '创业故事' },
  { style: '身份', text: '一个老客户的第 8 次复购，让我明白了…', bestFor: '客户关系' },
  { style: '身份', text: '新手老板 vs 老手老板，差在面试这 1 问', bestFor: '招聘' },
  { style: '身份', text: '我是你的同行，说句得罪人的实话', bestFor: '行业观察' },
  { style: '身份', text: '做了 300 个案子，我总结了这套{主题}流程', bestFor: '专业背书' },
  { style: '身份', text: '不是专家，只是一个踩过所有坑的普通人', bestFor: '真诚人设' },
  { style: '身份', text: '运营和销售吵架，老板该站谁？', bestFor: '管理讨论' },
  { style: '身份', text: '客户问我最多的问题，今天统一回答', bestFor: 'FAQ' },
  { style: '身份', text: '开店 3 年，盈亏平衡点是这样算出来的', bestFor: '经营分享' },
  { style: '身份', text: '我劝退过 5 个客户，他们后来都感谢我', bestFor: '信任' },
  { style: '身份', text: '作为一个数据控，我看{行业}只看 3 张表', bestFor: '数据' },
  { style: '身份', text: '别人家的实习生，为什么进步这么快？', bestFor: '成长' },

  { style: '对比', text: '同样预算：做广告 vs 做内容，3 个月后差距惊人', bestFor: '渠道对比' },
  { style: '对比', text: '低价单 vs 高价单：我们算了一笔账', bestFor: '定价' },
  { style: '对比', text: '装修前 vs 装修后，这面墙省了 2 万', bestFor: '前后对比' },
  { style: '对比', text: '人工客服 vs AI 客服，谁更能留住客户？', bestFor: '工具对比' },
  { style: '对比', text: '把 2 家的方案并排看，客户默默选了贵的', bestFor: '方案呈现' },
  { style: '对比', text: '自建团队 vs 外包：什么时候该选哪个？', bestFor: '决策' },
  { style: '对比', text: '同一条内容，改了标题后播放涨了 10 倍', bestFor: '标题' },
  { style: '对比', text: '有数据的人 vs 凭感觉的人，做决策的差别', bestFor: '数据价值' },
  { style: '对比', text: '平台 A 和平台 B，同类内容差多少？', bestFor: '平台选择' },
  { style: '对比', text: '跟错客户 vs 跟对客户，一年后差一辆车', bestFor: '客户选择' },
  { style: '对比', text: '手动 2 小时 vs 自动 5 分钟：这笔账要算', bestFor: '自动化' },
  { style: '对比', text: '你想当「有用的供应商」还是「离不开的伙伴」？', bestFor: '定位' },
  { style: '对比', text: '签单前热情 vs 签单后消失：口碑是怎么毁的', bestFor: '服务' },
  { style: '对比', text: '懂业务的设计 vs 只会好看的设计', bestFor: '设计' },
  { style: '对比', text: '一次性爆款 vs 稳定基本盘，你要哪个？', bestFor: '增长策略' },

  { style: '反常识', text: '越降价越没人买，这是真的', bestFor: '定价' },
  { style: '反常识', text: '停止追热点后，我的数据反而更好了', bestFor: '内容策略' },
  { style: '反常识', text: '客户不是要便宜，是要「占便宜」', bestFor: '营销心理' },
  { style: '反常识', text: '不建议你马上做私域', bestFor: '节奏' },
  { style: '反常识', text: '做得越多死得越快：小团队要少做', bestFor: '聚焦' },
  { style: '反常识', text: '为什么我劝你先涨价的客户，反而更满意？', bestFor: '定价' },
  { style: '反常识', text: 'AI 不会淘汰你，但会用 AI 的同行会', bestFor: 'AI 主题' },
  { style: '反常识', text: '拒绝大单，是我今年最对的决定', bestFor: '战略' },
  { style: '反常识', text: '不发广告的品牌，为什么卖得更贵？', bestFor: '品牌' },
  { style: '反常识', text: '勤快跟进可能是错的：先看这 3 个信号', bestFor: '跟进' },
  { style: '反常识', text: '好内容不等于好生意', bestFor: '内容与转化' },
  { style: '反常识', text: '你的客户其实不关心你的产品', bestFor: '价值主张' },
  { style: '反常识', text: '别急着招人：流程没理清，人越多越乱', bestFor: '管理' },
  { style: '反常识', text: '{主题}不是越努力越好，而是越准越好', bestFor: '方法论' },
  { style: '反常识', text: '我把客服电话撤了，投诉率反而降了', bestFor: '服务设计' },

  { style: '结果前置', text: '3 个月，从 0 到月入 5 万：我们做对了什么', bestFor: '案例' },
  { style: '结果前置', text: '帮客户省下 40 万，靠的只是一张表', bestFor: '成果' },
  { style: '结果前置', text: '这个模板让我的提案通过率翻倍', bestFor: '模板' },
  { style: '结果前置', text: '用 1 周把询盘回复率从 10% 提到 35%', bestFor: '优化' },
  { style: '结果前置', text: '改了 1 句话，退货率降低一半', bestFor: '文案' },
  { style: '结果前置', text: '一个公式，让我少开了 20 次无效会议', bestFor: '效率' },
  { style: '结果前置', text: '这 3 个表格，让老板一眼看懂业绩', bestFor: '报表' },
  { style: '结果前置', text: '上线 2 周，老客户复购率 +18%', bestFor: '复购' },
  { style: '结果前置', text: '一条视频带来 60 个咨询，我只做了一件事', bestFor: '获客' },
  { style: '结果前置', text: '把报价单换成方案书，客单价提升 60%', bestFor: '方案' },
  { style: '结果前置', text: '去掉 3 个流程节点，交付周期缩短 40%', bestFor: '流程' },
  { style: '结果前置', text: '用客户自己的数据做提案，当场签单', bestFor: '提案' },
  { style: '结果前置', text: '从每天加班到准点下班：自动化了 5 个环节', bestFor: '自动化' },
  { style: '结果前置', text: '1 个月清掉 12 万库存，靠这套话术', bestFor: '清库存' },
  { style: '结果前置', text: '把差评客户变成转介绍冠军', bestFor: '挽回' },
]

/** 钩子模板填充：{主题}、{行业}、{职业} 换成用户输入的词。 */
export function fillHook (hook: Hook, vars: { topic?: string; industry?: string; role?: string }): string {
  return hook.text
    .replace(/\{主题\}/g, vars.topic?.trim() || '这件事')
    .replace(/\{行业\}/g, vars.industry?.trim() || '行业')
    .replace(/\{职业\}/g, vars.role?.trim() || '从业者')
}

/** 9 个选题公式：每个公式是一个结构，不是具体标题。 */
export const TOPIC_FORMULAS: Array<{ key: string; template: string; example: string }> = [
  { key: '问题+方法+结果', template: '{目标人群}总是{问题}？用{方法}，{结果}', example: '门店老板总是没客流？用探店短视频，一周多 30 个到店' },
  { key: '数字+清单', template: '{N} 个{主题}技巧，第 {K} 个最关键', example: '5 个报价技巧，第 3 个最关键' },
  { key: '对比+结论', template: '{A} vs {B}：{结论}', example: '低价单 vs 高价单：我们算了一笔账' },
  { key: '身份+经验', template: '做{行业} {年数} 年，我最想说的 {N} 句话', example: '做装修 10 年，我最想说的 3 句话' },
  { key: '反常识+解释', template: '别再{常见做法}了：{真正原因}', example: '别再疯狂发广告了：客户其实在等你回答一个问题' },
  { key: '场景+方案', template: '{具体场景}怎么办？这套{方案}直接抄', example: '客户说贵怎么办？这套 3 句话直接抄' },
  { key: '案例+拆解', template: '一个{客户类型}的{案例}：我们做了什么、结果如何', example: '一个制造业客户的年会视频：我们做了什么、播放如何' },
  { key: '热点+专业视角', template: '{热点}背后：{行业}人应该看到的{角度}', example: 'AI 爆火背后：内容人应该看到的 3 个机会' },
  { key: '清单+避坑', template: '做{主题}前，先避开这 {N} 个坑', example: '做小红书前，先避开这 4 个坑' },
]

/** 6 类短视频脚本：每类有固定节拍（按顺序）。 */
export const SCRIPT_TYPES: Array<{ key: string; label: string; beats: string[] }> = [
  { key: '口播', label: '口播', beats: ['钩子（前 3 秒）', '立论', '3 个要点', '案例/数据', '行动号召'] },
  { key: '剧情', label: '剧情', beats: ['冲突开局', '误会/反转铺垫', '高潮反转', '解法植入', '结尾回扣'] },
  { key: '测评', label: '测评', beats: ['痛点提问', '参赛选手亮相', '统一测试条件', '逐项对比', '胜出结论'] },
  { key: '教程', label: '教程', beats: ['成果前置', '所需材料', '分步演示', '常见错误', '收尾检查清单'] },
  { key: '案例复盘', label: '案例复盘', beats: ['结果数字', '背景与难点', '关键动作', '踩过的坑', '可复用结论'] },
  { key: '清单', label: '清单', beats: ['一句总起', '逐条讲解（带例子）', '优先级建议', '总结卡点'] },
]

/** 常见指标基准：按平台中性值，仅作对照。 */
export const METRIC_BENCHMARKS: Array<{ key: string; label: string; unit: string; good: number; notes: string }> = [
  { key: 'views', label: '播放量', unit: '次', good: 1000, notes: '新号单条过千即可继续迭代' },
  { key: 'completion', label: '完播率', unit: '%', good: 30, notes: '短视频 15-60 秒，超过 30% 算合格' },
  { key: 'likeRate', label: '点赞率', unit: '%', good: 3, notes: '点赞/播放' },
  { key: 'commentRate', label: '评论率', unit: '%', good: 0.5, notes: '评论/播放' },
  { key: 'followRate', label: '关注率', unit: '%', good: 1, notes: '新增关注/播放' },
  { key: 'inquiryRate', label: '咨询率', unit: '%', good: 0.5, notes: '私信咨询/播放' },
  { key: 'dealRate', label: '成交率', unit: '%', good: 10, notes: '成交/有效咨询' },
]

export interface AbInput {
  a: { views: number; conversions: number }
  b: { views: number; conversions: number }
  minSample: number
}

/** A/B 决策：样本不足判为不确定；否则按转化率差值判定，并给出两边各自需要的样本量。 */
export function decideAb (input: AbInput): { decision: 'keep-A' | 'keep-B' | 'inconclusive'; reason: string; rateA: number; rateB: number; needed: number } {
  const { a, b, minSample } = input
  const rateA = a.views > 0 ? a.conversions / a.views : 0
  const rateB = b.views > 0 ? b.conversions / b.views : 0
  const best = Math.max(rateA, rateB)
  // 估算每组所需样本：以 20% 相对差异、基线取两组的较高转化率粗算，基线越低需要的样本越多。
  const baseline = Math.max(best, 0.01)
  const needed = Math.ceil(16 * baseline * (1 - baseline) / (baseline * 0.2) ** 2)
  const short = a.views < Math.max(minSample, needed) || b.views < Math.max(minSample, needed)
  const diff = Math.abs(rateA - rateB)
  if (short || diff < baseline * 0.05) {
    return { decision: 'inconclusive', reason: `样本或差异不足（A ${(rateA * 100).toFixed(1)}% / B ${(rateB * 100).toFixed(1)}%）：继续跑量，每组至少 ${Math.max(minSample, needed)} 播放量。`, rateA, rateB, needed }
  }
  return rateA > rateB
    ? { decision: 'keep-A', reason: `A 转化率 ${(rateA * 100).toFixed(1)}% 明显高于 B ${(rateB * 100).toFixed(1)}%，保留 A。`, rateA, rateB, needed }
    : { decision: 'keep-B', reason: `B 转化率 ${(rateB * 100).toFixed(1)}% 明显高于 A ${(rateA * 100).toFixed(1)}%，保留 B。`, rateA, rateB, needed }
}

/** ROI：零投入时只报告毛利，不算比率。 */
export function computeRoi (spend: number, revenue: number): { profit: number; roi: number | null; advice: string } {
  const s = Math.max(0, Number(spend) || 0)
  const r = Math.max(0, Number(revenue) || 0)
  const profit = r - s
  if (s === 0) return { profit, roi: null, advice: profit > 0 ? `无投入即产生毛利 ${profit}：可持续，但注意流量来源的稳定性。` : '尚无投入也没有收入：先跑一个小规模投放。' }
  const roi = profit / s
  return {
    profit, roi,
    advice: roi >= 0.5 ? '投入产出健康：可以逐步放量。' : roi >= 0 ? '刚过盈亏平衡：先优化转化再放量。' : '亏损：先停下来检查落地页与人群定向。',
  }
}

/** BANT 资格评分：每项 0-25。 */
export function computeBant (answers: { budget?: boolean | number; authority?: boolean | number; need?: boolean | number; timeline?: boolean | number }): { score: number; grade: 'HOT' | 'WARM' | 'COLD'; missing: string[] } {
  const part = (value: boolean | number | undefined): number => typeof value === 'number' ? Math.max(0, Math.min(25, value)) : value ? 25 : 0
  const budget = part(answers.budget)
  const authority = part(answers.authority)
  const need = part(answers.need)
  const timeline = part(answers.timeline)
  const score = budget + authority + need + timeline
  const missing = [
    budget === 0 ? '预算' : '', authority === 0 ? '决策权' : '', need === 0 ? '需求' : '', timeline === 0 ? '时间线' : '',
  ].filter(Boolean)
  return { score, grade: score >= 75 ? 'HOT' : score >= 40 ? 'WARM' : 'COLD', missing }
}

/** 一周冲刺：按漏斗最弱环节排每天的任务。 */
export function sprintPlan (weakest: string | null, goal: string): Array<{ day: number; task: string }> {
  const focus = weakest || '内容选题'
  const target = goal.trim() || '提升咨询量'
  return [
    { day: 1, task: `复盘上周数据，确定目标：${target}` },
    { day: 2, task: `针对「${focus}」收集 10 个同行案例` },
    { day: 3, task: `产出 3 条针对「${focus}」的内容` },
    { day: 4, task: '发布 + 记录 24 小时数据（播放/互动/咨询）' },
    { day: 5, task: '私信跟进所有咨询，记录回复与异议' },
    { day: 6, task: 'A/B 测试：同一内容两个钩子' },
    { day: 7, task: '周复盘：对比基准，决定下周保留哪条打法' },
  ]
}

export function createGrowthPlaybookModule (): HubModule {
  return {
    name: 'growth-playbook',
    actions: ['growth-playbook'],
    read: (_deps, action) => {
      if (action !== 'growth-playbook/meta') throw new Error('接口不存在')
      const byStyle = HOOK_STYLES.map(style => ({ style, count: HOOKS.filter(hook => hook.style === style).length }))
      return {
        hooks: HOOKS.length, byStyle, formulas: TOPIC_FORMULAS, scriptTypes: SCRIPT_TYPES,
        benchmarks: METRIC_BENCHMARKS, funnel: FUNNEL_STAGES.map(stage => ({ key: stage.key, label: stage.label, benchmark: stage.benchmark })),
      }
    },
    write: (_deps, action, body) => {
      if (action === 'growth-playbook/funnel') return computeFunnel(body.counts as Record<string, number> ?? {})
      if (action === 'growth-playbook/ab') {
        return decideAb({
          a: { views: Number((body.a as { views?: number })?.views || 0), conversions: Number((body.a as { conversions?: number })?.conversions || 0) },
          b: { views: Number((body.b as { views?: number })?.views || 0), conversions: Number((body.b as { conversions?: number })?.conversions || 0) },
          minSample: Math.max(1, Number(body.minSample || 500)),
        })
      }
      if (action === 'growth-playbook/roi') return computeRoi(Number(body.spend || 0), Number(body.revenue || 0))
      if (action === 'growth-playbook/bant') return computeBant(body.answers as Record<string, boolean | number> ?? {})
      throw new Error('接口不存在')
    },
  }
}
