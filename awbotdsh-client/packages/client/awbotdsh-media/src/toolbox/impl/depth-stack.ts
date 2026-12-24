import type { ToolExecutor } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolRun } from '../run.js'
import { planDepthStack, titleFontPx } from '../../pipeline/depth-stack.js'
import { oneOf, text, uploads } from './shared.js'

/**
 * 深度叠字：人物从大字后面穿出。
 *
 * 熔炼自 Hypit 的 depth-stack 思路，做成本地两步图生图：
 * ① 抠出主体（透明人像）；② 在背景上叠大标题，文字放人物身后或身前。
 * 全部走本插件的图像模型，不依赖外部服务。
 */
async function runDepthStack(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const files = uploads(input.image)
  const first = files[0]
  if (first === undefined) throw new Error('请上传一张含人物的图片')
  const title = text(input.title)
  if (!title) throw new Error('请填写要叠放的标题文字')
  const placement = oneOf(input.placement, ['behindSubject', 'frontOfSubject'] as const, 'behindSubject')
  const position = oneOf(input.position, ['top', 'middle', 'bottom'] as const, 'middle')
  const color = text(input.color)
  const model = text(input.model)
  const plan = planDepthStack({
    source: { name: first.name, relative: first.relative },
    title,
    placement,
    position,
    ...(color ? { color } : {}),
  })
  const info = await run.probeStrict(first.relative)
  const bytes = await run.read(first.relative)

  run.progress(0, 3, '抠出主体')
  const cutout = await run.image({
    prompt: plan.cutoutPrompt,
    ...(model ? { model } : {}),
    size: `${Math.max(16, info.width)}x${Math.max(16, info.height)}`,
    images: [{ name: first.name, bytes }],
  })
  const subject = cutout[0]
  if (subject === undefined) throw new Error('抠图没有返回结果')
  const subjectBytes = await run.read(subject.relative)

  run.progress(1, 3, '叠加大标题')
  const fontSize = titleFontPx(Math.max(16, info.height))
  const overlay = await run.image({
    prompt: `${plan.overlayPrompt} 字号约占画面高度 ${Math.round(fontSize / Math.max(16, info.height) * 100)}%。`,
    ...(model ? { model } : {}),
    size: `${Math.max(16, info.width)}x${Math.max(16, info.height)}`,
    images: [{ name: first.name, bytes }, { name: subject.relative.split('/').at(-1) ?? 'subject.png', bytes: subjectBytes }],
  })
  const result = overlay[0]
  if (result === undefined) throw new Error('叠字没有返回结果')
  run.progress(3, 3, '完成')
  return {
    title,
    placement,
    position,
    font_px: fontSize,
    subject,
    prompts: plan,
    image: result,
    images: overlay,
  }
}

/** 深度叠字：主体抠图 + 大字叠层。 */
export const depthStackExecutor: ToolExecutor = {
  fields: [
    { key: 'image', type: 'upload', accept: 'image', multiple: false, label: { zh: '含人物的图片', en: 'Image with a subject' } },
    { key: 'title', type: 'text', label: { zh: '大标题', en: 'Big title' } },
    {
      key: 'placement', type: 'select', defaultValue: 'behindSubject', label: { zh: '文字层级', en: 'Text layer' },
      options: [
        { value: 'behindSubject', label: { zh: '在人物身后（穿出效果）', en: 'Behind subject' } },
        { value: 'frontOfSubject', label: { zh: '压在人物前面', en: 'In front of subject' } },
      ],
    },
    {
      key: 'position', type: 'select', defaultValue: 'middle', label: { zh: '文字位置', en: 'Text position' },
      options: [
        { value: 'top', label: { zh: '上部', en: 'Top' } },
        { value: 'middle', label: { zh: '中部', en: 'Middle' } },
        { value: 'bottom', label: { zh: '下部', en: 'Bottom' } },
      ],
    },
    { key: 'color', type: 'text', label: { zh: '文字颜色（描述）', en: 'Text color (described)' }, placeholder: { zh: '如：米白、亮橙', en: 'e.g. cream, bright orange' } },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint() },
  ],
  run: runDepthStack,
}
