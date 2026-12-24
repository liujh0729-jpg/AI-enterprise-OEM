/**
 * 视频逆向的一体化流水线：探测 → 切镜测量 → 声音测量 → 写证据目录与摘要。
 *
 * 每一步都复用已有模块（measure / audio / evidence-dir），这里只负责串起来并落盘：
 * 生成 E/manifest.json、shots.json、audio.json、summary.md。中途任何一步失败都以
 * 可读错误返回，不写半份摘要。
 *
 * @module reverse/pipeline
 */
import { createEvidenceDir, type EvidenceDir } from './evidence-dir.js'
import { measureMedia, probeMedia, renderSummaryMarkdown, type MeasureResult, type MediaFacts } from './measure.js'
import { measureAudio, type AudioDeps, type AudioMeasure } from './audio.js'
import type { VideoSummary } from './contract.js'

/** 流水线输入。 */
export interface ReversePipelineInput {
  /** 媒体文件绝对路径。 */
  readonly file: string
  /** 证据目录（必须不存在或为空，绝不覆盖已有证据）。 */
  readonly evidenceDir: string
  /** 词级时间（有字幕/转写时传入，用于切点与词对齐）。 */
  readonly words?: ReadonlyArray<{ readonly start: number; readonly end: number }>
  readonly signal?: AbortSignal
  /** 测量与音频依赖（测试注入）。 */
  readonly deps?: {
    readonly measure?: Parameters<typeof measureMedia>[0]['deps']
    readonly audio?: Partial<AudioDeps>
    readonly probe?: (file: string) => Promise<MediaFacts>
  }
}

/** 流水线结果：测量数值与写出的文件。 */
export interface ReversePipelineResult {
  readonly facts: MediaFacts
  readonly measure: MeasureResult
  readonly audio?: AudioMeasure
  readonly summary: VideoSummary
  readonly evidence: EvidenceDir
}

/**
 * 跑完整条测量流水线并把证据写进目录。
 * @param input - 媒体、证据目录与可注入依赖。
 * @returns 测量结果与证据句柄。
 */
export async function runReversePipeline (input: ReversePipelineInput): Promise<ReversePipelineResult> {
  const options = input.signal === undefined ? {} : { signal: input.signal }
  const facts = input.deps?.probe === undefined ? await probeMedia(input.file, options) : await input.deps.probe(input.file)
  const measure = await measureMedia({ file: input.file, ...options, ...(input.deps?.measure === undefined ? {} : { deps: input.deps.measure }) })
  const cuts = measure.shots.slice(1).map(shot => shot.start)
  const evidence = await createEvidenceDir(input.evidenceDir, {
    source: input.file,
    duration: facts.duration,
    width: facts.width,
    height: facts.height,
    fps: facts.fps,
    audio: facts.hasAudio,
  })
  let audio: AudioMeasure | undefined
  if (facts.hasAudio) {
    // 声音测量失败不丢掉已测得画面：记一条明确未知，摘要里如实显示。
    try {
      audio = await measureAudio(evidence, input.file, facts.duration, cuts, input.words ?? [], {
        ...options,
        ...(input.deps?.audio === undefined ? {} : { deps: input.deps.audio }),
      })
    } catch (error) {
      await evidence.writeJson('audio', { error: error instanceof Error ? error.message : String(error) })
    }
  }
  const summary = measure.summary
  await evidence.writeShots(measure.shots)
  await evidence.writeSummary(renderSummaryMarkdown({
    manifest: { source: input.file, duration: facts.duration, width: facts.width, height: facts.height, fps: facts.fps, audio: facts.hasAudio },
    shots: measure.shots,
    boundaries: measure.boundaries,
    summary,
    change: measure.changePerSecond,
    ...audio === undefined
      ? {}
      : { audio: { lufs: audio.lufs, tempo: audio.tempo, silence: audio.silence } },
  }))
  return { facts, measure, ...(audio === undefined ? {} : { audio }), summary, evidence }
}
