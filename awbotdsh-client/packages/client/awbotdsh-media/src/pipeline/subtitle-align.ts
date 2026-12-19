/**
 * 字幕与口播稿对齐校正：用编辑距离把 ASR 字幕的时间轴重新分配给稿件行。
 *
 * 移植自 MoneyPrinterTurbo（MIT）app/services/subtitle.py 的相似度、前缀距离、
 * cue 对齐与切分逻辑。ASR 常把一行字幕写成上一行加下一行的开头（漏了逗号），
 * 这里检测这种情况并切分 cue，同时用一组护栏避免错误切分。
 */

/** 一行字幕：[序号, 时间行, 文本]。 */
export type SubtitleItem = readonly [number, string, string]

/** 对齐结果。 */
export interface AlignResult {
  readonly items: SubtitleItem[]
  /** 每一行稿件实际获得的 cue 文本；`null` 表示该 cue 就是稿件行本身。 */
  readonly cueTexts: (string | null)[]
  /** 用掉的 cue 数量。 */
  readonly usedCues: number
  /** 是否出现「cue 同时像两行」的歧义。 */
  readonly tied: boolean
}

/** 带边界检查的取值：索引越界是编程错误，直接抛出而不是返回 undefined。 */
function at<T>(values: readonly T[], index: number): T {
  const value = values[index]
  if (value === undefined) throw new Error(`索引越界：${String(index)}`)
  return value
}

/** 编辑距离（大小写敏感）。 */
export function levenshteinDistance(a: string, b: string): number {
  if (a.length < b.length) return levenshteinDistance(b, a)
  if (b.length === 0) return a.length
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 0; i < a.length; i += 1) {
    const current = [i + 1]
    for (let j = 0; j < b.length; j += 1) {
      current.push(Math.min(at(previous, j + 1) + 1, at(current, j) + 1, at(previous, j) + (a[i] === b[j] ? 0 : 1)))
    }
    previous = current
  }
  return at(previous, b.length)
}

/** `a` 与 `b` 各前缀的编辑距离；第 j 项对应 b[:j]。逐字符小写，索引仍指向原串。 */
function prefixDistances(a: string, b: string): number[] {
  // 按码点迭代（Array.from）避免把代理对拆成两半；小写化可能改变长度，但每个码点仍是一个元素。
  const left = Array.from(a, char => char.toLowerCase())
  const right = Array.from(b, char => char.toLowerCase())
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let i = 0; i < left.length; i += 1) {
    const current = [i + 1]
    for (let j = 0; j < right.length; j += 1) {
      current.push(Math.min(at(previous, j + 1) + 1, at(current, j) + 1, at(previous, j) + (left[i] === right[j] ? 0 : 1)))
    }
    previous = current
  }
  return previous
}

/** 把较短串变成较长串开头所需的最少编辑数。 */
function prefixDistance(a: string, b: string): number {
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a]
  return Math.min(...prefixDistances(shorter, longer))
}

/** 较短串与较长串开头有多相似（0-1）。 */
function prefixSimilarity(a: string, b: string): number {
  const denom = Math.min(a.length, b.length)
  if (denom === 0) return 1
  return 1 - prefixDistance(a, b) / denom
}

/**
 * 整体相似度：1 - 编辑距离 / 较长串长度（大小写折叠后比较）。
 * 两个空串视为完全相同。
 */
export function similarity(a: string, b: string): number {
  const left = a.toLowerCase()
  const right = b.toLowerCase()
  const maxLength = Math.max(left.length, right.length)
  if (maxLength === 0) return 1
  return 1 - levenshteinDistance(left, right) / maxLength
}

/** cue 文本是否同等程度地以两行稿件的开头开始（相差不超过一次编辑）。 */
function startsBothLines(cueText: string, scriptLine: string, otherLine: string): boolean {
  const likeLine = prefixSimilarity(scriptLine, cueText)
  const likeOther = prefixSimilarity(otherLine, cueText)
  const closeEnough = Math.abs(prefixDistance(scriptLine, cueText) - prefixDistance(otherLine, cueText)) <= 1
  return likeLine > 0.8 && likeOther > 0.8 && (likeLine === likeOther || closeEnough)
}

/** 时间行拆成起止字符串。 */
function splitCueTimes(timing: string): [string, string] {
  const [start = '', end = ''] = timing.split('-->', 2)
  return [start.trim(), end.trim()]
}

/** SRT 时间码转秒。 */
function srtTimeToSeconds(value: string): number {
  const [h = '0', m = '0', s = '0'] = value.trim().replace(',', '.').split(':')
  return Number(h) * 3600 + Number(m) * 60 + Number(s)
}

/** 秒转 SRT 时间码：先取整到毫秒再拆分，避免 59.9999 写成 00:00:60,000。 */
export function secondsToSrtTime(seconds: number): string {
  const totalMs = Math.round(Math.max(0, seconds) * 1000)
  const pad = (value: number, size = 2): string => String(Math.floor(value)).padStart(size, '0')
  return `${pad(totalMs / 3_600_000)}:${pad((totalMs % 3_600_000) / 60_000)}:${pad((totalMs % 60_000) / 1000)},${pad(totalMs % 1000, 3)}`
}

/**
 * 在 items[first:last] 拼接文本的第 cutAt 个字符处切分。
 * @returns 切点时间与切点后第一个 cue 的下标；切点在 cue 内部时，该 cue 被替换成从切点时间开始的剩余文本。
 */
function cutCues(items: SubtitleItem[], first: number, last: number, cutAt: number): [string, number] {
  let offset = 0
  let index = first
  while (index < last - 1) {
    const text = (items[index]?.[2] ?? '').trim()
    if (cutAt <= offset + text.length) break
    offset += text.length + 1
    index += 1
  }
  const item = at(items, index)
  const text = item[2].trim()
  const [start, end] = splitCueTimes(item[1])
  const position = Math.min(Math.max(cutAt - offset, 0), text.length)
  const rest = text.slice(position).trim()
  if (!rest) return [end, index + 1]
  const startSeconds = srtTimeToSeconds(start)
  const cutSeconds = startSeconds + (srtTimeToSeconds(end) - startSeconds) * (position / Math.max(1, text.length))
  const cut = secondsToSrtTime(cutSeconds)
  items[index] = [item[0], `${cut} --> ${end}`, rest]
  return [cut, index]
}

/**
 * 当 cue 以 scriptLine 开头、并延续成像 nextScriptLine 时，返回 scriptLine 在 cue 中的结束位置。
 * @returns `[结束位置或 null, 是否为歧义 tie]`。
 */
function endOfScriptLineInCue(
  scriptLine: string,
  cueText: string,
  nextScriptLine: string,
  nextCueText: string,
  lineAfterNext: string,
): [number | null, boolean] {
  if (cueText.length <= scriptLine.length) return [null, false]
  const distances = prefixDistances(scriptLine, cueText)
  const end = distances.indexOf(Math.min(...distances))
  if (end === 0 || similarity(scriptLine, cueText.slice(0, end)) <= 0.8) return [null, false]
  const rest = cueText.slice(end).trim()
  if (!rest) return [null, false]
  let restIsNextLine = false
  if (nextCueText) {
    restIsNextLine = rest.length >= nextScriptLine.length && similarity(rest, nextScriptLine) > 0.8
    const restMatchesNext = restIsNextLine || levenshteinDistance(rest.toLowerCase(), nextScriptLine.toLowerCase()) <= 1
    if (lineAfterNext && startsBothLines(nextCueText, nextScriptLine, lineAfterNext) && restMatchesNext) {
      return [null, true]
    }
  }
  if (prefixSimilarity(rest, nextScriptLine) <= 0.8) return [null, false]
  if (nextCueText && rest.length < nextScriptLine.length && prefixSimilarity(nextScriptLine, nextCueText) >= prefixSimilarity(nextScriptLine, `${rest} ${nextCueText}`)) {
    return [null, false]
  }
  if (restIsNextLine) {
    const likeNextLine = prefixSimilarity(nextScriptLine, nextCueText)
    const likeLineAfterNext = lineAfterNext ? prefixSimilarity(lineAfterNext, nextCueText) : 0
    const nextCueIsCopy = likeNextLine > 0.8 || (nextScriptLine.length > 1 && prefixDistance(nextScriptLine, nextCueText) <= 1)
    if (nextCueIsCopy && likeNextLine >= likeLineAfterNext) return [null, false]
  }
  return [end, false]
}

/**
 * 依次把每一行稿件的文本匹配到 cue 上。
 * @param scriptLines - 稿件行。
 * @param subtitleItems - 字幕条目。
 * @param withCuts - 是否切分「一行 cue 装了两行」的 cue。
 */
function align(scriptLines: readonly string[], subtitleItems: readonly SubtitleItem[], withCuts: boolean): AlignResult {
  const items = [...subtitleItems]
  const out: SubtitleItem[] = []
  const cueTexts: (string | null)[] = []
  let scriptIndex = 0
  let subtitleIndex = 0
  let tied = false
  while (scriptIndex < scriptLines.length && subtitleIndex < items.length) {
    const scriptLine = at(scriptLines, scriptIndex).trim()
    const subtitleLine = (items[subtitleIndex]?.[2] ?? '').trim()
    if (scriptLine === subtitleLine) {
      out.push(at(items, subtitleIndex))
      cueTexts.push(null)
      scriptIndex += 1
      subtitleIndex += 1
      continue
    }
    let combined = subtitleLine
    const [startTime, initialEnd] = splitCueTimes(at(items, subtitleIndex)[1])
    let endTime = initialEnd
    let nextIndex = subtitleIndex + 1
    while (nextIndex < items.length) {
      const nextText = (items[nextIndex]?.[2] ?? '').trim()
      if (similarity(scriptLine, `${combined} ${nextText}`) > similarity(scriptLine, combined)) {
        combined = `${combined} ${nextText}`
        endTime = splitCueTimes(at(items, nextIndex)[1])[1]
        nextIndex += 1
      } else break
    }
    if (withCuts && scriptIndex + 1 < scriptLines.length) {
      const nextCueText = nextIndex < items.length ? (items[nextIndex]?.[2] ?? '').trim() : ''
      const lineAfterNext = scriptIndex + 2 < scriptLines.length ? at(scriptLines, scriptIndex + 2).trim() : ''
      const [lineEnd, tie] = endOfScriptLineInCue(scriptLine, combined, at(scriptLines, scriptIndex + 1).trim(), nextCueText, lineAfterNext)
      tied = tied || tie
      if (lineEnd !== null) {
        const [cutTime, afterCut] = cutCues(items, subtitleIndex, nextIndex, lineEnd)
        endTime = cutTime
        nextIndex = afterCut
        combined = combined.slice(0, lineEnd).trim()
      }
    }
    out.push([out.length + 1, `${startTime} --> ${endTime}`, scriptLine])
    cueTexts.push(combined)
    scriptIndex += 1
    subtitleIndex = nextIndex
  }
  return { items: out, cueTexts, usedCues: subtitleIndex, tied }
}

/** 稿件行与它获得的 cue 开头有多相似（cue 为 null 时为 1）。 */
function startSimilarity(scriptLine: string, cueText: string | null): number {
  if (cueText === null) return 1
  return 1 - Math.min(...prefixDistances(scriptLine, cueText)) / Math.max(1, scriptLine.length)
}

/** 稿件行是否与 cue 开头超过 80% 相似。 */
function startsItsCues(scriptLine: string, cueText: string | null): boolean {
  return startSimilarity(scriptLine, cueText) > 0.8
}

/** 切分没有让任何原本匹配的稿件行变得更差。 */
function keepsEveryMatch(
  scriptLines: readonly string[],
  cueTexts: readonly (string | null)[],
  cutCueTexts: readonly (string | null)[],
): boolean {
  for (let index = 0; index < scriptLines.length; index += 1) {
    const cutText = cutCueTexts[index] ?? null
    const cueText = cueTexts[index] ?? null
    if (cutText === null || cutText === cueText) continue
    const line = at(scriptLines, index).trim()
    const matched = cueText === null ? 1 : similarity(line, cueText)
    if (matched > 0.8 && similarity(line, cutText) < matched) return false
    const started = startSimilarity(line, cueText)
    if (started > 0.8 && startSimilarity(line, cutText) < started) return false
  }
  return true
}

/** 解析 SRT 文本为条目；坏块跳过。 */
export function parseSrt(content: string): SubtitleItem[] {
  const blocks = content.replace(/^\uFEFF/u, '').trim().split(/\n{2,}/)
  const items: SubtitleItem[] = []
  for (const block of blocks) {
    const lines = block.split('\n')
    const timingIndex = lines.findIndex(line => line.includes('-->'))
    if (timingIndex < 0) continue
    const text = lines.slice(timingIndex + 1).join('\n').trim()
    if (!text) continue
    items.push([items.length + 1, at(lines, timingIndex).trim(), text])
  }
  return items
}

/** 把 SRT 文本序列化回标准格式。 */
export function formatSrt(items: readonly SubtitleItem[]): string {
  return items.map((item, index) => `${index + 1}\n${item[1]}\n${item[2]}\n`).join('\n')
}

/** 稿件预处理：去掉 Markdown 分隔线、纯符号行与下划线，逐行 trim。 */
export function normalizeScript(script: string): string[] {
  return script
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/_/g, '').trim())
    .filter(line => line !== '' && /[_\p{L}\p{N}]/u.test(line))
}

/**
 * 校正字幕：用稿件行重排 cue 时间。
 * @param srt - ASR 产出的 SRT。
 * @param script - 口播稿。
 * @param options - `cutCues` 是否允许切分 cue（默认 true）。
 * @returns 校正后的 SRT；无需改动或对齐不可靠时返回 null（保留原文）。
 */
export function correctSubtitle(srt: string, script: string, options: { cutCues?: boolean } = {}): string | null {
  const items = parseSrt(srt)
  const scriptLines = normalizeScript(script)
  if (items.length === 0 || scriptLines.length === 0) return null
  const plain = align(scriptLines, items, false)
  let result = plain
  if (options.cutCues !== false) {
    const cut = align(scriptLines, items, true)
    // 只有在没有歧义、所有行都有 cue、没有浪费 cue、并且没有让任何匹配变差时才采用切分结果。
    const safe = !cut.tied
      && cut.items.length === scriptLines.length
      && cut.usedCues >= plain.usedCues
      && cut.items.every((item, index) => startsItsCues(item[2], cut.cueTexts[index] ?? null))
      && keepsEveryMatch(scriptLines, plain.cueTexts, cut.cueTexts)
    if (safe) result = cut
  }
  // 稿件行比 cue 多：时间轴不够分，保留原字幕，避免输出零长度的不可展示字幕。
  if (result.items.length < scriptLines.length) return null
  const changed = result.cueTexts.some(text => text !== null)
  return changed ? formatSrt(result.items) : null
}
