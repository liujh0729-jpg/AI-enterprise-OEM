/**
 * 小说创作工作流：把分章创作的规划、章节体检与大文件夹到 Word 块模型。
 *
 * 熔炼自番茄小说分章创作方法与 fiction-crafter 的故事圣经 / 卷规划 / 九维审查，
 * 全部为本机确定性规则，不引入任何外部服务；生成正文仍走 AWBotDSH 宿主模型网关。
 */

export interface NovelGene {
  emotion: string
  genre: string
  lead: string
  twist: string
  conflict: string
  targetWords: number
}

export interface NovelPlan {
  gene: NovelGene
  chapterWords: { min: number; max: number }
  chapters: number
  hookTypes: string[]
  openingIdeas: string[]
  styleAnchor: string
}

export interface NovelCheck {
  words: number
  inRange: boolean
  dialogueRatio: number
  paragraphs: number
  longestParagraph: number
  aiMarkers: Array<{ kind: string; detail: string }>
  gates: Array<{ id: number; label: string; ok: boolean; detail: string }>
  score: number
}

/** 故事圣经：跨章节保持一致的世界观、人物、地点与伏笔。 */
export interface StoryBible {
  title: string
  premise: string
  powerSystem: string[]
  characters: Array<{ name: string; role: string; status: string; notes: string }>
  locations: string[]
  plotPoints: string[]
  openThreads: string[]
  updatedAt: string
}

/** 章节规划表的一行。 */
export interface ChapterPlanRow {
  chapter: number
  task: string
  payoff: string
  keyScene: string
  emotion: string
  status: '待写' | '进行中' | '完成'
}

export interface VolumePlan {
  volume: number
  title: string
  range: [number, number]
  goal: string
  rows: ChapterPlanRow[]
  climax: { mid: string; final: string }
  risks: string[]
}

/** 九维审查的一项结果。 */
export interface ReviewDimension {
  id: number
  label: string
  ok: boolean
  detail: string
}

export interface ChapterReview {
  dimensions: ReviewDimension[]
  warnings: number
  rating: '优秀' | '良好' | '需调整' | '需重写'
}

/** 情绪标签：决定算法推荐，也影响 3 章情绪单元模板。 */
export const NOVEL_EMOTIONS = ['打脸爽文', '极致虐恋', '爆笑反套路', '悬疑惊悚', '治愈甜宠', '脑洞大开'] as const
/** 题材。 */
export const NOVEL_GENRES = ['悬疑推理', '现代言情', '古代言情', '奇幻玄幻', '科幻未来', '武侠仙侠', '历史架空', '都市现实'] as const
/** 十种结尾钩子：每章换一种，避免连续同型。 */
export const HOOK_TYPES = ['突然揭示', '反转打脸', '危机逼近', '情感爆点', '新谜团', '身份线索', '倒计时', '背叛信号', '目标达成又失去', '预告式悬念'] as const

/** 单章字数基线：默认（女频/双主角/群像）与男频。 */
const WORD_RANGE = { default: { min: 2200, max: 2500 }, male: { min: 2500, max: 3000 } }

/** 正文里的 AI 味禁词：网文里基本没有正当理由。 */
const BANNED = [
  '此外', '然而', '值得注意的是', '总而言之', '综上所述', '由此可见',
  '不禁', '不由得', '嘴角勾起', '勾起一抹', '眸中', '瞳孔骤缩',
  '空气仿佛凝固', '空气凝固', '五味杂陈', '思绪万千', '扑面而来',
  '时间仿佛静止', '眼中闪过一丝',
]
/** 合法但堆多了才像 AI 的词。 */
const OVERUSED = ['仿佛', '缓缓', '轻轻', '微微', '淡淡', '深深', '莫名', '似乎', '一丝', '一抹', '瞬间']
const OVERUSED_MIN = 3
const AI_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /不仅.{0,12}而且/, label: '「不仅…而且」句式' },
  { pattern: /不是.{0,12}而是/, label: '「不是…而是」句式' },
  { pattern: /与其说.{0,12}不如说/, label: '「与其说…不如说」句式' },
  { pattern: /在.{0,10}的同时/, label: '「在…的同时」句式' },
]

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g
const SENTENCE = /[。！？!?…]+/
const DIALOG = /[“”「」『』"]/
const FOUR_CHAR = /[\u4e00-\u9fff]{4}[，、][\u4e00-\u9fff]{4}[，、]/

function countCjk(text: string): number {
  return text.match(CJK)?.length ?? 0
}

/** 去掉标题、概要/备注小节和代码围栏，只留正文行。 */
export function novelBodyLines(markdown: string): string[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const meta = /概要|备注|说明|摘要|元数据/
  const out: string[] = []
  let section = ''
  let inFence = false
  for (const line of lines) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue }
    if (inFence) continue
    const heading = /^#{1,6}\s/.exec(line)
    if (heading) { section = line; continue }
    if (meta.test(section)) continue
    out.push(line)
  }
  return out
}

/**
 * 生成小说创作计划。
 * @param gene - 作品基因；缺省字段用合理默认值。
 * @returns 章节数、单章字数区间、钩子轮换与开篇建议。
 */
export function planNovel(gene: Partial<NovelGene>): NovelPlan {
  const targetWords = Math.max(20_000, Math.min(5_000_000, Math.floor(Number(gene.targetWords) || 150_000)))
  const male = /男主/.test(gene.lead ?? '')
  const chapterWords = male ? WORD_RANGE.male : WORD_RANGE.default
  const chapters = Math.max(1, Math.ceil(targetWords / chapterWords.max))
  const emotion = NOVEL_EMOTIONS.includes(gene.emotion as never) ? gene.emotion as string : NOVEL_EMOTIONS[0]
  const genre = NOVEL_GENRES.includes(gene.genre as never) ? gene.genre as string : NOVEL_GENRES[0]
  const twist = (gene.twist ?? '').trim() || '扮猪吃虎'
  const conflict = (gene.conflict ?? '').trim() || '查明真相'
  const openingIdeas = [
    `强冲突：开场就把主角逼进「${conflict}」的当场困境，第一段就有人受伤或失去东西。`,
    `强反差：读者以为他是弱者（${twist}），第一段结尾用一句台词或一个动作翻面。`,
    `强情绪：${emotion}的情绪峰值提前，先给最痛或最爽的一刻，再倒回半小时前。`,
  ]
  return {
    gene: {
      emotion, genre,
      lead: (gene.lead ?? '').trim() || '女主独角戏',
      twist, conflict, targetWords,
    },
    chapterWords,
    chapters,
    hookTypes: [...HOOK_TYPES],
    openingIdeas,
    styleAnchor: '写一段本书的典型段落（约 200 字，含一段对话和一段动作），确定节奏、用词与标点习惯后冻结；此后每章润色都以它为基准。',
  }
}

/**
 * 章节体检：字数、对话占比、长段落与 AI 味痕迹，并给出 12 项交付门槛里可机检的部分。
 * @param markdown - 章节 Markdown（可含「## 正文」小节）。
 * @param options.preset - male 使用男频字数区间。
 * @returns 统计、AI 痕迹与门槛结果。
 */
export function checkNovelChapter(markdown: string, options: { preset?: 'male' | 'female' } = {}): NovelCheck {
  const lines = novelBodyLines(markdown)
  const text = lines.join('\n')
  const words = countCjk(text)
  const range = options.preset === 'male' ? WORD_RANGE.male : WORD_RANGE.default
  const inRange = words >= range.min && words <= range.max
  const nonEmpty = lines.map(line => line.trim()).filter(Boolean)
  const dialogue = nonEmpty.filter(line => DIALOG.test(line)).length
  const dialogueRatio = nonEmpty.length ? Math.round(dialogue / nonEmpty.length * 100) / 100 : 0
  const paragraphLengths = nonEmpty.filter(line => !line.startsWith('#')).map(line => countCjk(line))
  const aiMarkers: Array<{ kind: string; detail: string }> = []
  for (const word of BANNED) {
    const matches = nonEmpty.filter(line => line.includes(word))
    if (matches.length) aiMarkers.push({ kind: '禁用词', detail: `「${word}」共 ${matches.length} 处` })
  }
  for (const word of OVERUSED) {
    const total = nonEmpty.reduce((sum, line) => sum + line.split(word).length - 1, 0)
    if (total >= OVERUSED_MIN) aiMarkers.push({ kind: '高频词', detail: `「${word}」出现 ${total} 次` })
  }
  for (const line of nonEmpty) {
    for (const item of AI_PATTERNS) {
      if (item.pattern.test(line)) aiMarkers.push({ kind: 'AI 句式', detail: `${item.label}：${line.slice(0, 18)}` })
    }
    for (const sentence of line.split(SENTENCE)) {
      if ((sentence.match(/的/g) ?? []).length >= 3) { aiMarkers.push({ kind: '的字密集', detail: sentence.slice(0, 20) }); break }
    }
    if (FOUR_CHAR.test(line)) aiMarkers.push({ kind: '四字格', detail: line.slice(0, 20) })
    if (countCjk(line) > 180) aiMarkers.push({ kind: '长段落', detail: `${countCjk(line)} 字，移动端文字墙` })
  }
  if (nonEmpty.length && dialogueRatio < 0.1) aiMarkers.push({ kind: '对话偏少', detail: `含对话的行占 ${Math.round(dialogueRatio * 100)}%` })
  const gates: NovelCheck['gates'] = [
    { id: 1, label: '字数在频道区间内', ok: inRange, detail: `${words} 字（${range.min}-${range.max}）` },
    { id: 3, label: '有核心事件（有章节概要）', ok: /##\s*本章概要|核心事件/.test(markdown), detail: '需要本章概要或核心事件说明' },
    { id: 9, label: '对话有区分度', ok: dialogueRatio >= 0.1, detail: `含对话行 ${Math.round(dialogueRatio * 100)}%` },
    { id: 10, label: '无明显 AI 味', ok: aiMarkers.length === 0, detail: aiMarkers.length ? `${aiMarkers.length} 类痕迹` : '通过' },
  ]
  const passed = gates.filter(gate => gate.ok).length
  return {
    words, inRange, dialogueRatio, paragraphs: paragraphLengths.length,
    longestParagraph: paragraphLengths.reduce((max, value) => Math.max(max, value), 0),
    aiMarkers, gates, score: Math.round(passed / gates.length * 100),
  }
}

function novelBlocks(markdown: string): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = []
  let table: string[][] = []
  const flushTable = (): void => {
    if (table.length) blocks.push({ type: 'table', rows: table })
    table = []
  }
  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd()
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      flushTable()
      blocks.push({ type: 'paragraph', style: `h${Math.min(6, heading[1]?.length ?? 1)}`, runs: [{ text: heading[2] ?? '' }] })
      continue
    }
    if (/^\s*\|/.test(line)) {
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())
      if (!cells.every(cell => /^:?-{3,}:?$/.test(cell))) table.push(cells)
      continue
    }
    flushTable()
    if (!line.trim()) continue
    const bullet = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (bullet) blocks.push({ type: 'paragraph', style: 'bullet', runs: [{ text: bullet[1] ?? '' }] })
    else if (line.startsWith('> ')) blocks.push({ type: 'paragraph', style: 'quote', runs: [{ text: line.slice(2) }] })
    else blocks.push({ type: 'paragraph', style: 'normal', runs: [{ text: line }] })
  }
  flushTable()
  return blocks
}

/**
 * 把小说 Markdown（大纲、人物档案或章节）转成 Word 块输入。
 * @param markdown - 小说文本。
 * @param title - 可选文档标题，写到最前面。
 * @returns 可直接交给 word 服务的块数组。
 */
export function novelToWordBlocks(markdown: string, title = ''): Array<Record<string, unknown>> {
  const blocks = novelBlocks(markdown)
  return title.trim() ? [{ type: 'paragraph', style: 'h1', runs: [{ text: title.trim() }] }, ...blocks] : blocks
}

/**
 * 章节创作提示词：把规划、上一章结尾与本章任务拼成给模型的指令。
 * @param plan - planNovel 的结果。
 * @param chapter - 本章序号（1 起）。
 * @param outline - 本章细纲。
 * @param previousTail - 上一章结尾三段，用于钩子接力。
 */
export function novelChapterPrompt(plan: NovelPlan, chapter: number, outline: string, previousTail = ''): string {
  const emotion = plan.gene.emotion
  const hook = plan.hookTypes[(chapter - 1) % plan.hookTypes.length] ?? HOOK_TYPES[0]
  return [
    `你是中文网文作者，正在写一部「${emotion}」题材的${plan.gene.genre}长篇，主角设定：${plan.gene.lead}，反差点：${plan.gene.twist}，核心冲突：${plan.gene.conflict}。`,
    `这是第 ${chapter} 章（全书约 ${plan.chapters} 章，单章 ${plan.chapterWords.min}-${plan.chapterWords.max} 字）。`,
    outline.trim() ? `本章细纲：\n${outline.trim()}` : '本章细纲：按大纲推进一个核心事件。',
    previousTail.trim() ? `上一章结尾（要接力钩子，不要复述）：\n${previousTail.trim().slice(-600)}` : '',
    '',
    '硬性要求：',
    '1. 前 20% 必须出现即时冲突，不要天气、日常、回顾或说明式开头。',
    '2. 本章必须有一个删掉就不成立的核心事件；节奏有起伏，紧张与缓解交替。',
    `3. 结尾用「${hook}」型钩子，且与上一章不同型。`,
    `4. 情绪按「压 → 小扬 → 压」单元推进，本章情绪任务：${emotion}。`,
    '5. 人物用动作和身体反应表达情绪，不写“他很愤怒”；对话句句有目的。',
    '6. 去 AI 味：不用“此外/然而/值得注意的是/嘴角勾起/眼中闪过一丝”等套话；不用四字格堆砌；长短句交错。',
    '7. 只用标准普通话口语，不写方言腔和网络梗。',
    '',
    '输出 Markdown：第一行 `# 第 N 章：标题`，`## 本章概要` 写核心事件、承接上章、悬念钩子、情绪任务；`## 正文` 写正文；`## 章节备注` 写下章预告与伏笔登记。',
  ].filter(line => line !== '').join('\n')
}

/* ------------------------------ 故事圣经与卷规划 ------------------------------ */

/** 故事圣经的 Markdown 模板（人物 / 地点 / 情节 / 伏笔）。 */
export function storyBibleTemplate(title: string): string {
  return [
    `# 《${title || '未命名'}》故事圣经`,
    '',
    '## 一句话前提',
    '（主角是谁、想要什么、被什么挡住。）',
    '',
    '## 力量体系',
    '- 等级从低到高：',
    '- 升级条件与代价：',
    '',
    '## 人物',
    '| 姓名 | 定位 | 当前状态 | 备注 |',
    '| --- | --- | --- | --- |',
    '| 主角 | 主角 | 初始 | 反差点： |',
    '',
    '## 地点',
    '- ',
    '',
    '## 关键情节',
    '- ',
    '',
    '## 未回收伏笔',
    '- ',
  ].join('\n')
}

/** 卷级章节规划模板。 */
export function volumePlanTemplate(volume: number, from: number, to: number): string {
  return [
    `# 第 ${volume} 卷章节规划（第 ${from}-${to} 章）`,
    '',
    '## 本卷核心目标',
    '',
    '## 与前卷衔接',
    '| 衔接项 | 前卷结束 | 本卷起始 |',
    '| --- | --- | --- |',
    '| 主角状态 | | |',
    '| 未回收伏笔 | | |',
    '',
    '## 章节分解表',
    '| 章节 | 核心任务 | 爽点类型 | 关键情节 | 情绪曲线 | 状态 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...Array.from({ length: Math.max(1, Math.min(20, to - from + 1)) }, (_, index) => `| 第${from + index}章 | | | | | 待写 |`),
    '',
    '## 高潮节点',
    '- 中高潮：',
    '- 卷终高潮：',
    '',
    '## 本卷风险点',
    '| 风险类型 | 描述 | 预防措施 |',
    '| --- | --- | --- |',
    '| 剧情 | | |',
    '| 节奏 | | |',
    '| 伏笔 | | |',
  ].join('\n')
}

/** 从章节规划表解析行；表格首列为章节号。 */
export function parseChapterPlan(markdown: string): ChapterPlanRow[] {
  const rows: ChapterPlanRow[] = []
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())
    const chapter = Number(/\d+/.exec(cells[0] ?? '')?.[0])
    if (!Number.isInteger(chapter) || chapter <= 0) continue
    if (cells.every(cell => /^:?-{3,}:?$/.test(cell) || !cell)) continue
    const status = cells[5] === '完成' || cells[5] === '进行中' ? cells[5] : '待写'
    rows.push({ chapter, task: cells[1] ?? '', payoff: cells[2] ?? '', keyScene: cells[3] ?? '', emotion: cells[4] ?? '', status })
  }
  return rows
}

/**
 * 九维章节审查：在可机检的维度上给结论，其余维度提示人工复核。
 * @param markdown - 章节 Markdown。
 * @param bible - 故事圣经（检查穿帮与伏笔）。
 * @param options.preset - 字数档。
 */
export function reviewNovelChapter(markdown: string, bible: StoryBible | null = null, options: { preset?: 'male' | 'female' } = {}): ChapterReview {
  const check = checkNovelChapter(markdown, options)
  const body = novelBodyLines(markdown).join('\n')
  const dimensions: ReviewDimension[] = []
  const task = /核心事件[：:]\s*(.+)/.exec(markdown)?.[1]?.trim() ?? ''
  dimensions.push({
    id: 1, label: '核心任务达成',
    ok: Boolean(task) && check.words > 0,
    detail: task ? `核心事件：${task.slice(0, 40)}` : '缺少本章核心事件说明',
  })
  const effective = body.replace(/\s/g, '').length
  const ratio = check.words ? Math.round(effective / Math.max(1, check.words) * 100) : 0
  dimensions.push({ id: 2, label: '有效信息占比', ok: ratio >= 60, detail: `正文 ${effective} 字，占比 ${ratio}%` })
  const names = bible?.characters.map(character => character.name) ?? []
  const dead = (bible?.characters ?? []).filter(character => /死亡|已死/.test(character.status) && body.includes(character.name))
  dimensions.push({
    id: 3, label: '穿帮检测',
    ok: dead.length === 0,
    detail: dead.length ? `已死亡角色仍出现：${dead.map(item => item.name).join('、')}` : (names.length ? `人物 ${names.length} 个，未发现状态冲突` : '未提供故事圣经，建议人工复核'),
  })
  dimensions.push({ id: 4, label: '角色成长追踪', ok: true, detail: '需要对照人物档案人工复核' })
  dimensions.push({ id: 5, label: '套路重复检测', ok: true, detail: '需要与前 5 章对照人工复核' })
  dimensions.push({ id: 6, label: '爽点结构完整性', ok: check.inRange, detail: check.inRange ? '字数与节奏达标' : `字数 ${check.words} 不在建议区间` })
  const open = bible?.openThreads ?? []
  dimensions.push({
    id: 7, label: '伏笔管理',
    ok: open.length <= 20,
    detail: open.length ? `未回收伏笔 ${open.length} 条${open.length > 20 ? '（超过 20 条，建议清理）' : ''}` : '没有登记未回收伏笔',
  })
  dimensions.push({ id: 8, label: '承接与前文连贯', ok: /承接上章|上一章/.test(markdown), detail: /承接上章|上一章/.test(markdown) ? '已写明承接' : '建议在概要里写明承接上章的悬念' })
  dimensions.push({ id: 9, label: '卷级目标进度', ok: true, detail: '需要对照卷规划人工复核' })
  const warnings = dimensions.filter(dimension => !dimension.ok).length
  return {
    dimensions,
    warnings,
    rating: warnings === 0 ? '优秀' : warnings <= 2 ? '良好' : warnings <= 4 ? '需调整' : '需重写',
  }
}

/** 解析故事圣经 Markdown 为结构化数据；缺失的段落按空处理。 */
export function parseStoryBible(markdown: string): StoryBible {
  const lines = markdown.split(/\r?\n/)
  const section = (title: string): string[] => {
    const start = lines.findIndex(line => new RegExp(`^##\\s*${title}`).test(line))
    if (start < 0) return []
    const out: string[] = []
    for (const line of lines.slice(start + 1)) {
      if (/^##\s/.test(line)) break
      if (line.trim()) out.push(line.trim())
    }
    return out
  }
  const characters = section('人物').flatMap(line => {
    if (!line.startsWith('|')) return []
    const cells = line.replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())
    if (cells.length < 4 || /^:?-{3,}:?$/.test(cells[0] ?? '') || cells[0] === '姓名') return []
    return [{ name: cells[0] ?? '', role: cells[1] ?? '', status: cells[2] ?? '', notes: cells[3] ?? '' }]
  })
  const bullets = (items: string[]): string[] => items.filter(line => /^[-*]\s+/.test(line)).map(line => line.replace(/^[-*]\s+/, '').trim()).filter(Boolean)
  return {
    title: /^#\s*《?(.+?)》?故事圣经/.exec(lines[0] ?? '')?.[1] ?? '',
    premise: section('一句话前提').join(' '),
    powerSystem: bullets(section('力量体系')),
    characters,
    locations: bullets(section('地点')),
    plotPoints: bullets(section('关键情节')),
    openThreads: bullets(section('未回收伏笔')),
    updatedAt: new Date().toISOString(),
  }
}
