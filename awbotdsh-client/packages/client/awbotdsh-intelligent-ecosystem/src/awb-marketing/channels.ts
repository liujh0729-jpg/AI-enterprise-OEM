/**
 * 获客渠道目录：国内 / 海外两级筛选的数据源。
 * method 决定检索方式：media＝媒体接口直连（按次计费），google＝SerpAPI 搜索 + 网页读取。
 * site 用于拼搜索词（site:域名），没有站点的渠道只作为提示词里的场景词。
 */
export type AcqChannelRegion = 'cn' | 'intl'
export type AcqChannelMethod = 'media' | 'google'

export interface AcqChannel {
  key: string
  label: string
  region: AcqChannelRegion
  group: string
  method: AcqChannelMethod
  site: string
}

export const ACQ_CHANNEL_GROUPS: Array<{ region: AcqChannelRegion; groups: Array<{ key: string; label: string }> }> = [
  {
    region: 'cn',
    groups: [
      { key: 'social', label: '社交内容' },
      { key: 'commerce', label: '电商本地生活' },
      { key: 'career', label: '招聘职场' },
      { key: 'live', label: '直播交友工具' },
    ],
  },
  {
    region: 'intl',
    groups: [
      { key: 'social', label: '社交内容' },
      { key: 'business', label: '商业企业数据' },
      { key: 'commerce', label: '电商平台' },
      { key: 'creator', label: '创作者众筹' },
      { key: 'regional', label: '区域主站' },
    ],
  },
]

export const ACQ_CHANNELS: AcqChannel[] = [
  // 国内
  { key: 'wechat', label: '微信', region: 'cn', group: 'social', method: 'media', site: 'mp.weixin.qq.com' },
  { key: 'wecom', label: '企业微信', region: 'cn', group: 'social', method: 'media', site: 'work.weixin.qq.com' },
  { key: 'xhs', label: '小红书', region: 'cn', group: 'social', method: 'media', site: 'xiaohongshu.com' },
  { key: 'douyin', label: '抖音', region: 'cn', group: 'social', method: 'media', site: 'douyin.com' },
  { key: 'kuaishou', label: '快手', region: 'cn', group: 'social', method: 'google', site: 'kuaishou.com' },
  { key: 'weibo', label: '微博', region: 'cn', group: 'social', method: 'google', site: 'weibo.com' },
  { key: 'bilibili', label: 'B站', region: 'cn', group: 'social', method: 'google', site: 'bilibili.com' },
  { key: 'zhihu', label: '知乎', region: 'cn', group: 'social', method: 'google', site: 'zhihu.com' },
  { key: 'douban', label: '豆瓣', region: 'cn', group: 'social', method: 'google', site: 'douban.com' },
  { key: 'tieba', label: '百度贴吧', region: 'cn', group: 'social', method: 'google', site: 'tieba.baidu.com' },
  { key: 'qq', label: 'QQ', region: 'cn', group: 'social', method: 'google', site: 'qq.com' },
  { key: 'xiaoe', label: '知识星球', region: 'cn', group: 'social', method: 'google', site: 'zsxq.com' },
  { key: 'jike', label: '即刻', region: 'cn', group: 'social', method: 'google', site: 'okjike.com' },
  { key: 'xueqiu', label: '雪球', region: 'cn', group: 'social', method: 'google', site: 'xueqiu.com' },
  { key: 'taobao', label: '淘宝/天猫', region: 'cn', group: 'commerce', method: 'google', site: 'taobao.com' },
  { key: 'jd', label: '京东', region: 'cn', group: 'commerce', method: 'google', site: 'jd.com' },
  { key: 'pdd', label: '拼多多', region: 'cn', group: 'commerce', method: 'google', site: 'pinduoduo.com' },
  { key: '1688', label: '1688', region: 'cn', group: 'commerce', method: 'google', site: '1688.com' },
  { key: 'xianyu', label: '闲鱼', region: 'cn', group: 'commerce', method: 'google', site: 'goofish.com' },
  { key: 'meituan', label: '美团/大众点评', region: 'cn', group: 'commerce', method: 'google', site: 'meituan.com' },
  { key: 'eleme', label: '饿了么', region: 'cn', group: 'commerce', method: 'google', site: 'ele.me' },
  { key: 'ctrip', label: '携程/飞猪', region: 'cn', group: 'commerce', method: 'google', site: 'ctrip.com' },
  { key: 'boss', label: 'BOSS直聘', region: 'cn', group: 'career', method: 'google', site: 'zhipin.com' },
  { key: '51job', label: '前程无忧', region: 'cn', group: 'career', method: 'google', site: '51job.com' },
  { key: 'zhaopin', label: '智联招聘', region: 'cn', group: 'career', method: 'google', site: 'zhaopin.com' },
  { key: 'liepin', label: '猎聘', region: 'cn', group: 'career', method: 'google', site: 'liepin.com' },
  { key: 'maimai', label: '脉脉', region: 'cn', group: 'career', method: 'google', site: 'maimai.cn' },
  { key: 'douyu', label: '斗鱼', region: 'cn', group: 'live', method: 'google', site: 'douyu.com' },
  { key: 'huya', label: '虎牙', region: 'cn', group: 'live', method: 'google', site: 'huya.com' },
  { key: 'yy', label: 'YY', region: 'cn', group: 'live', method: 'google', site: 'yy.com' },
  { key: 'momo', label: '陌陌/探探', region: 'cn', group: 'live', method: 'google', site: 'immomo.com' },
  { key: 'soul', label: 'Soul', region: 'cn', group: 'live', method: 'google', site: 'soulapp.cn' },
  { key: 'dingtalk', label: '钉钉', region: 'cn', group: 'live', method: 'google', site: 'dingtalk.com' },
  { key: 'tencentmeet', label: '腾讯会议', region: 'cn', group: 'live', method: 'google', site: 'meeting.tencent.com' },
  { key: 'alipay', label: '支付宝', region: 'cn', group: 'live', method: 'google', site: 'alipay.com' },
  // 海外
  { key: 'facebook', label: 'Facebook', region: 'intl', group: 'social', method: 'google', site: 'facebook.com' },
  { key: 'instagram', label: 'Instagram', region: 'intl', group: 'social', method: 'google', site: 'instagram.com' },
  { key: 'x', label: 'X (Twitter)', region: 'intl', group: 'social', method: 'google', site: 'x.com' },
  { key: 'linkedin', label: 'LinkedIn', region: 'intl', group: 'social', method: 'google', site: 'linkedin.com' },
  { key: 'tiktok', label: 'TikTok', region: 'intl', group: 'social', method: 'google', site: 'tiktok.com' },
  { key: 'youtube', label: 'YouTube', region: 'intl', group: 'social', method: 'google', site: 'youtube.com' },
  { key: 'reddit', label: 'Reddit', region: 'intl', group: 'social', method: 'google', site: 'reddit.com' },
  { key: 'pinterest', label: 'Pinterest', region: 'intl', group: 'social', method: 'google', site: 'pinterest.com' },
  { key: 'snapchat', label: 'Snapchat', region: 'intl', group: 'social', method: 'google', site: 'snapchat.com' },
  { key: 'threads', label: 'Threads', region: 'intl', group: 'social', method: 'google', site: 'threads.net' },
  { key: 'quora', label: 'Quora', region: 'intl', group: 'social', method: 'google', site: 'quora.com' },
  { key: 'discord', label: 'Discord', region: 'intl', group: 'social', method: 'google', site: 'discord.com' },
  { key: 'telegram', label: 'Telegram', region: 'intl', group: 'social', method: 'google', site: 't.me' },
  { key: 'whatsapp', label: 'WhatsApp', region: 'intl', group: 'social', method: 'google', site: 'whatsapp.com' },
  { key: 'slack', label: 'Slack 社群', region: 'intl', group: 'social', method: 'google', site: 'slack.com' },
  { key: 'crunchbase', label: 'Crunchbase', region: 'intl', group: 'business', method: 'google', site: 'crunchbase.com' },
  { key: 'angellist', label: 'AngelList', region: 'intl', group: 'business', method: 'google', site: 'angel.co' },
  { key: 'pitchbook', label: 'PitchBook', region: 'intl', group: 'business', method: 'google', site: 'pitchbook.com' },
  { key: 'g2', label: 'G2', region: 'intl', group: 'business', method: 'google', site: 'g2.com' },
  { key: 'trustpilot', label: 'Trustpilot', region: 'intl', group: 'business', method: 'google', site: 'trustpilot.com' },
  { key: 'yelp', label: 'Yelp', region: 'intl', group: 'business', method: 'google', site: 'yelp.com' },
  { key: 'google_business', label: 'Google Business', region: 'intl', group: 'business', method: 'google', site: 'business.google.com' },
  { key: 'google_maps', label: 'Google Maps', region: 'intl', group: 'business', method: 'google', site: 'maps.google.com' },
  { key: 'producthunt', label: 'Product Hunt', region: 'intl', group: 'business', method: 'google', site: 'producthunt.com' },
  { key: 'hackernews', label: 'Hacker News', region: 'intl', group: 'business', method: 'google', site: 'news.ycombinator.com' },
  { key: 'indiehackers', label: 'Indie Hackers', region: 'intl', group: 'business', method: 'google', site: 'indiehackers.com' },
  { key: 'amazon', label: 'Amazon', region: 'intl', group: 'commerce', method: 'google', site: 'amazon.com' },
  { key: 'ebay', label: 'eBay', region: 'intl', group: 'commerce', method: 'google', site: 'ebay.com' },
  { key: 'etsy', label: 'Etsy', region: 'intl', group: 'commerce', method: 'google', site: 'etsy.com' },
  { key: 'shopify', label: 'Shopify 店铺', region: 'intl', group: 'commerce', method: 'google', site: 'myshopify.com' },
  { key: 'alibaba', label: 'Alibaba.com', region: 'intl', group: 'commerce', method: 'google', site: 'alibaba.com' },
  { key: 'aliexpress', label: 'AliExpress', region: 'intl', group: 'commerce', method: 'google', site: 'aliexpress.com' },
  { key: 'temu', label: 'Temu', region: 'intl', group: 'commerce', method: 'google', site: 'temu.com' },
  { key: 'walmart', label: 'Walmart Marketplace', region: 'intl', group: 'commerce', method: 'google', site: 'walmart.com' },
  { key: 'substack', label: 'Substack', region: 'intl', group: 'creator', method: 'google', site: 'substack.com' },
  { key: 'medium', label: 'Medium', region: 'intl', group: 'creator', method: 'google', site: 'medium.com' },
  { key: 'patreon', label: 'Patreon', region: 'intl', group: 'creator', method: 'google', site: 'patreon.com' },
  { key: 'kickstarter', label: 'Kickstarter', region: 'intl', group: 'creator', method: 'google', site: 'kickstarter.com' },
  { key: 'behance', label: 'Behance', region: 'intl', group: 'creator', method: 'google', site: 'behance.net' },
  { key: 'dribbble', label: 'Dribbble', region: 'intl', group: 'creator', method: 'google', site: 'dribbble.com' },
  { key: 'github', label: 'GitHub', region: 'intl', group: 'creator', method: 'google', site: 'github.com' },
  { key: 'vk', label: 'VK（俄语区）', region: 'intl', group: 'regional', method: 'google', site: 'vk.com' },
  { key: 'line', label: 'LINE（日/泰）', region: 'intl', group: 'regional', method: 'google', site: 'line.me' },
  { key: 'zalo', label: 'Zalo（越南）', region: 'intl', group: 'regional', method: 'google', site: 'zalo.me' },
  { key: 'naver', label: 'Naver/Kakao（韩国）', region: 'intl', group: 'regional', method: 'google', site: 'naver.com' },
  { key: 'mercadolibre', label: 'Mercado Libre（拉美）', region: 'intl', group: 'regional', method: 'google', site: 'mercadolibre.com' },
]

/** Google 网页检索：AI Google 潜客挖掘任务的内置渠道，不进入平台选择器。 */
export const GOOGLE_SEARCH_CHANNEL: AcqChannel = {
  key: 'google', label: 'Google 网页', region: 'intl', group: 'search', method: 'google', site: '',
}

export function acqChannel (key: string): AcqChannel | undefined {
  if (key === GOOGLE_SEARCH_CHANNEL.key) return GOOGLE_SEARCH_CHANNEL
  return ACQ_CHANNELS.find(item => item.key === key)
}

/** 渠道 key → 媒体接口的平台编码（与 media-bridge 的分发平台编码一致）。 */
const MEDIA_CHANNEL_CODES: Record<string, string> = {
  xhs: 'xiaohongshu',
  douyin: 'douyin',
  wechat: 'weixin',
}

export function mediaChannelCode (key: string): string {
  return MEDIA_CHANNEL_CODES[key] ?? key
}

/** 把所选渠道拼成模型提示词的一部分：渠道名、站点与检索方式。 */
export function channelPromptBlock(keys: string[]): string {
  const rows = keys.flatMap((key) => {
    const channel = acqChannel(key)
    if (!channel) return []
    return [`- ${channel.label}（${channel.site}，${channel.method === 'media' ? '媒体接口检索' : '网页搜索'}）`]
  })
  return rows.length ? ['获客渠道（只在以下平台内找客户）：', ...rows].join('\n') : ''
}
