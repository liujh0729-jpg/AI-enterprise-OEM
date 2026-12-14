import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

const STRENGTH_PROMPTS: Readonly<Record<string, string>> = {
  standard: '对这张图片做画质修复与超清放大：去除压缩噪点与模糊，恢复边缘和纹理细节，保持原构图、色彩与内容完全不变',
  detail: '对这张图片做高质量超清修复：重点恢复人脸、材质与文字细节，抑制噪点与色块，保持原构图与内容完全不变',
  face: '对这张图片做人像超清修复：重建清晰五官、发丝与皮肤质感，避免过度磨皮与变形，保持人物身份与原构图不变',
}

async function runImageRestore(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images)
  if (images.length === 0) throw new Error('请至少上传一张图片')
  const strength = oneOf(input.strength, ['standard', 'detail', 'face'] as const, 'standard')
  const custom = text(input.prompt)
  const prompt = [STRENGTH_PROMPTS[strength], custom].filter(Boolean).join('；')
  const model = text(input.model)
  const scale = text(input.scale)
  const outputs = []
  for (const [index, image] of images.entries()) {
    run.progress(index, images.length, `修复第 ${index + 1}/${images.length} 张`)
    const bytes = await run.read(image.relative)
    const files = await run.image({
      prompt,
      ...(model ? { model } : {}),
      ...(scale ? { size: scale } : {}),
      images: [{ name: image.name, bytes }],
    })
    outputs.push(...files)
  }
  run.progress(images.length, images.length, '完成')
  return { prompt, images: outputs, count: outputs.length }
}

/** Native image upscale/restore: one image-edit call per uploaded image with a restore prompt. */
export const imageRestoreExecutor: ToolExecutor = {
  fields: [
    {
      key: 'strength',
      type: 'select',
      defaultValue: 'standard',
      label: { zh: '修复侧重', en: 'Focus' },
      hint: { zh: '按素材选择侧重；都会保持原构图与内容。', en: 'Pick by material; composition and content are preserved.' },
      options: [
        { value: 'standard', label: { zh: '通用', en: 'General' } },
        { value: 'detail', label: { zh: '细节 / 纹理', en: 'Detail / texture' } },
        { value: 'face', label: { zh: '人像', en: 'Portrait' } },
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
      key: 'scale',
      type: 'select',
      label: { zh: '输出尺寸', en: 'Output size' },
      hint: { zh: '留空沿用模型默认；放大比例受所选模型能力限制。', en: 'Leave empty for the model default; the scale is bounded by the chosen model.' },
      options: ['1024x1024', '1536x1024', '1024x1536', '2048x2048', 'auto'].map(value => ({ value, label: { zh: value, en: value } })),
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择擅长修复 / 超分的图生图模型', en: 'Prefer a restore/upscale image-to-image model' }) },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充指令', en: 'Extra instruction' },
      placeholder: { zh: '可选：如「保留胶片颗粒」「文字要清晰可读」', en: 'Optional: keep film grain, keep text readable' },
    },
  ],
  run: runImageRestore,
}
