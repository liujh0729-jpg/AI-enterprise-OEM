/**
 * 微信公众号官方接口发布：配置 AppID/AppSecret 后，Word 多平台发送可直接创建草稿并提交发布。
 * AppSecret 只存宿主凭据服务；AppID/作者/封面素材与营销工具共用同一份设置。
 */
import {
  loadMarketingSettings as loadSettings,
  saveMarketingSettings as saveSettings,
  WECHAT_MP_SECRET_REF,
  WechatMpClient,
  WechatMpError,
} from '../awb-marketing/public.ts'
import { rasterizeSvg } from '../shared/svg-raster.ts'
import { publishHtmlFromBlocks, publishTextFromBlocks, type WordPublishResult } from './word-publish.ts'
import type { WordDoc } from './word-types.ts'

export interface WechatCredentialStore {
  get(name: string): Promise<string | null>
  set(name: string, value: string): Promise<void>
  remove(name: string): Promise<void>
}

export interface WechatConfigStatus {
  configured: boolean
  appId: string
  secretConfigured: boolean
  author: string
  thumbMediaIdConfigured: boolean
}

interface CoverImage {
  bytes: Uint8Array
  filename: string
  contentType: string
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function errorMessage(error: unknown): string {
  if (error instanceof WechatMpError) return error.guidance ? `${error.message}（${error.guidance}）` : error.message
  return error instanceof Error ? error.message : String(error)
}

function coverFromDoc(doc: WordDoc): CoverImage | null {
  for (const block of doc.blocks) {
    if (block.type !== 'image') continue
    const mime = block.mime.toLowerCase()
    if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/jpg') continue
    if (!block.base64) continue
    const buffer = Buffer.from(block.base64, 'base64')
    if (!buffer.length) continue
    const jpeg = mime !== 'image/png'
    return {
      bytes: new Uint8Array(buffer),
      filename: jpeg ? 'cover.jpg' : 'cover.png',
      contentType: jpeg ? 'image/jpeg' : 'image/png',
    }
  }
  return null
}

async function defaultCover(title: string): Promise<CoverImage> {
  const line = escapeXml(title.slice(0, 22))
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="383" viewBox="0 0 900 383">',
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">',
    '<stop offset="0" stop-color="#1d4ed8"/><stop offset="1" stop-color="#0ea5e9"/>',
    '</linearGradient></defs>',
    '<rect width="900" height="383" fill="url(#g)"/>',
    '<circle cx="760" cy="80" r="170" fill="rgba(255,255,255,0.12)"/>',
    '<rect x="60" y="215" width="88" height="8" rx="4" fill="rgba(255,255,255,0.85)"/>',
    `<text x="60" y="180" font-family="Microsoft YaHei, PingFang SC, Noto Sans SC, Arial, sans-serif" font-size="48" font-weight="700" fill="#ffffff">${line}</text>`,
    '<text x="60" y="282" font-family="Microsoft YaHei, PingFang SC, Noto Sans SC, Arial, sans-serif" font-size="22" fill="rgba(255,255,255,0.85)">AIPDD · 微信公众号</text>',
    '</svg>',
  ].join('')
  const bytes = await rasterizeSvg(svg, { format: 'png', scale: 1, background: '#ffffff' }, {
    density: 96,
    unavailable: () => new Error('公众号封面生成缺少图像渲染组件 sharp；请在文档中插入一张图片作为封面后重试。'),
  })
  return { bytes, filename: 'cover.png', contentType: 'image/png' }
}

export class WechatPublishService {
  constructor(
    private readonly credentials?: WechatCredentialStore,
    private readonly client: WechatMpClient = new WechatMpClient(),
  ) {}

  private async secret(): Promise<string> {
    if (!this.credentials) return ''
    try {
      return ((await this.credentials.get(WECHAT_MP_SECRET_REF)) ?? '').trim()
    } catch {
      return ''
    }
  }

  async status(): Promise<WechatConfigStatus> {
    const settings = await loadSettings()
    const secret = await this.secret()
    const appId = settings.wechat.appId.trim()
    return {
      configured: Boolean(appId && secret),
      appId,
      secretConfigured: Boolean(secret),
      author: settings.wechat.author,
      thumbMediaIdConfigured: Boolean(settings.wechat.thumbMediaId.trim()),
    }
  }

  async configured(): Promise<boolean> {
    try {
      const current = await this.status()
      return current.configured
    } catch {
      return false
    }
  }

  async saveConfig(input: Record<string, unknown>): Promise<WechatConfigStatus> {
    const current = await loadSettings()
    if (input.clearSecret === true) {
      if (!this.credentials) throw new Error('宿主凭据服务不可用：无法清除公众号 AppSecret')
      await this.credentials.remove(WECHAT_MP_SECRET_REF)
    } else if (input.secret !== undefined) {
      const secret = textOf(input.secret)
      if (secret) {
        if (!this.credentials) throw new Error('宿主凭据服务不可用：无法保存公众号 AppSecret')
        await this.credentials.set(WECHAT_MP_SECRET_REF, secret)
      }
    }
    const appId = input.appId === undefined ? current.wechat.appId : textOf(input.appId).slice(0, 64)
    const author = input.author === undefined ? current.wechat.author : textOf(input.author).slice(0, 16)
    const thumbMediaId = input.thumbMediaId === undefined
      ? current.wechat.thumbMediaId
      : textOf(input.thumbMediaId).slice(0, 200)
    await saveSettings({
      ...current,
      wechat: { appId, author, thumbMediaId },
    })
    return this.status()
  }

  /** 用 Stable Token 接口验证 AppID / AppSecret 与当前出口 IP 白名单。 */
  async test(): Promise<{ ok: true; status: WechatConfigStatus }> {
    const settings = await loadSettings()
    const appId = settings.wechat.appId.trim()
    if (!appId) throw new Error('请先填写微信公众号 AppID')
    const secret = await this.secret()
    if (!secret) throw new Error('请先填写微信公众号 AppSecret')
    try {
      await this.client.accessToken(appId, secret)
    } catch (error) {
      throw new Error(errorMessage(error))
    }
    return { ok: true, status: await this.status() }
  }

  /** 通过公众号官方接口发布 Word 文档：上传封面 → 创建草稿 → 提交发布。 */
  async publish(input: { doc: WordDoc; title: string }): Promise<WordPublishResult> {
    const settings = await loadSettings()
    const appId = settings.wechat.appId.trim()
    if (!appId) throw new Error('尚未配置微信公众号 AppID：请点击微信公众号后的「配置」填写')
    const secret = await this.secret()
    if (!secret) throw new Error('尚未配置微信公众号 AppSecret：请点击微信公众号后的「配置」填写')
    const title = (input.title || input.doc.title || '').trim().slice(0, 32)
    if (!title) throw new Error('请填写发布标题')
    const content = publishHtmlFromBlocks(input.doc.blocks)
    if (!content.trim()) throw new Error('文档内容为空，无法发送到微信公众号')
    const digest = publishTextFromBlocks(input.doc.blocks).replace(/\s+/g, ' ').trim().slice(0, 120)

    let token: string
    try {
      token = await this.client.accessToken(appId, secret)
    } catch (error) {
      throw new Error(errorMessage(error))
    }
    let thumbMediaId = settings.wechat.thumbMediaId.trim()
    try {
      if (!thumbMediaId) {
        const cover = coverFromDoc(input.doc) || await defaultCover(title)
        thumbMediaId = await this.client.uploadImage(token, cover.bytes, cover.filename, cover.contentType)
      }
    } catch (error) {
      throw new Error(errorMessage(error))
    }
    let mediaId: string
    try {
      mediaId = await this.client.addDraft(token, {
        title,
        author: settings.wechat.author.slice(0, 16),
        digest,
        content,
        thumbMediaId,
      })
    } catch (error) {
      throw new Error(errorMessage(error))
    }
    try {
      const publishId = await this.client.submitPublish(token, mediaId)
      let publishedUrl = ''
      let note = `草稿已提交发布（publish_id=${publishId}）`
      try {
        const state = await this.client.publishStatus(token, publishId)
        if (state.articleUrl) publishedUrl = state.articleUrl
        if (state.status === 0) note = publishedUrl ? `发布成功：${publishedUrl}` : `发布成功（publish_id=${publishId}）`
        else if (state.status === 1) note = `已提交发布，平台处理中（publish_id=${publishId}）；稍后可在公众号后台「发表记录」查看`
      } catch (error) {
        void error
      }
      return {
        platform: 'weixin',
        name: '微信公众号',
        status: 'SUCCESS',
        method: 'api',
        publishedUrl,
        errorMsg: '',
        note,
      }
    } catch (error) {
      return {
        platform: 'weixin',
        name: '微信公众号',
        status: 'FILLED',
        method: 'api',
        publishedUrl: '',
        errorMsg: '',
        note: `草稿已创建（media_id=${mediaId}），但自动发布未完成：${errorMessage(error)}。请到公众号后台草稿箱核对并手动发布。`,
      }
    }
  }
}
