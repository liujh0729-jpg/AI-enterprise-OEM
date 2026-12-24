/**
 * 词级字幕文档模型。
 *
 * 设计借鉴 Hypit（Apache 2.0 修改版）的 @hypit/caption：内容（词、显示单元、
 * cue 归属）与时间（每个单元的时间轴）分离，呈现不改变内容。此处为独立重写。
 *
 * - CaptionDocument 拥有显示词、分隔符、显示单元与 cue；
 * - CaptionTiming 按单元 id 定位时间，不猜测数组顺序；
 * - 绑定按身份而非位置，缺失时抛出带完整身份路径的错误，绝不静默丢词。
 */

/** 一个显示词：保留其自带标点。 */
export interface CaptionWord {
  readonly id: string
  readonly text: string
  /** 与上一个词之间的作者分隔符；行首忽略。 */
  readonly separatorBefore: '' | ' '
  readonly attributes?: Readonly<Record<string, string | number | boolean>>
}

/** 最小的作者声明显示单元（N:M 对应）。 */
export interface CaptionUnit {
  readonly id: string
  readonly wordIds: readonly string[]
}

/** 一处阅读分组，由完整的连续显示单元组成。 */
export interface CaptionCue {
  readonly id: string
  readonly unitIds: readonly string[]
  readonly role?: string
}

/** 完整的显示真相：不含源身份与测量时间。 */
export interface CaptionDocument {
  readonly id: string
  readonly words: readonly CaptionWord[]
  readonly units: readonly CaptionUnit[]
  readonly cues: readonly CaptionCue[]
}

/** 单个单元的时间区间（秒）。 */
export interface UnitTiming {
  readonly unitId: string
  readonly start: number
  readonly end: number
}

/** 单元级时间轴。 */
export interface CaptionTiming {
  readonly documentId: string
  readonly units: readonly UnitTiming[]
}

/** 校验文档结构与引用完整性；不合法时抛出说明问题的错误。 */
export function assertCaptionDocument(document: CaptionDocument): void {
  if (document.units.length === 0) throw new Error(`字幕文档 ${document.id} 没有显示单元`)
  const wordIds = new Set<string>()
  for (const word of document.words) {
    if (wordIds.has(word.id)) throw new Error(`字幕词重复：${word.id}`)
    wordIds.add(word.id)
    // 分隔符只能是空串或一个空格。
    if (word.separatorBefore !== '' && word.separatorBefore !== ' ') {
      throw new Error(`字幕词 ${word.id} 的分隔符只能是空串或空格`)
    }
    if (word.text.trim() === '') throw new Error(`字幕词 ${word.id} 没有文本`)
  }
  const owned = new Set<string>()
  for (const unit of document.units) {
    if (unit.wordIds.length === 0) throw new Error(`显示单元 ${unit.id} 没有词`)
    for (const id of unit.wordIds) {
      if (!wordIds.has(id)) throw new Error(`显示单元 ${unit.id} 引用了不存在的词 ${id}`)
      if (owned.has(id)) throw new Error(`词 ${id} 属于多个显示单元`)
      owned.add(id)
    }
  }
  const unowned = [...wordIds].filter(id => !owned.has(id))
  if (unowned.length > 0) throw new Error(`词没有归属显示单元：${unowned.join(', ')}`)
  const unitIds = new Set(document.units.map(unit => unit.id))
  for (const cue of document.cues) {
    for (const id of cue.unitIds) {
      if (!unitIds.has(id)) throw new Error(`字幕 cue ${cue.id} 引用了不存在的显示单元 ${id}`)
    }
  }
}

/** 校验时间轴属于同一文档、覆盖每个单元且区间合法。 */
export function assertCaptionTiming(timing: CaptionTiming, document: CaptionDocument): void {
  if (timing.documentId !== document.id) throw new Error(`时间轴属于 ${timing.documentId}，而文档是 ${document.id}`)
  const seen = new Set<string>()
  for (const unit of timing.units) {
    if (seen.has(unit.unitId)) throw new Error(`单元时间重复：${unit.unitId}`)
    seen.add(unit.unitId)
    if (!Number.isFinite(unit.start) || !Number.isFinite(unit.end) || unit.start < 0 || unit.end <= unit.start) {
      throw new Error(`单元 ${unit.unitId} 的时间无效：[${unit.start}, ${unit.end}]`)
    }
  }
  const missing = document.units.filter(unit => !seen.has(unit.id)).map(unit => unit.id)
  if (missing.length > 0) throw new Error(`缺少单元时间：${missing.join(', ')}`)
}

/** 一个 cue 的文本与时间（由单元拼接）。 */
export interface CaptionScreen {
  readonly cueId: string
  readonly start: number
  readonly end: number
  readonly text: string
}

/**
 * 把文档与时间轴合成为 cue 屏幕。
 * 按身份查找单元；任何 cue 单元缺时间或其他文档的时间抛出完整身份路径。
 * @param document - 字幕文档。
 * @param timing - 单元时间轴。
 * @returns 每个 cue 的起止时间与拼接文本。
 */
export function screenCaptions(document: CaptionDocument, timing: CaptionTiming): CaptionScreen[] {
  assertCaptionDocument(document)
  assertCaptionTiming(timing, document)
  const wordById = new Map(document.words.map(word => [word.id, word]))
  const unitById = new Map(document.units.map(unit => [unit.id, unit]))
  const timeById = new Map(timing.units.map(unit => [unit.unitId, unit]))
  return document.cues.map((cue) => {
    const units = cue.unitIds.map((id) => {
      const unit = unitById.get(id)
      const time = timeById.get(id)
      if (!unit || !time) throw new Error(`cue ${cue.id} 的单元 ${id} 缺少内容或时间（文档 ${document.id}）`)
      return { unit, time }
    })
    const text = units.map(({ unit }) => unit.wordIds.map((id) => {
      const word = wordById.get(id)
      if (!word) throw new Error(`单元 ${unit.id} 的词 ${id} 不存在`)
      return `${word.separatorBefore}${word.text}`
    }).join('')).join('').trimStart()
    return {
      cueId: cue.id,
      start: Math.min(...units.map(({ time }) => time.start)),
      end: Math.max(...units.map(({ time }) => time.end)),
      text,
    }
  })
}

/** 一个词的显示文本与它在整句里的时间。 */
export interface TimedWord {
  readonly text: string
  readonly start: number
  readonly end: number
}

/**
 * 把一句话按词切分并分配时间：词时长与其显示宽度成正比，全程铺满 [start, end]。
 * 中日文按字成词，拉丁文按空格成词，表情按码点整体保留。
 * @param text - 一句话。
 * @param start - 起始秒。
 * @param end - 结束秒。
 * @returns 带时间的词；空文本返回空数组。
 */
export function timeWords(text: string, start: number, end: number): TimedWord[] {
  const cjk = '\u3000-\u30ff\u3400-\u9fff\uff00-\uffef'
  const tokens = text.trim().match(new RegExp(`[${cjk}]|[^\\s${cjk}]+`, 'gu')) ?? []
  if (tokens.length === 0) return []
  const span = Math.max(0, end - start)
  // 按码点长度加权：长词占更多时间，短词也至少分到一个最小份额。
  const weights = tokens.map(token => Math.max(1, Array.from(token).length))
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  let cursor = start
  return tokens.map((token, index) => {
    const duration = span * (weights[index] ?? 1) / total
    const word = { text: token, start: cursor, end: index === tokens.length - 1 ? end : cursor + duration }
    cursor = word.end
    return word
  })
}

/**
 * 按词数把一段纯文本切成 N:M 显示单元，并把连续单元分组为 cue。
 * @param id - 文档 id。
 * @param text - 文本；空白分词，中日文按字符切。
 * @param options - 每单元最大词数与每 cue 最大单元数。
 */
export function documentFromText(
  id: string,
  text: string,
  { wordsPerUnit = 3, unitsPerCue = 3 }: { wordsPerUnit?: number; unitsPerCue?: number } = {},
): CaptionDocument {
  // CJK 与全角字符逐字成词，其余连续非空白串成一词（含拉丁文与表情）。
  const cjk = '\u3000-\u30ff\u3400-\u9fff\uff00-\uffef'
  const tokens = text.trim().match(new RegExp(`[${cjk}]|[^\\s${cjk}]+`, 'gu')) ?? []
  const words: CaptionWord[] = tokens.map((token, index) => ({
    id: `w${index + 1}`,
    text: token,
    separatorBefore: index === 0 ? '' : ' ',
  }))
  const perUnit = Math.max(1, Math.floor(wordsPerUnit))
  const units: CaptionUnit[] = []
  for (let start = 0; start < words.length; start += perUnit) {
    units.push({ id: `u${units.length + 1}`, wordIds: words.slice(start, start + perUnit).map(word => word.id) })
  }
  const perCue = Math.max(1, Math.floor(unitsPerCue))
  const cues: CaptionCue[] = []
  for (let start = 0; start < units.length; start += perCue) {
    cues.push({ id: `c${cues.length + 1}`, unitIds: units.slice(start, start + perCue).map(unit => unit.id) })
  }
  return { id, words, units, cues }
}

/** 由 SRT cue 列表构造文档与时间轴（每个 cue 一个单元）。 */
export function fromSrtCues(
  id: string,
  cues: readonly { readonly text: string; readonly start: number; readonly end: number }[],
): { document: CaptionDocument; timing: CaptionTiming } {
  const words: CaptionWord[] = []
  const units: CaptionUnit[] = []
  const captionCues: CaptionCue[] = []
  const unitTiming: UnitTiming[] = []
  for (const [index, cue] of cues.entries()) {
    const tokens = cue.text.split(/\s+/u).filter(Boolean)
    const wordIds = tokens.map((token, order) => {
      const wordId = `c${index + 1}w${order + 1}`
      words.push({ id: wordId, text: token, separatorBefore: order === 0 ? '' : ' ' })
      return wordId
    })
    const unitId = `c${index + 1}u`
    units.push({ id: unitId, wordIds })
    captionCues.push({ id: `c${index + 1}`, unitIds: [unitId] })
    unitTiming.push({ unitId, start: cue.start, end: cue.end })
  }
  return { document: { id, words, units, cues: captionCues }, timing: { documentId: id, units: unitTiming } }
}
