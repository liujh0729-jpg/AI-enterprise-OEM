import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'
import { parseBox, pixelBox } from './video-erase.js'

const TARGET_PROMPTS: Readonly<Record<string, string>> = {
  watermark: '去除图片中的水印与台标，保持画面其余部分不变',
  text: '去除图片中所有文字、字幕、数字、标签与排版文字，保持主体、背景、纹理和光影自然，涂抹痕迹不可见',
  icons: '去除图片中的图标、logo、贴纸、角标和装饰符号，保持主体、背景、纹理和光影自然',
  all: '去除图片中所有文字、字幕、图标、logo、水印、角标和贴纸，保持主体、背景、纹理与光影自然，修复痕迹不可见',
}

/** 把用户框选的区域蒙成半透明遮罩图，随原图一起交给图生图，避免误伤框外内容。 */
async function maskOverlay(run: ToolRun, relative: string, box: string): Promise<{ name: string; bytes: Buffer } | null> {
  const parsed = parseBox(box)
  if (parsed === null) return null
  const info = await run.probeStrict(relative)
  if (info.width <= 0 || info.height <= 0) return null
  const region = pixelBox(parsed, info.width, info.height)
  const target = await run.asset(`mask-${Date.now().toString(36)}.png`)
  await run.ffmpeg([
    '-y', '-i', run.absolute(relative),
    '-vf', `drawbox=x=${region.x}:y=${region.y}:w=${region.w}:h=${region.h}:color=black@0.75:t=fill`,
    '-frames:v', '1', target.path,
  ], '生成区域遮罩')
  return { name: 'region-mask.png', bytes: await run.read(target.relative) }
}

async function runImageWatermark(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images)
  if (images.length === 0) throw new Error('请至少上传一张图片')
  const target = oneOf(input.target, ['watermark', 'text', 'icons', 'all', 'custom'] as const, 'watermark')
  const custom = text(input.prompt)
  if (target === 'custom' && !custom) throw new Error('选择「自定义」时请填写处理指令')
  const box = text(input.box)
  const prompt = [
    TARGET_PROMPTS[target],
    box ? '只处理框选区域内的叠加内容，框外保持原样' : '',
    custom,
  ].filter(Boolean).join('；') || custom
  const model = text(input.model)
  const outputs = []
  for (const [index, image] of images.entries()) {
    run.progress(index, images.length, `处理第 ${index + 1}/${images.length} 张`)
    const bytes = await run.read(image.relative)
    const mask = box ? await maskOverlay(run, image.relative, box) : null
    const files = await run.image({
      prompt,
      ...(model ? { model } : {}),
      images: [{ name: image.name, bytes }, ...(mask ? [mask] : [])],
    })
    outputs.push(...files)
  }
  run.progress(images.length, images.length, '完成')
  return { prompt, images: outputs, count: outputs.length }
}

/** Native image-watermark removal: one image-edit call per uploaded image, optional region mask. */
export const imageWatermarkExecutor: ToolExecutor = {
  fields: [
    {
      key: 'target',
      type: 'select',
      defaultValue: 'watermark',
      label: { zh: '去除内容', en: 'Remove' },
      hint: { zh: '可选择只去水印，或去除全部文字、图标。', en: 'Remove watermarks only, or all text and icons.' },
      options: [
        { value: 'watermark', label: { zh: '水印 / 台标', en: 'Watermark / logo' } },
        { value: 'text', label: { zh: '全部文字', en: 'All text' } },
        { value: 'icons', label: { zh: '图标 / 贴纸', en: 'Icons / stickers' } },
        { value: 'all', label: { zh: '文字 + 图标 + 水印', en: 'Text + icons + watermark' } },
        { value: 'custom', label: { zh: '自定义', en: 'Custom' } },
      ],
    },
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 20,
      label: { zh: '图片', en: 'Images' },
      hint: { zh: '支持批量；每张图片单独走一次图生图。', en: 'Batch supported; each image runs one image-edit call.' },
    },
    {
      key: 'box',
      type: 'box',
      label: { zh: '限定区域（可选）', en: 'Region (optional)' },
      hint: { zh: '归一化 x,y,width,height（0–1）；填写后只处理该区域，例如 0.7,0.85,0.25,0.12。', en: 'Normalized x,y,width,height in 0–1; only this region is processed, e.g. 0.7,0.85,0.25,0.12.' },
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择支持图生图的模型', en: 'Prefer an image-to-image model' }) },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充指令', en: 'Extra instruction' },
      placeholder: { zh: '可选：如「保留右下角品牌名」「重点清理顶部标题栏」', en: 'Optional: keep the brand mark, clean the top title bar first' },
    },
  ],
  run: runImageWatermark,
}
