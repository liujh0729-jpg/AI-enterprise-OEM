import type {
  GeoChannelCatalogItem,
  GeoDeliveryTask,
  GeoProject,
  GeoTaskDiagnosis,
  MarketingDatabase,
} from './types.ts'

const site = (key = 'official_site'): GeoChannelCatalogItem['sources'][number] => ({
  key,
  name: '官网',
  hint: '主要抓取联系电话和导私域通道；有官网填官网链接，没有官网跳转建站。',
  accountMode: 'optional',
  needsSite: true,
})

/** 渠道账号/数据来源目录：四个重点平台按需求图5细化，其余沿用原平台设计补齐同构来源。 */
export const GEO_CHANNEL_CATALOG: GeoChannelCatalogItem[] = [
  {
    platform: '豆包',
    sources: [
      { key: 'douyin', name: '抖音', hint: '最好是企业认证蓝V；填写账号信息或去注册链接。', accountMode: 'required', registerUrl: 'https://creator.douyin.com/', loginUrl: 'https://www.douyin.com/' },
      { key: 'toutiao', name: '头条', hint: '填写账号信息或去注册链接。', accountMode: 'required', registerUrl: 'https://mp.toutiao.com/', loginUrl: 'https://mp.toutiao.com/' },
      { key: 'wechat_mp', name: '公众号', hint: '最好是企业认证公众号；填写账号信息或去注册链接。', accountMode: 'required', registerUrl: 'https://mp.weixin.qq.com/', loginUrl: 'https://mp.weixin.qq.com/' },
      { key: 'wechat_channels', name: '视频号', hint: '最好是企业认证；填写账号信息或去注册链接。', accountMode: 'required', registerUrl: 'https://channels.weixin.qq.com/login.html', loginUrl: 'https://channels.weixin.qq.com/login.html' },
      site(),
      { key: 'media_report', name: '媒体报道', hint: '联系客服咨询媒体报道；填写对接账号/渠道信息。', accountMode: 'optional' },
      { key: 'industry_platform', name: '行业平台', hint: '茶行业权威论坛、行业网站等可露出信息，此部分可以留联系方式。', accountMode: 'optional' },
    ],
  },
  {
    platform: '千问',
    sources: [
      { key: 'sohu', name: '搜狐号', hint: '填写账号信息或去注册链接。', accountMode: 'required', registerUrl: 'https://mp.sohu.com/', loginUrl: 'https://mp.sohu.com/' },
      { key: 'netease', name: '网易号', hint: '填写账号信息或去注册链接。', accountMode: 'required', registerUrl: 'https://mp.163.com/', loginUrl: 'https://mp.163.com/' },
      { key: 'zhihu', name: '知乎', hint: '填写账号信息或去注册链接。', accountMode: 'required', registerUrl: 'https://www.zhihu.com/signin', loginUrl: 'https://www.zhihu.com/signin' },
      site(),
      { key: 'taobao_tmall', name: '淘宝/天猫', hint: '如已有店铺请检查商品属性是否 100% 填满、图片确保高清；填写店铺账号信息。', accountMode: 'optional', registerUrl: 'https://login.taobao.com/' },
    ],
  },
  {
    platform: 'DeepSeek',
    sources: [
      { key: 'official_deep_pages', name: '官网深度页', hint: '官网链接/没有官网-跳转建站。', accountMode: 'optional', needsSite: true },
      { key: 'baidu_baike', name: '百度百科', hint: '填写账号信息；没有账号可去注册链接。', accountMode: 'required', registerUrl: 'https://baike.baidu.com/', loginUrl: 'https://baike.baidu.com/' },
      { key: 'zhihu', name: '知乎', hint: '填写账号信息或去注册链接。', accountMode: 'required', registerUrl: 'https://www.zhihu.com/signin', loginUrl: 'https://www.zhihu.com/signin' },
      { key: 'reports_media', name: '行业报告/白皮书/学术或机构平台/权威媒体', hint: '填写媒体/报告渠道对接信息或联系方式。', accountMode: 'optional' },
      { key: 'baijiahao', name: '百家号', hint: '会抓一部分，权重不是很高；填写账号信息。', accountMode: 'optional', registerUrl: 'https://baijiahao.baidu.com/' },
      { key: 'toutiao', name: '今日头条', hint: '会抓一部分，权重不是很高；填写账号信息。', accountMode: 'optional', registerUrl: 'https://mp.toutiao.com/' },
      { key: 'sohu', name: '搜狐号', hint: '会抓一部分，权重不是很高；填写账号信息。', accountMode: 'optional', registerUrl: 'https://mp.sohu.com/' },
    ],
  },
  {
    platform: '元宝',
    sources: [
      site(),
      { key: 'wechat_mp', name: '公众号', hint: '最好是企业认证公众号；填写账号信息或去注册链接。', accountMode: 'required', registerUrl: 'https://mp.weixin.qq.com/', loginUrl: 'https://mp.weixin.qq.com/' },
      { key: 'wechat_channels', name: '视频号', hint: '填写账号信息或去注册链接。', accountMode: 'optional', registerUrl: 'https://channels.weixin.qq.com/login.html' },
      { key: 'baidu_baike', name: '百度百科', hint: '填写账号信息或去注册链接。', accountMode: 'optional', registerUrl: 'https://baike.baidu.com/' },
      { key: 'zhihu', name: '知乎', hint: '问体验的时候会抓；填写账号信息。', accountMode: 'optional', registerUrl: 'https://www.zhihu.com/signin' },
      { key: 'xiaohongshu', name: '小红书', hint: '问体验的时候会抓；填写账号信息。', accountMode: 'optional', registerUrl: 'https://creator.xiaohongshu.com/login' },
      { key: 'vertical_media', name: '垂直茶行业/媒体', hint: '填写行业媒体/平台对接信息。', accountMode: 'optional' },
      { key: 'ecommerce', name: '电商-淘宝/天猫/京东', hint: '完善产品内容；填写店铺账号信息。', accountMode: 'optional' },
    ],
  },
]

/** 其余原设计平台使用通用来源结构，后续可按同一字段继续细化。 */
for (const platform of ['Kimi', 'GLM', 'MiMo', 'MiniMax', 'GPT', 'Claude', 'Gemini', 'Grok']) {
  if (GEO_CHANNEL_CATALOG.some(item => item.platform === platform)) continue
  GEO_CHANNEL_CATALOG.push({
    platform,
    sources: [
      site(),
      { key: 'content_platform', name: '内容平台/公众号', hint: '填写内容账号信息或去注册链接。', accountMode: 'optional', registerUrl: 'https://mp.weixin.qq.com/' },
      { key: 'encyclopedia', name: '百科/知识社区', hint: '填写百科/社区账号信息。', accountMode: 'optional' },
      { key: 'industry_media', name: '行业媒体/报告', hint: '填写媒体、报告或行业机构对接信息。', accountMode: 'optional' },
    ],
  })
}

export function geoChannelCatalog(): GeoChannelCatalogItem[] {
  return structuredClone(GEO_CHANNEL_CATALOG)
}

export function channelSourcesOf(platform: string) {
  return GEO_CHANNEL_CATALOG.find(item => item.platform === platform)?.sources ?? []
}

function pctRate(mentioned: number, total: number): number {
  return total ? Math.round((mentioned / total) * 1000) / 1000 : 0
}

export interface GeoDashboardPlatform {
  platform: string
  answers: number
  indexed: number
  mentionRate: number
  prevMentionRate: number | null
  momRate: number | null
  investmentCount: number
  lastInvestmentAt: string
}

export interface GeoDashboard {
  projectId: number
  generatedAt: string
  platforms: GeoDashboardPlatform[]
  competitorTopics: Array<{ questionId: number; question: string; competitors: string[]; platforms: string[] }>
  diagnosis: GeoTaskDiagnosis | null
  weeklyDue: boolean
}

/** 看板聚合：按项目已选/已有平台动态统计，不限制平台数量。 */
export function buildGeoDashboard(db: MarketingDatabase, projectId: number, now = new Date()): GeoDashboard {
  const project = db.projects.find(item => item.id === projectId)
  if (!project) throw new Error('GEO 项目不存在')
  const batches = db.batches.filter(item => item.projectId === projectId).sort((a, b) => b.id - a.id)
  const filled = batches.filter(batch => db.observations.some(row => row.batchId === batch.id))
  const current = filled[0] ?? null
  const previous = current ? filled.find(batch => batch.id < current.id) ?? null : null
  const rows = current ? db.observations.filter(row => row.batchId === current.id) : []
  const prevRows = previous ? db.observations.filter(row => row.batchId === previous.id) : []
  const taskRuns = Array.isArray(db.geoTaskRuns) ? db.geoTaskRuns : []
  const platforms = project.platforms.length
    ? project.platforms
    : [...new Set([
      ...rows.map(row => row.platform),
      ...taskRuns.filter(run => run.projectId === projectId).map(run => run.platform),
    ])]
  const platformStats = platforms.map((platform): GeoDashboardPlatform => {
    const own = rows.filter(row => row.platform === platform)
    const prevOwn = prevRows.filter(row => row.platform === platform)
    const mentioned = own.filter(row => row.brandMentioned === 1).length
    const prevMentioned = prevOwn.filter(row => row.brandMentioned === 1).length
    const mentionRate = pctRate(mentioned, own.length)
    const prevRate = prevOwn.length ? pctRate(prevMentioned, prevOwn.length) : null
    const momRate = prevRate === null ? null : Math.round(((mentionRate - prevRate) * 1000) / 10) / 10
    const runs = taskRuns.filter(run => run.projectId === projectId && run.platform === platform)
    return {
      platform,
      answers: own.length,
      indexed: mentioned,
      mentionRate,
      prevMentionRate: prevRate,
      momRate,
      investmentCount: runs.length,
      lastInvestmentAt: runs.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.createdAt ?? '',
    }
  })
  const competitors = project.competitors
  const competitorTopics = db.questions
    .filter(question => question.projectId === projectId)
    .flatMap((question) => {
      const own = rows.filter(row => row.questionId === question.id)
      const hits = competitors.filter(name => own.some(row => row.answerExcerpt.includes(name)))
      if (!hits.length) return []
      return [{
        questionId: question.id,
        question: question.text,
        competitors: hits,
        platforms: [...new Set(own.filter(row => hits.some(name => row.answerExcerpt.includes(name))).map(row => row.platform))],
      }]
    })
  const diagnoses = (Array.isArray(db.geoTaskDiagnoses) ? db.geoTaskDiagnoses : [])
    .filter(item => item.taskId === 0 && item.projectId === projectId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const latest = diagnoses[0] ?? null
  const weeklyDue = !latest || now.getTime() - new Date(latest.createdAt).getTime() >= 7 * 24 * 3600 * 1000
  return {
    projectId,
    generatedAt: now.toISOString(),
    platforms: platformStats,
    competitorTopics,
    diagnosis: latest,
    weeklyDue,
  }
}

/** 单项任务 36 小时监控：平台投放数量、AI 收录率、最近一次诊断与是否到期。 */
export function buildGeoTaskMonitor(db: MarketingDatabase, task: GeoDeliveryTask, now = new Date()) {
  const allRuns = Array.isArray(db.geoTaskRuns) ? db.geoTaskRuns : []
  const runs = allRuns.filter(run => run.taskId === task.id)
  const platforms = task.platforms.length ? task.platforms : [...new Set(runs.map(run => run.platform))]
  const perPlatform = platforms.map((platform) => {
    const own = runs.filter(run => run.platform === platform)
    const indexed = own.filter(run => run.aiIndexed === 1).length
    return {
      platform,
      total: own.length,
      success: own.filter(run => run.status === 'SUCCESS').length,
      indexed,
      aiIndexRate: own.length ? Math.round((indexed / own.length) * 1000) / 1000 : 0,
    }
  })
  const latest = (Array.isArray(db.geoTaskDiagnoses) ? db.geoTaskDiagnoses : [])
    .filter(item => item.taskId === task.id && item.projectId === task.projectId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
  const due = !latest || now.getTime() - new Date(latest.createdAt).getTime() >= 36 * 3600 * 1000
  return {
    taskId: task.id,
    projectId: task.projectId,
    platforms: perPlatform,
    totalRuns: runs.length,
    totalIndexed: runs.filter(run => run.aiIndexed === 1).length,
    aiIndexRate: runs.length ? Math.round((runs.filter(run => run.aiIndexed === 1).length / runs.length) * 1000) / 1000 : 0,
    recentRuns: runs.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30),
    diagnosis: latest,
    diagnosisDue: due,
  }
}

export function geoDiagnosisSuggestions(
  platforms: Array<{ platform: string; mentionRate: number; aiIndexRate?: number; investmentCount?: number }>,
  competitorTopics: Array<{ question: string; competitors: string[] }>,
): string[] {
  const out: string[] = []
  const weak = platforms.filter(item => item.investmentCount === 0 || item.mentionRate < 0.3)
  if (weak.length) out.push(`优先补充 ${weak.map(item => item.platform).join('、')} 的投放内容与知识库依据，当前提及/收录仍偏低。`)
  if (competitorTopics.length) out.push(`围绕竞品覆盖话题「${competitorTopics[0]?.question ?? ''}」补对比内容，重点对标 ${competitorTopics[0]?.competitors.join('、') ?? ''}。`)
  out.push('检查公共知识库中企业与产品项目的资料是否完整，尤其是资质、检测报告、参数与实拍图等可引用证据。')
  out.push('对高价值问题追加投放任务，并保持 36 小时复核 AI 收录率与平台投放数量。')
  return out
}

export type { GeoProject }
