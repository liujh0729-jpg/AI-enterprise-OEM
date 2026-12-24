/**
 * 事件 → A 股题材映射的推理骨架（纯规则，无网络）。
 * 方法学借鉴 ticai-lieshou（Stock Catalyst Hunter）的「先搜索再归纳、硬逻辑与题材炒作分开、
 * 至少推 2-3 层传导、过滤 ST/退市/低流动性」，实现为本仓库自写 TS。
 * 它只组织证据与给出待核实的映射提示，不构成投资建议，也不维护概念股数据库。
 */

export const EVENT_KINDS = ['政策', '地缘', '行业扰动', '公司事件', '传闻', '技术突破', '消费事件'] as const
export type EventKind = (typeof EVENT_KINDS)[number]

/** 题材链层级：直接影响 → 二阶传导 → A 股映射。 */
export const CHAIN_LEVELS = ['直接影响', '二阶传导', 'A股映射'] as const
export type ChainLevel = (typeof CHAIN_LEVELS)[number]

export interface CatalystInput {
  /** 事件原文（新闻、公告摘要、截图转述）。 */
  text: string
  /** 事件类型（可留空由关键词推断）。 */
  kind?: EventKind
  /** 已检索到的证据（每条含来源与要点），由我们的采集通道提供。 */
  evidence?: Array<{ source: string; summary: string }>
}

export interface CatalystResult {
  kind: EventKind
  entities: { sectors: string[]; regions: string[]; amounts: string[] }
  logic: '硬逻辑' | '题材炒作' | '待确认'
  chain: Array<{ level: ChainLevel; points: string[] }>
  filters: { excludesSt: boolean; excludesLowLiquidity: boolean; note: string }
  checklist: string[]
  disclaimer: string
}

const KIND_KEYWORDS: Array<{ kind: EventKind; keywords: string[] }> = [
  { kind: '政策', keywords: ['政策', '国务院', '发改委', '央行', '证监会', '财政部', '降准', '降息', '补贴', '规划'] },
  { kind: '地缘', keywords: ['冲突', '战争', '制裁', '关税', '禁运', '中东', '俄乌', '海峡'] },
  { kind: '行业扰动', keywords: ['停产', '限产', '涨价', '缺货', '断供', '检修', '事故', '出口管制'] },
  { kind: '公司事件', keywords: ['中标', '并购', '重组', '公告', '订单', '增持', '回购', '业绩'] },
  { kind: '传闻', keywords: ['传闻', '据说', '网传', '未经证实', '疑似', '爆料'] },
  { kind: '技术突破', keywords: ['突破', '量产', '首发', '专利', '研发成功', '固态电池', '光刻'] },
  { kind: '消费事件', keywords: ['世界杯', '演唱会', '假期', '旅游', '电影', '票房', '啤酒'] },
]

const SECTOR_HINTS: Record<string, string[]> = {
  油气: ['油价', '原油', 'OPEC', '油气', '天然气'],
  航运: ['航运', '运价', '港口', '海运费'],
  半导体: ['芯片', '半导体', '光刻', '晶圆', '存储', '算力'],
  新能源: ['锂电', '光伏', '储能', '固态电池', '新能源'],
  军工: ['军工', '国防', '导弹', '无人机'],
  消费: ['啤酒', '旅游', '电影', '白酒', '零售'],
  农业: ['粮食', '种业', '猪价', '农产品'],
  金融: ['券商', '银行', '保险', '利率'],
  地产: ['地产', '房地产', '收储'],
}

/** 从文本里抽出可核实的实体：板块、地区、金额/百分比。 */
function extractEntities (text: string): CatalystResult['entities'] {
  const sectors = Object.entries(SECTOR_HINTS).filter(([, keywords]) => keywords.some(keyword => text.includes(keyword))).map(([sector]) => sector)
  const regions = ['中东', '俄乌', '美国', '欧洲', '日本', '东南亚', '国内'].filter(region => text.includes(region))
  const amounts = [...text.matchAll(/\d+(?:\.\d+)?\s*(?:%|亿|万|美元|元|吨)/g)].map(match => match[0]).slice(0, 6)
  return { sectors, regions, amounts }
}

/**
 * 组织一次题材映射：推断事件类型、抽实体、判断硬逻辑/炒作、给三层传导与核查清单。
 * 证据由调用方提供（来自我们的检索），本函数不联网。
 */
export function mapCatalyst (input: CatalystInput): CatalystResult {
  const text = String(input.text ?? '').trim()
  const kind = input.kind ?? KIND_KEYWORDS.find(item => item.keywords.some(keyword => text.includes(keyword)))?.kind ?? '传闻'
  const entities = extractEntities(text)
  const hasEvidence = (input.evidence?.length ?? 0) > 0
  const isRumor = KIND_KEYWORDS.find(item => item.kind === '传闻')?.keywords.some(keyword => text.includes(keyword)) ?? false
  // 有实锤证据且非传闻描述 → 硬逻辑；只有传闻或没有证据 → 待确认/题材炒作。
  const logic: CatalystResult['logic'] = isRumor ? '题材炒作' : hasEvidence ? '硬逻辑' : '待确认'

  const direct: string[] = []
  if (entities.sectors.length) direct.push(`涉及板块：${entities.sectors.join('、')}`)
  if (entities.regions.length) direct.push(`涉及地区：${entities.regions.join('、')}`)
  if (entities.amounts.length) direct.push(`量化信息：${entities.amounts.join('、')}`)
  if (!direct.length) direct.push('未从原文识别到明确板块/地区/金额，需要补充资料。')

  const secondOrder: string[] = []
  if (entities.sectors.includes('油气')) secondOrder.push('上游油气 → 油服/船运 → 替代能源（煤化工、光伏）')
  if (entities.sectors.includes('航运')) secondOrder.push('运价上行 → 船东利润 → 造船/港口 → 出口链成本')
  if (entities.sectors.includes('半导体')) secondOrder.push('设备/材料 → 晶圆制造 → 封测 → 下游终端')
  if (entities.sectors.includes('军工')) secondOrder.push('订单预期 → 主机厂 → 配套零部件 → 材料')
  if (entities.sectors.includes('消费')) secondOrder.push('场景客流 → 终端零售 → 供应链/物流 → 品牌广告')
  if (!secondOrder.length) secondOrder.push('请沿产业链、政策链各做一轮追问：谁会先受益、谁的成本会上升、谁会被替代。')

  return {
    kind,
    entities,
    logic,
    chain: [
      { level: '直接影响', points: direct },
      { level: '二阶传导', points: secondOrder },
      { level: 'A股映射', points: [
        '按证据核对具体公司的主营业务与相关收入占比，不凭概念标签。',
        '默认过滤 ST、*ST、退市风险高、长期停牌与明显缺乏流动性的个股。',
        '区分「市场第一反应」与「可持续的基本面影响」，题材联想不等于基本面结论。',
      ] },
    ],
    filters: { excludesSt: true, excludesLowLiquidity: true, note: '映射结果需逐条核实证据，不构成投资建议。' },
    checklist: [
      '事件是否已被权威来源证实（而非单一转述）？',
      '受影响公司的收入敞口有多大（占比、区域、客户）？',
      '影响是短期情绪还是一次性/持续性？',
      '当前估值是否已反映该预期（分位、已涨幅）？',
      '是否存在反向风险（政策回撤、替代方案、需求证伪）？',
    ],
    disclaimer: '只做题材映射的推理框架，不输出买卖建议。',
  }
}
