/**
 * 发布版式规范：竖屏/横屏内容安全区、信息区重心、封面信息预算、行宽与孤字、
 * 全片字号集合。
 *
 * 安全区与定标数字熔炼自 svf（开口成片）技能包的版式纪律，全部为本地可复现规则：
 * - 竖屏 1080×1920：左右各 160px（内容宽 760）、上 180px、下 360px。
 * - 横屏 1920×1080：x 160~1760、y 120~960。
 * - 信息区重心对齐 y≈940（竖屏）或 y≈540（横屏），下留白比上留白多 20~40px。
 * 平台遮挡区是「内容不可见」问题，不是审美问题，因此按硬性边界处理。
 */

/** 画幅。 */
export type Orientation = 'vertical' | 'landscape'

/** 四边安全区（像素）。 */
export interface SafeArea {
  readonly width: number
  readonly height: number
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
}

/** 一个矩形区域。 */
export interface BBox {
  readonly x0: number
  readonly x1: number
  readonly y0: number
  readonly y1: number
}

/**
 * 取画幅的硬性安全区。
 * @param orientation - 竖屏或横屏。
 */
export function safeAreaOf(orientation: Orientation): SafeArea {
  return orientation === 'landscape'
    ? { width: 1920, height: 1080, left: 160, right: 1760, top: 120, bottom: 960 }
    : { width: 1080, height: 1920, left: 160, right: 920, top: 180, bottom: 1560 }
}

/**
 * 检查元素边界是否越出安全区。
 * @param box - 元素外接矩形。
 * @param area - 安全区。
 * @returns 逐边的问题说明；空数组表示在安全区内。
 */
export function checkSafeArea(box: BBox, area: SafeArea): string[] {
  const issues: string[] = []
  if (box.x0 < area.left) issues.push(`左越界：x0=${String(box.x0)} < ${String(area.left)}`)
  if (box.x1 > area.right) issues.push(`右越界：x1=${String(box.x1)} > ${String(area.right)}`)
  if (box.y0 < area.top) issues.push(`上越界：y0=${String(box.y0)} < ${String(area.top)}`)
  if (box.y1 > area.bottom) issues.push(`下越界：y1=${String(box.y1)} > ${String(area.bottom)}`)
  return issues
}

/** 重心判定输入。 */
export interface CentroidInput {
  readonly contentTop: number
  readonly contentBottom: number
  readonly orientation?: Orientation
  /** 封底/CTA 等全屏居中帧豁免。 */
  readonly exempt?: boolean
}

/** 重心判定结果：ok 收工带内、pass 均等留白、heavy 偏沉、off 严重偏离、exempt 豁免。 */
export interface CentroidResult {
  readonly centroid: number
  readonly topGap: number
  readonly bottomGap: number
  readonly verdict: 'ok' | 'pass' | 'heavy' | 'off' | 'exempt'
  readonly advice: string
}

/**
 * 判定信息区重心。
 * @param input - 内容块的上下边界与画幅。
 */
export function checkCentroid(input: CentroidInput): CentroidResult {
  const orientation = input.orientation ?? 'vertical'
  const height = orientation === 'landscape' ? 1080 : 1920
  const target = orientation === 'landscape' ? 540 : 940
  const band = orientation === 'landscape' ? 80 : 100
  const centroid = (input.contentTop + input.contentBottom) / 2
  const topGap = input.contentTop
  const bottomGap = height - input.contentBottom
  if (input.exempt) return { centroid, topGap, bottomGap, verdict: 'exempt', advice: '封底 / CTA 居中帧豁免重心判定' }
  const diff = bottomGap - topGap
  const verdict: CentroidResult['verdict'] = Math.abs(centroid - target) > band
    ? 'off'
    : diff >= 20 && diff <= 40 ? 'ok' : diff >= 0 ? 'pass' : 'heavy'
  const advice = verdict === 'ok'
    ? '重心达标：下留白比上留白多 20~40px'
    : verdict === 'pass'
      ? '均等留白，及格线：建议整体下移一点'
      : verdict === 'heavy'
        ? '上留白多于下留白，内容偏沉：整体上移'
        : `重心 ${centroid.toFixed(0)} 偏离定标 ${String(target)}：检查信息区位置`
  return { centroid, topGap, bottomGap, verdict, advice }
}

/** 封面信息预算输入：钩子、数字背书、并列信息组数。 */
export interface CoverInput {
  readonly hook: string
  readonly numbers?: readonly number[]
  readonly groups?: number
}

/**
 * 封面信息预算：一个视觉钩子 + 最多一个数字背书 + 可选一行辅助。
 * @param input - 封面文案要素。
 */
export function checkCover(input: CoverInput): { issues: string[]; ok: boolean; advice: string } {
  const issues: string[] = []
  const seen = new Set<number>()
  for (const value of input.numbers ?? []) {
    if (seen.has(value)) issues.push(`数字 ${String(value)} 在封面上出现了两次`)
    seen.add(value)
  }
  if (seen.size > 1) issues.push(`数字背书只留一个（现在 ${String(seen.size)} 个）`)
  if ((input.groups ?? 1) > 2) issues.push(`封面信息组过多（${String(input.groups)} 组）：钩子 + 数字背书 + 可选一行辅助`)
  const hook = input.hook.trim()
  if (hook === '') issues.push('封面缺少钩子')
  else if ([...hook].length > 18) issues.push(`钩子 ${String([...hook].length)} 字偏长：0.5 秒内说不出重点`)
  return {
    issues,
    ok: issues.length === 0,
    advice: issues.length > 0 ? '层次与焦点优先于信息量：收掉多余数字与并列信息组' : '封面信息预算达标',
  }
}

/** 内容区宽度：竖屏 760px，横屏 1600px。 */
export function contentWidthOf(orientation: Orientation = 'vertical'): number {
  return orientation === 'landscape' ? 1600 : 760
}

/**
 * 行宽估算：CJK 每字≈字号 + 字距，拉丁大写≈0.62em、小写≈0.5em、空格≈0.3em。
 * @param text - 一行文字。
 * @param fontSize - 字号（px）。
 * @param letterSpacing - 字距（px）。
 */
export function estimateLineWidth(text: string, fontSize: number, letterSpacing = 0): number {
  let width = 0
  for (const char of text) {
    if (/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/u.test(char)) width += fontSize + letterSpacing
    else if (char === ' ') width += fontSize * 0.3 + letterSpacing
    else if (/[A-Z0-9]/u.test(char)) width += fontSize * 0.62 + letterSpacing
    else width += fontSize * 0.5 + letterSpacing
  }
  return Math.round(width * 10) / 10
}

/**
 * 行宽检查：估算宽度超出内容区就提示收字号或受控断行。
 * @param text - 一行文字。
 * @param fontSize - 字号（px）。
 * @param orientation - 画幅。
 * @param letterSpacing - 字距（px）。
 */
export function checkLineWidth(text: string, fontSize: number, orientation: Orientation = 'vertical', letterSpacing = 0): { width: number; limit: number; ok: boolean; advice: string } {
  const width = estimateLineWidth(text, fontSize, letterSpacing)
  const limit = contentWidthOf(orientation)
  return {
    width,
    limit,
    ok: width <= limit,
    advice: width <= limit ? '行宽在内容区内' : `估算 ${String(width)}px 超过内容区 ${String(limit)}px：先收字距或字号，或受控断行`,
  }
}

/**
 * 孤字判定：断行后次行只剩 1-2 个非空白字符即须收字号/字距保单行。
 * @param lines - 已断行文本（至少两行）。
 */
export function orphanTail(lines: readonly string[]): string | null {
  if (lines.length < 2) return null
  const last = (lines[lines.length - 1] ?? '').trim()
  const count = [...last].filter(char => /\S/u.test(char)).length
  return count > 0 && count <= 2 ? `次行只剩 ${String(count)} 字「${last}」：收字号/字距保单行` : null
}

/**
 * 字号集合上限：整条作品（封面/正文/图表/字幕/CTA）最多 6 种。
 * @param sizes - 本片用到的全部字号。
 */
export function fontSetCheck(sizes: readonly number[]): { unique: number[]; ok: boolean; advice: string } {
  const unique = [...new Set(sizes.filter(size => Number.isFinite(size) && size > 0))].sort((a, b) => b - a)
  return {
    unique,
    ok: unique.length <= 6,
    advice: unique.length <= 6 ? `共用 ${String(unique.length)} 种字号` : `${String(unique.length)} 种字号超过 6 种上限：把相近字号归并到已有档位`,
  }
}

/** 内联 stroke 图标配方（feather 风格）：不用纯色方块占位。 */
export const ICON_RECIPE = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidthRange: [2.6, 3.5],
  rule: '零外链、零新资产、零字体依赖；禁止无信息纯色方块或圆点充当图标',
} as const
