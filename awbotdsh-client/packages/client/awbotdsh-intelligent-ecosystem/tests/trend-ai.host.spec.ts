import { describe, expect, it, vi } from 'vitest'
import { TrendService, WRITE_BACK_FIELDS, parsePrompt, parseReportCategory, parseSearchPhrases, parseVisionDimensions } from '../src/trend/service.ts'
import type { LlmRunner, ModelCatalog } from '../src/llm.ts'
import type { InsightProduct } from '../src/types.ts'
import type { TrendAipddMediaGateway, TrendMediaApiBridge, TrendWebBridge } from '../src/trend/types.ts'

const now = Date.now()
const daysAgo = (days: number): string => new Date(now - days * 86_400_000).toISOString()

function product (id: number, overrides: Partial<InsightProduct> = {}): InsightProduct {
  return {
    id,
    kind: 'product',
    sourceId: 1,
    runId: 1,
    subscriptionId: 0,
    purpose: 'trend-element',
    title: '法式碎花连衣裙',
    url: `https://shop.example.com/${id}`,
    platform: 'taobao',
    shop: '店铺甲',
    brand: '品牌甲',
    price: 199,
    sales: 500,
    reviews: 80,
    imageUrl: 'https://img.example.com/1.jpg',
    elementTags: ['法式'],
    colors: ['#ff0000'],
    listedAt: daysAgo(5),
    collectedAt: daysAgo(1),
    category: '连衣裙',
    style: '法式',
    fabric: '雪纺',
    silhouette: 'A字',
    pattern: '碎花',
    craft: '抽褶',
    length: '长款',
    ...overrides,
  }
}

function makeStore (products: InsightProduct[]): {
  snapshot: () => { products: InsightProduct[] }
  mutate: <T>(work: (db: { products: InsightProduct[] }) => T | Promise<T>) => Promise<T>
} {
  let rows = products
  return {
    snapshot: () => ({ products: rows }),
    mutate: async (work) => {
      const draft = rows.map(row => ({ ...row }))
      const result = await work({ products: draft })
      rows = draft
      return result
    },
  }
}

const catalog: ModelCatalog = {
  providers: [{ id: 'host', name: 'Host', models: [{ id: 'text-model', name: 'Text model' }, { id: 'vision-model', name: 'Vision model', inputModalities: ['image'] }] }],
  defaultSelection: { provider: 'host', model: 'text-model' },
}

function makeLlm (reply: string | ((input: { system: string; user: string }) => string) = '# 结果'): LlmRunner & { calls: Array<{ system: string; user: string }> } {
  const calls: Array<{ system: string; user: string }> = []
  const complete: LlmRunner['complete'] = async (input) => {
    calls.push({ system: input.system, user: input.user })
    return typeof reply === 'function' ? reply(input) : reply
  }
  return {
    calls,
    catalog: async () => catalog,
    selection: () => ({ provider: 'host', model: 'text-model' }),
    complete,
    json: async input => JSON.parse(await complete(input)) as unknown,
  }
}

function emptyLlm (): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => { throw new Error('尚未配置文本模型：请到 DSH「设置 → 模型」选择默认模型，或在「智慧分析 → 设置」里绑定模型') },
    complete: async () => { throw new Error('尚未配置文本模型：请到 DSH「设置 → 模型」选择默认模型，或在「智慧分析 → 设置」里绑定模型') },
    json: async () => { throw new Error('尚未配置文本模型：请到 DSH「设置 → 模型」选择默认模型，或在「智慧分析 → 设置」里绑定模型') },
  }
}

const web: TrendWebBridge = {
  search: vi.fn(async () => ({
    sources: [
      { url: 'https://news.example.com/a', title: '秋冬趋势新闻', snippet: '法式风格持续走热' },
      { url: 'not-a-url', title: '忽略', snippet: '' },
    ],
  })),
  fetch: vi.fn(async ({ url }: { url: string }) => ({ statusCode: 200, body: { kind: 'html' as const, content: `<html><body><h1>${url}</h1><p>品牌公开介绍</p></body></html>` }, truncated: false })),
}

const webFailing: TrendWebBridge = {
  search: vi.fn(async () => { throw new Error('search offline') }),
  fetch: vi.fn(async () => { throw new Error('fetch offline') }),
}

describe('trend AI parsers', () => {
  it('parses vision dimensions from list, bold and table formats', () => {
    const list = parseVisionDimensions([
      '- 品类：连衣裙',
      '- 廓形：A字',
      '- 面料：雪纺',
      '- 图案：碎花',
      '- 工艺：抽褶、泡泡袖',
      '- 色彩：#ff0000、米白',
      '- 衣长：长款',
      '- 风格：法式',
    ].join('\n'))
    expect(list).toEqual({
      category: '连衣裙', silhouette: 'A字', fabric: '雪纺', pattern: '碎花', craft: '抽褶、泡泡袖',
      colors: ['#ff0000', '米白'], length: '长款', style: '法式',
    })
    const table = parseVisionDimensions([
      '| 维度 | 内容 |',
      '| --- | --- |',
      '| Category | dress |',
      '| Silhouette | A-line |',
      '| Fabric | chiffon |',
      '| Color | #0000ff |',
    ].join('\n'))
    expect(table).toMatchObject({ category: 'dress', silhouette: 'A-line', fabric: 'chiffon', colors: ['#0000ff'] })
    expect(table.pattern).toBe('')
  })

  it('parses search phrases and prompt lines', () => {
    const md = [
      '## 示例搜索短语',
      '- 法式碎花连衣裙',
      '1. 雪纺泡泡袖',
      '## 其它',
      '- 不是短语',
    ].join('\n')
    expect(parseSearchPhrases(md)).toEqual(['法式碎花连衣裙', '雪纺泡泡袖'])
    expect(parsePrompt('点评……\nPROMPT: 法式碎花连衣裙，白色背景')).toBe('法式碎花连衣裙，白色背景')
    expect(parsePrompt('PROMPT：中文冒号')).toBe('中文冒号')
    expect(parsePrompt('没有提示词')).toBe('')
  })

  it('parses report category with explicit fallback', () => {
    expect(parseReportCategory('## Report Classification\n| Color Report | 色彩 |')).toBe('Color Report')
    expect(parseReportCategory('## Report Classification\n| Fabric Trend Report | 面料 |')).toBe('Fabric Trend Report')
    expect(parseReportCategory('无分类')).toBe('Multi-Topic Trend Report')
  })
})

describe('TrendService', () => {
  it('research: searches public sources, degrades honestly when search fails, and calls the model', async () => {
    const llm = makeLlm('# 趋势调研简报\n- 方向一')
    const service = new TrendService({ store: makeStore([product(1)]), llm, web })
    const result = await service.research({ topic: '法式连衣裙', notes: '关注秋冬' })
    expect(result.topic).toBe('法式连衣裙')
    expect(result.degraded).toBe(false)
    expect(result.sources).toEqual([{ title: '秋冬趋势新闻', url: 'https://news.example.com/a', snippet: '法式风格持续走热' }])
    expect(result.markdown).toBe('# 趋势调研简报\n- 方向一')
    expect(result.generatedAt).toBeTruthy()
    expect(llm.calls[0]!.user).toContain('关注秋冬')
    expect(llm.calls[0]!.user).toContain('https://news.example.com/a')

    const failing = new TrendService({ store: makeStore([product(1)]), llm: makeLlm('# 仅基于资料'), web: webFailing })
    const degraded = await failing.research({ topic: '法式连衣裙', notes: '已有资料' })
    expect(degraded.degraded).toBe(true)
    expect(degraded.reason).toContain('search offline')
    expect(degraded.sources).toEqual([])

    await expect(failing.research({ topic: '' })).rejects.toThrow('请填写调研主题')
  })

  it('research: missing model is an actionable error', async () => {
    const service = new TrendService({ store: makeStore([product(1)]), llm: emptyLlm(), web })
    await expect(service.research({ topic: '法式连衣裙' })).rejects.toThrow('设置 → 模型')
  })

  it('visionAnalysis: uses AIPDD multimodal gateway when available and falls back to text model', async () => {
    const reply = [
      '## 维度',
      '- 品类：连衣裙',
      '- 廓形：A字',
      '- 面料：雪纺',
      '- 图案：碎花',
      '- 工艺：抽褶、泡泡袖',
      '- 色彩：#ff0000、米白',
      '- 衣长：长款',
      '- 风格：法式',
      '',
      '## 示例搜索短语',
      '- 法式雪纺连衣裙',
    ].join('\n')
    const apiJson = vi.fn(async () => ({ choices: [{ message: { content: '图中是一件红色雪纺连衣裙' } }] }))
    const aipddMedia: TrendAipddMediaGateway = { api: { apiJson } }
    const llm = makeLlm(reply)
    const service = new TrendService({ store: makeStore([product(1)]), llm, aipddMedia, providerModels: async () => [{ provider: 'host', models: [{ id: 'vision-model', inputModalities: ['image'] }] }] })

    const result = await service.visionAnalysis({ imageUrls: ['https://img.example.com/1.jpg'], productId: 1 })
    expect(apiJson).toHaveBeenCalledTimes(1)
    expect((apiJson.mock.calls[0] as unknown[])[1]).toBe('/chat/completions')
    expect(result.degraded).toBe(false)
    expect(result.source).toBe('image')
    expect(result.dimensions).toMatchObject({ category: '连衣裙', silhouette: 'A字', fabric: '雪纺' })
    expect(result.dimensions.colors).toContain('#ff0000')
    expect(result.dimensions.colors).toContain('米白')
    expect(result.searchPhrases).toEqual(['法式雪纺连衣裙'])
    expect(result.productId).toBe(1)
    expect(llm.calls[0]!.user).toContain('图中是一件红色雪纺连衣裙')

    // 纯文字描述：直接走宿主文本模型，不算降级。
    const textOnly = new TrendService({ store: makeStore([]), llm: makeLlm(reply) })
    const plain = await textOnly.visionAnalysis({ description: '红色碎花短袖连衣裙' })
    expect(plain.degraded).toBe(false)
    expect(plain.source).toBe('text')
    expect(plain.dimensions.category).toBe('连衣裙')

    // 有图片但无多模态通道：退回文本分析并如实标注降级。
    const degraded = await textOnly.visionAnalysis({ description: '红色碎花短袖连衣裙', imageUrls: ['https://img.example.com/1.jpg'] })
    expect(degraded.degraded).toBe(true)
    expect(degraded.reason).toContain('AIPDD API Key')
    expect(degraded.source).toBe('text')
    expect(degraded.dimensions.category).toBe('连衣裙')

    // 有图片但无描述也无多模态通道：可行动错误。
    await expect(textOnly.visionAnalysis({ imageUrls: ['https://img.example.com/1.jpg'] })).rejects.toThrow('文字描述')
    await expect(textOnly.visionAnalysis({})).rejects.toThrow('请提供图片链接、文字描述，或选择一个已采商品')
  })

  it('brandAnalysis: aggregates collected products and fetches the public brand page', async () => {
    const llm = makeLlm('## 1. 品牌概览\n品牌甲')
    const products = [
      product(1, { brand: '品牌甲', shop: '店铺甲', price: 199, sales: 500 }),
      product(2, { brand: '品牌甲', shop: '店铺甲', price: 299, sales: 300, listedAt: daysAgo(90), title: '长款外套', category: '外套' }),
      product(3, { brand: '品牌乙', shop: '店铺乙', price: 999, sales: 10 }),
    ]
    const service = new TrendService({ store: makeStore(products), llm, web })
    const result = await service.brandAnalysis({ brand: '品牌甲', brandUrl: 'https://brand.example.com' })
    expect(result.brand).toBe('品牌甲')
    expect(result.products).toBe(2)
    expect(result.avgPrice).toBe(249)
    expect(result.totalSales).toBe(800)
    expect(result.newRatio).toBe(50)
    expect(result.topProducts.map(row => row.id)).toEqual([1, 2])
    expect(result.degraded).toBe(false)
    expect(result.markdown).toContain('品牌概览')
    expect(llm.calls[0]!.user).toContain('品牌公开介绍')
    expect(llm.calls[0]!.user).toContain('已采商品数：2')

    // 网页抓取失败但仍有商品数据 → 降级说明，不抛错。
    const noWeb = new TrendService({ store: makeStore(products), llm, web: webFailing })
    const degraded = await noWeb.brandAnalysis({ brand: '品牌甲', brandUrl: 'https://brand.example.com' })
    expect(degraded.degraded).toBe(true)
    expect(degraded.reason).toContain('fetch offline')

    // 没有匹配的商品也没有官网 → 仍可生成，但标注降级。
    const empty = new TrendService({ store: makeStore([]), llm })
    const none = await empty.brandAnalysis({ shop: '店铺丙' })
    expect(none.degraded).toBe(true)
    expect(none.products).toBe(0)
    await expect(empty.brandAnalysis({})).rejects.toThrow('品牌名')
    await expect(empty.brandAnalysis({ brand: '甲', brandUrl: 'ftp://x' })).rejects.toThrow('http/https')
  })

  it('reportAnalysis: requires enough text and extracts dimensions/category', async () => {
    const md = [
      '## Report Content',
      '- Item: 连衣裙',
      '- Silhouette: A字',
      '- Color: 酒红 (WGSN: Merlot)',
      '',
      '## Report Classification',
      '| Report Type | Evidence |',
      '| Garment Trend Report | 单品为主 |',
    ].join('\n')
    const service = new TrendService({ store: makeStore([]), llm: makeLlm(md) })
    await expect(service.reportAnalysis({ text: '太短' })).rejects.toThrow('至少 20 个字符')
    const result = await service.reportAnalysis({ text: '这是一份包含连衣裙与A字廓形的趋势报告原文，颜色为酒红色。' })
    expect(result.category).toBe('Garment Trend Report')
    expect(result.dimensions.find(row => row.name === 'Item')?.value).toBe('连衣裙')
    expect(result.dimensions.find(row => row.name === 'Color')?.value).toContain('Merlot')
    expect(result.dimensions.find(row => row.name === 'Fabric Category')?.value ?? '').toBe('')
    expect(result.markdown).toBe(md)
  })

  it('reportCompare: compares colors, items and silhouettes only', async () => {
    const products = [product(1, { category: '连衣裙', silhouette: 'A字', colors: ['#ff0000'] })]
    const service = new TrendService({ store: makeStore(products), llm: makeLlm('## 共同内容总结\n- 色彩 #ff0000') })
    const result = await service.reportCompare({ text: '本季秀场主推 #ff0000 连衣裙，廓形偏宽松。' })
    expect(result.shared.colors).toEqual(['#ff0000'])
    expect(result.shared.items).toEqual(['连衣裙'])
    expect(result.shared.silhouettes).toEqual([])
    expect(result.productOnly.silhouettes).toEqual(['A字'])
    expect(result.reportOnly.silhouettes).toContain('宽松')
    expect(result.markdown).toContain('## 共同内容总结')

    await expect(new TrendService({ store: makeStore([]), llm: makeLlm('# x') }).reportCompare({})).rejects.toThrow('请先采集商品数据')
  })

  it('derive: outputs commentary+prompt and generates via mediaApi.imageGenerate', async () => {
    const md = '## 方向点评\n保留A字廓形\nPROMPT: 法式碎花连衣裙，白底棚拍'
    const imageGenerate = vi.fn(async () => ({ model: 'img', images: [{ url: 'https://img.example.com/out.png' }] }))
    const mediaApi: TrendMediaApiBridge = { imageGenerate }
    const llm = makeLlm(md)
    const service = new TrendService({ store: makeStore([product(1)]), llm, mediaApi })
    const result = await service.derive({ mode: 'color', productId: 1, note: '更明亮的配色' })
    expect(result.mode).toBe('color')
    expect(result.prompt).toBe('法式碎花连衣裙，白底棚拍')
    expect(result.images).toEqual([{ url: 'https://img.example.com/out.png' }])
    expect(result.degraded).toBe(false)
    expect(result.commentary).toContain('方向点评')
    expect(imageGenerate).toHaveBeenCalledTimes(1)
    expect((imageGenerate.mock.calls[0] as unknown[])[0]).toMatchObject({ prompt: '法式碎花连衣裙，白底棚拍' })

    // 无生图通道：降级并给出可行动原因。
    const noImage = new TrendService({ store: makeStore([product(1)]), llm: makeLlm(md) })
    const degraded = await noImage.derive({ mode: 'detail', productId: 1 })
    expect(degraded.degraded).toBe(true)
    expect(degraded.reason).toContain('AIPDD API Key')
    expect(degraded.images).toEqual([])
    expect(degraded.prompt).toBe('法式碎花连衣裙，白底棚拍')

    await expect(noImage.derive({ mode: 'color' })).rejects.toThrow('请选择一个已采商品')
  })

  it('derive: polls an asynchronous AIPDD image task instead of dropping the task id', async () => {
    const md = '## 方向点评\n保留A字廓形\nPROMPT: 法式碎花连衣裙，白底棚拍'
    const apiJson = vi.fn(async () => ({ id: 'img_100', status: 'QUEUED' }))
    const pollTask = vi.fn(async () => ({
      taskId: 'img_100', status: 'succeeded', url: 'https://img.example.com/polled.png', body: {},
    }))
    const aipddMedia: TrendAipddMediaGateway = {
      api: { apiJson, taskIdOf: value => (value as { id?: string }).id, pollTask },
    }
    const service = new TrendService({ store: makeStore([product(1)]), llm: makeLlm(md), aipddMedia })
    const result = await service.derive({ mode: 'color', productId: 1 })
    expect(result.images).toEqual([{ url: 'https://img.example.com/polled.png' }])
    expect(result.degraded).toBe(false)
    expect(pollTask).toHaveBeenCalledTimes(1)
    const call = pollTask.mock.calls[0] as unknown[]
    expect(call[1]).toBe('/images/edits')
    expect(call[2]).toBe('img_100')
  })

  it('displayPlan: produces markdown and degrades when image generation fails', async () => {
    const md = '## 橱窗主题\n冬季法式\n## 货品组合\n连衣裙\nPROMPT: 冬季法式橱窗'
    const imageGenerate = vi.fn(async () => { throw new Error('quota exceeded') })
    const service = new TrendService({ store: makeStore([product(1)]), llm: makeLlm(md), mediaApi: { imageGenerate } })
    const result = await service.displayPlan({ theme: '冬季法式橱窗', categories: '连衣裙' })
    expect(result.theme).toBe('冬季法式橱窗')
    expect(result.markdown).toContain('橱窗主题')
    expect(result.degraded).toBe(true)
    expect(result.reason).toContain('quota exceeded')
    expect(result.images).toEqual([])

    const plain = new TrendService({ store: makeStore([]), llm: makeLlm(md) })
    await expect(plain.displayPlan({ theme: '' })).rejects.toThrow('请填写陈列主题')
    const noImage = await plain.displayPlan({ theme: '极简橱窗' })
    expect(noImage.degraded).toBe(true)
    expect(noImage.prompt).toBe('冬季法式橱窗')
  })

  it('writeBack: only writes whitelisted fields and reports missing product', async () => {
    const store = makeStore([product(1), product(2)])
    const service = new TrendService({ store, llm: makeLlm(), web })
    const updated = await service.writeBack({
      productId: 1,
      fields: {
        category: ' 半身裙 ',
        colors: ['#123456', '黑色', 'bad'],
        sizes: 'S, M, L',
        rating: '4.8',
        title: '不应被改写',
        unknown: '忽略',
      },
    })
    expect(updated.category).toBe('半身裙')
    expect(updated.colors).toEqual(['#123456', '#000000'])
    expect(updated.sizes).toEqual(['S', 'M', 'L'])
    expect(updated.rating).toBe(4.8)
    expect(updated.title).toBe('法式碎花连衣裙')
    expect((updated as unknown as Record<string, unknown>).unknown).toBeUndefined()
    expect(store.snapshot().products[0]!.category).toBe('半身裙')
    expect(store.snapshot().products[1]!.category).toBe('连衣裙')
    expect(WRITE_BACK_FIELDS).not.toContain('title')

    await expect(service.writeBack({ productId: 1, fields: {} })).rejects.toThrow('没有可写回的字段')
    await expect(service.writeBack({ productId: 1, fields: { title: 'x' } })).rejects.toThrow('没有可写回的字段')
    await expect(service.writeBack({ productId: 99, fields: { category: '连衣裙' } })).rejects.toThrow('商品 #99 不存在')
    await expect(service.writeBack({ fields: { category: '连衣裙' } })).rejects.toThrow('请选择要写回的商品')
  })
})
