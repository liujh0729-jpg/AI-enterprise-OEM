/**
 * 插件入口配置：`awbotdsh-api-link` 命名空间下的全部设置项。
 *
 * 从 `index.ts` 拆出，schema 与同形类型放在一处；入口只做再导出，
 * Cordis 仍从包的具名导出 `Config` 读取本插件的设置面，命名空间不变。
 */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { DigitalAssetsConfig } from './assets/service.ts'

/** 与 Host Config 同形的接口类型：volatile 字段在 Host 侧是实时引用。 */
export interface Config {
  /** 通道偏好：auto（已绑定平台则平台优先，否则 AIPDD 优先）或显式 points / awcoin。 */
  billing: Volatile<'auto' | 'points' | 'awcoin'>
  /** 接口能力总开关。 */
  enabled: Volatile<boolean>
  /** 是否在每次调用末尾附成本说明。 */
  showCost: Volatile<boolean>
  /** 本地 MCP 端点路径（原 awbotdsh-mcp 配置项）。 */
  path: Volatile<string>
  /** 外部 MCP 客户端调用工具时的授权方式（原 awbotdsh-mcp 配置项）。 */
  consent: Volatile<'allow' | 'elicit'>
  /** 数字资产：本地同步文件夹与云端资产来源（平台或一家 OSS）。 */
  digitalAssets: Volatile<DigitalAssetsConfig>
  /**
   * 媒体处理提供商档案（模型页「第三方模型提供商」写入）：路由 id → 凭据引用。
   * 例如 `volcengine-mediakit` → `{ apiKeyEnv: 'VOLCENGINE_MEDIAKIT_API_KEY' }`；
   * Key 本身只进凭据库，这里只记录引用。
   */
  mediaProviders: Volatile<Record<string, { apiKeyEnv: string }>>
  /** 平台只允许使用模型广场下发的算力（由模型同步写入，界面只读）。 */
  platformComputeOnly: Volatile<boolean>
  /** 设置 → 模型的分类默认：分类键 → { provider, model }（text|vision|…|enhance）。 */
  modelDefaults: Volatile<Record<string, { provider: string; model: string }>>
}

/**
 * 五项 volatile 即时生效。
 *
 * MCP 的 path / consent 原本是静态配置：合并后必须变成可写项，否则
 * ① 升级时无法把用户旧值搬进新命名空间（settings 只允许写 volatile），
 * ② 用户要改端点只能去编辑 profile 档案。
 *
 * consent 的取值与 `@deepseek-ai/dsh-mcp-server` 的 Config 保持一致
 * （`allow` / `elicit` 二选一，默认 elicit）：本包只是把挂载参数转发过去，
 * 宽成裸 string 会让非法值在挂载时才炸。
 */
export const Config = z.object({
  billing: z.union([z.const('auto'), z.const('points'), z.const('awcoin')]).default('auto').volatile(),
  enabled: z.boolean().default(true).volatile(),
  showCost: z.boolean().default(true).volatile(),
  path: z.string().default('/mcp').volatile(),
  consent: z.union([z.const('allow'), z.const('elicit')]).default('elicit').volatile(),
  digitalAssets: z.object({
    /** 本地数字资产根文件夹（绝对路径；空表示未选择）。 */
    localRoot: z.string().default(''),
    /** 已废弃：旧版多文件夹列表。保留解析是为了旧档案能加载，首次保存根目录时清空。 */
    localRoots: z.array(z.string()).default([]),
    /** 开通 P2P 数字资产网络：开通后才能搜索并下载别人共享的资产。 */
    p2pEnabled: z.boolean().default(false),
    /** 云端资产来源：平台数字资产或一家 OSS，同一时间只有一个生效。 */
    cloudSource: z.union([z.const('platform'), z.const('aliyun'), z.const('tencent'), z.const('volcengine')]).default('platform'),
    /** 各 OSS 来源的连接配置；AccessKeySecret 不在这里，只进凭据库。 */
    oss: z.dict(z.object({
      region: z.string().default(''),
      endpoint: z.string().default(''),
      bucket: z.string().default(''),
      prefix: z.string().default(''),
      accessKeyId: z.string().default(''),
    })).default({}),
  }).default({}).volatile(),
  /**
   * 媒体处理提供商档案（模型页「第三方模型提供商」写入）：路由 id → 凭据引用。
   * 空字典表示尚未添加；`apiKeyEnv` 为空时按路由 id 推导 `<ROUTE>_API_KEY`。
   */
  mediaProviders: z.dict(z.object({
    /** 该提供商读取的凭据引用名；Key 只进凭据库，这里只放引用。 */
    apiKeyEnv: z.string().default(''),
  })).default({}).volatile(),
  /** 平台只允许使用模型广场下发的算力；由模型渠道同步写入，缺省 false。 */
  platformComputeOnly: z.boolean().default(false).volatile(),
  /** 设置 → 模型的分类默认：分类键 → { provider, model }；空字典表示未设置。 */
  modelDefaults: z.dict(z.object({
    provider: z.string().default(''),
    model: z.string().default(''),
  })).default({}).volatile(),
})
