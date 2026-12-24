import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

/** 可选表情；值来自表单，中文名进入提示词。 */
const EXPRESSION_KEYS = ['smile', 'laugh', 'surprised', 'serious', 'wink', 'sad', 'custom'] as const

type ExpressionKey = (typeof EXPRESSION_KEYS)[number]

const EXPRESSION_NAMES: Readonly<Record<Exclude<ExpressionKey, 'custom'>, string>> = {
  smile: '微笑',
  laugh: '大笑',
  surprised: '惊讶',
  serious: '严肃',
  wink: '眨眼',
  sad: '悲伤',
}

/** 年龄感选项；keep 表示不动。 */
const AGE_KEYS = ['keep', 'younger', 'older'] as const

type AgeKey = (typeof AGE_KEYS)[number]

const AGE_HINTS: Readonly<Record<Exclude<AgeKey, 'keep'>, string>> = {
  younger: '轻微降低年龄感：柔化细纹、让肤色更均匀通透，幅度要小、自然',
  older: '轻微增加年龄感：加深细纹与岁月痕迹，幅度要小、自然',
}

/**
 * 表情编辑提示词：只改表情（必要时微调年龄感），其余一切保持不变。
 * @param expression - 表情选项；custom 时用补充指令描述。
 * @param age - 年龄感选项；keep 不写任何年龄描述。
 * @param extra - 用户填写的补充指令，可为空。
 * @returns 交给图像模型的提示词。
 */
function expressionPrompt(expression: ExpressionKey, age: AgeKey, extra: string): string {
  const head = expression === 'custom'
    ? `只改变人物的表情：${extra}`
    : `只改变人物的表情：把表情调整为${EXPRESSION_NAMES[expression]}`
  const supplement = expression === 'custom' ? '' : extra
  return [
    head,
    age === 'keep' ? '' : AGE_HINTS[age],
    supplement,
    '保留人物身份、脸型特征、发型、服装、姿势、背景、构图与光线不变',
    '表情自然可信，牙齿与眼睛细节合理，不改变画质、清晰度与色调',
  ].filter(Boolean).join('；')
}

async function runImageExpression(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images).slice(0, 20)
  if (images.length === 0) throw new Error('请至少上传一张人像图片')
  const expression = oneOf(input.expression, EXPRESSION_KEYS, 'smile')
  const age = oneOf(input.age, AGE_KEYS, 'keep')
  const extra = text(input.prompt)
  if (expression === 'custom' && !extra) throw new Error('选择「自定义」表情时请填写补充指令，描述想要的表情')
  const model = text(input.model)
  const prompt = expressionPrompt(expression, age, extra)
  const outputs: ToolFile[] = []
  for (const [index, image] of images.entries()) {
    run.progress(index, images.length, `编辑表情第 ${index + 1}/${images.length} 张`)
    const files = await run.image({
      prompt,
      ...(model ? { model } : {}),
      images: [{ name: image.name, bytes: await run.read(image.relative) }],
    })
    outputs.push(...files)
  }
  run.progress(images.length, images.length, '完成')
  return { expression, age, images: outputs, count: outputs.length }
}

/** Native expression editing (kind `image-expression`): one portrait edit per upload. */
export const imageExpressionExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 20,
      label: { zh: '人像图片', en: 'Portrait images' },
      hint: { zh: '要改表情的人像，支持批量；每张单独走一次图生图。', en: 'Portraits to re-express; batch supported, one image-edit call each.' },
    },
    {
      key: 'expression',
      type: 'select',
      defaultValue: 'smile',
      label: { zh: '表情', en: 'Expression' },
      hint: { zh: '只改变表情，人物身份与画面保持不变。', en: 'Only the expression changes; identity and framing stay.' },
      options: [
        { value: 'smile', label: { zh: '微笑', en: 'Smile' } },
        { value: 'laugh', label: { zh: '大笑', en: 'Laugh' } },
        { value: 'surprised', label: { zh: '惊讶', en: 'Surprised' } },
        { value: 'serious', label: { zh: '严肃', en: 'Serious' } },
        { value: 'wink', label: { zh: '眨眼', en: 'Wink' } },
        { value: 'sad', label: { zh: '悲伤', en: 'Sad' } },
        { value: 'custom', label: { zh: '自定义', en: 'Custom' } },
      ],
    },
    {
      key: 'age',
      type: 'select',
      defaultValue: 'keep',
      label: { zh: '年龄感', en: 'Apparent age' },
      hint: { zh: '轻微调整年龄感，不改变人物身份。', en: 'Slightly adjusts apparent age without changing identity.' },
      options: [
        { value: 'keep', label: { zh: '保持', en: 'Keep' } },
        { value: 'younger', label: { zh: '年轻一些', en: 'Younger' } },
        { value: 'older', label: { zh: '年长一些', en: 'Older' } },
      ],
    },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充指令', en: 'Extra instructions' },
      placeholder: { zh: '可选：如「露齿笑、眼神看向镜头」；自定义表情时必填', en: 'Optional: e.g. toothy smile, looking at the camera; required for Custom' },
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择支持图生图的人像编辑模型', en: 'Prefer an image-to-image portrait model' }) },
  ],
  run: runImageExpression,
}
