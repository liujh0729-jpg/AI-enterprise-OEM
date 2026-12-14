/**
 * 信贷组合画像、分布与两期迁徙矩阵（与线上 backend/src/insight/credit-analytics.ts 同源）。
 * 纯函数：缺字段如实反映为 Unknown / warning，不编造风险输入。
 */

export { bootstrapConcentration, concentrationIndices } from '../portfolio/public.ts'

export type LoanRecord = {
  loanId?: string | number | null
  balance?: number | string | null
  originalAmount?: number | string | null
  interestRate?: number | string | null
  remainingDays?: number | string | null
  dpd?: number | string | null
  stage?: number | string | null
  classification?: string | null
  collateralValue?: number | string | null
  collateralType?: string | null
  counterparty?: string | null
  industry?: string | null
  region?: string | null
  product?: string | null
  currency?: string | null
  status?: string | null
  restructured?: boolean | number | string | null
  forbearance?: boolean | number | string | null
  allowance?: number | string | null
  recovery?: number | string | null
  startDate?: string | number | Date | null
  maturityDate?: string | number | Date | null
  [key: string]: unknown
}

export type DistributionRow = { key: string; count: number; balance: number; share: number }

export type TransitionState = {
  matrix: Record<string, Record<string, number>>
  amountMatrix: Record<string, Record<string, number>>
  countMatrix: Record<string, Record<string, number>>
  rates: Record<string, Record<string, number>>
  countRates: Record<string, Record<string, number>>
  states: string[]
  transitions: Array<{ loanId: string; from: string; to: string; previousBalance: number; currentBalance: number }>
  previousOnly: string[]
  currentOnly: string[]
  matched: number
  warnings: string[]
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function nonNegative(value: unknown): number | undefined {
  const parsed = numberValue(value)
  return parsed !== undefined && parsed >= 0 ? parsed : undefined
}

function booleanValue(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true'
}

function textValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value === '' ? undefined : value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString()
  return undefined
}

function dateValue(value: unknown): Date | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value
  if (typeof value === 'number' || typeof value === 'string') {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? undefined : parsed
  }
  return undefined
}

function isNonPerforming(loan: LoanRecord): boolean {
  const stage = textValue(loan.stage)?.toLowerCase()
  const classification = textValue(loan.classification)?.toLowerCase() ?? ''
  return stage === '3' || stage === 'stage 3' || stage === 'stage3' || /不良|次级|可疑|损失|npl|substandard|doubtful|loss|default/.test(classification)
}

function isSpecialMention(loan: LoanRecord): boolean {
  const stage = textValue(loan.stage)
  const classification = textValue(loan.classification)?.toLowerCase() ?? ''
  return stage === '2' || /关注|special/.test(classification)
}

function ratio(numerator: number, denominator: number): number {
  return denominator > 0 ? numerator / denominator : 0
}

function weightedAverage(loans: readonly LoanRecord[], value: (loan: LoanRecord) => number | undefined): number {
  let weighted = 0
  let total = 0
  for (const loan of loans) {
    const balance = nonNegative(loan.balance)
    const item = value(loan)
    if (balance !== undefined && item !== undefined) {
      weighted += balance * item
      total += balance
    }
  }
  return total > 0 ? weighted / total : 0
}

function dpdBucket(dpd: number | undefined): string {
  if (dpd === undefined) return 'Unknown'
  if (dpd <= 0) return 'Current'
  if (dpd <= 30) return 'DPD 1-30'
  if (dpd <= 60) return 'DPD 31-60'
  if (dpd <= 90) return 'DPD 61-90'
  if (dpd <= 180) return 'DPD 91-180'
  return 'DPD 180+'
}

/** 单期快照的聚合画像：缺失的风险输入只给 warning，不补造。 */
export function creditProfile(loans: readonly LoanRecord[]) {
  const totalBalance = loans.reduce((sum, loan) => sum + (nonNegative(loan.balance) ?? 0), 0)
  const sumBy = (predicate: (loan: LoanRecord) => boolean): number =>
    loans.reduce((sum, loan) => sum + (predicate(loan) ? (nonNegative(loan.balance) ?? 0) : 0), 0)
  const nonPerformingBalance = sumBy(isNonPerforming)
  const overdueBalance = sumBy(loan => (numberValue(loan.dpd) ?? 0) > 0)
  const specialMentionBalance = sumBy(isSpecialMention)
  const stage2Balance = sumBy(loan => textValue(loan.stage) === '2')
  const stage3Balance = sumBy(loan => textValue(loan.stage) === '3')
  const securedBalance = sumBy(loan => (nonNegative(loan.collateralValue) ?? 0) > 0)
  const collateralValue = loans.reduce((sum, loan) => sum + (nonNegative(loan.collateralValue) ?? 0), 0)
  const allowance = loans.reduce((sum, loan) => sum + (nonNegative(loan.allowance) ?? 0), 0)
  const restructuredBalance = sumBy(loan => booleanValue(loan.restructured))
  const forbearanceBalance = sumBy(loan => booleanValue(loan.forbearance))
  const hasCollateral = loans.some(loan => nonNegative(loan.collateralValue) !== undefined)
  const hasAllowance = loans.some(loan => nonNegative(loan.allowance) !== undefined)
  const currencies = [...new Set(loans.map(loan => textValue(loan.currency)).filter((item): item is string => Boolean(item)))]
  const warnings: string[] = []
  if (currencies.length > 1) warnings.push('贷款包含多种币种，汇总金额不可直接横向比较')
  if (loans.some(loan => nonNegative(loan.balance) === undefined)) warnings.push('部分贷款缺少有效余额')
  if (loans.some(loan => numberValue(loan.dpd) === undefined)) warnings.push('部分贷款缺少 DPD')
  if (loans.some(loan => textValue(loan.stage) === undefined && textValue(loan.classification) === undefined)) {
    warnings.push('部分贷款缺少 Stage 或五级分类')
  }

  const weightedAverageRate = weightedAverage(loans, loan => numberValue(loan.interestRate))
  return {
    loanCount: loans.length,
    totalBalance,
    averageBalance: loans.length > 0 ? totalBalance / loans.length : 0,
    weightedAverageRate,
    weightedAverageInterestRate: weightedAverageRate,
    weightedAverageRemainingDays: weightedAverage(loans, loan => numberValue(loan.remainingDays)),
    nonPerformingBalance,
    nonPerformingRate: ratio(nonPerformingBalance, totalBalance),
    overdueBalance,
    overdueRate: ratio(overdueBalance, totalBalance),
    specialMentionBalance,
    specialMentionRate: ratio(specialMentionBalance, totalBalance),
    stage2Balance,
    stage2Rate: ratio(stage2Balance, totalBalance),
    stage3Balance,
    stage3Rate: ratio(stage3Balance, totalBalance),
    securedBalance,
    securedRate: ratio(securedBalance, totalBalance),
    collateralValue,
    collateralCoverage: hasCollateral ? ratio(collateralValue, totalBalance) : null,
    weightedLtv: securedBalance > 0 ? ratio(securedBalance, collateralValue) : null,
    allowance: hasAllowance ? allowance : null,
    allowanceCoverage: hasAllowance ? ratio(allowance, nonPerformingBalance) : null,
    allowanceRatio: hasAllowance ? ratio(allowance, totalBalance) : null,
    restructuredBalance,
    restructuredRate: ratio(restructuredBalance, totalBalance),
    forbearanceBalance,
    forbearanceRate: ratio(forbearanceBalance, totalBalance),
    currencies,
    warnings,
  }
}

/** DPD 分布，缺失值单独成桶。 */
export function dpdBuckets(loans: readonly LoanRecord[]) {
  const definitions = [
    { bucket: 'Current', label: '正常', minDays: 0, maxDays: 0 },
    { bucket: 'DPD 1-30', label: '逾期 1-30 天', minDays: 1, maxDays: 30 },
    { bucket: 'DPD 31-60', label: '逾期 31-60 天', minDays: 31, maxDays: 60 },
    { bucket: 'DPD 61-90', label: '逾期 61-90 天', minDays: 61, maxDays: 90 },
    { bucket: 'DPD 91-180', label: '逾期 91-180 天', minDays: 91, maxDays: 180 },
    { bucket: 'DPD 180+', label: '逾期 180 天以上', minDays: 181, maxDays: null },
    { bucket: 'Unknown', label: '缺失', minDays: null, maxDays: null },
  ]
  const totalBalance = loans.reduce((sum, loan) => sum + (nonNegative(loan.balance) ?? 0), 0)
  return definitions.map((definition) => {
    const selected = loans.filter(loan => dpdBucket(numberValue(loan.dpd)) === definition.bucket)
    const balance = selected.reduce((sum, loan) => sum + (nonNegative(loan.balance) ?? 0), 0)
    return { ...definition, count: selected.length, balance, share: ratio(balance, totalBalance) }
  })
}

function distributionOf(loans: readonly LoanRecord[], keyOf: (loan: LoanRecord) => string): DistributionRow[] {
  const totalBalance = loans.reduce((sum, loan) => sum + (nonNegative(loan.balance) ?? 0), 0)
  const groups = new Map<string, { count: number; balance: number }>()
  for (const loan of loans) {
    const key = keyOf(loan)
    const current = groups.get(key) ?? { count: 0, balance: 0 }
    current.count += 1
    current.balance += nonNegative(loan.balance) ?? 0
    groups.set(key, current)
  }
  return [...groups.entries()].map(([key, value]) => (
    { key, count: value.count, balance: value.balance, share: ratio(value.balance, totalBalance) }
  ))
}

export function stageDistribution(loans: readonly LoanRecord[]): DistributionRow[] {
  return distributionOf(loans, loan => textValue(loan.stage) ?? 'Unknown').sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }))
}

export function exposureDistribution(loans: readonly LoanRecord[], field: string): DistributionRow[] {
  return distributionOf(loans, loan => textValue(loan[field]) ?? 'Unknown').sort((a, b) => b.balance - a.balance || a.key.localeCompare(b.key))
}

export type VintageRow = DistributionRow & { nplBalance: number; nplRate: number; source: 'startDate' | 'maturityDate' | 'unknown' }

export function vintageDistribution(loans: readonly LoanRecord[]): VintageRow[] {
  const totalBalance = loans.reduce((sum, loan) => sum + (nonNegative(loan.balance) ?? 0), 0)
  const groups = new Map<string, { count: number; balance: number; nplBalance: number; source: VintageRow['source'] }>()
  for (const loan of loans) {
    const start = dateValue(loan.startDate)
    const maturity = dateValue(loan.maturityDate)
    const date = start ?? maturity
    const source: VintageRow['source'] = start ? 'startDate' : maturity ? 'maturityDate' : 'unknown'
    const key = date ? String(date.getUTCFullYear()) : 'Unknown'
    const balance = nonNegative(loan.balance) ?? 0
    const current = groups.get(key) ?? { count: 0, balance: 0, nplBalance: 0, source }
    current.count += 1
    current.balance += balance
    current.nplBalance += isNonPerforming(loan) ? balance : 0
    groups.set(key, current)
  }
  return [...groups.entries()]
    .map(([key, value]) => ({
      key,
      count: value.count,
      balance: value.balance,
      share: ratio(value.balance, totalBalance),
      nplBalance: value.nplBalance,
      nplRate: ratio(value.nplBalance, value.balance),
      source: value.source,
    }))
    .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }))
}

function transitionState(loan: LoanRecord): { state: string; source: 'dpd' | 'stage' | 'classification' | 'unknown' } {
  if (isNonPerforming(loan)) return { state: 'NPL', source: 'stage' }
  const dpd = numberValue(loan.dpd)
  if (dpd !== undefined) return { state: dpdBucket(dpd), source: 'dpd' }
  const stage = textValue(loan.stage)
  if (stage !== undefined) return { state: `Stage ${stage}`, source: 'stage' }
  const classification = textValue(loan.classification)
  if (classification !== undefined) return { state: classification, source: 'classification' }
  return { state: 'Unknown', source: 'unknown' }
}

function ensureCell(matrix: Record<string, Record<string, number>>, from: string, to: string): Record<string, number> {
  const row = matrix[from] ?? {}
  row[to] = row[to] ?? 0
  matrix[from] = row
  return row
}

/** 两期快照按 loanId 对齐，返回金额与笔数的迁徙矩阵。 */
export function transitionMatrix(previous: readonly LoanRecord[], current: readonly LoanRecord[]): TransitionState {
  const warnings: string[] = []
  const previousById = new Map<string, LoanRecord>()
  const currentById = new Map<string, LoanRecord>()
  for (const [label, loans, target] of [
    ['上期', previous, previousById],
    ['本期', current, currentById],
  ] as const) {
    for (const loan of loans) {
      const id = textValue(loan.loanId)
      if (id === undefined) warnings.push(`${label}存在缺少 loanId 的记录，未参与对齐`)
      else if (target.has(id)) warnings.push(`${label} loanId ${id} 重复，保留首条记录`)
      else target.set(id, loan)
    }
  }

  const previousCurrencies = new Set(previous.map(loan => textValue(loan.currency)).filter(Boolean))
  const currentCurrencies = new Set(current.map(loan => textValue(loan.currency)).filter(Boolean))
  if (new Set([...previousCurrencies, ...currentCurrencies]).size > 1 || [...previousCurrencies].sort().join('|') !== [...currentCurrencies].sort().join('|')) {
    warnings.push('两期快照币种或币种覆盖不一致，迁徙金额仅供同口径核对')
  }
  const previousSources = new Set(previous.map(loan => transitionState(loan).source))
  const currentSources = new Set(current.map(loan => transitionState(loan).source))
  if (previousSources.size > 1 || currentSources.size > 1 || [...previousSources].join('|') !== [...currentSources].join('|')) {
    warnings.push('两期快照状态口径不一致（DPD、Stage 或分类混用）')
  }

  const matrix: Record<string, Record<string, number>> = {}
  const amountMatrix: Record<string, Record<string, number>> = {}
  const countMatrix: Record<string, Record<string, number>> = {}
  const transitions: TransitionState['transitions'] = []
  const previousOnly = [...previousById.keys()].filter(id => !currentById.has(id))
  const currentOnly = [...currentById.keys()].filter(id => !previousById.has(id))

  for (const [id, previousLoan] of previousById) {
    const currentLoan = currentById.get(id)
    if (!currentLoan) continue
    const from = transitionState(previousLoan).state
    const to = transitionState(currentLoan).state
    const previousBalance = nonNegative(previousLoan.balance) ?? 0
    const currentBalance = nonNegative(currentLoan.balance) ?? 0
    ensureCell(matrix, from, to)[to] = (matrix[from]?.[to] ?? 0) + previousBalance
    ensureCell(amountMatrix, from, to)[to] = (amountMatrix[from]?.[to] ?? 0) + previousBalance
    ensureCell(countMatrix, from, to)[to] = (countMatrix[from]?.[to] ?? 0) + 1
    transitions.push({ loanId: id, from, to, previousBalance, currentBalance })
  }

  const states = [...new Set(transitions.flatMap(item => [item.from, item.to]))].sort()
  const rates: Record<string, Record<string, number>> = {}
  const countRates: Record<string, Record<string, number>> = {}
  for (const from of states) {
    rates[from] = {}
    countRates[from] = {}
    const amountDenominator = Object.values(matrix[from] ?? {}).reduce((sum, value) => sum + value, 0)
    const countDenominator = Object.values(countMatrix[from] ?? {}).reduce((sum, value) => sum + value, 0)
    for (const to of states) {
      rates[from][to] = ratio(matrix[from]?.[to] ?? 0, amountDenominator)
      countRates[from][to] = ratio(countMatrix[from]?.[to] ?? 0, countDenominator)
    }
  }
  if (transitions.length === 0) warnings.push('没有可按 loanId 对齐的两期记录')
  if (previousOnly.length > 0) warnings.push(`上期有 ${previousOnly.length} 笔贷款未出现在本期`)
  if (currentOnly.length > 0) warnings.push(`本期有 ${currentOnly.length} 笔贷款未出现在上期`)

  return {
    matrix, amountMatrix, countMatrix, rates, countRates, states,
    transitions, previousOnly, currentOnly, matched: transitions.length, warnings,
  }
}

/** 专家法 LGD：折现后的回收现金流与 EAD 之比。 */
export function expertLgd(recovery: number, ead: number, discountRate = 0): number {
  if (!Number.isFinite(recovery) || !Number.isFinite(ead) || !Number.isFinite(discountRate)) {
    throw new RangeError('recovery, ead and discountRate must be finite')
  }
  if (ead <= 0) return 0
  if (discountRate < 0) throw new RangeError('discountRate must be non-negative')
  const discountedRecovery = Math.max(0, recovery) / (1 + discountRate)
  return Math.min(1, Math.max(0, 1 - discountedRecovery / ead))
}

export function ecl(pd: number, lgd: number, ead: number): number {
  if (![pd, lgd, ead].every(Number.isFinite)) throw new RangeError('pd, lgd and ead must be finite')
  if (pd < 0 || pd > 1 || lgd < 0 || lgd > 1 || ead < 0) throw new RangeError('pd/lgd must be in [0,1] and ead must be non-negative')
  return pd * lgd * ead
}
