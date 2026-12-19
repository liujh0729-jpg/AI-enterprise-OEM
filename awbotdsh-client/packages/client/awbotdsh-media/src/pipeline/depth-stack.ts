/**
 * 深度分层文字叠放：让人物从大字后面穿出，形成层次感。
 *
 * 设计借鉴 Hypit（Apache 2.0 修改版）@hypit/depth-stack 的思路：人物与背景分层，
 * 文字放在两层之间。此处为独立重写，利用已有的抠图与图片编辑能力组合完成。
 */

/** 一次叠放需要的输入。 */
export interface DepthStackInput {
  /** 原始画面（含人物）。 */
  readonly source: { readonly name: string; readonly relative: string }
  /** 标题文字。 */
  readonly title: string
  /** 文字层级：人物之后（默认）或之前。 */
  readonly placement?: 'behindSubject' | 'frontOfSubject'
  /** 文字颜色描述。 */
  readonly color?: string
  /** 画面中文字的大致位置。 */
  readonly position?: 'top' | 'middle' | 'bottom'
}

/** 生成给图片模型的两步提示词：先抠出主体，再叠字。 */
export interface DepthStackPlan {
  readonly cutoutPrompt: string
  readonly overlayPrompt: string
}

const POSITION_HINT: Readonly<Record<NonNullable<DepthStackInput['position']>, string>> = {
  top: '画面上部',
  middle: '画面中部',
  bottom: '画面下部',
}

/**
 * 规划深度叠放的两步提示词。
 * @param input - 叠放输入。
 * @returns 抠图与叠字两步的提示词。
 */
export function planDepthStack(input: DepthStackInput): DepthStackPlan {
  const title = input.title.trim()
  if (!title) throw new Error('请填写要叠放的标题文字')
  const color = (input.color ?? '').trim()
  const where = POSITION_HINT[input.position ?? 'middle']
  const layer = input.placement === 'frontOfSubject' ? '压在人物前面（文字覆盖人物）' : '放在人物身后（人物从文字前穿出）'
  return {
    cutoutPrompt: '抠出画面中的主要人物主体，输出透明背景的人像，保留头发与肩部边缘的细节。',
    overlayPrompt: [
      `在干净的背景图上叠加醒目的大号标题「${title}」，位于${where}。`,
      color ? `文字颜色：${color}。` : '',
      `文字${layer}。`,
      '保持背景与人物原始构图不变，只新增文字层，字体粗壮、有冲击力。',
    ].filter(Boolean).join(''),
  }
}

/**
 * 按画布高度给出文字字号（约占画面高度的比例）。
 * @param height - 画布高（像素）。
 * @param weight - 比例，默认 0.22。
 */
export function titleFontPx(height: number, weight = 0.22): number {
  const safe = Number.isFinite(height) && height > 0 ? height : 1920
  return Math.round(safe * Math.min(0.5, Math.max(0.05, weight)))
}
