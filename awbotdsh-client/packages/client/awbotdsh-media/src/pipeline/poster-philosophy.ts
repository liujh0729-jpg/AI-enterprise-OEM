/**
 * 算法式海报哲学（熔炼自 algorithmic-poster-philosophy 技能包）。
 *
 * 技能包的核心不是“画一张海报”，而是先把设计意图写成一套可执行的系统：
 * 概念 → 视觉逻辑 → 系统行为 → 参数化 → 涌现。这里把它变成纯函数：
 * 输入主题与参数，输出一份确定性的「设计哲学」与参数表，再由 `poster-svg` 渲染。
 *
 * 全部本地可复现：不依赖外网字体或图片，只用系统字体栈与几何。
 */

/** 海报参数：由哲学推导，可被用户覆盖。 */
export interface PosterParams {
  /** 画布宽高（默认 3:4 竖版 600×800）。 */
  readonly width: number
  readonly height: number
  /** 背景：近黑或纸白。 */
  readonly paper: 'dark' | 'light'
  /** 标题字号占画布高度的比例。 */
  readonly titleScale: number
  /** 页边距占画布宽度的比例。 */
  readonly margin: number
  /** 标题相对网格的偏移（0–1 个网格单元），即“受控的偏差”。 */
  readonly offset: number
  /** 是否显示 meta 行（右下角）。 */
  readonly showMeta: boolean
}

/** 参数化网格：所有尺寸都由画布与参数推导，不写死像素。 */
export interface PosterGrid {
  readonly width: number
  readonly height: number
  readonly margin: number
  readonly titleSize: number
  readonly subtitleSize: number
  readonly metaSize: number
  readonly baseline: number
  readonly columnWidth: number
  readonly offset: number
}

/** 一份设计哲学：五段结构与参数表。 */
export interface PosterPhilosophy {
  readonly concept: string
  readonly visualLogic: string
  readonly systemBehavior: string
  readonly parametric: string
  readonly emergence: string
  readonly params: PosterParams
  readonly grid: PosterGrid
}

/** 默认参数：3:4 竖版、深色纸、留白充足。 */
export const DEFAULT_POSTER_PARAMS: PosterParams = {
  width: 600,
  height: 800,
  paper: 'dark',
  titleScale: 0.11,
  margin: 0.18,
  offset: 1,
  showMeta: true,
}

/** 收敛参数到可渲染范围，避免极端输入把版面挤坏。 */
export function normalizePosterParams(input: Partial<PosterParams> = {}): PosterParams {
  const width = clamp(input.width ?? DEFAULT_POSTER_PARAMS.width, 320, 4096)
  const height = clamp(input.height ?? DEFAULT_POSTER_PARAMS.height, 320, 4096)
  return {
    width: Math.round(width),
    height: Math.round(height),
    paper: input.paper === 'light' ? 'light' : 'dark',
    titleScale: clamp(input.titleScale ?? DEFAULT_POSTER_PARAMS.titleScale, 0.04, 0.3),
    margin: clamp(input.margin ?? DEFAULT_POSTER_PARAMS.margin, 0.05, 0.3),
    offset: clamp(input.offset ?? DEFAULT_POSTER_PARAMS.offset, 0, 2),
    showMeta: input.showMeta ?? DEFAULT_POSTER_PARAMS.showMeta,
  }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

/** 由参数推导网格：标题 10 : 副标题 3 : meta 1 的字号比例。 */
export function posterGrid(params: PosterParams): PosterGrid {
  const titleSize = Math.round(params.height * params.titleScale)
  const margin = Math.round(params.width * params.margin)
  return {
    width: params.width,
    height: params.height,
    margin,
    titleSize,
    subtitleSize: Math.max(10, Math.round(titleSize * 0.3)),
    metaSize: Math.max(9, Math.round(titleSize * 0.1)),
    baseline: Math.round(titleSize * 1.1),
    columnWidth: params.width - margin * 2,
    offset: params.offset * Math.round(titleSize * 0.25),
  }
}

/**
 * 生成设计哲学。
 * @param theme - 用户给的主题（例如“沉默”）。
 * @param input - 参数覆盖。
 * @returns 五段哲学文本与推导出的网格。
 */
export function composePhilosophy(theme: string, input: Partial<PosterParams> = {}): PosterPhilosophy {
  const subject = theme.trim() || '主题'
  const params = normalizePosterParams(input)
  const grid = posterGrid(params)
  const ink = params.paper === 'dark' ? '白' : '黑'
  return {
    concept: `「${subject}」不是被描述的对象，而是被排版成的一种结构：留白是主体，文字是侵入。`,
    visualLogic: `近空网格（页边距 ${grid.margin}px ≈ 画布的 ${Math.round(params.margin * 100)}%），一个主导排版锚点，其余信息退到边缘；密度趋近于零。`,
    systemBehavior: `标题单点锚定并偏移 ${grid.offset.toFixed(1)}px（一个有意的偏差），副标题以弱权重跟随，meta 落在右下角；不设第三层级。没有装饰图形，只有结构与节奏。`,
    parametric: `标题字号 = 画布高度的 ${Math.round(params.titleScale * 100)}%（${grid.titleSize}px）；字号比 标题:副标题:meta = 10:3:1；颜色 = 1（${ink}字${params.paper === 'dark' ? '黑' : '白'}底）；活动元素 ≤ 3。`,
    emergence: '观者先看到一个点，随后停下。意义在“没有画出来”的部分累积——这是被感觉到、而不是被读到的隐藏指涉。',
    params,
    grid,
  }
}
