import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { count, oneOf, text, uploads } from './shared.js'

/** One element the model is asked to cut out: a transparent PNG on a full-size canvas. */
interface SplitPart {
  readonly name: string
  readonly prompt: string
}

/** What the user wants split, as a short list of elements. */
function partsOf(input: Record<string, unknown>): SplitPart[] {
  const mode = oneOf(input.mode, ['subject', 'text', 'objects', 'custom'] as const, 'subject')
  if (mode === 'subject') return [{ name: 'subject', prompt: '画面主体（人物、动物、产品等最突出的对象）' }]
  if (mode === 'text') return [{ name: 'text', prompt: '画面中的全部文字、标题、字幕与标签' }]
  if (mode === 'custom') {
    const custom = text(input.elements)
    if (!custom) throw new Error('选择「自定义」时请填写要拆分的主体，逗号或换行分隔')
    return custom.split(/[,，、\n]+/).map(item => item.trim()).filter(Boolean).slice(0, 8)
      .map((item, index) => ({ name: `element-${index + 1}`, prompt: item }))
  }
  const items = text(input.elements) === ''
    ? []
    : text(input.elements).split(/[,，、\n]+/).map(item => item.trim()).filter(Boolean).slice(0, 8)
  if (items.length === 0) throw new Error('选择「多个对象」时请在 elements 里填写要拆分的对象，例如「人物, 天空, 建筑」')
  return items.map((item, index) => ({ name: `object-${index + 1}`, prompt: item }))
}

/** Splitting prompt: one element only, everything else transparent, keep the original framing. */
function splitPrompt(part: SplitPart, width: number, height: number): string {
  return [
    `从原图中单独抠出「${part.prompt}」，输出与源图同尺寸（${width}x${height}）的透明背景 PNG。`,
    '只保留该主体本身的像素（含自然的边缘与发丝细节），其它内容全部变为完全透明；',
    '保持主体的原始位置、大小、比例、朝向、光影与色彩，不移动、不缩放、不重绘、不补画背景。',
  ].join('')
}

/** Composite a transparent part over white so the cutout is readable in previews that ignore alpha. */
async function previewOf(run: ToolRun, part: ToolFile): Promise<ToolFile> {
  const target = await run.asset(`layer-split-preview-${Date.now().toString(36)}.png`)
  await run.ffmpeg([
    '-y', '-i', run.absolute(part.relative),
    '-vf', 'format=rgba,split[fg][base];[base]drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill[bg];[bg][fg]overlay=0:0',
    '-frames:v', '1', target.path,
  ], '生成图层预览')
  return target
}

async function runImageLayerSplit(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const [source] = uploads(input.images)
  if (source === undefined) throw new Error('请至少上传一张图片')
  const max = count(input.layers, 4, 1, 8)
  const parts = partsOf(input).slice(0, max)
  const model = text(input.model)
  const size = text(input.size)
  const info = await run.probeStrict(source.relative)
  if (info.width <= 0 || info.height <= 0) throw new Error('无法读取源图尺寸，请换一张图片')
  const sourceBytes = await run.read(source.relative)

  const layers: Array<Record<string, unknown>> = []
  for (const [index, part] of parts.entries()) {
    run.progress(index, parts.length, `拆分第 ${index + 1}/${parts.length} 层：${part.prompt}`)
    const files = await run.image({
      prompt: splitPrompt(part, info.width, info.height),
      ...(model ? { model } : {}),
      ...(size ? { size } : {}),
      images: [{ name: source.name, bytes: sourceBytes }],
    })
    const file = files[0]
    if (file === undefined) throw new Error(`第 ${index + 1} 层没有返回可用产物`)
    const preview = await previewOf(run, file).catch(() => null)
    layers.push({
      index: index + 1,
      name: part.name,
      prompt: part.prompt,
      image: file,
      ...(preview === null ? {} : { preview }),
    })
  }
  run.progress(parts.length, parts.length, '完成')
  return { source: { width: info.width, height: info.height }, layers, count: layers.length }
}

/** Native layer split: one transparent cutout per element through the AIPDD image gateway. */
export const imageLayerSplitExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: false,
      maxFiles: 1,
      label: { zh: '图片', en: 'Image' },
      hint: { zh: '要拆分成多个图层的原图。', en: 'The image to split into layers.' },
    },
    {
      key: 'mode',
      type: 'select',
      defaultValue: 'subject',
      label: { zh: '拆分方式', en: 'Split' },
      hint: { zh: '按单个主体、画面文字、多个对象或自定义主体拆分。', en: 'Split by subject, text, objects or custom elements.' },
      options: [
        { value: 'subject', label: { zh: '主体', en: 'Subject' } },
        { value: 'text', label: { zh: '文字', en: 'Text' } },
        { value: 'objects', label: { zh: '多个对象', en: 'Objects' } },
        { value: 'custom', label: { zh: '自定义', en: 'Custom' } },
      ],
    },
    {
      key: 'elements',
      type: 'textarea',
      label: { zh: '对象 / 主体', en: 'Objects / elements' },
      when: { key: 'mode', in: ['objects', 'custom'] },
      placeholder: { zh: '逗号或换行分隔，例如：人物, 天空, 建筑', en: 'Comma or newline separated, e.g. person, sky, building' },
    },
    {
      key: 'layers',
      type: 'number',
      defaultValue: 4,
      min: 1,
      max: 8,
      label: { zh: '层数', en: 'Layers' },
      hint: { zh: '最多拆分出的图层数，每层单独调用一次模型。', en: 'Maximum layers; each layer is one model call.' },
    },
    {
      key: 'size',
      type: 'select',
      label: { zh: '输出尺寸', en: 'Output size' },
      options: ['auto', '1024x1024', '1024x1536', '1536x1024'].map(value => ({ value, label: { zh: value, en: value } })),
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择支持图生图与透明输出的模型', en: 'Prefer a model that supports image-to-image with transparency' }) },
  ],
  run: runImageLayerSplit,
}
