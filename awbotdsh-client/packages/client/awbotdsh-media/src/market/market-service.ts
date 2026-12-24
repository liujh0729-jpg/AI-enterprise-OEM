/**
 * 工作流市场的应用服务：把来源文件变成卡片、详情与分页。
 *
 * 来源：
 *   - local：本机 ComfyUI 的已保存工作流（不需要 Key）；
 *   - cloud：Comfy Cloud 创意社区（需要用户自己的 API Key）。
 * 排序/筛选/分页是纯函数（`domain/catalog`），这里只负责取数与组装。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { MarketDownloadResult, MarketPage, MarketQuery, MarketWorkflowCard, MarketWorkflowDetail } from '../contract/market.js'
import { categoryTabs, filterCategory, filterMarket, paginate, sortMarket } from './domain/catalog.js'
import { LocalWorkflowSource, encodeUserDataPath, type ComfyRequester } from './adapters/local-source.js'
import { CloudWorkflowSource } from './adapters/cloud-source.js'
import { mediaLabel, mediaTypeOf, type MarketSourcePort, type WorkflowFile } from './adapters/workflow-files.js'
import { resolveCloudKey } from './cloud-key.js'

/** 分类键：按媒体类型收敛成页签。 */
function categoryOf(mediaType: string): string {
  return mediaType
}

export class WorkflowMarketService {
  private readonly local: MarketSourcePort

  constructor(private readonly ctx: Context, private readonly comfy: ComfyRequester) {
    this.local = new LocalWorkflowSource(comfy)
  }

  /** 云端来源：未设置 Key 时返回 null，由调用方给出“先设置 Key”的提示。 */
  private async cloud(signal?: AbortSignal): Promise<MarketSourcePort | null> {
    const apiKey = await resolveCloudKey(this.ctx)
    if (!apiKey) return null
    return new CloudWorkflowSource({ apiKey, ...signal === undefined ? {} : { signal } })
  }

  /** 列表：取来源文件 → 并行读正文摘要 → 排序筛选分页。 */
  async list(query: MarketQuery, signal?: AbortSignal): Promise<MarketPage> {
    const source = query.source === 'cloud' ? await this.cloud(signal) : this.local
    if (source === null) throw new Error('尚未设置 Comfy Cloud API Key：请先输入 Key 后再打开云端工作流')
    const files = await source.list(signal)
    const cards = await this.cards(source, files, signal)
    const filtered = filterCategory(filterMarket(cards, query.keyword), query.category)
    const sorted = sortMarket(filtered, query.sort)
    const page = paginate(sorted, query.page, query.pageSize)
    return { items: page.items, total: page.total, page: page.page }
  }

  /** 分类页签：基于当前来源全部内容。 */
  async categories(source: 'local' | 'cloud', signal?: AbortSignal): Promise<Array<{ key: string; label: string; count: number }>> {
    const port = source === 'cloud' ? await this.cloud(signal) : this.local
    if (port === null) return []
    const cards = await this.cards(port, await port.list(signal), signal)
    return categoryTabs(cards)
  }

  /** 详情：读取一个工作流正文。 */
  async detail(source: 'local' | 'cloud', id: string, signal?: AbortSignal): Promise<MarketWorkflowDetail> {
    const port = source === 'cloud' ? await this.cloud(signal) : this.local
    if (port === null) throw new Error('尚未设置 Comfy Cloud API Key：请先输入 Key 后再打开云端工作流')
    const doc = await port.read(id, signal)
    const mediaType = mediaTypeOf(doc.graph)
    return {
      id: doc.path,
      title: doc.title,
      summary: summarize(doc.graph),
      category: categoryOf(mediaType),
      categoryLabel: mediaLabel(mediaType),
      groupLabel: '',
      tags: tagsOf(doc.graph),
      mediaType,
      runnable: true,
      covers: [],
      author: source === 'cloud' ? 'Comfy Cloud' : '本机',
      runCount: 0,
      likeCount: 0,
      updatedAt: '',
      description: summarize(doc.graph),
      workflow: doc.graph,
      slots: [],
    }
  }

  /**
   * 下载：把云端（或本机其他目录）的工作流写进本机 ComfyUI 的 workflows 目录，随后在 ComfyUI 工作流浏览器里可见。
   * 文件名 `AIPDD-<标题>-<时间戳>.json`，重名不覆盖。
   * @param source - 来源。
   * @param id - 工作流路径（来自列表）。
   * @param overwrite - 同名文件是否覆盖。
   * @returns 写入的相对路径与是否覆盖。
   */
  async download(source: 'local' | 'cloud', id: string, overwrite = false): Promise<MarketDownloadResult> {
    const port = source === 'cloud' ? await this.cloud() : this.local
    if (port === null) throw new Error('尚未设置 Comfy Cloud API Key：请先输入 Key 后再下载云端工作流')
    const doc = await port.read(id)
    const stamp = Date.now().toString(36)
    const safeTitle = doc.title.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60) || 'workflow'
    const target = `workflows/AIPDD-${safeTitle}-${stamp}.json`
    // 本机来源已在 workflows 目录：不必复制到自身；云端才写入。
    if (source === 'local' && id === target) return { path: target, overwritten: false }
    if (source === 'local' && id.startsWith('workflows/')) {
      // 本机已在 workflows 下：返回原路径，让调用方直接在 ComfyUI 里打开。
      return { path: id, overwritten: false }
    }
    const res = await this.comfy.fetch(`/userdata/${encodeUserDataPath(target)}?overwrite=${overwrite ? 'true' : 'false'}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(doc.graph),
    })
    if (res.status === 409) throw new Error(`已存在同名工作流：${target}；确认覆盖后重试`)
    if (!res.ok) throw new Error(`写入工作流失败（HTTP ${res.status}）：${target}`)
    return { path: target, overwritten: overwrite }
  }

  /** 列表卡片缓存：本机来源按文件路径+修改时间失效，避免每次翻页都重读全部工作流。 */
  private readonly cardCache = new Map<string, { signature: string; card: MarketWorkflowCard }>()

  /** 把文件清单读成卡片；单个文件失败时跳过，不让一条坏文件拖垮整个列表。 */
  private async cards(source: MarketSourcePort, files: readonly WorkflowFile[], signal?: AbortSignal): Promise<MarketWorkflowCard[]> {
    const rows = await Promise.all(files.map(async (file): Promise<MarketWorkflowCard | null> => {
      const signature = `${file.path}|${file.modified}|${file.bytes}`
      const cached = this.cardCache.get(file.path)
      if (cached?.signature === signature) return cached.card
      try {
        const doc = await source.read(file.path, signal)
        const mediaType = mediaTypeOf(doc.graph)
        const card: MarketWorkflowCard = {
          id: doc.path,
          title: doc.title,
          summary: summarize(doc.graph),
          category: categoryOf(mediaType),
          categoryLabel: mediaLabel(mediaType),
          groupLabel: '',
          tags: tagsOf(doc.graph),
          mediaType,
          runnable: true,
          covers: [],
          author: '',
          runCount: 0,
          likeCount: 0,
          updatedAt: file.modified,
        }
        this.cardCache.set(file.path, { signature, card })
        // 有界缓存：目录很大时只保留最近的条目。
        if (this.cardCache.size > 2000) this.cardCache.delete(this.cardCache.keys().next().value as string)
        return card
      } catch {
        return null
      }
    }))
    return rows.filter((row): row is MarketWorkflowCard => row !== null)
  }
}

/** 摘要：优先取图里的标题/备注文本，否则用节点数描述。 */
export function summarize(graph: Record<string, unknown>): string {
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : Object.keys(graph).length
  const count = Array.isArray(nodes) ? nodes.length : typeof nodes === 'number' ? nodes : 0
  const extra = typeof graph.extra === 'object' && graph.extra !== null ? (graph.extra as Record<string, unknown>) : {}
  const note = typeof extra.note === 'string' ? extra.note : typeof graph.description === 'string' ? graph.description : ''
  return note.trim() || `ComfyUI 工作流，共 ${count} 个节点`
}

/** 标签：从节点 class_type 里取最多 5 个有意义的名字。 */
export function tagsOf(graph: Record<string, unknown>): string[] {
  const names = new Set<string>()
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : []
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue
    const type = (node as Record<string, unknown>).type
    if (typeof type === 'string' && type) names.add(type)
    if (names.size >= 5) break
  }
  return [...names]
}
