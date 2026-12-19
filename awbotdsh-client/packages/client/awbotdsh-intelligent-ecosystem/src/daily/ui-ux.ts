/**
 * UI/UX Pro Max 本机设计知识库引擎：直接读取随插件分发的 CSV 设计数据，
 * 提供设计系统生成、风格/配色/字体/UX 规则检索与代码/原型生成提示注入。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface UiUxSearchResult {
  domain: string
  query: string
  count: number
  results: Array<Record<string, string>>
}

export interface UiUxDesignSystem {
  query: string
  projectName: string
  category: string
  style: Record<string, string>
  colors: Record<string, string>
  typography: Record<string, string>
  pattern: Record<string, string>
  reasoning: Record<string, string>
  tokensCss: string
  checklist: string[]
  antiPatterns: string[]
  guidance: string
}

interface Table {
  columns: string[]
  rows: Array<Record<string, string>>
}

interface DomainConfig {
  file: string
  searchColumns?: string[]
}

const DOMAIN_CONFIG: Record<string, DomainConfig> = {
  style: {
    file: 'styles.csv',
    searchColumns: ['Style ID', 'Style Category', 'Aliases', 'Keywords', 'Best For', 'Type', 'AI Prompt Keywords'],
  },
  color: { file: 'colors.csv', searchColumns: ['Product Type', 'Notes'] },
  product: { file: 'products.csv', searchColumns: ['Product Type', 'Keywords', 'Primary Style Recommendation', 'Key Considerations'] },
  typography: {
    file: 'typography.csv',
    searchColumns: ['Font Pairing Name', 'Category', 'Mood/Style Keywords', 'Best For', 'Heading Font', 'Body Font'],
  },
  ux: { file: 'ux-guidelines.csv', searchColumns: ['Category', 'Issue', 'Description', 'Platform', 'Do', "Don't"] },
  landing: { file: 'landing.csv', searchColumns: ['Pattern ID', 'Pattern Name', 'Aliases', 'Keywords', 'Section Order'] },
  chart: {
    file: 'charts.csv',
    searchColumns: ['Data Type', 'Keywords', 'Best Chart Type', 'When to Use', 'When NOT to Use'],
  },
  icons: { file: 'icons.csv', searchColumns: ['Category', 'Icon Name', 'Keywords', 'Best For', 'Library'] },
  gsap: { file: 'motion.csv', searchColumns: ['Category', 'Intensity Tier', 'Keywords', 'Trigger'] },
  react: { file: 'react-performance.csv', searchColumns: ['Category', 'Issue', 'Keywords', 'Description'] },
  web: { file: 'app-interface.csv', searchColumns: ['Category', 'Issue', 'Keywords', 'Description'] },
  'google-fonts': {
    file: 'google-fonts.csv',
    searchColumns: ['Family', 'Category', 'Stroke', 'Classifications', 'Keywords', 'Subsets', 'Designers'],
  },
  reasoning: { file: 'ui-reasoning.csv', searchColumns: ['UI_Category', 'Recommended_Pattern', 'Style_Priority', 'Color_Mood', 'Reasoning'] },
}

const STACKS = [
  'react', 'nextjs', 'vue', 'svelte', 'astro', 'swiftui', 'react-native', 'flutter', 'nuxtjs',
  'nuxt-ui', 'html-tailwind', 'shadcn', 'jetpack-compose', 'threejs', 'angular', 'laravel',
  'javafx', 'wpf', 'winui', 'avalonia', 'uno', 'uwp', 'pyside6-qss',
] as const

const QUERY_ALIASES: Array<[RegExp, string]> = [
  [/仪表盘|仪表板|看板/g, 'dashboard'], [/后台|管理面板|管理系统/g, 'admin dashboard'],
  [/电商|商城|购物/g, 'ecommerce'], [/茶叶|茶/g, 'tea'], [/餐饮|餐厅/g, 'restaurant'],
  [/医疗|健康|医院/g, 'healthcare'], [/教育|学校|学习/g, 'education'],
  [/金融|银行|理财/g, 'finance'], [/社交|社区/g, 'social'], [/美妆|美容|护肤/g, 'beauty spa'],
  [/酒店|民宿/g, 'hotel'], [/旅游|旅行/g, 'travel'], [/健身|运动/g, 'fitness'],
  [/作品集|个人网站/g, 'portfolio'], [/博客/g, 'blog'], [/新闻|资讯/g, 'news'],
  [/音乐|音频/g, 'music'], [/视频|短视频/g, 'video'], [/游戏/g, 'gaming'],
  [/极简/g, 'minimal'], [/深色|暗黑/g, 'dark'], [/玻璃/g, 'glassmorphism'],
  [/科技|未来/g, 'tech'], [/清新|自然/g, 'fresh'], [/企业|公司/g, 'enterprise'],
  [/登录|注册/g, 'login form'], [/表单/g, 'form'], [/表格/g, 'table'],
  [/移动端|手机|小程序/g, 'mobile app'], [/无障碍/g, 'accessibility'],
  [/动画|动效/g, 'animation'], [/图表|可视化/g, 'chart visualization'],
]

const DEFAULT_COLORS: Record<string, string> = {
  primary: '#2563EB', onPrimary: '#FFFFFF', secondary: '#3B82F6', onSecondary: '#0F172A',
  accent: '#EA580C', onAccent: '#FFFFFF', background: '#F8FAFC', foreground: '#0F172A',
  card: '#FFFFFF', cardForeground: '#0F172A', muted: '#E9EFF8', mutedForeground: '#475569',
  border: '#E2E8F0', destructive: '#DC2626', onDestructive: '#FFFFFF', ring: '#2563EB',
  notes: 'Trust blue with orange CTA contrast',
}

const CHECKLIST = [
  '使用语义化颜色 token；正文对比度至少 4.5:1，大字号/非文本对比度至少 3:1。',
  '所有交互元素具备可见 hover / focus / active / disabled 状态，支持键盘操作与可见焦点环。',
  '移动端触控目标至少 44×44px（原生 iOS 44pt / Android 48dp），控件间距不少于 8px。',
  '图标使用一致的 SVG 线性或填充体系，不使用 emoji 作为结构图标；图标按钮必须有 aria-label。',
  '表单存在可见 label、就近错误提示与提交 loading 反馈，不用 placeholder 代替 label。',
  '布局使用统一间距节奏（4/8px 基线），375 / 768 / 1024 / 1440px 不出现横向滚动。',
  '为加载、空数据、错误状态提供明确反馈与恢复操作。',
  '尊重 prefers-reduced-motion，动画控制在 150-300ms，避免布局抖动。',
]

const tableCache = new Map<string, Table>()

/** 定位随包分发的 ui-ux-pro-max 数据目录（源码运行与打包运行都能命中）。 */
function bundledRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, 'ui-ux-pro-max')
    if (existsSync(join(candidate, 'data', 'styles.csv'))) return candidate
    dir = dirname(dir)
  }
  return join(process.cwd(), 'ui-ux-pro-max')
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const source = text.replace(/^\uFEFF/, '')
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? ''
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        field += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
    } else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1
      row.push(field)
      field = ''
      if (row.some(cell => cell.length > 0)) rows.push(row)
      row = []
    } else {
      field += char
    }
  }
  row.push(field)
  if (row.some(cell => cell.length > 0)) rows.push(row)
  return rows
}

function tableOf(relative: string): Table {
  const cached = tableCache.get(relative)
  if (cached) return cached
  const file = join(bundledRoot(), relative)
  if (!existsSync(file)) return { columns: [], rows: [] }
  const raw = parseCsv(readFileSync(file, 'utf8'))
  const columns = (raw[0] ?? []).map(column => column.trim())
  const rows = raw.slice(1).map((cells) => {
    const row: Record<string, string> = {}
    columns.forEach((column, index) => { row[column] = cells[index] ?? '' })
    return row
  })
  const table = { columns, rows }
  tableCache.set(relative, table)
  return table
}

/** 查询归一：补充常见中文设计词的英文检索词。 */
export function normalizeUiUxQuery(query: string): string {
  let text = query.trim()
  for (const [pattern, replacement] of QUERY_ALIASES) text = text.replace(pattern, ` ${replacement} `)
  return text.replace(/\s+/g, ' ').trim()
}

/** 中英文分词：英文按词，中文按单字与二元组兜底。 */
export function uiUxTokens(query: string): string[] {
  const text = normalizeUiUxQuery(query).toLowerCase()
  const tokens = new Set<string>()
  for (const part of text.split(/[^a-z0-9\u4e00-\u9fff]+/).filter(Boolean)) {
    if (/[a-z0-9]/.test(part)) tokens.add(part)
    if (/[\u4e00-\u9fff]/.test(part)) {
      for (let i = 0; i < part.length; i += 1) {
        tokens.add(part[i] ?? '')
        if (i < part.length - 1) tokens.add(part.slice(i, i + 2))
      }
    }
  }
  return [...tokens].filter(token => token.length > 0).slice(0, 16)
}

function rowText(row: Record<string, string>, columns?: string[]): string {
  const keys = columns && columns.length ? columns : Object.keys(row)
  return keys.map(key => row[key] ?? '').join(' ').toLowerCase()
}

function shortWordPresent(text: string, word: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${word}(?=$|[^a-z0-9])`).test(text)
}

function scoreRow(row: Record<string, string>, tokens: string[], normalized: string, columns?: string[]): number {
  const text = rowText(row, columns)
  if (!text) return 0
  let score = 0
  const phrase = normalized.toLowerCase()
  if (phrase && (/^[a-z0-9]+$/.test(phrase) && phrase.length <= 4 ? shortWordPresent(text, phrase) : text.includes(phrase))) score += 8
  for (const token of tokens) {
    let hits = 0
    if (/^[a-z0-9]+$/.test(token) && token.length <= 4) {
      // 短英文词按整词匹配，避免 tea 命中 teal、ui 命中 build 之类误配。
      const pattern = new RegExp(`(^|[^a-z0-9])${token}(?=$|[^a-z0-9])`, 'g')
      let match = pattern.exec(text)
      while (match && hits < 3) {
        hits += 1
        match = pattern.exec(text)
      }
    } else {
      let index = text.indexOf(token)
      while (index >= 0 && hits < 3) {
        hits += 1
        index = text.indexOf(token, index + token.length)
      }
    }
    score += hits * (token.length > 3 ? 2 : 1)
  }
  return score
}

function rankedRows(
  table: Table,
  query: string,
  columns?: string[],
  filter?: (row: Record<string, string>) => boolean,
): Array<{ row: Record<string, string>; score: number }> {
  const normalized = normalizeUiUxQuery(query).toLowerCase()
  const tokens = uiUxTokens(query)
  return table.rows
    .filter(row => !filter || filter(row))
    .map(row => ({ row, score: scoreRow(row, tokens, normalized, columns) }))
    .filter(item => item.score > 0)
    .sort((left, right) => right.score - left.score)
}

function clampResults(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? Math.max(1, Math.min(20, Math.floor(n))) : 3
}

function clip(value: string, limit = 600): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

/** 检索 UI/UX 设计知识库；不传 domain 时按查询自动判定领域。 */
export function uiUxSearch(query: string, options: { domain?: string; stack?: string; maxResults?: number } = {}): UiUxSearchResult {
  const text = query.trim()
  const max = clampResults(options.maxResults)
  if (options.stack) {
    const stack = options.stack.toLowerCase()
    if (!(STACKS as readonly string[]).includes(stack)) {
      throw new Error(`未知技术栈「${stack}」，可用：${STACKS.join(', ')}`)
    }
    const table = tableOf(`data/stacks/${stack}.csv`)
    const matches = rankedRows(table, text)
      .slice(0, max)
      .map(item => Object.fromEntries(Object.entries(item.row).map(([key, value]) => [key, clip(value)])))
    return { domain: `stack:${stack}`, query: text, count: matches.length, results: matches }
  }
  let domain = options.domain && DOMAIN_CONFIG[options.domain] ? options.domain : ''
  if (!domain) {
    let best = 'style'
    let bestScore = 0
    for (const candidate of ['style', 'product', 'color', 'typography', 'ux', 'landing', 'chart', 'icons', 'gsap', 'react', 'web']) {
      const config = DOMAIN_CONFIG[candidate]
      if (!config) continue
      const table = tableOf(`data/${config.file}`)
      const score = rankedRows(table, text, config.searchColumns).slice(0, 1)[0]?.score ?? 0
      if (score > bestScore) {
        best = candidate
        bestScore = score
      }
    }
    domain = bestScore > 0 ? best : 'style'
  }
  const config = DOMAIN_CONFIG[domain] ?? DOMAIN_CONFIG.style ?? { file: 'styles.csv' }
  const table = tableOf(`data/${config.file}`)
  const filter = domain === 'style'
    ? (row: Record<string, string>) => !row.Status || row.Status === 'active'
    : undefined
  const matches = rankedRows(table, text, config.searchColumns, filter)
    .slice(0, max)
    .map(item => Object.fromEntries(Object.entries(item.row).map(([key, value]) => [key, clip(value)])))
  return { domain, query: text, count: matches.length, results: matches }
}

/** 在 quick-reference / pro-rules 参考文档中检索对应规则段落。 */
export function uiUxReference(query: string, maxResults = 3): Array<{ source: string; title: string; body: string }> {
  const root = bundledRoot()
  const tokens = uiUxTokens(query)
  const normalized = normalizeUiUxQuery(query).toLowerCase()
  const out: Array<{ source: string; title: string; body: string; score: number }> = []
  for (const name of ['quick-reference.md', 'pro-rules.md']) {
    const file = join(root, 'references', name)
    if (!existsSync(file)) continue
    const text = readFileSync(file, 'utf8')
    const sections = text.split(/(?=^## |^### )/m).filter(section => section.trim().length > 0)
    for (const section of sections) {
      const firstLine = section.split('\n').find(line => line.trim()) ?? ''
      const title = firstLine.replace(/^#+\s*/, '').trim()
      const body = section.trim()
      let score = 0
      const lower = body.toLowerCase()
      if (normalized && lower.includes(normalized)) score += 6
      for (const token of tokens) {
        if (lower.includes(token)) score += token.length > 2 ? 2 : 1
      }
      if (score > 0) out.push({ source: name, title, body, score })
    }
  }
  return out
    .sort((left, right) => right.score - left.score)
    .slice(0, Math.max(1, Math.min(10, maxResults)))
    .map(item => ({ source: item.source, title: item.title, body: clip(item.body, 3500) }))
}

function pickColors(row: Record<string, string> | undefined): Record<string, string> {
  if (!row) return { ...DEFAULT_COLORS }
  return {
    primary: row.Primary || DEFAULT_COLORS.primary || '#2563EB',
    onPrimary: row['On Primary'] || '#FFFFFF',
    secondary: row.Secondary || '#3B82F6',
    onSecondary: row['On Secondary'] || '#0F172A',
    accent: row.Accent || '#EA580C',
    onAccent: row['On Accent'] || '#FFFFFF',
    background: row.Background || '#F8FAFC',
    foreground: row.Foreground || '#0F172A',
    card: row.Card || '#FFFFFF',
    cardForeground: row['Card Foreground'] || '#0F172A',
    muted: row.Muted || '#E9EFF8',
    mutedForeground: row['Muted Foreground'] || '#475569',
    border: row.Border || '#E2E8F0',
    destructive: row.Destructive || '#DC2626',
    onDestructive: row['On Destructive'] || '#FFFFFF',
    ring: row.Ring || row.Primary || DEFAULT_COLORS.ring || '#2563EB',
    notes: row.Notes || '',
  }
}

function buildTokensCss(colors: Record<string, string>, typography: Record<string, string>, density: number): string {
  const lines = [
    ':root {',
    `  --color-primary: ${colors.primary};`,
    `  --color-on-primary: ${colors.onPrimary};`,
    `  --color-secondary: ${colors.secondary};`,
    `  --color-on-secondary: ${colors.onSecondary};`,
    `  --color-accent: ${colors.accent};`,
    `  --color-on-accent: ${colors.onAccent};`,
    `  --color-background: ${colors.background};`,
    `  --color-foreground: ${colors.foreground};`,
    `  --color-card: ${colors.card};`,
    `  --color-card-foreground: ${colors.cardForeground};`,
    `  --color-muted: ${colors.muted};`,
    `  --color-muted-foreground: ${colors.mutedForeground};`,
    `  --color-border: ${colors.border};`,
    `  --color-destructive: ${colors.destructive};`,
    `  --color-ring: ${colors.ring};`,
    `  --font-heading: "${typography.heading || 'Inter'}", system-ui, sans-serif;`,
    `  --font-body: "${typography.body || 'Inter'}", system-ui, sans-serif;`,
    '  --radius: 12px;',
    density >= 7
      ? '  --space-unit: 4px; --space-card: 12px; --space-section: 16px; --space-page: 20px;'
      : '  --space-unit: 8px; --space-card: 20px; --space-section: 32px; --space-page: 32px;',
    '}',
  ]
  return lines.join('\n')
}

function firstMatch(
  tableRel: string,
  query: string,
  columns?: string[],
  filter?: (row: Record<string, string>) => boolean,
): Record<string, string> {
  const table = tableOf(tableRel)
  const top = rankedRows(table, query, columns, filter)[0]
  if (top) return top.row
  const fallback = table.rows.find(row => !filter || filter(row)) ?? table.rows[0]
  return fallback ?? {}
}

function styleFromProduct(productRow: Record<string, string>): Record<string, string> | undefined {
  const recommendation = productRow['Primary Style Recommendation'] || ''
  const candidate = recommendation.split(/[+/]/)[0]?.trim()
  if (!candidate) return undefined
  const styleTable = tableOf('data/styles.csv')
  const matched = styleTable.rows.find(row => row['Style Category']?.toLowerCase() === candidate.toLowerCase())
  if (matched) return matched
  return rankedRows(styleTable, candidate, DOMAIN_CONFIG.style?.searchColumns,
    row => !row.Status || row.Status === 'active')[0]?.row
}

/** 生成完整设计系统（风格、色板、字体、组件/布局模式、token 与检查清单）。 */
export function uiUxDesignSystem(query: string, options: { projectName?: string; density?: number } = {}): UiUxDesignSystem {
  const text = query.trim() || 'modern web application'
  const normalized = normalizeUiUxQuery(text).toLowerCase()
  const densityDefault = /dashboard|admin|table|analytics|后台|看板|表格|管理/.test(normalized) ? 8 : 4
  const density = Number.isFinite(Number(options.density)) ? Math.max(1, Math.min(10, Math.floor(Number(options.density)))) : densityDefault
  const productRow = firstMatch('data/products.csv', text, DOMAIN_CONFIG.product?.searchColumns)
  const productType = productRow['Product Type'] || ''
  const styleRow = styleFromProduct(productRow) ?? firstMatch('data/styles.csv', text, DOMAIN_CONFIG.style?.searchColumns,
    row => !row.Status || row.Status === 'active')
  const colorRow = (productType
    ? tableOf('data/colors.csv').rows.find(row => row['Product Type'] === productType)
    : undefined) ?? firstMatch('data/colors.csv', text, DOMAIN_CONFIG.color?.searchColumns)
  const typographyRow = firstMatch('data/typography.csv', `${text} ${styleRow['Style Category'] ?? ''} ${productType}`,
    DOMAIN_CONFIG.typography?.searchColumns)
  const productPattern = (productRow['Landing Page Pattern'] || '').trim()
  const landingQuery = productPattern && !/^n\/a/i.test(productPattern) ? productPattern : text
  const landingRow = rankedRows(tableOf('data/landing.csv'), landingQuery, DOMAIN_CONFIG.landing?.searchColumns)[0]?.row ?? {}
  const reasoningRow = firstMatch('data/reasoning.csv', [productType, text].filter(Boolean).join(' '), DOMAIN_CONFIG.reasoning?.searchColumns)
  const colors = pickColors(colorRow)
  const typography = {
    heading: typographyRow['Heading Font'] || 'Inter',
    body: typographyRow['Body Font'] || 'Inter',
    category: typographyRow.Category || 'Sans + Sans',
    mood: typographyRow['Mood/Style Keywords'] || 'clean, modern',
    bestFor: typographyRow['Best For'] || '',
    googleFontsUrl: typographyRow['Google Fonts URL'] || '',
    cssImport: typographyRow['CSS Import'] || '',
    tailwindConfig: typographyRow['Tailwind Config'] || '',
  }
  const style = {
    id: styleRow['Style ID'] || 'modern-minimal',
    name: styleRow['Style Category'] || 'Modern Minimal',
    type: styleRow.Type || 'General',
    keywords: styleRow.Keywords || 'clean, modern, clear hierarchy',
    primaryColors: styleRow['Primary Colors'] || '',
    effects: styleRow['Effects & Animation'] || '',
    bestFor: styleRow['Best For'] || '',
    doNotUseFor: styleRow['Do Not Use For'] || '',
    accessibility: styleRow.Accessibility || '',
    performance: styleRow.Performance || '',
    aiPromptKeywords: styleRow['AI Prompt Keywords'] || '',
    cssKeywords: styleRow['CSS/Technical Keywords'] || '',
    checklist: styleRow['Implementation Checklist'] || '',
    variables: styleRow['Design System Variables'] || '',
  }
  const dashboardPattern = (productRow['Dashboard Style (if applicable)'] || '').trim()
  const isDashboard = /dashboard|admin|analytics|管理|后台|看板/i.test(productType)
  const pattern = isDashboard && dashboardPattern
    ? {
      name: dashboardPattern,
      sections: '侧边导航 > 顶部筛选/操作区 > KPI 指标卡 > 图表与数据表格 > 空/加载/错误状态',
      ctaPlacement: '主操作按钮固定在页面顶部右侧',
      colorStrategy: productRow['Color Palette Focus'] || '',
      conversion: '',
    }
    : {
      name: landingRow['Pattern Name'] || productPattern || 'Hero + Features + CTA',
      sections: landingRow['Section Order'] || '',
      ctaPlacement: landingRow['Primary CTA Placement'] || '',
      colorStrategy: landingRow['Color Strategy'] || '',
      conversion: landingRow['Conversion Optimization'] || '',
    }
  const category = productType || reasoningRow.UI_Category || 'SaaS (General)'
  const antiPatterns = [...new Set([
    ...(reasoningRow.Anti_Patterns || '').split(/[,+;]/).map(item => item.trim()).filter(Boolean),
    ...(style.doNotUseFor ? style.doNotUseFor.split(',').map(item => item.trim()).filter(Boolean) : []),
  ])].slice(0, 6)
  const tokensCss = buildTokensCss(colors, typography, density)
  const lines = [
    `# UI/UX Pro Max 设计系统：${options.projectName || text}`,
    '',
    `- **产品类型**：${category}`,
    `- **视觉风格**：${style.name}（${style.type}）`,
    `- **风格关键词**：${style.keywords}`,
    `- **布局模式**：${pattern.name}${pattern.sections ? ` — ${pattern.sections}` : ''}`,
    `- **CTA 策略**：${[pattern.ctaPlacement, pattern.colorStrategy].filter(Boolean).join('；')}`,
    `- **动效/效果**：${style.effects}`,
    `- **字体配对**：标题 ${typography.heading} / 正文 ${typography.body}（${typography.mood}）`,
    `- **色板说明**：${colors.notes || '语义化 token 配色'}`,
    '',
    '## Design Tokens (CSS)',
    '```css',
    tokensCss,
    '```',
    '',
    '## 避免',
    ...(antiPatterns.length ? antiPatterns.map(item => `- ${item}`) : ['- 避免无层级、无对比度校验的堆砌式界面']),
    '',
    '## 交付前检查清单',
    ...CHECKLIST.map(item => `- [ ] ${item}`),
  ]
  const guidance = lines.join('\n')
  return {
    query: text,
    projectName: options.projectName || text,
    category,
    style,
    colors,
    typography,
    pattern,
    reasoning: reasoningRow,
    tokensCss,
    checklist: CHECKLIST,
    antiPatterns,
    guidance,
  }
}

function detectStack(text: string): string {
  const lower = text.toLowerCase()
  if (/next\.?js|nextjs/.test(lower)) return 'nextjs'
  if (/react/.test(lower)) return 'react'
  if (/vue|nuxt/.test(lower)) return 'vue'
  if (/flutter|dart/.test(lower)) return 'flutter'
  if (/swiftui|ios/.test(lower)) return 'swiftui'
  if (/android|jetpack/.test(lower)) return 'jetpack-compose'
  if (/微信小程序|miniprogram/.test(lower)) return 'html-tailwind'
  if (/tailwind|html|css|web/.test(lower)) return 'html-tailwind'
  return ''
}

function dedupeRules(rows: Array<Record<string, string>>): Array<Record<string, string>> {
  const seen = new Set<string>()
  const out: Array<Record<string, string>> = []
  for (const row of rows) {
    const key = `${row.Issue || ''}|${row.Category || ''}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(row)
    if (out.length >= 5) break
  }
  return out
}

/** 为代码/原型 AI 生成紧凑的 UI/UX 设计约束提示（自动注入模型上下文）。 */
export function uiUxGuidance(query: string, options: { projectName?: string; stack?: string; density?: number } = {}): string {
  const text = query.trim()
  const design = uiUxDesignSystem(text, {
    ...(options.projectName ? { projectName: options.projectName } : {}),
    ...(options.density !== undefined ? { density: options.density } : {}),
  })
  const stack = options.stack || detectStack(text)
  const uxRules = dedupeRules([
    ...uiUxSearch('accessibility contrast keyboard focus', { domain: 'ux', maxResults: 2 }).results,
    ...uiUxSearch('form validation loading empty error state', { domain: 'ux', maxResults: 2 }).results,
    ...uiUxSearch(text, { domain: 'ux', maxResults: 2 }).results,
  ])
  const stackRules = stack
    ? (() => {
      const matched = uiUxSearch(text || 'layout', { stack, maxResults: 5 }).results
      return matched.length > 0 ? matched : uiUxSearch('layout accessibility forms states', { stack, maxResults: 4 }).results
    })()
    : []
  const lines = [
    '## UI/UX Pro Max 设计规范（生成代码/原型时必须遵循）',
    `查询：${text}`,
    '',
    '### 风格与布局',
    `- 风格：${design.style.name}；关键词：${design.style.keywords}`,
    `- 布局模式：${design.pattern.name}；分区：${design.pattern.sections || '按页面信息层级组织'}`,
    `- 效果：${design.style.effects || '克制、清晰的交互反馈'}`,
    `- 避免：${design.antiPatterns.join('；') || '无层级装饰与低对比文本'}`,
    '',
    '### 必须使用的 Design Tokens',
    '```css',
    design.tokensCss,
    '```',
    `- 字体：标题 ${design.typography.heading}，正文 ${design.typography.body}；字号正文 ≥ 14-16px，行高 ≥ 1.5。`,
    '',
    '### 关键 UX 规则',
    ...uxRules.slice(0, 5).map(row => `- ${row.Issue || row.Category || 'Rule'}：${clip(row.Do || row.Description || '', 160)}${row['Don\'t'] ? `（避免：${clip(row['Don\'t'], 100)}）` : ''}`),
    ...(stackRules.length ? [
      '',
      `### ${stack} 实现约束`,
      ...stackRules.slice(0, 4).map(row => `- ${row.Guideline || row.Issue || row.Category || 'Rule'}：${clip(row.Description || row.Do || '', 150)}`),
    ] : []),
    '',
    '### 交付前检查',
    ...design.checklist.map(item => `- [ ] ${item}`),
    '',
    '使用建议：将这些 token 写入全局 CSS 变量/主题；页面/原型必须体现清晰层级、充足留白、真实状态（loading/empty/error/disabled）与可访问交互；若需要更多风格/配色/字体/图表/图标方案，再调用 daily_ui_ux 工具检索。',
  ]
  return lines.join('\n')
}

/** 知识库目录信息：供工具与面板展示可用设计数据规模。 */
export function uiUxCatalog(): Record<string, unknown> {
  const summaryFile = join(bundledRoot(), 'data', 'catalog-summary.json')
  let counts: Record<string, unknown> = {}
  if (existsSync(summaryFile)) {
    try {
      const parsed = JSON.parse(readFileSync(summaryFile, 'utf8')) as unknown
      if (parsed && typeof parsed === 'object') {
        const raw = (parsed as { counts?: unknown }).counts
        if (raw && typeof raw === 'object') counts = raw as Record<string, unknown>
      }
    } catch {
      counts = {}
    }
  }
  return { source: 'ui-ux-pro-max', version: '2.15.0', license: 'MIT', counts, stacks: [...STACKS] }
}
