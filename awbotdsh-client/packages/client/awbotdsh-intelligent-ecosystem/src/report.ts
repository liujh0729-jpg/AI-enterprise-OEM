import { SCOPE_LABELS, platformLabel } from './constants.ts'
import type { LlmRunner } from './llm.ts'
import type { InsightAnalysis, InsightScope, TextSelection } from './types.ts'

export interface ReportResult {
  title: string
  content: string
  model: string
  degraded: boolean
}

function dateLabel(value: string): string {
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : value
}

export function ruleReport(analysis: InsightAnalysis, generatedAt = new Date()): string {
  const title = analysis.scope === 'hotspot' ? '热点快报' : '趋势报告'
  const lines: string[] = [
    `# ${title}`,
    '',
    `- 分析窗口：近 ${analysis.days} 天`,
    `- 生成时间：${generatedAt.toISOString()}`,
    `- 数据量：内容 ${analysis.contents} 条 · 商品 ${analysis.products} 条`,
    '',
    '## 数据口径',
    '',
    '数据来自本机采集或导入的公开页面展示值，互动数、销量与价格仅供内部研判，不构成经营或投资建议。',
    '',
  ]
  if (analysis.scope === 'hotspot') {
    lines.push('## 热点概览', '')
    if (!analysis.hotspots.length) {
      lines.push('当前窗口没有可分析的内容：请先采集或导入数据。', '')
    } else {
      lines.push(`共识别 ${analysis.hotspots.length} 个热点，近 24 小时新增内容 ${analysis.newContent24h} 条。`, '')
      lines.push('| 热点 | 阶段 | 热度分 | 增速 | 平台数 | 内容数 |', '|---|---|---|---|---|---|')
      for (const hotspot of analysis.hotspots.slice(0, 10)) {
        lines.push(`| ${hotspot.name} | ${hotspot.stage} | ${hotspot.hotScore} | ${Math.round(hotspot.growthRate * 100)}% | ${hotspot.crossPlatform} | ${hotspot.contentCount} |`)
      }
      lines.push('')
      const sprints = analysis.hotspots.filter(hotspot => hotspot.stage === 'emerging').slice(0, 3)
      if (sprints.length) {
        lines.push('## 萌芽机会', '')
        for (const hotspot of sprints) {
          lines.push(`- **${hotspot.name}**：基数较低但增速 ${Math.round(hotspot.growthRate * 100)}%，关联词 ${hotspot.keywords.slice(0, 4).join('、') || '暂无'}。`)
        }
        lines.push('')
      }
      lines.push('## 选题建议', '')
      for (const hotspot of analysis.hotspots.slice(0, 3)) {
        lines.push(`- 围绕「${hotspot.name}」做${hotspot.stage === 'emerging' ? '抢先解读' : hotspot.stage === 'rising' ? '多平台跟进' : '复盘与差异化'}；重点平台：${hotspot.platforms.map(platformLabel).join('、') || '暂无'}。`)
      }
      lines.push('')
    }
  } else {
    lines.push('## 趋势概览', '')
    lines.push(`商品 ${analysis.products} 条，平均价格 ${analysis.avgPrice || '—'}。`, '')
    lines.push('### 元素热度', '')
    if (analysis.elements.length) {
      lines.push('| 元素 | 数量 | 增速 |', '|---|---|---|')
      for (const element of analysis.elements.slice(0, 10)) {
        lines.push(`| ${element.tag} | ${element.count} | ${Math.round(element.growthRate * 100)}% |`)
      }
    } else {
      lines.push('暂无元素标签数据。')
    }
    lines.push('', '### 色彩分布', '')
    if (analysis.colors.length) {
      for (const color of analysis.colors.slice(0, 8)) {
        lines.push(`- ${color.hex}：占比 ${color.share}%，增速 ${Math.round(color.growthRate * 100)}%`)
      }
    } else {
      lines.push('暂无颜色数据。')
    }
    lines.push('', '### 价格带', '')
    lines.push('| 价格带 | 数量 | 占比 | 平均销量 | 上新占比 | 热度 |', '|---|---|---|---|---|---|')
    for (const band of analysis.priceBands.filter(band => band.count > 0)) {
      lines.push(`| ${band.band} | ${band.count} | ${band.share}% | ${band.avgSales} | ${band.newRatio}% | ${band.hotScore} |`)
    }
    lines.push('')
    if (analysis.quadrant.length) {
      lines.push('### 红蓝海四象限', '')
      for (const point of analysis.quadrant.slice(0, 8)) {
        lines.push(`- ${point.concept}：内容热度 ${point.interaction}，商业热度 ${point.commercial}（内容 ${point.contentCount} / 商品 ${point.productCount}）。`)
      }
      lines.push('')
    }
    lines.push('### 品类结构', '')
    if (analysis.categories.length) {
      lines.push('| 品类 | 款数 | 占比 | 均价 | 平均销量 | 热度 |', '|---|---|---|---|---|---|')
      for (const row of analysis.categories.slice(0, 12)) {
        lines.push(`| ${row.category} | ${row.count} | ${row.share}% | ${row.avgPrice} | ${row.avgSales} | ${row.hotScore} |`)
      }
    } else {
      lines.push('暂无品类数据。')
    }
    lines.push('', '### 属性分布', '')
    if (analysis.attributes.length) {
      lines.push('| 维度 | 取值 | 款数 | 占比 | 均价 | 平均销量 |', '|---|---|---|---|---|---|')
      for (const row of analysis.attributes.slice(0, 20)) {
        lines.push(`| ${row.dimension} | ${row.value} | ${row.count} | ${row.share}% | ${row.avgPrice} | ${row.avgSales} |`)
      }
    } else {
      lines.push('暂无属性数据。')
    }
    lines.push('', '### 交叉分析', '')
    if (analysis.crossTabs.length) {
      for (const tab of analysis.crossTabs) {
        lines.push(`#### ${tab.title}`, '')
        lines.push(`| ${tab.rowLabel} \\ ${tab.colLabel} | 款数 | 均价 | 平均销量 |`, '|---|---|---|---|')
        for (const cell of tab.cells.slice(0, 20)) {
          lines.push(`| ${cell.row} × ${cell.col} | ${cell.count} | ${cell.avgPrice} | ${cell.avgSales} |`)
        }
        lines.push('')
      }
    } else {
      lines.push('暂无交叉分析数据。')
    }
    lines.push('### 价格趋势', '')
    if (analysis.priceTrend.length) {
      lines.push('| 月份 | 款数 | 均价 | 平均销量 |', '|---|---|---|---|')
      for (const point of analysis.priceTrend.slice(0, 12)) {
        lines.push(`| ${point.period} | ${point.count} | ${point.avgPrice} | ${point.avgSales} |`)
      }
    } else {
      lines.push('暂无价格趋势数据。')
    }
    lines.push('', '### 热词', '')
    if (analysis.hotWords.length) {
      lines.push('| 热词 | 款数 | 平均销量 | 热度 |', '|---|---|---|---|')
      for (const word of analysis.hotWords.slice(0, 15)) {
        lines.push(`| ${word.word} | ${word.count} | ${word.avgSales} | ${word.hotScore} |`)
      }
    } else {
      lines.push('暂无热词数据。')
    }
    lines.push('', '### 店铺 / 品牌对比', '')
    if (analysis.competitors.length) {
      lines.push('| 店铺 | 款数 | 均价 | 总销量 | 平均评价 | 上新占比 | 热度 |', '|---|---|---|---|---|---|---|')
      for (const row of analysis.competitors.slice(0, 12)) {
        lines.push(`| ${row.shop} | ${row.count} | ${row.avgPrice} | ${row.totalSales} | ${row.avgReviews} | ${row.newRatio}% | ${row.hotScore} |`)
      }
    } else {
      lines.push('暂无店铺 / 品牌数据。')
    }
    lines.push('', '### 爆款榜', '')
    if (analysis.rankings.length) {
      lines.push('| 商品 | 店铺 | 价格 | 销量 | 评价 | 热度 |', '|---|---|---|---|---|---|')
      for (const row of analysis.rankings.slice(0, 10)) {
        lines.push(`| ${row.title} | ${row.shop} | ${row.price ?? '—'} | ${row.sales ?? '—'} | ${row.reviews ?? '—'} | ${row.hotScore} |`)
      }
    } else {
      lines.push('暂无爆款榜数据。')
    }
    lines.push('')
  }
  lines.push('## 数据边界', '', '- 销量、价格、互动数均取页面公开展示值，可能存在平台口径差异。', '- 销量与评价缺失时保持为空，不用推测值补齐。', '')
  return lines.join('\n')
}

function compact(analysis: InsightAnalysis): string {
  return JSON.stringify({
    scope: analysis.scope,
    days: analysis.days,
    contents: analysis.contents,
    products: analysis.products,
    newContent24h: analysis.newContent24h,
    avgPrice: analysis.avgPrice,
    platformDistribution: analysis.platformDistribution,
    stageDistribution: analysis.stageDistribution,
    hotspots: analysis.hotspots.slice(0, 10).map(hotspot => ({
      name: hotspot.name,
      stage: hotspot.stage,
      hotScore: hotspot.hotScore,
      growthRate: hotspot.growthRate,
      contentCount: hotspot.contentCount,
      platforms: hotspot.platforms,
      keywords: hotspot.keywords,
    })),
    elements: analysis.elements.slice(0, 12),
    colors: analysis.colors.slice(0, 10),
    priceBands: analysis.priceBands.filter(band => band.count > 0),
    quadrant: analysis.quadrant.slice(0, 10),
    categories: analysis.categories.slice(0, 12),
    attributes: analysis.attributes.slice(0, 20),
    crossTabs: analysis.crossTabs,
    priceTrend: analysis.priceTrend.slice(0, 12),
    hotWords: analysis.hotWords.slice(0, 15),
    competitors: analysis.competitors.slice(0, 12),
    rankings: analysis.rankings.slice(0, 10),
  }, null, 2)
}

function promptFor(scope: InsightScope): string {
  return scope === 'hotspot'
    ? [
      '你是内容热点分析顾问。只基于给定的统计结果写一份中文快报，不要编造数字。',
      '输出 Markdown，包含：一句话结论、热点分层解读、3 个可执行选题方向、风险与数据边界。',
      '引用增长与热度时保留原数值；没有数据就明确说明。',
    ].join('\n')
    : [
      '你是商品趋势分析顾问。只基于给定的统计结果写一份中文趋势报告，不要编造数字。',
      '输出 Markdown，包含：一句话结论、元素与色彩趋势、价格带与上新观察、红蓝海判断、品类结构与属性分布、交叉分析、价格趋势、热词、店铺 / 品牌对比、爆款榜、3 个选品或开发建议、数据边界。',
      '引用比例、增速、价格带与排名时保留原数值；没有数据就明确说明。',
    ].join('\n')
}

/** 先走宿主模型；未配置或调用失败时降级为规则式报告，保证页面始终有可用产物。 */
export async function generateReport(input: {
  analysis: InsightAnalysis
  llm: LlmRunner
  selection?: TextSelection | null
  generatedAt?: Date
  signal?: AbortSignal | undefined
}): Promise<ReportResult> {
  const generatedAt = input.generatedAt ?? new Date()
  const date = dateLabel(generatedAt.toISOString())
  const title = input.analysis.scope === 'hotspot'
    ? `热点快报 · ${date}`
    : `趋势报告 · ${date}`
  try {
    const content = await input.llm.complete({
      system: promptFor(input.analysis.scope),
      user: `工具：${SCOPE_LABELS[input.analysis.scope]}\n统计结果：\n${compact(input.analysis)}`,
      maxTokens: 2600,
      signal: input.signal,
    }, input.selection)
    return {
      title,
      content: `${content.trim()}\n\n---\n\n数据来自本机采集或导入的公开页面展示值，仅供内部研判。\n`,
      model: 'host',
      degraded: false,
    }
  } catch (error) {
    if (input.signal?.aborted) throw error
    const reason = error instanceof Error ? error.message : String(error)
    return {
      title,
      content: `${ruleReport(input.analysis, generatedAt)}\n> AI 解读不可用（${reason}），以上为规则式报告。\n`,
      model: 'rules',
      degraded: true,
    }
  }
}

export function analysisMarkdown(analysis: InsightAnalysis): string {
  return ruleReport(analysis)
}
