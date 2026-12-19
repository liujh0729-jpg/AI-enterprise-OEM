import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

const SCENES = ['studio', 'lifestyle', 'flat', 'gradient', 'custom'] as const

type Scene = (typeof SCENES)[number]

/** 每种预设布景的画面指令；custom 由用户的补充指令代替。 */
const SCENE_DIRECTION: Readonly<Record<Exclude<Scene, 'custom'>, string>> = {
  studio: '影棚布景：纯白无缝背景，柔和均匀的布光，商品下方有轻微自然的投影',
  lifestyle: '生活场景布景：把商品放进真实的使用场景，环境自然，柔和自然光',
  flat: '平铺布景：正上方俯拍，商品平铺在简洁干净的台面上，构图规整',
  gradient: '渐变背景布景：柔和的渐变背景，商业摄影灯光，突出商品质感',
}

/**
 * 一种布景的画面指令。
 * @param scene - 用户选择的布景。
 * @param prompt - 补充指令，自定义布景时必填。
 * @returns 交给图像模型的布景描述。
 */
function sceneDirection(scene: Scene, prompt: string): string {
  if (scene === 'custom') return `按补充指令布景：${prompt}`
  return SCENE_DIRECTION[scene]
}

/**
 * 商品图提示词：商品是唯一主体，只换布景与光线。
 * @param scene - 布景类型。
 * @param prompt - 补充指令。
 * @param hasBackground - 是否上传了背景参考图。
 * @returns 交给图像模型的提示词。
 */
function goodsPrompt(scene: Scene, prompt: string, hasBackground: boolean): string {
  return [
    '商品图生成：第一张参考图中的商品是唯一主体',
    sceneDirection(scene, prompt),
    hasBackground ? '背景使用背景参考图中的背景，保持其构图、色调与氛围' : '',
    '保留商品本身的形状、颜色、材质、logo 与细节完全不变，不虚构商品上没有的特征',
    '商品边缘干净，透视与比例自然，整体是可用于电商详情页的高质量商业图',
  ].filter(Boolean).join('；')
}

async function runImageProductShot(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const goods = uploads(input.images).slice(0, 4)
  if (goods.length === 0) throw new Error('请至少上传一张商品图')
  const scene = oneOf(input.scene, SCENES, 'studio')
  const extra = text(input.prompt)
  if (scene === 'custom' && !extra) throw new Error('选择「自定义」时请填写补充指令')
  const [backgroundFile] = uploads(input.background)
  const prompt = goodsPrompt(scene, extra, backgroundFile !== undefined)
  const model = text(input.model)
  const references = [...goods, ...(backgroundFile === undefined ? [] : [backgroundFile])].slice(0, 4)
  run.progress(0, 1, '正在生成商品图')
  const files = await run.image({
    prompt,
    ...(model ? { model } : {}),
    images: await Promise.all(references.map(async reference => ({
      name: reference.name,
      bytes: await run.read(reference.relative),
    }))),
  })
  run.progress(1, 1, '完成')
  return { scene, images: files, count: files.length }
}

/** Native product shot: the first image is the goods, the rest are style or background references. */
export const imageProductShotExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 4,
      label: { zh: '商品图', en: 'Goods images' },
      hint: { zh: '第一张是商品，其余可作风格参考；最多 4 张。', en: 'The first image is the goods; the rest may guide style. Up to 4.' },
    },
    {
      key: 'scene',
      type: 'select',
      defaultValue: 'studio',
      label: { zh: '布景', en: 'Scene' },
      options: [
        { value: 'studio', label: { zh: '影棚纯白', en: 'Studio white' } },
        { value: 'lifestyle', label: { zh: '生活场景', en: 'Lifestyle' } },
        { value: 'flat', label: { zh: '平铺俯拍', en: 'Flat lay' } },
        { value: 'gradient', label: { zh: '渐变背景', en: 'Gradient' } },
        { value: 'custom', label: { zh: '自定义', en: 'Custom' } },
      ],
    },
    {
      key: 'background',
      type: 'upload',
      accept: 'image',
      multiple: false,
      maxFiles: 1,
      label: { zh: '背景参考图', en: 'Background reference' },
      hint: { zh: '可选：上传后以该图为背景。', en: 'Optional: use this image as the background.' },
    },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充指令', en: 'Extra instructions' },
      placeholder: { zh: '例如「放在木质桌面上，暖光」；自定义布景时必填', en: 'e.g. on a wooden table with warm light; required for a custom scene' },
    },
    {
      key: 'model',
      type: 'model',
      modelKind: 'image',
      label: { zh: '图像模型', en: 'Image model' },
      hint: modelFieldHint({ zh: '建议选择支持多参考图的图生图模型', en: 'Prefer a multi-reference image-to-image model' }),
    },
  ],
  run: runImageProductShot,
}
