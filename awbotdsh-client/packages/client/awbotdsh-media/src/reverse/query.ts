/**
 * 证据目录的只读查询：在已有证据（E）里按时间范围取镜头、字幕、声音与画面条目，
 * 以及镜像参考 CLI 的分发器。
 *
 * 这里只读不写、不取媒材：所有数值都来自 E 里已写好的证据文件，坏文件返回可读
 * 错误（点名文件），缺 visual.json 视为空结果并附一句说明。每条结果都有界：
 * 文本入口最多 {@link MAX_QUERY_CHARS} 字，超出时截断并注明。
 *
 * @module reverse/query
 */
import { openEvidenceDir, type EvidenceDir } from './evidence-dir.js'

/** 查询结果文本的上限（字符）。 */
export const MAX_QUERY_CHARS = 12_000

/** 短语与字幕段允许搜索的最大长度：拆分与折叠不放大单个片段。 */
export const MAX_SEARCH_TEXT = 65_536

/** 支持的范围查询子命令。 */
export const QUERY_SUBCOMMANDS = ['shots', 'transcript', 'audio', 'visual', 'captions', 'summary'] as const

/** 子命令名。 */
export type QuerySubcommand = typeof QUERY_SUBCOMMANDS[number]

/** 一次范围查询的结果：成功给值，失败给可读错误。 */
export type QueryResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string }

/** 时间范围（秒）：闭开区间 [start, end)，默认整条片子。 */
export interface TimeRange {
  readonly start: number
  readonly end: number
}

/** 镜头表的一行：索引、起止、入转场与时长。 */
export interface ShotRow {
  readonly index: number
  readonly start: number
  readonly end: number
  readonly transition: string
  readonly duration: number
}

/** 字幕段。 */
export interface TranscriptSegment {
  readonly start: number
  readonly end: number
  readonly text: string
}

/** 短语命中的一段字幕：整段原文与时间，不给词级时间。 */
export interface TranscriptMatch {
  readonly start: number
  readonly end: number
  readonly text: string
}

/** queryTranscript 的选项。 */
export interface TranscriptQueryOptions {
  /** 字面短语（大小写不敏感）；不给则按范围列出。 */
  readonly contains?: string
  readonly start?: number
  readonly end?: number
  /** 一并返回句级时间（sentences 字段）。 */
  readonly sentences?: boolean
  /** 一并返回章节（chapters 字段或 manifest 的 chapters）。 */
  readonly chapters?: boolean
}

/** queryTranscript 的结果。 */
export interface TranscriptQuery {
  /** 范围内（且命中短语）的字幕段。 */
  readonly segments: readonly TranscriptSegment[]
  /** 短语命中：整段原文与时间。 */
  readonly matches: readonly TranscriptMatch[]
  /** 短语跨段时点名相邻的两段（拼接后才命中的情况）。 */
  readonly crossSegment: readonly string[]
  /** 全文 text（若有）。 */
  readonly text?: string
  readonly sentences?: ReadonlyArray<TranscriptSegment>
  readonly chapters?: ReadonlyArray<{ readonly start: number; readonly end: number; readonly title?: string }>
}

/** queryAudio 的结果：范围内的响度、速度、节拍、onset 与静音。 */
export interface AudioQuery {
  /** 整条片子的标量读数（响度、速度、置信度等）。 */
  readonly whole: Readonly<Record<string, unknown>>
  readonly tempo: number | null
  readonly beats: readonly number[]
  readonly onsets: readonly number[]
  readonly silences: ReadonlyArray<readonly [number, number]>
  /** 每秒的 [秒, 能量 dB, 亮度 Hz] 三元组。 */
  readonly seconds: ReadonlyArray<readonly [number, number, number]>
}

/** queryVisual 的结果：范围内的调色板变化与重复画面。 */
export interface VisualQuery {
  /** 调色板变化点 [时间, 说明]。 */
  readonly changes: ReadonlyArray<readonly [number, string]>
  /** 与范围相交的调色板段。 */
  readonly palettes: ReadonlyArray<Record<string, unknown>>
  /** 重复画面条目（stretches 已按范围过滤）。 */
  readonly repeats: ReadonlyArray<Record<string, unknown>>
  /** 缺文件等情况的说明（不是错误）。 */
  readonly notes: readonly string[]
}

function isRecord (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finite (value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function fail<T> (error: string): QueryResult<T> {
  return { ok: false, error }
}

/** 闭开区间重叠：x < end 且 y > start。 */
function overlaps (x: number, y: number, range: TimeRange): boolean {
  return x < range.end && y > range.start
}

/** 把可选的起止变成合法范围：校验 0 <= start < end，默认整条片子。 */
function normalizeRange (start: number | undefined, end: number | undefined, duration: number): QueryResult<TimeRange> {
  const a = start ?? 0
  const b = Math.min(end ?? duration, duration)
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || a >= b) {
    return fail(`范围不合法：需要 0 <= start < end <= ${duration} 秒（收到 ${a}..${b}）`)
  }
  return { ok: true, value: { start: a, end: b } }
}

/** 打开证据目录；失败时把错误前缀成一句可读的话。 */
async function open (root: string): Promise<QueryResult<EvidenceDir>> {
  const opened = await openEvidenceDir(root)
  if (!opened.ok) return fail(`证据目录不可用：${opened.error}`)
  return { ok: true, value: opened.value }
}

/** 读一个 JSON 证据文件并校验为对象；坏文件点名文件。 */
async function readObject (dir: EvidenceDir, name: 'audio' | 'visual' | 'transcript' | 'finish'): Promise<QueryResult<Record<string, unknown>>> {
  const read = await dir.readJson(name)
  if (!read.ok) return fail(`${name}.json：${read.error}`)
  return { ok: true, value: read.value }
}

/**
 * 取与范围相交的镜头（含索引、起止、入转场与时长）。
 * @param dir - 证据目录。
 * @param start - 范围起点（秒，默认 0）。
 * @param end - 范围终点（秒，默认整条片子；超出时长按时长算）。
 */
export async function queryShots (dir: string, start?: number, end?: number): Promise<QueryResult<readonly ShotRow[]>> {
  const opened = await open(dir)
  if (!opened.ok) return opened
  const evidence = opened.value
  const range = normalizeRange(start, end, evidence.manifest.duration)
  if (!range.ok) return range
  const shots = await evidence.readShots()
  if (!shots.ok) return fail(`shots.json：${shots.error}`)
  const rows = shots.value
    .filter(shot => overlaps(shot.start, shot.end, range.value))
    .map(shot => ({
      index: shot.index,
      start: shot.start,
      end: shot.end,
      transition: shot.transition,
      duration: Math.round((shot.end - shot.start) * 1000) / 1000,
    }))
  return { ok: true, value: rows }
}

/** 折叠空白并转小写；超长文本拒绝，避免临时字符串失控。 */
function searchText (text: string): string {
  if (text.length > MAX_SEARCH_TEXT) throw new Error(`搜索短语与字幕段必须在 ${MAX_SEARCH_TEXT} 字符以内`)
  return text.split(/\s+/).filter(part => part !== '').join(' ').toLowerCase()
}

/** 把未知值解析成一条字幕段；坏形状返回 undefined。 */
function toSegment (value: unknown): TranscriptSegment | undefined {
  if (!isRecord(value) || !finite(value['start']) || !finite(value['end']) || typeof value['text'] !== 'string') return undefined
  if (value['start'] < 0 || value['end'] < value['start']) return undefined
  return { start: value['start'], end: value['end'], text: value['text'] }
}

/**
 * 读 transcript.json：按范围取字幕段；给了 `contains` 时做字面、大小写不敏感的
 * 短语搜索，返回整段原文与时间（绝不给词级时间），短语只有跨段拼接才命中时点名两段。
 * @param dir - 证据目录。
 * @param options - 短语、范围与是否附带句级/章节时间。
 */
export async function queryTranscript (dir: string, options: TranscriptQueryOptions = {}): Promise<QueryResult<TranscriptQuery>> {
  const opened = await open(dir)
  if (!opened.ok) return opened
  const evidence = opened.value
  const range = normalizeRange(options.start, options.end, evidence.manifest.duration)
  if (!range.ok) return range
  const data = await readObject(evidence, 'transcript')
  if (!data.ok) return data
  const value = data.value

  const rawSegments = value['segments']
  if (rawSegments !== undefined && !Array.isArray(rawSegments)) return fail('transcript.json：segments 必须是数组')
  const segments: TranscriptSegment[] = []
  for (const [i, item] of (rawSegments ?? []).entries()) {
    const segment = toSegment(item)
    if (segment === undefined) return fail(`transcript.json：第 ${i + 1} 段需要 start/end 数字且 0 <= start <= end，text 为字符串`)
    segments.push(segment)
  }
  const inRange = segments.filter(segment => overlaps(segment.start, segment.end, range.value) || (segment.start >= range.value.start && segment.start < range.value.end))

  let phrase: string | undefined
  if (options.contains !== undefined) {
    try {
      phrase = searchText(options.contains)
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error))
    }
    if (phrase === '') return fail('--contains 需要非空短语')
  }

  const matches: TranscriptMatch[] = []
  const crossSegment: string[] = []
  if (phrase !== undefined) {
    for (const segment of inRange) {
      if (searchText(segment.text).includes(phrase)) matches.push({ start: segment.start, end: segment.end, text: segment.text })
    }
    for (let i = 0; i + 1 < inRange.length; i += 1) {
      const left = inRange[i]
      const right = inRange[i + 1]
      if (left === undefined || right === undefined) continue
      const joined = searchText(left.text + ' ' + right.text)
      if (!joined.includes(phrase)) continue
      if (searchText(left.text).includes(phrase) || searchText(right.text).includes(phrase)) continue
      crossSegment.push(`短语「${options.contains ?? ''}」跨段：${left.start.toFixed(2)}–${left.end.toFixed(2)}「${left.text}」+ ${right.start.toFixed(2)}–${right.end.toFixed(2)}「${right.text}」`)
    }
  }

  const result: {
    segments: readonly TranscriptSegment[]
    matches: readonly TranscriptMatch[]
    crossSegment: readonly string[]
    text?: string
    sentences?: ReadonlyArray<TranscriptSegment>
    chapters?: ReadonlyArray<{ start: number; end: number; title?: string }>
  } = {
    segments: phrase === undefined ? inRange : [],
    matches,
    crossSegment,
  }
  if (phrase === undefined && typeof value['text'] === 'string') result.text = value['text']
  if (options.sentences === true) {
    const sentences: TranscriptSegment[] = []
    for (const item of Array.isArray(value['sentences']) ? value['sentences'] : []) {
      const sentence = toSegment(item)
      if (sentence === undefined) return fail('transcript.json：sentences 每项需要 start/end 数字与 text')
      if (overlaps(sentence.start, sentence.end, range.value)) sentences.push(sentence)
    }
    result.sentences = sentences
  }
  if (options.chapters === true) {
    const source = Array.isArray(value['chapters']) ? value['chapters'] : (evidence.manifest.chapters ?? [])
    const chapters: Array<{ start: number; end: number; title?: string }> = []
    for (const item of source) {
      if (!isRecord(item) || !finite(item['start']) || !finite(item['end'])) return fail('chapters 每项需要 start/end 数字')
      if (!overlaps(item['start'], item['end'], range.value)) continue
      const chapter: { start: number; end: number; title?: string } = { start: item['start'], end: item['end'] }
      if (typeof item['title'] === 'string') chapter.title = item['title']
      chapters.push(chapter)
    }
    result.chapters = chapters
  }
  return { ok: true, value: result }
}

/** 取范围内的数字列表（标记时间点）。 */
function marks (value: unknown, range: TimeRange): number[] {
  return (Array.isArray(value) ? value : []).filter((t): t is number => finite(t) && t >= range.start && t < range.end)
}

/**
 * 读 audio.json：范围内的响度、速度、节拍、onset、静音与每秒能量/亮度。
 * @param dir - 证据目录。
 * @param start - 范围起点（秒，默认 0）。
 * @param end - 范围终点（秒，默认整条片子）。
 */
export async function queryAudio (dir: string, start?: number, end?: number): Promise<QueryResult<AudioQuery>> {
  const opened = await open(dir)
  if (!opened.ok) return opened
  const evidence = opened.value
  const range = normalizeRange(start, end, evidence.manifest.duration)
  if (!range.ok) return range
  const data = await readObject(evidence, 'audio')
  if (!data.ok) return data
  const value = data.value
  if (value['error'] !== undefined) return fail(`audio.json：${String(value['error'])}`)
  const b = range.value
  for (const key of ['beats', 'onsets', 'silence', 'energy_db_per_s', 'brightness_hz']) {
    if (value[key] !== undefined && !Array.isArray(value[key])) return fail(`audio.json：${key} 必须是数组`)
  }
  const silences: Array<readonly [number, number]> = []
  for (const item of Array.isArray(value['silence']) ? value['silence'] : []) {
    if (!Array.isArray(item) || !finite(item[0]) || !finite(item[1]) || item[1] < item[0]) return fail('audio.json：silence 每项需要 [start, end] 且 start <= end')
    if (overlaps(item[0], item[1], b)) silences.push([item[0], item[1]])
  }
  const energy = Array.isArray(value['energy_db_per_s']) ? value['energy_db_per_s'] : []
  const brightness = Array.isArray(value['brightness_hz']) ? value['brightness_hz'] : []
  const seconds: Array<readonly [number, number, number]> = []
  for (let i = 0; i < energy.length; i += 1) {
    if (!overlaps(i, i + 1, b)) continue
    const e = energy[i]
    const h = brightness[i] ?? 0
    if (!finite(e) || !finite(h)) return fail('audio.json：energy_db_per_s 与 brightness_hz 必须每秒一个数字')
    seconds.push([i, e, h])
  }
  const whole: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (!Array.isArray(item)) whole[key] = item
  }
  return {
    ok: true,
    value: {
      whole,
      tempo: finite(value['tempo']) ? value['tempo'] : null,
      beats: marks(value['beats'], b),
      onsets: marks(value['onsets'], b),
      silences,
      seconds,
    },
  }
}

/**
 * 读 visual.json：范围内的调色板变化、相交的调色板段与重复画面。
 * 文件不存在时返回空结果并附一句说明（不是错误）。
 * @param dir - 证据目录。
 * @param start - 范围起点（秒，默认 0）。
 * @param end - 范围终点（秒，默认整条片子）。
 */
export async function queryVisual (dir: string, start?: number, end?: number): Promise<QueryResult<VisualQuery>> {
  const opened = await open(dir)
  if (!opened.ok) return opened
  const evidence = opened.value
  const range = normalizeRange(start, end, evidence.manifest.duration)
  if (!range.ok) return range
  const b = range.value
  if (!(await evidence.has('visual'))) {
    return { ok: true, value: { changes: [], palettes: [], repeats: [], notes: ['尚无 visual.json：先跑画面测量再查调色板与重复画面。'] } }
  }
  const data = await readObject(evidence, 'visual')
  if (!data.ok) return data
  const value = data.value
  for (const key of ['palette_boundaries', 'palettes', 'repeats']) {
    if (value[key] !== undefined && !Array.isArray(value[key])) return fail(`visual.json：${key} 必须是数组`)
  }
  const changes: Array<readonly [number, string]> = []
  for (const item of Array.isArray(value['palette_boundaries']) ? value['palette_boundaries'] : []) {
    if (!Array.isArray(item) || !finite(item[0])) return fail('visual.json：palette_boundaries 每项需要 [time, label]')
    if (item[0] < b.start || item[0] >= b.end) continue
    changes.push([item[0], typeof item[1] === 'string' ? item[1] : String(item[1] ?? '')])
  }
  const palettes: Array<Record<string, unknown>> = []
  for (const item of Array.isArray(value['palettes']) ? value['palettes'] : []) {
    if (!isRecord(item) || !finite(item['start']) || !finite(item['end'])) return fail('visual.json：palettes 每项需要 start/end 数字')
    if (overlaps(item['start'], item['end'], b)) palettes.push(item)
  }
  const repeats: Array<Record<string, unknown>> = []
  for (const item of Array.isArray(value['repeats']) ? value['repeats'] : []) {
    if (!isRecord(item)) return fail('visual.json：repeats 每项必须是对象')
    const lag = finite(item['lag']) ? item['lag'] : 0
    const stretches = (Array.isArray(item['stretches']) ? item['stretches'] : []).filter((pair): pair is [number, number] => Array.isArray(pair) && finite(pair[0]) && finite(pair[1]) && (overlaps(pair[0], pair[1], b) || overlaps(pair[0] + lag, pair[1] + lag, b)))
    repeats.push({ ...item, stretches })
  }
  return { ok: true, value: { changes, palettes, repeats, notes: [] } }
}

/** 有界文本：超出上限时截断并注明原长度。 */
export function boundQueryText (text: string, max = MAX_QUERY_CHARS): string {
  return text.length > max ? `${text.slice(0, max)}\n…（已截断，共 ${String(text.length)} 字 / truncated）` : text
}

/** 把 JSON 值渲染成有界纯文本（紧凑缩进）。 */
function render (value: unknown): string {
  return boundQueryText(JSON.stringify(value, null, 2) ?? String(value))
}

/** 分发器的参数：第一个是子命令，其余是选项。 */
export interface ReverseQueryArgs {
  readonly subcommand: string
  readonly start?: number
  readonly end?: number
  readonly contains?: string
  readonly sentences?: boolean
  readonly chapters?: boolean
}

/**
 * 解析命令行式的参数：`('transcript', '--contains', 'hello', '1', '8')` 或
 * `{ subcommand, start, end, contains }`。未知选项与非法数字是可读错误。
 */
export function parseQueryArgs (input: ReverseQueryArgs | readonly string[]): QueryResult<ReverseQueryArgs> {
  if (!Array.isArray(input)) {
    const options = input as ReverseQueryArgs
    return { ok: true, value: options }
  }
  const words = [...(input as readonly string[])]
  const first = words.shift()
  if (first === undefined || first === '') return fail(`缺少子命令：支持 ${QUERY_SUBCOMMANDS.join(' | ')}`)
  const options: { subcommand: string; start?: number; end?: number; contains?: string; sentences?: boolean; chapters?: boolean } = { subcommand: first }
  const positionals: number[] = []
  while (words.length > 0) {
    const word = words.shift() ?? ''
    if (word === '--sentences') options.sentences = true
    else if (word === '--chapters') options.chapters = true
    else if (word === '--contains') {
      const phrase = words.shift()
      if (phrase === undefined) return fail('--contains 需要一个短语')
      options.contains = phrase
    } else if (word.startsWith('-') && word !== '-') return fail(`未知选项：${word}`)
    else {
      const number = Number(word)
      if (!Number.isFinite(number) || word.trim() === '') return fail(`不是数字：${word}`)
      positionals.push(number)
    }
  }
  if (positionals.length > 2) return fail('最多两个位置参数：start 与 end')
  if (positionals[0] !== undefined) options.start = positionals[0]
  if (positionals[1] !== undefined) options.end = positionals[1]
  if (options.contains !== undefined && options.subcommand !== 'transcript' && options.subcommand !== 'captions') {
    return fail('--contains 只用于 transcript 或 captions')
  }
  return { ok: true, value: options }
}

/** 读 summary.md 与 finish.json 的标量读数。 */
async function querySummary (dir: string): Promise<QueryResult<string>> {
  const opened = await open(dir)
  if (!opened.ok) return opened
  const evidence = opened.value
  const summary = await evidence.readSummary()
  const lines: string[] = [`# 摘要（${evidence.manifest.source}，${evidence.manifest.duration} 秒）`, '']
  if (summary.ok) lines.push(summary.value.trim())
  else lines.push(`summary.md：${summary.error}`)
  if (await evidence.has('finish')) {
    const finish = await readObject(evidence, 'finish')
    if (!finish.ok) return finish
    lines.push('', '## finish.json', '', JSON.stringify(finish.value, null, 2))
  }
  return { ok: true, value: lines.join('\n') }
}

/**
 * 分发器：镜像参考 CLI，第一个参数是子命令（shots | transcript | audio | visual |
 * captions | summary），其余是带类型的选项；返回有界的纯文本。
 * @param dir - 证据目录。
 * @param args - 命令行参数数组或已解析的选项对象。
 */
export async function reverseQuery (dir: string, args: ReverseQueryArgs | readonly string[]): Promise<QueryResult<string>> {
  const parsed = parseQueryArgs(args)
  if (!parsed.ok) return parsed
  const options = parsed.value
  const subcommand = options.subcommand
  switch (subcommand) {
    case 'shots': {
      const shots = await queryShots(dir, options.start, options.end)
      return shots.ok ? { ok: true, value: render({ view: 'shots', shots: shots.value }) } : shots
    }
    case 'transcript':
    case 'captions': {
      const transcript = await queryTranscript(dir, {
        ...options.contains === undefined ? {} : { contains: options.contains },
        ...options.start === undefined ? {} : { start: options.start },
        ...options.end === undefined ? {} : { end: options.end },
        ...options.sentences === undefined ? {} : { sentences: options.sentences },
        ...options.chapters === undefined ? {} : { chapters: options.chapters },
      })
      return transcript.ok ? { ok: true, value: render({ view: subcommand, ...transcript.value }) } : transcript
    }
    case 'audio': {
      const audio = await queryAudio(dir, options.start, options.end)
      return audio.ok ? { ok: true, value: render({ view: 'audio', ...audio.value }) } : audio
    }
    case 'visual': {
      const visual = await queryVisual(dir, options.start, options.end)
      return visual.ok ? { ok: true, value: render({ view: 'visual', ...visual.value }) } : visual
    }
    case 'summary':
      return querySummary(dir)
    default:
      return fail(`未知子命令：${subcommand}；支持 ${QUERY_SUBCOMMANDS.join(' | ')}`)
  }
}
