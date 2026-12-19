import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

const BLEND_MODES = ['keep', 'match'] as const

/**
 * 换背景提示词：人物保持不变，只替换背景，并按 blend 决定光线处理。
 * @param hasBackground - 是否上传了背景参考图。
 * @param description - 用户填写的背景描述。
 * @param blend - keep 保留原光线，match 贴合新背景光线。
 * @returns 交给图像模型的提示词。
 */
function backgroundPrompt(hasBackground: boolean, description: string, blend: 'keep' | 'match'): string {
  const background = hasBackground
    ? '把背景换成第二张参考图中的背景，保持参考背景的构图、色调与氛围'
    : `把背景换成：${description}`
  const lighting = blend === 'keep'
    ? '保留人物原有的光线方向与明暗，不要重打光'
    : '让人物的光线、色调与阴影贴合新背景的环境光'
  return [
    '只做换背景编辑：保留人物的边缘、发丝、姿势、表情与服装完全不变',
    '去掉原背景，不要留下原背景的任何元素',
    background,
    lighting,
    '人物与新背景整体自然融合，没有抠图边缘、光晕或生硬的接缝',
  ].join('；')
}

async function runImageBgReplace(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images)
  if (images.length === 0) throw new Error('请至少上传一张目标图片')
  const [backgroundFile] = uploads(input.background)
  const description = text(input.prompt)
  if (backgroundFile === undefined && !description) throw new Error('请上传背景参考图或填写背景描述')
  const blend = oneOf(input.blend, BLEND_MODES, 'match')
  const prompt = backgroundPrompt(backgroundFile !== undefined, description, blend)
  const model = text(input.model)
  const background = backgroundFile
    ? { name: backgroundFile.name, bytes: await run.read(backgroundFile.relative) }
    : undefined
  const outputs: ToolFile[] = []
  for (const [index, image] of images.entries()) {
    run.progress(index, images.length, `换背景第 ${index + 1}/${images.length} 张`)
    const bytes = await run.read(image.relative)
    const files = await run.image({
      prompt,
      ...(model ? { model } : {}),
      images: [{ name: image.name, bytes }, ...(background ? [background] : [])],
    })
    outputs.push(...files)
  }
  run.progress(images.length, images.length, '完成')
  return { prompt, images: outputs, count: outputs.length }
}

/** Native background replacement: one image-edit call per target image, optional background reference as a second image. */
export const imageBgReplaceExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 20,
      label: { zh: '目标图片', en: 'Target images' },
      hint: { zh: '要换背景的图片，支持批量；每张单独走一次图生图。', en: 'Images to re-background; batch supported, one image-edit call each.' },
    },
    {
      key: 'background',
      type: 'upload',
      accept: 'image',
      multiple: false,
      maxFiles: 1,
      label: { zh: '背景参考图', en: 'Background reference' },
      hint: { zh: '可选：也可以只用提示词描述背景。', en: 'Optional: you can describe the background in the prompt instead.' },
    },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '背景描述', en: 'Background description' },
      placeholder: { zh: '例如「海边黄昏」', en: 'e.g. seaside at dusk' },
    },
    {
      key: 'blend',
      type: 'select',
      label: { zh: '光线处理', en: 'Lighting' },
      options: [
        { value: 'keep', label: { zh: '保留原光线', en: 'Keep original lighting' } },
        { value: 'match', label: { zh: '匹配新背景光线', en: 'Match new background lighting' } },
      ],
      defaultValue: 'match',
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择支持多参考图的图生图模型', en: 'Prefer a multi-reference image-to-image model' }) },
  ],
  run: runImageBgReplace,
}
