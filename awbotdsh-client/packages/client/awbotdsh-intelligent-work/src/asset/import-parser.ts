import { createHash } from 'node:crypto'

/**
 * 资产数据导入的表头映射与行归一化（与线上 backend/src/insight/asset-import-parser.ts 同源）。
 * 纯函数：输入原始二维表与映射，输出标准行、问题清单与汇总。
 */

export type AssetImportKind = 'quotes' | 'valuations' | 'news' | 'credit-loans'
export type ImportIssue = { row: number; field: string; severity: 'error' | 'warning'; message: string }

type FieldSpec = { aliases: string[]; required?: boolean; numeric?: boolean; date?: boolean; max?: number }

const SPECS: Record<AssetImportKind, Record<string, FieldSpec>> = {
  quotes: {
    symbol: { aliases: ['symbol', '代码', '证券代码', '股票代码', '标的', '标的代码', 'ticker'], required: true },
    tradeDate: { aliases: ['tradeDate', 'date', '日期', '交易日期', '行情日期', '时间'], required: true, date: true },
    open: { aliases: ['open', '开盘', '开盘价', '今开'], numeric: true },
    high: { aliases: ['high', '最高', '最高价'], numeric: true },
    low: { aliases: ['low', '最低', '最低价'], numeric: true },
    close: { aliases: ['close', '收盘', '收盘价', '最新价', '价格'], required: true, numeric: true },
    adjClose: { aliases: ['adjClose', '复权收盘价', '后复权收盘价'], numeric: true },
    volume: { aliases: ['volume', '成交量', '交易量'], numeric: true },
    amount: { aliases: ['amount', '成交额', '交易金额'], numeric: true },
  },
  valuations: {
    symbol: { aliases: ['symbol', '代码', '证券代码', '标的', 'ticker'], required: true },
    source: { aliases: ['source', '来源', '估值来源', '数据源'], required: true },
    kind: { aliases: ['kind', '类型', '估值类型'] },
    value: { aliases: ['value', '估值', '估值价值', '价格', '金额'], required: true, numeric: true },
    currency: { aliases: ['currency', '币种', '货币'] },
    confidence: { aliases: ['confidence', '置信度'], numeric: true },
    valuedAt: { aliases: ['valuedAt', '估值日期', '估值时间'], date: true },
    writtenAt: { aliases: ['writtenAt', '写入时间'], date: true },
    cycle: { aliases: ['cycle', '周期'], numeric: true },
  },
  news: {
    symbol: { aliases: ['symbol', '代码', '证券代码', '关联标的', 'ticker'] },
    title: { aliases: ['title', '标题', '新闻标题', '公告标题'], required: true, max: 300 },
    sourceUrl: { aliases: ['sourceUrl', 'url', '链接', '原文链接', '来源链接'] },
    publishedAt: { aliases: ['publishedAt', 'date', '日期', '发布时间', '公告日期'], required: true, date: true },
    content: { aliases: ['content', '正文', '内容', '摘要', '新闻内容'], max: 20000 },
    contentHash: { aliases: ['contentHash', '内容哈希'] },
    sentiment: { aliases: ['sentiment', '情绪', '情感'] },
    sentimentScore: { aliases: ['sentimentScore', '情绪得分', '情感得分'], numeric: true },
  },
  'credit-loans': {
    loanId: { aliases: ['loanId', 'loan_id', '贷款编号', '借据编号', '合同编号', '贷款合同号'], required: true, max: 120 },
    counterparty: { aliases: ['counterparty', '客户名称', '交易对手', '借款人', '企业名称'], max: 200 },
    industry: { aliases: ['industry', '行业', '所属行业'], max: 120 },
    region: { aliases: ['region', '地区', '区域', '所属区域'], max: 120 },
    product: { aliases: ['product', '产品', '贷款产品', '产品名称'], max: 120 },
    currency: { aliases: ['currency', '币种', '货币'] },
    balance: { aliases: ['balance', '余额', '贷款余额', '本金余额', '风险敞口'], required: true, numeric: true },
    originalAmount: { aliases: ['originalAmount', 'original_amount', '原始金额', '贷款金额', '发放金额'], numeric: true },
    interestRate: { aliases: ['interestRate', 'interest_rate', '利率', '年利率', '执行利率'], numeric: true },
    startDate: { aliases: ['startDate', 'start_date', '起始日期', '放款日期', '起息日'], date: true },
    maturityDate: { aliases: ['maturityDate', 'maturity_date', '到期日期', '到期日', '截止日期'], date: true },
    dpd: { aliases: ['dpd', '逾期天数', 'DPD'], numeric: true },
    stage: { aliases: ['stage', '阶段', '风险阶段', '五级分类'], max: 20 },
    classification: { aliases: ['classification', '分类', '风险分类', '贷款分类'], max: 40 },
    collateralValue: { aliases: ['collateralValue', '抵押物价值', '担保价值', '押品价值'], numeric: true },
    collateralType: { aliases: ['collateralType', '抵押物类型', '担保方式', '押品类型'], max: 80 },
    ltv: { aliases: ['ltv', 'LTV', '抵押率', '贷款价值比'], numeric: true },
    forbearance: { aliases: ['forbearance', '展期', '重组', '是否展期'] },
    restructured: { aliases: ['restructured', '借新还旧', '是否重组'] },
    status: { aliases: ['status', '状态', '贷款状态'], max: 40 },
  },
}

export function assetImportKinds(): AssetImportKind[] {
  return Object.keys(SPECS) as AssetImportKind[]
}

export function isAssetImportKind(value: string): value is AssetImportKind {
  return Object.prototype.hasOwnProperty.call(SPECS, value)
}

function keyOf(value: string): string {
  return value.toLowerCase().replace(/[\s_\-（）()]/g, '')
}

export function ruleMapping(kind: AssetImportKind, columns: string[]): Record<string, string> {
  const aliases = new Map<string, string>()
  for (const [field, spec] of Object.entries(SPECS[kind])) {
    for (const alias of spec.aliases) aliases.set(keyOf(alias), field)
  }
  const mapping: Record<string, string> = {}
  for (const column of columns) {
    const field = aliases.get(keyOf(column))
    if (field) mapping[column] = field
  }
  return mapping
}

export function safeMapping(kind: AssetImportKind, candidate: unknown): Record<string, string> {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return {}
  const allowed = new Set(Object.keys(SPECS[kind]))
  const mapping: Record<string, string> = {}
  for (const [column, field] of Object.entries(candidate)) {
    if (typeof field === 'string' && allowed.has(field)) mapping[String(column).slice(0, 120)] = field
  }
  return mapping
}

function scalarText(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return ''
}

function numeric(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const raw = scalarText(value).trim()
  if (!raw) return null
  const normalized = raw.replace(/[,，\s￥¥$]/g, '')
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(normalized)) return null
  const parsed = Number(normalized)
  return Number.isFinite(parsed) ? parsed : null
}

function boolValue(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  if (value === 1 || value === 0) return value === 1
  const raw = scalarText(value).trim().toLowerCase()
  if (['true', 'yes', '1', '是', '真'].includes(raw)) return true
  if (['false', 'no', '0', '否', '假'].includes(raw)) return false
  return null
}

function cleanDate(value: unknown): string {
  const raw = scalarText(value).trim()
  const chinese = raw
    .replace(/^(\d{4})年(\d{1,2})月(\d{1,2})日?$/, '$1-$2-$3')
    .replace(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/, '$1-$2-$3')
  const normalized = chinese.replace(/^(\d{4})-(\d{1,2})-(\d{1,2})$/, (_match: string, y: string, m: string, d: string) =>
    `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`,
  )
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(normalized)
  const parsed = new Date(dateOnly ? `${normalized}T00:00:00.000Z` : normalized)
  if (Number.isNaN(parsed.getTime())) return ''
  if (dateOnly && parsed.toISOString().slice(0, 10) !== normalized) return ''
  return normalized
}

export function normalizeImportRows(
  kind: AssetImportKind,
  columns: string[],
  sourceRows: Record<string, unknown>[],
  mapping: Record<string, string>,
): { rows: Record<string, unknown>[]; issues: ImportIssue[]; summary: { total: number; valid: number; invalid: number } } {
  const specs = SPECS[kind]
  const rowLimit = kind === 'news' ? 1000 : 5000
  const rows: Record<string, unknown>[] = []
  const issues: ImportIssue[] = []
  sourceRows.slice(0, rowLimit).forEach((source, index) => {
    const rowNumber = index + 2
    const output: Record<string, unknown> = {}
    let invalid = false
    for (const [field, spec] of Object.entries(specs)) {
      const column = columns.find((item) => mapping[item] === field)
      const raw = column === undefined ? undefined : source[column]
      const empty = raw === undefined || raw === null || scalarText(raw).trim() === ''
      if (empty) {
        if (spec.required) {
          invalid = true
          issues.push({ row: rowNumber, field, severity: 'error', message: `缺少${field}，请检查表头映射或补全数据` })
        }
        continue
      }
      let value: unknown = scalarText(raw).trim()
      if (spec.numeric) value = numeric(raw)
      if (spec.date) value = cleanDate(raw)
      if (field === 'forbearance' || field === 'restructured') value = boolValue(raw)
      if ((spec.numeric || field === 'forbearance' || field === 'restructured') && value === null) {
        invalid = true
        issues.push({ row: rowNumber, field, severity: 'error', message: `${field} 格式无效` })
        continue
      }
      if (spec.date && value === '') {
        invalid = true
        issues.push({ row: rowNumber, field, severity: 'error', message: `${field} 不是有效日期` })
        continue
      }
      if (spec.max && scalarText(value).length > spec.max) {
        value = scalarText(value).slice(0, spec.max)
        issues.push({ row: rowNumber, field, severity: 'warning', message: `${field} 已截取至 ${spec.max} 字` })
      }
      output[field] = value
    }
    if (kind === 'news' && !output.contentHash && output.title) {
      output.contentHash = createHash('sha256')
        .update(`${scalarText(output.symbol)}\n${scalarText(output.publishedAt)}\n${scalarText(output.title)}`)
        .digest('hex')
    }
    if (!invalid) rows.push(output)
  })
  if (sourceRows.length > rowLimit) {
    issues.push({ row: rowLimit + 1, field: '*', severity: 'warning', message: `预览最多处理前 ${rowLimit} 行，其余数据未导入` })
  }
  return {
    rows,
    issues,
    summary: { total: sourceRows.length, valid: rows.length, invalid: Math.min(sourceRows.length, rowLimit) - rows.length },
  }
}

/** 表头映射的模型提示词：只做语义映射，不编造数据、不给投资建议。 */
export function importPrompt(kind: AssetImportKind, columns: string[], samples: Record<string, unknown>[]): { system: string; user: string } {
  const fields = Object.entries(SPECS[kind]).map(([field, spec]) => ({ field, required: Boolean(spec.required), aliases: spec.aliases }))
  return {
    system:
      '你是资产数据导入助手。只做表头到标准字段的语义映射，不编造数据、不输出投资建议。必须返回 JSON：{"mapping":{"原表头":"标准字段"},"notes":["简短说明"]}。mapping 的键必须来自给定 columns，值必须是给定 fields 中的字段；无法确定的列不要映射。',
    user: JSON.stringify({ kind, columns, fields, samples }).slice(0, 24000),
  }
}
