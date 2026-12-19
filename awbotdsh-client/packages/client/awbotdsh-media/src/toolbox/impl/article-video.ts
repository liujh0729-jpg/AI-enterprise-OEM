import type { ToolExecutor, ToolField } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolRun } from '../run.js'
import { count, text } from './shared.js'

const MAX_MATERIAL_CHARS = 12000
const DEFAULT_WORDS = 1500
const MIN_WORDS = 300
const MAX_WORDS = 6000

const STYLE_IDS = ['viewpoint', 'tutorial', 'emotional', 'data', 'story', 'rational'] as const
type StyleId = (typeof STYLE_IDS)[number]
const DEFAULT_STYLE: StyleId = 'viewpoint'

interface WriterStyle {
  readonly nameZh: string
  readonly nameEn: string
  readonly desc: string
  readonly hints: readonly string[]
}

const STYLES: Readonly<Record<StyleId, WriterStyle>> = {
  viewpoint: {
    nameZh: '观点深度',
    nameEn: 'Deep viewpoint',
    desc: '深度分析、观点输出（判断先行、逻辑递进、金句点睛）',
    hints: [
      '开篇抛出一个鲜明判断，而非背景铺垫。',
      '每个章节围绕一个分论点展开，论点—论据—推论层层递进。',
      '多用短句制造节奏，关键结论单独成段加重。',
      '在恰当处给出反常识视角或代价权衡。',
    ],
  },
  tutorial: {
    nameZh: '教程清单',
    nameEn: 'Tutorial list',
    desc: '教程、操作指南、工具盘点（步骤清晰、信息密度高）',
    hints: [
      '先讲清「能解决什么问题」，再进入步骤。',
      '操作步骤用有序列表，一步一个动作，可直接照做。',
      '工具/条目用要点列表，每项给一句用途与一句注意点。',
      '关键参数、易错点用 ==高亮== 或 **加粗** 标出。',
    ],
  },
  emotional: {
    nameZh: '情绪共鸣',
    nameEn: 'Emotional resonance',
    desc: '情感、生活、观点随笔（强共鸣、口语、短句、金句密度高）',
    hints: [
      '从具体场景或一句扎心的话切入。',
      '句子尽量短，一段不超过三行，制造呼吸与情绪起伏。',
      '把抽象道理落到可感的细节和人物处境上。',
      '每节留一句可被截图转发的金句。',
    ],
  },
  data: {
    nameZh: '数据复盘',
    nameEn: 'Data review',
    desc: '复盘、报告、增长分析（结论前置、数据说话、克制表达）',
    hints: [
      '开头用一句话给出最重要的结论。',
      '关键指标用表格或有序列表呈现，先数字后解读。',
      '区分事实（数据）与判断（解读），不混写。',
      '避免形容词堆砌，用可核对的表述。',
    ],
  },
  story: {
    nameZh: '叙事特稿',
    nameEn: 'Narrative feature',
    desc: '人物、案例、经历叙事（场景化、时间线、细节驱动）',
    hints: [
      '用一个有画面感的场景开场。',
      '按时间或因果推进，用 `### ` 切分关键节点。',
      '多用具体动作与对话，少用抽象概括。',
      '在转折处用 `> ` 引用原话或金句。',
    ],
  },
  rational: {
    nameZh: '理性干货',
    nameEn: 'Rational explainer',
    desc: '科技评论、专业科普（克制冷静、结构严谨、去情绪化）',
    hints: [
      '先给定义与边界，再展开机制。',
      '论证遵循「是什么—为什么—怎么用」的顺序。',
      '术语首次出现给一句白话解释。',
      '观点与证据对齐，不过度推论。',
    ],
  },
}

/** Shared constraints for every style; the section and punctuation rules are parser contracts. */
const COMMON_RULES: readonly string[] = [
  '只用 Markdown 组织结构，不要输出 HTML，不要用代码围栏包裹全文。',
  '第一行用 `# 文章标题`；分节用 `## 章节标题`（3-6 节）；小节用 `### `，标题最多到 `###`，不跳级。',
  '正文关键词用 `**加粗**`，核心概念用 `==高亮==`，需下划线强调用 `++文字++`。',
  '需要金句时单独一行以 `> ` 引用；步骤用 `1. 2. 3.`；要点用 `- `。',
  '中文标点一律全角（，。！？：；），不要夹杂半角标点与英文引号。',
  '少用「首先/其次/综上所述/值得注意的是」等模板过渡词，句子长短交错，口语自然。',
  '不编造事实与数据；素材没给的不要臆测，可写观点但要标明是判断。',
  '结尾另起一段给出可执行的收束或互动，不要空洞总结。',
  '开头第一句直接进入具体的场景、判断或问题，不以「随着……的发展」「在这个……的时代」「今天想跟大家聊聊」这类 AI 腔开场。',
  '合规底线：不写绝对化承诺（保证、必赚、包治），不做收益与涨粉承诺，不搬运他人原文与身份，健康、法律、理财内容保留必要限定。',
  '标题 10-30 字，不堆砌感叹号，不用「震惊」「必看」式标题党。',
]

const THEME_IDS = [
  'moyu-green',
  'graphite-minimal',
  'red-white',
  'amber-orange',
  'terminal-geek',
  'zen-whitespace',
] as const
type ThemeId = (typeof THEME_IDS)[number]
const DEFAULT_THEME: ThemeId = 'moyu-green'

interface GzhTheme {
  readonly nameZh: string
  readonly nameEn: string
  readonly primary: string
  readonly title: string
  readonly body: string
  readonly muted: string
  readonly line: string
  readonly chipBg: string
  readonly pageBg: string
  readonly blockBg: string
  readonly accent: string
  readonly bodySize: number
  readonly lineHeight: number
  readonly letterSpacing: number
  readonly maxWidth: number
  readonly underlineCss: string
}

const THEMES: Readonly<Record<ThemeId, GzhTheme>> = {
  'moyu-green': {
    nameZh: '摸鱼绿',
    nameEn: 'Moyu green',
    primary: '#059669',
    title: '#064E3B',
    body: '#374151',
    muted: '#6B7280',
    line: '#A7F3D0',
    chipBg: '#ECFDF5',
    pageBg: '#FFFFFF',
    blockBg: '#F0FDF4',
    accent: '#059669',
    bodySize: 15,
    lineHeight: 1.8,
    letterSpacing: 0.3,
    maxWidth: 677,
    underlineCss: 'border-bottom:2px solid #A7F3D0;font-weight:600;',
  },
  'graphite-minimal': {
    nameZh: '石墨极简',
    nameEn: 'Graphite minimal',
    primary: '#52525B',
    title: '#27272A',
    body: '#52525B',
    muted: '#A1A1AA',
    line: '#E4E4E7',
    chipBg: '#F4F4F5',
    pageBg: '#FFFFFF',
    blockBg: '#FAFAFA',
    accent: '#F97316',
    bodySize: 15,
    lineHeight: 1.8,
    letterSpacing: 0.3,
    maxWidth: 677,
    underlineCss: 'border-bottom:2px solid #52525B;font-weight:600;',
  },
  'red-white': {
    nameZh: '红白深度',
    nameEn: 'Red and white',
    primary: '#DC2626',
    title: '#1F2937',
    body: '#374151',
    muted: '#9CA3AF',
    line: '#FECACA',
    chipBg: '#FEF2F2',
    pageBg: '#FFFFFF',
    blockBg: '#FFF5F5',
    accent: '#DC2626',
    bodySize: 15,
    lineHeight: 1.8,
    letterSpacing: 0.3,
    maxWidth: 677,
    underlineCss: 'border-bottom:2px solid #FECACA;font-weight:600;',
  },
  'amber-orange': {
    nameZh: '琥珀暖阳',
    nameEn: 'Amber warm',
    primary: '#EA580C',
    title: '#7C2D12',
    body: '#44403C',
    muted: '#A8A29E',
    line: '#FED7AA',
    chipBg: '#FFEDD5',
    pageBg: '#FFFDFB',
    blockBg: '#FFF7ED',
    accent: '#EA580C',
    bodySize: 15,
    lineHeight: 1.8,
    letterSpacing: 0.3,
    maxWidth: 677,
    underlineCss: 'border-bottom:2px solid #FDBA74;font-weight:600;',
  },
  'terminal-geek': {
    nameZh: '终端极客',
    nameEn: 'Terminal geek',
    primary: '#3FB950',
    title: '#E6EDF3',
    body: '#C9D1D9',
    muted: '#8B949E',
    line: '#30363D',
    chipBg: '#1F2428',
    pageBg: '#0D1117',
    blockBg: '#161B22',
    accent: '#39C5CF',
    bodySize: 15,
    lineHeight: 1.8,
    letterSpacing: 0.3,
    maxWidth: 677,
    underlineCss: 'border-bottom:2px solid #238636;font-weight:600;',
  },
  'zen-whitespace': {
    nameZh: '留白禅意',
    nameEn: 'Zen whitespace',
    primary: '#4A5D52',
    title: '#2F3E36',
    body: '#4B5563',
    muted: '#9AA5A0',
    line: '#B5C8BC',
    chipBg: '#EEF3F0',
    pageBg: '#FCFCFA',
    blockBg: '#F3F6F4',
    accent: '#4A5D52',
    bodySize: 16,
    lineHeight: 2.0,
    letterSpacing: 0.5,
    maxWidth: 677,
    underlineCss: 'border-bottom:1.5px solid #B5C8BC;font-weight:500;',
  },
}

interface ThemeTokens {
  readonly primary: string
  readonly title: string
  readonly body: string
  readonly muted: string
  readonly line: string
  readonly chipBg: string
  readonly pageBg: string
  readonly blockBg: string
  readonly accent: string
  readonly bodySize: string
  readonly lineHeight: string
  readonly letterSpacing: string
  readonly maxWidth: string
  readonly underlineCss: string
}

function isStyleId(value: string): value is StyleId {
  return (STYLE_IDS as readonly string[]).includes(value)
}

function isThemeId(value: string): value is ThemeId {
  return (THEME_IDS as readonly string[]).includes(value)
}

function normalizeStyle(value: unknown): StyleId {
  const raw = (typeof value === 'string' ? value : '').trim().toLowerCase().replace(/_/g, '-')
  return isStyleId(raw) ? raw : DEFAULT_STYLE
}

function normalizeTheme(value: unknown): ThemeId {
  const raw = (typeof value === 'string' ? value : '').trim().toLowerCase().replace(/_/g, '-')
  return isThemeId(raw) ? raw : DEFAULT_THEME
}

function tokensOf(theme: GzhTheme): ThemeTokens {
  return {
    primary: theme.primary,
    title: theme.title,
    body: theme.body,
    muted: theme.muted,
    line: theme.line,
    chipBg: theme.chipBg,
    pageBg: theme.pageBg,
    blockBg: theme.blockBg,
    accent: theme.accent,
    bodySize: `${theme.bodySize}px`,
    lineHeight: String(theme.lineHeight),
    letterSpacing: `${theme.letterSpacing}px`,
    maxWidth: `${theme.maxWidth}px`,
    underlineCss: theme.underlineCss,
  }
}

function clampMaterial(value: unknown): string {
  const raw = text(value)
  return raw.length <= MAX_MATERIAL_CHARS ? raw : raw.slice(0, MAX_MATERIAL_CHARS)
}

/**
 * Build the single writing instruction for one article.
 * The Markdown contract in {@link COMMON_RULES} is the parser contract.
 * @param input - topic, material, style band, word budget and reader constraints.
 * @returns the prompt sent as the user message.
 */
export function buildWritePrompt(input: {
  topic: string
  material: string
  style: StyleId
  targetWords: number
  audience: string
  tone: string
}): string {
  const style = STYLES[input.style]
  const lines: string[] = [
    '你是一名资深公众号主笔。请按要求写一篇文章，只输出 Markdown 正文。',
    '',
    `【写作风格】${style.nameZh}（${style.nameEn}）：${style.desc}`,
    ...style.hints.map(hint => `- ${hint}`),
    '',
    '【通用规则】',
    ...COMMON_RULES.map(rule => `- ${rule}`),
  ]
  if (input.topic) lines.push('', `【主题】${input.topic}`)
  if (input.audience) lines.push(`【目标读者】${input.audience}`)
  if (input.tone) lines.push(`【语气】${input.tone}`)
  lines.push(`【篇幅】正文约 ${input.targetWords} 字，误差不超过两成。`)
  if (input.material) {
    lines.push('', '【素材】（只能在这份资料范围内取材改写，不得编造其中没有的事实）', input.material)
  } else if (input.topic) {
    lines.push(
      '',
      '【素材】未提供参考素材，可基于常识与公开通识展开，但观点要标明是判断，不要虚构具体数据或来源。',
    )
  }
  lines.push('', '现在直接输出 Markdown 文章，第一行为 `# 标题`，不要额外解释。')
  return lines.join('\n')
}

const FENCE_RX = /^\s*```(?:markdown|md|text)?\s*\n([\s\S]*)\n```\s*$/

/**
 * Strip a whole-document code fence, trailing spaces and 3+ blank runs from a delivery.
 * @param raw - model output.
 * @returns the normalized Markdown body.
 */
export function normalizeMarkdown(raw: string): string {
  let body = (raw || '').trim()
  const fence = FENCE_RX.exec(body)
  const inner = fence?.[1]
  if (inner !== undefined) body = inner.trim()
  return body.replace(/\n{3,}/g, '\n\n').trim()
}

function assertStructure(markdown: string): void {
  if (!/^#{1,6}\s+\S/m.test(markdown)) throw new Error('模型未产出可排版的 Markdown 结构（缺标题）')
  if (!/^##\s+\S/m.test(markdown)) throw new Error('模型未产出可排版的 Markdown 结构（缺章节标题）')
}

interface HeadingBlock {
  readonly type: 'heading'
  readonly level: number
  readonly text: string
}

interface TextBlock {
  readonly type: 'para' | 'quote' | 'code'
  readonly text: string
}

interface ListBlock {
  readonly type: 'ul' | 'ol'
  readonly items: readonly string[]
}

interface TableBlock {
  readonly type: 'table'
  readonly header: readonly string[]
  readonly rows: readonly (readonly string[])[]
}

interface ImageBlock {
  readonly type: 'image'
  readonly alt: string
  readonly url: string
}

interface RuleBlock {
  readonly type: 'rule'
}

type Block = HeadingBlock | TextBlock | ListBlock | TableBlock | ImageBlock | RuleBlock

function assertNever(value: never): never {
  throw new Error(`未处理的 Markdown 块：${String(value)}`)
}

function isRule(line: string): boolean {
  return /^(?:-{3,}|\*{3,}|_{3,})$/.test(line.trim())
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.includes('|') && /^\|?[\s:|-]+\|?$/.test(trimmed) && trimmed.includes('-')
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|+/, '')
    .replace(/\|+$/, '')
    .split('|')
    .map(cell => cell.trim())
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    const stripped = line.trim()
    if (!stripped) {
      index += 1
      continue
    }
    const fence = /^```(\w*)\s*$/.exec(stripped)
    if (fence !== null) {
      index += 1
      const buffer: string[] = []
      while (index < lines.length && !(lines[index] ?? '').trim().startsWith('```')) {
        buffer.push(lines[index] ?? '')
        index += 1
      }
      index += 1
      blocks.push({ type: 'code', text: buffer.join('\n') })
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading !== null) {
      blocks.push({ type: 'heading', level: (heading[1] ?? '').length, text: (heading[2] ?? '').trim() })
      index += 1
      continue
    }
    if (isRule(line)) {
      blocks.push({ type: 'rule' })
      index += 1
      continue
    }
    if (stripped.startsWith('>')) {
      const buffer: string[] = []
      while (index < lines.length && (lines[index] ?? '').trim().startsWith('>')) {
        buffer.push((lines[index] ?? '').trim().replace(/^>+/, '').trim())
        index += 1
      }
      blocks.push({ type: 'quote', text: buffer.filter(part => part.length > 0).join(' ') })
      continue
    }
    if (line.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1] ?? '')) {
      const header = splitRow(line)
      index += 2
      const rows: string[][] = []
      while (index < lines.length && (lines[index] ?? '').includes('|') && (lines[index] ?? '').trim()) {
        rows.push(splitRow(lines[index] ?? ''))
        index += 1
      }
      blocks.push({ type: 'table', header, rows })
      continue
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index] ?? '')) {
        items.push((lines[index] ?? '').replace(/^\s*[-*+]\s+/, '').trim())
        index += 1
      }
      blocks.push({ type: 'ul', items })
      continue
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index] ?? '')) {
        items.push((lines[index] ?? '').replace(/^\s*\d+[.)]\s+/, '').trim())
        index += 1
      }
      blocks.push({ type: 'ol', items })
      continue
    }
    const image = /^!\[([^\]]*)\]\(([^)\s]+)[^)]*\)$/.exec(stripped)
    if (image !== null) {
      blocks.push({ type: 'image', alt: (image[1] ?? '').trim(), url: (image[2] ?? '').trim() })
      index += 1
      continue
    }
    const buffer: string[] = [stripped]
    index += 1
    while (index < lines.length) {
      const raw = lines[index] ?? ''
      const next = raw.trim()
      if (
        !next
        || next.startsWith('#')
        || next.startsWith('>')
        || next.startsWith('```')
        || /^\s*[-*+]\s+/.test(raw)
        || /^\s*\d+[.)]\s+/.test(raw)
        || isRule(raw)
      ) break
      buffer.push(next)
      index += 1
    }
    blocks.push({ type: 'para', text: buffer.join(' ') })
  }
  return blocks
}

/** Keep one leading title, demote repeats, and clamp skipped heading levels. */
function normalizeHeadings(blocks: readonly Block[]): { blocks: Block[]; warnings: string[] } {
  const out: Block[] = []
  const warnings: string[] = []
  let previousLevel = 0
  let titleSeen = false
  let demoted = 0
  let clamped = 0
  for (const block of blocks) {
    if (block.type !== 'heading') {
      out.push(block)
      continue
    }
    if (previousLevel === 0 && !titleSeen) {
      if (block.level === 1) titleSeen = true
      const level = Math.min(block.level, 2)
      if (level !== block.level) clamped += 1
      out.push({ ...block, level })
      previousLevel = level
      continue
    }
    let level = block.level
    if (level === 1) {
      demoted += 1
      level = 2
    }
    if (level > previousLevel + 1) {
      clamped += 1
      level = previousLevel + 1
    }
    out.push({ ...block, level })
    previousLevel = level
  }
  if (demoted > 0) warnings.push(`重复的一级标题已降为二级标题（${demoted} 处），文章标题只保留第一个。`)
  if (clamped > 0) warnings.push(`跳级的标题已收敛（${clamped} 处），Markdown 标题层级改为逐级递进。`)
  return { blocks: out, warnings }
}

/** Deterministic heading audit; the renderer relies on levels being consecutive. */
function checkHeadingLevels(blocks: readonly Block[]): string[] {
  const errors: string[] = []
  let previous = 0
  let titles = 0
  let sections = 0
  for (const block of blocks) {
    if (block.type !== 'heading') continue
    if (block.level === 1) titles += 1
    if (block.level === 2) sections += 1
    if (previous > 0 && block.level > previous + 1) {
      errors.push(`标题层级跳级：${previous} 级后直接出现 ${block.level} 级「${block.text}」`)
    }
    previous = block.level
  }
  if (titles > 1) errors.push(`一级标题出现 ${titles} 次，正文只能有一个文章标题`)
  if (sections === 0) errors.push('正文没有二级章节标题，无法按章节排版')
  return errors
}

function inferTitle(blocks: readonly Block[], fallback: string): string {
  for (const block of blocks) {
    if (block.type === 'heading' && block.level === 1) return block.text
  }
  for (const block of blocks) {
    if (block.type === 'heading') return block.text
  }
  return fallback
}

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Wrap one text run in `<span leaf="">`; the wrapper is what keeps inline styles after paste. */
function leaf(value: string): string {
  const escaped = esc(value)
  return escaped ? `<span leaf="">${escaped}</span>` : ''
}

function codeSpan(value: string, tk: ThemeTokens): string {
  return `<span style="background:${tk.chipBg};color:${tk.title};padding:2px 6px;border-radius:4px;font-family:'SF Mono',Consolas,Monaco,monospace;font-size:14px;">${leaf(value)}</span>`
}

function highlightSpan(value: string, tk: ThemeTokens): string {
  return `<span style="background:${tk.chipBg};color:${tk.title};padding:2px 7px;border-radius:3px;font-weight:700;font-size:14px;">${leaf(value)}</span>`
}

function underlineSpan(value: string, tk: ThemeTokens): string {
  return `<span style="${tk.underlineCss}">${leaf(value)}</span>`
}

function strikeSpan(value: string, tk: ThemeTokens): string {
  return `<span style="text-decoration:line-through;color:${tk.muted};">${leaf(value)}</span>`
}

function boldSpan(value: string, tk: ThemeTokens): string {
  return `<strong style="color:${tk.title};font-weight:700;">${leaf(value)}</strong>`
}

const PLACEHOLDER_RX = /\u0000(\d+)\u0000/g

/**
 * Render inline Markdown to HTML while every plain text run stays inside a leaf span.
 * Stashed fragments are restored afterwards, so nested markers still resolve.
 */
function renderInline(source: string, tk: ThemeTokens): string {
  const recorded: string[] = []
  let text = source
  const stash = (html: string): string => {
    recorded.push(html)
    return `\u0000${recorded.length - 1}\u0000`
  }
  const pass = (pattern: RegExp, render: (match: RegExpExecArray) => string): void => {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
    const rx = new RegExp(pattern.source, flags)
    let out = ''
    let cursor = 0
    let match = rx.exec(text)
    while (match !== null) {
      out += text.slice(cursor, match.index) + stash(render(match))
      cursor = match.index + match[0].length
      if (match[0].length === 0) {
        cursor += 1
        rx.lastIndex = cursor
      }
      match = rx.exec(text)
    }
    text = out + text.slice(cursor)
  }
  pass(/`([^`]+)`/, match => codeSpan(match[1] ?? '', tk))
  pass(/==(.+?)==/, match => highlightSpan(match[1] ?? '', tk))
  pass(/\+\+(.+?)\+\+|<u>(.+?)<\/u>/, match => underlineSpan(match[1] ?? match[2] ?? '', tk))
  pass(/~~(.+?)~~/, match => strikeSpan(match[1] ?? '', tk))
  pass(/\*\*(.+?)\*\*/, match => boldSpan(match[1] ?? '', tk))
  pass(/!?\[([^\]]*)\]\([^)]*\)/, match => underlineSpan(match[1] ?? '', tk))

  const parts: string[] = []
  const restore = (html: string): string => {
    let current = html
    for (let round = 0; round < 4 && current.includes('\u0000'); round += 1) {
      const rx = new RegExp(PLACEHOLDER_RX.source, 'g')
      let out = ''
      let cursor = 0
      let match = rx.exec(current)
      while (match !== null) {
        out += current.slice(cursor, match.index) + (recorded[Number(match[1])] ?? '')
        cursor = match.index + match[0].length
        match = rx.exec(current)
      }
      current = out + current.slice(cursor)
    }
    return current
  }
  const rx = new RegExp(PLACEHOLDER_RX.source, 'g')
  let cursor = 0
  let match = rx.exec(text)
  while (match !== null) {
    const plain = text.slice(cursor, match.index)
    if (plain) parts.push(leaf(plain))
    const rendered = recorded[Number(match[1])]
    if (rendered !== undefined) parts.push(restore(rendered))
    cursor = match.index + match[0].length
    match = rx.exec(text)
  }
  const tail = text.slice(cursor)
  if (tail) parts.push(leaf(tail))
  return parts.join('')
}

function paragraph(value: string, tk: ThemeTokens, margin = '0 10px 22px'): string {
  return `<p style="margin:${margin};font-size:${tk.bodySize};line-height:${tk.lineHeight};text-align:justify;color:${tk.body};letter-spacing:${tk.letterSpacing};">${renderInline(value, tk)}</p>`
}

function subheading(value: string, tk: ThemeTokens): string {
  return `<p style="font-size:16px;font-weight:800;color:${tk.title};margin:28px 10px 14px;padding-left:12px;border-left:3px solid ${tk.primary};line-height:1.4;">${leaf(value)}</p>`
}

function sectionHeading(index: number, value: string, tk: ThemeTokens, first: boolean): string {
  const marginTop = first ? '8px' : '56px'
  const number = String(index).padStart(2, '0')
  return `<section style="margin-top:${marginTop};margin-bottom:28px;padding:0 10px;">`
    + `<section style="padding-bottom:16px;border-bottom:1px solid ${tk.line};">`
    + `<p style="font-size:44px;font-weight:900;color:${tk.line};margin:0;line-height:1;letter-spacing:-2px;">${leaf(number)}</p>`
    + `<h3 style="font-size:20px;font-weight:800;color:${tk.title};margin:8px 0 0;line-height:1.4;">${leaf(value)}</h3>`
    + '</section></section>'
}

function divider(tk: ThemeTokens): string {
  return `<section style="padding:0 10px;"><section style="height:1px;background:${tk.line};margin:8px 0;"><span leaf=""><br></span></section></section>`
}

function quoteBlock(value: string, tk: ThemeTokens): string {
  return `<section style="border-left:3px solid ${tk.primary};background:${tk.blockBg};padding:14px 18px;margin:0 10px 24px;">`
    + `<p style="font-size:${tk.bodySize};color:${tk.title};margin:0;line-height:${tk.lineHeight};font-weight:600;">${renderInline(value, tk)}</p>`
    + '</section>'
}

function codeBlock(value: string, tk: ThemeTokens): string {
  return `<section style="background:${tk.blockBg};border-left:3px solid ${tk.primary};padding:14px 16px;margin:0 10px 24px;border-radius:4px;">`
    + `<p style="margin:0;font-family:'SF Mono',Menlo,Consolas,monospace;font-size:13px;line-height:1.7;color:${tk.body};white-space:pre;word-break:break-all;overflow-x:auto;"><span leaf="">${esc(value)}</span></p>`
    + '</section>'
}

function bulletList(items: readonly string[], tk: ThemeTokens): string {
  const rows = items.map(item => '<section style="display:flex;align-items:flex-start;margin-bottom:10px;">'
    + `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${tk.primary};margin:10px 12px 0 0;flex-shrink:0;"><span leaf=""><br></span></span>`
    + `<p style="font-size:${tk.bodySize};color:${tk.body};margin:0;line-height:${tk.lineHeight};flex:1;text-align:justify;">${renderInline(item, tk)}</p>`
    + '</section>')
  return `<section style="padding:0 10px;margin-bottom:24px;">${rows.join('')}</section>`
}

function orderedList(items: readonly string[], tk: ThemeTokens): string {
  const rows = items.map((item, index) => '<section style="display:flex;align-items:flex-start;margin-bottom:12px;">'
    + `<span style="display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;background:${tk.primary};color:#fff;font-size:12px;font-weight:700;border-radius:50%;flex-shrink:0;margin:3px 12px 0 0;">${leaf(String(index + 1))}</span>`
    + `<p style="font-size:${tk.bodySize};color:${tk.body};margin:0;line-height:${tk.lineHeight};flex:1;text-align:justify;">${renderInline(item, tk)}</p>`
    + '</section>')
  return `<section style="padding:0 10px;margin-bottom:24px;">${rows.join('')}</section>`
}

function tableBlock(header: readonly string[], rows: readonly (readonly string[])[], tk: ThemeTokens): string {
  const head = header.map(cell => '<th style="background:' + tk.primary + ';color:#fff;font-weight:700;padding:8px 12px;text-align:left;border:1px solid ' + tk.line + ';">' + leaf(cell) + '</th>').join('')
  const body = rows.map((row, rowIndex) => {
    const background = rowIndex % 2 === 0 ? 'transparent' : tk.blockBg
    const cells = row.map(cell => '<td style="padding:8px 12px;border:1px solid ' + tk.line + ';color:' + tk.body + ';background:' + background + ';">' + leaf(cell) + '</td>').join('')
    return `<tr>${cells}</tr>`
  }).join('')
  return '<section style="margin:0 10px 24px;overflow-x:auto;">'
    + '<table style="width:100%;border-collapse:collapse;font-size:14px;">'
    + `<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
    + '</section>'
}

function imageBlock(url: string, alt: string, tk: ThemeTokens): string {
  const safeUrl = esc(url).replace(/"/g, '&quot;')
  const frame = '<section style="border:1px solid ' + tk.line + ';padding:4px;margin:0 10px 12px;">'
    + '<section style="margin:0;overflow:hidden;"><span leaf="">'
    + `<img src="${safeUrl}" style="max-width:100%;height:auto;display:block;margin:0 auto;">`
    + '</span></section></section>'
  if (!alt) return frame
  return frame + `<p style="font-size:12px;color:${tk.muted};text-align:center;margin:8px 10px 24px;">${leaf(`— ${alt}`)}</p>`
}

function introCard(quote: string, author: string, tk: ThemeTokens): string {
  const authorLine = author
    ? `<p style="text-align:right;font-size:12px;color:${tk.muted};margin:16px 0 0;">${leaf(`—— ${author}`)}</p>`
    : ''
  return '<section style="margin:10px 10px 40px;padding:28px 22px;border-top:1px solid ' + tk.line + ';border-bottom:1px solid ' + tk.line + ';">'
    + `<p style="font-size:11px;color:${tk.muted};margin:0 0 14px;letter-spacing:2px;">${leaf('QUOTE')}</p>`
    + `<p style="font-size:18px;font-weight:700;color:${tk.title};margin:0;line-height:1.7;">${renderInline(quote, tk)}</p>`
    + authorLine
    + '</section>'
}

function guideCard(points: readonly string[], tk: ThemeTokens): string {
  const cards = points.slice(0, 3).map((point, index) => {
    const marginRight = index < Math.min(3, points.length) - 1 ? '8px' : '0'
    return '<section style="flex:1;background:' + tk.blockBg + ';border-top:1px solid ' + tk.line + ';padding:16px 12px;margin-right:' + marginRight + ';">'
      + `<p style="font-size:11px;color:${tk.muted};margin:0 0 8px;">${leaf(String(index + 1).padStart(2, '0'))}</p>`
      + `<p style="font-size:13px;font-weight:700;color:${tk.title};margin:0;line-height:1.5;">${leaf(point)}</p>`
      + '</section>'
  })
  return `<section style="padding:0 10px 36px;"><p style="font-size:11px;color:${tk.muted};margin:0 0 14px;letter-spacing:2px;">${leaf('本文看点')}</p>`
    + '<section style="display:flex;justify-content:space-between;">'
    + cards.join('')
    + '</section></section>'
}

function endMark(tk: ThemeTokens): string {
  return '<section style="padding:0 10px;"><section style="text-align:center;margin:8px 0 24px;">'
    + '<section style="display:flex;align-items:center;justify-content:center;">'
    + `<span style="height:1px;width:48px;background:${tk.line};margin-right:16px;"><span leaf=""><br></span></span>`
    + `<span style="font-size:10px;color:${tk.muted};letter-spacing:4px;">${leaf('END')}</span>`
    + `<span style="height:1px;width:48px;background:${tk.line};margin-left:16px;"><span leaf=""><br></span></span>`
    + '</section></section></section>'
}

/**
 * Lay parsed Markdown out as platform-compliant inline-style HTML.
 * @param blocks - heading-normalized blocks from {@link parseBlocks}.
 * @param options - theme plus the optional opening quote card.
 * @returns the full article fragment, ready to paste into the editor.
 */
export function renderArticle(blocks: readonly Block[], options: { theme: ThemeId; introQuote: string; author: string }): string {
  const tk = tokensOf(THEMES[options.theme])
  const chapters: string[] = []
  for (const block of blocks) if (block.type === 'heading' && block.level === 2) chapters.push(block.text)
  const guideReady = chapters.length >= 3

  const out: string[] = []
  if (options.introQuote) out.push(introCard(options.introQuote, options.author, tk))

  let chapter = 0
  let guideEmitted = false
  for (const block of blocks) {
    if (block.type === 'heading' && block.level === 1) continue
    if (block.type === 'heading' && block.level === 2) {
      chapter += 1
      if (!guideEmitted && guideReady) {
        out.push(guideCard(chapters, tk))
        guideEmitted = true
      }
      if (chapter > 1) out.push(divider(tk))
      out.push(sectionHeading(chapter, block.text, tk, chapter === 1))
      continue
    }
    switch (block.type) {
      case 'heading':
        out.push(subheading(block.text, tk))
        break
      case 'para':
        out.push(paragraph(block.text, tk))
        break
      case 'quote':
        out.push(quoteBlock(block.text, tk))
        break
      case 'code':
        out.push(codeBlock(block.text, tk))
        break
      case 'ul':
        out.push(bulletList(block.items, tk))
        break
      case 'ol':
        out.push(orderedList(block.items, tk))
        break
      case 'table':
        out.push(tableBlock(block.header, block.rows, tk))
        break
      case 'image':
        out.push(imageBlock(block.url, block.alt, tk))
        break
      case 'rule':
        out.push(divider(tk))
        break
      default:
        assertNever(block)
    }
  }
  if (guideReady && !guideEmitted) out.splice(options.introQuote ? 1 : 0, 0, guideCard(chapters, tk))
  out.push(endMark(tk))

  return `<section style="max-width:${tk.maxWidth};margin:0 auto;background:${tk.pageBg};color:${tk.body};line-height:${tk.lineHeight};letter-spacing:${tk.letterSpacing};overflow-x:hidden;">`
    + out.join('')
    + '</section>'
}

const FORBIDDEN_HTML: ReadonlyArray<readonly [RegExp, string]> = [
  [/<style[\s>]/i, '<style> 标签会被过滤，样式必须内联'],
  [/<script[\s>]/i, '<script> 标签会被过滤'],
  [/<\/?div[\s>]/i, '<div> 会被改写，请用 <section>'],
  [/<link[\s>]/i, '外部 <link>（CSS/字体）会被过滤'],
  [/\sclass\s*=/i, 'class 属性会被剥离，请用内联 style'],
  [/\sid\s*=/i, 'id 属性会被剥离'],
  [/\son[a-z]+\s*=/i, 'on* 事件属性会被过滤'],
  [/javascript\s*:/i, 'javascript: 链接会被过滤'],
  [/position\s*:\s*(?:fixed|absolute|sticky)/i, 'position fixed/absolute/sticky 不被支持'],
  [/\bfloat\s*:/i, 'float 不被支持'],
  [/@media/i, '@media 媒体查询不被支持'],
  [/@keyframes/i, '@keyframes 动画不被支持'],
  [/@import/i, '@import 不被支持'],
  [/display\s*:\s*grid/i, 'display:grid 不被支持，请用 flex'],
  [/var\s*\(\s*--/i, 'CSS 变量 var(--x) 不被支持，请写死值'],
  [/url\s*\(\s*['"]?https?:\/\/[^)]*\.(?:woff2?|ttf|otf|eot)/i, '外部字体不被支持'],
]

const VOID_TAGS: ReadonlySet<string> = new Set(['br', 'img', 'hr', 'meta', 'input', 'source'])
const SKIP_TAGS: ReadonlySet<string> = new Set(['head', 'title', 'style', 'script'])
const CODE_STYLE_RX = /monospace|white-space\s*:\s*pre|courier|consolas|sf mono/i
const CJK_RX = /[\u4e00-\u9fff\u3400-\u4dbf]/
const HALF_PUNCT_RX = /[\u4e00-\u9fff\u3400-\u4dbf][,;!?]/
const TAG_RX = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g
const LEAF_ATTR_RX = /(?:^|\s)leaf(?:\s|=|$)/

interface LeafScan {
  readonly spanLeafCount: number
  readonly unwrapped: ReadonlyArray<{ text: string; parent: string }>
  readonly halfPunct: readonly string[]
}

interface ScanElement {
  readonly tag: string
  readonly leaf: boolean
  readonly code: boolean
}

function snippet(value: string): string {
  return value.length > 24 ? `${value.slice(0, 24)}…` : value
}

/** Walk the fragment and report text that escaped `<span leaf>` or kept half-width punctuation. */
function scanLeaves(html: string): LeafScan {
  const stack: ScanElement[] = []
  const unwrapped: Array<{ text: string; parent: string }> = []
  const halfPunct: string[] = []
  let leafDepth = 0
  let codeDepth = 0
  let spanLeafCount = 0
  const inspect = (raw: string): void => {
    const cleaned = raw.replace(/&[a-zA-Z#0-9]+;/g, ' ').trim()
    if (!cleaned || !CJK_RX.test(cleaned)) return
    if (stack.some(entry => SKIP_TAGS.has(entry.tag))) return
    if (leafDepth === 0) {
      unwrapped.push({ text: snippet(cleaned), parent: stack[stack.length - 1]?.tag ?? '(root)' })
    }
    if (codeDepth === 0 && (HALF_PUNCT_RX.test(cleaned) || /["']/.test(cleaned))) halfPunct.push(snippet(cleaned))
  }

  const rx = new RegExp(TAG_RX.source, 'g')
  let cursor = 0
  let match = rx.exec(html)
  while (match !== null) {
    inspect(html.slice(cursor, match.index))
    cursor = match.index + match[0].length
    if (!match[0].startsWith('<!--')) {
      const tag = (match[2] ?? '').toLowerCase()
      const attrs = match[3] ?? ''
      if (match[1] === '/') {
        for (let index = stack.length - 1; index >= 0; index -= 1) {
          if (stack[index]?.tag !== tag) continue
          for (const dropped of stack.slice(index)) {
            if (dropped.leaf) leafDepth -= 1
            if (dropped.code) codeDepth -= 1
          }
          stack.length = index
          break
        }
      } else {
        const isLeaf = tag === 'span' && LEAF_ATTR_RX.test(attrs)
        const isCode = CODE_STYLE_RX.test(attrs)
        if (isLeaf) {
          leafDepth += 1
          spanLeafCount += 1
        }
        if (isCode) codeDepth += 1
        if (attrs.trimEnd().endsWith('/') || VOID_TAGS.has(tag)) {
          if (isLeaf) leafDepth -= 1
          if (isCode) codeDepth -= 1
        } else {
          stack.push({ tag, leaf: isLeaf, code: isCode })
        }
      }
    }
    match = rx.exec(html)
  }
  inspect(html.slice(cursor))
  return { spanLeafCount, unwrapped, halfPunct }
}

function countMatches(html: string, pattern: RegExp): number {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
  const rx = new RegExp(pattern.source, flags)
  let hits = 0
  let match = rx.exec(html)
  while (match !== null) {
    hits += 1
    if (match[0].length === 0) rx.lastIndex += 1
    match = rx.exec(html)
  }
  return hits
}

interface ArticleValidation {
  readonly errors: readonly string[]
  readonly warnings: readonly string[]
  readonly spanLeafCount: number
}

/**
 * Deterministic gate: platform red lines, event attributes, leaf wrapping and heading levels.
 * @param html - rendered article fragment.
 * @param blocks - blocks the fragment was rendered from.
 * @returns errors (blocking), warnings (non-blocking) and the leaf span count.
 */
export function validateArticle(html: string, blocks: readonly Block[]): ArticleValidation {
  const errors: string[] = []
  const warnings: string[] = []
  for (const [pattern, message] of FORBIDDEN_HTML) {
    const hits = countMatches(html, pattern)
    if (hits > 0) errors.push(`${message}（命中 ${hits} 处）`)
  }
  errors.push(...checkHeadingLevels(blocks))

  const scan = scanLeaves(html)
  if (CJK_RX.test(html) && scan.spanLeafCount === 0) {
    errors.push('全文没有任何 <span leaf=""> 包裹——粘贴到公众号后样式会大面积丢失')
  } else if (scan.unwrapped.length > 0) {
    const sample = scan.unwrapped.slice(0, 5).map(item => `「${item.text}」(在 <${item.parent}> 内)`).join('；')
    warnings.push(`${scan.unwrapped.length} 处中文文本未被 <span leaf> 包裹，样式可能丢失。例：${sample}`)
  }
  if (scan.halfPunct.length > 0) {
    const sample = scan.halfPunct.slice(0, 5).map(item => `「${item}`).join('；')
    warnings.push(`${scan.halfPunct.length} 处正文疑似半角标点或英文引号，建议改中文全角（代码块内不计）。例：${sample}」`)
  }
  return { errors, warnings, spanLeafCount: scan.spanLeafCount }
}

/**
 * Run one Official Account article submission: one writing call, Markdown
 * normalization and structure gate, theme layout, compliance gate, then `.md`
 * and `.html` artifacts. Publishing to a draft box needs external credentials
 * and is intentionally not implemented here.
 * @param input - raw form values; unknown keys are ignored.
 * @param run - toolbox capability surface bound to the model gateway and asset storage.
 * @returns title, Markdown, saved artifact paths, chosen style/theme and warnings.
 */
export async function runArticleVideo(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const topic = text(input.topic)
  const material = clampMaterial(input.material)
  if (!topic && !material) throw new Error('请至少填写「主题」或「素材」')
  const style = normalizeStyle(input.style)
  const theme = normalizeTheme(input.theme)
  const targetWords = count(input.target_words, DEFAULT_WORDS, MIN_WORDS, MAX_WORDS)
  const audience = text(input.audience)
  const tone = text(input.tone)
  const introQuote = text(input.intro_quote)
  const author = text(input.author)
  const model = text(input.model_text)

  run.progress(1, 4, '撰写文章')
  const prompt = buildWritePrompt({ topic, material, style, targetWords, audience, tone })
  const raw = await run.text({
    system: '你是资深公众号主笔。严格按用户指令里的 Markdown 契约输出，第一行是文章标题。',
    user: prompt,
    ...(model ? { model } : {}),
  })

  run.progress(2, 4, '规整 Markdown 与结构校验')
  const markdown = normalizeMarkdown(raw)
  assertStructure(markdown)
  const normalized = normalizeHeadings(parseBlocks(markdown))
  const title = inferTitle(normalized.blocks, topic || '未命名文章')

  run.progress(3, 4, '排版与合规校验')
  const html = renderArticle(normalized.blocks, { theme, introQuote, author })
  const validation = validateArticle(html, normalized.blocks)
  if (validation.errors.length > 0) {
    throw new Error(`排版产物存在 ${validation.errors.length} 处公众号红线违规：${validation.errors.join('；')}`)
  }
  const warnings = [...normalized.warnings, ...validation.warnings]
  if (warnings.length > 0) run.log(warnings.join('；'))

  run.progress(4, 4, '保存产物')
  const stamp = Date.now()
  const mdFile = await run.save(`article-${stamp}.md`, Buffer.from(markdown, 'utf8'))
  const htmlFile = await run.save(`article-${stamp}.html`, Buffer.from(html, 'utf8'))
  return {
    title,
    markdown,
    html_url: htmlFile.url,
    html_relative: htmlFile.relative,
    md_relative: mdFile.relative,
    style,
    theme,
    warnings,
  }
}

const STYLE_LABELS: Readonly<Record<StyleId, { zh: string; en: string }>> = {
  viewpoint: { zh: '观点深度', en: 'Deep viewpoint' },
  tutorial: { zh: '教程清单', en: 'Tutorial list' },
  emotional: { zh: '情绪共鸣', en: 'Emotional' },
  data: { zh: '数据复盘', en: 'Data review' },
  story: { zh: '叙事特稿', en: 'Narrative' },
  rational: { zh: '理性干货', en: 'Rational explainer' },
}

const THEME_LABELS: Readonly<Record<ThemeId, { zh: string; en: string }>> = {
  'moyu-green': { zh: '摸鱼绿', en: 'Moyu green' },
  'graphite-minimal': { zh: '石墨极简', en: 'Graphite minimal' },
  'red-white': { zh: '红白深度', en: 'Red and white' },
  'amber-orange': { zh: '琥珀暖阳', en: 'Amber warm' },
  'terminal-geek': { zh: '终端极客', en: 'Terminal geek' },
  'zen-whitespace': { zh: '留白禅意', en: 'Zen whitespace' },
}

const fields: readonly ToolField[] = [
  {
    key: 'topic',
    type: 'text',
    label: { zh: '主题', en: 'Topic' },
    placeholder: { zh: '如：小团队为什么越来越需要自动化', en: 'e.g. why small teams need automation' },
    hint: { zh: '与素材至少填一项。', en: 'Fill this or the material.' },
  },
  {
    key: 'material',
    type: 'textarea',
    label: { zh: '素材', en: 'Material' },
    hint: { zh: '参考资料、访谈记录或初稿；0–12000 字，超出部分截断。', en: 'Reference notes, transcript or draft; up to 12,000 characters.' },
  },
  {
    key: 'style',
    type: 'select',
    label: { zh: '写作风格', en: 'Writing style' },
    defaultValue: DEFAULT_STYLE,
    options: STYLE_IDS.map(value => ({ value, label: STYLE_LABELS[value] })),
  },
  {
    key: 'theme',
    type: 'select',
    label: { zh: '排版主题', en: 'Layout theme' },
    defaultValue: DEFAULT_THEME,
    options: THEME_IDS.map(value => ({ value, label: THEME_LABELS[value] })),
  },
  {
    key: 'target_words',
    type: 'number',
    label: { zh: '目标字数', en: 'Target words' },
    hint: { zh: '300–6000 字，默认 1500。', en: '300–6000 characters; default 1500.' },
    min: MIN_WORDS,
    max: MAX_WORDS,
    step: 100,
    defaultValue: DEFAULT_WORDS,
  },
  {
    key: 'audience',
    type: 'text',
    label: { zh: '目标读者', en: 'Audience' },
    placeholder: { zh: '如：刚接手团队管理的中层', en: 'e.g. new team leads' },
  },
  {
    key: 'tone',
    type: 'text',
    label: { zh: '语气', en: 'Tone' },
    placeholder: { zh: '如：克制、直接、不煽情', en: 'e.g. calm, direct, no hype' },
  },
  {
    key: 'intro_quote',
    type: 'text',
    label: { zh: '开篇引用', en: 'Opening quote' },
    placeholder: { zh: '放在文章最前的一段引言，可留空', en: 'Optional quote card placed before the article' },
  },
  {
    key: 'author',
    type: 'text',
    label: { zh: '作者', en: 'Author' },
    placeholder: { zh: '署名，显示在开篇引用下方', en: 'Signature under the opening quote' },
  },
  {
    key: 'model_text',
    type: 'model',
    modelKind: 'text',
    label: { zh: '文本模型', en: 'Text model' },
    hint: modelFieldHint(),
  },
]

/** Native executor for the Official Account article tool: Markdown draft, themed layout, saved artifacts. */
export const articleVideoExecutor: ToolExecutor = { fields, run: runArticleVideo }
