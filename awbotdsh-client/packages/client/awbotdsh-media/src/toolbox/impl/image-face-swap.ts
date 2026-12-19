import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { text, uploads } from './shared.js'

/**
 * 换脸提示词：目标图决定画面，参考图只决定长相。
 * 姿势、表情、发型走势、服装、场景、景深与光线都归目标图，构图不动。
 */
function swapPrompt(extra: string): string {
  return [
    '第一张是目标图片，第二张是人脸参考图。',
    '保留目标图片的姿势、表情、发型走势、服装、场景、景深与光线，不要改变构图、镜头或画面比例。',
    '只把人物的五官与脸型替换成参考图里的长相，使其与参考一致；',
    '肤色与光影要和目标图的原有环境自然融合，边缘过渡干净，不出现换脸痕迹或塑料质感。',
    ...(extra ? [`补充指令：${extra}`] : []),
  ].join('')
}

async function runImageFaceSwap(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const targets = uploads(input.images).slice(0, 20)
  if (targets.length === 0) throw new Error('请上传目标图片')
  const [face] = uploads(input.face)
  if (face === undefined) throw new Error('请上传人脸参考图')
  const prompt = swapPrompt(text(input.prompt))
  const model = text(input.model)
  const faceBytes = await run.read(face.relative)
  const faceImage = { name: face.name, bytes: faceBytes }
  const outputs = []
  for (const [index, target] of targets.entries()) {
    run.progress(index, targets.length, `换脸第 ${index + 1}/${targets.length} 张`)
    const targetBytes = await run.read(target.relative)
    const files = await run.image({
      prompt,
      images: [{ name: target.name, bytes: targetBytes }, faceImage],
      ...(model ? { model } : {}),
    })
    outputs.push(...files)
  }
  run.progress(targets.length, targets.length, '完成')
  return { images: outputs, count: outputs.length }
}

/** 图片换脸：逐张目标图与参考脸一起送进图像模型，返回全部产物。 */
export const imageFaceSwapExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 20,
      label: { zh: '目标图片', en: 'Target images' },
      hint: { zh: '要被换脸的图片，可批量上传；每张单独生成一次。', en: 'Images to swap; batch supported, one generation per image.' },
    },
    {
      key: 'face',
      type: 'upload',
      accept: 'image',
      multiple: false,
      maxFiles: 1,
      label: { zh: '人脸参考图', en: 'Face reference' },
      hint: { zh: '提供长相的参考脸；五官与脸型会替换成这张图的样子。', en: 'The face to borrow; features and face shape follow this image.' },
    },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充指令', en: 'Extra instructions' },
      placeholder: { zh: '可选：例如保留原图妆容、只换正脸人物', en: 'Optional: e.g. keep original makeup, swap only the front face' },
    },
    {
      key: 'model',
      type: 'model',
      modelKind: 'image',
      label: { zh: '图像模型', en: 'Image model' },
      hint: modelFieldHint({ zh: '建议选择支持多图输入的人像模型', en: 'Prefer a portrait model that accepts multiple images' }),
    },
  ],
  run: runImageFaceSwap,
}
