import { describe, expect, it } from 'vitest'
import {
  AI_IMAGE_TOOLS, AI_TOOL_DEFAULT_SETTINGS, aiImageTool, aiResultPlacement, aiToolNeedsPrompt,
  buildAiToolInput, selectionRegion,
  type AiToolSettings,
} from '../src/client/editor/ai-tools.ts'
import type { EditorDoc, ImageLayer } from '../src/client/editor/types.ts'

const FILE = { relative: 'canvas.png', url: '', name: 'canvas.png', bytes: 10 }
const MASK = { relative: 'mask.png', url: '', name: 'mask.png', bytes: 4 }
const IMAGE = {} as HTMLImageElement

function settings(partial: Partial<AiToolSettings> = {}): AiToolSettings {
  return { ...AI_TOOL_DEFAULT_SETTINGS, ...partial }
}

describe('AI image tools catalogue', () => {
  it('lists the nineteen capabilities the toolbox serves', () => {
    expect(AI_IMAGE_TOOLS.map(tool => tool.id)).toEqual([
      'image-generate', 'image-edit', 'image-watermark', 'image-restore', 'image-smart-erase', 'image-layer-split',
      'image-cutout', 'image-expand', 'image-face-swap', 'image-outfit',
      'image-inpaint', 'image-style', 'image-bg-replace', 'image-colorize',
      'image-product-shot', 'image-id-photo', 'image-sketch-to-image', 'image-expression', 'image-text-translate',
    ])
    // 只有文生图不需要画布；只有图生图与智能消除消费选区蒙版。
    expect(AI_IMAGE_TOOLS.filter(tool => !tool.needsCanvas).map(tool => tool.id)).toEqual(['image-generate'])
    expect(AI_IMAGE_TOOLS.filter(tool => tool.selectionMask).map(tool => tool.id))
      .toEqual(['image-edit', 'image-smart-erase', 'image-inpaint'])
    expect(AI_IMAGE_TOOLS.filter(tool => tool.selectionBox).map(tool => tool.id)).toEqual(['image-watermark'])
  })

  it('resolves an unknown id back to image-to-image', () => {
    expect(aiImageTool('image-restore').id).toBe('image-restore')
    expect(aiImageTool('nope').id).toBe('image-edit')
  })

  it('requires a prompt only where the host executor does', () => {
    expect(aiToolNeedsPrompt('image-generate', settings())).toBe(true)
    expect(aiToolNeedsPrompt('image-edit', settings())).toBe(true)
    expect(aiToolNeedsPrompt('image-restore', settings())).toBe(false)
    expect(aiToolNeedsPrompt('image-smart-erase', settings())).toBe(false)
    expect(aiToolNeedsPrompt('image-watermark', settings({ target: 'watermark' }))).toBe(false)
    expect(aiToolNeedsPrompt('image-watermark', settings({ target: 'custom' }))).toBe(true)
  })
})

describe('AI image tool submit payloads', () => {
  it('builds text-to-image without any canvas input', () => {
    const input = buildAiToolInput('image-generate', settings({ size: '1536x1024' }), '  a cat  ', { model: 'flux' })
    expect(input).toEqual({ model: 'flux', prompt: 'a cat', size: '1536x1024' })
  })

  it('sends the canvas plus the selection mask for image editing', () => {
    const input = buildAiToolInput('image-edit', settings(), 'warmer light', {
      image: FILE, mask: MASK, model: 'flux',
    })
    expect(input).toEqual({
      model: 'flux', images: [FILE], mask: MASK, prompt: 'warmer light', size: '1024x1024',
    })
  })

  it('sends the selection region box for watermark removal and omits an empty prompt', () => {
    const box = { x: 0.5, y: 0.5, width: 0.25, height: 0.25 }
    const input = buildAiToolInput('image-watermark', settings({ target: 'text' }), '   ', {
      image: FILE, box, model: 'flux',
    })
    expect(input).toEqual({ model: 'flux', images: [FILE], target: 'text', box })
  })

  it('keeps restore focus and output size', () => {
    const input = buildAiToolInput('image-restore', settings({ strength: 'face', scale: '2048x2048' }), 'keep grain', {
      image: FILE, model: 'flux',
    })
    expect(input).toEqual({
      model: 'flux', images: [FILE], strength: 'face', scale: '2048x2048', prompt: 'keep grain',
    })
  })

  it('keeps the smart erase scope and mask', () => {
    const input = buildAiToolInput('image-smart-erase', settings({ scope: 'subtitle' }), '', {
      image: FILE, mask: MASK, model: 'flux',
    })
    expect(input).toEqual({ model: 'flux', images: [FILE], mask: MASK, scope: 'subtitle' })
  })

  it('refuses a canvas tool that has no uploaded canvas', () => {
    expect(() => buildAiToolInput('image-edit', settings(), 'x', { model: 'flux' })).toThrow()
  })
})

describe('selection region', () => {
  it('normalizes a rectangle selection into 0–1 bounds', () => {
    expect(selectionRegion({ x: 50, y: 25, width: 100, height: 50, shape: 'rect' }, 200, 100))
      .toEqual({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 })
  })

  it('ignores empty selections and empty canvases', () => {
    expect(selectionRegion(null, 100, 100)).toBeNull()
    expect(selectionRegion({ x: 0, y: 0, width: 0, height: 0, shape: 'rect' }, 100, 100)).toBeNull()
    expect(selectionRegion({ x: 0, y: 0, width: 10, height: 10, shape: 'rect' }, 0, 0)).toBeNull()
  })
})

describe('AI result placement', () => {
  const base: EditorDoc = {
    name: 'doc', width: 64, height: 64, layers: [], groups: [], activeLayerId: null,
  }

  it('appends the result as a new top layer on the open document', () => {
    const placement = aiResultPlacement(base, 'Text to image', IMAGE, '/drama-media/p/a.png', 512, 512)
    expect(placement.kind).toBe('layer')
    expect(placement.doc.layers).toHaveLength(1)
    expect(placement.doc.activeLayerId).toBe(placement.layerId)
    const layer = placement.doc.layers[0] as ImageLayer
    expect(layer.kind).toBe('image')
    expect(layer.src).toBe('/drama-media/p/a.png')
    expect(layer.width).toBe(512)
    // 原文档不被修改：历史快照走新对象。
    expect(base.layers).toHaveLength(0)
  })

  it('opens the result as a new document when no canvas is open', () => {
    const placement = aiResultPlacement(null, 'Text to image', IMAGE, '/a.png', 320, 480)
    expect(placement.kind).toBe('document')
    expect(placement.doc.name).toBe('Text to image')
    expect(placement.doc.width).toBe(320)
    expect(placement.doc.height).toBe(480)
    expect(placement.doc.groups).toEqual([])
    expect(placement.doc.activeLayerId).toBe(placement.layerId)
  })
})
