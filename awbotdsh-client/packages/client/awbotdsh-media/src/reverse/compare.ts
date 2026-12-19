/**
 * 完成度对比：把参考片（A）与我们做的片子（B）的证据并排，逐项点名差距。
 *
 * 差距命名是纯函数（{@link nameGaps}），渲染另做：数值永远来自两边的证据文件，
 * 不在这里重算；缺少证据文件时给出可读错误，而不是空表冒充“没有差距”。
 *
 * @module reverse/compare
 */
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { ffmpeg } from './process.js'
import { openEvidenceDir, type EvidenceDir } from './evidence-dir.js'

/** 一张片子的可比数值（全部来自证据文件，缺测的字段省略）。 */
export interface FinishNumbers {
  readonly shotCount?: number
  readonly averageShotSec?: number
  readonly motion?: number
  readonly loudnessLufs?: number
  readonly tempoBpm?: number
  readonly cutsOnBeat?: number
  readonly media?: string
}

/** 一条差距：字段、两边数值与一句话说明。 */
export interface FinishGap {
  readonly field: string
  readonly reference?: number
  readonly ours?: number
  readonly sentence: string
}

/** Finish 表的行。 */
export interface FinishRow {
  readonly field: string
  readonly label: string
  readonly reference: number | undefined
  readonly ours: number | undefined
  readonly unit: string
}

function numberAt (value: unknown): number | undefined {
  const parsed = typeof value === 'string' ? Number(value.replace(/[^\d.+-]/g, '')) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined
}

/**
 * 从证据目录读出可比数值：优先 summary 字段，退回 shots/audio 的原始计量。
 * @param dir - 已打开的参考或自测证据目录。
 */
export async function readFinishNumbers (dir: EvidenceDir): Promise<FinishNumbers> {
  const shots = await dir.readShots()
  const summary = await dir.readSummary()
  const audio = await dir.readJson('audio')
  const out: Record<string, number | string> = {}
  if (shots.ok && shots.value.length > 0) {
    const list = shots.value
    out.shotCount = list.length
    const total = list.reduce((sum, shot) => sum + Math.max(0, shot.end - shot.start), 0)
    out.averageShotSec = total / list.length
  }
  if (audio.ok) {
    const value = audio.value
    const loudness = numberAt(value.loudnessLufs) ?? numberAt(value.integratedLufs)
    if (loudness !== undefined) out.loudnessLufs = loudness
    const tempo = numberAt(value.tempoBpm)
    if (tempo !== undefined) out.tempoBpm = tempo
    const support = numberAt(value.beatSupport) ?? numberAt(value.cutAlignment)
    if (support !== undefined) out.cutsOnBeat = support
  }
  if (summary.ok) {
    // summary.md 里的 “motion: 12.3” 之类的行只作兜底，不覆盖上面的精确值。
    for (const match of summary.value.matchAll(/^(motion|tempo|loudness|shot count|avg shot)\s*[:：]\s*([\d.]+)/gim)) {
      const key = (match[1] ?? '').toLowerCase()
      const value = numberAt(match[2])
      if (value === undefined) continue
      if (key === 'motion' && out.motion === undefined) out.motion = value
      if (key === 'tempo' && out.tempoBpm === undefined) out.tempoBpm = value
      if (key === 'loudness' && out.loudnessLufs === undefined) out.loudnessLufs = value
    }
  }
  if (dir.manifest.media !== undefined) out.media = dir.manifest.media
  return out as FinishNumbers
}

/** 字段的显示名与单位。 */
const FIELDS: ReadonlyArray<{ key: keyof FinishNumbers; label: string; unit: string; tolerance: number }> = [
  { key: 'shotCount', label: '镜头数', unit: '', tolerance: 0 },
  { key: 'averageShotSec', label: '平均镜头长度', unit: 's', tolerance: 0.1 },
  { key: 'motion', label: '画面运动', unit: '', tolerance: 0.2 },
  { key: 'loudnessLufs', label: '响度', unit: 'LUFS', tolerance: 1 },
  { key: 'tempoBpm', label: '速度', unit: 'BPM', tolerance: 2 },
  { key: 'cutsOnBeat', label: '切点卡拍', unit: '', tolerance: 0.1 },
]

/**
 * 生成 Finish 表：两边都有值的字段逐行列出。
 * @param reference - 参考片数值。
 * @param ours - 自测片数值。
 */
export function finishTable (reference: FinishNumbers, ours: FinishNumbers): FinishRow[] {
  return FIELDS.flatMap((field) => {
    const left = reference[field.key]
    const right = ours[field.key]
    if (typeof left !== 'number' && typeof right !== 'number') return []
    return [{
      field: field.key,
      label: field.label,
      reference: typeof left === 'number' ? left : undefined,
      ours: typeof right === 'number' ? right : undefined,
      unit: field.unit,
    }]
  })
}

/**
 * 逐项点名差距：只在超出容差时给一句话；缺一边数值的字段也点名。
 * @param reference - 参考片数值。
 * @param ours - 自测片数值。
 * @returns 差距列表，按 Finish 表顺序。
 */
export function nameGaps (reference: FinishNumbers, ours: FinishNumbers): FinishGap[] {
  const gaps: FinishGap[] = []
  for (const field of FIELDS) {
    const left = reference[field.key]
    const right = ours[field.key]
    if (typeof left !== 'number' || typeof right !== 'number') {
      if (typeof left === 'number' && left !== 0) gaps.push({ field: field.key, reference: left, sentence: `${field.label}：参考为 ${left.toFixed(2)}${field.unit}，我们的片子没有这项测量` })
      continue
    }
    const delta = right - left
    if (Math.abs(delta) <= field.tolerance) continue
    const direction = delta > 0 ? '偏高' : '偏低'
    gaps.push({
      field: field.key,
      reference: left,
      ours: right,
      sentence: `${field.label}${direction}：参考 ${left.toFixed(2)}${field.unit}，我们 ${right.toFixed(2)}${field.unit}（差 ${delta > 0 ? '+' : ''}${delta.toFixed(2)}）`,
    })
  }
  return gaps
}

/** 渲染 compare.md。 */
function renderCompare (table: readonly FinishRow[], gaps: readonly FinishGap[]): string {
  const cell = (value: number | undefined): string => value === undefined ? '—' : value.toFixed(2)
  const lines = [
    '# 完成度对比 / Finish comparison',
    '',
    '| 字段 | 参考 | 我们 |',
    '| --- | ---: | ---: |',
    ...table.map(row => `| ${row.label}${row.unit ? `（${row.unit}）` : ''} | ${cell(row.reference)} | ${cell(row.ours)} |`),
    '',
    '## 差距',
    '',
    ...(gaps.length === 0 ? ['- 在容差内，没有点名差距。注意：这只覆盖上表的数值，不覆盖观感与声音设计。'] : gaps.map(gap => `- ${gap.sentence}`)),
    '',
    '> 对比只覆盖可测数值；成对帧图（compare-pairs-N.jpg）需逐张看过后再下结论。',
  ]
  return lines.join('\n') + '\n'
}

/** 写对比结果的参数。 */
export interface CompareOptions {
  /** 输出目录（compare.md 与帧图写在这里）。 */
  readonly outDir: string
  /** 每边取几张对比帧，默认 4，最多 8。 */
  readonly pairs?: number
  readonly signal?: AbortSignal
}

/**
 * 读两个证据目录，写 compare.md 与成对帧图。
 * @param referenceDir - 参考片证据目录。
 * @param oursDir - 自测片证据目录。
 * @param options - 输出位置、帧数与取消。
 * @returns 差距列表与写出的文件。
 */
export async function writeCompare (referenceDir: string, oursDir: string, options: CompareOptions): Promise<{ gaps: FinishGap[]; files: string[] }> {
  const reference = await openEvidenceDir(referenceDir)
  if (!reference.ok) throw new Error(`参考证据目录不可用：${reference.error}`)
  const ours = await openEvidenceDir(oursDir)
  if (!ours.ok) throw new Error(`自测证据目录不可用：${ours.error}`)
  const referenceNumbers = await readFinishNumbers(reference.value)
  const oursNumbers = await readFinishNumbers(ours.value)
  const table = finishTable(referenceNumbers, oursNumbers)
  const gaps = nameGaps(referenceNumbers, oursNumbers)
  const markdownPath = join(options.outDir, 'compare.md')
  await writeFile(markdownPath, renderCompare(table, gaps), 'utf8')
  const files: string[] = [markdownPath]
  // 帧图只在两边都有媒体时生成；失败不影响数值对比。
  if (referenceNumbers.media !== undefined && oursNumbers.media !== undefined) {
    const count = Math.max(1, Math.min(8, options.pairs ?? 4))
    for (let index = 0; index < count; index += 1) {
      const out = join(options.outDir, `compare-pairs-${String(index + 1)}.jpg`)
      try {
        await ffmpeg([
          '-y',
          '-i', join(reference.value.root, referenceNumbers.media),
          '-i', join(ours.value.root, oursNumbers.media),
          '-filter_complex', `[0:v]select=eq(n\\,${String(index)}),scale=640:-1[a];[1:v]select=eq(n\\,${String(index)}),scale=640:-1[b];[a][b]hstack=inputs=2`,
          '-frames:v', '1', '-q:v', '3', out,
        ], { ...options.signal === undefined ? {} : { signal: options.signal }, timeoutMs: 120_000 })
        files.push(out)
      } catch {
        // 单张帧图失败时停止生成，但保留已写出的数值对比。
        break
      }
    }
  }
  return { gaps, files }
}
