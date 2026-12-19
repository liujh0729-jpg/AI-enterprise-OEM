/**
 * 视频逆向（reav / video-code-studio 的 TS 移植）的共享契约：证据目录布局、
 * 证据条目与配方的形状。
 *
 * 唯一事实来源是这里：测量、证据、配方与工具各子树只依赖这些类型，不各自
 * 另造一份，避免移植时字段漂移。
 *
 * 证据目录（E）的布局（与上游一致）：
 *   manifest.json     源信息（路径或 URL、时长、分辨率、字幕来源）
 *   shots.json        镜头表：每个镜头的起止、入转场方式
 *   visual.json       调色板变化与重复画面
 *   audio.json        响度、静音段、节拍、重音、切点与节拍对齐
 *   finish.json       画面完成度：留白占比、色调位数、静止占比、频段、声场
 *   transcript.json   字幕/转写与词级时间
 *   summary.md        数字摘要（先读它，再看图）
 *   sheets/           镜头接触印样与概览图
 *   claims.jsonl      一条命题一行的证据台账
 */

/** 证据的可靠程度标签：measured 由工具测得，seen 由看图所见，inferred 是解释，unknown 是明确的未知。 */
export type EvidenceKind = 'measured' | 'seen' | 'inferred' | 'unknown'

/** 一条证据命题（claims.jsonl 的一行）。 */
export interface EvidenceClaim {
  /** 台账内唯一 id，如 `C12`。 */
  readonly id: string
  /** 一句话命题，只含一个事实。 */
  readonly proposition: string
  readonly kind: EvidenceKind
  /** 时间码区间（秒），可多条。 */
  readonly spans?: ReadonlyArray<{ readonly start: number; readonly end: number }>
  /** 引用的证据文件或帧图（相对 E 的路径）。 */
  readonly citations: readonly string[]
  /** 置信度说明：为什么在这个精度上成立。 */
  readonly confidence?: string
  /** 对效果的解释（可有可无，不与事实混在一起）。 */
  readonly why?: string
}

/** 盲审结论。 */
export type AuditVerdict = 'supported' | 'contradicted' | 'not shown'

/** 一个镜头的测量结果。 */
export interface Shot {
  readonly index: number
  readonly start: number
  readonly end: number
  /** 入转场方式。 */
  readonly transition: 'cut' | 'dissolve' | 'fade' | 'wipe' | 'move' | 'start' | 'end'
}

/** 数字摘要（summary.md 的结构化版本）。 */
export interface VideoSummary {
  readonly durationSec: number
  readonly shotCount: number
  readonly averageShotSec: number
  readonly medianShotSec: number
  /** 每秒画面平均变化（0–255 灰阶口径）。 */
  readonly motion: number
  readonly hasSpeech: boolean
  readonly loudnessLufs?: number
  readonly tempoBpm?: number
  /** 切点落在节拍附近的占比（0–1）。 */
  readonly cutsOnBeat?: number
  readonly cutsOnWordOverlap?: number
}

/** 配方里的一条规则：对另一主题、另一时长也成立的“关系”。 */
export interface RecipeRule {
  readonly id: string
  readonly kind: 'ratio' | 'count' | 'sync' | 'silence' | 'look'
  /** 规则文本：不得含具体时钟时间（如 0:32），只能是比例、次数、顺序、同步、对比。 */
  readonly rule: string
  /** 检查方法：可测的指标或要看的帧。 */
  readonly check: string
}

/** 配方（recipe.json）：新视频的数值计划，供动画分镜回验。 */
export interface Recipe {
  readonly premise: string
  readonly duration: number
  readonly shots: ReadonlyArray<{ readonly start: number; readonly end: number }>
  readonly rules: readonly RecipeRule[]
  /** 参考片里支撑规则的时间区间。 */
  readonly referenceSpans: Readonly<Record<string, ReadonlyArray<{ readonly start: number; readonly end: number }>>>
}

/** 一条验证结果。 */
export interface VerifyResult {
  readonly rule: string
  readonly onReference: 'pass' | 'fail' | 'look'
  readonly onAnimatic?: 'pass' | 'fail' | 'look'
  readonly detail?: string
}
