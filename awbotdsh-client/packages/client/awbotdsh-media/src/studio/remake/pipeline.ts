/**
 * 复刻流水线的纯函数：场景切点解析、镜头区间、视觉拆镜结果、台词长度与画布尺寸。
 *
 * 从工具执行器里抽出，便于单元测试；执行器只负责调用与编排。
 */

import { parseJsonReply } from '../../llm.js'
import { fitLine } from './retarget.ts'

/** ffmpeg metadata=print 输出里的切点时间（秒）。 */
export function parseSceneTimes(metadata: string): number[] {
  const times: number[] = []
  for (const line of metadata.split('\n')) {
    if (!line.includes('pts_time')) continue
    const match = /pts_time:([0-9.]+)/u.exec(line)
    const time = match ? Number(match[1]) : NaN
    if (Number.isFinite(time)) times.push(time)
  }
  return times
}

/** 切点 → 镜头区间：去重排序，最短 0.6 秒，首尾贴齐原片。 */
export function shotsFromCuts(cuts: readonly number[], durationSec: number): Array<{ startSec: number; endSec: number }> {
  const total = Math.max(0.1, durationSec)
  const kept: number[] = []
  const candidates = [...new Set(cuts.map(value => Math.round(value * 1000) / 1000))]
    .filter(value => value > 0.05 && value < total - 0.05)
    .sort((a, b) => a - b)
  for (const time of candidates) {
    if (time - (kept[kept.length - 1] ?? 0) >= 0.6) kept.push(time)
  }
  const bounds = [0, ...kept, total]
  return bounds.slice(0, -1).map((start, index) => ({ startSec: start, endSec: bounds[index + 1] ?? total }))
}

/** 没有检测到切点时的等分兜底。 */
export function evenBounds(durationSec: number, count: number): Array<{ startSec: number; endSec: number }> {
  const total = Math.max(1, Math.min(8, count))
  const each = Math.max(0.1, durationSec) / total
  return Array.from({ length: total }, (_row, index) => ({ startSec: each * index, endSec: each * (index + 1) }))
}

export interface ParsedShots {
  title: string
  shots: Array<{ index: number; visual: string; prompt: string }>
}

const asText = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '')

/** 视觉模型 JSON → 镜头描述与提示词；字段可能是任意值，一律容错。 */
export function parseShotJson(raw: string, fallbackCount: number): ParsedShots {
  let parsed: unknown
  try {
    parsed = parseJsonReply(raw)
  } catch {
    return { title: '', shots: [] }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { title: '', shots: [] }
  const record = parsed as Record<string, unknown>
  const rows = Array.isArray(record.shots) ? record.shots : []
  const shots = rows.flatMap((row, index) => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) return []
    const item = row as Record<string, unknown>
    const shotIndex = Math.round(Number(item.index ?? index + 1))
    if (!Number.isFinite(shotIndex) || shotIndex < 1 || shotIndex > fallbackCount) return []
    return [{
      index: shotIndex,
      visual: asText(item.visual ?? item.description ?? ''),
      prompt: asText(item.prompt ?? item.video_prompt ?? ''),
    }]
  })
  return { title: asText(record.title ?? ''), shots }
}

/** 画幅字符串 → 画布宽高（偶数）；默认 9:16，高度固定 1920。 */
export function canvasOf(ratio: string): { width: number; height: number } {
  const parts = ratio.split(':').map(Number)
  const aspect = parts.length === 2 && (parts[0] ?? 0) > 0 && (parts[1] ?? 0) > 0 ? (parts[0] ?? 9) / (parts[1] ?? 16) : 9 / 16
  const even = (value: number): number => Math.max(2, Math.round(value / 2) * 2)
  return aspect >= 1
    ? { width: even(1920), height: even(1920 / aspect) }
    : { width: even(1920 * aspect), height: even(1920) }
}

/** 台词长度约束（重导出，执行器与测试共用同一实现）。 */
export { fitLine }
