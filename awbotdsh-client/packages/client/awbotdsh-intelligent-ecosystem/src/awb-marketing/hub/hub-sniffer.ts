/**
 * 资源嗅探：从内置 Chromium 打开的页面里识别可下载的媒体资源。
 *
 * 移植自 res-downloader 的 MimeMap 分类与插件去重逻辑，但抓包方式改为复用
 * AWBotDSH 内置浏览器（不设系统代理、不装 CA 证书）：
 * - 嗅探：读取已打开页面的 DOM（video/img/audio/source 等标签与页面文本里的媒体直链）；
 * - 分类：Content-Type / 扩展名 → 类型与后缀（MimeMap 可配置）；
 * - 去重：按 URL 签名，重复的不再入库；
 * - 导入导出：resd 行（JSON）与纯 URL 两种格式，跨机器迁移。
 */
import type { HubModule } from './hub.ts'
import type { HubSniffedResource } from './hub-store.ts'
import { applyPlugins } from './hub-platform-plugins.ts'
import { matchDomainRule } from './hub-hls.ts'

export interface MimeEntry { type: HubSniffedResource['type']; suffix: string }

/** Content-Type → 类型与后缀；键可带通配前缀（如 'video/*'）。 */
export const DEFAULT_MIME_MAP: Record<string, MimeEntry> = {
  'video/mp4': { type: 'video', suffix: '.mp4' },
  'video/webm': { type: 'video', suffix: '.webm' },
  'video/quicktime': { type: 'video', suffix: '.mov' },
  'video/x-flv': { type: 'video', suffix: '.flv' },
  'video/mp2t': { type: 'video', suffix: '.ts' },
  'application/vnd.apple.mpegurl': { type: 'm3u8', suffix: '.m3u8' },
  'application/x-mpegurl': { type: 'm3u8', suffix: '.m3u8' },
  'audio/mpeg': { type: 'audio', suffix: '.mp3' },
  'audio/mp4': { type: 'audio', suffix: '.m4a' },
  'audio/aac': { type: 'audio', suffix: '.aac' },
  'audio/wav': { type: 'audio', suffix: '.wav' },
  'image/jpeg': { type: 'image', suffix: '.jpg' },
  'image/png': { type: 'image', suffix: '.png' },
  'image/webp': { type: 'image', suffix: '.webp' },
  'image/gif': { type: 'image', suffix: '.gif' },
  'image/avif': { type: 'image', suffix: '.avif' },
  'image/svg+xml': { type: 'image', suffix: '.svg' },
  'application/pdf': { type: 'pdf', suffix: '.pdf' },
  'font/woff2': { type: 'font', suffix: '.woff2' },
  'font/ttf': { type: 'font', suffix: '.ttf' },
  'text/csv': { type: 'table', suffix: '.csv' },
  'application/vnd.ms-excel': { type: 'table', suffix: '.xls' },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { type: 'table', suffix: '.xlsx' },
  'application/json': { type: 'doc', suffix: '.json' },
  'text/plain': { type: 'doc', suffix: '.txt' },
}

export const SNIFF_TYPES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'all', label: '全部' }, { value: 'image', label: '图片' }, { value: 'audio', label: '音频' },
  { value: 'video', label: '视频' }, { value: 'm3u8', label: 'm3u8' }, { value: 'live', label: '直播流' },
  { value: 'stream', label: '流数据' }, { value: 'table', label: '表格' }, { value: 'doc', label: '文档' },
  { value: 'pdf', label: 'pdf' }, { value: 'font', label: '字体' },
]

/** 按 Content-Type 或扩展名分类；未知返回 other。 */
export function classify (mimeOrUrl: string, mimeMap: Record<string, MimeEntry> = DEFAULT_MIME_MAP): MimeEntry {
  const value = (String(mimeOrUrl || '').toLowerCase().split(';')[0] ?? '').trim()
  const exact = mimeMap[value]
  if (exact) return exact
  const family = value.split('/')[0] ?? ''
  const wildcard = mimeMap[family + '/*']
  if (wildcard) return wildcard
  const ext = /\.([a-z0-9]{2,5})(?:\?|#|$)/i.exec(value)?.[1]?.toLowerCase()
  if (ext) {
    for (const entry of Object.values(mimeMap)) if (entry.suffix === '.' + ext) return entry
  }
  if (value === 'application/octet-stream') return { type: 'other', suffix: '' }
  return { type: 'other', suffix: '' }
}

/** 主域名（eTLD+1 的近似实现，覆盖常见双段后缀）。 */
const MULTI_SUFFIX = new Set(['com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'co.uk', 'org.uk', 'co.jp', 'co.kr', 'com.hk', 'com.tw'])
export function topDomain (hostname: string): string {
  const parts = String(hostname || '').toLowerCase().split('.').filter(Boolean)
  if (parts.length <= 2) return parts.join('.')
  const last2 = parts.slice(-2).join('.')
  if (MULTI_SUFFIX.has(last2)) return parts.slice(-3).join('.')
  return last2
}

/** 从页面 HTML/文本里抽取媒体直链（video/source/audio 标签与常见扩展名 URL）。 */
export function extractMediaUrls (html: string): string[] {
  const found = new Set<string>()
  const attr = /<(?:video|source|audio)[^>]+src="([^"]+)"/gi
  let match: RegExpExecArray | null
  while ((match = attr.exec(html))) if (match[1] !== undefined && /^https?:/i.test(match[1])) found.add(match[1])
  const direct = /https?:\/\/[^\s"'<>()]+?\.(?:mp4|m3u8|mp3|m4a|flv|ts|webm|mov|jpg|jpeg|png|webp|gif)(?:\?[^\s"'<>()]*)?/gi
  while ((match = direct.exec(html))) found.add(match[0] ?? '')
  return [...found]
}

/** resd 行导出：一行一个 JSON；导入兼容 JSON 行、JSON 数组与纯 URL 行。 */
export function parseImport (text: string): Array<{ url: string; description?: string; platform?: string }> {
  const rows: Array<{ url: string; description?: string; platform?: string }> = []
  for (const line of String(text || '').split(/\r?\n/).map(item => item.trim()).filter(Boolean)) {
    if (/^https?:\/\//i.test(line)) { rows.push({ url: line }); continue }
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>
      const value = parsed.url ?? parsed.Url ?? parsed.URL
      if (typeof value === 'string' && /^https?:\/\//i.test(value)) {
        rows.push({
          url: value,
          ...typeof parsed.description === 'string' ? { description: parsed.description } : {},
          ...typeof parsed.platform === 'string' ? { platform: parsed.platform } : {},
        })
      }
    } catch { /* 跳过无效行 */ }
  }
  return rows
}

export function fileNameFromUrl (url: string, suffix = ''): string {
  let name = ''
  try { name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '') } catch { name = url.split('/').pop() || '' }
  name = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').slice(0, 200)
  if (!name) name = 'resource'
  const hasExt = /\.[a-z0-9]{2,5}$/i.test(name)
  return hasExt || !suffix ? name : name + suffix
}

export function createSnifferModule (): HubModule {
  return {
    name: 'sniff',
    actions: ['sniff'],
    read: async (deps, action, query) => {
      const db = deps.store.snapshot()
      if (action === 'sniff') {
        const type = query.get('type') || 'all'
        const keyword = (query.get('keyword') || '').toLowerCase()
        return {
          items: db.sniffed.filter(item => (type === 'all' || item.type === type) && (!keyword || (item.url + ' ' + item.description).toLowerCase().indexOf(keyword) >= 0)),
          types: SNIFF_TYPES,
          mimeMap: (deps.settings().hub?.mimeMap as Record<string, MimeEntry> | undefined) || DEFAULT_MIME_MAP,
        }
      }
      throw new Error('接口不存在')
    },
    write: async (deps, action, body) => {
      if (action === 'sniff/scan') {
        // 读取当前打开页面的内容并从中提取媒体直链（内置浏览器，无需证书或系统代理）。
        const html = await deps.browser.read({ mode: 'html', maxChars: 2_000_000 })
        const urls = extractMediaUrls(html)
        if (!urls.length) return { added: 0, hint: '当前页面没有发现可下载的媒体资源：可在内置浏览器里打开播放页后再点一次' }
        const mimeMap = (deps.settings().hub?.mimeMap as Record<string, MimeEntry> | undefined) || DEFAULT_MIME_MAP
        // 域名拦截规则（可选）：配置后只保留匹配的资源，例如 `*.douyin.com` 或 `*` + `!static.qq.com`。
        const domainRules = String(deps.settings().hub?.domainRules ?? '')
        const kept = domainRules.trim()
          ? urls.filter(url => { try { return matchDomainRule(new URL(url).hostname, domainRules) } catch { return false } })
          : urls
        return deps.store.mutate((db) => {
          const existing = new Set(db.sniffed.map(item => item.url))
          let added = 0
          for (const url of kept.slice(0, 200)) {
            if (existing.has(url)) continue
            const domain = topDomain(new URL(url).hostname)
            const entry = classify(url, mimeMap)
            // 平台插件可改写类型/描述，或从页面里补出真正的媒体地址。
            const patched = applyPlugins({ url, domain, type: entry.type, description: fileNameFromUrl(url, entry.suffix), html })
            db.sniffed.push({
              id: deps.store.nextId(db, 'sniffed'), url, domain, mime: '', type: (patched.type || entry.type) as HubSniffedResource['type'], suffix: entry.suffix,
              size: 0, description: patched.description || fileNameFromUrl(url, entry.suffix), platform: patched.platform || '', status: 'READY',
              localPath: '', taskId: 0, createdAt: new Date().toISOString(),
            })
            existing.add(url)
            added += 1
          }
          return { added }
        })
      }
      if (action === 'sniff/delete') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : [Number(body.id || 0)]
        return deps.store.mutate((db) => { db.sniffed = db.sniffed.filter(item => !ids.includes(item.id)); return { deleted: ids.length } })
      }
      if (action === 'sniff/clear') {
        return deps.store.mutate((db) => {
          const keep = body.keepRunning === true
          const before = db.sniffed.length
          db.sniffed = keep ? db.sniffed.filter(item => item.status === 'RUNNING') : []
          return { cleared: before - db.sniffed.length }
        })
      }
      if (action === 'sniff/import') {
        const rows = parseImport(String(body.text || ''))
        if (!rows.length) throw new Error('没有识别到可导入的链接：每行一个链接或 resd JSON 行')
        return deps.store.mutate((db) => {
          const existing = new Set(db.sniffed.map(item => item.url))
          let added = 0
          for (const row of rows.slice(0, 500)) {
            if (existing.has(row.url)) continue
            const entry = classify(row.url)
            let domain = ''
            try { domain = topDomain(new URL(row.url).hostname) } catch { domain = '' }
            db.sniffed.push({
              id: deps.store.nextId(db, 'sniffed'), url: row.url, domain, mime: '', type: entry.type, suffix: entry.suffix,
              size: 0, description: row.description || fileNameFromUrl(row.url, entry.suffix), platform: row.platform || '',
              status: 'READY', localPath: '', taskId: 0, createdAt: new Date().toISOString(),
            })
            existing.add(row.url)
            added += 1
          }
          return { added }
        })
      }
      if (action === 'sniff/export') {
        const db = deps.store.snapshot()
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        const rows = ids.length ? db.sniffed.filter(item => ids.includes(item.id)) : db.sniffed
        const format = body.format === 'url' ? 'url' : 'resd'
        return {
          fileName: format === 'url' ? 'links.txt' : 'resources.resd',
          content: rows.map(item => format === 'url' ? item.url : JSON.stringify({ url: item.url, description: item.description, platform: item.platform, type: item.type })).join('\n'),
          count: rows.length,
        }
      }
      if (action === 'sniff/update') {
        const id = Number(body.id || 0)
        return deps.store.mutate((db) => {
          const row = db.sniffed.find(item => item.id === id)
          if (!row) throw new Error('资源不存在')
          if (typeof body.description === 'string') row.description = body.description.slice(0, 200)
          return row
        })
      }
      throw new Error('接口不存在')
    },
  }
}
