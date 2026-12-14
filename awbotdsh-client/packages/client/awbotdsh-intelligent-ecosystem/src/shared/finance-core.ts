/**
 * GENERATED FILE — do not edit.
 *
 * 由根包 packages/finance-core/src 镜像生成。仓库根与 awbotdsh-client 是两个独立 pnpm workspace，
 * 插件不能 `workspace:*` 依赖根包，所以唯一真源在根包，本文件只是构建期镜像。
 * 重新生成：node awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem/scripts/sync-finance-core.mjs
 * 一致性由 tests/finance-core-sync.host.spec.ts 校验（--check）。
 *
 * sources:
 *   packages/finance-core/src/abs-waterfall.ts
 * source-sha256: bf8156a71c917889ab5ddf7666eb47ad525c80d14dfe4f04cde8fccbdd668868
 */

/**
 * 简化固定利率顺序偿付 ABS 现金流瀑布。
 *
 * 纯函数：输入资产池与分层参数，输出逐期现金流、分层汇总与告警；不做任何投资建议。
 * 本金写在它实际偿付的期数上：cashFlows[0] 是初始流出，cashFlows[period] 是该期利息、本金与残余分配。
 */

export type AbsTrancheInput = { name: string; balance: number; rate: number; seniority: number }

export type AbsWaterfallInput = {
  poolBalance: number
  poolRate: number
  periods: number
  amortization: 'amortizing' | 'bullet'
  defaultRate: number
  prepaymentRate: number
  recoveryRate: number
  tranches: AbsTrancheInput[]
  feePerPeriod?: number
  ocTrigger?: number
  defaultTrigger?: number
}

export type TranchePeriodFlow = {
  name: string
  beginBalance: number
  interestDue: number
  interest: number
  principal: number
  residual: number
  writeDown: number
  endBalance: number
}

export type AbsPeriod = {
  period: number
  beginBalance: number
  interest: number
  scheduledPrincipal: number
  prepayment: number
  default: number
  recovery: number
  loss: number
  fees: number
  collections: number
  principalCollections: number
  availableCash: number
  trancheInterest: number
  tranchePrincipal: number
  residual: number
  reserve: number
  endBalance: number
  cumulativeDefaultRate: number
  ocRatio: number | null
  ocTriggered: boolean
  defaultTriggered: boolean
  cashFlowCheck: number
  poolCheck: number
  tranches: TranchePeriodFlow[]
}

export type AbsTrancheSummary = {
  name: string
  seniority: number
  initialBalance: number
  endingBalance: number
  interest: number
  principal: number
  residual: number
  writeDown: number
  loss: number
  lossRate: number
  wal: number
  yield: number | null
  cashFlows: number[]
}

export type AbsWaterfallResult = {
  periods: AbsPeriod[]
  tranches: AbsTrancheSummary[]
  pool: {
    initialBalance: number
    endingBalance: number
    interest: number
    scheduledPrincipal: number
    prepayment: number
    default: number
    recovery: number
    loss: number
    maxCashFlowError: number
  }
  warnings: string[]
}

function finiteNonNegative(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`${label} must be finite and non-negative`)
  return value
}

/** 年度化 IRR：cashFlows[0] 是投资流出，其后为本息偿付；无解返回 null。 */
function annualIrr(cashFlows: readonly number[]): number | null {
  const first = cashFlows.at(0)
  if (cashFlows.length < 2 || first === undefined || first >= 0 || !cashFlows.slice(1).some(value => value > 0)) return null
  const npv = (rate: number): number => cashFlows.reduce((sum, cashFlow, index) => sum + cashFlow / (1 + rate) ** index, 0)
  let lower = -0.9999
  let upper = 1
  while (npv(upper) > 0 && upper < 1024) upper *= 2
  if (npv(lower) * npv(upper) > 0) return null
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const middle = (lower + upper) / 2
    if (npv(lower) * npv(middle) <= 0) upper = middle
    else lower = middle
  }
  return ((lower + upper) / 2) * 12
}

/**
 * 简化固定利率顺序偿付 ABS 现金流瀑布。
 * @param input 资产池与分层参数。
 * @returns 逐期瀑布、分层汇总与告警。
 */
export function absWaterfall(input: AbsWaterfallInput): AbsWaterfallResult {
  const config = input
  const warnings: string[] = []
  const poolBalance = finiteNonNegative(config.poolBalance, 'poolBalance')
  const poolRate = finiteNonNegative(config.poolRate, 'poolRate')
  const periods = Math.max(1, Math.floor(config.periods))
  if (!Number.isFinite(config.periods) || periods !== config.periods) warnings.push('期数已取整为整数')
  if (periods > 1200) warnings.push('期数超过 1200，已按输入继续计算但可能较慢')
  const defaultRate = Math.min(1, finiteNonNegative(config.defaultRate, 'defaultRate'))
  const prepaymentRate = Math.min(1, finiteNonNegative(config.prepaymentRate, 'prepaymentRate'))
  const recoveryRate = Math.min(1, finiteNonNegative(config.recoveryRate, 'recoveryRate'))
  const feePerPeriod = finiteNonNegative(config.feePerPeriod ?? 0, 'feePerPeriod')
  if (config.defaultRate > 1 || config.prepaymentRate > 1 || config.recoveryRate > 1) warnings.push('违约、提前还款或回收率超过 100%，已限制为 100%')
  if (config.tranches.length === 0) warnings.push('没有分层，所有现金进入储备账户')
  if (config.tranches.length > 10) warnings.push('分层超过 10 层，简化瀑布可能无法表达复杂优先级')

  const tranches = config.tranches
    .map((tranche, index) => ({
      name: tranche.name || `Tranche ${index + 1}`,
      initialBalance: finiteNonNegative(tranche.balance, 'tranche.balance'),
      balance: finiteNonNegative(tranche.balance, 'tranche.balance'),
      rate: finiteNonNegative(tranche.rate, 'tranche.rate'),
      seniority: Number.isFinite(tranche.seniority) ? tranche.seniority : index + 1,
      order: index,
      interest: 0,
      principal: 0,
      residual: 0,
      writeDown: 0,
      principalTime: 0,
      cashFlows: [-finiteNonNegative(tranche.balance, 'tranche.balance')],
    }))
    .sort((a, b) => a.seniority - b.seniority || a.order - b.order)
  const seniorities = new Set(tranches.map(tranche => tranche.seniority))
  if (seniorities.size !== tranches.length) warnings.push('存在相同 seniority，按输入顺序处理同层分层')
  const trancheTotal = tranches.reduce((sum, tranche) => sum + tranche.initialBalance, 0)
  if (trancheTotal === 0 && poolBalance > 0) warnings.push('分层初始余额合计为 0')
  if (Math.abs(trancheTotal - poolBalance) > Math.max(1, poolBalance * 1e-8)) {
    warnings.push('分层余额合计与资产池余额不一致，可能产生储备或损失分摊差异')
  }

  const outputPeriods: AbsPeriod[] = []
  let remainingPool = poolBalance
  let cumulativeDefault = 0
  let maxCashFlowError = 0
  for (let period = 1; period <= periods; period += 1) {
    const beginBalance = remainingPool
    const monthlyRate = poolRate / 12
    const defaultAmount = Math.min(beginBalance, beginBalance * (defaultRate / 12))
    cumulativeDefault += defaultAmount
    const afterDefault = beginBalance - defaultAmount
    const prepayment = Math.min(afterDefault, afterDefault * (prepaymentRate / 12))
    const interest = beginBalance * monthlyRate
    let scheduledPrincipal = 0
    if (beginBalance > 0) {
      if (period === periods) {
        scheduledPrincipal = afterDefault - prepayment
      } else if (config.amortization === 'amortizing') {
        const remainingPeriods = periods - period + 1
        const payment =
          monthlyRate > 0
            ? (beginBalance * monthlyRate) / (1 - (1 + monthlyRate) ** -remainingPeriods)
            : beginBalance / remainingPeriods
        scheduledPrincipal = Math.min(afterDefault - prepayment, Math.max(0, payment - interest))
      }
    }
    const recovery = defaultAmount * recoveryRate
    const loss = defaultAmount - recovery
    remainingPool = Math.max(0, beginBalance - defaultAmount - prepayment - scheduledPrincipal)
    const collections = interest + scheduledPrincipal + prepayment + recovery
    const principalCollections = scheduledPrincipal + prepayment + recovery
    const fees = Math.min(collections, feePerPeriod)
    let availableCash = collections - fees
    const totalTrancheBalance = tranches.reduce((sum, tranche) => sum + tranche.balance, 0)
    const ocRatio = totalTrancheBalance > 0 ? remainingPool / totalTrancheBalance : null
    const cumulativeDefaultRate = poolBalance > 0 ? cumulativeDefault / poolBalance : 0
    const ocTriggered = config.ocTrigger !== undefined && ocRatio !== null && ocRatio < config.ocTrigger
    const defaultTriggered = config.defaultTrigger !== undefined && cumulativeDefaultRate > config.defaultTrigger
    if (ocTriggered || defaultTriggered) {
      warnings.push(`第 ${period} 期触发${ocTriggered ? ' OC' : ''}${defaultTriggered ? ' 累计违约' : ''}线，本金按顺序加速偿还`)
    }
    const trancheFlows: TranchePeriodFlow[] = tranches.map(tranche => ({
      name: tranche.name,
      beginBalance: tranche.balance,
      interestDue: tranche.balance * (tranche.rate / 12),
      interest: 0,
      principal: 0,
      residual: 0,
      writeDown: 0,
      endBalance: tranche.balance,
    }))
    const payInterest = (start: number, end = tranches.length): void => {
      for (let index = start; index < end; index += 1) {
        const tranche = tranches[index]
        const flow = trancheFlows[index]
        if (!tranche || !flow) continue
        const paid = Math.min(availableCash, flow.interestDue)
        availableCash -= paid
        tranche.interest += paid
        flow.interest += paid
      }
    }
    const payPrincipal = (start: number, end = tranches.length): void => {
      for (let index = start; index < end; index += 1) {
        const tranche = tranches[index]
        const flow = trancheFlows[index]
        if (!tranche || !flow) continue
        const principal = Math.min(tranche.balance, availableCash)
        tranche.balance -= principal
        tranche.principal += principal
        tranche.principalTime += period * principal
        tranche.cashFlows[period] = (tranche.cashFlows[period] ?? 0) + principal
        flow.principal = principal
        flow.endBalance = tranche.balance
        availableCash -= principal
      }
    }
    if (ocTriggered || defaultTriggered) {
      payInterest(0, 1)
      payPrincipal(0, 1)
      payInterest(1)
      payPrincipal(1)
    } else {
      payInterest(0)
      payPrincipal(0)
    }

    let residual = 0
    let reserve = 0
    const equity = tranches.find(tranche => /equity|股权/i.test(tranche.name)) ?? tranches[tranches.length - 1]
    if (equity && availableCash > 0) {
      residual = availableCash
      equity.residual += residual
      equity.cashFlows[period] = (equity.cashFlows[period] ?? 0) + residual
      const equityFlow = trancheFlows.find(flow => flow.name === equity.name)
      if (equityFlow) equityFlow.residual += residual
      availableCash = 0
    } else if (availableCash > 0) {
      reserve = availableCash
      availableCash = 0
    }

    if (period === periods) {
      for (let index = 0; index < tranches.length; index += 1) {
        const tranche = tranches[index]
        const flow = trancheFlows[index]
        if (!tranche || !flow) continue
        const writeDown = tranche.balance
        tranche.balance = 0
        tranche.writeDown += writeDown
        flow.writeDown = writeDown
        flow.endBalance = 0
      }
    }
    for (let index = 0; index < tranches.length; index += 1) {
      const tranche = tranches[index]
      const flow = trancheFlows[index]
      if (!tranche || !flow) continue
      flow.endBalance = tranche.balance
      tranche.cashFlows[period] = (tranche.cashFlows[period] ?? 0) + flow.interest
    }

    const trancheInterest = trancheFlows.reduce((sum, flow) => sum + flow.interest, 0)
    const tranchePrincipal = trancheFlows.reduce((sum, flow) => sum + flow.principal, 0)
    const cashFlowCheck = collections - fees - trancheInterest - tranchePrincipal - residual - reserve
    const poolCheck = beginBalance - remainingPool - defaultAmount - prepayment - scheduledPrincipal
    maxCashFlowError = Math.max(maxCashFlowError, Math.abs(cashFlowCheck))
    outputPeriods.push({
      period,
      beginBalance,
      interest,
      scheduledPrincipal,
      prepayment,
      default: defaultAmount,
      recovery,
      loss,
      fees,
      collections,
      principalCollections,
      availableCash: collections - fees,
      trancheInterest,
      tranchePrincipal,
      residual,
      reserve,
      endBalance: remainingPool,
      cumulativeDefaultRate,
      ocRatio,
      ocTriggered,
      defaultTriggered,
      cashFlowCheck,
      poolCheck,
      tranches: trancheFlows,
    })
  }

  if (remainingPool > 1e-8) warnings.push('计算期末资产池仍有余额，请检查摊还参数')
  const trancheSummaries: AbsTrancheSummary[] = tranches.map(tranche => ({
    name: tranche.name,
    seniority: tranche.seniority,
    initialBalance: tranche.initialBalance,
    endingBalance: tranche.balance,
    interest: tranche.interest,
    principal: tranche.principal,
    residual: tranche.residual,
    writeDown: tranche.writeDown,
    loss: tranche.writeDown,
    lossRate: tranche.initialBalance > 0 ? tranche.writeDown / tranche.initialBalance : 0,
    wal: tranche.principal > 0 ? tranche.principalTime / tranche.principal / 12 : 0,
    yield: annualIrr(tranche.cashFlows),
    cashFlows: tranche.cashFlows,
  }))
  return {
    periods: outputPeriods,
    tranches: trancheSummaries,
    pool: {
      initialBalance: poolBalance,
      endingBalance: remainingPool,
      interest: outputPeriods.reduce((sum, period) => sum + period.interest, 0),
      scheduledPrincipal: outputPeriods.reduce((sum, period) => sum + period.scheduledPrincipal, 0),
      prepayment: outputPeriods.reduce((sum, period) => sum + period.prepayment, 0),
      default: outputPeriods.reduce((sum, period) => sum + period.default, 0),
      recovery: outputPeriods.reduce((sum, period) => sum + period.recovery, 0),
      loss: outputPeriods.reduce((sum, period) => sum + period.loss, 0),
      maxCashFlowError,
    },
    warnings: [...new Set(warnings)],
  }
}

/** absWaterfall 的别名，保留既有调用名。 */
export const runAbsWaterfall = absWaterfall
