/**
 * 配音前的文案清洗与时长对齐（熔炼自 douyin-video-skill 渲染引擎）。
 *
 * 所有 TTS 后端都对特殊字符敏感：Markdown、话题标签、链接、装饰符号会被念出来或直接报错。
 * 时长对齐同理：任何 TTS 的真实时长都与估算有偏差，必须用 ffprobe 的实际值回写分镜。
 */

/** 清洗一条规则：正则 → 替换。 */
export interface CleanRule {
  readonly pattern: RegExp
  readonly replacement: string
  readonly label: string
}

/** 默认清洗规则：按顺序应用；与技能包同一套，补上标签。 */
export const TTS_CLEAN_RULES: readonly CleanRule[] = [
  { label: '话题标签', pattern: /#\S+/gu, replacement: '' },
  { label: '加粗', pattern: /\*\*(.+?)\*\*/gu, replacement: '$1' },
  { label: '斜体', pattern: /(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/gu, replacement: '$1' },
  { label: '斜体/下划线', pattern: /_{2,}[^_]+_{2,}/gu, replacement: '' },
  { label: '行内代码', pattern: /`[^`]+`/gu, replacement: '' },
  { label: '图片', pattern: /!\[[^\]]*\]\([^)]*\)/gu, replacement: '' },
  { label: '链接', pattern: /\[[^\]]+\]\([^)]+\)/gu, replacement: '' },
  { label: 'URL', pattern: /https?:\/\/\S+/gu, replacement: '' },
  { label: '装饰符号', pattern: /[丨|●■◆→←↑↓✓✔✘❌⭐🔥]/gu, replacement: '' },
  { label: '多余空行', pattern: /\n{3,}/gu, replacement: '\n\n' },
  { label: '多余空格', pattern: /\s{2,}/gu, replacement: ' ' },
]

/** 清洗结果：文本与被清掉的内容（标签计数），供界面解释。 */
export interface CleanResult {
  readonly text: string
  readonly removed: Readonly<Record<string, number>>
}

/**
 * 清洗一段要念的文案。
 * @param text - 原始文案。
 * @param rules - 规则表（默认 TTS_CLEAN_RULES，测试可注入）。
 * @returns 清洗后的文本与每类命中的次数。
 */
export function cleanForTts(text: string, rules: readonly CleanRule[] = TTS_CLEAN_RULES): CleanResult {
  const removed: Record<string, number> = {}
  let current = text
  for (const rule of rules) {
    const matches = current.match(new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`))
    if (matches && matches.length > 0) removed[rule.label] = (removed[rule.label] ?? 0) + matches.length
    current = current.replace(rule.pattern, rule.replacement)
  }
  return { text: current.trim(), removed }
}

/** 清洗后过短说明原文几乎全是符号：这是输入错误，不能悄悄生成一段空配音。 */
export const MIN_SPEAKABLE_CHARS = 20

/**
 * 校验清洗结果；过短时抛出带原因的错。
 * @param cleaned - cleanForTts 的结果。
 */
export function assertSpeakable(cleaned: CleanResult): string {
  if ([...cleaned.text].length < MIN_SPEAKABLE_CHARS) {
    throw new Error(`清洗后文案过短（${[...cleaned.text].length} 字，至少 ${MIN_SPEAKABLE_CHARS}）：请检查原始文案是否几乎全是符号或标签`)
  }
  return cleaned.text
}

/** 时长偏差超过这个值就必须返工重裁。 */
export const DURATION_TOLERANCE_SEC = 1

/** 估算时长（中文约 4.8 字/秒）。 */
export function estimateSpeechSeconds(text: string, charsPerSecond = 4.8): number {
  const count = [...text.replace(/\s/gu, '')].length
  return count / Math.max(0.5, charsPerSecond)
}

/**
 * 把分镜边界按 TTS 实际时长线性重排：保持顺序与相对比例，总长等于实际音频。
 * @param beats - 原分镜边界（累计秒）。
 * @param actualSec - TTS 实际时长。
 * @returns 新边界、偏差秒数与是否需要返工。
 */
export function alignBeats(beats: readonly number[], actualSec: number): { beats: number[]; driftSec: number; needsRework: boolean } {
  const last = beats.at(-1) ?? 0
  if (!(actualSec > 0) || !(last > 0)) return { beats: [...beats], driftSec: 0, needsRework: false }
  const scale = actualSec / last
  const stretched = beats.map(value => Math.round(value * scale * 1000) / 1000)
  const driftSec = Math.round((actualSec - last) * 1000) / 1000
  return { beats: stretched, driftSec, needsRework: Math.abs(driftSec) > DURATION_TOLERANCE_SEC }
}

/** 按标点切句，长句再按上限硬切，避免单次 TTS 推理截断。 */
export function splitSentences(text: string, maxLen = 80): string[] {
  const parts = text.split(/(?<=[。！？.!?；;])/u).map(part => part.trim()).filter(Boolean)
  const out: string[] = []
  // A non-positive limit would make the hard-split loop advance by zero and never end.
  const step = Math.max(1, Math.floor(maxLen))
  for (const part of parts) {
    if ([...part].length <= step) { out.push(part); continue }
    const chars = [...part]
    for (let index = 0; index < chars.length; index += step) out.push(chars.slice(index, index + step).join(''))
  }
  return out
}
