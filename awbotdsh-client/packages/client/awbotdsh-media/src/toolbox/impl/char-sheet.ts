import type { ToolExecutor } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolRun } from '../run.js'
import { CHAR_QUALITIES, CHAR_STYLES, CHAR_SHEET_NEGATIVE, charSheetPrompt, charSheetSize, type CharQuality, type CharStyle } from '../../pipeline/character-sheet.js'
import { oneOf, text, uploads } from './shared.js'

/**
 * 角色三视图与五官垫图：一张 1:1 画布 4×4 网格，输出可复用的人设参考图。
 *
 * 熔炼自 aipdd-char-view：布局与锁定约束在 `pipeline/character-sheet`，
 * 出图统一走本插件的图像模型（AIPDD 图像网关 / DSH 模型设置），不使用任何外部 Key。
 * 有参考图时走图生图锁脸；没有时按描述纯文生图。
 */
async function runCharSheet(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const desc = text(input.character_desc)
  if (!desc) throw new Error('请填写角色描述')
  const style = oneOf(input.style, CHAR_STYLES, 'anime') as CharStyle
  const quality = oneOf(input.quality, CHAR_QUALITIES, 'hd') as CharQuality
  const model = text(input.model)
  const references = uploads(input.ref_image)
  const prompt = charSheetPrompt({ characterDesc: desc, style, quality, hasReference: references.length > 0 })
  const size = charSheetSize(quality)
  run.progress(0, 1, '生成角色三视图垫图')
  const images: Array<{ name: string; bytes: Buffer }> = []
  for (const ref of references.slice(0, 4)) images.push({ name: ref.name, bytes: await run.read(ref.relative) })
  const files = await run.image({
    prompt: `${prompt}。负向要求：${CHAR_SHEET_NEGATIVE}`,
    ...(model ? { model } : {}),
    size,
    ...(images.length > 0 ? { images } : {}),
  })
  const first = files[0]
  if (first === undefined) throw new Error('图像模型没有返回结果')
  run.progress(1, 1, '完成')
  return {
    prompt,
    negative: CHAR_SHEET_NEGATIVE,
    size,
    locked: references.length > 0,
    image: first,
    images: files,
  }
}

/** 角色三视图垫图：4×4 网格人设表，可选参考图锁脸。 */
export const charSheetExecutor: ToolExecutor = {
  fields: [
    { key: 'character_desc', type: 'textarea', label: { zh: '角色描述', en: 'Character description' }, placeholder: { zh: '如：银发少年，左眼下有泪痣，黑色高领外套', en: 'e.g. silver-haired youth, mole under the left eye, black turtleneck' }, hint: { zh: '非人角色时写清头部核心特征（角、装甲纹样等）。', en: 'For non-human characters, describe the head features (horns, armor patterns).' } },
    {
      key: 'style', type: 'select', defaultValue: 'anime', label: { zh: '画风', en: 'Style' },
      options: [
        { value: 'anime', label: { zh: '二次元插画', en: 'Anime' } },
        { value: 'realistic', label: { zh: '写实人像', en: 'Realistic' } },
        { value: 'thick-paint', label: { zh: '厚涂', en: 'Thick paint' } },
        { value: 'cel', label: { zh: '赛璐璐', en: 'Cel' } },
        { value: 'guofeng', label: { zh: '国风手绘', en: 'Guofeng' } },
        { value: '3d-cartoon', label: { zh: '3D 卡通', en: '3D cartoon' } },
      ],
    },
    {
      key: 'quality', type: 'select', defaultValue: 'hd', label: { zh: '画质档位', en: 'Quality' },
      options: [
        { value: 'standard', label: { zh: '标准 1024', en: 'Standard 1024' } },
        { value: 'hd', label: { zh: '高清 1408', en: 'HD 1408' } },
        { value: 'ultra', label: { zh: '超高清 2048', en: 'Ultra 2048' } },
      ],
    },
    { key: 'ref_image', type: 'upload', accept: 'image', multiple: true, maxFiles: 4, label: { zh: '参考角色图（可选）', en: 'Reference image (optional)' }, hint: { zh: '上传后启用锁脸：五官、骨骼、眼距、下颚与参考图一致。', en: 'When provided, locks face: features, bone structure, eye distance and jaw match the reference.' } },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint() },
  ],
  run: runCharSheet,
}
