import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { BigDataService } from './service.ts'
import { failureMessage, isP2PError } from './errors.ts'

function json(value: unknown): string {
  const raw = JSON.stringify(value)
  return raw.replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

/** 工具失败也要可行动：带错误码与中英文指引。 */
function toolFailure(error: unknown): JsonValue {
  if (isP2PError(error)) {
    return jsonValue({ ok: false, error_code: error.code, error_message: error.message, guidance: error.guidance('zh'), guidance_en: error.guidance('en') })
  }
  return jsonValue({ ok: false, error_code: 'BIGDATA_ERROR', error_message: failureMessage(error), guidance: '请到「应用基础设置 → P2P 设置」查看状态并同步后重试。' })
}

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: json(value) }],
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/**
 * 大数据工具面：先看数据集与库存，再查询；贡献数据走 bigdata_report。
 * 所有调用都进 service 闸门——未完成分片存储与运营义务时返回可行动错误，不降级。
 */
export function bigdataTools(service: BigDataService): ToolDefinition[] {
  return [
    defineTool({
      name: 'bigdata_datasets',
      description: '列出共享大数据集：字段、筛选项、分片覆盖与本机水位。中文：查询前先看有哪些数据集、能按哪些字段过滤、本机是否已有分片。英文：List shared big-data datasets with columns, allowed filters, shard coverage and local watermarks.',
      parameters: {},
      output,
      execute: () => Promise.resolve(jsonValue(service.datasets())),
    }),
    defineTool({
      name: 'bigdata_query',
      description: '查询已加入的共享数据集。中文：需要 dataset 与 filters（字段必须在数据集的筛选项白名单内），limit 1~2000；结果行带 id/prov_type/prov_ts。先履行分片存储与做种义务才能用。英文：Query a joined shared dataset with whitelisted filters and limit 1~2000; rows carry id/prov_type/prov_ts. Requires local shard storage and seeding duty.',
      parameters: {
        dataset: { type: 'string' as const, required: true, description: '数据集 key，见 bigdata_datasets。' },
        filters: { type: 'object' as const, additionalProperties: true, description: '筛选条件对象，键必须是该数据集的 filter_fields；文本按模糊匹配，数值按精确匹配。' },
        limit: { type: 'number' as const, description: '返回条数 1~2000，默认按设置。' },
        scene: { type: 'string' as const, description: '用途声明；联机查询必填，本机查询可省略。' },
      },
      output,
      // 单次最多 2000 行，属于大结果集：延迟加载，避免声明与结果常驻挤占上下文。
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        try {
          return jsonValue(await service.query({
            dataset: args.dataset,
            filters: recordOf(args.filters),
            limit: args.limit,
            scene: args.scene,
          }, 'tool'))
        } catch (error) {
          return toolFailure(error)
        }
      },
    }),
    defineTool({
      name: 'bigdata_shard_status',
      description: '查看本机大数据库存与义务状态：持有分片、声明、下载队列、完整性复核与当前 entitlements。中文：入网/补种/排查权限被拒时先用它。英文：Show local shard holdings, declarations, download queue, integrity checks and current entitlements.',
      parameters: {},
      output,
      execute: () => Promise.resolve(jsonValue(service.shardStatus())),
    }),
    defineTool({
      name: 'bigdata_report',
      description: '把一条数据贡献到共享网络（先入本机收件箱，是否上报取决于回流开关）。中文：必须提供 dataset、payload 与 provenance（source_type、collection_method、legal_confirm），缺声明会被拒绝。英文：Contribute one record; it enters the local inbox first and is uploaded only when contribution is enabled. Provenance is mandatory.',
      parameters: {
        dataset: { type: 'string' as const, required: true, description: '目标数据集 key。' },
        payload: { type: 'object' as const, additionalProperties: true, required: true, description: '业务字段对象，列名以数据集 Registry 为准。' },
        op: { type: 'string' as const, enum: ['insert', 'upsert'], description: '写入方式，默认 upsert。' },
        natural_key: { type: 'string' as const, description: '自然键，例如「企业名称+website」。' },
        provenance: { type: 'object' as const, additionalProperties: true, required: true, description: '来源声明：source_type、collection_method（一句话）、source_urls、legal_confirm=true。' },
      },
      output,
      execute: async (args: Record<string, unknown>) => {
        try {
          return jsonValue(await service.report({
            dataset: args.dataset,
            payload: recordOf(args.payload),
            op: args.op,
            natural_key: args.natural_key,
            provenance: recordOf(args.provenance),
          }))
        } catch (error) {
          return toolFailure(error)
        }
      },
    }),
    defineTool({
      name: 'bigdata_network_stats',
      description: '查看共享网络聚合规模：各数据集分片数/行数/字节、缓存过的成员数与吊销数、今日服务统计。中文：只给聚合值，不含任何成员实名。英文：Aggregate network size per dataset with today\'s service stats; no peer identities are exposed.',
      parameters: {},
      output,
      execute: () => Promise.resolve(jsonValue(service.networkStats())),
    }),
  ]
}
