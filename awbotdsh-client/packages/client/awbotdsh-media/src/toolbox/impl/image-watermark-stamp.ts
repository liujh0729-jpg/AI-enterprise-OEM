/**
 * 批量叠加水印执行器（纯本地，不调用任何 AI 模型）：
 * ① probeStrict 读每张图的宽高；
 * ② 按位置、不透明度与水印宽度比例算出叠加坐标；
 * ③ 水印图走 scale + overlay（不透明度用 colorchannelmixer），文字走 drawtext；
 * ④ 每张图单独跑一次 ffmpeg，结果保存为 stamped-<序号>.png。
 */
import type { ToolExecutor } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { escapeFilterQuoted } from '../../media/filter-escape.js'
import { oneOf, text, uploads } from './shared.js'

/** 水印的摆放位置：四角或居中。 */
type Position = 'br' | 'bl' | 'tr' | 'tl' | 'center'

const POSITIONS = ['br', 'bl', 'tr', 'tl', 'center'] as const

/** 水印与画布边缘的最小留白（像素）。 */
const MIN_MARGIN = 8

/** 坐标表达式按画布宽度取 2% 作为留白，避免小图上水印贴边。 */
function marginOf(width: number): number {
  return Math.max(MIN_MARGIN, Math.round(width * 0.02))
}

/** 把 0–1 的数值格式化成简短小数（0.6 而不是 0.6000000001）。 */
function decimal(value: number): string {
  return String(Number(value.toFixed(2)))
}

/** 读数并夹到 [min, max]；非有限值回退默认。 */
function bounded(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

/**
 * overlay 滤镜的 x/y 表达式：以水印图（overlay_w/overlay_h）相对主画面定位。
 * @param position - 摆放位置。
 * @param margin - 与边缘的留白（像素）。
 * @returns x 与 y 表达式。
 */
export function overlayPosition(position: Position, margin: number): { x: string; y: string } {
  const right = `main_w-overlay_w-${margin}`
  const bottom = `main_h-overlay_h-${margin}`
  switch (position) {
    case 'bl': return { x: `${margin}`, y: bottom }
    case 'tr': return { x: right, y: `${margin}` }
    case 'tl': return { x: `${margin}`, y: `${margin}` }
    case 'center': return { x: '(main_w-overlay_w)/2', y: '(main_h-overlay_h)/2' }
    default: return { x: right, y: bottom }
  }
}

/**
 * drawtext 的 x/y 表达式：以文字尺寸（text_w/text_h）相对画面定位。
 * @param position - 摆放位置。
 * @param margin - 与边缘的留白（像素）。
 * @returns x 与 y 表达式。
 */
export function drawtextPosition(position: Position, margin: number): { x: string; y: string } {
  const right = `w-text_w-${margin}`
  const bottom = `h-text_h-${margin}`
  switch (position) {
    case 'bl': return { x: `${margin}`, y: bottom }
    case 'tr': return { x: right, y: `${margin}` }
    case 'tl': return { x: `${margin}`, y: `${margin}` }
    case 'center': return { x: '(w-text_w)/2', y: '(h-text_h)/2' }
    default: return { x: right, y: bottom }
  }
}

/**
 * 缩放后的水印宽度：按比例取宽并取偶数，至少 2 像素（ffmpeg 缩放对奇数宽更易出错）。
 * @param width - 原图宽度。
 * @param scale - 水印宽度占图片宽度的比例（0.02–1）。
 */
function watermarkWidth(width: number, scale: number): number {
  return Math.max(2, Math.round((width * scale) / 2) * 2)
}

async function runImageWatermarkStamp(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images)
  if (images.length === 0) throw new Error('请至少上传一张图片')
  const [watermark] = uploads(input.watermark)
  const label = text(input.text)
  if (watermark === undefined && !label) {
    throw new Error('请上传水印图，或填写水印文字（两者至少给一个）')
  }
  const position = oneOf<Position>(input.position, POSITIONS, 'br')
  const opacity = bounded(input.opacity, 0.6, 0, 1)
  const scale = bounded(input.scale, 0.15, 0.02, 1)

  const outputs: Array<{ index: number; source: string; file: ToolFile }> = []
  for (const [index, image] of images.entries()) {
    run.progress(index, images.length, `叠加第 ${index + 1}/${images.length} 张`)
    const info = await run.probeStrict(image.relative)
    if (info.width <= 0 || info.height <= 0) {
      throw new Error(`无法读取图片尺寸：${image.name}（请换一张常见格式的图片）`)
    }
    const margin = marginOf(info.width)
    const target = await run.asset(`stamped-${index + 1}.png`)

    if (watermark !== undefined) {
      const width = watermarkWidth(info.width, scale)
      const spot = overlayPosition(position, margin)
      const filter = [
        `[1:v]scale=${width}:-1,format=rgba,colorchannelmixer=aa=${decimal(opacity)}[wm]`,
        `[0:v][wm]overlay=x=${spot.x}:y=${spot.y}[v]`,
      ].join(';')
      await run.ffmpeg([
        '-y', '-i', run.absolute(image.relative), '-i', run.absolute(watermark.relative),
        '-filter_complex', filter, '-map', '[v]', '-frames:v', '1', target.path,
      ], `叠加水印图 第 ${index + 1}/${images.length} 张`)
    } else {
      const spot = drawtextPosition(position, margin)
      const fontSize = Math.max(12, Math.round(info.height * 0.04))
      const boxOpacity = decimal(opacity * 0.5)
      const filter = `drawtext=text='${escapeFilterQuoted(label)}':x=${spot.x}:y=${spot.y}`
        + `:fontcolor=white@${decimal(opacity)}:fontsize=${fontSize}:box=1:boxcolor=black@${boxOpacity}`
      await run.ffmpeg([
        '-y', '-i', run.absolute(image.relative),
        '-vf', filter, '-frames:v', '1', target.path,
      ], `叠加水印文字 第 ${index + 1}/${images.length} 张`)
    }
    outputs.push({ index: index + 1, source: image.name, file: target })
  }
  run.progress(images.length, images.length, '完成')
  return { mode: watermark === undefined ? 'text' : 'image', position, count: outputs.length, images: outputs }
}

/** 批量叠加水印：水印图或文字按位置、不透明度叠到每张图上，全部在本机用 ffmpeg 完成。 */
export const imageWatermarkStampExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 100,
      label: { zh: '图片', en: 'Images' },
      hint: { zh: '支持批量，最多 100 张；只在本机处理，不上传图片内容。', en: 'Batch supported, up to 100 images; processed locally only.' },
    },
    {
      key: 'watermark',
      type: 'upload',
      accept: 'image',
      multiple: false,
      maxFiles: 1,
      required: false,
      label: { zh: '水印图', en: 'Watermark image' },
      hint: { zh: '可选；给了就叠加这张图片，没给就用下面的文字。', en: 'Optional; when set this image is stamped, otherwise the text is drawn.' },
    },
    {
      key: 'text',
      type: 'text',
      label: { zh: '水印文字', en: 'Watermark text' },
      hint: { zh: '未上传水印图时必填。', en: 'Required when no watermark image is uploaded.' },
      placeholder: { zh: '例如 © AWBotDSH', en: 'e.g. © AWBotDSH' },
    },
    {
      key: 'position',
      type: 'select',
      defaultValue: 'br',
      label: { zh: '位置', en: 'Position' },
      options: [
        { value: 'br', label: { zh: '右下', en: 'Bottom right' } },
        { value: 'bl', label: { zh: '左下', en: 'Bottom left' } },
        { value: 'tr', label: { zh: '右上', en: 'Top right' } },
        { value: 'tl', label: { zh: '左上', en: 'Top left' } },
        { value: 'center', label: { zh: '居中', en: 'Center' } },
      ],
    },
    {
      key: 'opacity',
      type: 'number',
      min: 0,
      max: 1,
      step: 0.05,
      defaultValue: 0.6,
      label: { zh: '不透明度', en: 'Opacity' },
      hint: { zh: '0 为完全透明，1 为不透明。', en: '0 is fully transparent, 1 is opaque.' },
    },
    {
      key: 'scale',
      type: 'number',
      min: 0.02,
      max: 1,
      step: 0.01,
      defaultValue: 0.15,
      label: { zh: '水印宽度占图片宽度的比例', en: 'Watermark width as a fraction of image width' },
      hint: { zh: '只在水印图时生效；文字大小按图片高度自动计算。', en: 'Only applies to the watermark image; text size follows image height.' },
    },
  ],
  run: runImageWatermarkStamp,
}
