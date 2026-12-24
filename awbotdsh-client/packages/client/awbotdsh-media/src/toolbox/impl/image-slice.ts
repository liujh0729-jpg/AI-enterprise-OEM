import type { ToolExecutor } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { count, oneOf, uploads } from './shared.js'

/**
 * 计算长图切分的纵向分段。
 *
 * 从 y=0 开始，每片高 sliceHeight，相邻片重叠 overlap 像素，末片截到 total 为止；
 * 参数非法（高度非正、重叠为负或不小于片高）时返回单段整图。
 * @param total - 图片总高度（像素）。
 * @param sliceHeight - 每片高度（像素）。
 * @param overlap - 相邻片重叠（像素）。
 * @returns 每段的起始 y 与高度，按 y 升序。
 */
export function sliceRanges(total: number, sliceHeight: number, overlap: number): Array<{ y: number; height: number }> {
  const height = Math.floor(total)
  const step = Math.floor(sliceHeight)
  const gap = Math.floor(overlap)
  if (
    !Number.isFinite(height) || !Number.isFinite(step) || !Number.isFinite(gap)
    || height <= 0 || step <= 0 || gap < 0 || gap >= step
  ) {
    return [{ y: 0, height: Number.isFinite(height) && height > 0 ? height : 0 }]
  }
  const ranges: Array<{ y: number; height: number }> = []
  let y = 0
  while (y < height) {
    ranges.push({ y, height: Math.min(step, height - y) })
    // gap < step，步进至少 1 像素，循环必然结束。
    y += step - gap
  }
  return ranges
}

async function runImageSlice(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const [source] = uploads(input.images)
  if (source === undefined) throw new Error('请上传一张要切分的长图')
  const info = await run.probeStrict(source.relative)
  if (info.width <= 0 || info.height <= 0) {
    throw new Error('无法读取图片尺寸：请换一张常见格式的图片（PNG/JPG/WebP）后重试')
  }
  const sliceHeight = count(input.sliceHeight, 2000, 100, 100_000)
  // 重叠必须小于片高，否则每片只前进不到 1 像素；越界值按无重叠处理。
  const rawOverlap = Number(input.overlap)
  const overlap = Number.isFinite(rawOverlap) && rawOverlap > 0 && rawOverlap < sliceHeight ? Math.round(rawOverlap) : 0
  const format = oneOf(input.format, ['png', 'jpg'] as const, 'png')
  const ranges = sliceRanges(info.height, sliceHeight, overlap)
  const slices: Array<{ index: number; y: number; height: number; file: ToolFile }> = []
  for (const [index, range] of ranges.entries()) {
    run.progress(index, ranges.length, `切分第 ${index + 1}/${ranges.length} 片`)
    const target = await run.asset(`slice-${index + 1}.${format}`)
    await run.ffmpeg([
      '-y', '-i', run.absolute(source.relative),
      '-vf', `crop=${info.width}:${range.height}:0:${range.y}`,
      '-frames:v', '1', target.path,
    ], `切分第 ${index + 1}/${ranges.length} 片`)
    slices.push({ index: index + 1, y: range.y, height: range.height, file: target })
  }
  run.progress(ranges.length, ranges.length, '完成')
  return { source: { width: info.width, height: info.height }, slices, count: slices.length }
}

/** 长图切分：按指定高度与重叠把长图裁成多段，纯本机 ffmpeg。 */
export const imageSliceExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: false,
      maxFiles: 1,
      label: { zh: '图片', en: 'Image' },
      hint: { zh: '要切分的长图。', en: 'The long image to slice.' },
    },
    {
      key: 'sliceHeight',
      type: 'number',
      min: 100,
      defaultValue: 2000,
      label: { zh: '每片高度', en: 'Slice height' },
      hint: { zh: '每段的最大高度（像素）；图片更矮时只输出一段。', en: 'Maximum height of each slice in pixels; a shorter image yields one slice.' },
    },
    {
      key: 'overlap',
      type: 'number',
      min: 0,
      defaultValue: 0,
      label: { zh: '重叠像素', en: 'Overlap' },
      hint: { zh: '相邻两片的重叠高度，避免文字被切断。', en: 'Overlap between adjacent slices so text is not cut.' },
    },
    {
      key: 'format',
      type: 'select',
      defaultValue: 'png',
      label: { zh: '输出格式', en: 'Output format' },
      options: [
        { value: 'png', label: { zh: 'PNG（无损）', en: 'PNG (lossless)' } },
        { value: 'jpg', label: { zh: 'JPG（更小）', en: 'JPG (smaller)' } },
      ],
    },
  ],
  run: runImageSlice,
}
