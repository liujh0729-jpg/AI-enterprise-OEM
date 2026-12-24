/**
 * AI 辅助的纯逻辑：自然语言转规则、拆分收件箱、清理判定、每日摘要与写作风格。
 *
 * 提示词与解析放在这里，模型调用由引擎经 {@link MailGeneration.ask} 注入；
 * 因此每条规则都能用固定输入测试，不依赖网络。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/mail-ai
 */

/** 一条 AI 生成的收信规则（尚未落库）。 */
export interface AiRuleDraft {
  name: string
  matchSender: string
  matchSubject: string
  matchHasAttachment: boolean
  action: 'skip' | 'summary' | 'draft' | 'auto_read' | 'move' | 'label' | 'delete' | 'forward'
  target: string
}

/** 拆分视图支持的条件种类；解析时据此收窄模型输出。 */
const splitKinds = ['unread', 'starred', 'from', 'to', 'olderThan', 'hasAttachment'] as const

/** 一个拆分收件箱的视图条件。 */
export interface SplitView {
  name: string
  matchAll: boolean
  conditions: Array<{ kind: 'unread' | 'starred' | 'from' | 'to' | 'olderThan' | 'hasAttachment'; value: string }>
}

/** AI 生成 HTML 邮件的提示词：兼容主流客户端的单文件 HTML。 */
export function htmlMailPrompt(input: { topic: string; intent: string; sender: string; tone: string }): { system: string; prompt: string } {
  return {
    system: `你是邮件排版设计师，输出一封可直接发送的中文 HTML 邮件。
要求：
- 单文件 HTML，只用内联 CSS；不用 JavaScript、iframe、表单控件、外部字体。
- 邮件正文宽度不超过 600px，结构包含页头、正文模块、可选按钮、页脚。
- 按钮用 <a> 加内联样式模拟；颜色不超过三种主色，正文用深灰、背景浅色。
- 不使用倒计时、动画、外部图片（可用纯 CSS 或 emoji 代替图标）。
- 只输出 HTML 代码块，不要解释。`,
    prompt: [
      `发件人：${input.sender}`,
      `主题：${input.topic}`,
      `邮件目的：${input.intent}`,
      `语气：${input.tone}`,
    ].join('\n'),
  }
}

/** 营销序列中的一封邮件（尚未落库）。 */
export interface CampaignEmail {
  stage: string
  subject: string
  subjectB: string
  body: string
  cta: string
}

/** 邮件营销序列的提示词：主题、受众与转化目标 → 3 封渐进式邮件。 */
export function campaignPrompt(input: { topic: string; audience: string; goal: string; sender: string }): { system: string; prompt: string } {
  return {
    system: `你是邮件营销专家，输出 3 封渐进式营销邮件：第 1 封建立认知（钩子）、第 2 封给价值与案例、第 3 封转化行动。
要求：
- 只输出 JSON 数组，共 3 项，每项字段：
  {"stage":"钩子|价值|转化","subject":"主题行 A","subjectB":"主题行 B","body":"邮件正文","cta":"行动号召"}
- 主题与用户输入保持同一种语言；不要编造未提供的事实、数据或客户名。
- body 可以是纯文本或简单 HTML；不要使用脚本、表单、外部图片。
- 不要输出 JSON 以外的解释文字。`,
    prompt: [
      `发件人：${input.sender}`,
      `邮件主题：${input.topic}`,
      `受众画像：${input.audience}`,
      `转化目标：${input.goal}`,
    ].join('\n'),
  }
}

/** 解析营销序列 JSON；容忍代码块围栏、对象包裹与坏项。 */
export function parseCampaign(raw: string): CampaignEmail[] {
  const rows = jsonCampaignRows(raw)
  return rows.slice(0, 3).flatMap((row) => {
    if (row === null || typeof row !== 'object') return []
    const item = row as Record<string, unknown>
    const subject = str(item.subject, 200)
    const body = str(item.body, 10000)
    if (subject === '' && body === '') return []
    return [{
      stage: str(item.stage, 20),
      subject,
      subjectB: str(item.subjectB, 200),
      body,
      cta: str(item.cta, 300),
    }]
  })
}

/** 从模型输出里取营销序列的行数组：数组、{ emails: [] } 或首个 JSON 数组。 */
function jsonCampaignRows(text: string): unknown[] {
  const raw = text.replace(/```(?:json)?/gi, '').trim()
  const start = raw.search(/[[{]/)
  const end = Math.max(raw.lastIndexOf(']'), raw.lastIndexOf('}'))
  if (start >= 0 && end > start) {
    try {
      const value: unknown = JSON.parse(raw.slice(start, end + 1))
      if (Array.isArray(value)) return value
      if (value !== null && typeof value === 'object') {
        const emails = (value as Record<string, unknown>).emails
        if (Array.isArray(emails)) return emails
      }
    } catch {
      // 整体不是合法 JSON 时退回按数组切片解析。
    }
  }
  return jsonArray(text)
}

/**
 * Host 侧的最小 HTML 消毒（没有 DOMParser）：去掉可执行标签、事件属性与 javascript: 链接。
 * 面板渲染时还会再做一次基于 DOM 的消毒，这里是纵深防御的第一层。
 */
export function sanitizeGeneratedHtml(html: string): string {
  return html
    .replace(/<\s*(script|iframe|object|embed|form|input|button|link|meta|base)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|iframe|object|embed|form|input|button|link|meta|base)\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(?:"|')?\s*(?:javascript|vbscript|data:text\/html)[^"'\s>]*/gi, '$1="#"')
    .slice(0, 200000)
}

/** 从模型输出里取出 HTML：优先代码块，其次第一个 <html 或 <div。 */
export function extractHtml(text: string): string {
  const fence = text.match(/```(?:html)?\s*([\s\S]*?)```/i)
  const body = fence?.[1] ?? text
  const start = body.search(/<(?:!doctype|html|body|div|table)\b/i)
  return start < 0 ? '' : body.slice(start).trim()
}

/** 把自然语言规则描述转成结构化规则的提示词。 */
export function rulesPrompt(description: string): { system: string; prompt: string } {
  return {
    system: `你是邮件规则助手。把用户的中文描述转成规则数组，只输出 JSON。
每条规则字段：
- name：简短名称（不超过 12 字）
- matchSender：发件人包含的地址或域名，空串表示不限
- matchSubject：主题包含的关键词，空串表示不限
- matchHasAttachment：布尔，是否要求含附件
- action：skip（标为已读并跳过）、summary（只摘要）、draft（只生成草稿）、auto_read（按默认处理并标已读）、move（移动到文件夹）、label（加标签）、delete（删除）、forward（转发）
- target：move 的文件夹、label 的标签名、forward 的收件地址；其它动作为空串
规则要尽量具体、少而准。只输出 JSON 数组，例如 [{"name":"发票","matchSender":"@billing.com","matchSubject":"","matchHasAttachment":false,"action":"label","target":"发票"}]`,
    prompt: `用户描述：${description.slice(0, 1000)}`,
  }
}

/** 解析规则数组；坏行丢弃，动作不在白名单的丢弃。 */
export function parseAiRules(text: string): AiRuleDraft[] {
  const rows = jsonArray(text)
  const actions = ['skip', 'summary', 'draft', 'auto_read', 'move', 'label', 'delete', 'forward']
  return rows.slice(0, 10).flatMap((row) => {
    const item = row as Record<string, unknown>
    const action = typeof item.action === 'string' && actions.includes(item.action) ? item.action : ''
    if (action === '') return []
    return [{
      name: str(item.name, 40) || 'AI 规则',
      matchSender: str(item.matchSender, 120),
      matchSubject: str(item.matchSubject, 120),
      matchHasAttachment: item.matchHasAttachment === true,
      action: action as AiRuleDraft['action'],
      target: str(item.target, 320),
    }]
  })
}

/** 把邮件样本转成拆分收件箱视图的提示词。 */
export function splitPrompt(samples: string[]): { system: string; prompt: string } {
  return {
    system: `你是收件箱整理助手。根据邮件样本，提出 2 到 4 个实用的收件箱分组（视图），只输出 JSON 数组。
每个视图字段：
- name：短标签（不超过 8 字），如「客户」「账单」「通知」
- matchAll：布尔，是否要求全部条件满足
- conditions：数组，每项 {kind, value}；kind 取 unread、starred、from、to、olderThan、hasAttachment；
  from/to 的 value 是地址或 @域名；olderThan 的 value 是天数；unread/starred/hasAttachment 的 value 为空串
分组要覆盖常见场景：需要回复的人、账单与收据、通知类、营销类。只输出 JSON 数组。`,
    prompt: `邮件样本：\n${samples.slice(0, 40).join('\n')}`,
  }
}

/** 解析拆分视图。 */
export function parseSplitViews(text: string): SplitView[] {
  return jsonArray(text).slice(0, 4).flatMap((row) => {
    const item = row as Record<string, unknown>
    const conditions = Array.isArray(item.conditions)
      ? item.conditions.flatMap((entry) => {
        if (entry === null || typeof entry !== 'object') return []
        const condition = entry as Record<string, unknown>
        const kind = splitKinds.find(candidate => candidate === condition.kind)
        if (kind === undefined) return []
        return [{ kind, value: str(condition.value, 200) }]
      })
      : []
    if (conditions.length === 0) return []
    const view: SplitView = { name: str(item.name, 20) || '分组', matchAll: item.matchAll !== false, conditions }
    return [view]
  })
}

/** 判断一封邮件是否命中一个拆分视图。 */
export function matchesSplit(view: SplitView, mail: {
  unread: boolean; starred?: boolean; fromAddress: string; receivedAt: string; hasAttachments: boolean
}, now = Date.now()): boolean {
  const checks = view.conditions.map((condition) => {
    if (condition.kind === 'unread') return mail.unread
    if (condition.kind === 'starred') return mail.starred === true
    if (condition.kind === 'hasAttachment') return mail.hasAttachments
    if (condition.kind === 'from') {
      const value = condition.value.toLowerCase().replace(/^@/, '')
      return mail.fromAddress.toLowerCase().includes(value)
    }
    if (condition.kind === 'to') return true
    const days = Number(condition.value) || 0
    return Date.parse(mail.receivedAt) <= now - days * 86400000
  })
  return view.matchAll ? checks.every(Boolean) : checks.some(Boolean)
}

/** 判定一封邮件是否可以直接归档的提示词。 */
export function cleanPrompt(mails: string[]): { system: string; prompt: string } {
  return {
    system: `你是收件箱清理助手。对每封邮件判断能否直接归档（不需要回复或保存）。
可以归档：营销、通知、自动提醒、已经处理过的社交消息。
不要归档：需要回复的、账单发票等财务凭证、法律或合同文件。
只输出 JSON 数组，每项 {"index":序号,"archive":true|false,"reason":"不超过 20 字"}，序号从 0 开始。`,
    prompt: mails.slice(0, 30).map((line, index) => `${index}. ${line}`).join('\n'),
  }
}

/** 解析清理结果：只保留归档项。 */
export function parseCleanDecisions(text: string): Array<{ index: number; reason: string }> {
  return jsonArray(text).flatMap((row) => {
    const item = row as Record<string, unknown>
    if (item.archive !== true) return []
    const index = Number(item.index)
    if (!Number.isInteger(index) || index < 0) return []
    return [{ index, reason: str(item.reason, 40) }]
  })
}

/** 每日摘要的提示词：把当天邮件压缩成可读的要点。 */
export function digestPrompt(day: string, mails: string[]): { system: string; prompt: string } {
  return {
    system: `你是邮件摘要助手。把一天的邮件汇总成简短中文摘要：
先一行总数，再按「需要处理 / 知会 / 可忽略」分组，每组 1 到 5 条，每条不超过 40 字，带发件人。
不要编造，不要罗列全部邮件。只输出纯文本。`,
    prompt: `日期：${day}\n邮件：\n${mails.slice(0, 60).join('\n')}`,
  }
}

/** 写作风格学习的提示词：从已发送内容总结可操作的风格规则。 */
export function stylePrompt(sentSamples: string[]): { system: string; prompt: string } {
  return {
    system: `你维护一份简短的写作风格指南，帮我按这个用户的风格起草邮件。
只总结重复出现的模式，不记一次性内容。
输出两段：
1. 「可执行规则：」3 到 6 条（称呼、长度、语气、是否加签名、段落结构）。
2. 「修改模式：」2 到 3 条简短前后对比。
不要包含姓名、地址、电话、链接等身份信息。总长不超过 1200 字，只输出纯文本。`,
    prompt: sentSamples.slice(0, 30).join('\n---\n').slice(0, 12000),
  }
}

/** 会议简报的提示词：把相关邮件整理成一页简报。 */
export function briefingPrompt(subject: string, mails: string[]): { system: string; prompt: string } {
  return {
    system: `你是会议简报助手。根据与会议主题相关的邮件写一页中文简报：
- 背景（2 句）
- 各方诉求（按人列点）
- 未决事项
- 建议准备的材料
只依据给出的邮件，不编造。只输出纯文本，不超过 400 字。`,
    prompt: `会议主题：${subject}\n相关邮件：\n${mails.slice(0, 20).join('\n')}`,
  }
}

/** 从模型输出里取 JSON 数组：容忍代码块与前后说明文字。 */
function jsonArray(text: string): unknown[] {
  const raw = text.replace(/```(?:json)?/gi, '').trim()
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  try {
    const value: unknown = JSON.parse(raw.slice(start, end + 1))
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

function str(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}
