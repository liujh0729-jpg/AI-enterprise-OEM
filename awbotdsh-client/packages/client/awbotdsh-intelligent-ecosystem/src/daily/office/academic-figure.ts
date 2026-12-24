/**
 * 论文级图表：把数据渲染成期刊风格的 SVG（柱状、折线、散点、箱线、热力图、KM 生存曲线、ROC、森林图）。
 *
 * 熔炼自 academic-figures 的图表类型与期刊规范（版面宽度、字号、色盲友好配色、中文诊断）；
 * 纯 TypeScript 本地渲染，不引入 Python/matplotlib，也不联网。PNG/PDF 由宿主既有的
 * SVG 栅格化（sharp）与 PDF 文字层能力另行导出。
 */

export type AcademicChart = 'bar' | 'line' | 'scatter' | 'box' | 'heatmap' | 'km' | 'roc' | 'forest'

export type JournalPreset = 'nature' | 'science' | 'lancet' | 'cell' | 'nejm' | 'jama' | 'ieee' | 'cma' | 'generic'

export interface AcademicSeries {
  name: string
  /** 与 categories 对应的数值。 */
  values: number[]
  /** 单点误差（柱状图的误差线、森林图的置信区间）。 */
  errors?: number[]
}

export interface AcademicFigureInput {
  type: AcademicChart
  title?: string
  xlabel?: string
  ylabel?: string
  categories: string[]
  series: AcademicSeries[]
  journal?: JournalPreset
  /** 单栏或双栏。 */
  column?: 'single' | 'double'
  /** 主题：默认色盲友好。 */
  theme?: 'okabe-ito' | 'mono' | 'warm' | 'cool'
  /** 中文标题与标签。 */
  cjk?: boolean
  /** 热力图 / 散点矩阵数据（行 × 列）。 */
  matrix?: number[][]
  /** 生存曲线：每组的 (时间, 生存率) 点。 */
  survival?: Array<{ name: string; points: Array<[number, number]> }>
  /** ROC：每组的 (假阳性率, 真阳性率) 点。 */
  roc?: Array<{ name: string; points: Array<[number, number]>; auc?: number }>
}

export interface AcademicFigure {
  svg: string
  width: number
  height: number
  /** 期刊版面与字号说明。 */
  spec: { journal: JournalPreset; column: 'single' | 'double'; widthMm: number; fontSize: number; dpi: number }
  warnings: string[]
}

/** 期刊预设：单栏宽度（mm）、正文字号（pt）与建议 DPI。 */
export const JOURNAL_PRESETS: Record<JournalPreset, { single: number; double: number; fontSize: number; dpi: number; label: string }> = {
  nature: { single: 89, double: 183, fontSize: 7, dpi: 300, label: 'Nature' },
  science: { single: 55, double: 175, fontSize: 7, dpi: 300, label: 'Science' },
  lancet: { single: 90, double: 190, fontSize: 8, dpi: 300, label: 'Lancet' },
  cell: { single: 85, double: 174, fontSize: 8, dpi: 300, label: 'Cell' },
  nejm: { single: 86, double: 173, fontSize: 8, dpi: 300, label: 'NEJM' },
  jama: { single: 82, double: 171, fontSize: 8, dpi: 300, label: 'JAMA' },
  ieee: { single: 88, double: 181, fontSize: 8, dpi: 300, label: 'IEEE' },
  cma: { single: 84, double: 174, fontSize: 9, dpi: 300, label: '中华医学杂志' },
  generic: { single: 90, double: 180, fontSize: 8, dpi: 300, label: '通用' },
}

/** 色盲友好（Okabe-Ito）与其它主题。 */
export const CHART_THEMES: Record<NonNullable<AcademicFigureInput['theme']>, string[]> = {
  'okabe-ito': ['#0072B2', '#E69F00', '#009E73', '#D55E00', '#CC79A7', '#56B4E9', '#F0E442', '#000000'],
  mono: ['#111111', '#555555', '#888888', '#AAAAAA', '#333333', '#777777'],
  warm: ['#B85042', '#E7A977', '#A7BEAE', '#D9BF77', '#8C4A3C', '#C97C5D'],
  cool: ['#065A82', '#1C7293', '#028090', '#00A896', '#50808E', '#84B59F'],
}

const CHART_LABELS: Record<AcademicChart, string> = {
  bar: '柱状图', line: '折线图', scatter: '散点图', box: '箱线图',
  heatmap: '热力图', km: 'KM 生存曲线', roc: 'ROC 曲线', forest: '森林图',
}

/** 支持的图表类型及中文名。 */
export function chartTypes(): Array<{ id: AcademicChart; label: string }> {
  return (Object.keys(CHART_LABELS) as AcademicChart[]).map(id => ({ id, label: CHART_LABELS[id] }))
}

function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, character => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[character] ?? character)
}

function niceRange(values: number[]): { min: number; max: number } {
  const finite = values.filter(value => Number.isFinite(value))
  if (!finite.length) return { min: 0, max: 1 }
  let min = finite[0] ?? 0
  let max = min
  for (const value of finite) {
    if (value < min) min = value
    if (value > max) max = value
  }
  if (min === max) { min -= 1; max += 1 }
  if (min > 0 && min / max < 0.25) min = 0
  return { min, max }
}

function ticksOf(min: number, max: number, count = 5): number[] {
  const step = (max - min) / count
  return Array.from({ length: count + 1 }, (_, index) => min + step * index)
}

function formatTick(value: number): string {
  const rounded = Math.round(value * 100) / 100
  return String(rounded)
}

function boxStats(values: number[]): { min: number; q1: number; median: number; q3: number; max: number } {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (ratio: number): number => {
    const position = (sorted.length - 1) * ratio
    const low = Math.floor(position)
    const high = Math.ceil(position)
    return (sorted[low] ?? 0) + ((sorted[high] ?? 0) - (sorted[low] ?? 0)) * (position - low)
  }
  return { min: sorted[0] ?? 0, q1: at(0.25), median: at(0.5), q3: at(0.75), max: sorted[sorted.length - 1] ?? 0 }
}

/**
 * 渲染论文图表为 SVG。
 * @param input - 图表类型、数据、期刊与主题。
 * @returns SVG、像素尺寸、期刊规范和诊断信息。
 */
export function renderAcademicFigure(input: AcademicFigureInput): AcademicFigure {
  const journal = input.journal ?? 'generic'
  const column = input.column === 'double' ? 'double' : 'single'
  const preset = JOURNAL_PRESETS[journal]
  const widthMm = preset[column]
  const warnings: string[] = []
  const categories = input.categories.length ? input.categories : ['A']
  if (!input.series.length && !input.matrix?.length && !input.survival?.length && !input.roc?.length) {
    warnings.push('没有数据：至少提供一组 series、matrix、survival 或 roc')
  }
  if (input.cjk && !preset.label.startsWith('中华')) warnings.push('中文标签：请确认所用期刊接受中文字体并已嵌入字体')
  if (input.type === 'heatmap' && !input.matrix?.length) warnings.push('热力图需要 matrix（行 × 列数值）')
  if (input.type === 'km' && !input.survival?.length) warnings.push('KM 曲线需要 survival（每组的 (时间, 生存率) 点）')
  if (input.type === 'roc' && !input.roc?.length) warnings.push('ROC 曲线需要 roc（每组的 (FPR, TPR) 点）')
  const theme = CHART_THEMES[input.theme ?? 'okabe-ito']
  // 版面：宽按 mm→px（96dpi 显示），高按黄金比例约束，四周留白容纳轴标签。
  const width = Math.round(widthMm * 3.78)
  const height = Math.round(Math.max(220, Math.min(520, width * (column === 'double' ? 0.5 : 0.72))))
  const margin = { top: 44, right: 28, bottom: 52, left: 56 }
  const plot = {
    x: margin.left,
    y: margin.top,
    w: Math.max(40, width - margin.left - margin.right),
    h: Math.max(40, height - margin.top - margin.bottom),
  }
  const parts: string[] = []
  interface TextOptions { anchor?: string; size?: number; weight?: string; fill?: string; rotate?: number }
  const text = (x: number, y: number, value: string, options: TextOptions = {}): void => {
    const rotation = options.rotate ? ` transform="rotate(${options.rotate} ${x} ${y})"` : ''
    const attrs = `text-anchor="${options.anchor ?? 'middle'}" font-size="${options.size ?? 10}" ` +
      `font-weight="${options.weight ?? 'normal'}" fill="${options.fill ?? '#222222'}"${rotation}`
    parts.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" ${attrs}>${escapeXml(value)}</text>`)
  }
  const allValues = input.series.flatMap(series => [...series.values, ...(series.errors ?? []).flatMap(error => [error, -error])])
  const { min, max } = niceRange(allValues.length ? allValues : [0, 1])
  const yOf = (value: number): number => plot.y + plot.h - ((value - min) / (max - min)) * plot.h
  const xOf = (index: number, count = categories.length): number => plot.x + (count === 1 ? plot.w / 2 : (index / (count - 1)) * plot.w)
  const bandX = (index: number, count = categories.length): number => plot.x + (index + 0.5) * (plot.w / Math.max(1, count))
  // 坐标轴与网格
  for (const tick of ticksOf(min, max)) {
    const y = yOf(tick)
    parts.push(`<line x1="${plot.x}" y1="${y.toFixed(1)}" x2="${plot.x + plot.w}" y2="${y.toFixed(1)}" stroke="#E8E8E8" stroke-width="0.8"/>`)
    text(plot.x - 8, y + 3, formatTick(tick), { anchor: 'end', size: 9, fill: '#555555' })
  }
  parts.push(`<line x1="${plot.x}" y1="${plot.y}" x2="${plot.x}" y2="${plot.y + plot.h}" stroke="#333333" stroke-width="1"/>`)
  parts.push(`<line x1="${plot.x}" y1="${plot.y + plot.h}" x2="${plot.x + plot.w}" y2="${plot.y + plot.h}" stroke="#333333" stroke-width="1"/>`)
  if (input.type === 'bar' || input.type === 'box') {
    categories.forEach((category, index) => { text(bandX(index), plot.y + plot.h + 18, category, { size: 9, fill: '#444444' }) })
  } else if (input.type === 'line' || input.type === 'scatter') {
    categories.forEach((category, index) => { text(xOf(index), plot.y + plot.h + 18, category, { size: 9, fill: '#444444' }) })
  }
  const legend: string[] = []
  if (input.type === 'bar') {
    const groups = Math.max(1, input.series.length)
    const groupWidth = plot.w / categories.length
    const barWidth = Math.min(40, groupWidth * 0.7 / groups)
    input.series.forEach((series, seriesIndex) => {
      series.values.forEach((value, index) => {
        const x = bandX(index) - (groups * barWidth) / 2 + seriesIndex * barWidth
        const y = yOf(Math.max(min, value))
        parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${(plot.y + plot.h - y).toFixed(1)}" fill="${theme[seriesIndex % theme.length]}"/>`)
        const error = series.errors?.[index]
        if (error) {
          const top = yOf(Math.max(min, value + Math.abs(error)))
          parts.push(`<line x1="${(x + barWidth / 2).toFixed(1)}" y1="${top.toFixed(1)}" x2="${(x + barWidth / 2).toFixed(1)}" y2="${(y + (y - top) * 0.15).toFixed(1)}" stroke="#222222" stroke-width="1"/>`)
          parts.push(`<line x1="${(x + barWidth * 0.25).toFixed(1)}" y1="${top.toFixed(1)}" x2="${(x + barWidth * 0.75).toFixed(1)}" y2="${top.toFixed(1)}" stroke="#222222" stroke-width="1"/>`)
        }
      })
      legend.push(series.name)
    })
  } else if (input.type === 'line') {
    input.series.forEach((series, seriesIndex) => {
      const points = series.values.map((value, index) => `${xOf(index).toFixed(1)},${yOf(value).toFixed(1)}`).join(' ')
      parts.push(`<polyline points="${points}" fill="none" stroke="${theme[seriesIndex % theme.length]}" stroke-width="1.8"/>`)
      series.values.forEach((value, index) => parts.push(`<circle cx="${xOf(index).toFixed(1)}" cy="${yOf(value).toFixed(1)}" r="2.6" fill="${theme[seriesIndex % theme.length]}"/>`))
      legend.push(series.name)
    })
  } else if (input.type === 'scatter') {
    input.series.forEach((series, seriesIndex) => {
      series.values.forEach((value, index) => parts.push(`<circle cx="${xOf(index).toFixed(1)}" cy="${yOf(value).toFixed(1)}" r="3" fill="${theme[seriesIndex % theme.length]}" opacity="0.85"/>`))
      legend.push(series.name)
    })
  } else if (input.type === 'box') {
    input.series.forEach((series, seriesIndex) => {
      const stats = boxStats(series.values)
      const x = bandX(seriesIndex, input.series.length)
      const width = Math.min(36, plot.w / Math.max(3, input.series.length) * 0.6)
      parts.push(`<rect x="${(x - width / 2).toFixed(1)}" y="${yOf(stats.q3).toFixed(1)}" width="${width.toFixed(1)}" height="${(yOf(stats.q1) - yOf(stats.q3)).toFixed(1)}" fill="${theme[seriesIndex % theme.length]}" opacity="0.35" stroke="${theme[seriesIndex % theme.length]}"/>`)
      parts.push(`<line x1="${(x - width / 2).toFixed(1)}" y1="${yOf(stats.median).toFixed(1)}" x2="${(x + width / 2).toFixed(1)}" y2="${yOf(stats.median).toFixed(1)}" stroke="${theme[seriesIndex % theme.length]}" stroke-width="2"/>`)
      parts.push(`<line x1="${x.toFixed(1)}" y1="${yOf(stats.max).toFixed(1)}" x2="${x.toFixed(1)}" y2="${yOf(stats.min).toFixed(1)}" stroke="#444444" stroke-width="1"/>`)
      legend.push(series.name)
    })
  } else if (input.type === 'heatmap') {
    const matrix = input.matrix ?? input.series.map(series => series.values)
    const flat = matrix.flat()
    const range = niceRange(flat)
    const rows = Math.max(1, matrix.length)
    const cols = Math.max(1, ...matrix.map(row => row.length))
    const cellW = plot.w / cols
    const cellH = plot.h / rows
    matrix.forEach((row, rowIndex) => { row.forEach((value, columnIndex) => {
      if (!Number.isFinite(value)) return
      const ratio = Math.min(1, Math.max(0, (value - range.min) / (range.max - range.min)))
      const color = `rgb(${Math.round(255 - ratio * 180)},${Math.round(255 - ratio * 60)},${Math.round(255 - ratio * 210)})`
      const x = (plot.x + columnIndex * cellW).toFixed(1)
      const y = (plot.y + rowIndex * cellH).toFixed(1)
      parts.push(`<rect x="${x}" y="${y}" width="${cellW.toFixed(1)}" height="${cellH.toFixed(1)}" fill="${color}" stroke="#FFFFFF" stroke-width="1"/>`)
      if (cellW > 24 && cellH > 16) {
        const fill = ratio > 0.5 ? '#FFFFFF' : '#222222'
        text(plot.x + columnIndex * cellW + cellW / 2, plot.y + rowIndex * cellH + cellH / 2 + 3, formatTick(value), { size: 8, fill })
      }
    }) })
    categories.slice(0, cols).forEach((category, index) => {
      text(plot.x + index * cellW + cellW / 2, plot.y + plot.h + 16, category, { size: 8 })
    })
  } else if (input.type === 'km') {
    const groups = input.survival ?? []
    groups.forEach((group, groupIndex) => {
      const points: string[] = []
      let previous: [number, number] | null = null
      const maxTime = group.points.reduce((max, point) => Math.max(max, point[0]), 1)
      for (const [time, rate] of group.points) {
        const x = plot.x + Math.min(1, time / maxTime) * plot.w
        const y = plot.y + (1 - rate) * plot.h
        if (previous) points.push(`${x.toFixed(1)},${previous[1].toFixed(1)}`)
        points.push(`${x.toFixed(1)},${y.toFixed(1)}`)
        previous = [time, y]
      }
      parts.push(`<polyline points="${points.join(' ')}" fill="none" stroke="${theme[groupIndex % theme.length]}" stroke-width="1.8"/>`)
      legend.push(group.name)
    })
  } else if (input.type === 'roc') {
    const curves = input.roc ?? []
    parts.push(`<line x1="${plot.x}" y1="${plot.y + plot.h}" x2="${plot.x + plot.w}" y2="${plot.y}" stroke="#BBBBBB" stroke-dasharray="4 4" stroke-width="1"/>`)
    curves.forEach((curve, curveIndex) => {
      const points = curve.points.map(([fpr, tpr]) => `${(plot.x + fpr * plot.w).toFixed(1)},${(plot.y + (1 - tpr) * plot.h).toFixed(1)}`).join(' ')
      parts.push(`<polyline points="${points}" fill="none" stroke="${theme[curveIndex % theme.length]}" stroke-width="1.8"/>`)
      legend.push(curve.auc === undefined ? curve.name : `${curve.name} (AUC=${curve.auc.toFixed(3)})`)
    })
    text(plot.x + plot.w - 6, plot.y + plot.h - 8, 'FPR', { anchor: 'end', size: 9 })
    text(plot.x + 10, plot.y + 12, 'TPR', { anchor: 'start', size: 9 })
  } else {
    const rows = input.series.flatMap(series => series.values.map((value, index) => ({
      label: `${series.name} · ${index < categories.length ? categories[index] : index + 1}`,
      value,
      error: series.errors?.[index] ?? 0,
    })))
    const zero = yOf(0)
    if (min < 0 && max > 0) {
      parts.push(`<line x1="${plot.x}" y1="${zero.toFixed(1)}" x2="${plot.x + plot.w}" y2="${zero.toFixed(1)}" stroke="#999999" stroke-dasharray="3 3"/>`)
    }
    rows.forEach((row, index) => {
      const y = plot.y + ((index + 0.5) / Math.max(1, rows.length)) * plot.h
      const x = plot.x + ((row.value - min) / (max - min)) * plot.w
      const low = plot.x + ((row.value - Math.abs(row.error) - min) / (max - min)) * plot.w
      const high = plot.x + ((row.value + Math.abs(row.error) - min) / (max - min)) * plot.w
      parts.push(`<line x1="${low.toFixed(1)}" y1="${y.toFixed(1)}" x2="${high.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#333333" stroke-width="1"/>`)
      parts.push(`<rect x="${(x - 4).toFixed(1)}" y="${(y - 4).toFixed(1)}" width="8" height="8" fill="${theme[0]}"/>`)
      text(plot.x - 8, y + 3, row.label.slice(0, 18), { anchor: 'end', size: 8, fill: '#444444' })
    })
  }
  if (legend.length > 0) {
    // 每条图例按可用宽度平分，文字超出时截断，避免标签互相覆盖。
    const slot = Math.min(150, plot.w / legend.length)
    legend.forEach((label, index) => {
      const x = plot.x + index * slot
      const maxChars = Math.max(4, Math.floor((slot - 12) / 5))
      parts.push(`<rect x="${x.toFixed(1)}" y="${(height - 18).toFixed(1)}" width="8" height="8" fill="${theme[index % theme.length]}"/>`)
      text(x + 12, height - 11, label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label, { anchor: 'start', size: 8, fill: '#444444' })
    })
  }
  if (input.title) text(width / 2, 22, input.title, { size: preset.fontSize + 3, weight: '600' })
  if (input.xlabel) text(plot.x + plot.w / 2, height - 28, input.xlabel, { size: preset.fontSize })
  if (input.ylabel) text(14, plot.y + plot.h / 2, input.ylabel, { size: preset.fontSize, rotate: -90 })
  const svg = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${input.cjk ? "'Microsoft YaHei', 'Noto Sans SC', " : ''}Arial, Helvetica, sans-serif">`,
    `<rect width="${width}" height="${height}" fill="#FFFFFF"/>`,
    ...parts,
    '</svg>',
  ].join('\n')
  return {
    svg,
    width,
    height,
    spec: { journal, column, widthMm, fontSize: preset.fontSize, dpi: preset.dpi },
    warnings,
  }
}
