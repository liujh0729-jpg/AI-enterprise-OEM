import { readPsd, type Layer as PsdLayer, type LayerMaskData, type Psd } from 'ag-psd'
import type { GroupNode } from './layer-groups.js'
import {
  DEFAULT_ADJUSTMENTS, DEFAULT_LAYER_STYLE, loadImageElement, uid,
  type BlendMode, type EditorDoc, type ImageLayer, type Layer, type LayerStyle, type TextLayer,
} from './types.js'
import { mergePsdEffectsIntoStyle } from './psd-effects.js'
import { isEditablePsdText, psdTextToTextLayer } from './psd-text.js'

const MAX_BYTES = 300 * 1024 * 1024
const MAX_DIMENSION = 20000
const MAX_LAYERS = 500

const BLEND_MODES: Record<string, { mode: BlendMode; approximated: boolean }> = {
  normal: { mode: 'source-over', approximated: false },
  multiply: { mode: 'multiply', approximated: false },
  screen: { mode: 'screen', approximated: false },
  overlay: { mode: 'overlay', approximated: false },
  darken: { mode: 'darken', approximated: false },
  lighten: { mode: 'lighten', approximated: false },
  'color burn': { mode: 'color-burn', approximated: false },
  'color dodge': { mode: 'color-dodge', approximated: false },
  'hard light': { mode: 'hard-light', approximated: false },
  'soft light': { mode: 'soft-light', approximated: false },
  difference: { mode: 'difference', approximated: false },
  exclusion: { mode: 'exclusion', approximated: false },
  hue: { mode: 'hue', approximated: false },
  saturation: { mode: 'saturation', approximated: false },
  color: { mode: 'color', approximated: false },
  luminosity: { mode: 'luminosity', approximated: false },
  'linear burn': { mode: 'multiply', approximated: true },
  'darker color': { mode: 'darken', approximated: true },
  'linear dodge': { mode: 'screen', approximated: true },
  'lighter color': { mode: 'lighten', approximated: true },
  'vivid light': { mode: 'hard-light', approximated: true },
  'linear light': { mode: 'hard-light', approximated: true },
  'pin light': { mode: 'hard-light', approximated: true },
  'hard mix': { mode: 'overlay', approximated: true },
  'pass through': { mode: 'source-over', approximated: true },
  dissolve: { mode: 'source-over', approximated: true },
  subtract: { mode: 'difference', approximated: true },
  divide: { mode: 'screen', approximated: true },
}

export interface PsdImportResult {
  doc: EditorDoc
  layerCount: number
  skippedLayers: number
  approximatedBlendModes: number
  rasterizedTextLayers: number
  unsupportedMasks: number
}

export interface PsdFileInfo {
  name: string
  type: string
}

export function isPsdFile(file: PsdFileInfo): boolean {
  return /\.(psd|psb)$/i.test(file.name) || file.type === 'image/vnd.adobe.photoshop'
}

export function mapPsdBlendMode(mode: string | undefined): { mode: BlendMode; approximated: boolean } {
  return BLEND_MODES[mode ?? 'normal'] ?? { mode: 'source-over', approximated: true }
}

function percent(value: number | undefined): number {
  return Math.min(100, Math.max(0, Math.round((value ?? 1) * 100)))
}

function documentSize(psd: Psd): { width: number; height: number } {
  const width = Math.round(psd.width)
  const height = Math.round(psd.height)
  if (!(width > 0 && height > 0)) throw new Error('PSD has an empty canvas')
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new Error(`PSD canvas is too large (${width} × ${height})`)
  }
  return { width, height }
}

function buildMask(
  mask: LayerMaskData | undefined,
  docWidth: number,
  docHeight: number,
): HTMLCanvasElement | undefined {
  if (!mask || mask.disabled || !mask.canvas) return undefined
  const source = mask.canvas.getContext('2d')
  if (!source) return undefined
  let pixels: ImageData
  try {
    pixels = source.getImageData(0, 0, mask.canvas.width, mask.canvas.height)
  } catch {
    return undefined
  }
  const canvas = document.createElement('canvas')
  canvas.width = docWidth
  canvas.height = docHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return undefined
  if (mask.defaultColor === 255) {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, docWidth, docHeight)
  }
  const target = ctx.getImageData(0, 0, docWidth, docHeight)
  const left = Math.round(mask.left ?? 0)
  const top = Math.round(mask.top ?? 0)
  for (let row = 0; row < pixels.height; row += 1) {
    const y = top + row
    if (y < 0 || y >= docHeight) continue
    for (let column = 0; column < pixels.width; column += 1) {
      const x = left + column
      if (x < 0 || x >= docWidth) continue
      const sourceIndex = (row * pixels.width + column) * 4
      const alpha = pixels.data[sourceIndex + 3] ?? 0
      const value = Math.round(
        ((pixels.data[sourceIndex] ?? 0) * 0.2126
          + (pixels.data[sourceIndex + 1] ?? 0) * 0.7152
          + (pixels.data[sourceIndex + 2] ?? 0) * 0.0722) * (alpha / 255),
      )
      const targetIndex = (y * docWidth + x) * 4
      target.data[targetIndex] = 255
      target.data[targetIndex + 1] = 255
      target.data[targetIndex + 2] = 255
      target.data[targetIndex + 3] = value
    }
  }
  ctx.putImageData(target, 0, 0)
  return canvas
}

async function imageLayerFromCanvas(
  canvas: HTMLCanvasElement,
  name: string,
  groupId: string | null,
  x: number,
  y: number,
  opacity: number | undefined,
  hidden: boolean | undefined,
  blendMode: string | undefined,
  mask: HTMLCanvasElement | undefined,
  style: LayerStyle | undefined,
  stats: PsdImportResult,
): Promise<ImageLayer | null> {
  try {
    const src = canvas.toDataURL('image/png')
    const image = await loadImageElement(src)
    const mapped = mapPsdBlendMode(blendMode)
    if (mapped.approximated) stats.approximatedBlendModes += 1
    return {
      id: uid(),
      kind: 'image',
      name,
      image,
      src,
      width: canvas.width,
      height: canvas.height,
      visible: hidden !== true,
      opacity: percent(opacity),
      blendMode: mapped.mode,
      x,
      y,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      groupId,
      ...(mask ? { mask } : {}),
      ...(style ? { style } : {}),
    }
  } catch {
    stats.skippedLayers += 1
    return null
  }
}

export async function importPsdDocument(buffer: ArrayBuffer, name = 'PSD'): Promise<PsdImportResult> {
  if (buffer.byteLength > MAX_BYTES) {
    throw new Error('PSD file is larger than 300 MB')
  }
  const psd = readPsd(buffer, {
    skipThumbnail: true,
    totalMemoryLimit: 512 * 1024 * 1024,
  })
  const { width, height } = documentSize(psd)
  const groups: GroupNode[] = []
  const layers: Layer[] = []
  const stats: PsdImportResult = {
    doc: { name, width, height, layers, groups, activeLayerId: null },
    layerCount: 0,
    skippedLayers: 0,
    approximatedBlendModes: 0,
    rasterizedTextLayers: 0,
    unsupportedMasks: 0,
  }

  const visit = async (nodes: PsdLayer[] | undefined, parentId: string | null): Promise<void> => {
    if (!nodes) return
    for (const node of [...nodes].reverse()) {
      if (node.children) {
        const groupId = uid()
        const mapped = mapPsdBlendMode(node.blendMode)
        if (mapped.approximated) stats.approximatedBlendModes += 1
        groups.unshift({
          id: groupId,
          name: node.name || 'Group',
          parentId,
          visible: node.hidden !== true,
          opacity: percent(node.opacity),
          expanded: node.opened !== false,
          blendMode: mapped.mode,
        })
        await visit(node.children, groupId)
        continue
      }
      if (!node.canvas) {
        stats.skippedLayers += 1
        continue
      }
      if (layers.length >= MAX_LAYERS) {
        stats.skippedLayers += 1
        continue
      }
      const left = Math.round(node.left ?? 0)
      const top = Math.round(node.top ?? 0)
      const mask = buildMask(node.mask, width, height)
      if (node.mask && !mask) stats.unsupportedMasks += 1
      const style = node.effects ? mergePsdEffectsIntoStyle(DEFAULT_LAYER_STYLE, node.effects) : undefined
      if (node.text && isEditablePsdText(node, node.text)) {
        const mapped = psdTextToTextLayer(node, node.text)
        if (mapped) {
          const textLayer: TextLayer = {
            ...mapped,
            id: uid(),
            visible: node.hidden !== true,
            opacity: percent(node.opacity),
            blendMode: mapPsdBlendMode(node.blendMode).mode,
            adjustments: { ...DEFAULT_ADJUSTMENTS },
            groupId: parentId,
            ...(mask ? { mask } : {}),
            ...(style ? { style } : {}),
          }
          layers.push(textLayer)
          stats.layerCount += 1
          continue
        }
      }
      if (node.text) stats.rasterizedTextLayers += 1
      const layer = await imageLayerFromCanvas(
        node.canvas,
        node.name || `Layer ${layers.length + 1}`,
        parentId,
        left,
        top,
        node.opacity,
        node.hidden,
        node.blendMode,
        mask,
        style,
        stats,
      )
      if (layer) {
        layers.push(layer)
        stats.layerCount += 1
      }
    }
  }

  await visit(psd.children, null)
  if (layers.length === 0 && psd.canvas) {
    const layer = await imageLayerFromCanvas(
      psd.canvas,
      name,
      null,
      0,
      0,
      1,
      false,
      'normal',
      undefined,
      undefined,
      stats,
    )
    if (layer) {
      layers.push(layer)
      stats.layerCount = 1
    }
  }
  if (layers.length === 0) throw new Error('PSD has no importable layers')
  stats.doc.activeLayerId = layers[layers.length - 1]?.id ?? null
  return stats
}
