/**
 * 链接下载：整段分享文案识别链接、读取作品信息、下载媒体，并默认存入
 * 「数字资产管理」的本地仓库；下载历史与批量导出。
 *
 * 链接解析与媒体下载复用宿主统一出口（ctx.web 搜索/取页、出站 fetchText），
 * 落盘走 HubDeps.saveAsset（awbotdsh-api-link 的资产服务），不写浏览器下载目录。
 */
import type { HubDeps, HubModule } from './hub.ts'
import type { HubCounterKey } from './hub-store.ts'

/** 从整段分享文案里抽出 http(s) 链接：支持全角空格、HTML 实体与 URL 编码片段。 */
export function extractLinks (raw: string): string[] {
  const decoded = raw
    .replace(/&amp;/g, '&')
    .replace(/&#x2F;/gi, '/')
    .replace(/&#47;/g, '/')
    .replace(/\u3000/g, ' ')
  let text = decoded
  try { text = decodeURIComponent(decoded.replace(/\+/g, ' ')) } catch { /* 保留原文 */ }
  const matches = text.match(/https?:\/\/[^\s"'<>()\u4e00-\u9fff，。；！？、）】]+/gi) || []
  return [...new Set(matches.map(link => link.replace(/[.,;:!?)]+$/, '')))]
}

/** 从页面 HTML 里抽标题、封面与作者（够用的最小实现，缺失就留空）。 */
export function readWorkInfo (html: string): { title: string; cover: string; author: string } {
  const pick = (pattern: RegExp): string => (pattern.exec(html)?.[1] ?? '').trim().slice(0, 300)
  return {
    title: pick(/<title[^>]*>([\s\S]*?)<\/title>/i) || pick(/property="og:title" content="([^"]*)"/i),
    cover: pick(/property="og:image" content="([^"]*)"/i),
    author: pick(/property="og:site_name" content="([^"]*)"/i),
  }
}

interface DownloadRecord {
  id: number
  url: string
  title: string
  platform: string
  status: 'DONE' | 'FAILED' | 'RECORDED'
  localPath: string
  note: string
  createdAt: string
}

export function createDownloadModule (): HubModule {
  return {
    name: 'download',
    actions: ['download'],
    read: async (deps, action) => {
      if (action === 'download') {
        const db = deps.store.snapshot()
        const root = await deps.assetRoot().catch(() => '')
        return { records: db.works.filter(item => item.downloadStatus !== 'PENDING').slice(-50).reverse(), assetRoot: root }
      }
      throw new Error('接口不存在')
    },
    write: async (deps, action, body) => {
      if (action === 'download/parse') {
        const links = extractLinks(String(body.text ?? ''))
        return { links }
      }
      if (action === 'download/info') {
        const links = Array.isArray(body.links) ? body.links.flatMap(item => typeof item === 'string' ? [item] : []) : []
        if (!links.length) throw new Error('没有可识别的链接：请粘贴完整的分享文案或链接')
        const rows = []
        for (const link of links.slice(0, 10)) {
          try {
            const html = await fetchPage(deps, link)
            rows.push({ url: link, ...readWorkInfo(html) })
          } catch (error) {
            rows.push({ url: link, title: '', cover: '', author: '', error: error instanceof Error ? error.message : String(error) })
          }
        }
        return { rows }
      }
      if (action === 'download/start') {
        const links = Array.isArray(body.links) ? body.links.flatMap(item => typeof item === 'string' ? [item] : []) : []
        if (!links.length) throw new Error('没有可下载的链接')
        const root = await deps.assetRoot().catch(() => '')
        if (!root) throw new Error('还没有设置「数字资产」的本地仓库：请到「数字资产 → 设置」选择本地根目录后再下载')
        const saved: DownloadRecord[] = []
        for (const link of links.slice(0, 20)) {
          const record = await downloadOne(deps, link, Boolean(body.saveCover))
          saved.push(record)
        }
        return { saved, assetRoot: root }
      }
      if (action === 'download/delete') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        return deps.store.mutate((db) => {
          db.works = db.works.filter(item => !ids.includes(item.id))
          return { deleted: ids.length }
        })
      }
      throw new Error('接口不存在')
    },
  }
}

async function fetchPage (deps: HubDeps, url: string): Promise<string> {
  const web = deps.ctx.get('web') as { fetch?: (request: { url: string }, signal?: AbortSignal) => Promise<{ statusCode: number; body: { content: string } }> } | undefined
  if (web && typeof web.fetch === 'function') {
    const result = await web.fetch({ url }, AbortSignal.timeout(20_000))
    if (result.statusCode >= 400) throw new Error(`HTTP ${result.statusCode}`)
    return result.body.content
  }
  throw new Error('宿主网页抓取服务不可用：请安装并启用 awbotdsh-api-link 的网页能力')
}

async function downloadOne (deps: HubDeps, url: string, saveCover: boolean): Promise<DownloadRecord> {
  const html = await fetchPage(deps, url)
  const info = readWorkInfo(html)
  const media = /property="og:video" content="([^"]*)"/i.exec(html)?.[1] || /property="og:image" content="([^"]*)"/i.exec(html)?.[1] || ''
  let localPath = ''
  let note = ''
  if (media) {
    try {
      const response = await fetch(media)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const bytes = new Uint8Array(await response.arrayBuffer())
      const ext = /\.(mp4|jpg|jpeg|png|webp|gif)(\?|$)/i.exec(media)?.[1] || 'bin'
      localPath = await deps.saveAsset(`${slug(info.title || 'work')}-${Date.now()}.${ext}`, bytes)
      if (saveCover && info.cover) {
        const cover = await fetch(info.cover)
        if (cover.ok) await deps.saveAsset(`${slug(info.title || 'work')}-cover.jpg`, new Uint8Array(await cover.arrayBuffer()))
      }
    } catch (error) {
      note = error instanceof Error ? error.message : String(error)
    }
  } else {
    note = '页面没有可直接下载的媒体，只记录了元数据'
  }
  const saved = await deps.store.mutate((db) => {
    const id = deps.store.nextId(db, 'shares' as HubCounterKey)
    const row: DownloadRecord = {
      id,
      url,
      title: info.title || url,
      platform: info.author,
      status: localPath ? 'DONE' : note ? 'RECORDED' : 'FAILED',
      localPath,
      note,
      createdAt: new Date().toISOString(),
    }
    return row
  })
  return saved
}

function slug (value: string): string {
  return value.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60) || 'work'
}
