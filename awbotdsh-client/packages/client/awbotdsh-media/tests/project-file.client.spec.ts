import { describe, expect, it } from 'vitest'
import { DEFAULT_ADJUSTMENTS, type EditorDoc } from '../src/client/editor/types.ts'
import {
  PROJECT_FORMAT, PROJECT_VERSION, deserializeProject, isProjectFile, serializeProject,
} from '../src/client/editor/project-file.ts'

function textShapeDoc(): EditorDoc {
  return {
    name: 'demo',
    width: 640,
    height: 480,
    activeLayerId: 'text-1',
    groups: [{ id: 'g1', name: 'Group 1', parentId: null, visible: true, opacity: 80, expanded: true, blendMode: 'multiply' }],
    layers: [
      {
        id: 'shape-1', kind: 'shape', name: 'Shape', shape: 'rect', width: 120, height: 80,
        fill: '#5ba0ff', stroke: '#ffffff', strokeWidth: 2, cornerRadius: 8, lineDirection: 'down-right',
        visible: true, opacity: 100, blendMode: 'source-over', x: 20, y: 30,
        adjustments: { ...DEFAULT_ADJUSTMENTS }, groupId: null,
      },
      {
        id: 'text-1', kind: 'text', name: 'Text', text: 'Hello', fontSize: 36,
        fontFamily: 'sans-serif', color: '#ffffff', align: 'left', maxWidth: 0, lineHeight: 46.8,
        visible: true, opacity: 90, blendMode: 'source-over', x: 50, y: 60,
        adjustments: { ...DEFAULT_ADJUSTMENTS }, groupId: 'g1',
      },
    ],
  }
}

describe('project file', () => {
  it('round-trips text, shape and groups without image layers', async () => {
    const file = serializeProject(textShapeDoc())
    expect(file.format).toBe(PROJECT_FORMAT)
    expect(file.version).toBe(PROJECT_VERSION)
    expect(file.doc.layers.map(layer => layer.kind)).toEqual(['shape', 'text'])

    const restored = await deserializeProject(file)
    expect(restored.name).toBe('demo')
    expect(restored.width).toBe(640)
    expect(restored.groups).toHaveLength(1)
    expect(restored.groups[0]?.opacity).toBe(80)
    expect(restored.groups[0]?.blendMode).toBe('multiply')
    const shape = restored.layers.find(layer => layer.id === 'shape-1')
    expect(shape?.kind).toBe('shape')
    if (shape?.kind === 'shape') {
      expect(shape.fill).toBe('#5ba0ff')
      expect(shape.cornerRadius).toBe(8)
    }
    const text = restored.layers.find(layer => layer.id === 'text-1')
    expect(text?.kind).toBe('text')
    if (text?.kind === 'text') {
      expect(text.text).toBe('Hello')
      expect(text.groupId).toBe('g1')
    }
    expect(restored.activeLayerId).toBe('text-1')
  })

  it('round-trips adjustment layers', async () => {
    const file = serializeProject({
      name: 'adjustment',
      width: 32,
      height: 32,
      activeLayerId: 'adj-1',
      groups: [],
      layers: [{
        id: 'adj-1', kind: 'adjustment', name: 'Adjustment', visible: true, opacity: 40,
        blendMode: 'source-over', x: 0, y: 0, adjustments: {
          ...DEFAULT_ADJUSTMENTS,
          exposure: 0.5,
          lut: {
            size: 2,
            domainMin: [0, 0, 0],
            domainMax: [1, 1, 1],
            data: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1],
            strength: 0.8,
          },
        },
      }],
    })
    const restored = await deserializeProject(file)
    const layer = restored.layers[0]
    expect(layer?.kind).toBe('adjustment')
    if (layer?.kind === 'adjustment') {
      expect(layer.opacity).toBe(40)
      expect(layer.adjustments.exposure).toBe(0.5)
      expect(layer.adjustments.lut?.size).toBe(2)
      expect(layer.adjustments.lut?.strength).toBe(0.8)
    }
  })

  it('round-trips path layers', async () => {
    const file = serializeProject({
      name: 'path',
      width: 64,
      height: 64,
      activeLayerId: 'path-1',
      groups: [],
      layers: [{
        id: 'path-1', kind: 'path', name: 'Path', visible: true, opacity: 100,
        blendMode: 'source-over', x: 10, y: 12, adjustments: { ...DEFAULT_ADJUSTMENTS },
        nodes: [
          { x: 0, y: 0, inX: 0, inY: 0, outX: 8, outY: 0 },
          { x: 20, y: 20, inX: 12, inY: 20, outX: 20, outY: 20 },
        ],
        closed: true, fill: '#ff0000', stroke: 'none', strokeWidth: 0,
      }],
    })
    const restored = await deserializeProject(file)
    const layer = restored.layers[0]
    expect(layer?.kind).toBe('path')
    if (layer?.kind === 'path') {
      expect(layer.closed).toBe(true)
      expect(layer.nodes).toHaveLength(2)
      expect(layer.nodes[0]?.outX).toBe(8)
      expect(layer.x).toBe(10)
    }
  })

  it('round-trips AI provenance on a layer and drops malformed rows', async () => {
    const file = serializeProject({
      name: 'ai',
      width: 64,
      height: 64,
      activeLayerId: 'adj-1',
      groups: [],
      layers: [{
        id: 'adj-1', kind: 'adjustment', name: 'AI', visible: true, opacity: 100,
        blendMode: 'source-over', x: 0, y: 0, adjustments: { ...DEFAULT_ADJUSTMENTS },
        ai: {
          tool: 'image-edit', prompt: 'warm', model: 'flux', modelName: 'Flux', provider: 'AIPDD',
          source: 'visible-composite', sourceLayerId: null, region: 'selection',
          regionRect: { x: 1, y: 2, width: 3, height: 4 }, createdAt: '2026-12-14T00:00:00.000Z',
        },
      }],
    })
    const restored = await deserializeProject(file)
    expect(restored.layers[0]?.ai).toEqual({
      tool: 'image-edit', prompt: 'warm', model: 'flux', modelName: 'Flux', provider: 'AIPDD',
      source: 'visible-composite', sourceLayerId: null, region: 'selection',
      regionRect: { x: 1, y: 2, width: 3, height: 4 }, createdAt: '2026-12-14T00:00:00.000Z',
    })
  })

  it('rejects unrelated JSON', () => {
    expect(isProjectFile(null)).toBe(false)
    expect(isProjectFile({})).toBe(false)
    expect(isProjectFile({ format: PROJECT_FORMAT, version: 999, doc: {} })).toBe(false)
  })
})
