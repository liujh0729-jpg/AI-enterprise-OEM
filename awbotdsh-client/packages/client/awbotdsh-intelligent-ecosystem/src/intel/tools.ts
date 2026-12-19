import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { IntelService } from './service.ts'

function json (value: unknown): string {
  const raw = JSON.stringify(value)
  return raw.replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

function jsonValue (value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

/**
 * 结果体积收口：条目裁剪，保留字段语义。
 * 数组超限时包成 { total, items }；同一对象里若已有同名的 total 字段
 * （如 feed 结果自带翻页总数），改用 itemsTotal，避免总数被覆盖成「本页条数」。
 */
export function shrink (value: unknown, maxItems = 20, depth = 0): unknown {
  if (depth > 3) return value
  if (Array.isArray(value)) {
    const sliced = value.slice(0, maxItems).map(item => shrink(item, maxItems, depth + 1))
    if (value.length <= maxItems) return sliced
    return { total: value.length, items: sliced }
  }
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>
    const hasOwnTotal = 'total' in source
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(source)) {
      const shrunk = shrink(item, maxItems, depth + 1)
      if (key === 'items' && hasOwnTotal && shrunk !== null && typeof shrunk === 'object' && !Array.isArray(shrunk) && 'total' in shrunk) {
        const { total, ...rest } = shrunk as Record<string, unknown>
        out[key] = { ...rest, itemsTotal: total }
      } else {
        out[key] = shrunk
      }
    }
    return out
  }
  return value
}

function text (value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined
}

/**
 * 电商情报工具：只读本机库（含共享层同步行）；不访问外部站点。
 * 全部延迟加载，避免挤占模型上下文。
 */
export function intelTools (intel: IntelService): ToolDefinition[] {
  const output = {
    schema: { type: 'json' as const },
    render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: json(value) }],
  }
  return [
    defineTool({
      name: 'intelligent_work_intel_feed',
      description: '按热度与时间衰减排序本机采集的电商内容。中文：支持关键词、平台、标签、时间窗、最低点赞与排序；数据来自本机采集与共享层同步。英文：Rank locally collected ecommerce content by heat and freshness with keyword, platform, tag, window and likes filters.',
      parameters: {
        q: { type: 'string' as const, description: '关键词。' },
        platform: { type: 'string' as const, description: '平台。' },
        tag: { type: 'string' as const, description: '行业或标签。' },
        days: { type: 'number' as const, description: '发布时间窗口（天）。' },
        minLikes: { type: 'number' as const, description: '最低点赞。' },
        sort: { type: 'string' as const, description: 'smart、heat、published、recent。' },
        limit: { type: 'number' as const, description: '条数 1~50。' },
      },
      output,
      deferLoading: true,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；保持 async 以便同步抛错转为拒绝，不改调用方可见时序
      execute: async (args: Record<string, unknown>) => {
        const result = intel.feed({
          q: text(args.q),
          platform: text(args.platform),
          tag: text(args.tag),
          days: text(args.days),
          minLikes: text(args.minLikes),
          sort: text(args.sort) ?? 'smart',
          limit: String(Math.min(50, Math.max(1, Number(args.limit) || 20))),
        })
        return jsonValue({ ok: true, ...shrink(result) as object })
      },
    }),
    defineTool({
      name: 'intelligent_work_intel_digest',
      description: '生成本机数据的电商日报。中文：汇总近 24 小时 Top 内容、平台/标签分布与高互动达人；无新数据时回退最近内容。英文：Build a daily ecommerce digest from local data with top content, platform/tag distribution and top creators.',
      parameters: {},
      output,
      deferLoading: true,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；保持 async 以便同步抛错转为拒绝
      execute: async () => jsonValue({ ok: true, ...shrink(intel.digest()) as object }),
    }),
    defineTool({
      name: 'intelligent_work_intel_creators',
      description: '从本机采集内容聚合达人库。中文：按平台、关键词、排序与收藏筛选，返回内容数、高互动数、最高赞与最新作品。英文：Aggregate creators from locally collected content with platform, keyword, sort and favorite filters.',
      parameters: {
        q: { type: 'string' as const, description: '达人名称或关键词。' },
        platform: { type: 'string' as const, description: '平台。' },
        sort: { type: 'string' as const, description: 'quality、recent、interaction。' },
        page: { type: 'number' as const, description: '页码。' },
      },
      output,
      deferLoading: true,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；保持 async 以便同步抛错转为拒绝
      execute: async (args: Record<string, unknown>) => {
        const result = intel.creators({
          q: text(args.q),
          platform: text(args.platform),
          sort: text(args.sort) ?? 'quality',
          page: String(Math.max(1, Number(args.page) || 1)),
        })
        return jsonValue({ ok: true, ...shrink(result) as object })
      },
    }),
  ]
}
