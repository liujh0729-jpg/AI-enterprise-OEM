/**
 * 视频复刻的内容重写与音画对位（纯函数）。
 *
 * - 台词按原片每镜的“可说话时长”重写为等长的多段，保持口型长度接近原片；
 * - 新配音的时间轴：以原台词时间戳为锚点，超出镜头时微调语速而不是硬切；
 * - 时间轴条目从分镜与配音时长推导，供合成适配器执行。
 */

import type { RemakeShot, RemakeStoryboardEntry, RemakeTimelineItem } from '../../contract/remake.ts'

/** 每秒大约可说的字数（中文），用于估算台词长度。 */
export const CHARS_PER_SECOND = 4.2

/** 一个镜头可说话的时长：镜头时长减去少量留白。 */
export function speakableSeconds(shot: Pick<RemakeShot, 'startSec' | 'endSec'>): number {
  return Math.max(0.5, shot.endSec - shot.startSec - 0.2)
}

/**
 * 按目标时长压缩/扩写一段台词：超长时截断到句末标点，过短时保留（不注水）。
 * 这里只做长度控制，真正的语义重写由文本模型完成。
 */
export function fitLine(text: string, targetSeconds: number): string {
  const clean = text.trim().replace(/\s+/g, ' ')
  const maxChars = Math.max(4, Math.round(targetSeconds * CHARS_PER_SECOND))
  if (clean.length <= maxChars) return clean
  const cut = clean.slice(0, maxChars)
  const lastStop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('，'))
  // 标点落在预算后段时在标点处断开；太靠前则宁可保留更多内容，硬截到上限。
  return lastStop >= maxChars * 0.6 ? cut.slice(0, lastStop + 1) : cut
}

/**
 * 语速修正：新配音比镜头长时给出播放速率（>1 加速），上限 1.25 倍。
 * 差距仍然过大时返回 null，表示需要在合成时让画面借时长或重新生成。
 */
export function speechRateFor(audioSeconds: number, availableSeconds: number): number | null {
  if (audioSeconds <= 0) return 1
  const rate = audioSeconds / Math.max(0.3, availableSeconds)
  if (rate <= 1) return 1
  return rate <= 1.25 ? Number(rate.toFixed(3)) : null
}

/** 配音条目：入点跟随原台词起点，时长按实际音频。 */
export function speechItem(
  id: string,
  shotIndex: number,
  startSec: number,
  durationSec: number,
  file: string,
  text: string,
): RemakeTimelineItem {
  return { id, kind: 'speech', shotIndex, startSec, durationSec, file, text }
}

/** 字幕条目：按台词文本拆分为不超过 `maxChars` 的行，均分在配音时长内。 */
export function subtitleItems(
  baseId: string,
  shotIndex: number,
  startSec: number,
  durationSec: number,
  text: string,
  maxChars = 16,
): RemakeTimelineItem[] {
  const clean = text.trim()
  if (!clean) return []
  const lines: string[] = []
  for (let index = 0; index < clean.length; index += maxChars) lines.push(clean.slice(index, index + maxChars))
  const each = durationSec / lines.length
  return lines.map((line, index) => ({
    id: `${baseId}-sub-${index + 1}`,
    kind: 'subtitle',
    shotIndex,
    startSec: Number((startSec + each * index).toFixed(3)),
    durationSec: Number(each.toFixed(3)),
    file: '',
    text: line,
  }))
}

/**
 * 从分镜生成视频条目：每镜一个条目，按原片区间从生成的片段里裁剪。
 * @param entries - 分镜条目。
 * @param clips - 每镜生成的视频文件（项目内相对路径）；缺失的镜头跳过。
 */
export function videoItems(entries: readonly RemakeStoryboardEntry[], clips: ReadonlyMap<number, string>): RemakeTimelineItem[] {
  return entries.flatMap((entry) => {
    const file = clips.get(entry.shotIndex)
    if (!file) return []
    return [{
      id: `video-${entry.shotIndex}`,
      kind: 'video' as const,
      shotIndex: entry.shotIndex,
      startSec: entry.startSec,
      durationSec: entry.durationSec,
      file,
      sourceStartSec: 0,
    }]
  })
}

/** 时间轴总时长：所有条目结束时间的最大值。 */
export function timelineDuration(items: readonly RemakeTimelineItem[]): number {
  return items.reduce((max, item) => Math.max(max, item.startSec + item.durationSec), 0)
}
