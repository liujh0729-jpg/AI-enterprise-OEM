import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { isP2PError } from '../bigdata/public.ts'
import type { ProspectService } from './service.ts'

function json (value: unknown): string {
  const raw = JSON.stringify(value)
  return raw.replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

function jsonValue (value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

function recordOf (value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function failure (error: unknown): JsonValue {
  if (isP2PError(error)) {
    return jsonValue({ ok: false, error_code: error.code, error_message: error.message, guidance: error.guidance('zh'), guidance_en: error.guidance('en') })
  }
  return jsonValue({ ok: false, error_code: 'PROSPECT_ERROR', error_message: error instanceof Error ? error.message : String(error), guidance: '请在「智慧分析 · 潜客数据挖掘」检查数据集与筛选条件后重试。' })
}

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: json(value) }],
}

function text (value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function num (value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 潜客池按保守上限返回：只给最近条目与总数，避免整库（服务上限 5000 条）挤占上下文。
 * 列表仍是数组，追加 prospectTotal 说明被保留的总数。
 */
function boundedPool (state: Record<string, unknown>, limit = 20): JsonValue {
  const pool = Array.isArray(state.prospects) ? state.prospects : []
  return jsonValue({ ...state, prospects: pool.slice(0, limit), prospectTotal: pool.length })
}

/**
 * 潜客数据挖掘工具：查询共享大数据分片（P2P）并沉淀、评分、生成触达话术。
 * 查询闸门由 bigdata 服务统一执行，未完成分片存储与做种义务时不降级、不伪造。
 */
export function prospectTools (service: ProspectService): ToolDefinition[] {
  return [
    defineTool({
      name: 'intelligent_work_prospect_datasets',
      description: '列出可用于潜客数据挖掘的共享大数据集与筛选字段，并返回当前 P2P 义务状态。中文：挖掘前先看数据集与可用性。英文：List shared datasets and filter fields available for prospect mining, with P2P duty status.',
      parameters: {},
      output,
      // 只回数据集与义务状态：本地潜客池由 intelligent_work_prospect_leads(list) 按上限读取。
      execute: () => Promise.resolve(jsonValue(service.datasets())),
    }),
    defineTool({
      name: 'intelligent_work_prospect_mine',
      description: '从共享大数据分片挖掘潜客。中文：dataset 取 intelligent_work_prospect_datasets 的结果，filters 的键必须在该数据集 filter_fields 内；返回映射后的候选潜客行。英文：Mine prospects from a shared dataset using whitelisted filters; returns mapped candidate rows.',
      parameters: {
        dataset: { type: 'string' as const, required: true, description: '数据集 key。' },
        filters: { type: 'object' as const, additionalProperties: true, description: '筛选条件，键必须在数据集的 filter_fields 内。' },
        limit: { type: 'number' as const, description: '返回条数 1-2000，默认 100。' },
        scene: { type: 'string' as const, description: '本轮业务场景（例如「寻找美国医疗器械采购负责人」）。' },
      },
      output,
      // 单次最多 2000 行，属于大结果集：延迟加载，避免声明与结果常驻挤占上下文。
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        try {
          return jsonValue(await service.mine({
            dataset: text(args.dataset),
            filters: recordOf(args.filters),
            limit: num(args.limit) || 100,
            scene: text(args.scene),
          }))
        } catch (error) {
          return failure(error)
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_prospect_leads',
      description: '管理本地潜客池：保存挖掘结果、AI 评分、生成触达话术、更新状态或删除。中文：save 需要 rows（intelligent_work_prospect_mine 的 rows）；list 只返回最近 20 条，prospectTotal 是池内总数。英文：Save mined rows, score, draft outreach, update status, or delete local prospects; list returns the latest 20 rows plus prospectTotal.',
      parameters: {
        action: { type: 'string' as const, enum: ['list', 'save', 'score', 'outreach', 'update', 'remove'], description: '操作，默认 list' },
        id: { type: 'number' as const, description: '潜客 id' },
        rows: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true }, description: 'save 的候选行（来自 intelligent_work_prospect_mine.rows）' },
        scene: { type: 'string' as const, description: 'score 的业务场景' },
        channel: { type: 'string' as const, enum: ['EMAIL', 'PHONE', 'WECHAT', 'LINKEDIN', 'OTHER'], description: 'outreach 渠道' },
        goal: { type: 'string' as const, description: 'outreach 目标' },
        status: { type: 'string' as const, enum: ['NEW', 'CONTACTED', 'REPLIED', 'QUALIFIED', 'IGNORED'], description: 'update 的状态' },
        notes: { type: 'string' as const, description: 'update 的备注' },
        parserSelection: { type: 'object' as const, additionalProperties: true, description: 'score / outreach 本次使用的模型 { provider, model }；省略用默认模型' },
      },
      output,
      execute: async (args: Record<string, unknown>) => {
        const action = text(args.action) || 'list'
        try {
          if (action === 'list') return boundedPool(service.state())
          if (action === 'save') {
            return jsonValue(await service.save({
              rows: Array.isArray(args.rows)
                ? args.rows.map((row) => {
                  const item = recordOf(row)
                  return {
                    dataset: text(item.dataset),
                    datasetLabel: text(item.datasetLabel),
                    scene: text(item.scene),
                    payload: recordOf(item.payload),
                  }
                })
                : [],
            }))
          }
          const id = num(args.id)
          // 缺 id 时不能落到 id=0：那会让 update/remove 静默操作一个不存在的潜客。
          if ((action === 'score' || action === 'outreach' || action === 'update' || action === 'remove') && !id) {
            return jsonValue({ ok: false, error_code: 'PROSPECT_BAD_ID', error_message: `${action} 需要正整数 id`, guidance: '先 action=list 取潜客 id，再重试。' })
          }
          if (action === 'score') {
            return jsonValue(await service.score({ id, scene: text(args.scene), parserSelection: args.parserSelection }))
          }
          if (action === 'outreach') {
            return jsonValue(await service.outreach({
              id, channel: text(args.channel), goal: text(args.goal), parserSelection: args.parserSelection,
            }))
          }
          if (action === 'update') return jsonValue(await service.update({ id, status: text(args.status), notes: args.notes }))
          if (action === 'remove') return jsonValue(await service.remove({ id }))
          return jsonValue({ ok: false, error_code: 'PROSPECT_BAD_ACTION', error_message: `未知操作：${action}`, guidance: 'action 只接受 list/save/score/outreach/update/remove。' })
        } catch (error) {
          return failure(error)
        }
      },
    }),
  ]
}
