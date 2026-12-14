import { describe, expect, it } from 'vitest'
import type { Justification, Layer, LayerTextData } from 'ag-psd'
import type { TextAlign } from '../src/client/editor/types.ts'
import {
  isEditablePsdText,
  psdTextToEditorText,
  psdTextToTextLayer,
} from '../src/client/editor/psd-text.ts'

// Hand-built fixtures: ag-psd's read shape, with only the fields text mapping reads.
function makeLayer(overrides: Record<string, unknown> = {}): Layer {
  return {
    name: 'Headline',
    left: 40,
    top: 120,
    right: 300,
    bottom: 160,
    ...overrides,
  } as unknown as Layer
}

function makeText(overrides: Record<string, unknown> = {}): LayerTextData {
  return { text: 'Hello', ...overrides } as unknown as LayerTextData
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

describe('psdTextToEditorText point text', () => {
  it('maps text, style, justification and click point', () => {
    const layer = makeLayer()
    const text = makeText({
      text: 'Hello\rWorld',
      shapeType: 'point',
      clickPoint: { x: 48, y: 128 },
      style: {
        font: { name: 'HelveticaNeue-Bold' },
        fontSize: 32,
        fillColor: { r: 255, g: 0, b: 0 },
        leading: 40,
        tracking: 20,
      },
      paragraphStyle: { justification: 'center' },
    })

    expect(psdTextToEditorText(layer, text)).toEqual({
      text: 'Hello\nWorld',
      fontSize: 32,
      fontFamily: "'Helvetica Neue', 'HelveticaNeue', sans-serif",
      color: '#ff0000',
      align: 'center',
      maxWidth: 0,
      lineHeight: 40,
      letterSpacing: 0.64,
      x: 48,
      y: 128,
    })
  })

  it('normalizes CRLF line endings', () => {
    const result = psdTextToEditorText(makeLayer(), makeText({ text: 'a\r\nb\rc' }))
    expect(result?.text).toBe('a\nb\nc')
  })

  it('derives letter spacing from thousandths of an em', () => {
    const result = psdTextToEditorText(makeLayer(), makeText({ style: { fontSize: 10, tracking: -50 } }))
    expect(result?.letterSpacing).toBe(-0.5)
  })
})

describe('psdTextToEditorText box text', () => {
  it('takes the frame width from the engine-data box bounds', () => {
    const layer = makeLayer({ name: 'Body', left: 100, top: 200, right: 340, bottom: 260 })
    const text = makeText({
      text: 'A\nB',
      shapeType: 'box',
      boxBounds: [100, 200, 340, 260],
      style: { fontSize: 20, leading: 26 },
    })

    const result = psdTextToEditorText(layer, text)
    expect(result?.maxWidth).toBe(240)
    expect(result?.lineHeight).toBe(26)
    expect(result?.x).toBe(100)
    expect(result?.y).toBe(200)
  })

  it('falls back to descriptor bounds when box bounds are absent', () => {
    const text = makeText({
      text: 'Box',
      shapeType: 'box',
      bounds: {
        left: { units: 'Pixels', value: 10 },
        top: { units: 'Pixels', value: 20 },
        right: { units: 'Pixels', value: 210 },
        bottom: { units: 'Pixels', value: 120 },
      },
    })
    expect(psdTextToEditorText(makeLayer(), text)?.maxWidth).toBe(200)
  })

  it('falls back to the text block rectangle, skipping malformed bounds', () => {
    const text = makeText({
      text: 'Box',
      shapeType: 'box',
      boxBounds: [0, 0, 0, 0],
      left: 5,
      right: 65,
      bounds: { left: { units: 'Pixels' }, right: { units: 'Pixels' } },
    })
    expect(psdTextToEditorText(makeLayer(), text)?.maxWidth).toBe(60)
  })

  it('reports no frame width when the box carries no bounds at all', () => {
    expect(psdTextToEditorText(makeLayer(), makeText({ text: 'Box', shapeType: 'box' }))?.maxWidth).toBe(0)
  })
})

describe('justification', () => {
  const cases: Array<[Justification, TextAlign]> = [
    ['left', 'left'],
    ['right', 'right'],
    ['center', 'center'],
    ['justify-left', 'left'],
    ['justify-right', 'right'],
    ['justify-center', 'center'],
    ['justify-all', 'left'],
  ]

  for (const [justification, expected] of cases) {
    it(`maps ${justification} to ${expected}`, () => {
      const text = makeText({ paragraphStyle: { justification } })
      expect(psdTextToEditorText(makeLayer(), text)?.align).toBe(expected)
    })
  }

  it('uses the first paragraph run when the layer style has no justification', () => {
    const text = makeText({ paragraphStyleRuns: [{ length: 5, style: { justification: 'right' } }] })
    expect(psdTextToEditorText(makeLayer(), text)?.align).toBe('right')
  })

  it('defaults to left when no justification is recorded', () => {
    expect(psdTextToEditorText(makeLayer(), makeText())?.align).toBe('left')
  })
})

describe('typography fallbacks', () => {
  it('derives line height from the font size without leading', () => {
    const result = psdTextToEditorText(makeLayer(), makeText({ style: { fontSize: 20 } }))
    expect(result?.lineHeight).toBeCloseTo(26)
    expect(result?.letterSpacing).toBe(0)
  })

  it('treats a non-positive leading as missing and a non-finite tracking as zero', () => {
    const text = makeText({ style: { fontSize: 20, leading: 0, tracking: Number.NaN } })
    const result = psdTextToEditorText(makeLayer(), text)
    expect(result?.lineHeight).toBeCloseTo(26)
    expect(result?.letterSpacing).toBe(0)
  })

  it('derives the font size from the layer bounds height', () => {
    const result = psdTextToEditorText(makeLayer({ top: 0, bottom: 200 }), makeText())
    expect(result?.fontSize).toBe(10)
    expect(result?.color).toBe('#ffffff')
  })

  it('falls back to 16 without usable bounds or style', () => {
    const result = psdTextToEditorText({} as Layer, makeText())
    expect(result?.fontSize).toBe(16)
    expect(result?.fontFamily).toBe('sans-serif')
    expect(result?.x).toBe(0)
    expect(result?.y).toBe(0)
  })

  it('ignores a non-finite font size and a collapsed bounds height', () => {
    const layer = makeLayer({ top: 80, bottom: 80 })
    expect(psdTextToEditorText(layer, makeText({ style: { fontSize: Number.NaN } }))?.fontSize).toBe(16)
  })

  it('ignores non-finite click points and falls back to the layer origin', () => {
    const text = makeText({ clickPoint: { x: Number.NaN, y: Number.POSITIVE_INFINITY } })
    const result = psdTextToEditorText(makeLayer(), text)
    expect(result?.x).toBe(40)
    expect(result?.y).toBe(120)
  })

  it('uses the text block origin when the layer carries no bounds', () => {
    const result = psdTextToEditorText({ name: 'NoBounds' } as Layer, makeText({ left: 12, top: 34 }))
    expect(result?.x).toBe(12)
    expect(result?.y).toBe(34)
  })
})

describe('font family synthesis', () => {
  const familyOf = (name: string, fallback?: string): string | undefined =>
    psdTextToEditorText(makeLayer(), makeText({ style: { font: { name } } }), fallback)?.fontFamily

  it('strips PostScript weight and width tokens', () => {
    expect(familyOf('Arial-BoldMT')).toBe("'Arial', sans-serif")
    expect(familyOf('ArialMT')).toBe("'Arial', sans-serif")
    expect(familyOf('HelveticaNeue-Italic')).toBe("'Helvetica Neue', 'HelveticaNeue', sans-serif")
    expect(familyOf('PingFangSC-Regular')).toBe("'Ping Fang SC', 'PingFangSC', sans-serif")
  })

  it('drops Photoshop substitution markers and the invisible engine font', () => {
    expect(familyOf('.__HelveticaNeue-Bold')).toBe("'Helvetica Neue', 'HelveticaNeue', sans-serif")
    expect(familyOf('PS-MyriadPro-It')).toBe("'Myriad Pro', 'MyriadPro', sans-serif")
    expect(familyOf('AdobeInvisFont')).toBe('sans-serif')
  })

  it('inserts the caller fallback before the generic family', () => {
    expect(familyOf('HelveticaNeue-Bold', 'Inter')).toBe(
      "'Helvetica Neue', 'HelveticaNeue', 'Inter', sans-serif",
    )
    expect(psdTextToEditorText(makeLayer(), makeText(), 'Inter')?.fontFamily).toBe("'Inter', sans-serif")
  })

  it('ignores a family name that only carries quote characters', () => {
    expect(familyOf("'")).toBe('sans-serif')
  })
})

describe('psdTextToTextLayer', () => {
  it('builds a text layer draft named after the layer', () => {
    const text = makeText({
      style: { font: { name: 'Roboto-Bold' }, fontSize: 18, fillColor: { r: 0, g: 128, b: 255 } },
    })
    expect(psdTextToTextLayer(makeLayer({ name: '  Caption  ' }), text)).toEqual({
      kind: 'text',
      name: 'Caption',
      x: 40,
      y: 120,
      text: 'Hello',
      fontSize: 18,
      fontFamily: "'Roboto', sans-serif",
      color: '#0080ff',
      align: 'left',
      maxWidth: 0,
      lineHeight: 18 * 1.3,
      letterSpacing: 0,
    })
  })

  it('names an unnamed layer Text', () => {
    expect(psdTextToTextLayer(makeLayer({ name: undefined }), makeText())?.name).toBe('Text')
  })

  it('returns null for text the editor cannot hold', () => {
    expect(psdTextToTextLayer(makeLayer(), makeText({ text: '   ' }))).toBeNull()
  })
})

describe('isEditablePsdText', () => {
  it('accepts point and box text', () => {
    expect(isEditablePsdText(makeLayer(), makeText({ shapeType: 'point' }))).toBe(true)
    expect(isEditablePsdText(makeLayer(), makeText({ shapeType: 'box' }))).toBe(true)
    expect(isEditablePsdText(makeLayer(), makeText())).toBe(true)
  })

  it('reads the layer text when no text data is passed', () => {
    expect(isEditablePsdText(makeLayer({ text: makeText({ text: 'Layer text' }) }))).toBe(true)
    expect(isEditablePsdText(makeLayer({ text: makeText({ text: ' ' }) }))).toBe(false)
  })

  it('rejects vertical text and text on a path', () => {
    expect(isEditablePsdText(makeLayer(), makeText({ orientation: 'vertical' }))).toBe(false)
    expect(psdTextToEditorText(makeLayer(), makeText({ orientation: 'vertical' }))).toBeNull()
    expect(psdTextToEditorText(makeLayer(), makeText({ orientation: 'horizontal' }))).not.toBeNull()
    const onPath = makeText({ textOnPath: { type: 'point' } })
    expect(isEditablePsdText(makeLayer(), onPath)).toBe(false)
    expect(psdTextToEditorText(makeLayer(), onPath)).toBeNull()
  })

  it('rejects unknown shapes and empty or missing text', () => {
    expect(isEditablePsdText(makeLayer(), makeText({ shapeType: 'path' }))).toBe(false)
    expect(isEditablePsdText(makeLayer(), makeText({ text: '' }))).toBe(false)
    expect(isEditablePsdText(makeLayer(), makeText({ text: ' \r\n ' }))).toBe(false)
    expect(isEditablePsdText(makeLayer(), makeText({ text: undefined }))).toBe(false)
    expect(isEditablePsdText(makeLayer(), null)).toBe(false)
    expect(isEditablePsdText(makeLayer(), undefined)).toBe(false)
    expect(psdTextToEditorText(makeLayer(), makeText({ text: '' }))).toBeNull()
    expect(psdTextToEditorText(makeLayer(), null)).toBeNull()
  })
})

describe('non-mutation', () => {
  it('leaves the PSD layer and text data untouched', () => {
    const layer = deepFreeze(makeLayer({ text: makeText({ text: 'Frozen\rText' }) }))
    const text = deepFreeze(makeText({
      text: 'Frozen\rText',
      shapeType: 'box',
      boxBounds: [0, 0, 120, 40],
      clickPoint: { x: 6, y: 8 },
      style: {
        font: { name: 'Arial-BoldMT' },
        fontSize: 14,
        fillColor: { r: 1, g: 2, b: 3 },
        leading: 18,
        tracking: 120,
      },
      paragraphStyle: { justification: 'justify-right' },
    }))
    const layerSnapshot = JSON.stringify(layer)
    const textSnapshot = JSON.stringify(text)

    expect(psdTextToTextLayer(layer, text)?.align).toBe('right')
    expect(psdTextToEditorText(layer, text)?.maxWidth).toBe(120)
    expect(JSON.stringify(layer)).toBe(layerSnapshot)
    expect(JSON.stringify(text)).toBe(textSnapshot)
  })
})
