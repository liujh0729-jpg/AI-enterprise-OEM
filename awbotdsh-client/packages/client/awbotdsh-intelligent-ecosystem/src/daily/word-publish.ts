import type { WordBlock, WordDoc, WordRun } from './word-types.ts'

/** 多平台发送支持的渠道：与 AIPDD 浏览器扩展的发布平台编码一致。 */
export interface PublishPlatform {
  code: string
  name: string
}

export const PUBLISH_PLATFORMS: readonly PublishPlatform[] = [
  { code: 'weixin', name: '微信公众号' },
  { code: 'weibo', name: '微博' },
  { code: 'xiaohongshu', name: '小红书' },
  { code: 'douyin', name: '抖音' },
  { code: 'zhihu', name: '知乎' },
  { code: 'toutiao', name: '今日头条' },
  { code: 'kuaishou', name: '快手' },
  { code: 'weixin_channels', name: '微信视频号' },
  { code: 'zsxq', name: '知识星球' },
  { code: 'baijiahao', name: '百家号' },
  { code: 'bilibili', name: '哔哩哔哩' },
  { code: 'jianshu', name: '简书' },
  { code: 'douban', name: '豆瓣' },
]

export type PublishStatus = 'SUCCESS' | 'FILLED' | 'FAILED'

export interface PublishLog {
  platformCode: string
  status: string
  publishedUrl?: string
  errorMsg?: string
}

/** 浏览器插件与 CDP 发布能力（由 awbotdsh-api-link 的 awbotdshBrowser 服务提供）。 */
export interface BrowserPublishBridge {
  distribute(input: {
    platformCodes: string[]
    title: string
    content: string
    autoPublish: boolean
  }): Promise<{ jobId?: string; logs?: PublishLog[] }>
  cdpPublish(input: { platformCode: string; title: string; content: string; text: string }): Promise<{
    platformCode?: string
    status?: string
    publishedUrl?: string
    errorMsg?: string
  }>
}

export interface WechatPublishBridge {
  configured(): Promise<boolean>
  publish(input: { doc: WordDoc; title: string }): Promise<WordPublishResult>
}

export interface WordPublishResult {
  platform: string
  name: string
  status: PublishStatus
  method: 'extension' | 'cdp' | 'api' | 'none'
  publishedUrl: string
  errorMsg: string
  note?: string
}

export interface WordPublishResponse {
  ok: boolean
  results: WordPublishResult[]
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function runHtml(run: WordRun): string {
  let text = escapeHtml(run.text).replace(/\n/g, '<br>')
  if (!text) return ''
  if (run.href && /^(https?:|mailto:)/i.test(run.href)) text = `<a href="${escapeHtml(run.href)}">${text}</a>`
  if (run.bold) text = `<strong>${text}</strong>`
  if (run.italic) text = `<em>${text}</em>`
  if (run.underline) text = `<u>${text}</u>`
  if (run.strike) text = `<s>${text}</s>`
  const styles: string[] = []
  if (run.color) styles.push(`color:#${run.color.replace(/^#/, '')}`)
  if (run.fontSize) styles.push(`font-size:${run.fontSize}pt`)
  if (run.highlight) styles.push(`background-color:${escapeHtml(run.highlight)}`)
  if (styles.length) text = `<span style="${styles.join(';')}">${text}</span>`
  return text
}

function blockHtml(block: WordBlock): string {
  if (block.type === 'paragraph') {
    const inner = block.runs.map(runHtml).join('')
    if (!inner.trim()) return ''
    const style = block.style
    if (style === 'quote') return `<blockquote>${inner}</blockquote>`
    if (style === 'bullet') return `<ul><li>${inner}</li></ul>`
    if (style === 'number') return `<ol><li>${inner}</li></ol>`
    const heading = /^h[1-6]$/.test(style) ? Math.min(4, Math.max(2, Number(style.slice(1)) + 1)) : 0
    if (heading) return `<h${heading}>${inner}</h${heading}>`
    return `<p>${inner}</p>`
  }
  if (block.type === 'table') {
    const rows = block.rows
      .map(row => `<p>${row.map(cell => escapeHtml(cell)).join(' | ')}</p>`)
      .join('')
    return rows
  }
  if (block.type === 'image') return '<p>[图片]</p>'
  return '<hr>'
}

/** 文档块 -> 供平台发布使用的受限 HTML（只使用扩展白名单里的标签）。 */
export function publishHtmlFromBlocks(blocks: WordBlock[]): string {
  return blocks.map(blockHtml).filter(Boolean).join('\n')
}

/** 文档块 -> 纯文本（CDP 兜底填写与扩展不支持富文本时使用）。 */
export function publishTextFromBlocks(blocks: WordBlock[]): string {
  const lines: string[] = []
  for (const block of blocks) {
    if (block.type === 'paragraph') {
      const text = block.runs.map(run => run.text).join('')
      if (!text.trim()) continue
      if (block.style === 'bullet') lines.push(`- ${text}`)
      else if (block.style === 'number') lines.push(`1. ${text}`)
      else if (block.style === 'quote') lines.push(`> ${text}`)
      else if (/^h[1-6]$/.test(block.style)) lines.push(`## ${text}`)
      else lines.push(text)
    } else if (block.type === 'table') {
      for (const row of block.rows) lines.push(row.join(' | '))
    } else if (block.type === 'image') {
      lines.push('[图片]')
    } else {
      lines.push('---')
    }
  }
  return lines.join('\n\n')
}

function normalizeStatus(value: string | undefined, fallback: PublishStatus = 'FAILED'): PublishStatus {
  if (value === 'SUCCESS' || value === 'FILLED' || value === 'FAILED') return value
  return fallback
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const rawGuidance = error && typeof error === 'object' && 'guidance' in error
    ? (error as { guidance?: unknown }).guidance
    : undefined
  const guidance = typeof rawGuidance === 'string' ? rawGuidance : ''
  return guidance && !message.includes(guidance) ? `${message}（${guidance}）` : message
}

/**
 * 发送 Word 文档：微信公众号配置了官方接口凭证时优先走公众号 API；
 * 其余渠道先走 Chrome 插件（AIPDD 分发扩展）自动发布，扩展不可用或单平台失败时用 CDP 兜底。
 * @param doc - 待发送文档。
 * @param title - 发布标题（为空时退回文档标题）。
 * @param platforms - 目标平台编码列表。
 * @param bridge - 浏览器插件与 CDP 发布能力。
 * @param wechat - 微信公众号官方接口发布服务（可选）。
 */
export async function publishWordDoc(
  doc: WordDoc,
  title: string,
  platforms: string[],
  bridge: BrowserPublishBridge | undefined,
  wechat?: WechatPublishBridge,
): Promise<WordPublishResponse> {
  const finalTitle = title.trim() || doc.title.trim()
  if (!finalTitle) throw new Error('请填写发布标题')
  const unique = [...new Set(platforms.map(code => code.trim()).filter(Boolean))]
  if (!unique.length) throw new Error('请至少选择一个发布平台')
  const platformMap = new Map(PUBLISH_PLATFORMS.map(item => [item.code, item]))
  const unknown = unique.filter(code => !platformMap.has(code))
  if (unknown.length) throw new Error(`不支持的发布平台：${unknown.join('、')}`)
  const useWechatApi = unique.includes('weixin') && Boolean(wechat && await wechat.configured().catch(() => false))
  const browserPlatforms = useWechatApi ? unique.filter(code => code !== 'weixin') : unique
  if (browserPlatforms.length && !bridge) throw new Error('浏览器自动化服务未启用：请启用 awbotdsh-api-link 插件并准备受管浏览器')

  const content = publishHtmlFromBlocks(doc.blocks)
  const text = publishTextFromBlocks(doc.blocks)

  const extension = new Map<string, PublishLog>()
  let extensionError = ''
  if (browserPlatforms.length && bridge) {
    try {
      const outcome = await bridge.distribute({ platformCodes: browserPlatforms, title: finalTitle, content, autoPublish: true })
      for (const log of outcome.logs ?? []) {
        if (log.platformCode) extension.set(log.platformCode, log)
      }
    } catch (error) {
      extensionError = errorText(error)
    }
  }

  const results: WordPublishResult[] = []
  for (const code of unique) {
    const platform = platformMap.get(code)
    if (!platform) continue
    if (code === 'weixin' && useWechatApi && wechat) {
      try {
        results.push(await wechat.publish({ doc, title: finalTitle }))
      } catch (error) {
        results.push({
          platform: code,
          name: platform.name,
          status: 'FAILED',
          method: 'api',
          publishedUrl: '',
          errorMsg: errorText(error),
        })
      }
      continue
    }
    if (!bridge) {
      results.push({
        platform: code,
        name: platform.name,
        status: 'FAILED',
        method: 'none',
        publishedUrl: '',
        errorMsg: extensionError || errorText(new Error('浏览器自动化服务未启用')),
      })
      continue
    }
    const log = extension.get(code)
    const extStatus = log ? normalizeStatus(log.status) : undefined
    if (extStatus === 'SUCCESS' || extStatus === 'FILLED') {
      results.push({
        platform: code,
        name: platform.name,
        status: extStatus,
        method: 'extension',
        publishedUrl: log?.publishedUrl ?? '',
        errorMsg: log?.errorMsg ?? '',
      })
      continue
    }
    try {
      const fallback = await bridge.cdpPublish({ platformCode: code, title: finalTitle, content, text })
      const status = normalizeStatus(fallback.status)
      results.push({
        platform: code,
        name: platform.name,
        status,
        method: 'cdp',
        publishedUrl: fallback.publishedUrl ?? '',
        errorMsg: fallback.errorMsg ?? (status === 'FAILED' && log?.errorMsg ? log.errorMsg : ''),
      })
    } catch (error) {
      results.push({
        platform: code,
        name: platform.name,
        status: 'FAILED',
        method: 'cdp',
        publishedUrl: '',
        errorMsg: errorText(error) || log?.errorMsg || extensionError,
      })
    }
  }
  return {
    ok: results.length > 0 && results.every(item => item.status === 'SUCCESS' || item.status === 'FILLED'),
    results,
  }
}
