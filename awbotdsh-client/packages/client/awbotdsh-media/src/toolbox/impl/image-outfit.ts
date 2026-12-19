import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { text, uploads } from './shared.js'

/**
 * 换装提示词：只换衣服，其他一切（姿势、脸、发型、体型、场景、光线、构图）都保持不变。
 * @param hasGarment - 是否上传了服装参考图。
 * @param description - 用户填写的服装描述。
 * @returns 交给图像模型的提示词。
 */
function outfitPrompt(hasGarment: boolean, description: string): string {
  const garment = hasGarment
    ? '把人物的衣服换成第二张参考图中的服装，保持参考服装的款式、颜色、图案与材质'
    : `把人物的衣服换成：${description}`
  return [
    '只做换装编辑：保留人物的姿势、脸、发型、体型、场景与光线完全不变',
    garment,
    '布料褶皱、材质与阴影要自然贴合人物身形与光照',
    '不要改变构图与背景',
  ].join('；')
}

async function runImageOutfit(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images)
  if (images.length === 0) throw new Error('请至少上传一张目标图片')
  const [garmentFile] = uploads(input.garment)
  const description = text(input.prompt)
  if (garmentFile === undefined && !description) throw new Error('请上传服装参考图或填写服装描述')
  const prompt = outfitPrompt(garmentFile !== undefined, description)
  const model = text(input.model)
  const garment = garmentFile ? { name: garmentFile.name, bytes: await run.read(garmentFile.relative) } : undefined
  const outputs: ToolFile[] = []
  for (const [index, image] of images.entries()) {
    run.progress(index, images.length, `换装第 ${index + 1}/${images.length} 张`)
    const bytes = await run.read(image.relative)
    const files = await run.image({
      prompt,
      ...(model ? { model } : {}),
      images: [{ name: image.name, bytes }, ...(garment ? [garment] : [])],
    })
    outputs.push(...files)
  }
  run.progress(images.length, images.length, '完成')
  return { prompt, images: outputs, count: outputs.length }
}

/** Native outfit swap: one image-edit call per target image, optional garment reference as a second image. */
export const imageOutfitExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 20,
      label: { zh: '目标图片', en: 'Target images' },
      hint: { zh: '要换装的人物图片，支持批量；每张单独走一次图生图。', en: 'Portraits to re-dress; batch supported, one image-edit call each.' },
    },
    {
      key: 'garment',
      type: 'upload',
      accept: 'image',
      multiple: false,
      maxFiles: 1,
      label: { zh: '服装参考图', en: 'Garment reference' },
      hint: { zh: '可选：也可以只用提示词描述服装。', en: 'Optional: you can describe the garment in the prompt instead.' },
    },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '服装描述', en: 'Garment description' },
      placeholder: { zh: '例如「换成红色连衣裙」', en: 'e.g. swap into a red dress' },
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择支持多参考图的图生图模型', en: 'Prefer a multi-reference image-to-image model' }) },
  ],
  run: runImageOutfit,
}
