/**
 * 字幕翻译工作流（纯函数部分）。
 *
 * 参考 OpenReel `captions/caption-translate.ts` 与 `caption-resegment.ts` 的组合：
 * 翻译会让文本变长（德语、西语比英语长 20–30%），所以流程是
 * 翻译 → 按目标语言重新分段 → QC。模型调用在适配器（用户自选的文本模型），
 * 本模块负责分批、提示词、结果合并与缺口回填。
 */

import type { CaptionCue } from './qc.ts'
import { checkCaptions, type CaptionIssue } from './qc.ts'
import { resegmentCaptions, type ResegmentOptions } from './resegment.ts'

/** 一次翻译请求的最大字幕条数：控制上下文长度。 */
export const TRANSLATE_BATCH = 40

/** 支持的目标语言（显示名同时用于提示词与 QC 提示）。 */
export const TARGET_LANGUAGES: Readonly<Record<string, string>> = {
  zh: '简体中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  es: 'Español',
  de: 'Deutsch',
  fr: 'Français',
  ru: 'Русский',
  ar: 'العربية',
  vi: 'Tiếng Việt',
}

/** 把字幕按批分组；批大小非有限数时用默认值。 */
export function batches<T>(items: readonly T[], size = TRANSLATE_BATCH): T[][] {
  const safe = Number.isFinite(size) ? Math.max(1, Math.floor(size)) : TRANSLATE_BATCH
  const out: T[][] = []
  for (let index = 0; index < items.length; index += safe) out.push(items.slice(index, index + safe))
  return out
}

/**
 * 翻译提示词：逐行编号，要求只输出译文行，保持条数与顺序。
 * @param target - 目标语言代码（未知时按原文传给模型）。
 */
export function translatePrompt(lines: readonly string[], target: string): string {
  const language = TARGET_LANGUAGES[target] ?? target
  return [
    `把下面的字幕逐行翻译成${language}。`,
    '要求：每条对应一行；保留原有编号；不要合并或拆分；不要解释；译文尽量简洁，适合屏幕阅读。',
    '',
    ...lines.map((line, index) => `${index + 1}. ${line}`),
    '',
    '只输出译文，每行以“编号. ”开头。',
  ].join('\n')
}

/**
 * 解析模型输出：按编号取行，缺号回填原文，多出的行丢弃。
 * @returns 与输入等长的译文数组。
 */
export function parseTranslations(reply: string, originals: readonly string[]): string[] {
  const found = new Map<number, string>()
  for (const line of reply.split(/\r?\n/u)) {
    const match = /^\s*(\d+)[.、:)]\s*(.+)$/u.exec(line)
    if (!match) continue
    const index = Number(match[1]) - 1
    const body = (match[2] ?? '').trim()
    if (index >= 0 && index < originals.length && body && !found.has(index)) found.set(index, body)
  }
  return originals.map((original, index) => found.get(index) ?? original)
}

/**
 * 翻译一组字幕：分批调用 `translate`，再按目标语言重分段并 QC。
 *
 * @param cues - 原字幕。
 * @param target - 目标语言。
 * @param translate - 实际的模型调用（一次一批，由适配器提供）。
 * @param options - 重分段的阈值（行宽等按目标语言调整）。
 * @returns 新字幕与剩余问题。
 */
export async function translateCaptions(
  cues: readonly CaptionCue[],
  target: string,
  translate: (prompt: string) => Promise<string>,
  options: ResegmentOptions = {},
): Promise<{ cues: CaptionCue[]; issues: CaptionIssue[] }> {
  const sorted = [...cues].sort((left, right) => left.startSec - right.startSec)
  const translated: CaptionCue[] = []
  for (const group of batches(sorted)) {
    const originals = group.map(cue => cue.text)
    const reply = await translate(translatePrompt(originals, target))
    const lines = parseTranslations(reply, originals)
    group.forEach((cue, index) => {
      translated.push({ ...cue, text: lines[index] ?? cue.text })
    })
  }
  const resegmented = resegmentCaptions(translated, options)
  return { cues: resegmented, issues: checkCaptions(resegmented, options) }
}
