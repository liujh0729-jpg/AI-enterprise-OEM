/**
 * 平台识别插件：按主域名注册，带请求/响应双向钩子。
 *
 * 移植自 res-downloader 的 core/shared/plugin.go 与 plugins/*.go 的范式：
 * 每个平台一个 Plugin（Domains / OnRequest / OnResponse），嗅探到的资源按域名归到
 * 对应平台；插件可以改写资源描述、类型，或从页面里提取真正的媒体地址。
 * 默认插件按 MimeMap 分类（见 hub-sniffer.ts）。
 */

export interface SniffContext {
  url: string
  domain: string
  type: string
  description: string
  html?: string
}

export interface SniffPatch {
  type?: string
  description?: string
  extraUrls?: string[]
}

export interface PlatformPlugin {
  key: string
  name: string
  /** 该插件负责的主域名（eTLD+1）。 */
  domains: () => string[]
  /** 请求阶段：可决定是否要抓这个资源。 */
  onRequest?: (ctx: SniffContext) => boolean
  /** 响应阶段：可改写类型/描述，或追加从页面里发现的媒体地址。 */
  onResponse?: (ctx: SniffContext) => SniffPatch | null
}

/** 内置插件清单：覆盖 res-downloader 里主要平台的识别逻辑（页面级提取，不做证书 MITM）。 */
export const BUILTIN_PLUGINS: PlatformPlugin[] = [
  {
    key: 'wechat-channels',
    name: '视频号',
    domains: () => ['qq.com', 'weixin.qq.com', 'channels.weixin.qq.com'],
    onResponse: (ctx) => {
      // 视频号播放页把真实媒体地址放在 objectDesc / finderVideoInfo 里。
      const match = /"url"\s*:\s*"(https?:[^"]+?\.(?:mp4|m3u8)[^"]*)"/i.exec(ctx.html || '')
      return {
        type: ctx.type === 'other' ? 'video' : ctx.type,
        description: '视频号视频',
        extraUrls: match ? [JSON.parse('"' + match[1] + '"')] : [],
      }
    },
  },
  {
    key: 'douyin',
    name: '抖音',
    domains: () => ['douyin.com', 'iesdouyin.com'],
    onResponse: ctx => ({ description: ctx.description || '抖音作品' }),
  },
  {
    key: 'xhs',
    name: '小红书',
    domains: () => ['xiaohongshu.com', 'xhscdn.com'],
    onResponse: ctx => ({ description: ctx.description || '小红书笔记' }),
  },
  {
    key: 'bilibili',
    name: '哔哩哔哩',
    domains: () => ['bilibili.com', 'bilivideo.com', 'hdslb.com'],
    onResponse: (ctx) => {
      // B 站音视频分离：音频流地址（音频或 dash 音频段）标为 audio，其余保留原类型。
      const type = /audio|\.m4a|\.mp3|\.aac/i.test(ctx.url) ? 'audio' : ctx.type
      return { type, description: ctx.description || 'B站媒体' }
    },
  },
  {
    key: 'kuaishou',
    name: '快手',
    domains: () => ['kuaishou.com', 'gifshow.com'],
    onResponse: ctx => ({ description: ctx.description || '快手作品' }),
  },
  {
    key: 'youtube',
    name: 'YouTube',
    domains: () => ['youtube.com', 'googlevideo.com', 'ytimg.com'],
    onResponse: ctx => ({ description: ctx.description || 'YouTube 媒体' }),
  },
  {
    key: 'instagram',
    name: 'Instagram',
    domains: () => ['instagram.com', 'cdninstagram.com', 'fbcdn.net'],
    onResponse: ctx => ({ description: ctx.description || 'Instagram 媒体' }),
  },
  {
    key: 'tiktok',
    name: 'TikTok',
    domains: () => ['tiktok.com', 'tiktokcdn.com'],
    onResponse: ctx => ({ description: ctx.description || 'TikTok 媒体' }),
  },
]

/** 按域名找插件：最长的域名后缀优先。 */
export function pluginForDomain (domain: string, plugins: PlatformPlugin[] = BUILTIN_PLUGINS): PlatformPlugin | null {
  const name = String(domain || '').toLowerCase()
  let best: PlatformPlugin | null = null
  let bestLength = -1
  for (const plugin of plugins) {
    for (const candidate of plugin.domains()) {
      if ((name === candidate || name.endsWith('.' + candidate)) && candidate.length > bestLength) {
        best = plugin
        bestLength = candidate.length
      }
    }
  }
  return best
}

/** 运行插件链：先 onRequest 过滤，再 onResponse 合并改写结果。 */
export function applyPlugins (ctx: SniffContext, plugins: PlatformPlugin[] = BUILTIN_PLUGINS): SniffPatch & { platform: string } {
  const plugin = pluginForDomain(ctx.domain, plugins)
  const out: SniffPatch & { platform: string } = { platform: plugin ? plugin.name : '' }
  if (!plugin) return out
  const merged: SniffContext = { ...ctx }
  if (plugin.onRequest && !plugin.onRequest(merged)) return out
  const patch = plugin.onResponse ? plugin.onResponse(merged) : null
  if (!patch) return out
  if (patch.type) out.type = patch.type
  if (patch.description) out.description = patch.description
  if (patch.extraUrls && patch.extraUrls.length) out.extraUrls = patch.extraUrls
  return out
}
