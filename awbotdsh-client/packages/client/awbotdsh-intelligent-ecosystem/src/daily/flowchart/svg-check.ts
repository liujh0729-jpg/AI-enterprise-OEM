/**
 * SVG 文字合规校验：文字是否全部落在所属框内、水平居中、未越界、行间不重叠。
 * 熔炼自 diagram-builder 的 check_svg_text.py，用 TypeScript 重写（正则解析 SVG，不依赖 DOM）。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/flowchart/svg-check
 */
import { textWidth } from './text-fit.ts'

/** 一条校验问题：类别 + 人读说明。 */
export interface SvgIssue {
  kind: 'overflow' | 'out-of-box' | 'off-center' | 'line-overlap' | 'invalid-coordinate'
  message: string
}

/** 校验报告：问题、提示与统计。 */
export interface SvgCheckReport {
  ok: boolean
  issues: SvgIssue[]
  tips: string[]
  stats: { textLines: number; inBox: number; free: number }
}

interface Rect { x: number; y: number; width: number; height: number }
interface TextLine { x: number; y: number; size: number; text: string; anchor: string }

const SIZE_FALLBACK = 16

function attrs (tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const match of tag.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
    out[match[1] ?? ''] = match[3] ?? match[4] ?? ''
  }
  return out
}

/** 解析 <style> 里的 .cls{...}：让 text-anchor / 字号可以从 CSS 类继承。 */
function parseStyle (svg: string): Record<string, Record<string, string>> {
  const css: Record<string, Record<string, string>> = {}
  for (const style of svg.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
    for (const rule of (style[1] ?? '').matchAll(/\.(\w+)\s*\{([^}]*)\}/g)) {
      const props: Record<string, string> = {}
      for (const declaration of (rule[2] ?? '').split(';')) {
        const at = declaration.indexOf(':')
        if (at < 0) continue
        props[declaration.slice(0, at).trim()] = declaration.slice(at + 1).trim()
      }
      css[rule[1] ?? ''] = props
    }
  }
  return css
}

function cssSize (props: Record<string, string>, fallback: number): number {
  if (props['font-size']) {
    const value = Number.parseFloat(props['font-size'].replace(/[^\d.]/g, ''))
    if (Number.isFinite(value)) return value
  }
  const fromFont = /(\d+(?:\.\d+)?)px/.exec(props.font ?? '')
  return fromFont ? Number(fromFont[1]) : fallback
}

/** 元素文字行：含 <tspan> 时逐行拆开，基线按 dy 累加。 */
function iterLines (svg: string, css: Record<string, Record<string, string>>): TextLine[] {
  const lines: TextLine[] = []
  for (const match of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
    const parent = attrs(match[1] ?? '')
    const props = css[parent.class ?? ''] ?? {}
    const parentSize = sizeOf(props, parent['font-size'], SIZE_FALLBACK)
    const baseX = Number(parent.x ?? 0)
    const baseY = Number(parent.y ?? 0)
    const anchor = parent['text-anchor'] ?? props['text-anchor'] ?? 'start'
    const body = match[2] ?? ''
    const tspans = [...body.matchAll(/<tspan\b([^>]*)>([\s\S]*?)<\/tspan>/g)]
    if (tspans.length) {
      let cursor = baseY
      for (const span of tspans) {
        const sp = attrs(span[1] ?? '')
        cursor += Number(sp.dy ?? 0) || 0
        const text = stripTags(span[2] ?? '').trim()
        if (text) lines.push({ x: Number(sp.x ?? baseX), y: cursor, size: sizeOf(props, sp['font-size'], parentSize), text, anchor: sp['text-anchor'] ?? anchor })
      }
    } else {
      const text = stripTags(body).trim()
      if (text) lines.push({ x: baseX, y: baseY, size: parentSize, text, anchor })
    }
  }
  return lines
}

function sizeOf (props: Record<string, string>, attrSize: string | undefined, fallback: number): number {
  if (attrSize) {
    const value = Number.parseFloat(attrSize)
    if (Number.isFinite(value)) return value
  }
  return cssSize(props, fallback)
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }

function stripTags (value: string): string {
  return value.replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, (_match, name: string) => ENTITIES[name] ?? '')
}

function boxOf (line: TextLine): { left: number; top: number; right: number; bottom: number; width: number } {
  const width = textWidth(line.text, line.size)
  const x0 = line.anchor === 'middle' ? line.x - width / 2 : line.anchor === 'end' ? line.x - width : line.x
  return { left: x0, top: line.y - line.size * 0.8, right: x0 + width, bottom: line.y + line.size * 0.22, width }
}

/** 同一 x 列相邻文字行基线过近：< 字号×1.0 记为问题，1.0~1.15 只提示。 */
function checkLineOverlap (lines: TextLine[]): { issues: SvgIssue[]; tips: string[] } {
  const issues: SvgIssue[] = []
  const tips: string[] = []
  const columns = new Map<number, TextLine[]>()
  for (const line of lines) {
    const key = Math.round(line.x / 2) * 2
    const bucket = columns.get(key) ?? []
    bucket.push(line)
    columns.set(key, bucket)
  }
  for (const [x, items] of columns) {
    items.sort((a, b) => a.y - b.y)
    for (let index = 1; index < items.length; index += 1) {
      const previous = items[index - 1] as TextLine
      const current = items[index] as TextLine
      const base = Math.max(previous.size, current.size)
      const gap = current.y - previous.y
      if (gap < base) issues.push({ kind: 'line-overlap', message: `[行间重叠] x≈${x.toFixed(0)} '${previous.text.slice(0, 14)}' 与 '${current.text.slice(0, 14)}' 基线差 ${gap.toFixed(1)}px < 字号 ${base}px` })
      else if (gap < base * 1.15) tips.push(`[行间偏紧] x≈${x.toFixed(0)} '${previous.text.slice(0, 12)}'/'${current.text.slice(0, 12)}' 差 ${gap.toFixed(1)}px，建议 ≥${(base * 1.15).toFixed(1)}px`)
    }
  }
  return { issues, tips }
}

/**
 * 校验一段 SVG 的文字排版。
 * @param svg - 完整 SVG 文本（含 viewBox）。
 * @returns 问题清单、提示与统计；ok 表示问题数为 0。
 */
export function checkSvgText (svg: string): SvgCheckReport {
  const viewBox = /viewBox\s*=\s*["']([^"']+)["']/.exec(svg)
  const values = viewBox ? (viewBox[1] ?? '').trim().split(/[\s,]+/).map(Number) : []
  const width = values[2] ?? Number(/\bwidth\s*=\s*["'](\d+)/.exec(svg)?.[1] ?? 0)
  const height = values[3] ?? Number(/\bheight\s*=\s*["'](\d+)/.exec(svg)?.[1] ?? 0)
  const issues: SvgIssue[] = []
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    issues.push({ kind: 'invalid-coordinate', message: `[画布无效] viewBox/width/height 含非有限数值（${width}x${height}）` })
  }
  const rects: Rect[] = []
  for (const match of svg.matchAll(/<rect\b([^>]*)>/g)) {
    const a = attrs(match[1] ?? '')
    const rect = { x: Number(a.x ?? 0), y: Number(a.y ?? 0), width: Number(a.width ?? 0), height: Number(a.height ?? 0) }
    if (Object.values(rect).some(value => !Number.isFinite(value))) {
      issues.push({ kind: 'invalid-coordinate', message: `[矩形无效] rect 坐标/尺寸含非有限数值（x=${a.x ?? '0'}, y=${a.y ?? '0'}, width=${a.width ?? '0'}, height=${a.height ?? '0'}）` })
      continue
    }
    rects.push(rect)
  }
  const lines = iterLines(svg, parseStyle(svg))
  const finiteLines = lines.filter(line => Number.isFinite(line.x) && Number.isFinite(line.y))
  const overlap = checkLineOverlap(finiteLines)
  issues.push(...overlap.issues)
  let inBox = 0
  let free = 0
  for (const line of lines) {
    if (!Number.isFinite(line.x) || !Number.isFinite(line.y)) {
      issues.push({ kind: 'invalid-coordinate', message: `[坐标无效] '${line.text.slice(0, 26)}' 的 x/y 不是有限数值（x=${line.x}, y=${line.y}）` })
      continue
    }
    const box = boxOf(line)
    if (box.left < -0.5 || box.right > width + 0.5 || box.top < -0.5 || box.bottom > height + 0.5) {
      issues.push({ kind: 'overflow', message: `[越界] '${line.text.slice(0, 26)}' 超出画布 ${width}x${height}` })
    }
    // 先找能完整容纳文字的框（最小者）：这种框就是文字的归属，居中与否才有意义。
    const containers = rects.filter(rect =>
      rect.x - 0.5 <= box.left && rect.y - 0.5 <= box.top &&
      rect.x + rect.width + 0.5 >= box.right && rect.y + rect.height + 0.5 >= box.bottom)
    if (containers.length) {
      inBox += 1
      const owner = containers.reduce((smallest, rect) => rect.width * rect.height < smallest.width * smallest.height ? rect : smallest)
      if (line.anchor === 'middle' && owner.width - box.width >= 12 && box.width >= owner.width / 3) {
        const dx = (box.left + box.right) / 2 - (owner.x + owner.width / 2)
        if (Math.abs(dx) > 2) issues.push({ kind: 'off-center', message: `[未居中] '${line.text.slice(0, 26)}' 相对框(${owner.x},${owner.y},${owner.width}x${owner.height}) 水平偏移 ${dx > 0 ? '+' : ''}${dx.toFixed(1)}px` })
      }
      continue
    }
    // 没有能容纳它的框：找「文字起点在框内、且框够大」的框，报告溢出。
    // 不能用「框必须完整包含文字」做前提，否则正是要检测的溢出反而被当成游离文字。
    const candidates = rects.filter(rect =>
      rect.x - 0.5 <= box.left && rect.y - 0.5 <= box.top &&
      rect.x + rect.width + 0.5 >= box.left && rect.y + rect.height + 0.5 >= box.top &&
      rect.width >= line.size * 2 && rect.height >= line.size + 6)
    if (!candidates.length) { free += 1; continue }
    const owner = candidates.reduce((smallest, rect) => rect.width * rect.height < smallest.width * smallest.height ? rect : smallest)
    const over: string[] = []
    if (box.left < owner.x - 0.5) over.push(`左溢出 ${(owner.x - box.left).toFixed(1)}px`)
    if (box.right > owner.x + owner.width + 0.5) over.push(`右溢出 ${(box.right - (owner.x + owner.width)).toFixed(1)}px`)
    if (box.top < owner.y - 0.5) over.push(`上溢出 ${(owner.y - box.top).toFixed(1)}px`)
    if (box.bottom > owner.y + owner.height + 0.5) over.push(`下溢出 ${(box.bottom - (owner.y + owner.height)).toFixed(1)}px`)
    issues.push({ kind: 'out-of-box', message: `[出框] '${line.text.slice(0, 26)}' 在框(${owner.x},${owner.y},${owner.width}x${owner.height})内 ${over.join(', ')}` })
  }
  return { ok: issues.length === 0, issues, tips: overlap.tips, stats: { textLines: lines.length, inBox, free } }
}
