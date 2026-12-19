import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import type { Context } from '@deepseek-ai/cordis'
import { OutboundHttpError, fetchJson } from '../net.ts'

/** AppSecret 只存宿主凭据服务；AppID 与作者等非敏感配置走插件设置。 */
export const WECHAT_MP_SECRET_REF = 'WECHAT_MP_APPSECRET'
export const WECHAT_MP_BASE = 'https://api.weixin.qq.com'

export const WECHAT_ARTICLE_STATUSES: ReadonlyArray<{ value: 'DRAFT' | 'SENT' | 'PUBLISHED' | 'FAILED'; label: string }> = [
  { value: 'DRAFT', label: '草稿' },
  { value: 'SENT', label: '已进草稿箱' },
  { value: 'PUBLISHED', label: '已发布' },
  { value: 'FAILED', label: '失败' },
]

export class WechatMpError extends Error {
  constructor(readonly code: string, message: string, readonly guidance: string) {
    super(message)
    this.name = 'WechatMpError'
  }
}

export interface WechatArticlePromptInput {
  topic: string
  audience: string
  tone: string
  words: number
}

export interface WechatArticleDraft {
  title: string
  digest: string
  content: string
}

export function buildWechatArticlePrompt (input: WechatArticlePromptInput): string {
  return [
    '你是微信公众号主编，请写一篇可直接排版的公众号文章，只输出一个 JSON 对象，不要解释、不要 markdown 代码块。',
    `主题：${input.topic}`,
    input.audience ? `目标读者：${input.audience}` : '',
    input.tone ? `语气：${input.tone}` : '',
    `篇幅：约 ${Math.max(300, Math.min(4000, input.words))} 字`,
    '输出格式：{"title":"标题","digest":"摘要","content":"HTML 正文"}',
    '要求：标题不超过 60 字；摘要不超过 120 字；content 是公众号可用的 HTML，只使用 p、h2、h3、ul、ol、li、strong、em、blockquote、br、a 标签，不要 style、script、iframe、图片和外链脚本；事实不足时明确写“待补充”，不编造数据。',
  ].filter(Boolean).join('\n')
}

function text (value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 只保留公众号排版需要的结构，去掉脚本、样式与事件属性。 */
export function sanitizeWechatHtml (value: unknown): string {
  return text(value)
    .replace(/<\s*(script|style|iframe|object|embed|form|input|textarea)[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed|form|input|textarea)[^>]*\/?\s*>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .slice(0, 20_000)
}

export function normalizeWechatArticle (raw: unknown): WechatArticleDraft {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('公众号文章不是 JSON 对象')
  const row = raw as Record<string, unknown>
  const title = (text(row.title) || '未命名公众号文章').slice(0, 64)
  const digest = (text(row.digest) || text(row.summary)).slice(0, 120)
  const content = sanitizeWechatHtml(row.content || row.body || row.html)
  if (!content) throw new Error('模型没有返回公众号正文')
  return { title, digest, content }
}

interface WechatClientOptions {
  baseUrl?: string
  fetchImpl?: typeof fetch | undefined
  timeoutMs?: number
}

interface WechatEnvelope {
  errcode?: number
  errmsg?: string
  access_token?: string
  expires_in?: number
  media_id?: string
  publish_id?: string
  publish_status?: number
  article_detail?: { item?: Array<{ article_url?: string; title?: string }> }
}

export class WechatMpClient {
  /** 注入的 fetch；不传时交给统一出站出口在调用时取全局 fetch。 */
  private readonly fetchImpl: typeof fetch | undefined
  private readonly baseUrl: string
  private readonly timeoutMs: number

  constructor (options: WechatClientOptions = {}) {
    this.fetchImpl = options.fetchImpl
    this.baseUrl = (options.baseUrl ?? WECHAT_MP_BASE).replace(/\/+$/, '')
    this.timeoutMs = options.timeoutMs ?? 30_000
  }

  private async request<T extends WechatEnvelope> (path: string, body: unknown, action: string): Promise<T> {
    let raw: unknown
    try {
      raw = await fetchJson(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        timeoutMs: this.timeoutMs,
        fetchImpl: this.fetchImpl,
      })
    } catch (error) {
      throw this.mapOutbound(error, action)
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new WechatMpError('WECHAT_INVALID_RESPONSE', '微信公众平台返回数据异常', '稍后重试；若持续失败请检查公众号接口权限与 IP 白名单。')
    }
    const payload = raw as T
    if (typeof payload.errcode === 'number' && payload.errcode !== 0) {
      const code = payload.errcode
      const message = text(payload.errmsg) || `HTTP ${code}`
      throw new WechatMpError(`WECHAT_${code}`, `${action}失败：${message}`, wechatGuidance(code))
    }
    return payload
  }

  /** 统一出口的错误 → 原有 WECHAT_* 错误码：errcode 优先，其次 HTTP 状态，网络类按不可达处理。 */
  private mapOutbound (error: unknown, action: string): WechatMpError {
    if (error instanceof OutboundHttpError) {
      if (error.kind === 'status') {
        const status = error.detail.status ?? 0
        const body = error.detail.payload
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return new WechatMpError('WECHAT_INVALID_RESPONSE', `微信公众平台返回非 JSON（HTTP ${status}）`, '稍后重试；若持续失败请检查公众号接口权限与 IP 白名单。')
        }
        const envelope = body as WechatEnvelope
        const code = typeof envelope.errcode === 'number' ? envelope.errcode : status
        const message = text(envelope.errmsg) || `HTTP ${status}`
        return new WechatMpError(`WECHAT_${code}`, `${action}失败：${message}`, wechatGuidance(code))
      }
      if (error.kind === 'payload') {
        return new WechatMpError('WECHAT_INVALID_RESPONSE', `微信公众平台返回非 JSON（HTTP ${error.detail.status ?? 0}）`, '稍后重试；若持续失败请检查公众号接口权限与 IP 白名单。')
      }
      return new WechatMpError('WECHAT_UNREACHABLE', `微信公众平台不可达：${error.message}`, '检查网络后重试。')
    }
    return new WechatMpError('WECHAT_UNREACHABLE', `微信公众平台不可达：${error instanceof Error ? error.message : String(error)}`, '检查网络后重试。')
  }

  async accessToken (appId: string, secret: string): Promise<string> {
    const payload = await this.request<WechatEnvelope>('/cgi-bin/stable_token', {
      grant_type: 'client_credential',
      appid: appId,
      secret,
      force_refresh: false,
    }, '获取 access_token')
    const token = text(payload.access_token)
    if (!token) throw new WechatMpError('WECHAT_NO_TOKEN', '微信没有返回 access_token', '检查 AppID / AppSecret 与公众号接口权限。')
    return token
  }

  /** 上传永久图片素材（封面用）：multipart/form-data，返回 media_id。 */
  async uploadImage (token: string, bytes: Uint8Array, filename: string, contentType = 'image/png'): Promise<string> {
    const safeName = (filename || 'cover.png').replace(/["\r\n]/g, '_')
    const boundary = `----awbotdshWechat${Date.now()}`
    const encoder = new TextEncoder()
    const head = encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="media"; filename="${safeName}"\r\n`
      + `Content-Type: ${contentType}\r\n\r\n`,
    )
    const tail = encoder.encode(`\r\n--${boundary}--\r\n`)
    const body = new Uint8Array(head.byteLength + bytes.byteLength + tail.byteLength)
    body.set(head, 0)
    body.set(bytes, head.byteLength)
    body.set(tail, head.byteLength + bytes.byteLength)
    let raw: unknown
    try {
      raw = await fetchJson(`${this.baseUrl}/cgi-bin/material/add_material?access_token=${encodeURIComponent(token)}&type=image`, {
        method: 'POST',
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body,
        timeoutMs: 60_000,
        fetchImpl: this.fetchImpl,
      })
    } catch (error) {
      throw this.mapOutbound(error, '上传封面素材')
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new WechatMpError('WECHAT_INVALID_RESPONSE', '微信公众平台返回数据异常', '稍后重试；若持续失败请检查公众号接口权限与 IP 白名单。')
    }
    const payload = raw as WechatEnvelope
    if (typeof payload.errcode === 'number' && payload.errcode !== 0) {
      throw new WechatMpError(`WECHAT_${payload.errcode}`, `上传封面素材失败：${text(payload.errmsg) || `errcode ${payload.errcode}`}`, wechatGuidance(payload.errcode))
    }
    const mediaId = text(payload.media_id)
    if (!mediaId) throw new WechatMpError('WECHAT_NO_MEDIA_ID', '微信没有返回封面素材 media_id', '稍后重试；若持续失败请检查公众号素材接口权限。')
    return mediaId
  }

  async addDraft (
    token: string,
    article: { title: string; author: string; digest: string; content: string; thumbMediaId: string },
  ): Promise<string> {
    const payload = await this.request<WechatEnvelope>(`/cgi-bin/draft/add?access_token=${encodeURIComponent(token)}`, {
      articles: [{
        title: article.title.slice(0, 32),
        author: article.author.slice(0, 16),
        digest: article.digest.slice(0, 120),
        content: article.content,
        thumb_media_id: article.thumbMediaId,
        need_open_comment: 0,
        only_fans_can_comment: 0,
      }],
    }, '创建草稿')
    const mediaId = text(payload.media_id)
    if (!mediaId) throw new WechatMpError('WECHAT_NO_MEDIA_ID', '微信没有返回草稿 media_id', '稍后重试；若持续失败请检查公众号草稿箱权限。')
    return mediaId
  }

  async submitPublish (token: string, mediaId: string): Promise<string> {
    const payload = await this.request<WechatEnvelope>(`/cgi-bin/freepublish/submit?access_token=${encodeURIComponent(token)}`, {
      media_id: mediaId,
    }, '发布文章')
    const publishId = text(payload.publish_id)
    if (!publishId) throw new WechatMpError('WECHAT_NO_PUBLISH_ID', '微信没有返回 publish_id', '稍后到公众平台「发表记录」查看发布结果。')
    return publishId
  }

  /** 查询一次发布任务状态：0 成功、1 发布中、其余为失败/异常；成功时尽量取文章链接。 */
  async publishStatus (token: string, publishId: string): Promise<{ status: number; articleUrl: string }> {
    const payload = await this.request<WechatEnvelope>(`/cgi-bin/freepublish/get?access_token=${encodeURIComponent(token)}`, {
      publish_id: publishId,
    }, '查询发布状态')
    const status = typeof payload.publish_status === 'number' ? payload.publish_status : -1
    const items = payload.article_detail && Array.isArray(payload.article_detail.item) ? payload.article_detail.item : []
    const articleUrl = items.map(item => text(item.article_url)).find(Boolean) ?? ''
    return { status, articleUrl }
  }
}

/** 微信错误码 → 可执行指引；保留原始错误码便于排查。 */
export function wechatGuidance (code: number): string {
  if (code === 40001 || code === 40013) return 'AppID / AppSecret 无效：请到「公众号内容 · 发送配置」核对后重试。'
  if (code === 40164) return '当前出口 IP 不在公众号 IP 白名单：请到微信公众平台「设置与开发 → 基本配置」加入本机公网 IP。'
  if (code === 45009) return '公众号接口调用额度已用完：请稍后重试或检查公众平台额度。'
  if (code === 48001) return '公众号没有该接口权限：请确认账号类型与接口权限，认证服务号才支持发布接口。'
  if (code === 40007) return 'thumb_media_id 无效：请到公众平台素材库取永久图片素材的 media_id。'
  return '微信公众平台返回错误：请检查发送配置、接口权限与 IP 白名单后重试。'
}

export async function resolveWechatSecret (ctx: Context): Promise<string> {
  const value = await resolveCredentialRef(ctx, credentialRef(WECHAT_MP_SECRET_REF)).catch(() => undefined)
  return (value ?? '').trim()
}
