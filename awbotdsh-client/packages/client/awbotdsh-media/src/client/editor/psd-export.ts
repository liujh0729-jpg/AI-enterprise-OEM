import { writePsdUint8Array, type BlendMode as PsdBlendMode, type Layer as PsdLayer, type Psd } from 'ag-psd'
import type { GroupNode } from './layer-groups.js'
import { compositeDoc, drawLayerContent, type BlendMode, type EditorDoc, type Layer } from './types.js'
import { layerStyleToPsdEffects } from './psd-export-effects.js'

/** Editor blend mode to the PSD/Photoshop name written into the layer record. */
export const EDITOR_TO_PSD_BLEND_MODES: Readonly<Record<BlendMode, PsdBlendMode>> = {
  'source-over': 'normal',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  darken: 'darken',
  lighten: 'lighten',
  'color-dodge': 'color dodge',
  'color-burn': 'color burn',
  'hard-light': 'hard light',
  'soft-light': 'soft light',
  difference: 'difference',
  exclusion: 'exclusion',
  hue: 'hue',
  saturation: 'saturation',
  color: 'color',
  luminosity: 'luminosity',
}

/**
 * Maps an editor blend mode to its PSD name. Unknown values (including the
 * free-form `GroupNode.blendMode` string) fall back to `normal`.
 *
 * @param mode - Editor blend mode or any canvas composite operation name.
 * @returns The PSD blend mode name.
 */
export function toPsdBlendMode(mode: string): PsdBlendMode {
  return (EDITOR_TO_PSD_BLEND_MODES as Record<string, PsdBlendMode>)[mode] ?? 'normal'
}

/** Produces a canvas for one layer, or `undefined` to leave the layer out of the PSD. */
export type LayerRasterizer = (layer: Layer) => HTMLCanvasElement | undefined

/** Percent opacity as the 0..1 factor PSD stores. */
function opacityFactor(opacity: number): number {
  return Math.min(1, Math.max(0, (Number.isFinite(opacity) ? opacity : 100) / 100))
}

/**
 * Group ids from the outermost group down to `groupId`, or `null` when the id
 * is absent, dangling, or part of a cycle. Broken chains rasterize the layer
 * as a root, matching how the editor composites orphans.
 */
function groupChain(groups: GroupNode[], groupId: string | null | undefined): GroupNode[] | null {
  if (!groupId) return null
  const byId = new Map(groups.map(group => [group.id, group] as const))
  const seen = new Set<string>()
  const chain: GroupNode[] = []
  let current: string | null = groupId
  while (current !== null) {
    if (seen.has(current)) return null
    seen.add(current)
    const node = byId.get(current)
    if (node === undefined) return null
    chain.push(node)
    current = node.parentId
  }
  return chain.reverse()
}

/** Reverses every sibling list in place: editor bottom-to-top becomes PSD top-to-bottom. */
function reverseSiblings(children: PsdLayer[]): PsdLayer[] {
  const reversed = children.slice().reverse()
  for (const child of reversed) {
    if (child.children) child.children = reverseSiblings(child.children)
  }
  return reversed
}

/**
 * Builds the ag-psd layer tree for a document, in PSD top-to-bottom order.
 *
 * Groups nest through `GroupNode.parentId`; group z-order follows the position
 * of the first layer drawn inside it, matching `drawDocumentLayers`. Layers
 * keep visibility, opacity, blend mode, name, and mask as metadata so pixels
 * are never flattened against their own opacity or blend mode. Layers the
 * rasterizer declines are skipped, and the document is only read.
 *
 * @param doc - Document to convert.
 * @param rasterize - Canvas provider; return `undefined` to omit a layer.
 * @returns PSD layers with groups in `children`, top-most first.
 */
export function buildPsdLayers(doc: EditorDoc, rasterize: LayerRasterizer): PsdLayer[] {
  const rootChildren: PsdLayer[] = []
  const containers = new Map<string, PsdLayer[]>([['', rootChildren]])
  const groupsById = new Map<string, PsdLayer>()

  for (const layer of doc.layers) {
    const canvas = rasterize(layer)
    if (!canvas) continue
    let parentKey = ''
    const chain = groupChain(doc.groups, layer.groupId)
    if (chain) {
      for (const group of chain) {
        let psdGroup = groupsById.get(group.id)
        if (psdGroup === undefined) {
          psdGroup = {
            name: group.name,
            hidden: !group.visible,
            opacity: opacityFactor(group.opacity),
            blendMode: toPsdBlendMode(group.blendMode ?? 'source-over'),
            opened: group.expanded,
            children: [],
          }
          groupsById.set(group.id, psdGroup)
          containers.get(parentKey)?.push(psdGroup)
          containers.set(group.id, psdGroup.children ?? [])
        }
        parentKey = group.id
      }
    }
    const target = containers.get(parentKey)
    if (!target) continue
    const effects = layer.style ? layerStyleToPsdEffects(layer.style) : undefined
    target.push({
      name: layer.name,
      hidden: !layer.visible,
      opacity: opacityFactor(layer.opacity),
      blendMode: toPsdBlendMode(layer.blendMode),
      canvas,
      ...(layer.clipping ? { clipping: true } : {}),
      ...(layer.mask ? { mask: { canvas: layer.mask, left: 0, top: 0 } } : {}),
      ...(effects ? { effects } : {}),
    })
  }

  return reverseSiblings(rootChildren)
}

function hasTransform(layer: Layer): boolean {
  return (layer.rotation ?? 0) !== 0
    || (layer.scaleX ?? 1) !== 1
    || (layer.scaleY ?? 1) !== 1
    || layer.flipX === true
    || layer.flipY === true
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

/**
 * Draws one layer into a document-sized canvas at document coordinates.
 * Image and paint layers copy their pixels; transformed layers and text or
 * shape layers render through `drawLayerContent`.
 */
function rasterizeLayer(layer: Layer, width: number, height: number): HTMLCanvasElement | undefined {
  if (layer.kind === 'adjustment') return undefined
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  if (!ctx) return undefined
  if (!hasTransform(layer)) {
    if (layer.kind === 'image') {
      ctx.drawImage(layer.image, layer.x, layer.y)
      return canvas
    }
    if (layer.kind === 'paint') {
      ctx.drawImage(layer.canvas, layer.x, layer.y)
      return canvas
    }
  }
  drawLayerContent(ctx, layer)
  return canvas
}

/** Options for {@link exportPsd}. */
export interface PsdExportOptions {
  /** Write the Large Document Format (PSB) variant. */
  psb?: boolean
}

/**
 * Serializes the whole document to PSD bytes, preserving layers, groups,
 * visibility, opacity, blend modes, and masks.
 *
 * Layer opacity and blend mode stay in the PSD metadata; the rasterized
 * canvases contain the layer's own pixels only. The document is never
 * mutated.
 *
 * @param doc - Document to export.
 * @param options - `psb` selects the Large Document Format.
 * @returns PSD or PSB file bytes.
 */
export function exportPsd(doc: EditorDoc, options: PsdExportOptions = {}): Uint8Array {
  const width = Math.max(1, Math.round(doc.width))
  const height = Math.max(1, Math.round(doc.height))
  const psd: Psd = {
    width,
    height,
    children: buildPsdLayers(doc, layer => rasterizeLayer(layer, width, height)),
    canvas: compositeDoc(doc),
  }
  return writePsdUint8Array(psd, { psb: options.psb === true })
}
