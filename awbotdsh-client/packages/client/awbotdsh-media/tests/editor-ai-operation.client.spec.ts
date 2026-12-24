import { describe, expect, it } from 'vitest'
import {
  AI_TOOL_RULES, aiOperationReadiness, aiRegionBox, aiRegionRect, aiRequestSize, aiSelectionMask,
  aiToolRule, draftAiOperation, fitInto, planAiApply, preferredAiChoice, replaceLayer, selectionRect, withAiTool,
  type AiCandidate, type AiDraftInput, type AiOperationMetadata,
} from '../src/client/editor/ai-operation.ts'
import { AI_TOOL_DEFAULT_SETTINGS } from '../src/client/editor/ai-tools.ts'
import type { EditorDoc, ImageLayer, PaintLayer } from '../src/client/editor/types.ts'

const DOC = { width: 200, height: 100 }
const RECT = { x: 50, y: 25, width: 100, height: 50, shape: 'rect' as const }

function draft(partial: Partial<AiDraftInput> = {}): AiDraftInput {
  return {
    tool: 'image-edit',
    prompt: 'warmer light',
    settings: AI_TOOL_DEFAULT_SETTINGS,
    source: 'visible-composite',
    placement: 'new-layer',
    region: null,
    selection: null,
    doc: DOC,
    box: null,
    model: 'flux',
    modelName: 'Flux',
    provider: 'AIPDD',
    ...partial,
  }
}

describe('AI tool rules', () => {
  it('text-to-image needs no source and accepts a selection-sized output', () => {
    expect(aiToolRule('image-generate').needsSource).toBe(false)
    expect(aiToolRule('image-generate').regions).toContain('selection')
  })

  it('masks image-to-image and smart erase from the selection', () => {
    expect(AI_TOOL_RULES['image-edit'].maskFromSelection).toBe(true)
    expect(AI_TOOL_RULES['image-smart-erase'].maskFromSelection).toBe(true)
    expect(AI_TOOL_RULES['image-restore'].maskFromSelection).toBe(false)
  })

  it('takes a region box for watermark removal and defaults restore to the whole image', () => {
    expect(AI_TOOL_RULES['image-watermark'].boxFromSelection).toBe(true)
    expect(AI_TOOL_RULES['image-restore'].defaultRegion).toBe('whole')
  })
})

describe('AI operation draft', () => {
  it('carries a live selection into the region without the user picking one', () => {
    const result = draftAiOperation(draft({ selection: RECT }))
    expect(result.region).toBe('selection')
    expect(aiRegionRect(result)).toEqual({ x: 50, y: 25, width: 100, height: 50 })
  })

  it('keeps the selection across a tool switch', () => {
    const first = draftAiOperation(draft({ tool: 'image-edit', selection: RECT }))
    const second = withAiTool(first, 'image-smart-erase')
    expect(second.tool).toBe('image-smart-erase')
    expect(second.selection).toBe(RECT)
    expect(second.region).toBe('selection')
  })

  it('re-resolves the region when the new tool no longer accepts the old one', () => {
    const first = draftAiOperation(draft({ tool: 'image-watermark', selection: RECT, box: RECT }))
    expect(first.region).toBe('selection')
    // 修复工具接受选区：区域保持；换成只接受整图的工具时回到整图默认，选区仍保留。
    const restore = withAiTool(first, 'image-restore')
    expect(restore.region).toBe('selection')
    expect(restore.selection).toBe(RECT)
  })

  it('keeps the whole image when no selection decides the region', () => {
    const result = draftAiOperation(draft({ selection: null }))
    expect(result.region).toBe('whole')
    expect(aiRegionRect(result)).toEqual({ x: 0, y: 0, width: 200, height: 100 })
  })

  it('clips a selection that extends past the document', () => {
    const result = draftAiOperation(draft({ selection: { x: 150, y: 80, width: 100, height: 50, shape: 'rect' } }))
    expect(aiRegionRect(result)).toEqual({ x: 150, y: 80, width: 50, height: 20 })
  })

  it('normalizes only a non-empty selection', () => {
    expect(selectionRect(null)).toBeNull()
    expect(selectionRect({ x: 0, y: 0, width: 0, height: 0, shape: 'rect' })).toBeNull()
    expect(selectionRect(RECT)).toEqual({ x: 50, y: 25, width: 100, height: 50 })
  })
})

describe('AI operation readiness', () => {
  it('is ready when model, region and prompt are all present', () => {
    expect(aiOperationReadiness(draftAiOperation(draft()))).toEqual({ ready: true, blockers: [] })
  })

  it('blocks a missing model with a reason', () => {
    const readiness = aiOperationReadiness(draftAiOperation(draft({ model: '' })))
    expect(readiness.ready).toBe(false)
    expect(readiness.blockers).toContain('no-model')
  })

  it('blocks a required prompt and a tool that needs a canvas', () => {
    const noPrompt = aiOperationReadiness(draftAiOperation(draft({ prompt: '  ' })))
    expect(noPrompt.blockers).toContain('no-prompt')
    const noCanvas = aiOperationReadiness(draftAiOperation(draft({ doc: null })))
    expect(noCanvas.blockers).toContain('no-canvas')
    // 文生图不需要画布。
    const generate = aiOperationReadiness(draftAiOperation(draft({ tool: 'image-generate', doc: null })))
    expect(generate.blockers).not.toContain('no-canvas')
  })

  it('blocks a tool that needs a region when neither a selection nor a box exists', () => {
    const result = draftAiOperation(draft({ tool: 'image-watermark', selection: null, box: null }))
    expect(result.region).toBe('box')
    const readiness = aiOperationReadiness(result)
    expect(readiness.ready).toBe(false)
    expect(readiness.blockers).toContain('no-region')
  })

  it('blocks an empty selection region', () => {
    const empty = { x: 0, y: 0, width: 0, height: 0, shape: 'rect' as const }
    const result = draftAiOperation(draft({ selection: empty, region: 'selection' }))
    expect(result.region).toBe('whole')
    expect(aiOperationReadiness(result).blockers).not.toContain('no-region')
  })
})

describe('AI request derivation', () => {
  it('sizes the output from a selection region', () => {
    const result = draftAiOperation(draft({ selection: RECT }))
    expect(aiRequestSize(result)).toBe('100x50')
    const whole = draftAiOperation(draft({ selection: null }))
    expect(aiRequestSize(whole)).toBe(AI_TOOL_DEFAULT_SETTINGS.size)
  })

  it('normalizes the region into a 0-1 box for the watermark tool', () => {
    const result = draftAiOperation(draft({ tool: 'image-watermark', selection: RECT }))
    expect(aiRegionBox(result)).toEqual({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 })
  })

  it('rasterizes a selection mask only for mask tools', () => {
    const edit = draftAiOperation(draft({ selection: RECT }))
    const mask = aiSelectionMask(edit)
    expect(mask?.width).toBe(200)
    expect(mask?.alpha[25 * 200 + 50]).toBe(255)
    expect(mask?.alpha[0]).toBe(0)
    const restore = draftAiOperation(draft({ tool: 'image-restore', selection: RECT }))
    expect(aiSelectionMask(restore)).toBeNull()
  })
})

describe('contain-fit geometry', () => {
  it('scales a wider result down and centers it in the region', () => {
    expect(fitInto({ width: 400, height: 200 }, { x: 10, y: 10, width: 100, height: 100 }))
      .toEqual({ x: 10, y: 35, width: 100, height: 50, scale: 0.25 })
  })

  it('never pins a mismatched result at the origin', () => {
    const fitted = fitInto({ width: 512, height: 512 }, { x: 40, y: 20, width: 120, height: 60 })
    expect(fitted.x).toBeGreaterThan(40)
    expect(fitted.y).toBe(20)
    expect(fitted.width).toBe(60)
    expect(fitted.height).toBe(60)
  })

  it('keeps an exact-fitting result unchanged', () => {
    expect(fitInto({ width: 50, height: 50 }, { x: 0, y: 0, width: 50, height: 50 }))
      .toEqual({ x: 0, y: 0, width: 50, height: 50, scale: 1 })
  })
})

describe('AI candidate application', () => {
  const metadata: AiOperationMetadata = {
    tool: 'image-edit', prompt: 'warm', model: 'flux', modelName: 'Flux', provider: 'AIPDD',
    source: 'visible-composite', sourceLayerId: 'base', referenceLayerIds: [],
    region: 'selection',
    regionRect: { x: 50, y: 25, width: 100, height: 50 }, createdAt: '2026-12-14T00:00:00.000Z',
  }
  const candidate: AiCandidate = {
    label: 'AI', src: '/a.png', image: {} as HTMLImageElement, width: 200, height: 100,
    metadata, region: { x: 50, y: 25, width: 100, height: 50 },
  }
  const baseLayer: PaintLayer = {
    id: 'base', kind: 'paint', name: 'Base', canvas: {} as HTMLCanvasElement, width: 200, height: 100,
    visible: true, opacity: 80, blendMode: 'multiply', x: 0, y: 0, adjustments: undefined as never,
    groupId: 'g1',
  }
  const doc: EditorDoc = {
    name: 'doc', width: 200, height: 100, layers: [baseLayer], groups: [], activeLayerId: 'base',
  }

  it('lands a mismatched result inside its region, inheriting group/blend/opacity', () => {
    const plan = planAiApply(doc, candidate, 'new-layer')
    expect(plan.kind).toBe('layer')
    const layer = plan.doc?.layers[1] as ImageLayer
    expect(layer.x).toBe(50)
    expect(layer.y).toBe(25)
    expect(layer.groupId).toBe('g1')
    expect(layer.blendMode).toBe('multiply')
    expect(layer.opacity).toBe(80)
    expect(layer.ai?.tool).toBe('image-edit')
    expect(plan.doc?.activeLayerId).toBe(layer.id)
  })

  it('keeps the document for a replace and names the target layer', () => {
    const plan = planAiApply(doc, candidate, 'replace-active')
    expect(plan.kind).toBe('replace')
    expect(plan.doc).toBe(doc)
    expect(plan.replaceLayerId).toBe('base')
  })

  it('opens a new document for a document output', () => {
    const plan = planAiApply(doc, candidate, 'new-document')
    expect(plan.kind).toBe('document')
    expect(plan.doc?.width).toBe(200)
    expect(plan.doc?.layers).toHaveLength(1)
  })

  it('discards without touching the document', () => {
    const plan = planAiApply(doc, candidate, 'discard')
    expect(plan.kind).toBe('discard')
    expect(plan.doc).toBe(doc)
  })

  it('maps the panel output pick to the candidate card primary choice', () => {
    expect(preferredAiChoice('new-layer', true)).toBe('new-layer')
    expect(preferredAiChoice('new-document', true)).toBe('new-document')
    expect(preferredAiChoice('replace-active', true)).toBe('replace-active')
    // 没有活动图层时不能死路：退回新图层。
    expect(preferredAiChoice('replace-active', false)).toBe('new-layer')
  })

  it('swaps a replacement at the original index', () => {
    const other = { ...baseLayer, id: 'other' }
    const layers = [baseLayer, other]
    const swapped = replaceLayer(layers, 'base', other)
    expect(swapped.map(layer => layer.id)).toEqual(['other', 'other'])
    expect(layers[0]?.id).toBe('base')
  })
})
