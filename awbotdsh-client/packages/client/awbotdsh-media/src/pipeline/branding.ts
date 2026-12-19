/**
 * 片尾与品牌合成：品牌片尾卡、角标水印与字幕上传前整理的纯参数构造。
 *
 * 能力划分参考 autoclip（MIT）的 output_branding.py 与 OpenMontage（AGPLv3）
 * 的 showcase_card.py，独立实现。
 */
import { escapeFilterQuoted, quoteFilterPath } from '../media/filter-escape.js'

/** 角标水印位置。 */
export type WatermarkCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

/** 片尾/水印规格。 */
export interface BrandingSpec {
  /** 角标图片路径；空表示不加角标。 */
  readonly watermarkPath?: string
  /** 角标宽度占画面宽的比例（0-1）。 */
  readonly watermarkScale?: number
  readonly corner?: WatermarkCorner
  /** 片尾卡文字；空表示不加片尾。 */
  readonly outroText?: string
  /** 片尾时长（秒）。 */
  readonly outroSec?: number
}

/** overlay 坐标表达式（ffmpeg 的 x:y）。 */
export function watermarkOverlayPosition(corner: WatermarkCorner, margin = 40): string {
  const x = corner.endsWith('left') ? `${margin}` : `W-w-${margin}`
  const y = corner.startsWith('top') ? `${margin}` : `H-h-${margin}`
  return `${x}:${y}`
}

/**
 * 构造加角标的 ffmpeg 参数（不含输出）。
 * @param input - 主视频路径。
 * @param spec - 品牌规格；没有水印时返回 null。
 * @param canvas - 输出尺寸，用于计算角标宽度。
 * @returns `{ args, filter }`；无水印时为 null。
 */
export function watermarkArgs(
  input: string,
  spec: BrandingSpec,
  canvas: { width: number; height: number },
): { args: string[]; filter: string } | null {
  const path = (spec.watermarkPath ?? '').trim()
  if (!path) return null
  const scale = Math.min(1, Math.max(0.02, spec.watermarkScale ?? 0.16))
  const width = Math.max(2, Math.round((canvas.width * scale) / 2) * 2)
  const corner = spec.corner ?? 'top-right'
  const filter = `[1:v]scale=${width}:-1[wm];[0:v][wm]overlay=${watermarkOverlayPosition(corner)}[v]`
  return { args: ['-y', '-i', input, '-i', path, '-filter_complex', filter, '-map', '[v]', '-map', '0:a?', '-c:a', 'copy', '-pix_fmt', 'yuv420p'], filter }
}

/**
 * 构造片尾卡参数：在末尾追加一段带文字的纯色卡。
 * @param input - 主视频路径。
 * @param spec - 品牌规格；没有片尾文字时返回 null。
 * @param canvas - 输出尺寸。
 * @returns `{ args, durationSec }`；无片尾时为 null。
 */
export function outroArgs(
  input: string,
  spec: BrandingSpec,
  canvas: { width: number; height: number },
  options: { readonly textFilePath?: string } = {},
): { args: string[]; durationSec: number } | null {
  const text = (spec.outroText ?? '').trim()
  if (!text) return null
  const durationSec = Math.min(15, Math.max(0.5, spec.outroSec ?? 2.5))
  const fontSize = Math.round(canvas.height / 18)
  // 文本优先走 textfile=：片尾文字来自用户，内联时 `'`、`%`、`:` 都会变成滤镜语法。
  const textOption = options.textFilePath
    ? `textfile=${quoteFilterPath(options.textFilePath)}`
    : `text='${escapeFilterQuoted(text)}'`
  const card = `color=c=0x14131A:s=${canvas.width}x${canvas.height}:d=${durationSec.toFixed(2)},drawtext=${textOption}:fontcolor=white:fontsize=${fontSize}:x=(w-text_w)/2:y=(h-text_h)/2:enable='between(t\\,0\\,${durationSec.toFixed(2)})'[card]`
  const filter = '[card]format=yuv420p[o];[0:v][o]concat=n=2:v=1:a=0[v]'
  return { args: ['-y', '-i', input, '-filter_complex', `${card};${filter}`, '-map', '[v]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p'], durationSec }
}

/**
 * 上传字幕前整理文本：去多余空白、统一换行、去 BOM。
 * @param raw 原始字幕文本。
 */
export function normalizeSubtitleText(raw: string): string {
  return raw
    .replace(/^\uFEFF/u, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
