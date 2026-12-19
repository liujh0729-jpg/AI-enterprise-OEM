import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

/** 抠图模式：决定提示词强调保留什么、去掉什么。 */
const CUTOUT_MODES = ['subject', 'person', 'goods', 'text', 'custom'] as const

type CutoutMode = (typeof CUTOUT_MODES)[number]

const MODE_PROMPTS: Readonly<Record<Exclude<CutoutMode, 'custom'>, string>> = {
  subject: '抠出画面主体，其余内容完全透明',
  person: '抠出画面中的人物，包含发丝与半透明边缘细节，其余内容完全透明',
  goods: '抠出商品本身，不含背景、倒影与投影，其余内容完全透明',
  text: '只保留画面中的文字，其余内容全部透明',
}

/**
 * 按模式生成抠图提示词：统一要求透明背景、保留原始位置与光影。
 * @param mode - 用户选择的抠图模式。
 * @param custom - 自定义模式下用户填写的指令。
 * @returns 交给图像模型的完整提示词。
 */
function cutoutPrompt(mode: CutoutMode, custom: string): string {
  const target = mode === 'custom' ? custom : MODE_PROMPTS[mode]
  return [
    target,
    '输出透明背景的 PNG，保留主体的原始位置、比例、朝向、光影与色彩，不重绘、不补画背景。',
  ].join('；')
}

async function runImageCutout(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images)
  if (images.length === 0) throw new Error('请至少上传一张图片')
  const mode = oneOf(input.mode, CUTOUT_MODES, 'subject')
  const custom = text(input.prompt)
  if (mode === 'custom' && !custom) throw new Error('选择「自定义」时请填写抠图指令，说明要保留的内容')
  const prompt = cutoutPrompt(mode, custom)
  const model = text(input.model)
  const outputs: ToolFile[] = []
  for (const [index, image] of images.entries()) {
    run.progress(index, images.length, `抠图第 ${index + 1}/${images.length} 张`)
    const bytes = await run.read(image.relative)
    const files = await run.image({
      prompt,
      ...(model ? { model } : {}),
      images: [{ name: image.name, bytes }],
    })
    outputs.push(...files)
  }
  run.progress(images.length, images.length, '完成')
  return { mode, images: outputs, count: outputs.length }
}

/** Native background removal: one cutout call per uploaded image, prompt derived from the mode. */
export const imageCutoutExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 20,
      label: { zh: '图片', en: 'Images' },
      hint: { zh: '支持批量；每张图片单独抠图。', en: 'Batch supported; each image is cut out separately.' },
    },
    {
      key: 'mode',
      type: 'select',
      defaultValue: 'subject',
      label: { zh: '抠图对象', en: 'Cutout' },
      hint: { zh: '按主体、人物、商品或文字保留；也可自定义。', en: 'Keep the subject, person, product or text; custom is also allowed.' },
      options: [
        { value: 'subject', label: { zh: '主体', en: 'Subject' } },
        { value: 'person', label: { zh: '人物', en: 'Person' } },
        { value: 'goods', label: { zh: '商品', en: 'Product' } },
        { value: 'text', label: { zh: '文字', en: 'Text' } },
        { value: 'custom', label: { zh: '自定义', en: 'Custom' } },
      ],
    },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充指令', en: 'Extra instruction' },
      placeholder: { zh: '可选；选择「自定义」时必填，例如：只保留左上角的 logo', en: 'Optional; required for Custom, e.g. keep only the logo in the top-left' },
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择支持图生图与透明输出的模型', en: 'Prefer a model that supports image-to-image with transparency' }) },
  ],
  run: runImageCutout,
}
