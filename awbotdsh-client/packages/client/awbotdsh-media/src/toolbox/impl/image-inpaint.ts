import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

const SIZES = ['auto', '1024x1024', '1024x1536', '1536x1024'] as const

/** 在用户描述后补充蒙版语义与一致性要求，避免模型重绘整张图。 */
function inpaintPrompt(prompt: string): string {
  return [
    prompt,
    '只修改蒙版白色区域的内容，蒙版黑色区域保持原样；',
    '重绘部分要与原图的整体光影、透视与风格一致，不改变原图构图。',
  ].join('\n')
}

async function runImageInpaint(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const [source] = uploads(input.images)
  if (source === undefined) throw new Error('请上传一张要重绘的图片')
  const [maskFile] = uploads(input.mask)
  if (maskFile === undefined) throw new Error('请上传蒙版图片：白色区域会被重绘，黑色区域保留')
  const prompt = text(input.prompt)
  if (!prompt) throw new Error('请填写重绘描述')
  const model = text(input.model)
  const size = oneOf(input.size, SIZES, 'auto')
  run.progress(0, 1, '正在重绘图片')
  const files = await run.image({
    prompt: inpaintPrompt(prompt),
    ...(model ? { model } : {}),
    ...(size === 'auto' ? {} : { size }),
    images: [{ name: source.name, bytes: await run.read(source.relative) }],
    mask: { name: maskFile.name, bytes: await run.read(maskFile.relative) },
  })
  run.progress(1, 1, '完成')
  return { prompt, images: files, count: files.length }
}

/** Native masked inpainting: only the white mask area is repainted. */
export const imageInpaintExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: false,
      maxFiles: 1,
      label: { zh: '图片', en: 'Image' },
      hint: { zh: '要局部重绘的原图。', en: 'The image to inpaint.' },
    },
    {
      key: 'mask',
      type: 'upload',
      accept: 'image',
      multiple: false,
      maxFiles: 1,
      label: { zh: '蒙版', en: 'Mask' },
      hint: { zh: '与原图同尺寸：白色区域会被重绘，黑色区域保留。', en: 'Same size as the image: white areas are repainted, black areas are kept.' },
    },
    {
      key: 'prompt',
      type: 'textarea',
      required: true,
      label: { zh: '重绘描述', en: 'Inpaint prompt' },
      placeholder: { zh: '描述白色区域里要变成什么', en: 'Describe what the white area should become' },
    },
    {
      key: 'size',
      type: 'select',
      defaultValue: 'auto',
      label: { zh: '尺寸', en: 'Size' },
      hint: { zh: 'auto 跟随原图尺寸。', en: 'auto follows the source image size.' },
      options: ['auto', '1024x1024', '1024x1536', '1536x1024'].map(value => ({ value, label: { zh: value, en: value } })),
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择支持蒙版重绘的模型', en: 'Prefer a model that supports masked inpainting' }) },
  ],
  run: runImageInpaint,
}
