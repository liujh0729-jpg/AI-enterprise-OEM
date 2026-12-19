/**
 * 字幕排版引擎（纯函数，无第三方依赖）。
 *
 * 排版规则移植自 AutoClip（MIT）：一行字幕的宽度按「全角字符算 1、拉丁字符算
 * 0.55」计；先按标点把一句切成小句，能放下的小句合并成行；小句超宽时在自然
 * 连接处断开（中文在「的/了/着」后、「和/在/但」前，拉丁文在空格处）；行首不
 * 出现收尾标点、行尾不出现开头标点（避头尾）；日文小假名与长音符不放在行首；
 * 屏幕时间按显示宽度分配。
 */

/** 全角字符：CJK 标点、假名、汉字与全角形式（各占一格，书写时不加空格）。 */
const CJK = /[\u3000-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/u
/** 谚文音节同样是全角，但通常以空格分词，不参与 CJK 的合并规则。 */
const HANGUL = /[\uac00-\ud7a3]/u
/** 组合符号（重音、浊音点等）不占宽度。 */
const MARK = /[\p{Mn}\p{Me}]/u
/** 数字里的逗号、冒号属于数字本身（1,000、10:30），不是小句边界。 */
const CLAUSE = /(?:[^，。！？!?；;、,：:]|(?<=\d)[,:：](?=\d))+[，。！？!?；;、,：:]*/gu
const NUMBER = /\d+(?:[,:：]\d+)+/gu
/** 在这些字之后断行最自然。 */
const AFTER = new Set('的了着过地得们吗呢吧啊')
/** 在这些字之前断行最自然。 */
const BEFORE = new Set('和与及在把被就而但又还也都让对从向为')
/** 避头尾：收尾标点不放行首。 */
const NO_LINE_START = new Set('，。！？、；：,.!?;:」』）)]}〉》】»')
/** 避头尾：开头标点不放行尾。 */
const NO_LINE_END = new Set('「『（([〈《【«¿¡')
/** 日文「行头禁则」：小假名、长音符与叠字符号跟着前一个字走。 */
const KANA_NO_LINE_START = new Set('ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶーゝゞヽヾ々')
/** 英文断行时避免把功能词单独留在行尾。 */
const FUNCTION_WORDS = new Set(['a', 'an', 'the', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'at', 'by', 'as', 'from'])

/** 折行选项。 */
export interface WrapOptions {
  /** 单行最大显示宽度：全角字符 1、拉丁字符 0.55。 */
  readonly maxWidth: number
}

/** 一条待排版的字幕（文本 + 时间轴，秒）。 */
export interface ScreenCue {
  readonly text: string
  readonly startSec: number
  readonly endSec: number
}

/** 一屏字幕：最多若干行，带分配后的时间轴。 */
export interface CaptionScreen {
  readonly lines: readonly string[]
  readonly startSec: number
  readonly endSec: number
}

/** 屏幕排版选项。 */
export interface ScreenOptions extends WrapOptions {
  /** 每屏最多行数，默认 2。 */
  readonly maxRows?: number
}

/** 双语 cue 的拆分结果；`secondary` 只在含两种文字系统时出现。 */
export interface BilingualCue {
  readonly primary: string
  readonly secondary?: string
}

/** 文字系统表：顺序即平票时的优先级（假名 / 谚文在汉字之前单列）。 */
const SCRIPTS: ReadonlyArray<readonly [string, RegExp]> = [
  ['kana', /[\u3040-\u30ff\u31f0-\u31ff]/gu],
  ['hangul', /[\uac00-\ud7a3\u1100-\u11ff]/gu],
  ['han', /[\u3400-\u9fff\uf900-\ufaff]/gu],
  ['cyrillic', /[\u0400-\u04ff]/gu],
  ['arabic', /[\u0600-\u06ff\u0750-\u077f]/gu],
  ['devanagari', /[\u0900-\u097f]/gu],
  ['thai', /[\u0e00-\u0e7f]/gu],
  ['latin', /[A-Za-z\u00c0-\u024f]/gu],
]

/**
 * 显示宽度：全角字符（汉字、假名、谚文、全角标点）算 1，其余算 0.55，组合符号算 0。
 * @param text - 任意文本。
 * @returns 以「全角格」为单位的宽度。
 */
export function displayWidth(text: string): number {
  let total = 0
  for (const char of text) {
    if (MARK.test(char)) continue
    total += CJK.test(char) || HANGUL.test(char) ? 1 : 0.55
  }
  return total
}

/** 切点前的最后一个词（小写，去掉阿拉伯文变音符），用于功能词判断。 */
function wordBefore(text: string, index: number): string {
  let end = index
  while (end > 0 && text[end - 1] === ' ') end -= 1
  let start = end
  while (start > 0) {
    const char = text[start - 1] ?? ''
    if (CJK.test(char) || !/[\p{L}\p{N}'’]/u.test(char)) break
    start -= 1
  }
  return text.slice(start, end).toLowerCase()
}

/**
 * 把切点移出数字：切在数字中间时，整段数字放得下就移到数字前，否则移到数字内的分隔符后。
 */
function outOfNumber(text: string, cut: number, limit: number): number {
  for (const match of text.matchAll(NUMBER)) {
    const start = match.index
    const end = start + match[0].length
    if (start < cut && cut < end) {
      let head = start
      while (head > 0 && NO_LINE_END.has(text[head - 1] ?? '')) head -= 1
      if (displayWidth(text.slice(head, end)) <= limit) return head === 0 ? end : head
      const separators = [...text.slice(0, cut).matchAll(/[,:：]/gu)]
        .map(entry => entry.index + 1)
        .filter(position => position > start)
      return separators[separators.length - 1] ?? cut
    }
  }
  return cut
}

/**
 * 超宽小句的切点：不超过 limit 的最自然的连接处。
 * 优先级：空格（且空格前不是功能词）> 的/了/着后或和/在/但前 > 任意两个全角字符之间。
 */
function cutClause(text: string, limit: number): number {
  let best: number | null = null
  let bestRank: number | null = null
  let acc = 0
  for (let index = 0; index < text.length - 1; index += 1) {
    const char = text[index] ?? ''
    acc += displayWidth(char)
    if (acc > limit) break
    const next = text[index + 1] ?? ''
    if (MARK.test(next) || NO_LINE_START.has(next) || KANA_NO_LINE_START.has(next) || NO_LINE_END.has(char)) continue
    let rank: number
    if (char === ' ') rank = FUNCTION_WORDS.has(wordBefore(text, index)) ? 5 : 0
    else if (AFTER.has(char) || BEFORE.has(next)) rank = 1
    else if (CJK.test(char) && CJK.test(next)) rank = 3
    else continue
    if (bestRank === null || rank < bestRank || (rank === bestRank && acc >= limit * 0.5)) {
      best = index + 1
      bestRank = rank
    }
  }
  if (best !== null) return outOfNumber(text, best, limit)
  // 没有自然连接处（连续的无空格拉丁串）：按宽度硬切，并留出浮点误差。
  acc = 0
  for (let index = 0; index < text.length; index += 1) {
    acc += displayWidth(text[index] ?? '')
    if (acc > limit + 1e-9) return outOfNumber(text, Math.max(1, index), limit)
  }
  return text.length
}

/** 两段文本拼接处是否需要空格：两侧都不是全角字符时加一个空格。 */
function joiner(left: string, right: string): string {
  const tail = left.slice(-1)
  const head = right.slice(0, 1)
  return tail !== '' && head !== '' && !CJK.test(tail) && !CJK.test(head) ? ' ' : ''
}

/** 避头尾：把行首的收尾标点挪回上一行，把行尾的开头标点挪到下一行（放得下时）。 */
function kinsoku(lines: readonly string[], limit: number): string[] {
  const out = lines.filter(line => line !== '')
  let index = 1
  while (index < out.length) {
    const line = out[index] ?? ''
    if (line !== '' && NO_LINE_START.has(line[0] ?? '')) {
      let take = 0
      while (take < line.length && NO_LINE_START.has(line[take] ?? '')) take += 1
      const chunk = line.slice(0, take)
      const previous = out[index - 1] ?? ''
      if (displayWidth(previous + chunk) <= limit + 1e-6) {
        out[index - 1] = previous + chunk
        out[index] = line.slice(take)
        if (out[index] === '') {
          out.splice(index, 1)
          continue
        }
        continue
      }
    }
    const previous = out[index - 1] ?? ''
    if (previous !== '' && NO_LINE_END.has(previous.slice(-1))) {
      const opener = previous.slice(-1)
      if (displayWidth(opener + line) <= limit + 1e-6) {
        out[index - 1] = previous.slice(0, -1)
        out[index] = opener + line
        if (out[index - 1] === '') {
          out.splice(index - 1, 1)
          continue
        }
        continue
      }
    }
    index += 1
  }
  return out.filter(line => line !== '')
}

/** 孤词回拉：行尾只剩一个拉丁词时，从上一行借一个词下来，两行都不超宽才改。 */
function avoidOrphan(lines: readonly string[], limit: number): string[] {
  if (lines.length < 2) return [...lines]
  const out = [...lines]
  const last = out[out.length - 1] ?? ''
  const previous = out[out.length - 2] ?? ''
  const lastWords = last.split(' ').filter(Boolean)
  const previousWords = previous.split(' ').filter(Boolean)
  if (lastWords.length !== 1 || CJK.test(lastWords[0]?.slice(0, 1) ?? '') || previousWords.length < 2) return out
  const head = previousWords.slice(0, -1).join(' ')
  const tail = `${previousWords[previousWords.length - 1] ?? ''} ${last}`.trim()
  if (displayWidth(head) <= limit + 1e-6 && displayWidth(tail) <= limit + 1e-6) {
    out[out.length - 2] = head
    out[out.length - 1] = tail
  }
  return out
}

/**
 * 按显示宽度折行：先按标点切小句，超宽小句在自然连接处再切，最后做避头尾与孤词回拉。
 * 文本里已有的换行是硬断行，各段独立折行、不会跨段合并。
 * @param text - 一行或多行字幕文本。
 * @param options - `maxWidth` 为单行最大显示宽度。
 * @returns 不超过 `maxWidth` 的行数组；空文本返回空数组。
 */
export function wrapCaption(text: string, options: WrapOptions): string[] {
  const limit = Math.max(1, options.maxWidth)
  return text
    .split(/\r?\n/u)
    .map(segment => segment.trim())
    .filter(segment => segment !== '')
    .flatMap(segment => wrapSegment(segment, limit))
}

/** 单段（不含换行）文本的折行实现。 */
function wrapSegment(text: string, limit: number): string[] {
  const pieces: string[] = []
  for (const match of text.matchAll(CLAUSE)) {
    let clause = match[0].trim()
    while (clause !== '' && displayWidth(clause) > limit) {
      const cut = cutClause(clause, limit)
      const head = clause.slice(0, cut).trim()
      if (head !== '') pieces.push(head)
      const tail = clause.slice(Math.max(cut, 1)).trim()
      if (tail === clause) break
      clause = tail
    }
    if (clause !== '') pieces.push(clause)
  }
  const lines: string[] = []
  for (const piece of pieces) {
    const last = lines[lines.length - 1]
    if (last !== undefined && displayWidth(last + joiner(last, piece) + piece) <= limit) {
      lines[lines.length - 1] = last + joiner(last, piece) + piece
    } else {
      lines.push(piece)
    }
  }
  return avoidOrphan(kinsoku(lines, limit), limit)
}

/**
 * 把一组 cue 排成屏幕：每条 cue 先折行，再按 `maxRows` 分行成屏，
 * 并把该 cue 的时长按各屏显示宽度成比例分配。
 * @param cues - 带时间轴的字幕；空文本的 cue 被跳过。
 * @param options - `maxWidth` 行宽、`maxRows` 每屏最多行数（默认 2）。
 * @returns 按时间顺序排列的屏幕数组。
 */
export function layoutScreens(cues: readonly ScreenCue[], options: ScreenOptions): CaptionScreen[] {
  const maxRows = Math.max(1, Math.floor(options.maxRows ?? 2))
  const screens: CaptionScreen[] = []
  for (const cue of cues) {
    const lines = wrapCaption(cue.text, { maxWidth: options.maxWidth })
    if (lines.length === 0) continue
    const rows: string[][] = []
    for (let index = 0; index < lines.length; index += maxRows) rows.push(lines.slice(index, index + maxRows))
    const weights = rows.map(row => Math.max(displayWidth(row.join('')), 1))
    const total = weights.reduce((sum, weight) => sum + weight, 0)
    const span = Math.max(0, cue.endSec - cue.startSec)
    let cursor = cue.startSec
    for (const [index, row] of rows.entries()) {
      const isLast = index === rows.length - 1
      const end = isLast ? Math.max(cursor, cue.endSec) : cursor + span * (weights[index] ?? 0) / total
      screens.push({ lines: row, startSec: cursor, endSec: end })
      cursor = end
    }
  }
  return screens
}

/** 一行的主文字系统；无字母时返回 null。 */
function dominantScript(line: string): string | null {
  const counts = SCRIPTS
    .map(([name, pattern]) => [name, [...line.matchAll(pattern)].length] as const)
    .filter(([, count]) => count > 0)
  if (counts.length === 0) return null
  const countOf = (name: string): number => counts.find(([script]) => script === name)?.[1] ?? 0
  const han = countOf('han')
  const latin = countOf('latin')
  // 日文混用假名与汉字：有假名就归为日文，才能与中文行区分。
  if (countOf('kana') > 0 && countOf('kana') + han >= latin) return 'kana'
  if (countOf('hangul') > 0 && countOf('hangul') + han >= latin) return 'hangul'
  return counts.reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0]
}

/** 同一文字系统块的行拼接：中日泰文不加空格，其余用空格。 */
function joinBlock(lines: readonly string[], script: string | null): string {
  const clean = lines.map(line => line.trim()).filter(line => line !== '')
  if (clean.length <= 1) return clean[0] ?? ''
  return script === 'han' || script === 'kana' || script === 'thai' ? clean.join('') : clean.join(' ')
}

/**
 * 拆分双语 cue：多行文本按主文字系统分成连续块，恰好两块且文字系统不同时
 * 返回 primary / secondary；单语或日文（汉字 + 假名）混排原样返回 primary。
 * @param text - cue 文本，可含换行。
 * @returns `{ primary }` 或 `{ primary, secondary }`。
 */
export function splitBilingualCue(text: string): BilingualCue {
  const stripped = text.trim()
  const lines = stripped.split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '')
  if (lines.length < 2) return { primary: stripped }
  const blocks: Array<{ script: string | null; lines: string[] }> = []
  for (const line of lines) {
    const script = dominantScript(line)
    const last = blocks[blocks.length - 1]
    if (last !== undefined && (script === null || last.script === script)) last.lines.push(line)
    else if (last !== undefined && last.script === null) {
      last.script = script
      last.lines.push(line)
    } else blocks.push({ script, lines: [line] })
  }
  const first = blocks[0]
  const second = blocks[1]
  if (blocks.length === 2 && first !== undefined && second !== undefined
    && first.script !== null && second.script !== null && first.script !== second.script
    && !(first.script === 'han' && second.script === 'kana') && !(first.script === 'kana' && second.script === 'han')) {
    const primary = joinBlock(first.lines, first.script)
    const secondary = joinBlock(second.lines, second.script)
    if (primary !== '' && secondary !== '' && primary !== secondary) return { primary, secondary }
  }
  return { primary: stripped }
}
