/**
 * 多图拼贴执行器（纯本地，不调用任何 AI 模型）：
 * ① probeStrict 读每张图的尺寸，单元格取所有图的最大宽高；
 * ② collageGrid 决定列行（自动取接近正方形的网格，或用户显式指定的「列x行」）；
 * ③ 一条 ffmpeg 命令：背景色画布 + 每张图 scale 进单元格并 pad，再依次 overlay。
 */
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

const DEFAULT_GAP = 8
const MAX_GAP = 400

/** 自动网格：数量不超过 max 时用给定的列行，取接近正方形的排布。 */
const AUTO_GRID: ReadonlyArray<{ readonly max: number; readonly cols: number; readonly rows: number }> = [
  { max: 1, cols: 1, rows: 1 },
  { max: 2, cols: 2, rows: 1 },
  { max: 4, cols: 2, rows: 2 },
  { max: 6, cols: 3, rows: 2 },
  { max: 9, cols: 3, rows: 3 },
  { max: 12, cols: 4, rows: 3 },
]

/** 显式布局：`列x行`，接受 x / × / X。 */
const EXPLICIT_LAYOUT = /^(\d+)\s*[x×X]\s*(\d+)$/

/**
 * 计算拼贴的列行。
 *
 * `layout` 是 `列x行`（如 `2x3`）时按显式值；`auto`、空串或非法值回退自动网格。
 * 自动网格按数量取接近正方形的排布（1→1x1、2→2x1、3/4→2x2、5/6→3x2、
 * 7-9→3x3、10-12→4x3），更多时列数取 ceil(sqrt)，行数取 ceil(数量/列数)。
 * @param count - 图片数量；非正数或非有限值按 1 张处理。
 * @param layout - 布局值（auto 或 列x行）。
 * @returns 列数与行数，均至少为 1。
 */
export function collageGrid(count: number, layout: string): { cols: number; rows: number } {
  const total = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 1
  const explicit = EXPLICIT_LAYOUT.exec(layout.trim())
  if (explicit !== null) {
    const cols = Number(explicit[1])
    const rows = Number(explicit[2])
    if (Number.isInteger(cols) && Number.isInteger(rows) && cols > 0 && rows > 0) return { cols, rows }
  }
  const preset = AUTO_GRID.find(entry => total <= entry.max)
  if (preset !== undefined) return { cols: preset.cols, rows: preset.rows }
  const cols = Math.ceil(Math.sqrt(total))
  return { cols, rows: Math.ceil(total / cols) }
}

/** 间距：允许 0，非有限值回退默认；上限防止画布过大。 */
function gapOf(value: unknown): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return DEFAULT_GAP
  return Math.min(MAX_GAP, Math.max(0, Math.round(parsed)))
}

/**
 * 拼贴：背景色画布上按网格摆放所有图片，单元格尺寸取所有图的最大宽高。
 * @param input - panel 提交的字段值。
 * @param run - 工具箱运行时，绑定到当前项目产物目录。
 * @returns 网格、单元格尺寸与产物文件。
 */
async function runImageCollage(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images)
  if (images.length === 0) throw new Error('请至少上传一张图片')
  const layout = text(input.layout) || 'auto'
  const gap = gapOf(input.gap)
  const background = oneOf(input.background, ['white', 'black', 'gray'] as const, 'white')
  const total = images.length + 1

  let cellWidth = 1
  let cellHeight = 1
  for (const [index, image] of images.entries()) {
    run.progress(index, total, `读取第 ${index + 1}/${images.length} 张图片尺寸`)
    const info = await run.probeStrict(image.relative)
    if (info.width <= 0 || info.height <= 0) {
      throw new Error(`无法读取图片尺寸：${image.name}（请换一张常见格式的图片）`)
    }
    cellWidth = Math.max(cellWidth, info.width)
    cellHeight = Math.max(cellHeight, info.height)
  }

  const grid = collageGrid(images.length, layout)
  const canvasWidth = grid.cols * cellWidth + (grid.cols + 1) * gap
  const canvasHeight = grid.rows * cellHeight + (grid.rows + 1) * gap

  run.progress(images.length, total, `拼贴 ${grid.cols}x${grid.rows}`)
  const target = await run.asset('collage.png')
  const args: string[] = ['-y']
  for (const image of images) args.push('-i', run.absolute(image.relative))

  const chains: string[] = [`color=c=${background}:s=${canvasWidth}x${canvasHeight}:d=1[base]`]
  let stage = 'base'
  for (const [index] of images.entries()) {
    chains.push(
      `[${index}:v]scale=${cellWidth}:${cellHeight}:force_original_aspect_ratio=decrease`
      + `,pad=${cellWidth}:${cellHeight}:(ow-iw)/2:(oh-ih)/2:color=${background},setsar=1[i${index}]`,
    )
    const x = gap + (index % grid.cols) * (cellWidth + gap)
    const y = gap + Math.floor(index / grid.cols) * (cellHeight + gap)
    chains.push(`[${stage}][i${index}]overlay=${x}:${y}[b${index}]`)
    stage = `b${index}`
  }
  args.push('-filter_complex', chains.join(';'), '-map', `[${stage}]`, '-frames:v', '1', target.path)
  await run.ffmpeg(args, '拼贴图片')
  run.progress(total, total, '完成')
  return { layout: { cols: grid.cols, rows: grid.rows }, cell: { width: cellWidth, height: cellHeight }, image: target }
}

/** 多图拼贴：多张图片排进网格画布，全部在本机用 ffmpeg 合成。 */
export const imageCollageExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 12,
      label: { zh: '图片', en: 'Images' },
      hint: { zh: '最多 12 张，按上传顺序填进网格。', en: 'Up to 12 images, placed in upload order.' },
    },
    {
      key: 'layout',
      type: 'select',
      defaultValue: 'auto',
      label: { zh: '网格', en: 'Grid' },
      hint: { zh: '自动按数量取接近正方形的排布；也可指定列x行。', en: 'Auto picks a near-square grid from the count; or set columns x rows.' },
      options: [
        { value: 'auto', label: { zh: '自动', en: 'Auto' } },
        { value: '1x2', label: { zh: '1x2', en: '1x2' } },
        { value: '2x2', label: { zh: '2x2', en: '2x2' } },
        { value: '2x3', label: { zh: '2x3', en: '2x3' } },
        { value: '3x3', label: { zh: '3x3', en: '3x3' } },
      ],
    },
    {
      key: 'gap',
      type: 'number',
      defaultValue: DEFAULT_GAP,
      min: 0,
      max: MAX_GAP,
      label: { zh: '间距', en: 'Gap' },
      hint: { zh: '图片之间与四周留白（像素）。', en: 'Padding between images and around the canvas, in pixels.' },
    },
    {
      key: 'background',
      type: 'select',
      defaultValue: 'white',
      label: { zh: '背景', en: 'Background' },
      options: [
        { value: 'white', label: { zh: '白色', en: 'White' } },
        { value: 'black', label: { zh: '黑色', en: 'Black' } },
        { value: 'gray', label: { zh: '灰色', en: 'Gray' } },
      ],
    },
  ],
  run: runImageCollage,
}
