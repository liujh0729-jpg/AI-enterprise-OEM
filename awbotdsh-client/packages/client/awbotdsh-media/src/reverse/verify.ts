/**
 * 配方回验：把配方里的每条规则分别在参考片与动画分镜上检查一遍。
 *
 * 顺序有讲究：先验参考片。参考片自己不满足的规则是配方错误（规则写错了或
 * 引用的区间错了），必须停下修配方，而不是继续拿分镜去“通过”一条错误的规则。
 * 结果分三类：pass（数值成立）、fail（数值不成立）、look（只能看，永远不算通过）。
 *
 * @module reverse/verify
 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RecipeRule, VerifyResult } from './contract.js'
import { openEvidenceDir } from './evidence-dir.js'

/** 一版片子的可检查数值（来自证据文件，缺测的字段省略）。 */
export interface MeasuredFacts {
  readonly shotCount: number
  readonly shotStarts: readonly number[]
  readonly averageShotSec: number
  readonly duration: number
  readonly loudnessLufs?: number
  readonly tempoBpm?: number
  readonly silences?: ReadonlyArray<{ readonly start: number; readonly end: number }>
  readonly beats?: readonly number[]
}

/** 一次回验的结果：逐条规则 + 汇总。 */
export interface VerifyReport {
  readonly ok: boolean
  /** 参考片未通过（配方错误）时的说明；此时不再验分镜。 */
  readonly recipeError?: string
  readonly results: readonly VerifyResult[]
}

/** 帧率对应的“两帧”容差（秒）。 */
const FRAME_TOLERANCE = 2 / 30
/** 计划切点相距约三帧以内时，检测器不可靠，只能看。 */
const DETECTOR_LIMIT = 3 / 30 + 0.01

function numberAt (value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 从证据目录读出可检查数值。
 * @param dir - 证据目录路径。
 */
export async function readFacts (dir: string): Promise<MeasuredFacts> {
  const opened = await openEvidenceDir(dir)
  if (!opened.ok) throw new Error(`证据目录不可用：${opened.error}`)
  const evidence = opened.value
  const shots = await evidence.readShots()
  if (!shots.ok) throw new Error(`读取 shots.json 失败：${shots.error}`)
  const list = shots.value
  const starts = list.map(shot => shot.start)
  const duration = list.at(-1)?.end ?? evidence.manifest.duration
  const audio = await evidence.readJson('audio')
  const facts: { -readonly [K in keyof MeasuredFacts]: MeasuredFacts[K] } = {
    shotCount: list.length,
    shotStarts: starts,
    averageShotSec: list.length === 0 ? 0 : duration / list.length,
    duration,
  }
  if (audio.ok) {
    const loudness = numberAt(audio.value.loudnessLufs) ?? numberAt(audio.value.integratedLufs)
    if (loudness !== undefined) facts.loudnessLufs = loudness
    const tempo = numberAt(audio.value.tempoBpm)
    if (tempo !== undefined) facts.tempoBpm = tempo
    if (Array.isArray(audio.value.silences)) {
      facts.silences = audio.value.silences.flatMap((row) => {
        if (typeof row !== 'object' || row === null) return []
        const span = row as Record<string, unknown>
        const start = numberAt(span.start)
        const end = numberAt(span.end)
        return start === undefined || end === undefined ? [] : [{ start, end }]
      })
    }
    if (Array.isArray(audio.value.beats)) facts.beats = audio.value.beats.flatMap(beat => numberAt(beat) ?? [])
  }
  return facts
}

/** 距最近切点的距离（秒）。 */
function distanceToCut (time: number, starts: readonly number[]): number {
  return starts.reduce((best, start) => Math.min(best, Math.abs(start - time)), Number.POSITIVE_INFINITY)
}

/**
 * 在给定数值上检查一条规则。
 * @param rule - 配方规则。
 * @param facts - 这一版片子的数值。
 * @param spans - 该规则要看的区间（来自配方参考区间或分镜节拍）。
 * @returns pass / fail / look 及说明。
 */
export function checkRule (rule: RecipeRule, facts: MeasuredFacts, spans: ReadonlyArray<{ start: number; end: number }> = []): { verdict: 'pass' | 'fail' | 'look'; detail: string } {
  if (rule.kind === 'look') return { verdict: 'look', detail: '只能看：请打开对应帧图人工确认' }
  const inside = (time: number): boolean => spans.length === 0 || spans.some(span => time >= span.start && time <= span.end)
  const cutsInSpans = facts.shotStarts.filter(inside)
  if (rule.kind === 'count') {
    // 规则里写的次数（如“至少 8 次”）与区间内切点数对比。
    const wanted = /(\d+)/.exec(rule.rule)?.[1]
    const minimum = wanted === undefined ? undefined : Number(wanted)
    const measured = spans.length === 0 ? facts.shotCount : cutsInSpans.length
    if (minimum === undefined) return { verdict: 'look', detail: '规则里没有可比的次数' }
    const ok = measured >= minimum
    return { verdict: ok ? 'pass' : 'fail', detail: `次数：${String(measured)}，要求至少 ${String(minimum)}` }
  }
  if (rule.kind === 'ratio') {
    const wanted = /(\d+(?:\.\d+)?)/.exec(rule.rule)?.[1]
    const target = wanted === undefined ? undefined : Number(wanted) / 100
    if (target === undefined || facts.duration === 0) return { verdict: 'look', detail: '规则里没有可比的比值' }
    const measured = cutsInSpans.length / facts.duration
    const ok = Math.abs(measured - target) <= Math.max(0.05, target * 0.2)
    return { verdict: ok ? 'pass' : 'fail', detail: `切点密度：${measured.toFixed(3)}/s，目标 ${target.toFixed(3)}/s` }
  }
  if (rule.kind === 'sync') {
    if (facts.beats === undefined || facts.beats.length === 0) return { verdict: 'look', detail: '没有节拍数据' }
    const hits = facts.beats.filter(beat => distanceToCut(beat, facts.shotStarts) <= 0.1).length
    const ratio = hits / facts.beats.length
    const ok = ratio >= 0.5
    return { verdict: ok ? 'pass' : 'fail', detail: `卡拍：${String(hits)}/${String(facts.beats.length)}（${(ratio * 100).toFixed(0)}%）` }
  }
  if (rule.kind === 'silence') {
    const total = (facts.silences ?? []).reduce((sum, span) => sum + Math.max(0, span.end - span.start), 0)
    const ok = total > 0
    return { verdict: ok ? 'pass' : 'fail', detail: `静音总长：${total.toFixed(2)}s` }
  }
  return { verdict: 'look', detail: '未知规则类型' }
}

/** 相邻计划切点太近时，检测器不可靠。 */
function detectorLimited (starts: readonly number[]): boolean {
  // 留 1ms 余量：1.02 - 0 在浮点下略大于 0.11，否则恰在三帧处的切点会被漏判。
  return starts.some((start, index) => index > 0 && start - (starts[index - 1] as number) <= DETECTOR_LIMIT + 0.001)
}

/**
 * 回验一份配方：先参考片，再分镜。
 * @param recipe - 配方（规则与参考区间）。
 * @param reference - 参考片的数值。
 * @param animatic - 分镜的数值；缺省时只验参考片。
 * @returns 逐条结果与是否全部通过。
 */
export function verifyRecipe (
  recipe: { readonly rules: readonly RecipeRule[]; readonly referenceSpans: Readonly<Record<string, ReadonlyArray<{ start: number; end: number }>>> },
  reference: MeasuredFacts,
  animatic?: MeasuredFacts,
): VerifyReport {
  const results: VerifyResult[] = []
  const referenceFailures: string[] = []
  for (const rule of recipe.rules) {
    const spans = recipe.referenceSpans[rule.id] ?? []
    const onReference = checkRule(rule, reference, spans)
    if (onReference.verdict === 'fail') referenceFailures.push(`${rule.id}：${onReference.detail}`)
    const onAnimatic = animatic === undefined ? undefined : checkRule(rule, animatic, spans)
    results.push({
      rule: rule.id,
      onReference: onReference.verdict,
      ...(onAnimatic === undefined ? {} : { onAnimatic: onAnimatic.verdict }),
      detail: [onReference.detail, onAnimatic === undefined ? '' : `分镜：${onAnimatic.detail}`].filter(Boolean).join('；'),
    })
  }
  if (referenceFailures.length > 0) {
    // 参考片不通过的规则是配方错误：修正规则或它的参考区间，不要为了通过而关掉规则。
    return { ok: false, recipeError: `参考片不满足配方规则（请修正规则或 reference_spans）：\n${referenceFailures.join('\n')}`, results }
  }
  const ok = results.every(result => result.onReference !== 'fail' && (result.onAnimatic ?? 'pass') !== 'fail')
  return { ok, results }
}

/**
 * 对分镜数值附加声明核对：切点误差、镜头数、平均时长、钩子窗口、响度、时长。
 * @param recipe - 配方。
 * @param animatic - 分镜数值。
 * @returns 逐条声明结果（pass/fail/look）。
 */
export function checkClaims (recipe: { readonly duration: number; readonly shots: ReadonlyArray<{ start: number; end: number }> }, animatic: MeasuredFacts): VerifyResult[] {
  const planned = recipe.shots.map(shot => shot.start)
  const results: VerifyResult[] = []
  const worst = planned.reduce((max, start) => Math.max(max, distanceToCut(start, animatic.shotStarts)), 0)
  results.push({ rule: 'claim:cut-error', onReference: 'pass', onAnimatic: worst <= FRAME_TOLERANCE ? 'pass' : 'fail', detail: `最大切点误差 ${worst.toFixed(3)}s（容差 ${FRAME_TOLERANCE.toFixed(3)}s）` })
  results.push({ rule: 'claim:shot-count', onReference: 'pass', onAnimatic: animatic.shotCount === planned.length ? 'pass' : 'fail', detail: `计划 ${String(planned.length)} 镜，测得 ${String(animatic.shotCount)} 镜` })
  const plannedAverage = recipe.duration / Math.max(1, planned.length)
  const withinTen = Math.abs(animatic.averageShotSec - plannedAverage) <= plannedAverage * 0.1
  results.push({ rule: 'claim:average-length', onReference: 'pass', onAnimatic: withinTen ? 'pass' : 'fail', detail: `计划平均 ${plannedAverage.toFixed(2)}s，测得 ${animatic.averageShotSec.toFixed(2)}s` })
  results.push({ rule: 'claim:duration', onReference: 'pass', onAnimatic: Math.abs(animatic.duration - recipe.duration) <= 0.1 ? 'pass' : 'fail', detail: `计划 ${recipe.duration.toFixed(2)}s，测得 ${animatic.duration.toFixed(2)}s` })
  if (animatic.loudnessLufs !== undefined) {
    results.push({ rule: 'claim:loudness', onReference: 'pass', onAnimatic: Math.abs(animatic.loudnessLufs + 14) <= 1 ? 'pass' : 'fail', detail: `响度 ${animatic.loudnessLufs.toFixed(1)} LUFS（目标 -14 ± 1）` })
  }
  if (detectorLimited(planned)) {
    results.push({ rule: 'claim:detector-limit', onReference: 'pass', onAnimatic: 'look', detail: '存在相距约三帧的计划切点，检测器不可靠：请用逐帧查看确认 (detector limit, confirm with a window look)' })
  }
  return results
}

/**
 * 回验并把 verify.json 写进参考证据目录。
 * @param referenceDir - 参考证据目录。
 * @param recipe - 配方。
 * @param animaticDir - 分镜证据目录（可选）。
 * @returns 回验报告。
 */
export async function verifyAndSave (referenceDir: string, recipe: Parameters<typeof verifyRecipe>[0] & Parameters<typeof checkClaims>[0], animaticDir?: string): Promise<VerifyReport> {
  const reference = await readFacts(referenceDir)
  const animatic = animaticDir === undefined ? undefined : await readFacts(animaticDir)
  const base = verifyRecipe(recipe, reference, animatic)
  const results = animatic === undefined ? base.results : [...base.results, ...checkClaims(recipe, animatic)]
  const report: VerifyReport = { ...base, results, ok: base.ok && results.every(result => result.onAnimatic !== 'fail') }
  await writeFile(join(referenceDir, 'verify.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')
  return report
}
