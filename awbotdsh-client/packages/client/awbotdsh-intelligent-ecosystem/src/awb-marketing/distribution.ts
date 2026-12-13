import { mediaDistributionCodes } from './media-bridge.ts'
import type { DistributionContent, DistributionMediaType, DistributionVariant } from './types.ts'

export const DISTRIBUTION_MEDIA_TYPES: ReadonlyArray<{ value: DistributionMediaType; label: string }> = [
  { value: 'MOMENT', label: '动态/图文' },
  { value: 'ARTICLE', label: '文章' },
]

export const DISTRIBUTION_STATUS_LABELS: Record<string, string> = {
  DRAFT: '未分发',
  DISTRIBUTED: '已分发',
}

export const DISTRIBUTION_LOG_STATUSES: ReadonlyArray<{ value: 'FILLED' | 'SUCCESS' | 'FAILED'; label: string }> = [
  { value: 'FILLED', label: '已填充待确认' },
  { value: 'SUCCESS', label: '已发布' },
  { value: 'FAILED', label: '失败' },
]

export interface DistributionPlatform {
  code: string
  name: string
  mediaType: DistributionMediaType
  publishUrl: string
  homepage: string
}

/** 与平台多平台分发注册表同口径；插件只打开发布页与复制文案，不接触平台账号密码。 */
export const DISTRIBUTION_PLATFORMS: readonly DistributionPlatform[] = [
  { code: 'weibo', name: '微博', mediaType: 'MOMENT', publishUrl: 'https://weibo.com/', homepage: 'https://weibo.com/' },
  { code: 'xiaohongshu', name: '小红书', mediaType: 'MOMENT', publishUrl: 'https://creator.xiaohongshu.com/publish/publish', homepage: 'https://creator.xiaohongshu.com/' },
  { code: 'douyin', name: '抖音', mediaType: 'MOMENT', publishUrl: 'https://creator.douyin.com/creator-micro/content/upload', homepage: 'https://creator.douyin.com/' },
  { code: 'zhihu', name: '知乎', mediaType: 'ARTICLE', publishUrl: 'https://zhuanlan.zhihu.com/write', homepage: 'https://www.zhihu.com/' },
  { code: 'toutiao', name: '今日头条', mediaType: 'ARTICLE', publishUrl: 'https://mp.toutiao.com/profile_v4/graphic/publish', homepage: 'https://mp.toutiao.com/' },
  { code: 'kuaishou', name: '快手', mediaType: 'MOMENT', publishUrl: 'https://cp.kuaishou.com/', homepage: 'https://cp.kuaishou.com/' },
  { code: 'weixin_channels', name: '微信视频号', mediaType: 'MOMENT', publishUrl: 'https://channels.weixin.qq.com/platform/post/create', homepage: 'https://channels.weixin.qq.com/platform' },
  { code: 'zsxq', name: '知识星球', mediaType: 'MOMENT', publishUrl: 'https://wx.zsxq.com/', homepage: 'https://wx.zsxq.com/' },
  { code: 'weixin', name: '微信公众号', mediaType: 'ARTICLE', publishUrl: 'https://mp.weixin.qq.com/', homepage: 'https://mp.weixin.qq.com/' },
  { code: 'baijiahao', name: '百家号', mediaType: 'ARTICLE', publishUrl: 'https://baijiahao.baidu.com/builder/rc/edit?type=news', homepage: 'https://baijiahao.baidu.com/' },
  { code: 'bilibili', name: 'B站专栏', mediaType: 'ARTICLE', publishUrl: 'https://member.bilibili.com/article-text/home?newArticle=true', homepage: 'https://member.bilibili.com/' },
  { code: 'jianshu', name: '简书', mediaType: 'ARTICLE', publishUrl: 'https://www.jianshu.com/writer', homepage: 'https://www.jianshu.com/' },
  { code: 'douban', name: '豆瓣笔记', mediaType: 'ARTICLE', publishUrl: 'https://www.douban.com/note/create', homepage: 'https://www.douban.com/' },
]

export const DISTRIBUTION_TITLE_MAX = 200
/** 正文上限：存受限 HTML，样式标记占额度，原始串上限 5 万（对齐平台契约）。 */
export const DISTRIBUTION_CONTENT_MAX = 50000
/** 可见字数上限：用户真正写进去的字（对齐平台契约）。 */
export const DISTRIBUTION_CONTENT_VISIBLE_MAX = 20000
export const DISTRIBUTION_IMAGES_MAX = 18

/** 计数上限：平台 INT 上限，越界截顶（对齐平台 DISTRIBUTION_METRIC_MAX）。 */
export const DISTRIBUTION_METRIC_MAX = 2_000_000_000

/** 效果数据来源：EXTENSION＝媒体接口读取，MANUAL＝人工补录。 */
export const DISTRIBUTION_METRIC_SOURCES: ReadonlyArray<{ value: 'EXTENSION' | 'MANUAL'; label: string }> = [
  { value: 'EXTENSION', label: '接口读取' },
  { value: 'MANUAL', label: '人工补录' },
]

export function platformOf(code: string): DistributionPlatform | null {
  return DISTRIBUTION_PLATFORMS.find(item => item.code === code) || null
}

export function distributionMeta(): Record<string, unknown> {
  return {
    platforms: [...DISTRIBUTION_PLATFORMS],
    mediaTypes: [...DISTRIBUTION_MEDIA_TYPES],
    logStatuses: [...DISTRIBUTION_LOG_STATUSES],
    contentStatuses: Object.entries(DISTRIBUTION_STATUS_LABELS).map(([value, label]) => ({ value, label })),
    /** 可用媒体接口自动刷新表现的平台编码。 */
    mediaPlatforms: mediaDistributionCodes(),
    limits: {
      title: DISTRIBUTION_TITLE_MAX,
      content: DISTRIBUTION_CONTENT_MAX,
      images: DISTRIBUTION_IMAGES_MAX,
    },
  }
}

/** 生成多平台文案：一次调用返回 JSON 对象（平台编码 → 标题/正文）。 */
export function buildVariantPrompt(content: DistributionContent, platformCodes: string[]): string {
  const platforms = platformCodes
    .map(platformOf)
    .filter((item): item is DistributionPlatform => Boolean(item))
  return [
    '你是多平台内容运营。请基于同一份内容，为下列平台分别改写适配文案，只输出一个 JSON 对象，不要解释、不要 markdown 代码块。',
    `基础标题：${content.title}`,
    content.tags ? `标签：${content.tags}` : '',
    `基础正文：\n${content.content.slice(0, 12000)}`,
    '目标平台：',
    ...platforms.map(item => `- ${item.code}（${item.name}，${item.mediaType === 'ARTICLE' ? '文章' : '动态/图文'}）`),
    '输出格式：{"平台编码":{"title":"标题","content":"正文"}}。',
    '要求：保留事实与品牌信息，不编造数据；动态类更短、更像社交平台口吻；文章类可用小标题和分段；每个平台都给出结果。',
  ].filter(Boolean).join('\n')
}

/** 把模型输出收敛成平台 → 文案；缺失或非字符串的项丢弃。 */
export function normalizeVariants(raw: unknown, platformCodes: string[]): Record<string, DistributionVariant> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('多平台文案不是 JSON 对象')
  const source = raw as Record<string, unknown>
  const result: Record<string, DistributionVariant> = {}
  for (const code of platformCodes) {
    const row = source[code]
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const item = row as Record<string, unknown>
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    const content = typeof item.content === 'string' ? item.content.trim() : ''
    if (!title && !content) continue
    result[code] = {
      title: title.slice(0, DISTRIBUTION_TITLE_MAX),
      content: content.slice(0, DISTRIBUTION_CONTENT_MAX),
    }
  }
  if (!Object.keys(result).length) throw new Error('模型没有返回可用的平台文案')
  return result
}
