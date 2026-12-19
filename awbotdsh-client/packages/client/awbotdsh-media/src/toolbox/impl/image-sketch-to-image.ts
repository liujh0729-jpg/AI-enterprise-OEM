import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

const FINISHES = ['realistic', 'illustration', '3d', 'ui', 'floorplan'] as const

type Finish = (typeof FINISHES)[number]

/** 每种成品类型的质感指令；只描述画面质感，不改动草图的结构与布局。 */
const FINISH_DIRECTION: Readonly<Record<Finish, string>> = {
  realistic: '写实质感：真实的光影与材质，反射与阴影自然，细节清晰，像一张高质量照片',
  illustration: '插画质感：干净的手绘线条与平涂上色，风格统一，没有杂色噪点',
  '3d': '3D 渲染质感：立体建模与全局光照，材质有体积感，阴影柔和',
  ui: '界面稿质感：清晰的 UI 组件与控件层级，排版整齐对齐，配色克制统一',
  floorplan: '平面布局质感：建筑平面图的配色与标注，墙体、门窗与家具符号清晰，房间名称可读',
}

/**
 * 草图转成品的提示词：第一张草图定结构与布局，finish 定质感，prompt 定内容。
 * @param finish - 成品类型。
 * @param prompt - 用户补充指令，描述想呈现的内容。
 * @returns 交给图像模型的提示词。
 */
function sketchPrompt(finish: Finish, prompt: string): string {
  return [
    '草图转成品：第一张图是线稿/草图，把它理解为画面的结构与布局（线条、透视、物体的位置关系）',
    FINISH_DIRECTION[finish],
    '保持草图中的物体数量、位置与比例，不凭空添加草图之外的物体',
    `成品内容：${prompt}`,
    '其余图片只作风格参考，不把参考图里的物体搬进画面',
    '输出一张完成度高的成品图',
  ].join('；')
}

async function runImageSketchToImage(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const sketches = uploads(input.images).slice(0, 4)
  if (sketches.length === 0) throw new Error('请至少上传一张草图')
  const prompt = text(input.prompt)
  if (!prompt) throw new Error('请填写补充指令，说明想呈现的内容')
  const finish = oneOf(input.finish, FINISHES, 'realistic')
  const model = text(input.model)
  run.progress(0, 1, '正在生成成品图')
  const files = await run.image({
    prompt: sketchPrompt(finish, prompt),
    ...(model ? { model } : {}),
    images: await Promise.all(sketches.map(async sketch => ({
      name: sketch.name,
      bytes: await run.read(sketch.relative),
    }))),
  })
  run.progress(1, 1, '完成')
  return { finish, images: files, count: files.length }
}

/** Native sketch-to-artwork: the first sketch fixes structure, finish fixes material, prompt fixes content. */
export const imageSketchToImageExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 4,
      label: { zh: '草图', en: 'Sketch' },
      hint: {
        zh: '第一张是线稿/草图，决定结构与布局；其余可作风格参考。最多 4 张。',
        en: 'The first image is the line sketch that fixes structure and layout; the rest may guide style. Up to 4.',
      },
    },
    {
      key: 'finish',
      type: 'select',
      defaultValue: 'realistic',
      label: { zh: '成品类型', en: 'Finish' },
      options: [
        { value: 'realistic', label: { zh: '写实', en: 'Realistic' } },
        { value: 'illustration', label: { zh: '插画', en: 'Illustration' } },
        { value: '3d', label: { zh: '3D 渲染', en: '3D render' } },
        { value: 'ui', label: { zh: '界面稿', en: 'UI mockup' } },
        { value: 'floorplan', label: { zh: '平面布局', en: 'Floor plan' } },
      ],
    },
    {
      key: 'prompt',
      type: 'textarea',
      required: true,
      label: { zh: '补充指令', en: 'Extra instructions' },
      placeholder: { zh: '描述想呈现的内容，例如「现代客厅，浅木色家具，午后阳光」', en: 'Describe what to depict, e.g. a modern living room with light wood furniture in afternoon light' },
    },
    {
      key: 'model',
      type: 'model',
      modelKind: 'image',
      label: { zh: '图像模型', en: 'Image model' },
      hint: modelFieldHint({ zh: '建议选择支持多参考图的图生图模型', en: 'Prefer a multi-reference image-to-image model' }),
    },
  ],
  run: runImageSketchToImage,
}
