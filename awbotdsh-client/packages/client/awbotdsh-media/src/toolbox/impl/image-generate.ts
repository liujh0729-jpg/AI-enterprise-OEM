import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { text } from './shared.js'

const SIZES = ['1024x1024', '1024x1536', '1536x1024', '1280x720', '720x1280', 'auto']

async function runImageGenerate(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const prompt = text(input.prompt)
  if (!prompt) throw new Error('请填写图片提示词')
  const model = text(input.model)
  const size = text(input.size)
  run.progress(0, 1, '正在生成图片')
  const files = await run.image({
    prompt,
    ...(model ? { model } : {}),
    ...(size ? { size } : {}),
  })
  run.progress(1, 1, '完成')
  return { prompt, images: files, count: files.length }
}

/** Native text-to-image through the AIPDD image gateway. */
export const imageGenerateExecutor: ToolExecutor = {
  fields: [
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '提示词', en: 'Prompt' },
      placeholder: { zh: '主体、场景、光线、构图与画风', en: 'Subject, scene, lighting, composition and style' },
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint() },
    {
      key: 'size',
      type: 'select',
      label: { zh: '尺寸', en: 'Size' },
      options: SIZES.map(value => ({ value, label: { zh: value, en: value } })),
      defaultValue: '1024x1024',
    },
  ],
  run: runImageGenerate,
}
