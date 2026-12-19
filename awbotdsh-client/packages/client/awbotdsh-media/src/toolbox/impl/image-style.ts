import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

/** Selectable styles; the value is what the form stores, the name is what the model reads. */
const STYLE_KEYS = ['anime', 'oil', 'watercolor', 'cyberpunk', 'render3d', 'pixel', 'sketch', 'comic', 'custom'] as const

type StyleKey = (typeof STYLE_KEYS)[number]

const STYLE_NAMES: Readonly<Record<StyleKey, string>> = {
  anime: '动漫',
  oil: '油画',
  watercolor: '水彩',
  cyberpunk: '赛博朋克',
  render3d: '3D 渲染',
  pixel: '像素风',
  sketch: '素描',
  comic: '漫画',
  custom: '自定义',
}

const STRENGTH_KEYS = ['light', 'medium', 'strong'] as const

type StrengthKey = (typeof STRENGTH_KEYS)[number]

/** How much of the original composition each strength keeps. */
const STRENGTH_KEEP: Readonly<Record<StrengthKey, string>> = {
  light: '轻度风格化，尽量保留原图的构图、主体位置、光影与细节',
  medium: '中度风格化，保留原图构图与主体轮廓',
  strong: '强烈风格化，可以大幅改变笔触、色彩与质感',
}

/**
 * 风格化提示词：先点明目标风格，再说明保留程度，最后附上补充指令。
 * @param styleName - 风格的中文名。
 * @param keep - 强度对应的保留程度描述。
 * @param extra - 用户填写的补充指令，可为空。
 * @param referenceCount - 除主图外的风格参考图数量。
 * @returns 交给图像模型的提示词。
 */
function stylePrompt(styleName: string, keep: string, extra: string, referenceCount: number): string {
  const parts = [`把图片转换成${styleName}风格`, keep, '保持主体与构图可辨']
  if (referenceCount > 0) parts.push(`其余 ${referenceCount} 张图片只作为风格参考，不要照搬其中的内容`)
  const head = parts.join('，')
  return extra ? `${head}；${extra}` : head
}

async function runImageStyle(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images).slice(0, 4)
  if (images.length === 0) throw new Error('请至少上传一张图片：第一张是主图，其余作为风格参考')
  const style = oneOf(input.style, STYLE_KEYS, 'anime')
  const strength = oneOf(input.strength, STRENGTH_KEYS, 'medium')
  const extra = text(input.prompt)
  if (style === 'custom' && !extra) throw new Error('选择「自定义」风格时请填写补充指令，描述想要的画风')
  const model = text(input.model)
  const prompt = stylePrompt(STYLE_NAMES[style], STRENGTH_KEEP[strength], extra, images.length - 1)
  run.progress(0, 1, '正在风格化图片')
  const files = await run.image({
    prompt,
    ...(model ? { model } : {}),
    images: await Promise.all(images.map(async image => ({ name: image.name, bytes: await run.read(image.relative) }))),
  })
  run.progress(1, 1, '完成')
  return { style, strength, images: files, count: files.length }
}

/** Native image stylization (kind `image-style`): the first upload is the subject, the rest guide the style. */
export const imageStyleExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 4,
      label: { zh: '图片', en: 'Images' },
      hint: { zh: '第一张是主图，其余作为风格参考；最多 4 张。', en: 'The first image is the subject; the rest guide the style. Up to 4.' },
    },
    {
      key: 'style',
      type: 'select',
      defaultValue: 'anime',
      label: { zh: '风格', en: 'Style' },
      hint: { zh: '选择目标画风；「自定义」需要在补充指令里描述。', en: 'Target style; “Custom” needs a description in the extra instructions.' },
      options: [
        { value: 'anime', label: { zh: '动漫', en: 'Anime' } },
        { value: 'oil', label: { zh: '油画', en: 'Oil painting' } },
        { value: 'watercolor', label: { zh: '水彩', en: 'Watercolor' } },
        { value: 'cyberpunk', label: { zh: '赛博朋克', en: 'Cyberpunk' } },
        { value: 'render3d', label: { zh: '3D 渲染', en: '3D render' } },
        { value: 'pixel', label: { zh: '像素风', en: 'Pixel art' } },
        { value: 'sketch', label: { zh: '素描', en: 'Sketch' } },
        { value: 'comic', label: { zh: '漫画', en: 'Comic' } },
        { value: 'custom', label: { zh: '自定义', en: 'Custom' } },
      ],
    },
    {
      key: 'strength',
      type: 'select',
      defaultValue: 'medium',
      label: { zh: '强度', en: 'Strength' },
      hint: { zh: '保留原构图的程度：轻度最接近原图，强烈变化最大。', en: 'How much of the original composition is kept: light stays closest, strong changes most.' },
      options: [
        { value: 'light', label: { zh: '轻度', en: 'Light' } },
        { value: 'medium', label: { zh: '中度', en: 'Medium' } },
        { value: 'strong', label: { zh: '强烈', en: 'Strong' } },
      ],
    },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充指令', en: 'Extra instructions' },
      placeholder: { zh: '例如「加厚笔触、暖色调」；自定义风格时必填', en: 'e.g. thicker strokes, warm palette; required for Custom' },
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择支持多参考图的图生图模型', en: 'Prefer a multi-reference image-to-image model' }) },
  ],
  run: runImageStyle,
}
