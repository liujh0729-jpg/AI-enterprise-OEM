/**
 * 角色三视图垫图（熔炼自 aipdd-char-view 的 4×4 网格人设表）。
 *
 * 布局（1:1 画布，4×4 网格）：
 * - 一块 2×2：正面五官特写；
 * - 另一块 2×2：4 个不同角度的完整脸型特写（禁止背面）；
 * - 剩余 4×2：正/侧/背三视图全身。
 * 约束：与参考图 100% 一致的面部、骨骼、眼距、下颚；无表情；浅灰纯色背景；禁止美化改龄。
 * 这里是纯函数：生成分格布局与正/负向提示词，出图由图像模型负责。
 */

/** 画风选项。 */
export const CHAR_STYLES = ['anime', 'realistic', 'thick-paint', 'cel', 'guofeng', '3d-cartoon'] as const
export type CharStyle = (typeof CHAR_STYLES)[number]

/** 画风的中文名与英文提示词。 */
export const CHAR_STYLE_LABELS: Readonly<Record<CharStyle, { zh: string; prompt: string }>> = {
  anime: { zh: '二次元插画', prompt: 'anime illustration style, clean line art' },
  realistic: { zh: '写实人像', prompt: 'photorealistic portrait style, natural skin texture' },
  'thick-paint': { zh: '厚涂', prompt: 'thick painterly rendering, rich brush strokes' },
  cel: { zh: '赛璐璐', prompt: 'cel shading, flat color blocks with crisp edges' },
  guofeng: { zh: '国风手绘', prompt: 'traditional Chinese ink painting style, xuan paper texture' },
  '3d-cartoon': { zh: '3D卡通', prompt: 'stylized 3D cartoon render, soft studio lighting' },
}

/** 画质档位。 */
export const CHAR_QUALITIES = ['standard', 'hd', 'ultra'] as const
export type CharQuality = (typeof CHAR_QUALITIES)[number]

/** 4×4 网格里的一块区域（行列从 0 起，含起止）。 */
export interface GridArea {
  readonly label: string
  readonly row: number
  readonly col: number
  readonly rowSpan: number
  readonly colSpan: number
}

/** 标准布局：五官特写 2×2、四角度脸型 2×2、三视图 4×2。 */
export const CHAR_GRID_LAYOUT: readonly GridArea[] = [
  { label: '正面五官特写', row: 0, col: 0, rowSpan: 2, colSpan: 2 },
  { label: '四角度脸型特写', row: 0, col: 2, rowSpan: 2, colSpan: 2 },
  { label: '三视图（正/侧/背）', row: 2, col: 0, rowSpan: 2, colSpan: 4 },
]

/** 校验布局：区域不越界也不重叠。 */
export function validateGridLayout(areas: readonly GridArea[], size = 4): string[] {
  const problems: string[] = []
  const cells = new Set<string>()
  for (const area of areas) {
    if (area.row < 0 || area.col < 0 || area.row + area.rowSpan > size || area.col + area.colSpan > size) {
      problems.push(`${area.label}：超出 ${size}×${size} 网格`)
      continue
    }
    for (let r = area.row; r < area.row + area.rowSpan; r += 1) {
      for (let c = area.col; c < area.col + area.colSpan; c += 1) {
        const key = `${r}:${c}`
        if (cells.has(key)) problems.push(`${area.label}：与其它区域重叠于 ${key}`)
        cells.add(key)
      }
    }
  }
  return problems
}

/** 提示词输入。 */
export interface CharSheetInput {
  readonly characterDesc: string
  readonly style: CharStyle
  readonly quality: CharQuality
  /** 是否上传了参考图（启用锁脸约束）。 */
  readonly hasReference: boolean
}

/**
 * 正向提示词：布局 + 锁定约束 + 画风 + 画质。
 * 非人角色时「五官特写」指头部核心特征，由 characterDesc 自行说明。
 */
export function charSheetPrompt(input: CharSheetInput): string {
  const style = CHAR_STYLE_LABELS[input.style]
  const quality = input.quality === 'ultra' ? 'ultra high detail' : input.quality === 'hd' ? 'high detail' : 'standard detail'
  return [
    input.characterDesc.trim(),
    style.prompt,
    'character reference sheet, 1:1 square canvas, canvas divided evenly into a 4x4 grid',
    'in one 2x2 grid area: close-up front facial features of the character',
    'another separate 2x2 grid area: four different angle full face close-ups, NO back view, all complete full face',
    'remaining 4x2 grid area: character full body three-view drawing, front view, side view, back view',
    input.hasReference
      ? 'keep character exactly identical to reference image, 100% same facial features, same bone structure, same eye distance, same jaw geometry'
      : '',
    'NO beautification, DO NOT change age, 100% consistent body proportion, head-shoulder ratio and head-body ratio unchanged',
    'uniform solid light gray background, neutral zero facial expression, no smile, no frown',
    'clean reference sheet, no text, no watermark, no subtitles',
    `${quality} quality`,
  ].filter(Boolean).join(', ')
}

/** 反向提示词：文字、美化、变形、表情等。 */
export const CHAR_SHEET_NEGATIVE = [
  'text', 'subtitle', 'watermark', 'signature', 'decoration', 'complex background', 'color gradient background',
  'distorted face', 'changed jaw shape', 'altered eye spacing', 'beautified face', 'younger or older age',
  'facial expression', 'smile', 'frown', 'tears', 'broken perspective', 'limb defects', 'extra characters',
  'cropped incomplete face', 'back face in face close-up area', 'blurry', 'artifacts',
].join(',')

/** 推荐的画布尺寸：1:1，按画质提高分辨率。 */
export function charSheetSize(quality: CharQuality): string {
  return quality === 'ultra' ? '2048x2048' : quality === 'hd' ? '1408x1408' : '1024x1024'
}
