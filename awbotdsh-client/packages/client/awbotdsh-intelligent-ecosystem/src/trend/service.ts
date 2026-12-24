import type { InsightProduct } from '../types.ts'
import type { LlmRunner } from '../llm.ts'
import {
  MISSING_MEDIA_MESSAGE,
  callVision,
  fetchPublicText,
  generateImages,
  hasWebSearch,
  productBrief,
  requireTextModel,
} from './channels.ts'
import {
  REPORT_CATEGORIES,
  REPORT_DIMENSIONS,
  brandSystem,
  brandUser,
  deriveModeLabel,
  deriveSystem,
  deriveUser,
  displayPlanSystem,
  displayPlanUser,
  reportAnalysisSystem,
  reportCompareSystem,
  reportCompareUser,
  researchSystem,
  researchUser,
  visionSystem,
  visionUser,
} from './prompts.ts'
import {
  brandAggregate,
  filterProducts,
  metricsOfProducts,
  normalizeColor,
  numberOrNull,
  round2,
  textOf,
} from './shared.ts'
import type {
  TrendBrandResult,
  TrendDeriveImage,
  TrendDeriveMode,
  TrendDeriveResult,
  TrendDisplayPlanResult,
  TrendReportAnalysisResult,
  TrendResearchResult,
  TrendResearchSource,
  TrendReportCompareResult,
  TrendServiceDeps,
  TrendVisionDimensions,
  TrendVisionResult,
} from './types.ts'

const MAX_TOKENS = 4000
const MAX_REPORT_TEXT = 60_000
const MAX_TOPIC = 200
const MAX_NOTE = 1200

/** 写回商品行允许的字段白名单（沿用 InsightProduct 现有趋势升级字段，不新增字段）。 */
export const WRITE_BACK_FIELDS = [
  'category', 'brand', 'style', 'fabric', 'silhouette', 'pattern', 'craft', 'length',
  'sizes', 'salesAmount', 'favorites', 'rating', 'colors',
] as const

const STRING_FIELDS = new Set(['category', 'brand', 'style', 'fabric', 'silhouette', 'pattern', 'craft', 'length'])
const NUMBER_FIELDS = new Set(['salesAmount', 'favorites', 'rating'])

function nowIso(): string {
  return new Date().toISOString()
}

function emptyDimensions(): TrendVisionDimensions {
  return { category: '', silhouette: '', fabric: '', pattern: '', craft: '', colors: [], length: '', style: '' }
}

/** 从模型 Markdown 里提取各维度：兼容 `- 品类：xxx`、`**category**: xxx`、表格 `| 品类 | xxx |`。 */
export function parseVisionDimensions(markdown: string): TrendVisionDimensions {
  const dims = emptyDimensions()
  const lines = markdown.split(/\r?\n/)
  const aliases: Array<{ field: keyof Omit<TrendVisionDimensions, 'colors'>; pattern: RegExp }> = [
    { field: 'category', pattern: /\b(?:category|item)\b|品类|单品/i },
    { field: 'silhouette', pattern: /\b(?:silhouette|fit)\b|廓形|版型/i },
    { field: 'fabric', pattern: /\b(?:fabric|material)\b|面料|材质/i },
    { field: 'pattern', pattern: /\bpattern\b|图案|花型/i },
    { field: 'craft', pattern: /\b(?:craft|details?|construction)\b|工艺|细节/i },
    { field: 'length', pattern: /\blength\b|衣长|长度/i },
    { field: 'style', pattern: /\bstyle\b|风格/i },
  ]
  const colorPattern = /\bcolors?\b|色彩|颜色/i
  const normalize = (value: string): string =>
    value.replace(/^[\s>*`-]+/, '').replace(/\*\*/g, '').replace(/^[|:\s]+|[|\s]+$/g, '').trim()
  const splitColors = (value: string): string[] =>
    value.split(/[、,，/;；\s]+/).map(part => part.trim()).filter(part => part.length > 0 && !/^[（(]?[无暂未]/.test(part))

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    const tableRow = /^\|(.+)\|$/.test(line)
    let label = ''
    let value = ''
    if (tableRow) {
      const cells = line.split('|').slice(1, -1).map(cell => normalize(cell))
      if (cells.length < 2) continue
      label = cells[0] ?? ''
      value = cells.slice(1).join(' ')
    } else {
      const match = /^([^：:]+)[：:](.+)$/.exec(normalize(line))
      if (!match) continue
      label = normalize(match[1] ?? '')
      value = normalize(match[2] ?? '')
    }
    if (!label || !value || /^[-:]+$/.test(value)) continue
    if (colorPattern.test(label) && !/\bcolors?\b/i.test(label)) {
      if (!dims.colors.length) dims.colors = splitColors(value)
      continue
    }
    if (colorPattern.test(label)) {
      if (!dims.colors.length) dims.colors = splitColors(value)
      continue
    }
    for (const alias of aliases) {
      if (alias.pattern.test(label) && !dims[alias.field]) {
        dims[alias.field] = value.slice(0, 120)
        break
      }
    }
  }
  return dims
}

export function parseSearchPhrases(markdown: string): string[] {
  const lines = markdown.split(/\r?\n/)
  const phrases: string[] = []
  let inSection = false
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (/^#{1,6}\s/.test(line)) {
      inSection = /搜索短语|search phrases?|检索词|关键词/i.test(line)
      continue
    }
    if (!inSection) continue
    const clean = line.replace(/^[-*+\d.)、\s]+/, '').replace(/`/g, '').replace(/^["「『]|["」』]$/g, '').trim()
    if (clean && clean.length <= 120 && phrases.length < 8) phrases.push(clean)
  }
  return phrases
}

export function parsePrompt(markdown: string): string {
  const match = /PROMPT\s*[:：]\s*(.+)$/m.exec(markdown)
  if (match?.[1]) return match[1].trim()
  return ''
}

export function parseReportDimensions(markdown: string): Array<{ name: string; value: string }> {
  const rows: Array<{ name: string; value: string }> = []
  const lines: string[] = markdown.split(/\r?\n/)
  for (const name of REPORT_DIMENSIONS) {
    const pattern = new RegExp(`(?:^|[-*|\\s])\\*{0,2}${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\*{0,2}\\s*[:：|]\\s*(.+)$`, 'i')
    const found = lines.map(line => pattern.exec(line.trim())).find(match => match?.[1]?.trim())
    if (found?.[1]) rows.push({ name, value: found[1].replace(/\|/g, ' ').trim().slice(0, 600) })
  }
  return rows.length ? rows : REPORT_DIMENSIONS.map(name => ({ name, value: '' }))
}

export function parseReportCategory(markdown: string): string {
  for (const category of REPORT_CATEGORIES) {
    if (markdown.includes(category)) return category
  }
  const match = /(?:报告分类|Report Classification|Report Type)\s*[:：|]\s*([^\n|]+)/i.exec(markdown)
  return match?.[1]?.trim() || 'Multi-Topic Trend Report'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 从报告文本里粗略提取色彩/单品/廓形词（用于不需要模型时的确定性对比基线）。 */
export function extractReportMetricWords(text: string): { colors: string[]; items: string[]; silhouettes: string[] } {
  const colors = new Set<string>()
  for (const match of text.matchAll(/#[0-9a-fA-F]{3,6}\b/g)) {
    const hex = normalizeColor(match[0])
    if (hex) colors.add(hex)
  }
  const colorWords = ['黑', '白', '红', '粉', '蓝', '绿', '黄', '灰', '紫', '棕', '橙', '米', '卡其', '驼', '藏青', '杏色']
  for (const word of colorWords) {
    if (text.includes(word)) {
      const hex = normalizeColor(word)
      if (hex) colors.add(hex)
    }
  }
  const itemWords = ['连衣裙', '外套', '半身裙', '衬衫', 'T恤', '针织衫', '卫衣', '裤', '大衣', '风衣', '西装', '牛仔', '羽绒服', '马甲', '套装']
  const silWords = ['A字', '直筒', '修身', '宽松', '收腰', '廓形', 'H型', 'X型', 'O型', '短款', '长款', 'oversize', 'Oversize']
  return {
    colors: [...colors],
    items: itemWords.filter(word => text.includes(word)),
    silhouettes: silWords.filter(word => text.includes(word)),
  }
}

export class TrendService {
  private readonly deps: TrendServiceDeps

  constructor(deps: TrendServiceDeps) {
    this.deps = deps
  }

  private get llm(): LlmRunner {
    return this.deps.llm
  }

  private products(): InsightProduct[] {
    const db = this.deps.store.snapshot()
    return [...db.products]
  }

  private productById(id: number): InsightProduct | undefined {
    return this.products().find(item => item.id === id)
  }

  private async complete(system: string, user: string, signal?: AbortSignal): Promise<string> {
    await requireTextModel(this.llm)
    return this.llm.complete({ system, user, maxTokens: MAX_TOKENS, signal: signal ?? AbortSignal.timeout(180_000) })
  }

  /** 趋势调研：公开网页搜索取来源摘要 → 模型输出 Markdown 调研简报。 */
  async research(body: Record<string, unknown>): Promise<TrendResearchResult> {
    const topic = textOf(body.topic, MAX_TOPIC)
    if (!topic) throw new Error('请填写调研主题')
    const notes = textOf(body.notes, 8000)
    const urls = Array.isArray(body.urls)
      ? body.urls.map(value => textOf(value, 2000)).filter(value => /^https?:\/\//i.test(value)).slice(0, 5)
      : []
    const sources: TrendResearchSource[] = []
    let degraded = false
    let reason: string | undefined
    const searchWeb = this.deps.web
    if (searchWeb !== undefined && hasWebSearch(searchWeb)) {
      try {
        const found = await searchWeb.search({ query: topic, maxResults: 8 }, AbortSignal.timeout(30_000))
        for (const source of found.sources) {
          const url = textOf(source.url, 2000)
          if (!/^https?:\/\//i.test(url)) continue
          sources.push({
            title: textOf(source.title, 200) || url,
            url,
            snippet: textOf(source.summary || source.snippet, 600),
          })
        }
      } catch (error) {
        degraded = true
        reason = `公开网页搜索失败（${errorText(error)}）：只基于你提供的资料整理`
      }
    } else {
      degraded = true
      reason = '宿主未提供网页搜索通道：只基于你提供的资料整理'
    }
    for (const url of urls) {
      if (sources.some(source => source.url === url)) continue
      const page = await fetchPublicText(searchWeb, url, 1500)
      sources.push({ title: page.text.slice(0, 60) || url, url, snippet: page.text ? page.text.slice(0, 600) : (page.reason || '') })
    }
    if (!sources.length && !notes) {
      degraded = true
      reason = reason || '没有获取到公开来源，也未提供补充资料：结果仅基于主题的常识性行业理解'
    }
    const markdown = await this.complete(researchSystem(), researchUser({ topic, notes, sources }))
    return { topic, sources, markdown, generatedAt: nowIso(), degraded, ...(reason ? { reason } : {}) }
  }

  /** 视觉分析：有 AIPDD 多模态时用图片理解；否则只分析文字描述并标注降级。 */
  async visionAnalysis(body: Record<string, unknown>): Promise<TrendVisionResult> {
    const description = textOf(body.description, 6000)
    const imageUrls = Array.isArray(body.imageUrls)
      ? body.imageUrls.map(value => textOf(value, 2000)).filter(value => /^https?:\/\//i.test(value)).slice(0, 4)
      : textOf(body.imageUrl, 2000) ? [textOf(body.imageUrl, 2000)] : []
    const productId = numberOrNull(body.productId)
    const product = productId && productId > 0 ? this.productById(productId) : undefined
    if (!description && !imageUrls.length && !product) {
      throw new Error('请提供图片链接、文字描述，或选择一个已采商品')
    }
    let degraded = false
    let reason: string | undefined
    let source: 'image' | 'text' = 'text'
    let imageText = ''
    if (imageUrls.length) {
      const visionPrompt = visionUser({ description, imageUrls, productBrief: productBrief(product) })
      const vision = await callVision(this.deps, imageUrls, visionPrompt, AbortSignal.timeout(300_000))
      if (!vision.degraded) {
        imageText = vision.text
        source = 'image'
      } else {
        degraded = true
        reason = vision.reason
        if (!description && !product) {
          throw new Error(`${vision.reason || MISSING_MEDIA_MESSAGE}；也可以只填文字描述后重试`)
        }
      }
    } else if (imageUrls.length === 0) {
      // 没有图片输入：只用文字描述，不属于多模态降级。
      source = 'text'
    }
    const userPrompt = imageText
      ? `${visionUser({ description, imageUrls, productBrief: productBrief(product) })}\n\n## 图片理解原文\n${imageText}`
      : visionUser({ description, imageUrls: [], productBrief: productBrief(product) })
    const markdown = await this.complete(visionSystem(), userPrompt)
    const dimensions = parseVisionDimensions(markdown)
    const searchPhrases = parseSearchPhrases(markdown)
    return {
      dimensions,
      searchPhrases,
      markdown,
      generatedAt: nowIso(),
      degraded,
      ...(reason ? { reason } : {}),
      ...(product ? { productId: product.id } : {}),
      source,
    }
  }

  /** 品牌分析：聚合已采 shop / brand 商品 + 可选公开官网文本 → 四节 Markdown。 */
  async brandAnalysis(body: Record<string, unknown>): Promise<TrendBrandResult> {
    const brand = textOf(body.brand, 120)
    const shop = textOf(body.shop, 120)
    const brandUrl = textOf(body.brandUrl, 2000)
    if (!brand && !shop && !brandUrl) throw new Error('请填写品牌名、店铺名或品牌官网链接')
    if (brandUrl && !/^https?:\/\//i.test(brandUrl)) throw new Error('品牌官网必须是 http/https 网址')
    const matched = filterProducts(this.products(), shop, brand)
    const now = Date.now()
    const stats = brandAggregate(matched, now)
    const statsLines = matched.length
      ? [
        `- 已采商品数：${stats.products}`,
        `- 平均价格：${stats.avgPrice}`,
        `- 总销量：${stats.totalSales}`,
        `- 近 30 天上新占比：${stats.newRatio}%`,
        '- 热销 Top 5：',
        ...stats.topProducts.map((item, index) =>
          `  ${index + 1}. ${item.title}（价格 ${item.price ?? '无'}，销量 ${item.sales ?? '无'}，评价 ${item.reviews ?? '无'}，上新 ${item.listedAt || '无'}）`),
      ].join('\n')
      : '（本机还没有该品牌/店铺的已采商品：只基于官网公开页文本分析，统计项如实写「暂无数据」。）'
    let pageText = ''
    let pageReason = ''
    if (brandUrl) {
      const page = await fetchPublicText(this.deps.web, brandUrl, 12000)
      pageText = page.text
      pageReason = page.reason || ''
    }
    const markdown = await this.complete(brandSystem(), brandUser({ brand, shop, statsText: statsLines, pageText, pageReason }))
    const degraded = matched.length === 0 || (!!brandUrl && !pageText)
    const reason = matched.length === 0
      ? '本机没有该品牌/店铺的已采商品：结果只基于官网公开页（或品牌名）'
      : (brandUrl && !pageText ? `官网文本读取失败（${pageReason}）：只基于已采商品统计` : undefined)
    return {
      brand,
      shop,
      products: stats.products,
      avgPrice: stats.avgPrice,
      totalSales: stats.totalSales,
      newRatio: stats.newRatio,
      topProducts: stats.topProducts,
      markdown,
      generatedAt: nowIso(),
      degraded,
      ...(reason ? { reason } : {}),
    }
  }

  /** 趋势报告解析：按 StyleWork 的 9 个设计维度提取并分类。 */
  async reportAnalysis(body: Record<string, unknown>): Promise<TrendReportAnalysisResult> {
    const text = textOf(body.text, MAX_REPORT_TEXT)
    if (text.length < 20) throw new Error('请粘贴趋势报告原文（至少 20 个字符）')
    const markdown = await this.complete(reportAnalysisSystem(), `## 趋势报告原文\n\n${text}`)
    const dimensions = parseReportDimensions(markdown)
    const category = parseReportCategory(markdown)
    return { category, dimensions, markdown, generatedAt: nowIso() }
  }

  /** 趋势数据对比：只比较色彩 / 单品 / 廓形三类，输出共同内容与来源明细。 */
  async reportCompare(body: Record<string, unknown>): Promise<TrendReportCompareResult> {
    const reportText = textOf(body.text, MAX_REPORT_TEXT)
    const products = this.products()
    if (!products.length && !reportText) throw new Error('请先采集商品数据，或粘贴趋势报告/秀场资料文本')
    const productMetrics = metricsOfProducts(products)
    const reportMetrics = extractReportMetricWords(reportText)
    const shared = {
      colors: productMetrics.colors.filter(color => reportMetrics.colors.includes(color)),
      items: productMetrics.items.filter(item => reportMetrics.items.includes(item)),
      silhouettes: productMetrics.silhouettes.filter(item => reportMetrics.silhouettes.includes(item)),
    }
    const productOnly = {
      colors: productMetrics.colors.filter(color => !shared.colors.includes(color)),
      items: productMetrics.items.filter(item => !shared.items.includes(item)),
      silhouettes: productMetrics.silhouettes.filter(item => !shared.silhouettes.includes(item)),
    }
    const reportOnly = {
      colors: reportMetrics.colors.filter(color => !shared.colors.includes(color)),
      items: reportMetrics.items.filter(item => !shared.items.includes(item)),
      silhouettes: reportMetrics.silhouettes.filter(item => !shared.silhouettes.includes(item)),
    }
    const productsText = products.length
      ? [
        `- 商品数：${products.length}`,
        `- 色彩：${productMetrics.colors.join('、') || '暂无'}`,
        `- 单品（品类）：${productMetrics.items.join('、') || '暂无'}`,
        `- 廓形：${productMetrics.silhouettes.join('、') || '暂无'}`,
      ].join('\n')
      : ''
    const markdown = await this.complete(reportCompareSystem(), reportCompareUser({ productsText, reportText }))
    return { shared, productOnly, reportOnly, markdown, generatedAt: nowIso() }
  }

  /** 款式衍生：生成方向点评与提示词；有生图通道时生成图片，否则降级。 */
  async derive(body: Record<string, unknown>): Promise<TrendDeriveResult> {
    const modeRaw = textOf(body.mode, 40)
    const mode: TrendDeriveMode = (['color', 'detail', 'fabric', 'silhouette', 'fusion'] as const).includes(modeRaw as TrendDeriveMode)
      ? modeRaw as TrendDeriveMode
      : 'color'
    const productId = numberOrNull(body.productId)
    const product = productId && productId > 0 ? this.productById(productId) : undefined
    const referenceText = textOf(body.referenceText, 6000)
    const note = textOf(body.note, MAX_NOTE)
    if (!product && !referenceText && !note) throw new Error('请选择一个已采商品，或填写参考描述 / 补充要求')
    const markdown = await this.complete(deriveSystem(), deriveUser({ mode, productBrief: productBrief(product), referenceText, note }))
    const prompt = parsePrompt(markdown) || `${deriveModeLabel(mode)}：${productBrief(product) || referenceText}`.slice(0, 800)
    const generated = await generateImages(this.deps, {
      prompt,
      referenceImages: product?.imageUrl ? [product.imageUrl] : [],
      size: '1024x1024',
      count: 1,
    }, AbortSignal.timeout(240_000))
    const images: TrendDeriveImage[] = generated.images
    return {
      mode,
      prompt,
      commented: markdown,
      commentary: markdown,
      images,
      degraded: generated.degraded || images.length === 0,
      ...(generated.degraded ? { reason: generated.reason } : images.length === 0 ? { reason: '生图通道没有返回图片，仅输出文字点评与提示词' } : {}),
      generatedAt: nowIso(),
    }
  }

  /** 陈列策划：输出橱窗主题 / 货品组合 / 色彩陈列 / 布局 / 执行清单；可选生图。 */
  async displayPlan(body: Record<string, unknown>): Promise<TrendDisplayPlanResult> {
    const theme = textOf(body.theme, MAX_TOPIC)
    if (!theme) throw new Error('请填写陈列主题')
    const categories = textOf(body.categories, 400)
    const products = this.products()
    const productBriefs = products.slice(0, 12).map(item => `- ${productBrief(item)}`).join('\n')
    const markdown = await this.complete(
      displayPlanSystem(),
      displayPlanUser({ theme, categories, productBriefs: productBriefs.slice(0, 6000) }),
    )
    const prompt = parsePrompt(markdown) || `${theme} 服装橱窗陈列效果图，画面干净，商业摄影光线`
    const generated = body.generateImage === false
      ? { images: [] as TrendDeriveImage[], degraded: true, reason: '本次未要求生成效果图' }
      : await generateImages(this.deps, { prompt, size: '1024x1024', count: 1 }, AbortSignal.timeout(240_000))
    const images = generated.images
    return {
      theme,
      markdown,
      prompt,
      images,
      degraded: generated.degraded || images.length === 0,
      ...(generated.reason ? { reason: generated.reason } : {}),
      generatedAt: nowIso(),
    }
  }

  /** 把视觉分析识别的字段写回商品行；只允许白名单字段。 */
  async writeBack(body: Record<string, unknown>): Promise<InsightProduct> {
    const productId = numberOrNull(body.productId)
    if (!productId || productId <= 0) throw new Error('请选择要写回的商品')
    const input = body.fields && typeof body.fields === 'object' && !Array.isArray(body.fields)
      ? body.fields as Record<string, unknown>
      : {}
    const patch: Record<string, unknown> = {}
    for (const field of WRITE_BACK_FIELDS) {
      if (!(field in input) || input[field] === undefined || input[field] === null) continue
      if (STRING_FIELDS.has(field)) {
        const value = textOf(input[field], 120)
        if (value) patch[field] = value
      } else if (NUMBER_FIELDS.has(field)) {
        const value = numberOrNull(input[field])
        if (value !== null) patch[field] = round2(value)
      } else if (field === 'sizes') {
        const sizes = Array.isArray(input.sizes)
          ? input.sizes.map(value => textOf(value, 20)).filter(Boolean)
          : textOf(input.sizes, 200).split(/[、,，/;；\s]+/).map(value => value.trim()).filter(Boolean)
        if (sizes.length) patch.sizes = [...new Set(sizes)].slice(0, 20)
      } else if (field === 'colors') {
        const colors = Array.isArray(input.colors)
          ? input.colors.map(value => normalizeColor(String(value)))
          : textOf(input.colors, 200).split(/[、,，/;；\s]+/).map(value => normalizeColor(value))
        const clean = [...new Set(colors.filter(Boolean))]
        if (clean.length) patch.colors = clean.slice(0, 20)
      }
    }
    if (!Object.keys(patch).length) throw new Error('没有可写回的字段：请至少识别出一个维度')
    return this.deps.store.mutate((db) => {
      const row = db.products.find(item => item.id === productId)
      if (!row) throw new Error(`商品 #${productId} 不存在`)
      Object.assign(row, patch)
      return structuredClone(row)
    })
  }
}
