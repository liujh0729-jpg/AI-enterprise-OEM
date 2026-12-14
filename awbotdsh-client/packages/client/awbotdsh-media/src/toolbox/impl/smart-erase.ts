import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

const IMAGE_PROMPTS: Readonly<Record<string, string>> = {
  subtitle: '去除图片中所有字幕、文字、数字与排版文字，保持主体、背景、纹理和光影自然，修复痕迹不可见',
  overlay: '去除图片中的图标、logo、贴纸、角标、水印和装饰符号，保持主体、背景、纹理和光影自然',
  all: '去除图片中所有文字、字幕、图标、logo、水印、角标和贴纸，保持主体、背景、纹理与光影自然，修复痕迹不可见',
}

async function runImageSmartErase(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images)
  if (images.length === 0) throw new Error('请至少上传一张图片')
  const scope = oneOf(input.scope, ['subtitle', 'overlay', 'all'] as const, 'all')
  const custom = text(input.prompt)
  const prompt = [IMAGE_PROMPTS[scope], custom].filter(Boolean).join('；')
  const model = text(input.model)
  const [maskFile] = uploads(input.mask)
  const mask = maskFile ? { name: maskFile.name, bytes: await run.read(maskFile.relative) } : undefined
  const outputs = []
  for (const [index, image] of images.entries()) {
    run.progress(index, images.length, `清理第 ${index + 1}/${images.length} 张`)
    const bytes = await run.read(image.relative)
    const files = await run.image({
      prompt,
      ...(model ? { model } : {}),
      images: [{ name: image.name, bytes }],
      ...(mask ? { mask } : {}),
    })
    outputs.push(...files)
  }
  run.progress(images.length, images.length, '完成')
  return { scope, prompt, images: outputs, count: outputs.length }
}

/** Native image smart erase: one image-edit call per image, scoped to subtitles, overlays or all. */
export const imageSmartEraseExecutor: ToolExecutor = {
  fields: [
    {
      key: 'scope',
      type: 'select',
      defaultValue: 'all',
      label: { zh: '清理范围', en: 'Scope' },
      options: [
        { value: 'subtitle', label: { zh: '字幕 / 文字', en: 'Subtitles / text' } },
        { value: 'overlay', label: { zh: '图标 / 角标 / 水印', en: 'Icons / badges / watermark' } },
        { value: 'all', label: { zh: '全部叠加层', en: 'All overlays' } },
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
      key: 'mask',
      type: 'upload',
      accept: 'image',
      multiple: false,
      maxFiles: 1,
      label: { zh: '蒙版', en: 'Mask' },
      hint: { zh: '可选：白色区域会被修改，黑色区域保留', en: 'Optional: white areas are edited, black areas are kept' },
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择支持图生图的模型', en: 'Prefer an image-to-image model' }) },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充指令', en: 'Extra instruction' },
      placeholder: { zh: '可选：如「保留底部台标」「只处理右上角」', en: 'Optional: keep the bottom logo, only the top-right corner' },
    },
  ],
  run: runImageSmartErase,
}
