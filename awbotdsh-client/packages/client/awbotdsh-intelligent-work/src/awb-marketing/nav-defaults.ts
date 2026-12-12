/**
 * 出海导航默认目录：公开可访问的常用出海站点，首次启动写入本地库。
 * 默认数据只是起点，用户可在插件内增删改；链接以各站点官网为准。
 */
export interface NavSeedCategory {
  name: string
  items: Array<{ title: string; description: string; url: string }>
}

export const DEFAULT_NAV: readonly NavSeedCategory[] = [
  {
    name: '网络与基础设施',
    items: [
      { title: 'Cloudflare', description: 'CDN、DNS、WAF 与 Workers 边缘计算。', url: 'https://www.cloudflare.com/' },
      { title: 'Amazon Web Services', description: '全球云服务器、存储与托管服务。', url: 'https://aws.amazon.com/' },
      { title: 'Google Cloud', description: '云计算、数据与 AI 服务。', url: 'https://cloud.google.com/' },
      { title: 'Vultr', description: '按小时计费的海外 VPS 与独立服务器。', url: 'https://www.vultr.com/' },
      { title: 'DigitalOcean', description: '面向开发者的云主机与托管数据库。', url: 'https://www.digitalocean.com/' },
      { title: 'Akamai Linode', description: '全球节点 VPS 与边缘计算。', url: 'https://www.linode.com/' },
    ],
  },
  {
    name: '跨境电商与独立站',
    items: [
      { title: 'Shopify', description: '独立站建站与电商全链路 SaaS。', url: 'https://www.shopify.com/' },
      { title: 'WooCommerce', description: 'WordPress 电商插件与建站方案。', url: 'https://woocommerce.com/' },
      { title: 'BigCommerce', description: '面向中大型品牌的独立站平台。', url: 'https://www.bigcommerce.com/' },
      { title: 'SHOPLINE', description: '面向跨境卖家的独立站与门店系统。', url: 'https://www.shopline.com/' },
      { title: 'Shopee 卖家中心', description: '东南亚与拉美电商平台卖家后台。', url: 'https://seller.shopee.com/' },
      { title: 'Amazon Seller Central', description: '亚马逊全球开店卖家后台。', url: 'https://sellercentral.amazon.com/' },
    ],
  },
  {
    name: '跨境支付与结算',
    items: [
      { title: 'Stripe', description: '全球在线支付与订阅计费。', url: 'https://stripe.com/' },
      { title: 'PayPal', description: '全球收付款与商家结账。', url: 'https://www.paypal.com/' },
      { title: 'Wise Business', description: '多币种账户与国际汇款。', url: 'https://wise.com/business/' },
      { title: 'Airwallex', description: '跨境收款、换汇与企业卡。', url: 'https://www.airwallex.com/' },
      { title: 'Payoneer', description: '跨境收款与平台回款。', url: 'https://www.payoneer.com/' },
      { title: 'PingPong', description: '跨境电商收款与结汇服务。', url: 'https://www.pingpongx.com/' },
    ],
  },
  {
    name: '广告与流量',
    items: [
      { title: 'Google Ads', description: '搜索、展示、视频与购物广告。', url: 'https://ads.google.com/' },
      { title: 'Meta Business Suite', description: 'Facebook / Instagram 广告与主页管理。', url: 'https://business.facebook.com/' },
      { title: 'TikTok Ads Manager', description: 'TikTok 全球广告投放后台。', url: 'https://ads.tiktok.com/' },
      { title: 'LinkedIn Ads', description: 'B2B 职业人群定向广告。', url: 'https://www.linkedin.com/campaignmanager/' },
      { title: 'Microsoft Advertising', description: 'Bing 搜索与微软生态广告。', url: 'https://ads.microsoft.com/' },
      { title: 'X Ads', description: 'X（Twitter）广告投放后台。', url: 'https://ads.x.com/' },
    ],
  },
  {
    name: '内容与社媒',
    items: [
      { title: 'YouTube', description: '全球视频内容与频道运营。', url: 'https://www.youtube.com/' },
      { title: 'Instagram', description: '视觉内容与品牌社媒运营。', url: 'https://www.instagram.com/' },
      { title: 'TikTok', description: '短视频内容与创作者生态。', url: 'https://www.tiktok.com/' },
      { title: 'Reddit', description: '兴趣社区与真实口碑讨论。', url: 'https://www.reddit.com/' },
      { title: 'Quora', description: '英文问答社区与长期搜索曝光。', url: 'https://www.quora.com/' },
      { title: 'Medium', description: '英文长文写作与内容分发。', url: 'https://medium.com/' },
      { title: 'LinkedIn', description: '职业社交、B2B 内容与雇主品牌。', url: 'https://www.linkedin.com/' },
    ],
  },
  {
    name: '建站与创意工具',
    items: [
      { title: 'WordPress', description: '开源建站与内容管理系统。', url: 'https://wordpress.org/' },
      { title: 'Webflow', description: '可视化响应式网站设计与托管。', url: 'https://webflow.com/' },
      { title: 'Canva', description: '在线平面设计与社媒素材。', url: 'https://www.canva.com/' },
      { title: 'Figma', description: '界面设计、原型与团队协作。', url: 'https://www.figma.com/' },
      { title: 'Notion', description: '文档、知识库与项目协作。', url: 'https://www.notion.so/' },
    ],
  },
  {
    name: '物流与合规',
    items: [
      { title: 'DHL', description: '全球国际快递与物流服务。', url: 'https://www.dhl.com/' },
      { title: 'FedEx', description: '国际快递与供应链服务。', url: 'https://www.fedex.com/' },
      { title: 'UPS', description: '全球包裹与货运物流。', url: 'https://www.ups.com/' },
      { title: '17TRACK', description: '全球物流轨迹查询与接口。', url: 'https://www.17track.net/' },
      { title: 'Avalara', description: '跨境税务与合规自动化。', url: 'https://www.avalara.com/' },
    ],
  },
  {
    name: '出海服务与发稿',
    items: [
      { title: 'PR Newswire', description: '全球新闻稿发布与媒体分发。', url: 'https://www.prnewswire.com/' },
      { title: 'Business Wire', description: '全球企业新闻通讯社。', url: 'https://www.businesswire.com/' },
      { title: 'GlobeNewswire', description: '北美与欧洲新闻稿分发。', url: 'https://www.globenewswire.com/' },
      { title: 'Media OutReach Newswire', description: '亚太起家的全球新闻稿通讯社。', url: 'https://www.media-outreach.com/' },
    ],
  },
]
