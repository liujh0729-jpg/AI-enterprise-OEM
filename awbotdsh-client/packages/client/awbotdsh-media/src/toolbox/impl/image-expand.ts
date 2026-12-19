import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

const ASPECTS = ['original', '1:1', '4:3', '3:2', '16:9', '9:16', '3:4', '2:3'] as const

/** 向上取整到偶数：多数图像模型/编码器只接受偶数宽高。 */
function evenUp(value: number): number {
  const ceil = Math.ceil(value)
  return ceil % 2 === 0 ? ceil : ceil + 1
}

/**
 * 计算扩图后的画布尺寸：既要覆盖原图，又要贴近目标比例，最后对齐到偶数。
 * @param width - 原图宽度（像素）。
 * @param height - 原图高度（像素）。
 * @param aspect - 目标比例，如 `16:9`；`original` 或无法识别的值返回原尺寸。
 * @returns 目标画布宽高。
 */
export function expandedSize(width: number, height: number, aspect: string): { width: number; height: number } {
  const match = /^(\d+):(\d+)$/.exec(aspect.trim())
  if (match === null) return { width, height }
  const ratioWidth = Number(match[1])
  const ratioHeight = Number(match[2])
  if (!(ratioWidth > 0) || !(ratioHeight > 0) || width <= 0 || height <= 0) return { width, height }
  // 覆盖原图所需的最小缩放：宽高两个方向都不得小于原图。
  const scale = Math.max(width / ratioWidth, height / ratioHeight)
  return { width: evenUp(ratioWidth * scale), height: evenUp(ratioHeight * scale) }
}

async function runImageExpand(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const [source] = uploads(input.images)
  if (source === undefined) throw new Error('请上传一张要扩图的图片')
  const aspect = oneOf(input.aspect, ASPECTS, 'original')
  run.progress(0, 2, '读取源图尺寸')
  const info = await run.probeStrict(source.relative)
  if (info.width <= 0 || info.height <= 0) {
    throw new Error('无法读取源图尺寸：请换一张常见格式的图片（PNG/JPG/WebP）后重试')
  }
  const sourceFile: ToolFile = { relative: source.relative, url: source.url, path: run.absolute(source.relative) }
  if (aspect === 'original') {
    return {
      aspect,
      target: { width: info.width, height: info.height },
      images: [sourceFile],
      count: 1,
      warning: '当前为「原比例」，不会扩图；请选择目标画幅（如 16:9）后再运行',
    }
  }
  const target = expandedSize(info.width, info.height, aspect)
  run.progress(1, 2, `扩展到 ${target.width}x${target.height}`)
  const canvas = await run.asset(`image-expand-${Date.now().toString(36)}.png`)
  await run.ffmpeg([
    '-y', '-i', run.absolute(source.relative),
    '-vf', `pad=${target.width}:${target.height}:(ow-iw)/2:(oh-ih)/2:color=black`,
    '-frames:v', '1', canvas.path,
  ], '生成扩图画布')
  const bytes = await run.read(canvas.relative)
  const custom = text(input.prompt)
  const model = text(input.model)
  const prompt = [
    `把这张图片四周的黑色留白扩画成完整画面，输出 ${target.width}x${target.height}。`,
    '保持原主体位置、内容、比例、光影与色彩不变；只在四周自然延展背景、纹理与渐变，接缝不可见；不添加新的主体或文字。',
    custom,
  ].filter(Boolean).join(' ')
  const files = await run.image({
    prompt,
    ...(model ? { model } : {}),
    size: `${target.width}x${target.height}`,
    images: [{ name: 'expand-canvas.png', bytes }],
  })
  run.progress(2, 2, '完成')
  return { aspect, target, images: files, count: files.length }
}

/** Native outpainting: pad the source to the target canvas, then extend the background with the image model. */
export const imageExpandExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: false,
      maxFiles: 1,
      label: { zh: '图片', en: 'Image' },
      hint: { zh: '要扩图的原图。', en: 'The image to expand.' },
    },
    {
      key: 'aspect',
      type: 'select',
      defaultValue: 'original',
      label: { zh: '目标画幅', en: 'Target aspect' },
      hint: { zh: '选择「原比例」时不会扩图，只返回原图。', en: 'Original returns the source unchanged without expanding.' },
      options: [
        { value: 'original', label: { zh: '原比例', en: 'Original' } },
        { value: '1:1', label: { zh: '1:1', en: '1:1' } },
        { value: '4:3', label: { zh: '4:3', en: '4:3' } },
        { value: '3:2', label: { zh: '3:2', en: '3:2' } },
        { value: '16:9', label: { zh: '16:9', en: '16:9' } },
        { value: '9:16', label: { zh: '9:16', en: '9:16' } },
        { value: '3:4', label: { zh: '3:4', en: '3:4' } },
        { value: '2:3', label: { zh: '2:3', en: '2:3' } },
      ],
    },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充指令', en: 'Extra instruction' },
      placeholder: { zh: '可选：如「四周延展为天空与草地」「保持人物不动」', en: 'Optional: extend sky and grass, keep the person unchanged' },
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择支持图生图的模型', en: 'Prefer an image-to-image model' }) },
  ],
  run: runImageExpand,
}
