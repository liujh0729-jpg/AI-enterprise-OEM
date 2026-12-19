import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

const SPECS = ['1inch', '2inch', 'small2', 'big1', 'passport', 'visa', 'custom'] as const

const BACKGROUNDS = ['white', 'blue', 'red', 'gray', 'keep'] as const

type Background = (typeof BACKGROUNDS)[number]

/** 纯色证件照背景的中文描述；keep 不在表内，单独处理。 */
const BACKGROUND_COLOR: Readonly<Record<Exclude<Background, 'keep'>, string>> = {
  white: '白色',
  blue: '蓝色',
  red: '红色',
  gray: '灰色',
}

/**
 * 常见证件照规格的像素尺寸（约 300 DPI）。
 *
 * 一寸 295x413、二寸 413x579、小二寸 413x531、大一寸/护照 390x567、签证 600x600；
 * 未知规格按一寸。自定义规格由调用方保留原图尺寸，不在这里处理。
 * @param spec - 规格标识，如 `1inch`、`passport`。
 * @returns 目标宽高（像素）。
 */
export function idPhotoSize(spec: string): { width: number; height: number } {
  switch (spec) {
    case '2inch':
      return { width: 413, height: 579 }
    case 'small2':
      return { width: 413, height: 531 }
    case 'big1':
    case 'passport':
      return { width: 390, height: 567 }
    case 'visa':
      return { width: 600, height: 600 }
    default:
      return { width: 295, height: 413 }
  }
}

/**
 * 证件照提示词：保留人物特征，按背景选项换底或保留原背景，再规整构图。
 * @param background - 背景色选项；keep 表示保留原背景。
 * @param width - 目标宽度（像素）。
 * @param height - 目标高度（像素）。
 * @param extra - 用户填写的补充指令。
 * @returns 交给图像模型的提示词。
 */
function idPhotoPrompt(background: Background, width: number, height: number, extra: string): string {
  const framing = `输出 ${width}x${height} 的标准证件照：人物正面居中、头部占比合适（头部约占画面高度三分之二）、双肩平齐，画面边缘干净`
  const backdrop = background === 'keep'
    ? '保留原背景，只调整构图、裁剪与光线，让人物更规整'
    : `去掉原背景，换成${BACKGROUND_COLOR[background]}纯色证件照背景，背景均匀干净、没有纹理与杂物`
  const lighting = background === 'keep'
    ? '保留人物脸部特征、发型、表情与自然光影，只做轻微的光线校正'
    : '保留人物脸部特征、发型、表情与自然光影，人物与新背景的光线统一，不留抠图边缘或光晕'
  return [framing, backdrop, lighting, extra].filter(Boolean).join('；')
}

async function runImageIdPhoto(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images)
  if (images.length === 0) throw new Error('请至少上传一张图片')
  const spec = oneOf(input.spec, SPECS, '1inch')
  const background = oneOf(input.bg, BACKGROUNDS, 'white')
  const extra = text(input.prompt)
  const model = text(input.model)
  const outputs: ToolFile[] = []
  for (const [index, image] of images.entries()) {
    run.progress(index, images.length, `制作证件照第 ${index + 1}/${images.length} 张`)
    const info = await run.probeStrict(image.relative)
    if (info.width <= 0 || info.height <= 0) {
      throw new Error('无法读取图片尺寸：请换一张常见格式的图片（PNG/JPG/WebP）后重试')
    }
    const target = spec === 'custom' ? { width: info.width, height: info.height } : idPhotoSize(spec)
    const prompt = idPhotoPrompt(background, target.width, target.height, extra)
    const bytes = await run.read(image.relative)
    const files = await run.image({
      prompt,
      ...(model ? { model } : {}),
      size: `${target.width}x${target.height}`,
      images: [{ name: image.name, bytes }],
    })
    outputs.push(...files)
  }
  run.progress(images.length, images.length, '完成')
  return { spec, bg: background, images: outputs, count: outputs.length }
}

/** Native ID photo maker: one image-edit call per upload, resized to the chosen spec. */
export const imageIdPhotoExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 20,
      label: { zh: '图片', en: 'Images' },
      hint: { zh: '要制作证件照的图片，支持批量；每张单独走一次图生图。', en: 'Images to turn into ID photos; batch supported, one image-edit call each.' },
    },
    {
      key: 'spec',
      type: 'select',
      defaultValue: '1inch',
      label: { zh: '规格', en: 'Spec' },
      hint: { zh: '一寸 295x413、二寸 413x579、小二寸 413x531、大一寸/护照 390x567、签证 600x600；自定义保持原图尺寸。', en: '1inch 295x413, 2inch 413x579, small2 413x531, big1/passport 390x567, visa 600x600; custom keeps the source size.' },
      options: [
        { value: '1inch', label: { zh: '一寸', en: '1 inch' } },
        { value: '2inch', label: { zh: '二寸', en: '2 inch' } },
        { value: 'small2', label: { zh: '小二寸', en: 'Small 2 inch' } },
        { value: 'big1', label: { zh: '大一寸', en: 'Big 1 inch' } },
        { value: 'passport', label: { zh: '护照', en: 'Passport' } },
        { value: 'visa', label: { zh: '签证', en: 'Visa' } },
        { value: 'custom', label: { zh: '自定义', en: 'Custom' } },
      ],
    },
    {
      key: 'bg',
      type: 'select',
      defaultValue: 'white',
      label: { zh: '背景色', en: 'Background' },
      options: [
        { value: 'white', label: { zh: '白底', en: 'White' } },
        { value: 'blue', label: { zh: '蓝底', en: 'Blue' } },
        { value: 'red', label: { zh: '红底', en: 'Red' } },
        { value: 'gray', label: { zh: '灰底', en: 'Gray' } },
        { value: 'keep', label: { zh: '保持原背景', en: 'Keep original' } },
      ],
    },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充指令', en: 'Extra instruction' },
      placeholder: { zh: '可选：如「穿深色正装」「表情更严肃」', en: 'Optional: e.g. dark suit, more serious expression' },
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择支持图生图的模型', en: 'Prefer an image-to-image model' }) },
  ],
  run: runImageIdPhoto,
}
