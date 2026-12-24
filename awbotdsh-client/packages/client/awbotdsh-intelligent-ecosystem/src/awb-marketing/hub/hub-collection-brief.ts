/**
 * 采集方案：平台链接预检、视频/图文判定、会话制分步采集、报价先确认、
 * 实采结算退差与错误处置。
 *
 * 思路熔炼自一批社媒采集技能包（快手采集/评论/主页/搜索、小红薯热榜/电商/口播、
 * 微博数据引擎）。它们真正跑数据都靠外部收费平台与账号，这部分一律不学：
 * 在我们这里，采集由内置 Chromium、数字资产下载任务与用户自己的平台账号完成。
 * 这里只保留与具体服务无关的纪律：
 * - 提交前先做链接形态预检，不合法直接拒收、不发起请求；
 * - 图文笔记没有音轨，先判类型再提口播；
 * - 评论区滚动是拟人操作：按页采集、每步返回后询问用户是否继续；
 * - 报价（数量、预估、计费规则）确认后才开始执行；
 * - 预扣按请求量、结算按实采量，零结果或失败全额退还；
 * - 某些错误码之后禁止同参数重试。
 */
import type { HubModule } from './hub.ts'

export type PlatformKey = 'douyin' | 'kuaishou' | 'xiaohongshu' | 'weibo' | 'bilibili' | 'channels' | 'tiktok' | 'youtube'

export const PLATFORM_LABELS: Record<PlatformKey, string> = {
  douyin: '抖音', kuaishou: '快手', xiaohongshu: '小红薯', weibo: '微博', bilibili: '哔哩哔哩', channels: '视频号', tiktok: 'TikTok', youtube: 'YouTube',
}

/** 采集意图。 */
export type CollectIntent = 'work' | 'profile' | 'search' | 'comments' | 'hot' | 'transcript' | 'shop'

export const INTENT_LABELS: Record<CollectIntent, string> = {
  work: '单条作品互动数', profile: '博主主页作品', search: '关键词搜索', comments: '评论',
  hot: '热榜', transcript: '视频口播转写', shop: '电商商品',
}

/** 链接分类结果。 */
export interface LinkInfo {
  platform: PlatformKey | null
  kind: 'work' | 'profile' | 'search' | 'short' | 'unknown'
  id: string
  /** 小红书笔记链接必须带 xsec_token，否则页面必然 404。 */
  needsToken: boolean
  issues: string[]
}

const HOSTS: Array<[PlatformKey, RegExp]> = [
  ['douyin', /(^|\.)douyin\.com$|(^|\.)iesdouyin\.com$/u],
  ['kuaishou', /(^|\.)kuaishou\.com$/u],
  ['xiaohongshu', /(^|\.)xiaohongshu\.com$|(^|\.)xhslink\.com$/u],
  ['weibo', /(^|\.)weibo\.(com|cn)$/u],
  ['bilibili', /(^|\.)bilibili\.com$|(^|\.)b23\.tv$/u],
  ['channels', /(^|\.)channels\.weixin\.qq\.com$|(^|\.)weixin\.qq\.com$/u],
  ['tiktok', /(^|\.)tiktok\.com$/u],
  ['youtube', /(^|\.)youtube\.com$|(^|\.)youtu\.be$/u],
]

/**
 * 链接预检：识别平台与形态、取出 ID、标出问题。
 * @param url - 用户给的链接。
 */
export function inspectLink (url: string): LinkInfo {
  const issues: string[] = []
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    return { platform: null, kind: 'unknown', id: '', needsToken: false, issues: ['链接无法解析：请粘贴完整链接（含 https://）'] }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') issues.push('只支持 http/https 链接')
  const platform = HOSTS.find(([, pattern]) => pattern.test(parsed.hostname))?.[0] ?? null
  if (!platform) issues.push('暂不支持这个平台的链接')
  const path = parsed.pathname
  const short = /^\/(f|short|s)\/[^/]+$/u.test(path) || /^\/[A-Za-z0-9_-]{3,}$/u.test(path)
  const idMatch = /\/(?:short-video|video|explore|discovery\/item|profile|u|detail|search)\/([A-Za-z0-9_-]+)/u.exec(path)
  const id = idMatch?.[1] ?? ''
  const kind: LinkInfo['kind'] = /\/profile\//u.test(path) || /\/u\//u.test(path)
    ? 'profile'
    : /\/search/u.test(path) ? 'search' : short ? 'short' : id ? 'work' : 'unknown'
  if (kind === 'unknown' && !short) issues.push('认不出这条链接的形态：请给作品、主页或搜索页链接')
  const needsToken = platform === 'xiaohongshu' && kind === 'work' && !parsed.searchParams.has('xsec_token')
  if (needsToken) issues.push('小红薯笔记链接缺少 xsec_token：请从浏览器地址栏或 App 分享里复制完整链接')
  return { platform, kind, id, needsToken, issues }
}

/** 意图与链接形态的匹配：不匹配时给出可行动提示。 */
export function matchIntent (info: LinkInfo, intent: CollectIntent): string[] {
  if (!info.platform) return ['先换成支持的平台链接']
  const issues: string[] = []
  if (intent === 'comments' && info.kind !== 'work') issues.push('评论采集需要具体作品链接：主页请先用「主页作品」采集')
  if (intent === 'profile' && info.kind !== 'profile') issues.push('主页采集需要博主主页链接')
  if ((intent === 'work' || intent === 'transcript') && info.kind === 'profile') issues.push('这是主页链接：单条互动数 / 口播请提交具体作品链接')
  if (intent === 'search' && info.kind !== 'search') issues.push('搜索采集不需要作品链接：直接填写关键词')
  return issues
}

/** 页面类型判定：视频还是图文（只影响能否提口播）。 */
export interface PageType {
  type: 'video' | 'image' | 'unknown'
  reason: string
}

/**
 * 判定页面类型：只认页面数据里的类型字段，不用图片数量或链接字样猜。
 * @param signals - 从页面读到的信号。
 */
export function decidePageType (signals: { noteType?: string; hasVideoStream?: boolean; durationSec?: number; imageCount?: number }): PageType {
  if (signals.noteType === 'video') return { type: 'video', reason: '页面类型为 video' }
  if (signals.noteType === 'normal' || signals.noteType === 'image') return { type: 'image', reason: '图文笔记没有音轨，提不出口播' }
  if (signals.hasVideoStream === true || (signals.durationSec ?? 0) > 0) return { type: 'video', reason: '页面有视频流或时长大于 0' }
  return { type: 'unknown', reason: '页面类型被登录墙或风控挡住：交给后续步骤复核，不要用图片数量猜' }
}

/** 采集请求；`count` 缺省按 1 计，按页计费（profile / comments）时不使用。 */
export interface CollectRequest {
  intent: CollectIntent
  url?: string
  keyword?: string
  count?: number
  pages?: number
  expandReplies?: number
}

export interface QuotaRule {
  unit: string
  perUnit: number
  estimate: number
  precharge: number
  settle: string
}

/**
 * 报价：数量、预估点数与计费规则。只做算术，点数单价由调用方设定。
 * @param request - 采集请求。
 * @param unitCost - 每单元点数（例如每页 1 点）。
 */
export function quoteCollect (request: CollectRequest, unitCost = 1): QuotaRule {
  const count = Math.max(1, Math.floor(request.count || 1))
  if (request.intent === 'comments') {
    const pages = Math.max(1, Math.floor(request.pages ?? 1))
    const expand = Math.max(0, Math.floor(request.expandReplies ?? 0))
    return {
      unit: '页主评论 + 展开次数', perUnit: unitCost, estimate: (pages + expand) * unitCost,
      precharge: (pages + expand) * unitCost,
      settle: '按实际采到的页结算，失败的步全额退还',
    }
  }
  if (request.intent === 'profile') {
    const pages = Math.max(1, Math.floor(request.pages ?? 1))
    return { unit: '页（约 20 条）', perUnit: unitCost, estimate: pages * unitCost, precharge: pages * unitCost, settle: '预扣页数，按实采 ceil(条数/20) 结算退差，零结果或失败全退' }
  }
  if (request.intent === 'work' || request.intent === 'search' || request.intent === 'shop') {
    const batches = Math.ceil(count / 20)
    return { unit: '20 条', perUnit: unitCost, estimate: batches * unitCost, precharge: batches * unitCost, settle: '预扣按请求量，结算按实采量退差，零结果或失败全退' }
  }
  if (request.intent === 'transcript') {
    const minutes = Math.max(1, Math.ceil((request.count || 1) / 5))
    return { unit: '5 分钟', perUnit: unitCost, estimate: minutes * unitCost, precharge: 0, settle: '取得视频时长后、转写前按条扣费；失败全额返还' }
  }
  return { unit: '次', perUnit: unitCost, estimate: unitCost, precharge: unitCost, settle: '失败或零结果全额返还' }
}

/** 结算：实采数量与预扣之间的退差。 */
export interface Settlement {
  requested: number
  collected: number
  precharged: number
  charged: number
  refunded: number
  summary: string
}

/**
 * 结算退差：按实采量重算，只退不补。
 * @param precharged - 预扣点数。
 * @param collected - 实采条数或页数。
 * @param perUnitCount - 每个计费单元包含多少条（默认 20）。
 * @param unitCost - 每单元点数。
 */
export function settleCollect (precharged: number, collected: number, perUnitCount = 20, unitCost = 1): Settlement {
  const charged = collected > 0 ? Math.ceil(collected / perUnitCount) * unitCost : 0
  const final = Math.min(precharged, charged)
  return {
    requested: precharged, collected, precharged,
    charged: final,
    refunded: Math.max(0, precharged - final),
    summary: collected > 0
      ? `实采 ${collected} 条，实收 ${final} 点，退 ${Math.max(0, precharged - final)} 点`
      : `没有采到数据：${precharged} 点全额退还`,
  }
}

/** 错误处置：是否允许重试。 */
export type RetryPolicy = 'never' | 'same-args-once' | 'after-user'

export interface ErrorDisposition {
  code: string
  retry: RetryPolicy
  action: string
}

/** 错误码族 → 处置（前缀匹配，如 AUTH_EXPIRED 归入 AUTH）。 */
export const ERROR_DISPOSITIONS: Array<{ prefix: string, retry: RetryPolicy, action: string }> = [
  { prefix: 'AUTH', retry: 'never', action: '禁止重试：去平台检查 / 开通 / 续期账号' },
  { prefix: 'PLAN_LIMIT', retry: 'after-user', action: '禁止同参数重试：降低数量须用户同意' },
  { prefix: 'INSUFFICIENT_BALANCE', retry: 'after-user', action: '禁止同参数重试：充值后再跑' },
  { prefix: 'DAILY_LIMIT', retry: 'after-user', action: '禁止同参数重试：明日再跑或调限额' },
  { prefix: 'RATE_LIMITED', retry: 'after-user', action: '禁止立即重试：等限流窗口过后再说' },
  { prefix: 'INVALID', retry: 'same-args-once', action: '换词 / 换链接 / 按 help 改一次，不擅自改默认值' },
  { prefix: 'NO_MATCH', retry: 'never', action: '如实说明无结果，不算失败' },
  { prefix: 'TIMEOUT', retry: 'same-args-once', action: '同参数续等最多一次，不改参数重做' },
  { prefix: 'NETWORK', retry: 'same-args-once', action: '同参数续等最多一次' },
]

/**
 * 按错误码给出处置。
 * @param code - 错误码。
 */
export function disposeError (code: string): ErrorDisposition {
  const upper = code.toUpperCase()
  const hit = ERROR_DISPOSITIONS.find(item => upper.startsWith(item.prefix))
  return hit
    ? { code, retry: hit.retry, action: hit.action }
    : { code, retry: 'never', action: '保留错误原文，先核对参数，不猜测原因' }
}

/** 一步采集的结果。 */
export interface StepResult {
  page: number
  newItems: number
  expandable: number
  hasMore: boolean
  spent: number
}

/**
 * 会话制采集的下一步建议：每步后都要让用户决定继续还是收尾。
 * @param step - 最近一步结果。
 * @param confirmed: 用户是否已确认报价。
 */
export function nextStepAdvice (step: StepResult, confirmed: boolean): { canStep: boolean, prompt: string } {
  if (!confirmed) return { canStep: false, prompt: '报价还没有确认：先把数量和预估点数给用户，确认后再采集。' }
  const parts = [`本页新增 ${step.newItems} 条`]
  if (step.expandable > 0) parts.push(`${step.expandable} 条评论有更多回复，可展开`)
  if (step.hasMore) parts.push('还有下一页')
  return {
    canStep: step.hasMore,
    prompt: parts.join('；') + '。' + (step.hasMore ? '是否继续采下一页？' : '没有更多了，可以结束会话并导出。'),
  }
}

/** 会话状态机：active → finished 或过期。 */
export const SESSION_STATES = ['active', 'finished', 'expired'] as const
export type SessionState = typeof SESSION_STATES[number]

/** 会话是否还能继续采集；过期后已采数据仍可导出。 */
export function canContinueSession (state: SessionState): { can: boolean, note: string } {
  if (state === 'active') return { can: true, note: '会话有效' }
  if (state === 'finished') return { can: false, note: '会话已结束：已采数据仍可导出，重新采集要新建会话' }
  return { can: false, note: '会话空闲过期：已采数据不会丢，仍可导出；继续采集请新建会话' }
}

/** 热榜与商品条目字段说明，供面板展示与 CSV 导出。 */
export const HOT_FIELDS = ['rank', 'title', 'hotValue', 'tag', 'url', 'capturedAt'] as const
export const SHOP_FIELDS = ['title', 'price', 'strikePrice', 'shopName', 'shopSales', 'carousel', 'detail'] as const

export function createCollectionBriefModule (): HubModule {
  return {
    name: 'collection-brief',
    actions: ['collection-brief'],
    read: (_deps, action) => {
      if (action !== 'collection-brief/meta') throw new Error('接口不存在')
      return {
        platforms: PLATFORM_LABELS, intents: INTENT_LABELS, hotFields: HOT_FIELDS, shopFields: SHOP_FIELDS,
        errors: ERROR_DISPOSITIONS.map(item => ({ prefix: item.prefix, retry: item.retry })),
      }
    },
    write: (_deps, action, body) => {
      if (action === 'collection-brief/inspect') return inspectLink(String(body.url ?? ''))
      if (action === 'collection-brief/match') {
        const info = inspectLink(String(body.url ?? ''))
        const intent = String(body.intent ?? 'work') as CollectIntent
        if (!Object.hasOwn(INTENT_LABELS, intent)) throw new Error('未知采集意图')
        return { link: info, issues: [...info.issues, ...matchIntent(info, intent)] }
      }
      if (action === 'collection-brief/page-type') {
        const signals: { noteType?: string, hasVideoStream?: boolean, durationSec?: number, imageCount?: number } = {
          hasVideoStream: body.hasVideoStream === true,
          durationSec: Number(body.durationSec ?? 0),
          imageCount: Number(body.imageCount ?? 0),
        }
        if (body.noteType !== undefined) signals.noteType = String(body.noteType)
        return decidePageType(signals)
      }
      if (action === 'collection-brief/quote') {
        const request: CollectRequest = {
          intent: String(body.intent ?? 'work') as CollectIntent,
          count: Number(body.count ?? 1),
        }
        if (body.pages !== undefined) request.pages = Number(body.pages)
        if (body.expandReplies !== undefined) request.expandReplies = Number(body.expandReplies)
        if (!Object.hasOwn(INTENT_LABELS, request.intent)) throw new Error('未知采集意图')
        return quoteCollect(request, Number(body.unitCost ?? 1))
      }
      if (action === 'collection-brief/settle') {
        return settleCollect(Number(body.precharged ?? 0), Number(body.collected ?? 0), Number(body.perUnitCount ?? 20), Number(body.unitCost ?? 1))
      }
      if (action === 'collection-brief/error') {
        const code = String(body.code ?? '').trim()
        if (!code) throw new Error('请提供错误码')
        return disposeError(code)
      }
      if (action === 'collection-brief/step') {
        return nextStepAdvice({
          page: Number(body.page ?? 1), newItems: Number(body.newItems ?? 0),
          expandable: Number(body.expandable ?? 0), hasMore: body.hasMore === true, spent: Number(body.spent ?? 0),
        }, body.confirmed === true)
      }
      if (action === 'collection-brief/session') {
        const state = String(body.state ?? 'active') as SessionState
        if (!SESSION_STATES.includes(state)) throw new Error('未知会话状态')
        return canContinueSession(state)
      }
      throw new Error('接口不存在')
    },
  }
}
