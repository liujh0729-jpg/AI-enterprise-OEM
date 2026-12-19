import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { isAssetImportKind, normalizeImportRows, ruleMapping, safeMapping } from './import-parser.ts'
import { priceSeriesMetrics, technicalIndicators, concentration } from './math.ts'

function json(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

const output = { schema: { type: 'json' as const }, render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: json(value) }] }

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function numbersOf(value: unknown): number[] {
  return Array.isArray(value) ? value.map(Number).filter(item => Number.isFinite(item)) : []
}

/**
 * 资产研究的纯计算工具：行情指标、技术指标、集中度与表格导入归一化。
 * 只做已算出的指标，不输出目标价或买卖评级。
 */
export function assetTools(): ToolDefinition[] {
  return [
    defineTool({
      name: 'intelligent_work_asset_metrics',
      description: '计算资产价格序列的收益/风险指标与技术指标。中文：传入价格数组，返回年化收益、波动、夏普、回撤、VaR、SMA/EMA/RSI/MACD 等。英文：Compute return/risk and technical indicators from a price series.',
      parameters: { prices: { type: 'array' as const, items: { type: 'number' as const }, required: true, description: '按时间升序的收盘价数组。' } },
      output,
      execute: (args: Record<string, unknown>) => {
        const prices = numbersOf(args.prices)
        const metrics = priceSeriesMetrics(prices)
        const indicators = technicalIndicators(prices)
        return Promise.resolve(jsonValue({
          metrics,
          latest: {
            sma20: indicators.sma20[indicators.sma20.length - 1] ?? null,
            ema20: indicators.ema20[indicators.ema20.length - 1] ?? null,
            rsi14: indicators.rsi14[indicators.rsi14.length - 1] ?? null,
            macd: indicators.macd[indicators.macd.length - 1] ?? null,
            momentum20: indicators.momentum20[indicators.momentum20.length - 1] ?? null,
          },
        }))
      },
    }),
    defineTool({
      name: 'intelligent_work_asset_concentration',
      description: '计算持仓暴露的集中度指标。中文：传入非负权重数组，返回 HHI、Gini、Theil、Atkinson、Shannon、有效资产数、CR1/CR5 与头部占比序列。英文：Compute concentration indices over non-negative exposures.',
      parameters: { weights: { type: 'array' as const, items: { type: 'number' as const }, required: true, description: '各持仓的非负暴露/权重。' } },
      output,
      execute: (args: Record<string, unknown>) => {
        try {
          return Promise.resolve(jsonValue(concentration(numbersOf(args.weights))))
        } catch (error) {
          return Promise.resolve(jsonValue({ ok: false, error: error instanceof Error ? error.message : String(error) }))
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_asset_import_preview',
      description: '把原始表格行按资产导入口径归一化并校验。中文：传入 kind（quotes/valuations/news/credit-loans）、列名、行数据与可选映射，返回标准行、问题清单与汇总；不给映射时按表头别名自动识别。英文：Normalize and validate raw table rows for asset import.',
      parameters: {
        kind: { type: 'string' as const, required: true, enum: ['quotes', 'valuations', 'news', 'credit-loans'], description: '导入类型。' },
        columns: { type: 'array' as const, items: { type: 'string' as const }, required: true, description: '原始表头。' },
        rows: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true }, required: true, description: '原始行（键为表头）。' },
        mapping: { type: 'object' as const, additionalProperties: true, description: '可选：表头 → 标准字段。' },
      },
      output,
      execute: (args: Record<string, unknown>) => {
        const kind = typeof args.kind === 'string' ? args.kind : ''
        if (!isAssetImportKind(kind)) return Promise.resolve(jsonValue({ ok: false, error: 'kind 只接受 quotes / valuations / news / credit-loans' }))
        const columns = Array.isArray(args.columns) ? args.columns.map(String) : []
        const rows = Array.isArray(args.rows) ? args.rows.map(recordOf) : []
        const providedMapping = recordOf(args.mapping)
        // 模型给的映射先按该 kind 的标准字段过滤：直接强转会把未知字段名带进归一化，导致整行被判缺少必填项。
        const explicit = Object.keys(providedMapping).length ? safeMapping(kind, providedMapping) : {}
        const mapping = Object.keys(explicit).length ? explicit : ruleMapping(kind, columns)
        return Promise.resolve(jsonValue(normalizeImportRows(kind, columns, rows, mapping)))
      },
    }),
  ]
}
