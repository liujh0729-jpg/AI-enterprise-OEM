/**
 * 销售异议诊断：预设问题库、诊断提示词、话术解析与推送渠道。
 *
 * 推送只做两种最小实现：企业微信群机器人（webhook）与微信公众号客服消息（认证服务号、48 小时窗口）。
 * 本模块不持有任何密钥，webhook 与 token 由调用方从凭据服务取出后传入。
 */
import { OutboundHttpError, fetchJson } from '../net.ts'
import type { ObjectionPreset } from './types.ts'

/** 内置预设异议：覆盖常见销售阻力，用户可停用但不可删除。 */
export const BUILTIN_OBJECTION_PRESETS: ReadonlyArray<ObjectionPreset> = [
  { key: 'price', label: '价格太贵', group: '价格', builtin: true, enabled: true },
  { key: 'budget', label: '今年没有预算', group: '价格', builtin: true, enabled: true },
  { key: 'vendor', label: '已经有供应商了', group: '竞品', builtin: true, enabled: true },
  { key: 'effect', label: '担心效果不明显', group: '效果', builtin: true, enabled: true },
  { key: 'risk', label: '担心实施有风险', group: '风险', builtin: true, enabled: true },
  { key: 'time', label: '实施周期太长', group: '实施', builtin: true, enabled: true },
  { key: 'security', label: '数据安全有顾虑', group: '合规', builtin: true, enabled: true },
  { key: 'decision', label: '需要请示上级 / 决策人不在', group: '决策', builtin: true, enabled: true },
  { key: 'trust', label: '对你们公司不了解', group: '信任', builtin: true, enabled: true },
  { key: 'delay', label: '再考虑考虑 / 先放一放', group: '拖延', builtin: true, enabled: true },
]

/** 预设分组顺序，供面板分组展示。 */
export const OBJECTION_GROUPS: readonly string[] = ['价格', '竞品', '效果', '风险', '实施', '合规', '决策', '信任', '拖延', '其他']

/**
 * 构造诊断提示词：结合预设异议、聊天文本与截图说明，输出结构化的诊断与话术。
 * 传入 `template: 'sales-pitch'` 时，按原「销售异议应对话术」技能要求组织输出（共情-证据-推进），JSON 结构不变。
 * @param input - 异议、产品、客户聊天文本、是否附截图、话术模板。
 * @returns 传给文本模型的一段中文提示。
 */
export function buildObjectionPrompt (input: {
  objection: string
  product: string
  chatText: string
  hasScreenshots: boolean
  template?: string
}): string {
  const chat = input.chatText.trim().slice(0, 12_000)
  return [
    '你是资深销售赋能顾问。请基于客户聊天记录诊断异议，并给出可直接使用的中文话术。',
    `客户异议（表面说法）：「${input.objection || '未指定，请从聊天记录中判断'}」`,
    input.product.trim() ? `我方产品 / 方案：「${input.product.trim()}」` : '',
    chat ? `客户聊天记录（可能包含双方发言，注意区分）：\n${chat}` : '',
    input.hasScreenshots ? '另附聊天截图，请结合截图中的文字理解客户处境。' : '',
    input.template === 'sales-pitch'
      ? '按「销售异议应对话术」模板组织输出：先给出异议背后的真实顾虑（写入 diagnosis），'
        + '再给出 3 段应对话术，严格按「共情-证据-推进」顺序组织（写入 script），'
        + '然后列出需要准备的证据材料清单（写入 evidence）与后续跟进动作（写入 followUp）。'
      : '',
    '只输出一个 JSON 对象，不要解释、不要 markdown 代码块：',
    '{"customer":"客户或公司名（推断不出就留空）","stage":"销售阶段（如初次接触/需求确认/报价后/决策期）",',
    '"diagnosis":"客户异议背后的真实顾虑与需求画像，3~6 句","script":"应对话术，按 共情-证据-推进 三段组织，可直接照读",',
    '"evidence":"需要准备的证据材料清单，分条","followUp":"后续跟进动作，分条","tags":["2~5 个标签"]}',
    '不编造数据与事实；聊天信息不足以判断时，在 diagnosis 里明确写「信息不足」并说明还需要问什么。',
  ].filter(Boolean).join('\n')
}

/** 模型诊断的结构化结果。 */
export interface ObjectionDiagnosis {
  customer: string
  stage: string
  diagnosis: string
  script: string
  evidence: string
  followUp: string
  tags: string[]
}

function textOf (value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/**
 * 把模型返回的 JSON 归一成诊断结果；缺字段时给空串，绝不补造内容。
 * @param raw - 已解析的模型 JSON。
 * @returns 结构化的诊断。
 */
export function normalizeDiagnosis (raw: unknown): ObjectionDiagnosis {
  const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const tags = Array.isArray(row.tags) ? row.tags.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim()] : []) : []
  return {
    customer: textOf(row.customer).slice(0, 120),
    stage: textOf(row.stage).slice(0, 40),
    diagnosis: textOf(row.diagnosis),
    script: textOf(row.script),
    evidence: textOf(row.evidence),
    followUp: textOf(row.followUp),
    tags: [...new Set(tags)].slice(0, 8),
  }
}

/**
 * 推送企业微信群机器人。
 * @param webhook - 群机器人 webhook 地址。
 * @param title - 消息标题。
 * @param markdown - markdown 正文。
 * @param fetchImpl - 可注入的 fetch（测试用）；不传时由统一出站出口取全局 fetch。
 * @returns 上游是否受理。
 */
export async function pushWecom (
  webhook: string,
  title: string,
  markdown: string,
  fetchImpl?: typeof fetch,
): Promise<{ ok: boolean; note: string }> {
  const url = webhook.trim()
  if (!/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=/.test(url) && !/^https:\/\//.test(url)) {
    throw new Error('企业微信 webhook 无效：应为 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=... 的群机器人地址')
  }
  let payload: WechatPushEnvelope | null = null
  try {
    payload = await fetchJson<WechatPushEnvelope | null>(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        msgtype: 'markdown',
        markdown: { content: `**${title}**\n${markdown}`.slice(0, 4000) },
      }),
      timeoutMs: 20_000,
      fetchImpl,
    })
  } catch (error) {
    if (error instanceof OutboundHttpError && error.kind === 'status') {
      const status = error.detail.status ?? 0
      const body = error.detail.payload
      const errmsg = body && typeof body === 'object' ? textOf((body as { errmsg?: unknown }).errmsg) : ''
      return { ok: false, note: `企业微信返回错误：${errmsg || `HTTP ${status}`}` }
    }
    if (error instanceof OutboundHttpError && error.kind === 'payload') {
      return { ok: false, note: `企业微信返回非 JSON（HTTP ${error.detail.status ?? 0}）：无法确认推送结果` }
    }
    throw error
  }
  const errcode = payload && typeof payload === 'object' ? payload.errcode ?? 0 : 0
  if (errcode !== 0) return { ok: false, note: `企业微信返回错误：${textOf(payload?.errmsg) || `errcode ${errcode}`}` }
  return { ok: true, note: '已推送到企业微信群' }
}

/**
 * 推送微信公众号客服消息（认证服务号，且接收人在 48 小时内互动过）。
 * @param token - access_token。
 * @param openId - 接收人 OpenID。
 * @param text - 文本内容。
 * @param fetchImpl - 可注入的 fetch（测试用）；不传时由统一出站出口取全局 fetch。
 * @returns 上游是否受理。
 */
export async function pushWechatCustomerService (
  token: string,
  openId: string,
  text: string,
  fetchImpl?: typeof fetch,
): Promise<{ ok: boolean; note: string }> {
  const to = openId.trim()
  if (!to) throw new Error('请填写接收人的公众号 OpenID')
  let payload: WechatPushEnvelope | null = null
  try {
    payload = await fetchJson<WechatPushEnvelope | null>(`https://api.weixin.qq.com/cgi-bin/message/custom/send?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ touser: to, msgtype: 'text', text: { content: text.slice(0, 2000) } }),
      timeoutMs: 20_000,
      fetchImpl,
    })
  } catch (error) {
    if (error instanceof OutboundHttpError && error.kind === 'status') {
      const status = error.detail.status ?? 0
      const body = error.detail.payload
      const errcode = body && typeof body === 'object' && typeof (body as { errcode?: unknown }).errcode === 'number'
        ? (body as { errcode: number }).errcode
        : 0
      const errmsg = body && typeof body === 'object' ? textOf((body as { errmsg?: unknown }).errmsg) : ''
      return { ok: false, note: `公众号返回错误：${errmsg || `HTTP ${status}`}${wechatPushHint(errcode)}` }
    }
    if (error instanceof OutboundHttpError && error.kind === 'payload') {
      return { ok: false, note: `公众号返回非 JSON（HTTP ${error.detail.status ?? 0}）：无法确认推送结果` }
    }
    throw error
  }
  const errcode = payload && typeof payload === 'object' ? payload.errcode ?? 0 : 0
  if (errcode !== 0) return { ok: false, note: `公众号返回错误：${textOf(payload?.errmsg) || `errcode ${errcode}`}${wechatPushHint(errcode)}` }
  return { ok: true, note: '已通过公众号客服消息发送' }
}

/** 推送响应里用到的字段。 */
interface WechatPushEnvelope {
  errcode?: number
  errmsg?: string
}

/** 客服消息常见失败码的中文补充说明。 */
function wechatPushHint (errcode: number): string {
  if (errcode === 45015) return '（超过 48 小时未互动，客服消息发不出去：请让对方先给公众号发一条消息）'
  if (errcode === 48001) return '（该公众号没有客服消息权限：需要认证服务号）'
  return ''
}
