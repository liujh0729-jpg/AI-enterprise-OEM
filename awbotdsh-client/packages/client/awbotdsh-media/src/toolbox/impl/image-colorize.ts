import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

/** What the executor does to each photo: colorize only, restore only, or both. */
type ColorizeMode = 'colorize' | 'restore' | 'both'

/** Color mood used while colorizing; ignored by the restore-only mode. */
type ColorizePalette = 'natural' | 'warm' | 'cool' | 'vivid'

/** Palette value → the tone sentence appended to the colorize prompt. */
const PALETTE_TONES: Readonly<Record<ColorizePalette, string>> = {
  natural: '整体色调自然、贴近真实年代',
  warm: '整体偏复古暖调（暖黄、褐调），像保存良好的老照片',
  cool: '整体偏冷调（青蓝、灰调），克制不过饱和',
  vivid: '色彩鲜艳饱满、层次分明，但不夸张失真',
}

const COLORIZE_PROMPT = '为这张老照片上色，肤色、衣服、天空、植被等颜色合理自然'
const RESTORE_PROMPT = '修复划痕、噪点、模糊与破损，保持人物与场景原样'

/**
 * Build the per-image prompt: the mode picks colorize/restore/both, the
 * palette only shapes the colorize part, and the extra instruction is appended last.
 * @param mode - colorize, restore or both.
 * @param palette - color mood for the colorize part.
 * @param extra - user supplementary instruction, may be empty.
 * @returns the prompt handed to the image model.
 */
function colorizePrompt(mode: ColorizeMode, palette: ColorizePalette, extra: string): string {
  const colorize = `${COLORIZE_PROMPT}，${PALETTE_TONES[palette]}，保留照片的原始构图、人物、纹理与颗粒；不改变内容、不添加元素`
  const parts: string[] = []
  if (mode !== 'restore') parts.push(colorize)
  if (mode !== 'colorize') parts.push(mode === 'both' ? `同时${RESTORE_PROMPT}` : RESTORE_PROMPT)
  const head = parts.join('；')
  return extra ? `${head}；${extra}` : head
}

async function runImageColorize(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images).slice(0, 20)
  if (images.length === 0) throw new Error('请至少上传一张图片')
  const mode = oneOf(input.mode, ['colorize', 'restore', 'both'] as const, 'colorize')
  const palette = oneOf(input.palette, ['natural', 'warm', 'cool', 'vivid'] as const, 'natural')
  const prompt = colorizePrompt(mode, palette, text(input.prompt))
  const model = text(input.model)
  const outputs = []
  for (const [index, image] of images.entries()) {
    run.progress(index, images.length, `处理第 ${index + 1}/${images.length} 张`)
    const bytes = await run.read(image.relative)
    const files = await run.image({
      prompt,
      ...(model ? { model } : {}),
      images: [{ name: image.name, bytes }],
    })
    outputs.push(...files)
  }
  run.progress(images.length, images.length, '完成')
  return { mode, palette, images: outputs, count: outputs.length }
}

/** Native old-photo colorize/restore: one image-edit call per uploaded image. */
export const imageColorizeExecutor: ToolExecutor = {
  fields: [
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
      key: 'mode',
      type: 'select',
      defaultValue: 'colorize',
      label: { zh: '处理方式', en: 'Mode' },
      hint: { zh: '只上色、只修复，或先上色再修复。', en: 'Colorize only, restore only, or colorize and restore.' },
      options: [
        { value: 'colorize', label: { zh: '上色', en: 'Colorize' } },
        { value: 'restore', label: { zh: '修复', en: 'Restore' } },
        { value: 'both', label: { zh: '上色并修复', en: 'Colorize and restore' } },
      ],
    },
    {
      key: 'palette',
      type: 'select',
      defaultValue: 'natural',
      label: { zh: '色调', en: 'Palette' },
      hint: { zh: '只影响上色；修复模式忽略此选项。', en: 'Affects colorizing only; ignored when restoring.' },
      options: [
        { value: 'natural', label: { zh: '自然', en: 'Natural' } },
        { value: 'warm', label: { zh: '复古暖调', en: 'Warm vintage' } },
        { value: 'cool', label: { zh: '冷调', en: 'Cool' } },
        { value: 'vivid', label: { zh: '鲜艳', en: 'Vivid' } },
      ],
    },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充指令', en: 'Extra instruction' },
      placeholder: { zh: '可选：如「军装为深绿色」「天空不要过蓝」', en: 'Optional: e.g. dark green uniform, keep the sky muted' },
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择擅长老照片上色与修复的图生图模型', en: 'Prefer an image-to-image model good at photo colorization and restoration' }) },
  ],
  run: runImageColorize,
}
