/**
 * 小说正文 → 分镜素材（熔炼自 novel-to-storyboard 的结构化部分）。
 *
 * 流程：段落切分 → 类型标注（场景标头/对白/动作/叙事）→ 场景聚合 → 角色统计。
 * 全部纯文本规则，不调用模型；镜头类型与氛围映射在这里以数据表给出，
 * 画面生成仍由现有分镜/图像工具完成。
 */

/** 段落类型。 */
export type ParagraphKind = 'scene-header' | 'dialogue' | 'action' | 'narration'

/** 一个切分后的段落。 */
export interface ParsedParagraph {
  readonly index: number
  readonly kind: ParagraphKind
  readonly text: string
  /** 对白时的说话人。 */
  readonly speaker?: string
}

/** 场景标头：`第一场 旧街道 黄昏` / `INT. CAFE - NIGHT` / `场景 2`。 */
const SCENE_HEADER = /^(?:第[一二三四五六七八九十百零\d]+场|场景\s*\d+|内景|外景|INT\.|EXT\.|INT\/EXT)/iu
/** 对白：`名字（动作）：台词` 或 `名字：台词` 或 `"台词"`。 */
const DIALOGUE = /^(?<speaker>[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9·]{0,11})(?:[（(][^）)]*[）)])?[：:]\s*(?<line>.+)$/u
/** 括号动作行。 */
const ACTION = /^[（(【\[].*[）)】\]]$/u

/** 时间与氛围的词表。 */
const TIME_WORDS: Readonly<Record<string, string>> = {
  清晨: '清晨', 早晨: '白天', 上午: '白天', 中午: '白天', 下午: '白天', 白天: '白天',
  黄昏: '黄昏', 傍晚: '黄昏', 夜晚: '夜晚', 深夜: '夜晚', 夜里: '夜晚', 黎明: '清晨',
  NIGHT: '夜晚', DAY: '白天', DUSK: '黄昏', DAWN: '清晨',
}

/** 氛围词表：命中即定调。 */
const MOOD_WORDS: Readonly<Record<string, readonly string[]>> = {
  紧张: ['紧张', '喘息', '冷汗', '心跳', '刀', '枪', '追', '警报', '对峙'],
  温馨: ['笑', '温暖', '拥抱', '热茶', '阳光', '轻声'],
  压抑: ['沉默', '压抑', '阴', '冷', '低垂', '叹气'],
  激烈: ['吼', '砸', '冲', '爆炸', '厮杀', '尖叫'],
  神秘: ['阴影', '幽', '诡异', '回响', '雾', '看不见'],
  平静: ['安静', '平静', '微风', '缓缓'],
}

/**
 * 切分并标注段落。
 * @param text - 小说/剧本正文。
 * @returns 段落列表（空行已丢弃）。
 */
export function parseParagraphs(text: string): ParsedParagraph[] {
  const rows = text.replace(/\r\n?/gu, '\n').split('\n').map(line => line.trim()).filter(Boolean)
  const out: ParsedParagraph[] = []
  for (const line of rows) {
    const index = out.length
    if (SCENE_HEADER.test(line)) { out.push({ index, kind: 'scene-header', text: line }); continue }
    const dialogue = DIALOGUE.exec(line)
    if (dialogue?.groups?.speaker !== undefined && dialogue.groups.line !== undefined) {
      out.push({ index, kind: 'dialogue', text: line, speaker: dialogue.groups.speaker.trim() })
      continue
    }
    if (/^["“「].+["”」]$/u.test(line)) { out.push({ index, kind: 'dialogue', text: line }); continue }
    if (ACTION.test(line)) { out.push({ index, kind: 'action', text: line }); continue }
    out.push({ index, kind: 'narration', text: line })
  }
  return out
}

/** 一个场景：标头 + 段落。 */
export interface SceneBlock {
  readonly sceneIndex: number
  readonly header: string
  readonly time: string
  readonly mood: string
  readonly paragraphs: readonly ParsedParagraph[]
  readonly speakers: readonly string[]
}

/** 从标头与正文推断时间。 */
export function inferTime(header: string, body: string): string {
  for (const [word, mapped] of Object.entries(TIME_WORDS)) {
    if (header.includes(word) || body.includes(word)) return mapped
  }
  return '未知'
}

/** 从正文推断氛围：命中词最多的一类，平票按表顺序。 */
export function inferMood(body: string): string {
  let best = '平静'
  let bestHits = 0
  for (const [mood, words] of Object.entries(MOOD_WORDS)) {
    const hits = words.reduce((sum, word) => sum + (body.split(word).length - 1), 0)
    if (hits > bestHits) { best = mood; bestHits = hits }
  }
  return best
}

/**
 * 聚合场景：遇到标头开新场；无标头时按空行已切好的段落聚成一场。
 * @param paragraphs - parseParagraphs 的结果。
 */
export function groupScenes(paragraphs: readonly ParsedParagraph[]): SceneBlock[] {
  const scenes: ParsedParagraph[][] = []
  let current: ParsedParagraph[] = []
  for (const paragraph of paragraphs) {
    if (paragraph.kind === 'scene-header' && current.length > 0) {
      scenes.push(current)
      current = []
    }
    current.push(paragraph)
  }
  if (current.length > 0) scenes.push(current)
  return scenes.map((group, index) => {
    const header = group.find(item => item.kind === 'scene-header')?.text ?? `场景 ${index + 1}`
    const body = group.map(item => item.text).join('\n')
    const speakers = [...new Set(group.flatMap(item => item.speaker === undefined ? [] : [item.speaker]))]
    return { sceneIndex: index + 1, header, time: inferTime(header, body), mood: inferMood(body), paragraphs: group, speakers }
  })
}

/** 角色统计卡。 */
export interface CharacterStat {
  readonly name: string
  readonly mentions: number
  readonly lines: number
  readonly sampleLines: readonly string[]
}

/** 提取角色：以对白说话人为主，按台词数排序；sampleLines 取前 3 条。 */
export function extractCharacters(paragraphs: readonly ParsedParagraph[]): CharacterStat[] {
  const stats = new Map<string, { mentions: number; lines: string[] }>()
  for (const paragraph of paragraphs) {
    if (paragraph.kind !== 'dialogue' || paragraph.speaker === undefined) continue
    const entry = stats.get(paragraph.speaker) ?? { mentions: 0, lines: [] }
    entry.mentions += 1
    entry.lines.push(paragraph.text)
    stats.set(paragraph.speaker, entry)
  }
  return [...stats.entries()]
    .map(([name, entry]) => ({ name, mentions: entry.mentions, lines: entry.lines.length, sampleLines: entry.lines.slice(0, 3) }))
    .sort((left, right) => right.lines - left.lines || left.name.localeCompare(right.name))
}

/** 镜头类型推断：按文本特征给出建议。 */
export function suggestShotType(text: string): string {
  if (/(远处|一片|俯瞰|全景|辽阔)/u.test(text)) return '远景'
  if (/(走进|站在|坐在|跑|推开门)/u.test(text)) return '全景'
  if (/(说|问|笑道|回答|喊)/u.test(text)) return '近景'
  if (/(眼睛|嘴角|微微|眼神|手指)/u.test(text)) return '特写'
  if (/(心中|脑海|意识到|想起)/u.test(text)) return '大特写'
  if (/(追|冲|扑|逃)/u.test(text)) return '跟拍'
  return '中景'
}

/** 氛围 → 色调/光线/音效方案。 */
export const MOOD_DESIGN: Readonly<Record<string, { readonly tone: string; readonly light: string; readonly sound: string }>> = {
  紧张: { tone: '高对比冷蓝绿', light: '低光·冷调', sound: '低频警报·急促心跳' },
  温馨: { tone: '暖黄橙低饱和', light: '暖橙逆光/自然光', sound: '轻柔钢琴·背景人声' },
  压抑: { tone: '去饱和冷灰', light: '低光·冷调', sound: '沉默·低沉弦乐' },
  激烈: { tone: '高饱和红橙', light: '强光/混乱', sound: '打击乐·音效爆破' },
  神秘: { tone: '深蓝紫暗调', light: '低光·冷调', sound: '环境音·诡异回响' },
  平静: { tone: '中性自然色', light: '自然光·散射', sound: '自然环境音' },
}

/**
 * 生成分镜草稿：每个段落一个镜头，带类型、氛围方案与出场角色。
 * @param scenes - 场景块。
 */
export function storyboardDraft(scenes: readonly SceneBlock[]): Array<{
  shotIndex: number
  sceneIndex: number
  sceneHeader: string
  shotType: string
  content: string
  characters: readonly string[]
  tone: string
  light: string
  sound: string
}> {
  const design = (mood: string) => MOOD_DESIGN[mood] ?? MOOD_DESIGN['平静'] ?? { tone: '', light: '', sound: '' }
  const rows = scenes.flatMap(scene => scene.paragraphs.map(paragraph => ({
    sceneIndex: scene.sceneIndex,
    sceneHeader: scene.header,
    shotType: suggestShotType(paragraph.text),
    content: paragraph.text,
    characters: paragraph.speaker === undefined ? [] : [paragraph.speaker],
    ...design(scene.mood),
  })))
  return rows.map((row, index) => ({ ...row, shotIndex: index + 1 }))
}
