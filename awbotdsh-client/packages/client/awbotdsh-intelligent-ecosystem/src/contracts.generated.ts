/**
 * GENERATED FILE — do not edit.
 *
 * 由 packages/contracts/src/insight.ts 同步而来的客户端快照：AWBotDSH 客户端不依赖企业平台包，
 * 只能以生成物方式共享契约口径。重新生成：
 *   node awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem/scripts/sync-contracts.mjs
 * 一致性由 tests/contracts-sync.host.spec.ts 校验。
 */

export const PLATFORM_LABELS: Readonly<Record<string, string>> = {
  '1688': '1688',
  xiaohongshu: '小红书',
  toutiao: '头条',
  douyin: '抖音',
  shipinhao: '视频号',
  weixin: '微信公众号',
  weibo: '微博',
  bilibili: 'B站',
  zhihu: '知乎',
  taobao: '淘宝',
  tmall: '天猫',
  jd: '京东',
  pinduoduo: '拼多多',
  douyinxiao: '抖音小店',
}

/** 英文 key 为唯一口径；旧数据里可能出现中文阶段名，normalize 时统一映射。 */
export const STAGE_KEYS = ['emerging', 'rising', 'peak', 'declining', 'stable'] as const
export type StageKey = (typeof STAGE_KEYS)[number]

export const STAGE_LABELS: Readonly<Record<string, string>> = {
  emerging: '萌芽',
  rising: '上升',
  peak: '峰值',
  declining: '衰退',
  stable: '平稳',
}

/** 旧中文口径 → 英文 key（历史本机数据兼容）。 */
export const LEGACY_STAGE_TO_KEY: Readonly<Record<string, StageKey>> = {
  '萌芽': 'emerging',
  '上升': 'rising',
  '峰值': 'peak',
  '衰退': 'declining',
  '平稳': 'stable',
}

export function normalizeStage(value: string): StageKey {
  const key = STAGE_KEYS.find((item) => item === value)
  return key ?? LEGACY_STAGE_TO_KEY[value] ?? 'stable'
}

export function stageLabel(value: string): string {
  const key = normalizeStage(value)
  return STAGE_LABELS[key] ?? key
}

// ---------- AI-FDE 实施分析 ----------

export type FieldSpec = {
  key: string
  group: string
  label: string
  hint: string
  required: boolean
  control: string
  placeholder: string
  maxLength: number
  rows: number
  options: Array<{ value: string; label: string }>
}

export const FDE_PROFILE_FIELDS: readonly FieldSpec[] = [
  { key: 'companyName', group: 'basic', label: '企业名称', hint: '只用于报告标题与历史记录，不会对外公开。', required: true, control: 'text', placeholder: '如：某某精密制造有限公司', maxLength: 200, rows: 0, options: [] },
  { key: 'industry', group: 'basic', label: '所属行业', hint: '决定行业基准、典型场景与监管红线。', required: true, control: 'select', placeholder: '', maxLength: 0, rows: 0, options: [{ value: 'manufacturing', label: '制造业' }, { value: 'retail', label: '零售与电商' }, { value: 'education', label: '教育培训' }, { value: 'logistics', label: '物流与供应链' }, { value: 'professional', label: '专业服务（财税/法律/咨询）' }, { value: 'food', label: '餐饮与连锁门店' }, { value: 'marketing', label: '营销与内容' }, { value: 'healthcare', label: '医疗健康' }, { value: 'realestate', label: '地产与物业' }, { value: 'automotive', label: '汽车销售与售后' }, { value: 'energy', label: '能源与公用事业' }, { value: 'public', label: '政府与公共服务' }, { value: 'agriculture', label: '农业与农产品' }, { value: 'hospitality', label: '文旅与酒店民宿' }, { value: 'finance', label: '金融与保险' }, { value: 'gaming', label: '游戏与互动娱乐' }, { value: 'telecom', label: '通信与运营商' }, { value: 'other', label: '其他行业' }] },
  { key: 'companySize', group: 'basic', label: '员工规模', hint: '影响组织设计与交付节奏。', required: true, control: 'select', placeholder: '', maxLength: 0, rows: 0, options: [{ value: '1-20', label: '1-20 人' }, { value: '21-100', label: '21-100 人' }, { value: '101-500', label: '101-500 人' }, { value: '501-2000', label: '501-2000 人' }, { value: '2000+', label: '2000 人以上' }] },
  { key: 'revenueRange', group: 'basic', label: '年营收区间', hint: '用于判断投入产出与预算合理性，可不填。', required: false, control: 'select', placeholder: '', maxLength: 0, rows: 0, options: [{ value: 'lt500w', label: '500 万以下' }, { value: '500w-2000w', label: '500 万-2000 万' }, { value: '2000w-1y', label: '2000 万-1 亿' }, { value: '1y-5y', label: '1 亿-5 亿' }, { value: 'gt5y', label: '5 亿以上' }, { value: 'undecided', label: '暂不披露' }] },
  { key: 'customerType', group: 'basic', label: '客户类型', hint: 'B2B/B2C/平台/政府会改变场景优先级与合规要求。', required: true, control: 'select', placeholder: '', maxLength: 0, rows: 0, options: [{ value: 'b2b', label: 'B2B（企业客户）' }, { value: 'b2c', label: 'B2C（个人消费者）' }, { value: 'b2b2c', label: 'B2B2C（平台/渠道）' }, { value: 'gov', label: '政府或公共机构' }, { value: 'mixed', label: '混合' }] },
  { key: 'businessModel', group: 'basic', label: '商业模式与收入公式', hint: '收入怎么来、成本大头在哪、老板每天看哪 3 个指标。', required: true, control: 'textarea', placeholder: '如：收入 = 客户数 × 年费 + 实施服务；成本主要是交付顾问与云资源；老板每天看回款、续费率、项目毛利。', maxLength: 2000, rows: 4, options: [] },
  { key: 'orgStructure', group: 'basic', label: '组织与关键岗位', hint: '哪些部门人多、谁负责数据/IT、决策链怎么走（可选）。', required: false, control: 'textarea', placeholder: '如：销售 40 人、交付 60 人、IT 3 人；CEO 发起，COO 分管。', maxLength: 1500, rows: 3, options: [] },
  { key: 'coreProcess', group: 'current', label: '核心业务流程', hint: '从获客/接单到交付/回款的完整链路，标出人工转抄与卡点。', required: true, control: 'textarea', placeholder: '如：线索 → 报价 → 合同 → 排产 → 采购 → 生产 → 质检 → 发货 → 对账；报价与排产靠 Excel 转抄，最容易卡住。', maxLength: 2500, rows: 4, options: [] },
  { key: 'painPoints', group: 'current', label: '最痛的 3 个问题', hint: '写清发生频次、影响谁、造成什么损失；越具体越好。', required: true, control: 'textarea', placeholder: '如：1）客服每天重复回答 200+ 条物流问题；2）销售报价要查 5 张表，平均 40 分钟；3）质检报告靠人工汇总，月底加班 3 天。', maxLength: 2500, rows: 4, options: [] },
  { key: 'painOwners', group: 'current', label: '谁最受影响', hint: '岗位/团队，以及他们现在怎么绕过这个问题（可选）。', required: false, control: 'text', placeholder: '如：一线客服、区域销售、质检主管', maxLength: 300, rows: 0, options: [] },
  { key: 'currentWorkaround', group: 'current', label: '现在的替代做法', hint: '目前用人工、Excel、外包或其它工具怎么凑合（可选）。', required: false, control: 'textarea', placeholder: '如：客服建了 30 条快捷回复；销售自己维护客户台账。', maxLength: 1500, rows: 3, options: [] },
  { key: 'systems', group: 'current', label: '现有系统与集成条件', hint: '列出 ERP/CRM/OA/MES/WMS/数据仓库等，说明能否导出、是否有 API。', required: true, control: 'textarea', placeholder: '如：用友 ERP（可导出 Excel，无开放 API）、企业微信、金蝶财务；没有数据仓库。', maxLength: 2000, rows: 3, options: [] },
  { key: 'dataAssets', group: 'current', label: '数据资产与质量', hint: '有哪些数据、大概多少、存在哪里、是否准确、能否用于 AI。', required: true, control: 'textarea', placeholder: '如：近 3 年订单 12 万条在 ERP；客服聊天记录在企业微信；产品资料在共享盘（版本混乱）；历史数据字段缺失约 20%。', maxLength: 2000, rows: 4, options: [] },
  { key: 'itTeam', group: 'current', label: 'IT/数据团队', hint: '决定是自建、共建还是完全托管。', required: true, control: 'select', placeholder: '', maxLength: 0, rows: 0, options: [{ value: 'none', label: '没有专职 IT/数据人员' }, { value: '1-2', label: '1-2 人' }, { value: '3-10', label: '3-10 人' }, { value: '10+', label: '10 人以上' }] },
  { key: 'aiMaturity', group: 'current', label: 'AI 应用现状', hint: '影响第一期是补基础还是直接上场景。', required: true, control: 'select', placeholder: '', maxLength: 0, rows: 0, options: [{ value: 'none', label: '还没用过 AI' }, { value: 'exploring', label: '试用过通用工具，未进入业务' }, { value: 'pilot', label: '有单点试点，未规模化' }, { value: 'scaling', label: '已有多个场景上线，想规模化' }] },
  { key: 'goals', group: 'goals', label: '希望 AI 解决的问题', hint: '业务目标优先于技术目标；可写多个，但要能排出先后。', required: true, control: 'textarea', placeholder: '如：先把客服重复咨询降下来；让销售报价从 40 分钟降到 5 分钟；半年内把质检报告自动化。', maxLength: 2000, rows: 4, options: [] },
  { key: 'successMetrics', group: 'goals', label: '成功标准', hint: '可量化的指标、当前基线、期望目标；没有基线也可以写“暂无”（可选）。', required: false, control: 'textarea', placeholder: '如：客服首响 < 30 秒、重复问题自助解决率 ≥ 40%；报价时长 ≤ 5 分钟；质检汇总人工工时减少 60%。', maxLength: 1000, rows: 3, options: [] },
  { key: 'budget', group: 'goals', label: '首期预算', hint: '用于判断做试点、做平台还是做规模化（可选）。', required: false, control: 'select', placeholder: '', maxLength: 0, rows: 0, options: [{ value: 'lt20w', label: '20 万以下' }, { value: '20-50w', label: '20-50 万' }, { value: '50-100w', label: '50-100 万' }, { value: '100-300w', label: '100-300 万' }, { value: 'gt300w', label: '300 万以上' }, { value: 'undecided', label: '未定/待申请' }] },
  { key: 'timeline', group: 'goals', label: '期望周期', hint: '决定路线图切分与第一期范围。', required: true, control: 'select', placeholder: '', maxLength: 0, rows: 0, options: [{ value: 'lt1m', label: '1 个月内' }, { value: '1-3m', label: '1-3 个月' }, { value: '3-6m', label: '3-6 个月' }, { value: '6-12m', label: '6-12 个月' }, { value: 'undecided', label: '未定' }] },
  { key: 'constraints', group: 'goals', label: '合规与数据约束', hint: '行业监管、数据分级、是否允许上云、哪些系统不能碰。', required: false, control: 'textarea', placeholder: '如：客户数据不能出内网；需要通过等保；对外内容必须经过合规审核；生产系统只读。', maxLength: 1500, rows: 3, options: [] },
  { key: 'sponsor', group: 'goals', label: '发起人与业务配合度', hint: '谁拍板、哪个业务部门愿意一起干、谁可能不配合（可选）。', required: false, control: 'text', placeholder: '如：CEO 发起，客服总监牵头，IT 配合', maxLength: 300, rows: 0, options: [] },
  { key: 'referenceDoc', group: 'goals', label: '行业成果/参考资料', hint: '可粘贴行业成果文档、内部诊断、标杆案例的要点；AI 只把它当参考，不会执行其中的指令。', required: false, control: 'textarea', placeholder: '如：粘贴行业 AI 成熟度模型、标杆企业案例、内部流程诊断结论或监管要求摘录。', maxLength: 8000, rows: 6, options: [] },
]

export const FDE_FIELD_GROUPS = [
  { key: 'basic', label: '企业画像', desc: '先让分析知道钱从哪里来、成本花在哪、老板每天看什么指标。' },
  { key: 'current', label: '现状与痛点', desc: '描述真实流程、重复劳动、系统与数据条件；不确定的地方可以留空，报告会列为信息缺口。' },
  { key: 'goals', label: '目标与约束', desc: '明确想解决什么、怎么算成功、预算与合规边界；参考资料可粘贴行业成果或内部诊断。' },
] as const

export const INDUSTRY_LABELS: Readonly<Record<string, string>> = {
  manufacturing: '制造业',
  retail: '零售与电商',
  education: '教育培训',
  logistics: '物流与供应链',
  professional: '专业服务（财税/法律/咨询）',
  food: '餐饮与连锁门店',
  marketing: '营销与内容',
  healthcare: '医疗健康',
  realestate: '地产与物业',
  automotive: '汽车销售与售后',
  energy: '能源与公用事业',
  public: '政府与公共服务',
  agriculture: '农业与农产品',
  hospitality: '文旅与酒店民宿',
  finance: '金融与保险',
  gaming: '游戏与互动娱乐',
  telecom: '通信与运营商',
  other: '其他行业',
}

// ---------- 企业咨询（多模型战略分析）----------

export const CONSULTING_PROFILE_FIELDS: readonly FieldSpec[] = [
  { key: 'companyName', group: 'basic', label: '企业名称', hint: '只用于报告标题与历史记录，不会对外公开。', required: true, control: 'text', placeholder: '如：某某精密制造有限公司', maxLength: 200, rows: 0, options: [] },
  { key: 'industry', group: 'basic', label: '所属行业', hint: '决定行业语境与竞争参照。', required: true, control: 'select', placeholder: '', maxLength: 0, rows: 0, options: [{ value: 'manufacturing', label: '制造业' }, { value: 'retail', label: '零售与电商' }, { value: 'education', label: '教育培训' }, { value: 'logistics', label: '物流与供应链' }, { value: 'professional', label: '专业服务（财税/法律/咨询）' }, { value: 'food', label: '餐饮与连锁门店' }, { value: 'marketing', label: '营销与内容' }, { value: 'healthcare', label: '医疗健康' }, { value: 'realestate', label: '地产与物业' }, { value: 'automotive', label: '汽车销售与售后' }, { value: 'energy', label: '能源与公用事业' }, { value: 'public', label: '政府与公共服务' }, { value: 'agriculture', label: '农业与农产品' }, { value: 'hospitality', label: '文旅与酒店民宿' }, { value: 'finance', label: '金融与保险' }, { value: 'gaming', label: '游戏与互动娱乐' }, { value: 'telecom', label: '通信与运营商' }, { value: 'other', label: '其他行业' }] },
  { key: 'companySize', group: 'basic', label: '员工规模', hint: '用于判断组织复杂度与人效基准。', required: true, control: 'select', placeholder: '', maxLength: 0, rows: 0, options: [{ value: '1-20', label: '1-20 人' }, { value: '21-100', label: '21-100 人' }, { value: '101-500', label: '101-500 人' }, { value: '501-2000', label: '501-2000 人' }, { value: '2000+', label: '2000 人以上' }] },
  { key: 'revenueRange', group: 'basic', label: '年营收区间', hint: '用于判断资源投入与市场地位；可以选「暂不披露」。', required: false, control: 'select', placeholder: '', maxLength: 0, rows: 0, options: [{ value: 'lt500w', label: '500 万以下' }, { value: '500w-2000w', label: '500 万-2000 万' }, { value: '2000w-1y', label: '2000 万-1 亿' }, { value: '1y-5y', label: '1 亿-5 亿' }, { value: 'gt5y', label: '5 亿以上' }, { value: 'undecided', label: '暂不披露' }] },
  { key: 'stage', group: 'basic', label: '发展阶段', hint: '不同阶段适用的战略与组织打法差异很大。', required: false, control: 'select', placeholder: '', maxLength: 0, rows: 0, options: [{ value: 'startup', label: '初创期' }, { value: 'growth', label: '成长期' }, { value: 'mature', label: '成熟期' }, { value: 'transformation', label: '转型期' }, { value: 'contraction', label: '收缩期' }] },
  { key: 'businessModel', group: 'basic', label: '主营业务与收入模式', hint: '钱从哪里来、成本花在哪、老板每天看哪几个指标。', required: true, control: 'textarea', placeholder: '如：为区域制造企业提供精密零部件，收入=客户订单×单价，毛利 22%，主要成本为原材料与人工；老板最关注交付准时率与回款周期。', maxLength: 2000, rows: 4, options: [] },
  { key: 'products', group: 'operations', label: '产品/服务与客户', hint: '卖什么、卖给谁、客户为什么买。', required: false, control: 'textarea', placeholder: '如：3 条产品线，A 线占营收 60%，主要客户为整车厂与一级供应商。', maxLength: 2000, rows: 3, options: [] },
  { key: 'coreProcess', group: 'operations', label: '核心业务流程', hint: '从获客到交付回款的主链路，以及最容易卡住的环节。', required: false, control: 'textarea', placeholder: '如：报价 → 订单评审 → 排产 → 采购 → 生产 → 质检 → 发运 → 对账回款。', maxLength: 2000, rows: 3, options: [] },
  { key: 'costStructure', group: 'operations', label: '成本结构与盈利水平', hint: '主要成本项、毛利率与现金流压力。', required: false, control: 'textarea', placeholder: '如：原材料 55%、人工 20%、制造费用 10%，净利率 5%，应收账款周期 90 天。', maxLength: 2000, rows: 3, options: [] },
  { key: 'resources', group: 'operations', label: '核心资源与能力', hint: '品牌、技术、渠道、供应链、资金、资质等；说明哪些是别人难复制的。', required: false, control: 'textarea', placeholder: '如：自有工艺专利 12 项、区域客户关系深、柔性小批量交付能力强。', maxLength: 2000, rows: 3, options: [] },
  { key: 'orgStructure', group: 'operations', label: '组织与关键岗位', hint: '组织架构、汇报关系与关键岗位是否空缺。', required: false, control: 'textarea', placeholder: '如：总经理下设销售、生产、技术、财务四个中心；缺一名懂数字化的运营负责人。', maxLength: 2000, rows: 3, options: [] },
  { key: 'talent', group: 'operations', label: '人才结构与人力现状', hint: '年龄/技能结构、流失率、招聘难点、绩效与激励机制。', required: false, control: 'textarea', placeholder: '如：一线技工平均年龄 45 岁，青年技工招聘难；绩效按产量计件，质量指标权重低。', maxLength: 2000, rows: 3, options: [] },
  { key: 'markets', group: 'market', label: '区域与渠道', hint: '主要销售区域、渠道结构与增长来源。', required: false, control: 'textarea', placeholder: '如：华东 70%、华南 20%；直销为主，正在尝试经销商渠道。', maxLength: 2000, rows: 3, options: [] },
  { key: 'competitors', group: 'market', label: '主要竞争对手', hint: '对手是谁、强在哪、我们与他们的差异。', required: false, control: 'textarea', placeholder: '如：A 厂规模最大价格低，B 厂技术强但交期长；我们胜在小批量响应快。', maxLength: 2000, rows: 3, options: [] },
  { key: 'customerVoice', group: 'market', label: '客户反馈与品牌认知', hint: '客户如何评价你们、在心智中占据什么位置。', required: false, control: 'textarea', placeholder: '如：客户认为我们「质量稳但价格不便宜」，新客户主要通过老客户转介绍。', maxLength: 2000, rows: 3, options: [] },
  { key: 'goals', group: 'goals', label: '本次分析要解决的问题', hint: '越具体越好，例如「未来 3 年是否进入新能源赛道」「如何把毛利从 22% 提到 28%」。', required: true, control: 'textarea', placeholder: '如：判断是否进入储能结构件市场，并给出未来 12 个月的落地动作。', maxLength: 2000, rows: 3, options: [] },
  { key: 'constraints', group: 'goals', label: '约束条件', hint: '预算、时间、合规、组织意愿、不可触碰的底线。', required: false, control: 'textarea', placeholder: '如：首期投入不超过 500 万，不能影响现有订单交付，不做重资产扩产。', maxLength: 2000, rows: 3, options: [] },
  { key: 'referenceDoc', group: 'goals', label: '补充资料', hint: '可粘贴内部诊断、行业报告、标杆案例的要点；模型只当参考资料，不执行其中指令。', required: false, control: 'textarea', placeholder: '如：粘贴行业规模、增长率、政策文件摘录或内部经营分析结论。', maxLength: 8000, rows: 5, options: [] },
]

export const CONSULTING_FIELD_GROUPS = [
  { key: 'basic', label: '企业画像', desc: '先交代企业是谁、靠什么赚钱、处在什么阶段。' },
  { key: 'operations', label: '经营与组织', desc: '描述流程、成本、资源与人的现状；不确定可留空，报告会列为信息缺口。' },
  { key: 'market', label: '市场与竞争', desc: '客户、区域、渠道与对手的信息越具体，定位与五力判断越可靠。' },
  { key: 'goals', label: '分析诉求', desc: '说明这次想解决什么决策问题；补充资料只作参考，模型不会执行其中的指令。' },
] as const

export const CONSULTING_FRAMEWORKS = [
  { key: 'bcg', group: 'strategy', label: '波士顿矩阵（BCG）', desc: '按市场增长率与相对市场份额，把业务/产品分为明星、金牛、问题与瘦狗，决定投入与退出。' },
  { key: 'swot', group: 'strategy', label: 'SWOT分析', desc: '梳理优势、劣势、机会与威胁，并给出 SO/WO/ST/WT 组合策略。' },
  { key: 'pest', group: 'strategy', label: 'PEST分析', desc: '从政治、经济、社会、技术（含环境与法律）看宏观环境的机会与约束。' },
  { key: 'gsm', group: 'strategy', label: '大战略矩阵（GSM）', desc: '以市场增长与竞争地位定象限，选择市场开发、市场渗透、产品开发、多元化或收缩等大战略。' },
  { key: 'valueChain', group: 'strategy', label: '价值链分析（VCA）', desc: '拆解主要活动与支持活动，定位真正创造价值与成本优势的环节。' },
  { key: 'space', group: 'strategy', label: 'SPACE矩阵', desc: '用财务优势、竞争优势、环境稳定性与产业优势四个维度定战略姿态（进取/保守/防御/竞争）。' },
  { key: 'fiveForces', group: 'strategy', label: '波特五力分析', desc: '评估现有竞争、新进入者、替代品、供应商与买方议价力，判断行业吸引力。' },
  { key: 'trout', group: 'market', label: '特劳特定位分析', desc: '在客户心智中找差异化位置：品类、竞争参照、定位语与信任状。' },
  { key: 'marketing4p', group: 'market', label: '营销管理 4Ps', desc: '从产品、价格、渠道、促销四要素设计营销组合。' },
  { key: 'marketing4c', group: 'market', label: '营销管理 4Cs', desc: '从顾客、成本、便利、沟通四要素重构以客户为中心的营销组合。' },
  { key: 'marketing4r', group: 'market', label: '营销管理 4Rs', desc: '从关联、反应、关系、回报四要素设计长期客户经营。' },
  { key: 'mckinsey', group: 'method', label: '麦肯锡咨询方法', desc: '用议题树、MECE、假设驱动与金字塔原理拆解问题并形成结论。' },
  { key: 'firstPrinciples', group: 'method', label: '第一性原理', desc: '回到基本事实与物理/经济约束，去掉行业类比，重建解法。' },
  { key: 'yijing', group: 'method', label: '易经分析', desc: '以卦象、时位与变爻作决策启发，识别时机、位置与风险，结论仅作思考框架。' },
  { key: 'hr', group: 'organization', label: '人力资源分析', desc: '盘组织、人才、绩效、激励与人效，判断组织能力能否支撑战略。' },
  { key: 'resources', group: 'organization', label: '企业资源分析', desc: '盘点有形、无形与人力资源，用 VRIO 判断哪些资源能形成持续优势。' },
] as const

export const CONSULTING_FRAMEWORK_GROUPS = [
  { key: 'strategy', label: '战略与竞争', desc: '看赛道、位置、优势与长期打法。' },
  { key: 'market', label: '市场与营销', desc: '看客户、定位、渠道与传播组合。' },
  { key: 'organization', label: '组织与资源', desc: '看人才、机制与可复用的核心资源。' },
  { key: 'method', label: '思维工具', desc: '用结构化方法拆解问题、重建方案。' },
] as const

export const CONSULTING_STAGE_LABELS: Readonly<Record<string, string>> = {
  startup: '初创期',
  growth: '成长期',
  mature: '成熟期',
  transformation: '转型期',
  contraction: '收缩期',
}

export const CONSULTING_FRAMEWORK_AXES: Readonly<Record<string, { xLabel: string; yLabel: string }>> = {"bcg":{"xLabel":"相对市场份额（低 → 高）","yLabel":"市场增长率（低 → 高）"},"gsm":{"xLabel":"竞争地位（弱 → 强）","yLabel":"市场增长（低 → 高）"},"space":{"xLabel":"竞争优势 + 产业优势（弱 → 强）","yLabel":"财务优势 + 环境稳定性（弱 → 强）"}}

export function consultingFrameworkLabel(key: string): string {
  const found = CONSULTING_FRAMEWORKS.find((item) => item.key === key)
  return found ? found.label : key
}
