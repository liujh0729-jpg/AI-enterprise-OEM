import { describe, expect, it } from 'vitest'
import { renderHtml, renderSvg } from '../src/daily/prototype/render.ts'
import { newDoc } from '../src/daily/prototype/validate.ts'

describe('prototype render escaping', () => {
  it('drops CSS/attribute injection from fills, strokes, fonts and page sizes', () => {
    const doc = newDoc('x')
    const page = doc.pages[0]!
    page.width = '1440"; onload="alert(1)' as never
    page.height = Number.NaN
    page.nodes.push({
      id: 'n1',
      type: 'rect',
      x: 10,
      y: 10,
      w: 120,
      h: 40,
      style: {
        fill: 'red"; onmouseover="alert(1)',
        stroke: 'blue"; background:url(javascript:alert(1))',
        strokeWidth: '2;position:fixed' as never,
      },
      text: 'hello',
      textStyle: {
        color: 'black"; onfocus="alert(1)',
        fontFamily: 'Bad"; x:expression(1)',
        fontSize: '14;position:fixed' as never,
      },
    })
    const html = renderHtml(doc, () => undefined)
    expect(html).not.toContain('onmouseover=')
    expect(html).not.toContain('onfocus=')
    expect(html).not.toContain('expression(')
    expect(html).not.toContain('position:fixed')
    expect(html).not.toContain('onload=')
    const svg = renderSvg(doc, page, () => undefined)
    expect(svg).not.toContain('onmouseover=')
    expect(svg).not.toContain('javascript:')
  })
})
