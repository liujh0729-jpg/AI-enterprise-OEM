import { describe, expect, it } from 'vitest'
import { fitLines, nodeText, rowX, textWidth, wrapText } from '../../src/daily/flowchart/text-fit.ts'
import { checkSvgText } from '../../src/daily/flowchart/svg-check.ts'

describe('text-fit', () => {
  it('estimates width by CJK 1.0em, ASCII 0.55em and space 0.32em', () => {
    expect(textWidth('ab', 10)).toBeCloseTo(11)
    expect(textWidth('中文', 10)).toBeCloseTo(20)
    expect(textWidth('a b', 10)).toBeCloseTo((0.55 + 0.32 + 0.55) * 10)
  })

  it('shrinks the font before wrapping, then wraps within the width', () => {
    const fitted = fitLines('短标题', 12, 200)
    expect(fitted.lines).toEqual(['短标题'])
    expect(fitted.size).toBe(12)
    const wrapped = fitLines('alpha beta gamma delta epsilon', 12, 50)
    expect(wrapped.lines.length).toBeGreaterThan(1)
    for (const line of wrapped.lines) expect(textWidth(line, wrapped.size)).toBeLessThanOrEqual(50)
  })

  it('wraps preferring separators and never exceeds the line count', () => {
    const lines = wrapText('alpha beta gamma delta', 12, 60, 2)
    expect(lines.length).toBeLessThanOrEqual(2)
  })

  it('centers node text both ways inside the box', () => {
    const box = { x: 100, y: 100, w: 200, h: 80 }
    const placed = nodeText(box, '标题', '副标题')
    expect(placed.length).toBeGreaterThanOrEqual(2)
    for (const item of placed) expect(item.x).toBe(box.x + box.w / 2)
    // 基线落在框内。
    for (const item of placed) {
      expect(item.y).toBeGreaterThan(box.y)
      expect(item.y).toBeLessThan(box.y + box.h)
    }
  })

  it('distributes a row of nodes with equal left and right margins', () => {
    const xs = rowX(40, 400, [100, 100, 100], 20)
    const left = (xs[0] ?? 0) - 40
    const right = 40 + 400 - ((xs[2] ?? 0) + 100)
    expect(Math.abs(left - right)).toBeLessThan(0.2)
  })

  it('terminates with a zero step and clamps an oversized row inside the box', () => {
    const fitted = fitLines('alpha beta gamma delta epsilon', 12, 50, { step: 0 })
    expect(fitted.lines.length).toBeGreaterThan(0)
    expect(rowX(40, 200, [100, 100, 100], 20)[0]).toBe(40)
  })
})

describe('svg-check', () => {
  const wrap = (body: string): string => `<svg viewBox="0 0 680 400" xmlns="http://www.w3.org/2000/svg">${body}</svg>`

  it('passes a centered label that fits its box', () => {
    const report = checkSvgText(wrap('<rect x="100" y="100" width="200" height="60"/><text x="200" y="135" text-anchor="middle" font-size="12">标题</text>'))
    expect(report.ok).toBe(true)
    expect(report.stats.inBox).toBe(1)
  })

  it('flags text that overflows its box', () => {
    // 文字起点在框内、但右侧超出框 30px。
    const report = checkSvgText(wrap('<rect x="100" y="100" width="200" height="30"/><text x="250" y="118" text-anchor="middle" font-size="20">右侧溢出右侧溢出</text>'))
    expect(report.ok).toBe(false)
    expect(report.issues.some(issue => issue.kind === 'out-of-box')).toBe(true)
  })

  it('flags off-center text and out-of-canvas text', () => {
    // 文字宽需 ≥ 框宽 1/3 才要求居中：框 200 宽、文字约 66px。
    expect(checkSvgText(wrap('<rect x="100" y="100" width="200" height="60"/><text x="150" y="135" text-anchor="middle" font-size="20">偏离中心</text>')).issues.some(issue => issue.kind === 'off-center')).toBe(true)
    // 超宽的框保证有框可判，文字画在画布右侧之外。
    expect(checkSvgText(wrap('<rect x="0" y="0" width="680" height="400"/><text x="660" y="135" font-size="12">跑到右边外面了</text>')).issues.some(issue => issue.kind === 'overflow')).toBe(true)
  })

  it('detects stacked multi-line text whose baselines are too close', () => {
    const report = checkSvgText(wrap('<text x="100" y="100" font-size="12">第一行</text><text x="100" y="106" font-size="12">第二行</text>'))
    expect(report.issues.some(issue => issue.kind === 'line-overlap')).toBe(true)
  })

  it('splits tspan lines and honours font size from a CSS class', () => {
    const svg = wrap('<style>.t{font-size:12px;text-anchor:middle}</style><rect x="100" y="100" width="200" height="60"/><text class="t" x="200" y="120"><tspan dy="0">第一行</tspan><tspan dy="16">第二行</tspan></text>')
    const report = checkSvgText(svg)
    expect(report.stats.textLines).toBe(2)
    expect(report.issues.filter(issue => issue.kind === 'line-overlap')).toHaveLength(0)
  })

  it('flags non-finite text coordinates instead of counting them as free', () => {
    const report = checkSvgText(wrap('<text x="50%" y="50%" font-size="12">百分比坐标</text>'))
    expect(report.ok).toBe(false)
    expect(report.issues.some(issue => issue.kind === 'invalid-coordinate')).toBe(true)
    expect(report.stats.free).toBe(0)
  })

  it('decodes character entities in one pass including quotes', () => {
    const report = checkSvgText(wrap('<text x="60" y="5" font-size="12">&quot;A&amp;B&quot; &#39;C&#39; &amp;lt;</text>'))
    expect(report.issues.some(issue => issue.message.includes('"A&B" \'C\' &lt;'))).toBe(true)
  })
})
