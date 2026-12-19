import type { ToolExecutor, ToolField } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolRun } from '../run.js'

const CHARS_PER_SECOND = 4.8
const DEFAULT_DURATION_S = 60
const MIN_DURATION_S = 10
const MAX_DURATION_S = 180
const DEFAULT_TITLE_COUNT = 3
const MIN_TITLE_COUNT = 1
const MAX_TITLE_COUNT = 5
const MAX_MATERIAL_CHARS = 12000

const FORMULAS: Record<string, { name: string; spine: string }> = {
  auto: { name: '由内容定', spine: '不预设套路：先看这条素材天然是一件事还是一个判断，按最省力的顺序推进。' },
  judgment: { name: '热点判断', spine: '这件事是什么 → 为什么值得你现在听 → 我的判断 → 以后会怎样。' },
  qa: { name: '专业答疑', spine: '观众真实卡住的那个问题 → 解释或现场演示 → 一句能带走的结论。' },
  on_site: { name: '现场突发', spine: '此刻的现场（着急、反常）→ 马上把实物或画面举到镜头前兑现 → 往下推进 → 收。' },
  contrarian: { name: '反着说', spine: '全都在夸的东西，说出它被忽略的那笔代价 → 这笔代价具体长什么样 → 怎么办。' },
  event: { name: '事件衬托', spine: '讲一件具体发生过的事 → 事里露出的判断 → 让观众自己得出结论，不替他宣布。' },
}

const BANNED_SHAPES = [
  '假对比：不是X而是Y / 并非X而是Y / 不在于X而在于Y / 你以为X其实Y / 不只是X更是Y / 只X不够还要Y / X只是表面Y才是关键 / 这不叫努力这叫瞎练（换了动词的同一种壳也算）',
  '伪深度路标：本质上、归根结底、真正的核心是、这背后反映的是、值得注意的是',
  '空开场：随着……的发展、在这个快节奏的时代、今天想跟大家聊聊',
  '旁白腔与伪互动：聊到这儿肯定有人问、接下来我分三点讲、让我们一起来看看',
  '硬凑三点与整齐排比：首先其次最后、三句一样长的口号、明明两点够用要凑成三点',
  '结尾拔高：总之这是一个充满希望的未来、愿我们都能……',
  '大词与商务腔：赋能、抓手、全方位、底层逻辑、闭环、重塑、颠覆性',
  '模糊权威：研究表明、专家指出、很多人都说（说不出是谁、哪份材料就删）',
  '假口语：硬塞兄弟们、说实话、你知道吗、家人们（口语感来自说话的顺序和对象，不来自插入语气词）',
  '念不顺的书面句：一句里四个以上的「的」、四字词一串、「进行了一次优化」',
]

const COMMON_RULES = [
  '陌生人只给你一两秒。开头的第一任务是让刷到的人愿意多停几秒，讲清楚和建立信任都排在后面。',
  '第一句的主语是观众：他正在遇到什么、能得到什么。讲创作者自己的开头（我做了一年、我最近发现、今天想跟大家聊聊）对陌生人是废话——你的经历往后放，当证据用。',
  '先替观众把心里没说出口的话想出来：他没意识到的痛点、对你的防御（又要卖课了吧、肯定有坑、收钱了吧）、他一厢情愿的想象。防御在被形成之前说出来或绕开，比事后解释便宜得多。只用真实普遍存在的心理，不虚构一种普遍焦虑来吓人。',
  '想让人相信的东西不要直接说，找一件具体的事把它衬托出来，让观众自己得出结论。案例要短、要具体。',
  '开头答应观众的，下一句、下一个画面马上兑现（真实动作、实物、演示、截图、数据）；接住它的最好又是下一个钩子。拿不出兑现的东西就换开头。',
  '承诺要比手里的证据小一点。观众对「用了就爆款」「躺着赚钱」早有抵抗力，说得太夸张反而没人信。',
  '判断力胜过教程：少写步骤，多写「这件事值不值得、为什么、会走向哪里」。展示你查了哪些别人想不到的维度，思考过程本身就是能力证明。',
  '术语换成目标人群手机里真的会出现、会去搜的具体名字；抽象品类词（大模型、某软件）观众没感觉。',
  '演示和举例选目标观众自己身上最常见的那个处境，让人一看就觉得说的就是我；不要选只有少数人才有的处境。',
  '时长服从信息：十几秒能说清的不要拉长，有必要交代的过程也不硬缩。',
  '结尾断头台：最有力的那句说完，只跟一句 15—35 字（3 秒内念完）的收束就停，不写求关注、求评论的流程。',
  '前后态度要一致：前面说了「不是来推销的」，结尾就不能直接拉客；前面说「别急着下结论」，结尾就不能下绝对的结论。不一致时改结尾去配合开头建立的信任。',
]

const FACT_RULES = [
  '只用使用者给过的事实。经历、数字、测试结果、合作背书、观众反应都不能新增；没测过的不能写成「我测过了」。',
  '使用者没给出身份和经历时，稿子里不能出现「我做了二十年」「上个月一个客户来找我」这类句子，也不能编一个具体案例来撑开头。这时改用观众的处境开头，或者在需要真事的地方留一处明显的空，写明「这里换成你自己碰到的一件事」。',
  '行业里的价格、比例、损耗这类数字，写成「一般」「大概」，并在交付提醒里让用户核实。',
  '只在一两处真不知道、又会影响效果的地方留空；不要整篇都是方括号让用户填。缺的恰好是这条稿的核心时，先给一版不靠这个缺失信息、今天就能念的稿，再说清补上之后能强在哪。',
  '参考别人的爆款时借观点不借脉络：第一句说什么、第二句说什么、用什么例子都和人家差不多就是照搬。别人的原话、身份、成果不能变成使用者的。',
  '健康、法律、理财类内容不能丢掉危险信号和必要限定；说得太绝的专业结论要收到准确的程度。',
  '不承诺播放、涨粉和收入。',
]

const SECTION_TITLES = ['内核', '开头', '口播逐字稿', '为什么这么排', '标题候选', '拍之前'] as const
const SECTION_IDS = ['core', 'opening', 'script', 'why', 'titles', 'shoot'] as const

type SectionTitle = (typeof SECTION_TITLES)[number]
type Sections = Record<SectionTitle, string>

const FENCE_RE = /^\s*```[a-zA-Z0-9_+-]*\s*$/
const BULLET_RE = /^\s*(?:[-*+]\s+|\d+[.)、]\s*)?/
const BOLD_RE = /^\*\*(.+?)\*\*$/
const STAGE_LINE_RE = /^[（(【](?<note>[\s\S]+)[）)】]\s*$/
const STAGE_INLINE_RE = /[（(【][^\n）)】]{1,80}[）)】]/g
const RECOMMEND_WORD_RE = /^(?:推荐|首选|建议|这条)(?:[\u2014\-\s]|$)/
const BRACKET_ANY_RE = /[（(]([^）)\n]{0,60})[）)]/g
const INLINE_BOLD_RE = /\*\*(.+?)\*\*/g

const HARD_RULES: Array<[string, RegExp]> = [
  ['不是X而是Y', /不是[^。！？\n]{1,45}(?:，|,)?(?:而是|是)[^。！？\n]{1,45}/g],
  ['并非X而是Y', /并非[^。！？\n]{1,45}(?:，|,)?而是[^。！？\n]{1,45}/g],
  ['不在于X而在于Y', /不在于[^。！？\n]{1,45}(?:，|,)?而在于[^。！？\n]{1,45}/g],
  ['你以为X其实Y', /你以为[^。！？\n]{1,45}(?:，|,)?其实[^。！？\n]{1,45}/g],
  ['不只是X更是Y', /不(?:只|仅)是?[^。！？\n]{1,45}(?:，|,)?(?:更是|还(?:是|要)?)[^。！？\n]{1,45}/g],
  ['只X不够还要Y', /(?:只|光)[^。！？\n]{1,45}(?:不够|不行|没用)[^。！？\n]{0,12}(?:还要|还得|才)[^。！？\n]{1,45}/g],
  ['只是X才是Y', /只是[^。！？\n]{1,45}(?:，|,)?[^。！？\n]{0,12}才是[^。！？\n]{1,45}/g],
  ['X不是问题，Y才是', /不是[^。！？，,\n]{1,20}[，,][^。！？，,\n]{1,20}才是/g],
  ['不叫X，叫Y', /不(?:叫|算)[^。！？，,\n]{1,20}[，,][^。！？，,\n]{0,4}(?:叫|算)[^。！？\n]{1,30}/g],
  ['不AX，A的是Y', /不([\u4e00-\u9fa5])[^。！？，,\n]{0,20}[，,][^。！？，,\n]{0,6}\1(?:的是|才是)[^。！？\n]{1,30}/g],
]

const SOFT_TERMS = [
  '本质上', '真正的核心', '这背后反映的是', '归根结底', '值得注意的是', '随着AI的发展', '在这个AI时代',
  '赋能', '抓手', '认知跃迁', '助力', '全方位', '无缝', '深度融合', '生态闭环', '底层逻辑', '重塑', '颠覆性',
  '总而言之', '综上所述', '让我们一起', '未来可期', '希望对你有帮助', '如果你有任何问题', '值得一提的是',
  '不可否认', '毋庸置疑', '说了这么多', '收个总', '正确姿势', '行业公开的秘密', '干货来了', '兄弟们', '家人们',
  '你知道吗', '说实话',
]

const SOFT_REGEX: Array<[string, RegExp]> = [
  ['「随着……发展」式开头', /^\s*随着[^。，！？\n]{1,20}(?:的)?(?:发展|到来|普及|兴起)/gm],
  ['「进行＋动词」书面句', /进行(?:了)?(?:一次|一番)?[\u4e00-\u9fa5]{2}/g],
  ['层叠的「的」（一句里 4 个以上）', /[^。！？\n]*?(?:的[^。！？，\n]{0,8}){4,}/g],
  ['四字词排比', /(?:[\u4e00-\u9fa5]{4}[、，,]){3,}[\u4e00-\u9fa5]{4}/g],
  ['「最后送你/给你几个」式清单', /(?:送你|给你|教你)[两三四五六七八九十]个/g],
  ['自嗨式设问过渡', /(?:为什么我|你们知道)[^。！？\n]{0,20}吗/g],
]

const DASH_LIMIT = 5

/** One local AI-tell hit with the rule that produced it. */
export interface AiTellHit {
  kind: 'hard' | 'soft'
  rule: string
  line: number
  text: string
}

/** Local lint verdict: hard hits block, soft hits only accompany the delivery. */
export interface AiTellReport {
  passed: boolean
  hard: AiTellHit[]
  soft: AiTellHit[]
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

/** 入参是 JSON 字段，可能是任意值；只把字符串与数字当作文本，其余一律视为空，避免 `[object Object]`。 */
function asText(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** Normalize a duration band to 10–180 seconds. */
export function clampDuration(value: unknown): number {
  return clampInt(value, DEFAULT_DURATION_S, MIN_DURATION_S, MAX_DURATION_S)
}

/** Normalize a title-candidate count to 1–5. */
export function clampTitleCount(value: unknown): number {
  return clampInt(value, DEFAULT_TITLE_COUNT, MIN_TITLE_COUNT, MAX_TITLE_COUNT)
}

/** Normalize an unknown formula id to `auto`. */
export function normalizeFormula(value: unknown): string {
  const key = asText(value).trim().toLowerCase()
  return Object.hasOwn(FORMULAS, key) ? key : 'auto'
}

function wordBudget(durationSec: number): { min: number; max: number } {
  const center = Math.round(durationSec * CHARS_PER_SECOND)
  return { min: Math.max(20, Math.round(center * 0.85)), max: Math.round(center * 1.15) }
}

function clampMaterial(value: unknown): string {
  return asText(value).trim().slice(0, MAX_MATERIAL_CHARS)
}

function promptLines(lines: string[], items: readonly string[]): string[] {
  return [...lines, ...items.map(item => `- ${item}`)]
}

/**
 * Build the single writing instruction for one oral script.
 * The section headings are the parser contract; changing them changes parsing.
 */
export function buildOralScriptPrompt(input: {
  topic?: unknown
  persona?: unknown
  material?: unknown
  audience?: unknown
  scene?: unknown
  tone?: unknown
  formula?: unknown
  duration_s?: unknown
  title_count?: unknown
}): string {
  const topic = asText(input.topic).trim()
  const persona = asText(input.persona).trim()
  const material = clampMaterial(input.material)
  const audience = asText(input.audience).trim()
  const scene = asText(input.scene).trim()
  const tone = asText(input.tone).trim()
  const formula = normalizeFormula(input.formula)
  const resolved = FORMULAS[formula] as { name: string; spine: string }
  const seconds = clampDuration(input.duration_s)
  const budget = wordBudget(seconds)
  const titles = clampTitleCount(input.title_count)

  let lines: string[] = [
    '你是帮人写短视频口播稿的老手，写出来的稿子要能被本人对着镜头直接念完。先下判断再动笔：拿到材料就给出你的选择和理由，不把问题抛回给使用者。',
    '',
    '【这次的任务】',
    `- 要拍的事：${topic || '（使用者没写主题，从素材里挑一件今天最能拍的）'}`,
    `- 这个人是谁：${persona || '（未提供，见下面的事实底线）'}`,
    `- 想吸引谁：${audience || '（未提供：你按这条内容判断最该来的人，并在交付里写明）'}`,
    `- 拍摄条件：${scene || '（未提供：按一个人、手机随手拍、不额外布置的最低条件设计）'}`,
    `- 说话的样子：${tone || '（未提供：像跟朋友面对面说话，不播音腔）'}`,
    `- 结构：${resolved.name}。${resolved.spine}`,
    `- 成片时长约 ${seconds} 秒，正文 ${budget.min}-${budget.max} 字（按每秒 ${CHARS_PER_SECOND} 字念）。`,
    '',
    '【怎么想：每条建议之前先过这几条】',
  ]
  lines = promptLines(lines, COMMON_RULES)
  lines.push('', '【事实底线，违反就等于交废稿】')
  lines = promptLines(lines, FACT_RULES)
  if (!persona) {
    lines.push('- 本次没有提供「这个人是谁」，所以整篇不许出现任何第一人称经历、身份和年限；开头用观众的处境，需要真事的地方留一处空并写明换成使用者自己碰到的一件事。')
  }
  lines.push('', '【一句都不许出现】')
  lines = promptLines(lines, BANNED_SHAPES)
  lines.push(
    '',
    '【自检，写完逐条对照】',
    '- 第一句：把创作者自己当主语吗？有没有让陌生人停下来的东西？下一句拿什么兑现？',
    '- 假对比：全篇一句「不是X而是Y」这类壳都没有（会被本地检查硬拦）。',
    '- 每一句都用上了这个人的处境、条件或素材吗？原样给另一个人还成立的，就是泛货，重写。',
    '- 念一遍：这话他跟朋友面对面会这么说吗？不会就是 AI 味。',
    '- 结尾是不是金句落地就停，没走求关注流程？',
    '',
    '【素材】（只能在这份资料范围内取事实，可以借观点和推进逻辑，不许照搬脉络）',
    material || '（未提供参考素材）',
    '',
    '【交付格式：严格按下面六个二级标题输出，标题文字一字不改，不要额外前言】',
    '## 内核',
    '两句话：这条看完观众应该明白什么、它靠哪种吸引力留人（娱乐 / 帮助 / 实力展示 / 下危机）。',
    '## 开头',
    '给 2 个第一句候选，各自写完紧跟着用什么兑现，以及为什么这句适合这次的观众；标注推荐哪个。',
    '## 口播逐字稿',
    '可以直接念的全文。镜头和动作提示单独成行、用全角括号包起来（例：（把刚捡的蛋递到镜头前））；括号里的内容不进嘴，其余每一句都是要念出来的话，句句有承接。',
    '## 为什么这么排',
    '最多 5 条，说清关键处的取舍和理由；这一节同样不许用假对比句式。',
    '## 标题候选',
    `${titles} 个，一行一个；最推荐的那个后面加「（推荐）」，可用括号补半句理由。`,
    '## 拍之前',
    '1-3 条：必须实拍才能成立的画面、需要核实或补齐的事实、条件变了要换哪句。',
  )
  return lines.join('\n')
}

/** Build the one allowed directed rewrite instruction. */
export function buildOralRewritePrompt(previous: string, hits: AiTellHit[], reason: 'structure' | 'ai_tell'): string {
  const lines = [
    '上一版口播稿过不了本地检查。现在只做一轮定向修改，改完交全文，不要解释、不要前言。',
    '',
    '【必须改掉的问题】',
  ]
  if (reason === 'structure') lines.push('- 章节不完整或缺「口播逐字稿」整节，按原输出契约重新交齐六个二级标题。')
  for (const hit of hits.slice(0, 20)) {
    if (!hit.text) continue
    lines.push(`- [${hit.kind}] ${hit.rule}：${hit.text}`)
  }
  lines.push(
    '',
    '【改法】',
    '- 假对比这样改：删掉被否定、被拿来垫高的那一半，找出后半句真正要说的意思，补上谁、在哪、做了什么、凭什么、结果是什么，然后直接说这个意思，不宣布「答案」「真相」「核心」。',
    '- 空转词直接删，看剩下有没有信息；没有就补动作、数字、例子或后果，不换同义词。',
    '- 事实、数字、观点、引用来源改前改后不能变；镜头提示保持单独成行、用全角括号。',
    '- 确实必须保留的对比（纠正可核实的日期、数字、法律性质，或区分适用范围）才留，其余一律改。',
    '- 不改选题、不换结构、不扩写，除问题句外尽量保留原话。',
    '',
    '【上一版全文】',
    previous.trim(),
  )
  return lines.join('\n')
}

function lineNumber(text: string, position: number): number {
  let line = 1
  for (let index = 0; index < position; index += 1) if (text[index] === '\n') line += 1
  return line
}

/** Scan a delivery for banned shapes (hard) and AI-flavoured wording (soft). */
export function lintScript(text: string): AiTellReport {
  const body = text
  const hard: AiTellHit[] = []
  for (const [rule, pattern] of HARD_RULES) {
    for (const match of body.matchAll(pattern)) {
      hard.push({ kind: 'hard', rule, line: lineNumber(body, match.index), text: (match[0] || '').trim() })
    }
  }
  const soft: AiTellHit[] = []
  for (const term of SOFT_TERMS) {
    let index = body.indexOf(term)
    while (index >= 0) {
      soft.push({ kind: 'soft', rule: term, line: lineNumber(body, index), text: term })
      index = body.indexOf(term, index + term.length)
    }
  }
  for (const [rule, pattern] of SOFT_REGEX) {
    for (const match of body.matchAll(pattern)) {
      soft.push({ kind: 'soft', rule, line: lineNumber(body, match.index), text: (match[0] || '').trim() })
    }
  }
  const dashes = [...body.matchAll(/——/g)].map(match => match.index)
  if (dashes.length > DASH_LIMIT) {
    soft.push({ kind: 'soft', rule: `破折号过多（全文 ${dashes.length} 处，超过 ${DASH_LIMIT} 处）`, line: lineNumber(body, dashes[0] ?? 0), text: '——' })
  }
  hard.sort((left, right) => left.line - right.line)
  soft.sort((left, right) => left.line - right.line)
  return { passed: hard.length === 0, hard, soft }
}

function stripCodeFence(text: string): string {
  const lines = text.split('\n')
  while (lines.length > 0 && !(lines[0] ?? '').trim()) lines.shift()
  while (lines.length > 0 && !(lines[lines.length - 1] ?? '').trim()) lines.pop()
  if (lines.length > 0 && FENCE_RE.test(lines[0] ?? '')) {
    lines.shift()
    if (lines.length > 0 && FENCE_RE.test(lines[lines.length - 1] ?? '')) lines.pop()
  }
  return lines.join('\n').trim()
}

function sectionKey(header: string): SectionTitle | null {
  let cleaned = header.trim()
  const bold = BOLD_RE.exec(cleaned)
  if (bold?.[1]) cleaned = bold[1]
  cleaned = cleaned.replace(/^#+/, '').trim().replace(/：/g, ':')
  const name = cleaned.split(':', 1)[0]?.trim() || ''
  return SECTION_TITLES.find(title => name === title || name.startsWith(title)) ?? null
}

function isHeader(line: string): boolean {
  const stripped = line.trim()
  if (stripped.startsWith('#')) return true
  const withoutBullet = stripped.replace(BULLET_RE, '')
  return sectionKey(withoutBullet) !== null && stripped.length <= 24 && BOLD_RE.test(stripped)
}

function stripStageMarks(text: string): string {
  const kept: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(BULLET_RE, '').trim()
    if (!line) {
      kept.push('')
      continue
    }
    const stage = STAGE_LINE_RE.exec(line)
    if (stage?.groups?.note !== undefined) continue
    kept.push(line.replace(STAGE_INLINE_RE, '').trim().replace(INLINE_BOLD_RE, '$1').trim())
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

function parseTitles(body: string): Array<{ title: string; recommended: boolean; note: string }> {
  const out: Array<{ title: string; recommended: boolean; note: string }> = []
  for (const raw of body.split('\n')) {
    let line = raw.replace(BULLET_RE, '').trim()
    const bold = BOLD_RE.exec(line)
    if (bold?.[1]) line = bold[1]
    line = line.trim()
    if (!line || line.startsWith('|') || /^[-:\s]+$/.test(line)) continue
    let recommended = false
    const notes: string[] = []
    for (const match of line.matchAll(BRACKET_ANY_RE)) {
      const content = (match[1] || '').trim()
      if (RECOMMEND_WORD_RE.test(content)) {
        recommended = true
        continue
      }
      if (content) notes.push(content)
    }
    let title = line.replace(BRACKET_ANY_RE, '').trim()
    for (const sep of ['——', '—', '－', ' - ']) {
      const index = title.indexOf(sep)
      if (index > 0 && title.slice(index + sep.length).trim()) {
        notes.push(title.slice(index + sep.length).trim())
        title = title.slice(0, index)
        break
      }
    }
    title = title.trim().replace(/[—－\-·\s]+$/, '').trim()
    if (!title) continue
    out.push({ title, recommended, note: notes.filter(Boolean).join('・') })
  }
  return out
}

/** Structured delivery of one oral script. */
export interface OralScriptParsed {
  sections: Sections
  script: string
  spokenText: string
  lines: string[]
  stageNotes: string[]
  titles: Array<{ title: string; recommended: boolean; note: string }>
  missingSections: string[]
}

/** Split a model delivery into the six contract sections and derive the spoken script. */
export function parseOralScript(text: string): OralScriptParsed {
  const body = stripCodeFence(text)
  const buckets = new Map<SectionTitle, string[]>()
  let current: SectionTitle | null = null
  for (const line of body.split('\n')) {
    const key = isHeader(line) ? sectionKey(line) : null
    if (key !== null) {
      current = key
      if (!buckets.has(key)) buckets.set(key, [])
      continue
    }
    if (current === null) {
      current = '口播逐字稿'
      if (!buckets.has(current)) buckets.set(current, [])
    }
    buckets.get(current)?.push(line)
  }
  const sections = Object.fromEntries(
    SECTION_TITLES.map(title => [title, (buckets.get(title) || []).join('\n').trim()]),
  ) as Sections
  const script = sections['口播逐字稿']
  const lines = script.split('\n').map(raw => raw.replace(BULLET_RE, '').trim()).filter(Boolean)
  const stageNotes = lines.flatMap((line) => {
    const match = STAGE_LINE_RE.exec(line)
    return match?.groups?.note !== undefined ? [match.groups.note.trim()] : []
  })
  return {
    sections,
    script,
    spokenText: stripStageMarks(script),
    lines,
    stageNotes,
    titles: parseTitles(sections['标题候选']),
    missingSections: script ? [] : ['口播逐字稿'],
  }
}

function deliveredText(parsed: OralScriptParsed): string {
  return `${parsed.script}\n${parsed.sections['为什么这么排'] || ''}`.trim()
}

function spokenStats(text: string): { chars: number; seconds: number } {
  let chars = 0
  for (const ch of text) if ((ch >= '\u4e00' && ch <= '\u9fff') || /[0-9A-Za-z]/.test(ch)) chars += 1
  return { chars, seconds: chars > 0 ? Math.max(1, Math.round(chars / CHARS_PER_SECOND)) : 0 }
}

/**
 * Run one oral-script submission: one writing call, at most one directed rewrite,
 * then save the clean teleprompter text beside the structured result.
 */
export async function runOralScript(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const topic = asText(input.topic).trim()
  const material = clampMaterial(input.material)
  if (!topic && !material) throw new Error('请至少填写「要拍的事」或「素材」')
  const formula = normalizeFormula(input.formula)
  const durationSec = clampDuration(input.duration_s)
  const titleCount = clampTitleCount(input.title_count)
  const model = asText(input.model_text || input.model).trim()
  const rewriteHardHits = input.rewrite_hard_hits !== false

  run.progress(1, 4, '开始生成口播稿')
  const prompt = buildOralScriptPrompt({ ...input, topic, material, formula, duration_s: durationSec, title_count: titleCount })
  const raw = await run.text({
    system: '你是帮人写短视频口播稿的老手。严格按用户指令里的交付格式输出。',
    user: prompt,
    ...(model ? { model } : {}),
  })
  run.progress(2, 4, '检查结构与去 AI 味')
  let parsed = parseOralScript(raw)
  let report = lintScript(deliveredText(parsed))
  let rewriteAttempted = false
  let rewriteDone = false
  const reason: 'structure' | 'ai_tell' | '' = parsed.missingSections.length > 0
    ? 'structure'
    : !report.passed && rewriteHardHits ? 'ai_tell' : ''
  if (reason) {
    rewriteAttempted = true
    run.progress(3, 4, reason === 'structure' ? '章节不完整，定向补写一轮' : '发现硬伤，定向重写一轮')
    try {
      const rewrite = await run.text({
        system: '你只做一轮定向修改，事实、数字、观点保持不变。',
        user: buildOralRewritePrompt(raw, reason === 'structure' ? [] : report.hard, reason),
        ...(model ? { model } : {}),
      })
      const retried = parseOralScript(rewrite)
      if (retried.missingSections.length === 0) {
        parsed = retried
        rewriteDone = true
        report = lintScript(deliveredText(parsed))
      }
    } catch (error) {
      run.log(`定向重写失败，保留初稿：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  run.progress(4, 4, '保存产物')
  const stats = spokenStats(parsed.spokenText)
  const txt = await run.save(`oral-script-${Date.now()}.txt`, Buffer.from(parsed.spokenText || parsed.script, 'utf8'))
  const recommended = parsed.titles.find(item => item.recommended)?.title || parsed.titles[0]?.title || ''
  return {
    title: recommended,
    formula,
    duration_s: durationSec,
    title_count: titleCount,
    model,
    sections: SECTION_TITLES.map((title, index) => ({ id: SECTION_IDS[index] ?? title, title, body: parsed.sections[title] })),
    script: parsed.script,
    spoken_text: parsed.spokenText,
    lines: parsed.lines,
    stage_notes: parsed.stageNotes,
    titles: parsed.titles,
    first_line: parsed.spokenText.split('\n').find(line => line.length >= 4) || '',
    word_count: stats.chars,
    estimated_seconds: stats.seconds,
    txt_relative: txt.relative,
    txt_url: txt.url,
    lint: {
      passed: report.passed,
      hard_count: report.hard.length,
      soft_count: report.soft.length,
      hard: report.hard,
      soft: report.soft,
    },
    rewrite_attempted: rewriteAttempted,
    rewrite_done: rewriteDone,
    rewrite_reason: reason,
  }
}

const FORMULA_LABELS: ReadonlyArray<{ value: string; zh: string; en: string }> = [
  { value: 'auto', zh: '由内容定', en: 'Auto by content' },
  { value: 'judgment', zh: '热点判断', en: 'Hot-take judgment' },
  { value: 'qa', zh: '专业答疑', en: 'Expert Q&A' },
  { value: 'on_site', zh: '现场突发', en: 'On-site moment' },
  { value: 'contrarian', zh: '反着说', en: 'Contrarian' },
  { value: 'event', zh: '事件衬托', en: 'Story evidence' },
]

const fields: readonly ToolField[] = [
  { key: 'topic', type: 'text', label: { zh: '要拍的事', en: 'What this video is about' }, placeholder: { zh: '如：山里的散养鸡今天下的蛋', en: 'e.g. free-range eggs collected today' } },
  { key: 'persona', type: 'textarea', label: { zh: '这个人是谁', en: 'Who is speaking' }, hint: { zh: '身份、行业、干了多少年、手上有什么；留空则不写第一人称经历。', en: 'Identity, trade, years of experience, what is at hand. Leave empty to avoid first-person experience.' } },
  { key: 'material', type: 'textarea', label: { zh: '素材', en: 'Material' }, hint: { zh: '口述转写、AI 初稿或对标逐字稿；0–12000 字。', en: 'Transcript, draft or reference script; up to 12,000 characters.' } },
  { key: 'audience', type: 'text', label: { zh: '想吸引谁', en: 'Audience' }, placeholder: { zh: '如：想买真土鸡蛋的城里人', en: 'e.g. city buyers looking for real free-range eggs' } },
  { key: 'scene', type: 'text', label: { zh: '拍摄条件', en: 'Shooting conditions' }, placeholder: { zh: '如：手机在鸡窝边随手拍', en: 'e.g. phone handheld next to the coop' } },
  { key: 'tone', type: 'text', label: { zh: '说话的样子', en: 'Tone of voice' }, placeholder: { zh: '如：直、不爱绕弯、带点冲', en: 'e.g. direct, blunt, a little sharp' } },
  {
    key: 'formula',
    type: 'select',
    label: { zh: '结构', en: 'Structure' },
    defaultValue: 'auto',
    options: FORMULA_LABELS.map(item => ({ value: item.value, label: { zh: item.zh, en: item.en } })),
  },
  { key: 'duration_s', type: 'number', label: { zh: '目标时长（秒）', en: 'Target duration (seconds)' }, min: 10, max: 180, step: 15, defaultValue: 60 },
  { key: 'title_count', type: 'number', label: { zh: '标题候选数', en: 'Title candidates' }, min: 1, max: 5, defaultValue: 3 },
  { key: 'rewrite_hard_hits', type: 'switch', label: { zh: '命中硬伤时自动重写一轮', en: 'Rewrite once when hard issues are found' }, defaultValue: true },
  { key: 'model_text', type: 'model', modelKind: 'text', label: { zh: '文本模型', en: 'Text model' }, hint: modelFieldHint() },
]

/** Native executor for the short-video oral-script tool. */
export const oralScriptExecutor: ToolExecutor = { fields, run: runOralScript }
