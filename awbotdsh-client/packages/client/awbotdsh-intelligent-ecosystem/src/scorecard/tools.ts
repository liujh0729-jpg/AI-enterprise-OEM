import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { absWaterfall, type AbsWaterfallInput } from './abs.ts'
import { buildScorecard } from './engine.ts'

function json(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

const output = { schema: { type: 'json' as const }, render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: json(value) }] }

/** 外部入参里的文本字段：只接受标量，其余用缺省值，避免 `[object Object]` 进模型。 */
function textOr(value: unknown, fallback: string): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return fallback
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function failure(error: unknown): JsonValue {
  return jsonValue({ ok: false, error: error instanceof Error ? error.message : String(error), guidance: '请检查输入字段（样本、特征、标签或瀑布参数）后重试。' })
}

/**
 * 信用建模工具：WOE 评分卡与简化 ABS 瀑布。
 * 只产出方法学结果，不产出任何信贷决策或投资建议。
 */
export function scorecardTools(): ToolDefinition[] {
  return [
    defineTool({
      name: 'intelligent_work_scorecard_build',
      description: '基于样本构建可解释的 WOE 评分卡与逻辑回归。中文：传入样本数组、特征名列表与 0/1 标签字段，返回分箱 WOE/IV、系数、AUC/KS/PSI 指标与逐行分数；样本不足会给出告警。英文：Build an explainable WOE scorecard with logistic regression.',
      parameters: {
        samples: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true }, required: true, description: '样本数组（键为字段名）。' },
        features: { type: 'array' as const, items: { type: 'string' as const }, required: true, description: '参与建模的特征字段名。' },
        label: { type: 'string' as const, required: true, description: '0/1 标签字段名（1 为违约/坏）。' },
        options: { type: 'object' as const, additionalProperties: true, description: '可选参数：bins、l2、seed、trainRatio、testRatio、baseScore、baseOdds、pdo 等。' },
      },
      output,
      execute: (args: Record<string, unknown>) => {
        try {
          const samples = Array.isArray(args.samples) ? args.samples.map(recordOf) : []
          const features = Array.isArray(args.features) ? args.features.map(String) : []
          const model = buildScorecard(samples, features, textOr(args.label, 'label'), recordOf(args.options))
          return Promise.resolve(jsonValue({
            bins: model.bins,
            coefficients: model.coefficients,
            scale: model.scale,
            metrics: model.metrics,
            warnings: model.warnings,
          }))
        } catch (error) {
          return Promise.resolve(failure(error))
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_abs_waterfall',
      description: '简化固定利率顺序偿付 ABS 现金流瀑布。中文：传入资产池余额/利率、期数、摊还方式、违约/早偿/回收率与分层，返回逐期现金流、分层汇总（WAL、IRR）与告警；只做测算不给投资建议。英文：Run a simplified sequential-pay ABS cash flow waterfall.',
      parameters: {
        poolBalance: { type: 'number' as const, required: true, description: '资产池初始余额。' },
        poolRate: { type: 'number' as const, required: true, description: '资产池年化利率（0-1）。' },
        periods: { type: 'number' as const, required: true, description: '期数（月）。' },
        amortization: { type: 'string' as const, enum: ['amortizing', 'bullet'], description: '摊还方式，默认 amortizing。' },
        defaultRate: { type: 'number' as const, description: '年化违约率（0-1）。' },
        prepaymentRate: { type: 'number' as const, description: '年化早偿率（0-1）。' },
        recoveryRate: { type: 'number' as const, description: '违约回收率（0-1）。' },
        tranches: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true }, required: true, description: '分层：[{ name, balance, rate, seniority }]。' },
        ocTrigger: { type: 'number' as const, description: '可选 OC 触发线。' },
        defaultTrigger: { type: 'number' as const, description: '可选累计违约触发线。' },
      },
      output,
      execute: (args: Record<string, unknown>) => {
        try {
          const input: AbsWaterfallInput = {
            poolBalance: Number(args.poolBalance),
            poolRate: Number(args.poolRate),
            periods: Number(args.periods),
            amortization: args.amortization === 'bullet' ? 'bullet' : 'amortizing',
            defaultRate: Number(args.defaultRate ?? 0),
            prepaymentRate: Number(args.prepaymentRate ?? 0),
            recoveryRate: Number(args.recoveryRate ?? 0),
            tranches: Array.isArray(args.tranches)
              ? args.tranches.map((item) => {
                const row = recordOf(item)
                return {
                  name: textOr(row.name, ''),
                  balance: Number(row.balance ?? 0),
                  rate: Number(row.rate ?? 0),
                  seniority: Number(row.seniority ?? 0),
                }
              })
              : [],
            ...(args.ocTrigger === undefined ? {} : { ocTrigger: Number(args.ocTrigger) }),
            ...(args.defaultTrigger === undefined ? {} : { defaultTrigger: Number(args.defaultTrigger) }),
          }
          const result = absWaterfall(input)
          return Promise.resolve(jsonValue({
            tranches: result.tranches,
            pool: result.pool,
            warnings: result.warnings,
            periods: result.periods.map(period => ({
              period: period.period,
              beginBalance: period.beginBalance,
              endBalance: period.endBalance,
              ocRatio: period.ocRatio,
              cumDefaultRate: period.cumulativeDefaultRate,
            })),
          }))
        } catch (error) {
          return Promise.resolve(failure(error))
        }
      },
    }),
  ]
}
