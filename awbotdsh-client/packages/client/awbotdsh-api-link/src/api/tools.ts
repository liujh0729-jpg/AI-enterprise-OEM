/**
 * 接口能力的 Agent 工具面：5 个工具覆盖 12 个新媒体查询接口。
 *
 * 只注册 5 个而不是 12 个：`platform` 作参数，方言映射集中在 `matrix.ts`，
 * 省 Agent 工具位也让选型说明只写一处。每个查询工具都可临时用 `billing` 覆盖默认通道；
 * description 必须把「按次扣费、空结果与翻页各算一次」写清楚，避免无脑翻页。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { MediaApiService } from './service.ts'
import type { DiscoveredInterface, MediaOperation } from './types.ts'
import { strOf } from '../narrow.ts'

function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

/** 规范值渲染成 JSON，成本说明单独占末尾一行，便于 Agent 原样转述给用户。 */
const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => {
    const row = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
    const { cost_note: costNote, ...rest } = row
    const text = JSON.stringify(rest)
    return [{ type: 'text' as const, text: typeof costNote === 'string' && costNote ? `${text}\n${costNote}` : text }]
  },
}

const PLATFORM = { type: 'string' as const, required: true as const, enum: ['xhs', 'dy', 'wx', 'google'], description: '目标平台：xhs=小红书，dy=抖音，wx=微信公众号，google=Google 网页搜索（仅 search，经平台 API 广场转发）。' }
const BILLING = { type: 'string' as const, enum: ['points', 'awcoin'], description: '付费通道覆盖：points=平台积分，走本站 API 广场、扣平台积分；awcoin=AIPDD 直连，用用户自己绑定的 sk- Key 直连上游、按次扣上游 AWcoin，平台不经手。省略时取用户在「设置 → 接口能力」里的默认通道。缺凭据的通道会直接报错并给出引导，绝不自动改用另一条通道扣钱。' }
const CURSOR = { type: 'string' as const, description: '把上一页返回的 next_cursor 原样传入取下一页。**续页每页单独计一次费**，只有用户明确要更多结果时才传。' }
const ID_FIELD = { type: 'string' as const, description: '内容 ID：小红书 note_id、抖音 aweme_id。与 url 二选一。' }
const URL_FIELD = { type: 'string' as const, description: '内容链接：小红书/抖音的笔记或作品链接；公众号只认 mp.weixin.qq.com 文章链接。与 id 二选一。' }
const PARENT_ID = { type: 'string' as const, description: '楼中楼：传一级评论的 id 查它下面的回复；省略则查一级评论。' }

/**
 * 接口能力的工具定义。
 * @param service - 已装配的 Host 服务。
 * @returns 5 个工具：4 个查询 + 1 个只读状态。
 */
export function mediaTools(service: MediaApiService): ToolDefinition[] {
  const run = (tool: string, operation: MediaOperation) => async (
    args: Record<string, unknown>,
    exec: { signal: AbortSignal },
  ): Promise<JsonValue> => jsonValue(await service.call(tool, args.platform, operation, args, args.billing, exec.signal))
  return [
    defineTool({
      name: 'media_search',
      description: '按关键词搜索小红书 / 抖音 / 公众号的公开内容。中文：按次扣费——每次成功查询计一次，**空结果同样计一次，游标续页每页再计一次**；返回带 next_cursor 时先问用户要不要下一页，不要自己连着翻。公众号可加 type=account 搜账号。英文: Keyword search across xiaohongshu, douyin and WeChat articles; billed per successful query, and empty results and each cursor page bill again.',
      parameters: {
        platform: PLATFORM,
        keyword: { type: 'string' as const, required: true, description: '搜索关键词。' },
        type: { type: 'string' as const, enum: ['article', 'account'], description: '仅公众号：article=搜文章（默认），account=搜公众号账号（返回的 username 以 gh_ 开头，可转 media_account_posts）。' },
        cursor: CURSOR,
        billing: BILLING,
      },
      output,
      execute: run('media_search', 'search'),
    }),
    defineTool({
      name: 'media_post',
      description: '读取单条内容详情：小红书笔记 / 抖音作品 / 公众号文章。中文：按次扣费，空结果也计一次；id 与 url 二选一，公众号只认 url（见返回的 dialect.notices）；已知是视频笔记再带 include_video_url。英文: Read one note, aweme or article detail; billed per call.',
      parameters: {
        platform: PLATFORM,
        id: ID_FIELD,
        url: URL_FIELD,
        include_video_url: { type: 'boolean' as const, description: '仅小红书：需要视频播放地址时传 true，否则不查播放地址。' },
        billing: BILLING,
      },
      output,
      execute: run('media_post', 'detail'),
    }),
    defineTool({
      name: 'media_account_posts',
      description: '列出一个账号发布过的内容：小红书博主笔记 / 抖音作者作品 / 公众号文章。中文：按次扣费，续页每页再计一次；account_id 的上游字段随平台不同——小红书 user_id、抖音 sec_user_id（在搜索结果列表项里叫 sec_uid，同一个值）、公众号 gh_ 开头的 username。英文: List the items published by one account; billed per call and per page.',
      parameters: {
        platform: PLATFORM,
        account_id: { type: 'string' as const, required: true, description: '账号 ID：小红书 user_id / 抖音 sec_user_id（列表项里的 sec_uid）/ 公众号 username（gh_ 开头）。' },
        cursor: CURSOR,
        billing: BILLING,
      },
      output,
      execute: run('media_account_posts', 'account_list'),
    }),
    defineTool({
      name: 'media_comments',
      description: '读取一条内容的评论。中文：按次扣费，空结果与续页各计一次；抖音只认 aweme_id（不支持链接），公众号只认 url 且**只返回精选评论、不是全量评论**，向用户复述时必须照这个口径说；parent_id 查楼中楼，公众号还可带 comment_id 省一次文章读取。英文: Read comments; Douyin accepts aweme_id only, and WeChat returns selected comments only, never the full list.',
      parameters: {
        platform: PLATFORM,
        id: ID_FIELD,
        url: URL_FIELD,
        parent_id: PARENT_ID,
        comment_id: { type: 'string' as const, description: '仅公众号：取自文章详情的 data.content.comment_id。' },
        cursor: CURSOR,
        billing: BILLING,
      },
      output,
      execute: run('media_comments', 'comments'),
    }),
    defineTool({
      name: 'media_status',
      description: '查看新媒体接口的两条付费通道是否可用（只读，不发起任何扣费查询）。中文：返回平台配对状态、API 广场是否启用、平台 ek_ Key 与上游 sk- Key 是否齐备（只回掩码，永不回显明文）、当前默认通道、平台积分余额与上游 AWcoin 余额、最近调用与扣费记录。跑 media_* 之前先看它：哪条通道不可用就按 reason 指路，不要擅自改用另一条通道重试。英文: Report both billing channels, balances and recent billed calls without spending any credit.',
      parameters: {
        refresh: { type: 'boolean' as const, description: 'true 时向平台重新读取一次 API 广场配置；默认用 5 分钟内的缓存。' },
      },
      output,
      execute: async (args: Record<string, unknown>): Promise<JsonValue> => {
        const status = await service.status(args.refresh === true)
        return jsonValue({
          ...status,
          // 明文 Key 永不出现在返回值里：面板与 Agent 都只拿掩码与凭据引用。
          notice: '两条通道互不兜底：积分通道不可用时报错并指路，不会改扣用户自己的上游钱包；'
            + 'AIPDD 直连由上游按次扣费，平台不落账、不可对账。',
          guidance: status.channels.filter(channel => !channel.available)
            .map(channel => `${channel.label}：${channel.reason || '不可用'}`),
        })
      },
    }),
  ]
}

/** 发现接口的工具名：`media_api_<platform>_<operation>`，同一接口只注册一次。 */
export function discoveredToolName(entry: DiscoveredInterface): string {
  return `media_api_${entry.platform}_${entry.operation}`.replace(/[^A-Za-z0-9_]/g, '_')
}

/**
 * 平台发现到、本地矩阵没有的接口的工具定义。
 * @param service - 已装配的 Host 服务。
 * @param entry - 发现条目；本地矩阵已有同一接口时由调用方跳过。
 * @returns 一个工具：按目录路径调用，参数是上游字段名（Google 搜索为 q）。
 */
export function discoveredTool(service: MediaApiService, entry: DiscoveredInterface): ToolDefinition {
  const name = discoveredToolName(entry)
  return defineTool({
    name,
    description: `平台 API 广场发现的接口：${entry.name || entry.templateKey}（${entry.platform}/${entry.operation}，${entry.method} ${entry.path}）。按次计费，单价 ${String(entry.unitPoints)} 积分/次；空结果同样计一次。`,
    parameters: entry.platform === 'google'
      ? {
          q: { type: 'string' as const, required: true, description: '搜索关键词。' },
          billing: BILLING,
        }
      : {
          args: { type: 'object' as const, additionalProperties: true as const, description: '上游请求参数（字段名以平台目录为准）。' },
          billing: BILLING,
        },
    output,
    execute: async (args: Record<string, unknown>, exec: { signal: AbortSignal }): Promise<JsonValue> => {
      const requested = entry.platform === 'google'
        ? { q: strOf(args.q) }
        : (args.args !== null && typeof args.args === 'object' ? args.args as Record<string, unknown> : {})
      return jsonValue(await service.callDiscovered(name, entry, requested, args.billing, exec.signal))
    },
  })
}

/** 供状态与测试引用：工具名到操作的对应，避免拼错工具名。 */
export const MEDIA_TOOL_OPERATIONS: Record<string, MediaOperation> = {
  media_search: 'search',
  media_post: 'detail',
  media_account_posts: 'account_list',
  media_comments: 'comments',
}
